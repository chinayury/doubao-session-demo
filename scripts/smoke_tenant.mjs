#!/usr/bin/env node
/**
 * smoke_tenant.mjs —— 租户层端到端冒烟（v0.2.0，零依赖）。
 *
 * 起真实 serve（显式口令 → 引导 admin 用户库），走完整 HTTP 流程:
 *   1) admin 登录（口令 = --auth-password 传入值，验证老部署口令平移）
 *   2) 自助注册两个用户 → 各自自动创建绑定工作区账号
 *   3) 租户隔离: 用户 A 的会话访问 B 的账号 → 403；?account 越权 → 403
 *   4) 任务视图/账号列表收窄: GET /api/accounts 只见自己
 *   5) 工作区整包: POST /api/workspace/package → GET /download/<acc>/<file> 可下载
 *   6) 审计: GET /api/audit?scope=me 只含自己；scope=all 对 user → 403
 *   7) 管理员: GET /api/users 建用户/重置密码（临时密码一次性）→ 强制改密 403 拦截
 *
 * 用法: node scripts/smoke_tenant.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "..", "doubao_session_tool.mjs");
// 端口区间 19500-19999（500 个）。与 smoke_serve.mjs（18990-19489）、
// fe_tabcheck.mjs（20000-20399）错开，三个冒烟脚本并行跑也不会互撞。
const PORT = 19500 + Math.floor(Math.random() * 500);
const ADMIN_PW = "tenant-admin-pw-1";
const BASE = `http://127.0.0.1:${PORT}`;

const log = (m) => console.log(`[tenant-smoke] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
function check(name, cond, detail = "") {
  console.log(`  [${cond ? "OK" : "FAIL"}] ${name}` + (cond ? "" : ` — ${detail}`));
  if (!cond) fails++;
}

function cookieOf(res) {
  const sc = res.headers.get("set-cookie") || "";
  return decodeURIComponent((sc.split(";")[0].split("=")[1] || ""));
}

async function api(method, p, body, cookie) {
  const headers = {};
  if (cookie) headers.cookie = `doubao_console_sid=${cookie}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + p, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON（下载流等） */ }
  return { status: res.status, json, text, res };
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGTERM");
  } catch { /* 已退出 */ }
}

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_tenant_smoke_"));
const child = spawn(process.execPath, [TOOL, "serve", "--port", String(PORT), "--workspace", wsDir, "--no-open",
  "--auth-password", ADMIN_PW], { stdio: ["ignore", "pipe", "pipe"] });
let err = "";
child.stderr.on("data", (d) => { err = (err + d.toString("utf8")).slice(-8000); });

