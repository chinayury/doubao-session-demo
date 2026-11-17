#!/usr/bin/env node
/* smoke: serve 控制台 /api/publish 路由（--insecure-no-auth 临时工作区，任务队列语义） */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_serve_pub_"));
// publish.json 含密钥、不入库（.gitignore）—— 全新克隆/解包 release 后不存在，给出指引而非 ENOENT 崩栈。
// publish-categories 冒烟要先实测「无配置 → 400」分支，故这里只做存在性校验，拷贝挪到 S1 之后。
{
  const src = path.join(ROOT, "doubao_workspace", "publish.json");
  if (!fs.existsSync(src)) {
    console.error("缺配置: 设置 DOUBAO_WP_*/DOUBAO_MINIO_* 环境变量，或在 doubao_workspace/publish.json 提供配置（该文件含密钥，不入库，需从本地部署复制）");
    process.exit(2);
  }
}

const run = (args) => execFileSync("node", [path.join(ROOT, "doubao_session_tool.mjs"), ...args, "--workspace", tmp], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
run(["init"]);
run(["collect", "--text", "https://www.doubao.com/thread/a001"]);
run(["crawl"]);
run(["export"]);
const exportedCount = Object.values(JSON.parse(fs.readFileSync(path.join(tmp, "manifest.json"), "utf8")))
  .filter((r) => r.status === "exported").length;

const PORT = 18799;
const child = spawn("node", [path.join(ROOT, "doubao_session_tool.mjs"), "serve", "--workspace", tmp, "--port", String(PORT), "--no-open", "--insecure-no-auth"], { stdio: ["ignore", "pipe", "pipe"] });
let serveLog = "";
child.stdout.on("data", (d) => { serveLog += d; });
child.stderr.on("data", (d) => { serveLog += d; });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let up = false;
for (let i = 0; i < 40 && !up; i++) {
  await wait(500);
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
    if (r.ok) up = true;
  } catch { /* 未就绪 */ }
}
const fails = [];
const check = (n, c, d = "") => { console.log(`  [${c ? "OK" : "FAIL"}] ${n}${c ? "" : " — " + d}`); if (!c) fails.push(n); };
const readManifest = () => JSON.parse(fs.readFileSync(path.join(tmp, "manifest.json"), "utf8"));

