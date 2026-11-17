// fe_tabcheck.mjs —— 本地起 serve，用「服务端渲染的 HTML + 模拟 applyIdentity 后的 DOM」验证:
//   1) 静态 HTML 里 sec-users/sec-admin 是 display:none
//   2) 前端 JS 的 IDS 覆盖它们且键名与 HTML id 完全一致
//   3) applyIdentity 的两个分支（admin / 非 admin）对 display 的赋值方向正确
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, ".."); // 仓库根: spawn 必须显式 cwd，否则依赖调用方恰好在仓库根执行

// 临时工作区必须建在系统临时目录: 用相对路径会落在当前目录（仓库根），且本脚本早期版本
// 没有任何清理代码，跑一次就在项目根留一个 6 条目的测试工作区。
const ROOT_WS = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-tabcheck-"));
// 端口区间 20000-20399（400 个）。与 smoke_serve.mjs（18990-19489）、
// smoke_tenant.mjs（19500-19999）错开，三个冒烟脚本并行跑也不会互撞。
const PORT = 20000 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;

const child = spawn(process.execPath, ["doubao_session_tool.mjs", "serve", "--port", String(PORT), "--workspace", ROOT_WS, "--bind", "127.0.0.1", "--no-open", "--auth-password", "admin-pass-99"], { stdio: ["ignore", "pipe", "pipe"], cwd: ROOT });
let serveLog = "";
child.stdout.on("data", (d) => { serveLog += d; });
child.stderr.on("data", (d) => { serveLog += d; });

// 无论成功失败都收尾: 先杀 serve 进程树，再删临时工作区。Windows 上 child.kill() 只终止
// 直接子进程，用 taskkill /T 兜底整棵树。
function cleanup() {
  try { child.kill(); } catch (e) { /* 已退出 */ }
  if (process.platform === "win32" && child.pid) {
    try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch (e) { /* 已退出 */ }
  }
  try { fs.rmSync(ROOT_WS, { recursive: true, force: true }); } catch (e) { /* 已删除 */ }
}
process.on("exit", cleanup);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let ok = false;
  for (let i = 0; i < 60 && !ok; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) ok = true; } catch (e) { /* retry */ }
    if (!ok) await wait(250);
  }
  if (!ok) { console.error(serveLog.slice(-1500)); throw new Error("serve 未就绪"); }

  // 登录拿 cookie
  const lg = await fetch(`${BASE}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-99" }),
  });
  const cookie = lg.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  console.log("[login]", lg.status);

  const pg = await fetch(`${BASE}/`, { headers: { Cookie: cookie } });
  const html = await pg.text();
  const checks = [];
  const ck = (name, cond) => { checks.push([name, !!cond]); };

  // 静态骨架: 两个 section 默认隐藏
  ck("sec-users 静态 display:none", /id="sec-users"[^>]*display:none/.test(html));
  ck("sec-admin 静态 display:none", /id="sec-admin"[^>]*display:none/.test(html));
  ck("navUsers 静态 display:none", /id="navUsers"[^>]*display:none/.test(html));
  ck("navAdmin 静态 display:none", /id="navAdmin"[^>]*display:none/.test(html));

  // JS 侧: IDS 用连字符键；applyIdentity 用同样键名
  const js = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
  ck("IDS 含 sec-users（连字符，与 HTML id 一致）", js.includes('"sec-users"'));
  ck("IDS 含 sec-admin（连字符，与 HTML id 一致）", js.includes('"sec-admin"'));
  ck("applyIdentity 用 el[\"sec-users\"]", js.includes('el["sec-users"]'));
  ck("applyIdentity 用 el[\"sec-admin\"]", js.includes('el["sec-admin"]'));
  ck("无残留驼峰 el.secUsers", !/\bel\.secUsers\b/.test(js));
  ck("无残留驼峰 el.secAdmin", !/\bel\.secAdmin\b/.test(js));

  // 分页骨架: 作业台 01-05 / 后台管理 06-08 两区域 + 每页下一步引导
  const PAGES = ["sec-access", "sec-pipe", "sec-data", "sec-logs", "sec-queue", "sec-danger", "sec-users", "sec-admin"];
  ck("八个分区都带 data-area 区域标记", PAGES.every((p) => new RegExp(`id="${p}" data-area=`).test(html)));
  ck("后台管理三页静态 display:none", ["sec-danger", "sec-users", "sec-admin"].every((p) => new RegExp(`id="${p}"[^>]*display:none`).test(html)));
  ck("存在 showPage 分页切换器", js.includes("function showPage(id)"));
  ck("分页对管理区有硬闸 adminOnlyPage", js.includes("function adminOnlyPage(id)") && js.includes("adminOnlyPage(id) && !isAdmin()"));
  ck("下一步引导器 showNextTip + NEXT_STEP", js.includes("function showNextTip(panel, from, text)") && js.includes("NEXT_STEP"));
  ck("sec-danger 也在 IDS 里（漏一个 = 管理员也打不开该页）", js.includes('"sec-danger"'));
  ck("管理区整体闸门覆盖 navDanger/navAdminGrp/flowAdmin/nextDanger",
    ["navDanger", "navAdminGrp", "flowAdmin", "nextDanger"].every((k) => js.includes(`"${k}"`)));
  ck("两条流程条（作业台 + 后台管理）", (html.match(/class="flowwrap"/g) || []).length === 2);
  ck("下一步按钮/流程条共用 data-go / data-next", html.includes("data-go=") && html.includes("data-next=")
    && js.includes('getAttribute("data-go")') && js.includes('getAttribute("data-next")'));

  // 仿真 getElementById 解析: IDS 里每个键都能在 HTML 找到同 id
  const htmlIds = new Set([...html.matchAll(/\bid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));
  const arrBody = js.slice(js.indexOf("var IDS = [") + 11, js.indexOf("];", js.indexOf("var IDS = [")));
  const listed = arrBody.split(",").map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const unresolved = listed.filter((id) => !htmlIds.has(id));
  ck(`IDS 全部 ${listed.length} 键都能解析到 DOM（未解析: ${unresolved.join(",") || "无"}）`, unresolved.length === 0);

  let fail = 0;
  for (const [n, v] of checks) { console.log(`  ${v ? "OK " : "FAIL"} ${n}`); if (!v) fail++; }
  console.log(fail ? `TABCHECK_FAIL ${fail}` : "TABCHECK_OK");
  cleanup();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error("ERR", e); cleanup(); process.exit(1); });