try {
  await sleep(3000);
  let h = null;
  for (let i = 0; i < 20; i++) {
    try { h = await api("GET", "/api/health"); if (h.status === 200) break; } catch { /* 未就绪 */ }
    await sleep(500);
  }
  check("服务启动: /api/health 200 且 authRequired=true", !!h && h.status === 200 && h.json && h.json.authRequired === true);

  // 1) admin 登录（口令平移）
  const adm = await api("POST", "/api/auth/login", { username: "admin", password: ADMIN_PW });
  check("admin 登录: 显式口令平移为管理员账号", adm.status === 200 && adm.json && adm.json.user && adm.json.user.role === "admin");
  const admCookie = cookieOf(adm.res);

  // 2) 注册两个租户
  const a = await api("POST", "/api/auth/register", { username: "alice2026", password: "alice-pw-2026" });
  check("注册 alice: 成功并绑定独立账号", a.status === 200 && a.json.user && /^acc-\d+$/.test(a.json.user.accountId));
  const aliceCookie = cookieOf(a.res);
  const aliceAcc = a.json.user.accountId;
  const b = await api("POST", "/api/auth/register", { username: "bobby_01", password: "bobby-pw-01" });
  check("注册 bob: 成功且工作区账号不同", b.status === 200 && b.json.user.accountId !== aliceAcc);
  const bobCookie = cookieOf(b.res);
  const bobAcc = b.json.user.accountId;
  check("注册: 两用户工作区目录已生成", fs.existsSync(path.join(wsDir, "accounts", aliceAcc, "workspace")) && fs.existsSync(path.join(wsDir, "accounts", bobAcc, "workspace")));

  // 3) 租户隔离
  const cross = await api("GET", `/api/status?account=${bobAcc}`, undefined, aliceCookie);
  check("租户隔离: alice 访问 bob 的账号 → 403", cross.status === 403);
  const own = await api("GET", `/api/status?account=${aliceAcc}`, undefined, aliceCookie);
  check("自有账号: alice 访问自己的账号 → 200", own.status === 200 && own.json.accountId === aliceAcc);
  const ownDefault = await api("GET", "/api/status", undefined, aliceCookie);
  check("账号缺省: alice 不传 account 默认解析到自己的账号", ownDefault.status === 200 && ownDefault.json.accountId === aliceAcc);
  check("快照收窄: alice 的 status 账号列表只有自己（看不到 default 与他人）",
    ownDefault.status === 200 && Array.isArray(ownDefault.json.accounts) && ownDefault.json.accounts.length === 1
    && ownDefault.json.accounts[0].id === aliceAcc && ownDefault.json.defaultAccountId === aliceAcc);

  // 4) 视图收窄
  const accList = await api("GET", "/api/accounts", undefined, aliceCookie);
  check("账号列表收窄: alice 只看到自己的账号", accList.status === 200 && accList.json.accounts.length === 1 && accList.json.accounts[0].id === aliceAcc);
  const accListAdmin = await api("GET", "/api/accounts", undefined, admCookie);
  check("管理员视角: admin 看到全量账号（≥3）", accListAdmin.status === 200 && accListAdmin.json.accounts.length >= 3);
  const usersDenied = await api("GET", "/api/users", undefined, aliceCookie);
  check("用户管理: alice 访问 /api/users → 403", usersDenied.status === 403);

  // 5) 工作区整包下载
  const pkg = await api("POST", "/api/workspace/package", {}, aliceCookie);
  check("工作区打包: 空工作区给出可读错误或成功", pkg.status === 200 || (pkg.status === 400 && pkg.json && /没有可打包/.test(pkg.json.error)));
  let pkgFile = null;
  if (pkg.status === 200) pkgFile = pkg.json.file;
  else {
    // 造一点数据再打包
    fs.writeFileSync(path.join(wsDir, "accounts", aliceAcc, "workspace", "links.txt"), "# smoke\n");
    fs.writeFileSync(path.join(wsDir, "accounts", aliceAcc, "workspace", "manifest.json"), "{}");
    const pkg2 = await api("POST", "/api/workspace/package", {}, aliceCookie);
    check("工作区打包: 有数据后成功", pkg2.status === 200 && /^doubao_workspace_/.test(pkg2.json.file || ""));
    pkgFile = pkg2.json && pkg2.json.file;
    if (pkgFile) {
      const dl = await fetch(`${BASE}/download/${aliceAcc}/${pkgFile}`, { headers: { cookie: `doubao_console_sid=${aliceCookie}` } });
      const buf = Buffer.from(await dl.arrayBuffer());
      check("打包下载: HTTP 200 且字节为 zip（PK 头）且非空", dl.status === 200 && buf.length > 100 && buf[0] === 0x50 && buf[1] === 0x4b);
      check("打包下载: ZIP 内含 portable-manifest.json", buf.includes(Buffer.from("portable-manifest.json")));
      const dlCross = await fetch(`${BASE}/download/${bobAcc}/${encodeURIComponent("x.zip")}`, { headers: { cookie: `doubao_console_sid=${aliceCookie}` } });
      check("打包下载: 跨账号下载 → 403", dlCross.status === 403);
    }
  }

  // 6) 审计
  const auditMe = await api("GET", "/api/audit?scope=me", undefined, aliceCookie);
  check("审计: alice 只看到自己的记录（register/login）",
    auditMe.status === 200 && auditMe.json.rows.length > 0 && auditMe.json.rows.every((r) => r.user === "alice2026"));
  const auditAll = await api("GET", "/api/audit?scope=all", undefined, aliceCookie);
  check("审计: alice 请求全量 → 403", auditAll.status === 403);
  const auditAdm = await api("GET", "/api/audit?scope=all", undefined, admCookie);
  check("审计: admin 全量含 alice 与 bob", auditAdm.status === 200 && auditAdm.json.rows.some((r) => r.user === "alice2026") && auditAdm.json.rows.some((r) => r.user === "bobby_01"));

  // 7) 管理员用户管理 + 强制改密
  const created = await api("POST", "/api/users", { username: "carol_99", role: "user", accountId: "new" }, admCookie);
  check("管理员建用户: 返回一次性临时密码", created.status === 200 && !!created.json.tempPassword);
  const carolLogin = await api("POST", "/api/auth/login", { username: "carol_99", password: created.json.tempPassword });
  check("临时密码登录: 携带 mustChangePassword", carolLogin.status === 200 && carolLogin.json.user.mustChangePassword === true);
  const carolCookie = cookieOf(carolLogin.res);
  const blocked = await api("GET", "/api/status", undefined, carolCookie);
  check("强制改密闸: 其他接口 403 + code=password_change_required", blocked.status === 403 && blocked.json.code === "password_change_required");
  const chg = await api("POST", "/api/auth/change-password", { newPassword: "carol-new-88" }, carolCookie);
  check("强制改密: 免旧密码完成", chg.status === 200);
  const unblocked = await api("GET", "/api/status", undefined, carolCookie);
  check("改密后: 接口恢复可用", unblocked.status === 200);

  // 8) 后台管理（v0.2.0）
  const setGet = await api("GET", "/api/admin/settings", undefined, admCookie);
  check("后台: 设置读取含 meta（版本/构建/数据文件清单）",
    setGet.status === 200 && setGet.json.settings && setGet.json.meta && Array.isArray(setGet.json.meta.files) && typeof setGet.json.meta.uptimeSec === "number");
  const setDeny2 = await api("GET", "/api/admin/settings", undefined, aliceCookie);
  check("后台: 普通用户访问 → 403", setDeny2.status === 403);
  const setPost = await api("POST", "/api/admin/settings", { sessionHours: 6 }, admCookie);
  check("后台: 设置保存即生效（sessionHours=6）", setPost.status === 200 && setPost.json.settings.sessionHours === 6);
  const setBack = await api("POST", "/api/admin/settings", { sessionHours: 12 }, admCookie);
  check("后台: 设置恢复默认（sessionHours=12）", setBack.status === 200 && setBack.json.settings.sessionHours === 12);
  const ov = await api("GET", "/api/admin/overview", undefined, admCookie);
  check("后台: 租户总览含各账号数据统计", ov.status === 200 && ov.json.accounts.length >= 3 && ov.json.accounts.every((x) => x.stats && typeof x.stats.manifestRecords === "number"));
  const allT = await api("GET", "/api/tasks?account=all&limit=50", undefined, admCookie);
  check("后台: 全局任务视图（account=all）", allT.status === 200 && allT.json.accountId === "all" && Array.isArray(allT.json.tasks));
  const audFilter = await api("GET", "/api/audit?scope=all&user=alice2026", undefined, admCookie);
  check("后台: 审计按用户筛选", audFilter.status === 200 && audFilter.json.rows.length > 0 && audFilter.json.rows.every((r) => r.user === "alice2026"));

  // 防枚举
  const noUser = await api("POST", "/api/auth/login", { username: "ghost_user_1", password: "nope-nope-1" });
  const badPw = await api("POST", "/api/auth/login", { username: "alice2026", password: "nope-nope-1" });
  check("防枚举: 用户不存在与密码错误响应一致", noUser.status === badPw.status && JSON.stringify(noUser.json) === JSON.stringify(badPw.json));

  // 管理员重置 → 旧会话失效
  const rst = await api("POST", "/api/users/reset", { username: "bobby_01" }, admCookie);
  check("管理员重置: 一次性临时密码", rst.status === 200 && !!rst.json.tempPassword);
  const bobOld = await api("GET", "/api/auth/me", undefined, bobCookie);
  check("会话撤销: 重置后 bob 旧会话失效", bobOld.status === 401);

  // 状态端点暴露租户模式
  const st = await api("GET", "/api/auth/status");
  check("auth/status: tenantMode=true 且未登录不含用户信息", st.json.tenantMode === true && st.json.authenticated === false && st.json.user === null && st.json.allowRegister === true);
} catch (e) {
  check("流程无异常", false, String(e && e.message ? e.message : e));
} finally {
  killChild(child);
  await sleep(500);
  killChild(child);
  try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch { /* 留给系统清理 */ }
}

console.log("");
if (fails) {
  log(`TENANT SMOKE FAIL — ${fails} 项未通过`);
  if (err.trim()) log(`--- serve stderr（末尾）---\n${err.slice(-2000)}`);
  process.exit(1);
}
log("TENANT SMOKE PASS — 租户端到端全链路通过");
process.exit(0);