try {
  check("serve 启动", up);
  // ---- [S1] publish-categories: 无 publish.json 的工作区 → 400（而非 500/触网）；随后拷入配置继续 ----
  const rS1 = await fetch(`http://127.0.0.1:${PORT}/api/wp/categories`);
  const bS1 = await rS1.json().catch(() => ({}));
  check("GET /api/wp/categories: 无 publish.json → 400", rS1.status === 400 && bS1.ok === false, `HTTP ${rS1.status} ${JSON.stringify(bS1).slice(0, 200)}`);
  fs.copyFileSync(path.join(ROOT, "doubao_workspace", "publish.json"), path.join(tmp, "publish.json"));
  // ---- [S2] publish-schedule: 默认值（enabled:false / 1 篇 / 09:00 / 空日期 / nextRunAt:null） ----
  const rS2 = await fetch(`http://127.0.0.1:${PORT}/api/publish/schedule`);
  const bS2 = await rS2.json();
  check("GET /api/publish/schedule → 默认 schedule 与 nextRunAt:null",
    rS2.status === 200 && bS2.ok === true && bS2.schedule.enabled === false && bS2.schedule.dailyCount === 1
    && bS2.schedule.dailyTime === "09:00" && bS2.schedule.startDate === "" && bS2.schedule.lastRunDate === ""
    && bS2.nextRunAt === null,
    `HTTP ${rS2.status} ${JSON.stringify(bS2).slice(0, 220)}`);
  // ---- [S3] 非法值 → 400（dailyCount 0/51、dailyTime 25:00） ----
  for (const bad of [{ dailyCount: 0 }, { dailyCount: 51 }, { dailyTime: "25:00" }]) {
    const rS3 = await fetch(`http://127.0.0.1:${PORT}/api/publish/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bad) });
    check(`POST /api/publish/schedule 非法值 ${JSON.stringify(bad)} → 400`, rS3.status === 400, `HTTP ${rS3.status}`);
  }
  // ---- [S4] 合法值 → 200 且 settings.json 落盘回读一致；随即还原（起始日期未来 + enabled:false，30 秒 tick 绝不在冒烟期触发真实发布） ----
  const rS4 = await fetch(`http://127.0.0.1:${PORT}/api/publish/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true, dailyCount: 2, dailyTime: "23:59", startDate: "2999-01-01" }) });
  const bS4 = await rS4.json().catch(() => ({}));
  let schedDisk = {};
  try { schedDisk = (JSON.parse(fs.readFileSync(path.join(tmp, "settings.json"), "utf8")).publishSchedule) || {}; } catch { schedDisk = {}; } // settings.json 未落盘时优雅 FAIL，不截断后续原有断言
  check("POST /api/publish/schedule 合法值 → 200 且 settings.json 落盘回读一致",
    rS4.status === 200 && bS4.ok === true && schedDisk.enabled === true && schedDisk.dailyCount === 2
    && schedDisk.dailyTime === "23:59" && schedDisk.startDate === "2999-01-01",
    `HTTP ${rS4.status} disk=${JSON.stringify(schedDisk)} body=${JSON.stringify(bS4).slice(0, 160)}`);
  const rS4b = await fetch(`http://127.0.0.1:${PORT}/api/publish/schedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
  check("POST 还原 enabled:false（合并式更新，调度器不再触发）", rS4b.status === 200, `HTTP ${rS4b.status}`);
  // --insecure-no-auth → identity=null → 视为 owner，放行
  const r1 = await fetch(`http://127.0.0.1:${PORT}/api/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) });
  const b1 = await r1.json();
  check("POST /api/publish → 任务受理（queued/running）",
    r1.status === 200 && b1.ok === true && b1.kind === "publish" && ["queued", "running"].includes(b1.status),
    JSON.stringify(b1).slice(0, 200));

  // 等任务完成: manifest 里全部已导出记录都拿到 publish.post_id
  // （窗口 60s=120×500ms: 真实 WP/MinIO 链路含栏目拉取+图片管线，30s 窗口在网络慢时会误报 flake）
  let done = false;
  for (let i = 0; i < 120 && !done; i++) {
    await wait(500);
    const m = readManifest();
    done = Object.values(m).filter((r) => r.status === "exported")
      .every((r) => (r.publish || {}).post_id);
  }
  check(`任务执行完成（${exportedCount} 篇全部回写 publish.post_id）`, done);

  // ---- [S5] publish-categories: 发布任务非空 → cmdPublish 已拉栏目并原子写缓存 ----
  try {
    const catCache = JSON.parse(fs.readFileSync(path.join(tmp, "publish_categories.json"), "utf8"));
    check("publish_categories.json 缓存落盘（fetchedAt + categories 数组）",
      typeof catCache.fetchedAt === "string" && Array.isArray(catCache.categories),
      JSON.stringify(catCache).slice(0, 200));
  } catch (e) {
    check("publish_categories.json 缓存落盘（fetchedAt + categories 数组）", false, e.message);
  }
  // ---- [S6] 栏目路由: 现场拉取 + 回写缓存 → 200 + categories 数组 ----
  const rS6 = await fetch(`http://127.0.0.1:${PORT}/api/wp/categories`);
  const bS6 = await rS6.json();
  check("GET /api/wp/categories → 200 + categories 数组（现场拉取）",
    rS6.status === 200 && bS6.ok === true && Array.isArray(bS6.categories),
    `HTTP ${rS6.status} ${JSON.stringify(bS6).slice(0, 200)}`);

  // 幂等: 再提交一次，任务跑完后 publish.post_id 不变（没有新建第二篇）
  const before = Object.values(readManifest()).map((r) => (r.publish || {}).post_id).sort().join(",");
  await fetch(`http://127.0.0.1:${PORT}/api/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) });
  await wait(3000);
  const after = Object.values(readManifest()).map((r) => (r.publish || {}).post_id).sort().join(",");
  check("重跑幂等: post_id 不变（跳过而非新建）", before === after && before.length > 0, `before=${before} after=${after}`);

  const r3 = await fetch(`http://127.0.0.1:${PORT}/api/publish`, { method: "GET" });
  check("GET /api/publish → 405", r3.status === 405);
} catch (e) {
  check("serve 路由测试异常", false, String(e));
} finally {
  child.kill();
  await wait(500);
  // 清理本轮发布的测试文章（站点不留 smoke 数据）
  try {
    const { loadPublishConfig, wpApiRequest } = await import(pathToFileURL(path.join(ROOT, "wordpress_publish.mjs")).href);
    const cfg = loadPublishConfig(path.join(ROOT, "doubao_workspace"));
    for (const kw of ["当前活跃会话", "模型分发平台替代", "qwen2.5:14b"]) {
      const posts = await wpApiRequest(cfg, "GET", `/wp-json/wp/v2/posts?per_page=100&search=${encodeURIComponent(kw)}&_fields=id`, undefined);
      for (const p of posts) {
        try { await wpApiRequest(cfg, "DELETE", `/wp-json/wp/v2/posts/${p.id}?force=true`, undefined); } catch { /* 尽力清理 */ }
      }
    }
  } catch { /* 尽力清理 */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows 句柄延迟,尽力清理 */ }
}
console.log(fails.length ? `SERVE PUBLISH SMOKE FAIL — ${fails.join("; ")}` : "SERVE PUBLISH SMOKE PASS");
console.log(serveLog.split("\n").filter((l) => /publish|发布|listen|监听|task t-/.test(l)).slice(0, 10).join("\n"));
process.exit(fails.length ? 2 : 0);
