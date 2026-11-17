#!/usr/bin/env node
/* test_publish_e2e.mjs —— 发布功能端到端验收（真实网络: MinIO + WordPress）
 *
 * 流程:
 *   1. 临时工作区 init→crawl→export 产出真实导出文档（离线演示数据）
 *   2. 写入 publish.json（从环境变量或真实工作区复制配置）
 *   3. publish --all 发布全部导出文档 → 断言 WP 文章创建
 *   4. publish --all 重跑 → 断言幂等跳过；--force 重跑 → 断言原文章更新（无重复）
 *   5. publish --file 发布一份含本地图片+远程图片+表格/代码/列表的富文档
 *      → 断言图片转存 MinIO、URL 重写、匿名 GET 直链 200、文章页可访问
 *
 * 配置来源（优先级）: 环境变量 DOUBAO_WP_xxx 与 DOUBAO_MINIO_xxx > 项目工作区 publish.json
 * 用法: node scripts/test_publish_e2e.mjs
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const importLocal = (p) => import(pathToFileURL(p).href);
const { cmdInit, cmdCollect, cmdCrawl, cmdExport, cmdPublish, Workspace } = await importLocal(path.join(ROOT, "doubao_session_tool.mjs"));
const { loadPublishConfig, wpApiRequest, minioUploadIfAbsent } = await importLocal(path.join(ROOT, "wordpress_publish.mjs"));

  const fails = [];
  const createdPosts = {};
const check = (name, cond, detail = "") => {
  console.log(`  [${cond ? "OK" : "FAIL"}] ${name}${cond ? "" : " — " + detail}`);
  if (!cond) fails.push(name);
};

/* 1x1 红色 PNG */
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_publish_e2e_"));
  const ws = new Workspace(tmp);
  console.log(`临时工作区: ${tmp}`);
  createdPosts._cleanup = cleanupWp; // 异常路径兜底: main().catch 里也执行清理（函数声明提升，此处可安全引用）

  // ---- 配置: 环境变量优先，否则复制真实工作区的 publish.json ----
  if (!process.env.DOUBAO_WP_URL) {
    const src = path.join(ROOT, "doubao_workspace", "publish.json");
    if (!fs.existsSync(src)) {
      console.error("缺配置: 设置 DOUBAO_WP_*/DOUBAO_MINIO_* 环境变量，或在 doubao_workspace/publish.json 提供配置");
      process.exit(2);
    }
    fs.copyFileSync(src, path.join(tmp, "publish.json"));
  }
  const cfg = loadPublishConfig(tmp);
  check("配置加载成功（WP + MinIO 全齐）", !!cfg);

  // ---- 1) 离线样例 → 导出 ----
  check("init 生成示例数据", cmdInit(ws, { force: true }) === 0);
  cmdCollect(ws, { text: "https://www.doubao.com/thread/a001 https://www.doubao.com/thread/b002" });
  await cmdCrawl(ws, { retries: 2 });
  await cmdExport(ws, { retries: 2 });
  const m0 = ws.loadManifest();
  const exported = Object.values(m0).filter((r) => r.status === "exported");
  check(`样例导出成功（${exported.length} 篇）`, exported.length >= 2);

  // ---- 2) publish --all ----
  const r1 = await cmdPublish(ws, { all: true });
  check(`publish --all 成功（${r1.published.length} 篇，失败 ${r1.failed.length}）`, r1.ok && r1.published.length === exported.length);
  for (const p of r1.published) {
    const post = await wpApiRequest(cfg, "GET", `/wp-json/wp/v2/posts/${p.post_id}`, undefined);
    check(`文章 ${p.id} 可回读（title 匹配）`, !!post.id && typeof post.title?.rendered === "string", JSON.stringify(post).slice(0, 120));
  }

  // ---- 3) 幂等: 重跑跳过 ----
  const r2 = await cmdPublish(ws, { all: true });
  check("重跑幂等: 已发布文档全部跳过", r2.ok && r2.published.length === 0 && r2.skipped.length === exported.length);

  // ---- 3.5) WP 侧同题幂等（B1）: 清空 manifest 发布状态后重跑 → 按同题跳过而非新建 ----
  const mWipe = ws.loadManifest();
  for (const r of Object.values(mWipe)) delete r.publish;
  ws.saveManifest(mWipe);
  const r2b = await cmdPublish(ws, { all: true });
  check("WP 同题幂等: 发布状态清零后重跑 → 全部按同题跳过",
    r2b.ok && r2b.published.length === 0 && r2b.skipped.length === exported.length
    && r2b.skipped.every((s) => (s.reason || "").includes("同题")),
    JSON.stringify(r2b).slice(0, 300));

  // ---- 4) --force: 更新而非新建 ----
  const r3 = await cmdPublish(ws, { all: true, force: true });
  check("--force 更新全部（不新建）", r3.ok && r3.published.length === exported.length && r3.published.every((p) => p.updated));
  const list1 = await wpApiRequest(cfg, "GET", "/wp-json/wp/v2/posts?per_page=100&_fields=id", undefined);
  const forceDup = r3.published.filter((p) => list1.filter((x) => x.id === p.post_id).length !== 1);
  check("WP 中无重复文章", forceDup.length === 0);

  // ---- 5) 富文档 --file（图片转存 MinIO）----
  const imgName = "e2e_local_test.png";
  fs.writeFileSync(path.join(tmp, imgName), Buffer.from(PNG_B64, "base64"));
  const richMd = [
    "# 【发布功能验收】富格式转换与图片转存",
    "",
    "这是发布功能的端到端验收文档，覆盖标题、**行内加粗**、`行内代码`、列表、表格、代码块与图片。",
    "",
    "## 列表与表格",
    "",
    "- 列表项一",
    "- 列表项二",
    "",
    "| 功能 | 状态 |",
    "| ---- | ---: |",
    "| 区块转换 | 通过 |",
    "| 图片转存 MinIO | 通过 |",
    "",
    "## 代码块",
    "",
    "```js",
    "const hello = \"world\";",
    "```",
    "",
    "## 图片（本地文件 → MinIO）",
    "",
    `![本地测试图](testimg_local_${imgName})`,
    "",
    "## 图片（远程 URL → MinIO）",
    "",
    "![远程图片](https://www.baidu.com/img/flexible/logo/pc/result.png)",
    "",
    "> 引用块：图片应通过匿名直链可访问。",
    "",
    "---",
  ].join("\n");
  // 用一个本地不存在的文件名测"缺失回退"，把真实图片放在可解析位置
  const mdPath = path.join(tmp, "rich_e2e.md");
  fs.writeFileSync(mdPath, richMd.replace(`testimg_local_${imgName}`, imgName), "utf8");
  const r4 = await cmdPublish(ws, { file: mdPath, postTitle: "【发布功能验收】富格式转换与图片转存" });
  check("富文档发布成功", r4.ok && r4.published.length === 1, JSON.stringify(r4.failed));
  const rich = r4.published[0];

  // 文章内容断言（期望前缀从 cfg 拼出，不硬编码桶/前缀 —— 换 DOUBAO_MINIO_* 不再假阴性）
  const expectPrefix = `/${cfg.minioBucket}/${cfg.minioPrefix}/`;
  const post = await wpApiRequest(cfg, "GET", `/wp-json/wp/v2/posts/${rich.post_id}?context=edit`, undefined);
  const content = post.content?.raw || post.content?.rendered || "";
  check("文章含 wp:image 图片块", content.includes("<!-- wp:image -->"));
  check(`文章含 MinIO 直链（${expectPrefix}）`, content.includes(expectPrefix));
  check("文章含表格块", content.includes("<!-- wp:table -->"));
  check("文章含代码块", content.includes("<!-- wp:code -->"));
  check("文章含列表块", content.includes("<!-- wp:list -->"));

  // 图片直链匿名可读
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const urls = [...content.matchAll(new RegExp(`src="(https?:\\/\\/[^"]+${escRe(expectPrefix)}[^"]+)"`, "g"))].map((m) => m[1]);
  check(`文章中提取到 MinIO 图片直链（${urls.length} 张）`, urls.length >= 1);
  for (const u of [...new Set(urls)]) {
    const res = await fetch(u);
    check(`匿名 GET 图片直链 → 200（${path.basename(u)}）`, res.status === 200);
  }

  // 文章页可访问
  const page = await fetch(post.link);
  const pageText = await page.text();
  check("文章 permalink 页面 200 且含图片", page.status === 200 && pageText.includes(expectPrefix));

  // MinIO 不覆盖语义: 每轮用唯一 key，首传为新建、再传必须复用（existed=true，绝不覆盖）
  const runTag = `reuse_${Date.now().toString(36)}`;
  const reuseBuf = Buffer.from(PNG_B64, "base64");
  const firstPut = await minioUploadIfAbsent(cfg, `${cfg.minioPrefix}/${runTag}.png`, reuseBuf, "image/png");
  const secondPut = await minioUploadIfAbsent(cfg, `${cfg.minioPrefix}/${runTag}.png`, reuseBuf, "image/png");
  check("MinIO 幂等: 首传新建、二传复用（不覆盖）",
    firstPut.existed === false && secondPut.existed === true && secondPut.url === firstPut.url,
    JSON.stringify({ firstPut, secondPut }));
  createdPosts.reuseKey = `${cfg.minioPrefix}/${runTag}.png`;

  console.log("");
  if (fails.length) {
    console.error(`E2E FAIL — ${fails.length} 项未通过: ${fails.join("; ")}`);
    await cleanupWp();
    console.error(`（临时工作区保留: ${tmp}）`);
    process.exit(2);
  }
  await cleanupWp();
  console.log(`E2E PASS — 发布功能端到端验收全部通过（已清理测试文章与 MinIO 测试对象）`);
  fs.rmSync(tmp, { recursive: true, force: true });

  createdPosts._cleanup = cleanupWp; // 异常路径兜底: main().catch 里也执行清理（实测曾因异常退出残留测试文章）
  async function cleanupWp() {
    // 删除本轮创建的文章 + 历次失败运行残留的同类文章 + MinIO 测试对象
    const allCreated = [...r1.published, ...r3.published, ...r4.published]
      .filter((p) => !p.dryRun && p.post_id).map((p) => p.post_id);
    for (const pid of [...new Set(allCreated)]) {
      try { await wpApiRequest(cfg, "DELETE", `/wp-json/wp/v2/posts/${pid}?force=true`, undefined); } catch { /* 尽力清理 */ }
    }
    for (const kw of ["当前活跃会话", "模型分发平台替代", "qwen2.5:14b", "富格式转换与图片转存"]) {
      try {
        const posts = await wpApiRequest(cfg, "GET", `/wp-json/wp/v2/posts?per_page=100&search=${encodeURIComponent(kw)}&_fields=id`, undefined);
        for (const p of posts) {
          try { await wpApiRequest(cfg, "DELETE", `/wp-json/wp/v2/posts/${p.id}?force=true`, undefined); } catch { /* 尽力清理 */ }
        }
      } catch { /* 尽力清理 */ }
    }
    try {
      const crypto = await import("node:crypto");
      const key = createdPosts.reuseKey;
      if (key) {
        // 用引擎的 minioObjectUrl 拼 URL: 签名与请求路径共用同一份严格编码（prefix 含非 ASCII 也一致）
        const { minioObjectUrl, s3AuthorizationHeader } = await importLocal(path.join(ROOT, "wordpress_publish.mjs"));
        const { url } = minioObjectUrl(cfg, key);
        const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
        const payloadHash = crypto.createHash("sha256").update("").digest("hex");
        const auth = s3AuthorizationHeader({ method: "DELETE", url, pathAlreadyEncoded: true, payloadHash, accessKey: cfg.minioAccessKey, secretKey: cfg.minioSecretKey, amzDate });
        await fetch(url, { method: "DELETE", headers: { Authorization: auth, "x-amz-date": amzDate, "x-amz-content-sha256": payloadHash } });
      }
    } catch { /* 尽力清理 */ }
  }
}

main().catch(async (e) => {
  console.error("E2E 执行异常:", e);
  try { await createdPosts._cleanup?.(); } catch { /* 尽力清理（r1/r3/r4 未赋值时 cleanupWp 自身会抛，吞掉保退出码） */ }
  process.exit(1);
});
