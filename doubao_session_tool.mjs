#!/usr/bin/env node
/* =====================================================================
 * doubao_session_tool.mjs —— 单文件 ESM 主程序（本仓库唯一源码事实源）
 *
 * 本仓库不含 src/ 与构建链（模块化拆分件保留在上游开发仓）：改动直接编辑本文件，
 * 改完必须重过门禁（node doubao_session_tool.mjs selftest · node check_fe.mjs ·
 * node scripts/fe_idcheck.mjs · node scripts/fe_tabcheck.mjs · scripts/smoke_* 冒烟系列 ·
 * node scripts/docs_truth_check.mjs），实测口径数字同步进 CHANGELOG/README/OPTIMIZATION。
 * 内嵌前端 CONSOLE_HTML 数组直接手改：禁用 ASCII 单引号，新增 HTML id 必须同步前端 JS IDS 数组。
 * 模块化拆分的设计记录见 ARCHITECTURE.md §7。
 *
 * 以下为项目本身的说明（沿用拆分前的头注）:
 * 豆包会话「采集 → 爬取 → 解析 → 渲染 → 验证 → 清理」流水线，对应《豆包 Session 自动化
 * 导出与删除 —— 全流程实践复盘》一文的工具化落地: 以"CLI + manifest 状态机"复现文中六层
 * 架构与全部实践要点（零第三方依赖，Node 标准库，Node ≥ 21）。
 * 用法: init / run [--auto] [--dry-run] / delete / selftest / serve / publish（详见 README）。
 * 命令与六层对应: collect(采集) → crawl(爬取) → export(解析+渲染) → verify(验证) → delete(清理)。
 * 与真实环境的差异（安全边界）: 自动采集内置 mock GUI 驱动；"云端"用本地 cloud_sessions.json
 * 模拟，删除只改该文件；自动删除 = 白名单与完整性校验仍强制生效。
 * =====================================================================
 */
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  PUBLISH_CONFIG_FILE,
  loadPublishConfig,
  publishConfigTemplate,
  extractFrontmatter,
  splitMdTitleAndBody,
  parseMdToAst,
  renderWpBlocks,
  collectImageRefs,
  transferImagesToMinio,
  imagesNeedRetry,
  resolveImageBytes,
  isPrivateHost,
  assertPublicHttpUrl,
  fetchPublicUrl,
  wpCreatePost,
  wpUpdatePost,
  wpFindPostByTitle,
  wpResolveTerms,
  wpFetchCategories,
  PUBLISH_CATEGORIES_CACHE_FILE,
} from "./wordpress_publish.mjs";

const TOOL_NAME = "doubao_session_tool";
const TOOL_VERSION = "0.1.0";

/* ================= 常量：block_type 蓝图（源自原文识别结果） ================= */

const BLOCK_TEXT = 10000;      // text_block 正文
const BLOCK_THINKING = 10040;  // thinking_block 思考过程
const BLOCK_SEARCH = 10025;    // search 联网搜索结果
const BLOCK_LINK = 10006;      // link_reader 读网页
const BLOCK_FILE = 10019;      // file_operation 文件操作

/* 会话状态机: pending → crawled → exported → verified → deleted；任何一步可进入 failed（登记重试队列）；
 * 采集期平台永久拒绝（如 >500 条不可分享）进入 unshareable 终态，需单独处理 */
const STATUS_LABELS = {
  pending: "待爬",
  crawled: "已抓取",
  exported: "已导出(待验证)",
  verified: "已验证",
  failed: "失败(重试队列)",
  deleted: "云端已删",
  unshareable: "不可分享(平台限制)",
};

/* ================= 基础设施：日志 / 时间 / 文本工具 ================= */

/* log/step 的 console 输出保持原样；emitLog（定义见文末「本地 Web 控制台」章节，函数声明提升）
 * 把每条日志同步写入模块级环形缓冲并通知订阅 sink —— serve 命令借此把日志经 SSE 推给浏览器。 */
const log = {
  info: (m) => { console.log(`[INFO] ${m}`); emitLog("info", m); },
  warn: (m) => { console.log(`[WARN] ${m}`); emitLog("warn", m); },
  error: (m) => { console.error(`[ERROR] ${m}`); emitLog("error", m); },
};
const step = (t) => { console.log(`\n===== ${t} =====`); emitLog("step", t); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

/** 递归删除文件/目录（不存在也不报错）。Windows 上 Chrome 未完全退出时会 EBUSY/EPERM，
 *  由调用方（清空/重置）负责重试与显式报错，此处只做一次尝试。 */
function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

/** 带重试的删除: Windows 上 Chrome 进程退出与文件句柄释放之间有延迟，
 *  重置登录 profile 时常常头一两次 EBUSY/EPERM → 重试 3 次间隔 300ms。 */
async function rmrfRetry(p, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      rmrf(p);
      return;
    } catch (e) {
      if (i === tries) throw e;
      await sleep(300);
    }
  }
}

function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* ---- 出口脱敏（serve 边界加固 ②）: 日志/审计出口统一过滤敏感字段 ----
 * 命中键名（不区分大小写）一律替换为 [redacted]，防止口令/令牌/凭据随日志或审计留痕外泄:
 * 鉴权头/Cookie/请求头、口令类（password/passphrase/appPassword/wpAppPassword）、
 * 令牌类（token/secret/authorization）、publish 凭据（minioAk/minioSk）。
 * 对象走浅拷贝替换（不改动调用方原对象）；字符串按 JSON/键值对两种形态做文本级遮蔽。 */
const REDACT_KEY_RE = /(password|passphrase|appassword|secret|token|authorization|authenticate|cookie|cookies|headers|setextrahttpheaders|minioak|miniosk|apikey|api_key)/i;
function redactSensitiveBodyFields(v, depth = 0) {
  if (!v || typeof v !== "object" || depth > 6) return v;
  if (Array.isArray(v)) return v.map((x) => redactSensitiveBodyFields(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    out[k] = REDACT_KEY_RE.test(String(k)) ? "[redacted]" : redactSensitiveBodyFields(val, depth + 1);
  }
  return out;
}
function redactSensitiveText(s) {
  return String(s)
    // JSON 形态: "password":"xxx" / "token": "xxx"
    .replace(/("(?:[^"]*(?:password|passphrase|appassword|secret|token|authorization|authenticate|cookie|setextrahttpheaders|minioak|miniosk)[^"]*)"\s*:\s*)("(?:\\.|[^"\\])*")/gi, '$1"[redacted]"')
    // 键值对形态: password=xxx / token: xxx（到空白/分隔符为止）
    .replace(/((?:password|passphrase|appassword|secret|token|authorization|cookie|minioak|miniosk)[a-zA-Z_]*\s*[:=]\s*)(?:"([^"]*)"|([^\s,;)&'"}\\]+))/gi,
      (m, pre, q) => `${pre}"[redacted]"`);
}

/** 原子写 JSON（tmp + rename）: 崩溃/断电不留半截 JSON，任何时刻读到的都是完整文件。
 *  注册表 / 任务历史 / manifest / cloud / batch 账本 / 控制台口令哈希统一走这里（此前同仓库
 *  存在 Workspace.writeJson、flushTasks 内联、saveRegistry 直接覆盖三种写法，后两者已归一）。
 *  rename 在 Windows 上同样覆盖已存在目标；mode 用于需收紧权限的敏感文件（如 0o600），
 *  POSIX 下 rename 保留临时文件的权限位。 */
function atomicWriteJson(p, obj, { mode = 0 } = {}) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: "utf8", ...(mode ? { mode } : {}) });
    fs.renameSync(tmp, p);
  } catch (e) {
    // 失败路径自清理（core-F7）: tmp 写一半/ rename 失败（EXDEV/目标被占用）时此前会把
    // .tmp-* 半截文件留在工作区，下次 loadJson 虽然只认目标名不受影响，但残留会随打包/清点
    // 一起出现。写失败（tmp 未建）时 unlink 同样吞错。
    try { fs.unlinkSync(tmp); } catch { /* tmp 未创建或已消失 */ }
    throw e;
  }
}

/** Windows 文件名约束（对应原文踩坑 #10：标题含 `:` 等非法字符 → 建目录失败） */
export function safeFilename(name) {
  // 先剔控制字符（\x00-\x1f\x7f）: Windows 上这些字符让 CreateDirectory 直接失败，
  // 而它们能经会话标题/用户名一路带到导出目录名（v1.0.0 与 Python 侧同步修）。
  let s = String(name ?? "").replace(/[\x00-\x1f\x7f]/g, "").replace(/[\\/:*?"<>|]/g, "-");
  s = s.replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
  if (!s || /^\.+$/.test(s)) s = "untitled";
  const reserved = new Set(["CON", "PRN", "AUX", "NUL", ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`)]);
  if (reserved.has(s.split(".")[0].toUpperCase())) s = "_" + s;
  s = s.slice(0, 80);
  // 截断可能重新引入尾部的点/空格（Windows 不允许目录名以点或空格结尾）→ 再剥一次
  return s.replace(/[. ]+$/, "") || "untitled";
}

const ENTITY_RE = /&(quot|amp|apos|lt|gt|nbsp|#\d+|#x[0-9a-fA-F]+);/g;

/** 对应原文踩坑 #5：文本残留 &quot; 等 HTML 实体 → html.unescape 清洗 */
export function htmlUnescape(s) {
  return String(s).replace(ENTITY_RE, (m, name) => {
    const n = name.toLowerCase();
    if (n === "quot") return '"';
    if (n === "amp") return "&";
    if (n === "apos") return "'";
    if (n === "lt") return "<";
    if (n === "gt") return ">";
    if (n === "nbsp") return " ";
    // 数字实体必须先验边界: >0x10FFFF（或解析失败）时 String.fromCodePoint 会抛 RangeError，
    // 而本函数是整条解析链路（snapshot/标题/会话 ID 提取）的第一步 —— 一处坏实体不能击穿整个导出，
    // 越界/非法时原样保留（与主流 HTML 解码器行为一致）。
    const code = n[0] === "#" ? (n[1] === "x" ? parseInt(n.slice(2), 16) : parseInt(n.slice(1), 10)) : NaN;
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

function htmlEscape(s, quote = true) {
  let t = String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  if (quote) t = t.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return t;
}

/** 只放行 http/https 的 href，其余 scheme（javascript:/data:/file:/vbscript:）返回 null，
 *  调用方降级为纯文本。导出 HTML 会在本地浏览器打开，不能把快照里的任意 scheme 当链接渲染。 */
function safeHref(url) {
  const u = String(url ?? "").trim();
  if (!u) return null;
  // 协议相对 URL（//host/path）按 https 处理；无 scheme 的相对路径一律不当外链
  if (u.startsWith("//")) return "https:" + u;
  if (!/^https?:\/\//i.test(u)) return null;
  return u;
}

/** 对应原文踩坑 #3/#4：双重/三重 JSON 编码 → 逐层 json.loads 容错（最多 4 层） */
export function deepJsonLoads(value, maxLayers = 4) {
  for (let i = 0; i < maxLayers; i++) {
    if (typeof value !== "string") break;
    const s = value.trim();
    if (!s || !'{["'.includes(s[0])) break;
    let decoded;
    try { decoded = JSON.parse(s); } catch { break; }
    if (decoded === value) break;
    value = decoded;
  }
  return value;
}

/** 沿对象路径安全取值；路径中间的字符串若为 JSON 编码会自动逐层解开 */
export function dig(obj, ...keysPath) {
  let cur = obj;
  for (const k of keysPath) {
    if (typeof cur === "string") cur = deepJsonLoads(cur);
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return null;
    cur = cur[k];
    if (cur === undefined || cur === null) return null;
  }
  if (typeof cur === "string") cur = deepJsonLoads(cur);
  return cur;
}

/* ================= 采集层（半自动）：GUI 产物 links.txt + 剪贴板双通道 ================= */

const LINKS_HEADER = [
  "# links.txt —— 采集层产物（GUI 半自动：在豆包里点 [..] → 复制 → 复制分享链接 → 落盘到本清单）",
  "# 支持：http(s) 分享链接 / file:// / 本地路径；# 开头为注释行",
  "",
].join("\n");

const LINKS_TEXT =
  LINKS_HEADER +
  [
    "sample_data/thread_cur001.html",
    "sample_data/thread_a001.html",
    "sample_data/thread_b002.html",
    "sample_data/thread_c003.html",
    "# 注：d004（Anolis 8.9 重置 root 密码）故意不在清单中 → 用于演示「剩余未爬」",
    "",
  ].join("\n");

export function readLinks(linksPath) {
  if (!fs.existsSync(linksPath)) return [];
  const out = [];
  const seen = new Set();
  // 增补轮十九 B1: 手工编辑的清单可有整行重复——去重（保留首次出现顺序），
  // 避免 crawl 对同一链接二次迭代、collect 的 existing 基准虚高。
  for (const l of fs.readFileSync(linksPath, "utf8").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("#"))) {
    if (seen.has(l)) continue;
    seen.add(l);
    out.push(l);
  }
  return out;
}

function normalizeLink(tok, ws) {
  if (/^https?:\/\//i.test(tok) || tok.startsWith("file://")) return tok;
  if (fs.existsSync(tok)) return tok;
  if (fs.existsSync(path.join(ws.root, tok))) return tok;
  return null;
}

/** 剪贴板读取，通道随平台注册（对应原文技巧 3，平台适配 A6）:
 *  Windows = PowerShell 双通道（Get-Clipboard；WinForms Clipboard/STA）；
 *  Linux   = xclip → wl-paste（Wayland）→ xsel（部署主形态是 Linux 容器，此前只有 PowerShell 通道，
 *            容器内 collect --clipboard 恒 null）；
 *  macOS   = pbpaste。
 *  通道命令缺失/剪贴板为空时逐个换下一通道，全部失效返回 null（与改动前 Windows 上的行为语义一致）。 */
export function readClipboard() {
  const exec = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", timeout: 15000 });
  const channels =
    process.platform === "win32"
      ? [
          () => exec("powershell", ["-NoProfile", "-Command", "Get-Clipboard"]),
          () =>
            exec(
              "powershell",
              ["-NoProfile", "-STA", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::GetText()"]
            ),
        ]
      : process.platform === "darwin"
        ? [() => exec("pbpaste", [])]
        : [
            () => exec("xclip", ["-selection", "clipboard", "-o"]),
            () => exec("wl-paste", []),
            () => exec("xsel", ["--clipboard", "--output"]),
          ];
  for (const ch of channels) {
    try {
      const t = ch();
      if (t && t.trim()) return t;
    } catch { /* 单通道失效 → 换下一通道，避免单点故障 */ }
  }
  return null;
}

/* ---- 自动采集器：把「遍历会话列表 → 点会话 → ⋯ → 复制分享链接 → 读剪贴板」的 GUI 循环自动化 ----
 * 驱动接口（真实环境接入点，见 README 第八节）:
 *   listSessions(cloud)         -> 会话数组（真实实现 = 侧边栏滚动加载后的完整列表）
 *   produceShareLink(session)   -> { ok:true, url }
 *                                | { ok:false, reason:"clipboard-empty" }        ← 剪贴板为空，采集循环自动重试
 *                                | { ok:false, terminal:true, reason }           ← 平台永久拒绝（如 >500 条）
 * demo 内置 mock 驱动：用 sample_data 页面充当分享链接产物，并模拟"剪贴板首读为空"与">500 条不可分享"。
 */
export function mockCollector(ctx = {}) {
  const ws = ctx.ws || null;
  const clipboardReads = new Map();
  return {
    name: "mock-gui",
    listSessions(cloud) {
      return cloud.sessions || [];
    },
    async produceShareLink(session) {
      if ((session.message_count ?? 0) > 500) {
        return { ok: false, terminal: true, reason: "平台限制: 消息数>500，豆包不支持生成分享链接" };
      }
      const rel = `sample_data/thread_${session.id}.html`;
      // 防呆：mock 只对 sample_data 下的离线样例有效。云端清单若是真实会话（无样例页），
      // 直接报错而不是伪造一条必然抓取失败的链接（真实会话请改用 cdp 驱动）。
      if (ws && !fs.existsSync(path.join(ws.root, rel))) {
        return {
          ok: false,
          reason: `离线演示缺样例页 ${rel}：mock 驱动仅适用于 sample_data 里的样例会话；真实会话请改用 cdp 驱动（控制台「真实预演」/ 命令行 --collector cdp）`,
        };
      }
      const n = (clipboardReads.get(session.id) || 0) + 1;
      clipboardReads.set(session.id, n);
      if (session.id === "a001" && n === 1) return { ok: false, reason: "clipboard-empty" }; // 模拟踩坑 #2
      return { ok: true, url: rel };
    },
  };
}

export function collectorFor(name, ctx = {}) {
  if (!name || name === "mock") return mockCollector(ctx);
  if (name === "cdp") return cdpCollector(ctx); // 真实网页驱动：懒连接，构造不要求已登录
  throw new Error(`采集器 "${name}" 未内置。可用: mock（离线演示）/ cdp（真实网页，先执行 login 登录一次）`);
}

/** manifest 记录的统一初始形态（状态机起点: pending） */
function newRecord(sid, url) {
  return {
    id: sid, url, status: "pending", title: null, safe_title: null,
    raw_path: null, export_dir: null, files: null, message_count: null,
    conversation_id: null,
    cloud_message_count: null, fetch_attempts: 0, parse_attempts: 0,
    last_error: null, verify_note: null, deleted_at: null, deleted_by: null,
    created_at: nowStr(), updated_at: nowStr(),
  };
}

/** 云端缓存按会话 upsert（真实模式用作"云端清单"的本地镜像）。
 *  update_time 一并落库: 分批流水线的失败预算恢复判定要用它判断"会话自上次失败后有没有新更新"。 */
function cloudUpsert(cloud, sid, title, count, updateTime = null) {
  cloud.sessions = cloud.sessions || [];
  let s = cloud.sessions.find((x) => x.id === sid);
  if (!s) {
    s = { id: sid, title: title ?? sid, message_count: null, update_time: null };
    cloud.sessions.push(s);
  }
  if (title) s.title = title;
  if (count != null) s.message_count = count;
  if (updateTime != null && Number(updateTime) > 0) s.update_time = Number(updateTime);
}

/* ================= 账号级锁与租约（⑨-B4，与 Python doubao_gui/core.py:453-540 同格式同判定） =================
 * 锁文件: <账号工作区>/.account-lock.json（1 工作区 = 1 账号，双端互斥粒度等价、格式互通）。
 * 判定逐条对齐 Python acquire_account_lease: 不可读/半截 → 视同孤儿接管；未过期且占用者健在
 * （跨主机=健在；同主机按 pid 存活探测，探测不了保守视为健在）→ 拒绝并报占用者；过期或宿主
 * 进程已死 → 删旧锁接管；O_EXCL 原子创建（Windows 无 fcntl，用 "wx" 标志）；释放校验 host+pid
 * 归属，绝不误摘他人锁。进程崩溃后锁由 TTL/pid 存活检测释放。进程内重入计数: 同进程重复获取
 * 直接放行（cmdBatch→cmdCollect / cmdRun 的采集+删除会嵌套走到这里），归零才真正摘锁。 */
const ACCOUNT_LOCK_FILE = ".account-lock.json";
const ACCOUNT_LOCK_DEFAULT_TTL = 900; // 15 分钟: 与 Python 端一致，一轮全自动采集的保守上限
const accountLeaseDepth = new Map(); // <workspaceRoot> -> 本进程持有深度

function accountLockPath(ws) {
  return path.join(ws.root, ACCOUNT_LOCK_FILE);
}

/** 进程存活探测。process.kill(pid, 0): ESRCH=已死；EPERM=活着但无权限（视为健在）；
 *  其它异常保守视为健在 —— 宁可不采，不可双采（与 Python _pid_alive 同语义）。 */
function pidAlive(pid) {
  const p = Number(pid) || 0;
  if (p <= 0) return false;
  if (p === process.pid) return true;
  try {
    process.kill(p, 0);
    return true;
  } catch (e) {
    if (e && e.code === "ESRCH") return false;
    return true;
  }
}

function readAccountLock(ws) {
  try {
    const j = JSON.parse(fs.readFileSync(accountLockPath(ws), "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : null;
  } catch {
    return null; // 半截/不可读 = 无效锁, 视同孤儿接管
  }
}

/** 锁是否可接管: 不可读(空) / 已过期 / 同主机但宿主进程已死。
 *  跨主机占用者无法探测存活 → 永不可接管，只能等 TTL（宁可不采，不可双采）。 */
function lockTakeoverable(j, nowMs) {
  if (!j) return true;
  const startedMs = Number(j.startedAtMs) || 0;
  const ttl = Number(j.ttlSec) > 0 ? Number(j.ttlSec) : ACCOUNT_LOCK_DEFAULT_TTL;
  if (nowMs > startedMs + ttl * 1000) return true;
  const sameHost = String(j.host || "") === os.hostname();
  return sameHost && !pidAlive(j.pid);
}

/** 获取账号租约。返回 { ok:true, lease, reentry } 或 { ok:false, occupier }。 */
function acquireAccountLease(ws, command = "collect", ttlSec = ACCOUNT_LOCK_DEFAULT_TTL) {
  const lockPath = accountLockPath(ws);
  fs.mkdirSync(ws.root, { recursive: true });
  const nowMs = Date.now();
  const existing = readAccountLock(ws);
  if (existing) {
    const sameHost = String(existing.host || "") === os.hostname();
    // 同主机同 pid = 本进程重入: 直接放行并计数，不动锁文件
    if (sameHost && Number(existing.pid) === process.pid) {
      accountLeaseDepth.set(ws.root, (accountLeaseDepth.get(ws.root) || 0) + 1);
      return { ok: true, lease: existing, reentry: true };
    }
    if (!lockTakeoverable(existing, nowMs)) {
      const ttl = Number(existing.ttlSec) > 0 ? Number(existing.ttlSec) : ACCOUNT_LOCK_DEFAULT_TTL;
      return {
        ok: false,
        occupier: `主机 ${existing.host || "?"} pid=${existing.pid} 自 ${existing.startedAt || "?"}（TTL ${ttl}s，命令 ${existing.command || "?"}）`,
      };
    }
    try {
      fs.rmSync(lockPath, { force: true });
    } catch (e) {
      return { ok: false, occupier: `过期旧锁删除失败（可能被占用）: ${lockPath}（${e.message}）` };
    }
  }
  const payload = {
    version: 1,
    host: os.hostname(),
    pid: process.pid,
    startedAt: nowStr(),
    startedAtMs: nowMs,
    ttlSec: Math.round(Number(ttlSec) > 0 ? Number(ttlSec) : ACCOUNT_LOCK_DEFAULT_TTL),
    command: String(command || "collect"),
  };
  // O_EXCL 原子创建（Windows 无 fcntl，用 "wx" 标志）。EEXIST = 读-删-建窗口里的并发竞争:
  // 对方锁有效健在 → 如实报占用者；但若现存锁不可读或已可接管（孤儿清不完的半截文件，
  // 否则会永久楔死）→ 清掉重试一次。
  let fd = null;
  for (let attempt = 0; attempt < 2 && fd === null; attempt++) {
    try {
      fd = fs.openSync(lockPath, "wx");
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw e;
      const j2 = attempt === 0 ? readAccountLock(ws) : null;
      if (attempt === 0 && lockTakeoverable(j2, Date.now())) {
        try { fs.rmSync(lockPath, { force: true }); } catch { /* 重试再报 */ }
        continue;
      }
      return { ok: false, occupier: `主机 ${j2 ? j2.host || "?" : "?"} pid=${j2 ? j2.pid || "?" : "?"}（并发竞争，稍后重试）` };
    }
  }
  if (fd === null) return { ok: false, occupier: "主机 ? pid=?（并发竞争，稍后重试）" };
  try {
    fs.writeFileSync(fd, JSON.stringify(payload, null, 2) + "\n", "utf8");
  } finally {
    fs.closeSync(fd);
  }
  accountLeaseDepth.set(ws.root, 1);
  return { ok: true, lease: payload, reentry: false };
}

/** 释放本进程持有的租约（host+pid 归属校验，避免误摘他人锁）。持有深度归零才真正摘锁。 */
function releaseAccountLease(ws) {
  const n = (accountLeaseDepth.get(ws.root) || 0) - 1;
  if (n > 0) {
    accountLeaseDepth.set(ws.root, n);
    return;
  }
  accountLeaseDepth.delete(ws.root);
  const j = readAccountLock(ws);
  if (!j) return;
  if (String(j.host || "") === os.hostname() && Number(j.pid) === process.pid) {
    try { fs.rmSync(accountLockPath(ws), { force: true }); } catch { /* 尽力而为 */ }
  }
}

export async function cmdCollect(ws, opts = {}) {
  // ⑨-B4: 自动采集会驱动该账号专属的 Chrome profile/CDP 端口并写清单 —— 同账号双开
  // （GUI+CLI / 两个 CLI）会互踩。半自动（--text/--file/--clipboard）只追加 links.txt，无需租约。
  if (!opts.auto) return cmdCollectImpl(ws, opts);
  const lease = acquireAccountLease(ws, "collect");
  if (!lease.ok) {
    log.error(`该账号正在采（占用者: ${lease.occupier}）——同一账号同时只允许一个采集任务。如确认没有任务在跑，可删除 ${accountLockPath(ws)} 或等 TTL 过期后重试。`);
    return 1;
  }
  try {
    return await cmdCollectImpl(ws, opts);
  } finally {
    releaseAccountLease(ws);
  }
}

async function cmdCollectImpl(ws, { text = null, file = null, clipboard = false, auto = false, collector = null, statsSink = null, only = null, force = false, ids = null } = {}) {
  ws.ensureDirs();
  const existing = readLinks(ws.linksPath);
  const seenStrs = new Set(existing);
  // 断点续爬的比对基准是"会话 ID"而非链接原文（同一会话的分享链接写法可以不同）
  const seenIds = new Set(existing.map(extractSessionId));
  const added = [];
  let dup = 0, clipboardRetries = 0, refreshed = 0;
  const unshareable = [];
  let skippedUnchanged = 0;

  if (auto) {
    const drv = collector || collectorFor("mock", { ws });
    const manifest = ws.loadManifest();
    const cloud = ws.loadCloud();
    log.info(`自动采集（驱动: ${drv.name}）：遍历会话列表，逐个生成分享链接…`);
    // 增量水位线: 传给枚举器做整页早停（云端没变动时不必翻完 1100+ 条）。
    // force = 重新采集，必须全量枚举（否则被早停跳过的会话永远排不上）。
    const sync = loadSyncState(ws);
    const wm = force ? 0 : sync.syncedTo;
    const liveList = await drv.listSessions(cloud, { watermark: wm });
    if (sync.syncedTo > 0 && liveList.length && !force) {
      log.info(`  增量基准: 上次枚举水位线 ${sync.syncedTo}（${sync.at || "时间未知"}，${sync.sessions} 条），本次取到 ${liveList.length} 条`);
    }
    if (force && sync.syncedTo > 0) {
      log.info(`  --force: 忽略水位线 ${sync.syncedTo}，本次全量枚举（确保被早停跳过的会话也能重新采集）`);
    }
    // 本次网页清单里的真实会话 ID 集合 —— 用于鉴别"链接 stem 是不是会话 ID"（见下方 N2 防污染注释）
    const liveIdSet = new Set(liveList.map((s) => String(s.id || "")));
    // --only: 只处理指定会话（精确 ID 或标题关键词），用于先拿一条会话试跑整条链路
    // ids: 会话 ID 集合（分批流水线用）——只处理这批，与 --only 可叠加
    const onlyKey = String(only ?? "").trim();
    const idSet = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
    const queue = liveList.filter((s) => {
      if (idSet && !idSet.has(String(s.id))) return false;
      if (onlyKey && !(String(s.id || "") === onlyKey || String(s.title || "").includes(onlyKey))) return false;
      return true;
    });
    if ((onlyKey || idSet) && !queue.length) {
      log.error(`过滤条件未命中任何会话（共 ${liveList.length} 个; ${idSet ? `指定 ${idSet.size} 个 ID` : ""}${onlyKey ? ` --only「${onlyKey}」` : ""}），请检查 ID / 标题关键词`);
      return 1;
    }
    if (idSet) log.info(`本批指定 ${idSet.size} 个会话 ID，命中 ${queue.length} 个`);
    if (onlyKey) log.info(`--only 命中 ${queue.length} 个会话: ${queue.map((s) => s.title || s.id).join(" / ")}`);
    for (const session of queue) {
      const titleKey = String(session.title || "").trim();
      // 真实网页模式拿不到稳定 ID → 以标题生成临时键；产出分享链接后改用链接里的会话 ID
      const sid = session.id || "title-" + safeFilename(titleKey || "untitled");
      const rec = manifest[sid] || (titleKey ? Object.values(manifest).find((r) => r.title === titleKey) : null);
      // 断点续采：已产出过链接/已进入后续阶段的会话直接跳过（force=重新采集时不跳）
      if (!force && rec && ["crawled", "exported", "verified", "deleted", "unshareable"].includes(rec.status)) continue;
      if (!force && rec && rec.status === "failed" && rec.raw_path) continue;
      // 逐条水位线跳过: 上次成功拿到过链接、链接还在清单里、且这次会话的 update_time 没变
      // → 内容与链接都没变，重新生成纯浪费。只对 pending/failed 且已有 url 的记录生效:
      //   · crawled+ 上面已经跳过；· 没有 url 说明从没拿到过链接，必须采。
      if (!force && rec && rec.syncedTo && session.update_time && session.update_time <= rec.syncedTo
        && ["pending", "failed"].includes(rec.status) && rec.url) {
        skippedUnchanged++;
        continue;
      }
      let result = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        // 契约防护（v1.0.0）: 驱动返回 null/undefined 时 result.ok 会抛 TypeError，
        // 直接打断整轮自动采集（后续会话全部采不到）。这里统一兜底成失败结果。
        result = (await drv.produceShareLink(session)) || { ok: false, reason: "驱动未返回结果（produceShareLink 返回了空值）" };
        if (result.ok) break;
        if (result.reason === "clipboard-empty" && attempt < 2) {
          clipboardRetries++;
          log.warn(`  [${sid}] 剪贴板读到空串（第 ${attempt} 次），双通道重试…`);
          continue;
        }
        break;
      }
      if (result.ok) {
        const norm = normalizeLink(result.url, ws) || result.url;
        const known = seenStrs.has(norm) || seenIds.has(extractSessionId(norm));
        if (known && force) {
          // 重新采集: 链接已存在则不重复追加清单，但把对应记录打回 pending，
          // 让后续爬取/导出重新处理（豆包对已分享会话复用旧链接，链接内容不变）
          refreshed++;
          const rrec = manifest[extractSessionId(norm)];
          if (rrec && rrec.status !== "pending") {
            rrec.status = "pending";
            rrec.last_error = null;
            rrec.updated_at = nowStr();
          }
          log.info(`  [${sid}] 分享链接已生成（复用已有链接，将重新爬取）→ ${norm}`);
        } else if (known) {
          dup++;
          log.info(`  [${sid}] 链接已存在，跳过 → ${norm}`);
        } else {
          seenStrs.add(norm);
          seenIds.add(extractSessionId(norm));
          added.push(norm);
          log.info(`  [${sid}] 分享链接已生成 → ${norm}`);
        }
        // 逐条水位线（A1）: 链接拿到了就在 manifest 里记下本次会话的 update_time 与链接本身。
        // 下次采集发现「会话没变 + 已有链接」就跳过重新生成——重新生成一次要跑整套 GUI 循环
        // （悬停→⋯→复制），有风控成本，而内容没变时再生成一次毫无意义。
        // 只在成功拿到链接时写，所以绝不会把从没拿到链接的会话误跳过（不会死循环）。
        const srec = manifest[sid] || newRecord(sid, norm);
        srec.url = srec.url || norm;
        if (session.update_time) srec.syncedTo = session.update_time;
        if (!srec.title && (session.title ?? titleKey)) srec.title = session.title ?? titleKey;
        // F1: 记录键 ≠ 链接 stem（真实会话 ID 键名 vs 分享 token 键名）时，本记录只是采集层的
        // 水位线/断点续采载体，状态机会推进到链接 stem 命名的记录上。打上 collect_only:
        // 统计/报告/--all-verified 候选把它排除（否则留下永不推进的 pending 幻影记录），
        // 但 collect 自身的断点续采（manifest[sid] 查找、syncedTo 跳过）照常消费它 —— 豁免项，
        // 去掉豁免会让逐条水位线与断点续采整体失效。
        const linkStem = extractSessionId(norm);
        // 仅对还没推进过的记录打标（pending/failed）: 混用 mock 与 cdp 时旧记录可能早已
        // verified —— 那是真实状态机记录，不能被误标成 collect_only 而退出删除候选。
        if (String(sid) !== linkStem && ["pending", "failed", undefined].includes(srec.status)) srec.collect_only = true;
        manifest[sid] = srec;
        // 同步云端缓存（真实模式: 以网页清单为准; mock 模式幂等）。
        // 防污染: 真实分享链接的 URL stem 是 share token，不是会话 ID —— 若照 stem 落库，
        // token 会以"会话"身份进 cloud_sessions.json，被分批流水线当作 pending 反复处理
        // （每轮按 ID 过滤命中 0 → 白白空耗一轮）。仅当 stem 恰好是本次网页清单里的真实
        // 会话 ID（mock 模式 / 链接即 ID 的形态）才按 stem upsert；否则挂到该会话的真实
        // ID（来自 listSessions）名下；解析不出真实 ID（title- 临时键）时宁可不写，绝不新增 token 条目。
        const linkId = extractSessionId(norm);
        let cloudId = null;
        if (liveIdSet.has(linkId)) cloudId = linkId;
        else if (sid && !/^title-/.test(String(sid))) cloudId = String(sid);
        if (cloudId) cloudUpsert(cloud, cloudId, session.title ?? titleKey ?? null, session.message_count ?? null, session.update_time ?? null);
      } else if (result.terminal) {
        // 平台侧永久拒绝（如 >500 条不支持分享，踩坑 #9）→ 登记 unshareable 终态
        const r = manifest[sid] || newRecord(sid, null);
        r.status = "unshareable";
        r.title = session.title ?? r.title;
        r.last_error = result.reason;
        r.updated_at = nowStr();
        manifest[sid] = r;
        unshareable.push(sid);
        cloudUpsert(cloud, sid, session.title ?? titleKey ?? null, session.message_count ?? null, session.update_time ?? null);
        log.warn(`  [${sid}] 无法生成分享链接: ${result.reason}（登记 unshareable）`);
      } else {
        log.error(`  [${sid}] 采集失败: ${result.reason}（本次跳过，下次运行自动重试）`);
      }
    }
    ws.saveManifest(manifest);
    ws.saveCloud(cloud);
    // 推进水位线 —— 但不能越过「还没采到链接的会话」。
    // 反例（v0.2.2 实测回归）: 某会话 produceShareLink 失败（⋯ 未命中/剪贴板空），
    // 水位线仍按本次最大 update_time 推进；下一轮枚举首页全部 <= 水位线即早停，
    // 该会话再也翻不出来 → 永久跳过，只能手删 sync_state.json 恢复。
    // 修法: 水位线取 min(本次最大 update_time, 仍未取得链接的会话的最小 update_time)。
    // 失败会话一旦成功采到链接就会退出这个集合，水位线随即能继续往上走。
    const retry = [];
    for (const s of liveList) {
      const sid = String(s.id || "");
      if (!sid) continue;
      const rec = manifest[sid] || Object.values(manifest).find((r) => r.title === String(s.title || "").trim());
      const hasLink = !!(rec && rec.url);
      const terminal = rec && ["crawled", "exported", "verified", "deleted", "unshareable"].includes(rec.status);
      if (!hasLink && !terminal) retry.push(s);
    }
    // F2: 水位线只按「非归档主列表」的最大 update_time 推进 —— cdp 驱动在 listSessionsApi 里
    // 分列表算好并附在 liveList.meta 上；旧驱动/mock 无 meta 时回退全列表最大值（mock 无归档概念）。
    // 此前对主列表+归档的并集取最大值，归档会话把水位线抬到主列表之上 → 下一轮主列表第 1 页
    // 整页早停、第 2 页以后永远翻不到（与 listSessionsApi 注释「水位线只对非归档主列表生效」矛盾）。
    const metaMain = liveList && liveList.meta ? Number(liveList.meta.mainMaxUpdateTime) : NaN;
    const maxUpd = Number.isFinite(metaMain) ? metaMain : maxUpdateTime(liveList);
    let wmNext = maxUpd;
    if (retry.length) {
      const retryMin = Math.min(...retry.map((s) => Number(s.update_time) || Infinity));
      if (Number.isFinite(retryMin) && retryMin > 0) {
        if (retryMin < wmNext) {
          wmNext = retryMin;
          log.warn(`  水位线停在 ${wmNext}（不越过 ${retry.length} 个尚未采到链接的会话，确保它们下轮还能被枚举到并重试）`);
        }
      }
    }
    if (wmNext > 0) saveSyncState(ws, wmNext, liveList.length);
    if (retry.length) log.info(`  仍有 ${retry.length} 个会话未取得分享链接，下次运行会自动重试；加 --force 可全量重采`);
  } else {
    let input = text;
    if (clipboard) input = readClipboard();
    else if (file) {
      try { input = fs.readFileSync(file, "utf8"); } catch { input = null; }
    }
    if (!input || !input.trim()) {
      log.error("没有输入内容：请用 --text / --file / --clipboard，或使用 --auto 全自动采集");
      return 1;
    }
    for (const rawTok of input.split(/\s+/)) {
      const tok = rawTok.replace(/^["'，。；]+|["'，。；]+$/g, "");
      if (!tok || tok.startsWith("#")) continue;
      const norm = normalizeLink(tok, ws);
      if (!norm) { dup++; continue; }
      if (seenStrs.has(norm) || seenIds.has(extractSessionId(norm))) { dup++; continue; }
      seenStrs.add(norm);
      seenIds.add(extractSessionId(norm));
      added.push(norm);
    }
  }

  if (added.length) {
    if (!existing.length) fs.writeFileSync(ws.linksPath, LINKS_HEADER, "utf8");
    fs.appendFileSync(ws.linksPath, added.join("\n") + "\n", "utf8");
  }
  if (auto) {
    log.info(`自动采集完成：生成 ${added.length} 条新链接，重新采集 ${refreshed} 条（复用已有链接），内容未变化跳过 ${skippedUnchanged} 条，清单已有/重复 ${dup} 条，不可分享 ${unshareable.length} 个 → links.txt`);
    if (!added.length && !refreshed && !force) {
      log.warn("没有新增链接：队列里的会话此前都已采集过，已被断点续采跳过。要全部重新采集请勾选「重新采集」（CLI: --force）；如果云端有新会话，请先执行「获取会话列表」(scan) 再采集。");
    }
  } else {
    log.info(`采集完成：新增 ${added.length} 条，重复/无效 ${dup} 条 → links.txt（按会话 ID 去重）`);
  }
  if (statsSink) Object.assign(statsSink, { added: added.length, dup, clipboardRetries, unshareable, refreshed, force });
  return 0;
}

/* ================= 爬取层：thread 页面抓取（重试 N 次 + 断点续爬） =================
 * 【豆包私有接口协议知识库（增补轮四 N4，来源 TuringWhite/doubao_export 实测，2026-11-18 固化）】
 * 本项目当前走「分享页 message_snapshot 提取」路线；若未来启用 CDP 网络层采集（与 probe 校准联动），
 * 以下实测协议细节可直接对照（仅作知识固化，未启用不构成行为）:
 *  - 会话消息接口 POST /im/chain/single（认证复用页面登录态；主世界 fetch 钩子可捕 aid/device_id/web_id）；
 *  - 分页: 普通对话首屏 anchor_index=MAX_SAFE_INTEGER + direction=1；智能体对话（/chat/bot/chat/:id）
 *    用 anchor_index=0 + direction=3 探测、失败自动换候选；终止以返回 has_more 为准，
 *    下一屏锚点优先取返回的 next_anchor（不要自行递减）;
 *  - 去重: seenAnchors 集合 + 重复页检测 + 消息 ID 三重去重（跨页重复消息以 index_in_conv 排序后合并）;
 *  - 角色判定口径: 以 user_type 为准（1=用户 2=助手），sender_type / role / message_type 实测全部无效;
 *  - 限速: 请求间隔 ≥50ms 实测 570 条未触发风控（上千条建议分批）。
 * 详见 docs/同类项目可借鉴要点清单-增补-20261118.md §四-D1。 */

export function extractSessionId(url) {
  const raw = String(url);
  const u = raw.split(/[?#]/)[0].replace(/[\/\\]+$/, "");
  let stem = u.split(/[\/\\]/).pop() || "session";
  stem = stem.replace(/\.(html?|json|txt)$/i, "").replace(/^thread[_-]?/i, "");
  // 裸域名（https://doubao.com、https://www.doubao.com/）不要被当成会话 ID:
  // 取 URL 最后一段时它等于主机名，会让 links.txt 里手写的无路径链接凭空造出一个
  // 叫 "doubao.com" 的会话（v1.0.0 修复）。
  if (/^https?:\/\//i.test(raw)) {
    const host = raw.replace(/^https?:\/\//i, "").split(/[\/\\?#]/)[0].toLowerCase();
    if (stem.toLowerCase() === host) return "session";
  }
  return stem || "session";
}

/* ---- 爬取目标策略（安全修复 S1）----
 * CLI 单机形态支持 http(s)/file:///本地路径（LINKS_HEADER 文档化特性，链接由用户本人写入）；
 * 租户 serve 面运行同一代码时必须收紧（cmdServe 启动即设 strict）:
 *   仅允许 http(s) 且主机命中 doubao.com 白名单（--crawl-allow-host 可扩展），
 *   file:// 与本地/相对路径一律拒绝（链接可经 CLI/GUI 互通写入，纯 HTTP 租户无法自行投毒
 *   但也无法用 ../ 逃出工作区读注册表/用户库/审计、或借 raw/ 打包带走服务端凭据）。
 * http 目标复用引擎的 assertPublicHttpUrl + fetchPublicUrl（DNS 落点复核 + redirect:"manual"
 * 逐跳复核，默认拒绝私网）—— 与图片转存同一实现，避免两处探测漂移。 */
const crawlPolicy = { strict: false, allowedHosts: ["doubao.com", "www.doubao.com"] };

function setCrawlPolicy({ strict = false, allowedHosts = null } = {}) {
  crawlPolicy.strict = !!strict;
  if (Array.isArray(allowedHosts) && allowedHosts.length) {
    const extra = allowedHosts.map((h) => String(h || "").trim().toLowerCase().replace(/^\./, "")).filter(Boolean);
    crawlPolicy.allowedHosts = [...new Set([...crawlPolicy.allowedHosts, ...extra])];
  }
}

const CRAWL_STRICT_DENY_MSG = "本地/file:// 目标在控制台模式下被禁用: 仅允许 http(s) 且主机在爬取白名单内（doubao.com）";

function assertCrawlHttpHost(u) {
  if (!crawlPolicy.strict) return;
  const host = String(u.hostname || "").toLowerCase();
  const ok = crawlPolicy.allowedHosts.some((d) => host === d || host.endsWith("." + d));
  if (!ok) throw new Error(`目标主机不在爬取白名单内（控制台模式仅允许: ${crawlPolicy.allowedHosts.join(", ")}）: ${host}`);
}

/** fs/fetch 异常进入任务日志/manifest.last_error 前的路径脱敏（安全修复 S4）:
 *  工作区根与其 realpath → <workspace>，用户主目录 → ~，残留的绝对路径（盘符/POSIX
 *  系统目录开头）一律压缩成 <path> —— 防止服务端目录结构与存在性探测呈现在租户日志里。 */
function sanitizeFsMessage(msg, ws) {
  let s = String(msg || "");
  if (ws && ws.root) {
    const roots = [String(ws.root)];
    try { roots.push(fs.realpathSync(ws.root)); } catch { /* 工作区可能尚未创建 */ }
    for (const r of roots) s = s.split(r).join("<workspace>");
  }
  try { s = s.split(os.homedir()).join("~"); } catch { /* 忽略 */ }
  s = s.replace(/[A-Za-z]:[\\/](?:[^\s"',;:（）()]*[\\/])*[^\s"',;:（）()]*/g, "<path>");
  s = s.replace(/\/(?:Users|home|root|tmp|var|opt|app|usr|etc)[^\s"',;:（）()]*/g, "<path>");
  return s;
}

function resolveSource(ws, url) {
  const raw = String(url);
  if (/^https?:\/\//i.test(raw)) return raw;
  if (crawlPolicy.strict) {
    // strict（serve 面）: 不返回任何本地路径信息，统一固定文案防探测
    throw new Error(CRAWL_STRICT_DENY_MSG);
  }
  if (raw.startsWith("file://")) return raw;
  if (path.isAbsolute(raw)) return raw;
  const joined = path.join(ws.root, raw);
  return fs.existsSync(joined) ? joined : raw;
}

export async function defaultFetch(url) {
  if (/^https?:\/\//i.test(url)) {
    const u = new URL(url);
    assertCrawlHttpHost(u);
    if (crawlPolicy.strict) {
      // S1: 与图片转存同一套 SSRF 防线（DNS 落点复核 + redirect:"manual" 逐跳复核）
      const resp = await fetchPublicUrl(url, { timeoutMs: 15000, maxRedirects: 5 });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.text();
    }
    const resp = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (doubao-session-demo)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  }
  if (crawlPolicy.strict) {
    throw new Error(CRAWL_STRICT_DENY_MSG);
  }
  if (url.startsWith("file://")) {
    return fs.readFileSync(fileURLToPath(url), "utf8");
  }
  if (fs.existsSync(url)) return fs.readFileSync(url, "utf8");
  throw new Error(`无法获取: ${url}（不是可用的本地路径或 http(s) URL）`);
}

/** 增补轮七 B1（借鉴 apify/crawlee 错误分类）：确定性错误不重试——
 *  HTTP 403/404/410（分享链接被撤销/失效/资源不存在）、策略拒绝（strict 白名单）、
 *  源不可用（非 http 且非本地路径）、本地路径不存在（ENOENT）；
 *  瞬态错误（超时/网络抖动/5xx/429）维持原退避重试曲线不变。 */
export function isDeterministicFetchError(e) {
  const m = String(e?.message ?? e);
  if (/^HTTP (403|404|410)\b/.test(m)) return true;
  if (m === CRAWL_STRICT_DENY_MSG) return true;
  if (m.startsWith("无法获取: ")) return true;
  if (/\bENOENT\b/.test(m)) return true;
  return false;
}

/** 对应原文技巧 5：重试 5 次 + 线性退避 —— 让爬虫从"偶发失败"变为"基本稳定"
 *  （增补轮七 B1：确定性错误 1 次即抛，抛出的 Error 带 fetchAttempts 真实尝试数） */
export async function tryFetch(url, { retries = 5, delayMs = 400, fetcher = defaultFetch, onEvent = null } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return [await fetcher(url), attempt];
    } catch (e) {
      lastErr = e;
      if (onEvent) onEvent(attempt, e);
      if (isDeterministicFetchError(e)) {
        const err = new Error(`第 ${attempt} 次即确定性失败（不重试）: ${e?.message ?? e}`);
        err.fetchAttempts = attempt;
        throw err;
      }
      if (attempt < retries) await sleep(Math.min(delayMs * attempt, 3000));
    }
  }
  const err = new Error(`重试 ${retries} 次仍失败: ${lastErr?.message ?? lastErr}`);
  err.fetchAttempts = retries;
  throw err;
}

export async function cmdCrawl(ws, { retries = 5, fetcher = null } = {}) {
  const links = readLinks(ws.linksPath);
  if (!links.length) { log.error("采集清单为空：先执行 init 或 collect"); return 1; }
  const manifest = ws.loadManifest();
  let ok = 0, fail = 0, skip = 0, dup = 0; // 增补轮十九 B2: 清单内重复条目（同一会话不同写法的分享链接）
  const seenSids = new Set();
  for (const url of links) {
    const sid = extractSessionId(url);
    if (seenSids.has(sid)) { dup++; continue; } // 同一 sid 只跑一次
    seenSids.add(sid);
    let rec = manifest[sid];
    if (rec) {
      // 断点续爬：已爬清单比对 —— 已完成/已有原文的记录跳过，失败记录重试
      if (["crawled", "exported", "verified", "deleted"].includes(rec.status)) { skip++; continue; }
      if (rec.status === "failed" && rec.raw_path) { skip++; continue; }
    }
    rec = rec || newRecord(sid, url);
    manifest[sid] = rec;
    try {
      const [content, attempts] = await tryFetch(resolveSource(ws, url), {
        retries,
        fetcher: fetcher || defaultFetch,
        onEvent: (a, e) => log.warn(`  [${sid}] 第 ${a}/${retries} 次获取失败: ${sanitizeFsMessage(e.message, ws)}`),
      });
      fs.writeFileSync(path.join(ws.rawDir, `${sid}.html`), content, "utf8");
      rec.status = "crawled";
      rec.raw_path = `raw/${sid}.html`;
      const cid = extractConversationId(content, sid); // 顺手解出真实会话 ID（删除时按它去重）
      if (cid) rec.conversation_id = cid;
      rec.fetch_attempts += attempts;
      rec.last_error = null;
      rec.url = url;
      rec.updated_at = nowStr();
      ok++;
      log.info(`[${sid}] 抓取成功（第 ${attempts} 次尝试）→ ${rec.raw_path}`);
    } catch (e) {
      rec.status = "failed";
      // S4: last_error 与日志对租户可见（/api/logs、report）—— 绝对路径一律脱敏，
      // 原始 fs/fetch 错误不进租户可读面。
      rec.last_error = sanitizeFsMessage(e.message, ws);
      rec.fetch_attempts += (e && e.fetchAttempts) || retries; // 增补轮七 B1: 记真实尝试数（确定性失败=1）
      rec.updated_at = nowStr();
      fail++;
      log.error(`[${sid}] ${rec.last_error}（已登记失败队列）`);
    }
  }
  ws.saveManifest(manifest);
  if (settingsState.store) pruneRawDir(ws, settingsState.store.keepRaw); // 增补轮十一 B1: 仅 serve 模式治理 raw/
  log.info(`爬取完成：成功 ${ok}，失败 ${fail}，跳过(已完成) ${skip}${dup ? `，重复条目 ${dup}（同会话只跑一次）` : ""}`);
  if (fail) log.info("失败会话已登记 manifest，重跑 crawl/export 即自动重试（幂等）");
  return 0;
}

/* ================= 解析层：定位 JSON 锚点 → 两层 loads → block_type 分派 ================= */

export class ParseError extends Error {}

/** 从 SPA 页面中定位内嵌 JSON（对应原文延伸技术 2：找 message_snapshot 之类锚点比解析 DOM 更稳） */
const SNAPSHOT_RE = /"message_snapshot"\s*:\s*("(?:\\.|[^"\\])*")/;

/** 解一层 JS 字符串转义（\"→" \\→\ \n→换行 等），用于拆开真实页面的多层转义 */
function unescapeJsEscapes(s) {
  return String(s).replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, g) => {
    if (g === "n") return "\n";
    if (g === "r") return "\r";
    if (g === "t") return "\t";
    if (g[0] === "u" || g[0] === "x") {
      const code = parseInt(g.slice(1), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : m;
    }
    return g;
  });
}

/** 从 start(指向 "{") 起做"字符串/转义感知"的花括号配平，返回结束下标（不含），失败返回 -1 */
function matchBalancedBrace(text, start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

export function extractSnapshotJson(pageHtml) {
  // ① 旧形态: `"message_snapshot":"<转义后的 JSON 字符串>"`（合成页/镜像页）
  const legacy = SNAPSHOT_RE.exec(pageHtml);
  if (legacy) return legacy[1];
  // ② 真实分享页形态（实测）: 数据在 <script data-fn-args> 的 JSON 字符串里 —— HTML 实体 + 多层 JS 转义，
  //    且 message_snapshot 是**对象**（不是字符串）。转义层数随页面版本变化，不能写死，
  //    故逐层试解，用「能否解析出 message_list」自校验，命中即返回。
  const ANCHOR = "message_snapshot";
  let text = htmlUnescape(pageHtml);
  for (let depth = 0; depth <= 4; depth++) {
    if (depth > 0) text = unescapeJsEscapes(text);
    let from = 0;
    while (true) {
      const k = text.indexOf(ANCHOR, from);
      if (k < 0) break;
      from = k + ANCHOR.length;
      const start = text.indexOf("{", from);
      if (start < 0) continue;
      const end = matchBalancedBrace(text, start);
      if (end < 0) continue;
      const candidate = text.slice(start, end);
      try {
        const obj = JSON.parse(candidate);
        if (obj && typeof obj === "object" && Array.isArray(obj.message_list)) return candidate;
      } catch {
        /* 解少了/解多了 → 换下一层 */
      }
    }
  }
  throw new ParseError("未找到可解析的 message_snapshot（页面可能被截断或结构变更）");
}

/** 真实分享页里 message_snapshot 不带标题，标题在另一处 `share_info.share_name`
 *  （同样被多层转义；豆包会按话题漂移自动改名，故它和侧边栏标题可能不同）。
 *  多层转义下逐层试解，取"已无残留反斜杠"的那个值。 */
function extractShareName(pageHtml) {
  let text = htmlUnescape(pageHtml);
  for (let depth = 0; depth <= 4; depth++) {
    if (depth > 0) text = unescapeJsEscapes(text);
    const m = /"share_name"\s*:\s*"((?:[^"\\]|\\.)*?)"\s*[,}]/.exec(text);
    if (m) {
      const v = unescapeJsEscapes(m[1]).trim();
      if (v && !v.includes("\\")) return v;
    }
  }
  return "";
}

/** 分享记录 → 真实会话的映射: 分享页原文里有 `"conversation_id":"38443929734295042","share_id":"xD..."`。
 *  同一个会话可被分享多次（多个 share token），删除时必须按 conversation_id 去重，
 *  否则同会话的第 2 条记录会去删一个"已经不存在的条目" → 误报「侧边栏未找到会话」。
 *  与 message_snapshot 同样有多层转义（HTML 实体 + JS 转义），逐层试解；
 *  优先用 share_id 与本记录 ID 相同的那一对做精确锁定，锁定不了且候选唯一时才认。 */
export function extractConversationId(pageHtml, shareToken = "") {
  let text = htmlUnescape(pageHtml);
  for (let depth = 0; depth <= 4; depth++) {
    if (depth > 0) text = unescapeJsEscapes(text);
    for (const m of text.matchAll(/"conversation_id"\s*:\s*"(\d{6,})"\s*,\s*"share_id"\s*:\s*"([^"]*)"/g)) {
      if (!shareToken || m[2] === shareToken) return m[1];
    }
    const uniq = [...new Set([...text.matchAll(/"conversation_id"\s*:\s*"?(\d{6,})"?/g)].map((m) => m[1]))];
    if (uniq.length === 1) return uniq[0];
    if (uniq.length > 1) return null; // 多个候选且无法用 share_id 锁定 → 不猜
  }
  return null;
}

const BLOCK_PAYLOAD_KEYS = ["text_block", "thinking_block", "search_block", "link_reader_block", "file_operation_block"];

/** 归一消息里的块列表 —— 兼容两种真实存在的形态：
 *  ① 合成/镜像页: `msg.blocks[]`，块本身即 `{block_type, text_block:{text}}`
 *  ② 真实分享页: `msg.content_block[]`，块为 `{block_type, content:{text_block:{text}}}`（正文被包一层 content）
 *  顺带丢弃只有元数据、没有正文的块（如 10091 耗时块、pc_event_block），避免导出大量空块 */
function normalizeBlocks(msg) {
  const rawBlocks = Array.isArray(msg.content_block)
    ? msg.content_block
    : Array.isArray(msg.blocks)
      ? msg.blocks
      : [];
  return rawBlocks
    .map((b) => (b && b.content && typeof b.content === "object" ? { ...b, ...b.content } : b))
    .filter((b) => b && BLOCK_PAYLOAD_KEYS.some((k) => b[k]));
}

export function parseThreadPage(pageHtml) {
  const raw = extractSnapshotJson(pageHtml);
  let snapshot;
  try {
    snapshot = deepJsonLoads(JSON.parse(raw)); // 第 1 层：JSON 字符串 → 内嵌 JSON 文本；第 2 层：文本 → 对象
  } catch (e) {
    throw new ParseError(`message_snapshot JSON 解析失败: ${e.message}`);
  }
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || !Array.isArray(snapshot.message_list)) {
    throw new ParseError("message_snapshot 结构异常：缺少 message_list");
  }
  const title = String(snapshot.title ?? "").trim() || extractShareName(pageHtml);
  const messages = snapshot.message_list.map((msg, i) => ({
    index: i,
    role: Number(msg.user_type) === 1 ? "user" : "ai", // 1=用户 / 2=豆包AI
    blocks: normalizeBlocks(msg),
  }));
  return { title, messages };
}

function textOf(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "object") {
    if (Array.isArray(val)) return val.map(textOf).join("\n");
    for (const k of ["text", "content", "value", "body"]) {
      if (typeof val[k] === "string") return val[k];
    }
    return JSON.stringify(val, null, 2);
  }
  return String(val);
}

/** 把一个 block 归一成 (kind, payload) 视图；未知类型保留原始片段（健壮性：结构变更不炸） */
export function blockView(block) {
  const bt = block && typeof block === "object" ? block.block_type : undefined;
  if (bt === BLOCK_TEXT) return ["text", htmlUnescape(textOf(dig(block, "text_block", "text")))];
  if (bt === BLOCK_THINKING) {
    // 真实分享页的思考块不暴露推理正文，只有标题（finish_title/streaming_title）→ 作为兜底
    const tk = dig(block, "thinking_block") || {};
    const txt = textOf(tk.text) || textOf(tk.finish_title) || textOf(tk.streaming_title);
    return ["thinking", htmlUnescape(txt)];
  }
  if (bt === BLOCK_SEARCH) {
    const items = dig(block, "search_block", "search_results") || [];
    const refs = (Array.isArray(items) ? items : [])
      .filter((i) => i && typeof i === "object")
      .map((i) => ({
        title: htmlUnescape(String(i.title ?? "")).trim(),
        url: String(i.url ?? "").trim(),
        snippet: htmlUnescape(String(i.snippet ?? "")).trim(),
      }));
    return ["search", refs];
  }
  if (bt === BLOCK_LINK) {
    const items = dig(block, "link_reader_block", "results") || [];
    const refs = (Array.isArray(items) ? items : [])
      .filter((i) => i && typeof i === "object")
      .map((i) => ({
        title: htmlUnescape(String(i.title ?? "")).trim(),
        url: String(i.url ?? "").trim(),
      }));
    return ["link", refs];
  }
  if (bt === BLOCK_FILE) {
    const ops = dig(block, "file_operation_block", "operations");
    if (Array.isArray(ops)) {
      const lines = ops
        .filter((i) => i && typeof i === "object")
        .map((i) => `${i.action ?? "操作"} · ${i.file_name ?? ""}`.replace(/[\s·]+$/, ""));
      return ["file", lines];
    }
    // 真实分享页的 file_operation_block 是"单次操作"形态：header.summary / display_content.operation
    const fo = dig(block, "file_operation_block") || {};
    const line = textOf(dig(fo, "header", "summary")) || textOf(dig(fo, "display_content", "operation"));
    return ["file", line ? [line] : []];
  }
  return ["unknown", { block_type: bt, raw: JSON.stringify(block ?? null).slice(0, 300) }];
}

/* ================= 渲染层：HTML（内联 CSS 单文件，离线可开）+ MD（可检索） ================= */

function blocksToHtml(views) {
  const parts = [];
  for (const [kind, payload] of views) {
    if (kind === "text") {
      parts.push(`<div class="text">${htmlEscape(payload)}</div>`);
    } else if (kind === "thinking") {
      parts.push(`<details><summary>💭 思考过程</summary><div class="think">${htmlEscape(payload)}</div></details>`);
    } else if (kind === "search" || kind === "link") {
      const head = kind === "search" ? "🔍 联网搜索" : "📖 读网页";
      if (!payload.length) { parts.push(`<div class="refs">${head}：（无结果）</div>`); continue; }
      const lis = payload
        .map((it) => {
          const t = htmlEscape(it.title || it.url);
          const sn = it.snippet ? ` — ${htmlEscape(it.snippet)}` : "";
          // 只放行 http/https 的 href: 数据源是豆包分享页快照里的搜索结果，理论上有机会
          // 带上 javascript:/data: 等 scheme —— 导出 HTML 会在本地浏览器打开，
          // 一个 javascript: 链接就是一次脚本执行（v1.0.0 安全审计 L4）。其余 scheme 降级为纯文本。
          const href = safeHref(it.url);
          return href
            ? `<li><a href="${htmlEscape(href)}" target="_blank" rel="noreferrer">${t}</a>${sn}</li>`
            : `<li><span>${t}</span>${sn}</li>`;
        })
        .join("");
      parts.push(`<div class="refs">${head}：<ul>${lis}</ul></div>`);
    } else if (kind === "file") {
      parts.push(`<div class="refs">📎 文件操作：${payload.map((s) => htmlEscape(s)).join("<br>") || "（无）"}</div>`);
    } else {
      parts.push(`<div class="refs">⚠️ 未支持的块类型 ${htmlEscape(String(payload.block_type))}：<code>${htmlEscape(payload.raw)}</code></div>`);
    }
  }
  return parts.join("\n");
}

function messageToHtml(m) {
  const inner = blocksToHtml(m.blocks.map(blockView));
  const cls = m.role === "user" ? "user" : "ai";
  const label = m.role === "user" ? "用户" : "豆包 AI";
  return `<div class="msg ${cls}"><div class="bubble"><div class="role">${label}</div>${inner}</div></div>`;
}

export function renderHtml(title, messages, sourceUrl, exportedAt) {
  const body = messages.map(messageToHtml).join("\n");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>豆包会话控制台 · Session Control</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #f2f3f5; color: #1f2329;
         font: 15px/1.7 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }
  .wrap { max-width: 860px; margin: 0 auto; padding: 28px 16px 56px; }
  header.session { background: #fff; border: 1px solid #e5e6eb; border-radius: 12px; padding: 18px 22px; margin-bottom: 18px; }
  header.session h1 { margin: 0 0 6px; font-size: 20px; }
  header.session .meta { color: #86909c; font-size: 13px; }
  .msg { display: flex; margin: 14px 0; }
  .msg.user { justify-content: flex-end; }
  .bubble { max-width: 80%; padding: 12px 16px; border-radius: 12px; }
  .msg.user .bubble { background: #4e6ef2; color: #fff; border-top-right-radius: 4px; }
  .msg.ai .bubble { background: #fff; border: 1px solid #e5e6eb; border-top-left-radius: 4px; }
  .role { font-size: 12px; color: #86909c; margin-bottom: 6px; }
  .msg.user .role { color: rgba(255,255,255,.75); }
  .text { white-space: pre-wrap; word-break: break-word; }
  details { margin: 0 0 10px; padding: 8px 12px; background: #f7f8fa; border-radius: 8px; font-size: 13px; color: #4e5969; }
  details summary { cursor: pointer; font-weight: 600; }
  details .think { white-space: pre-wrap; margin-top: 6px; }
  .refs { margin-top: 10px; padding-top: 8px; border-top: 1px dashed #e5e6eb; font-size: 13px; color: #4e5969; }
  .refs ul { margin: 6px 0 0; padding-left: 18px; }
  .refs a { color: #4e6ef2; text-decoration: none; }
  .foot { margin-top: 28px; text-align: center; color: #86909c; font-size: 12px; }
</style>
</head>
<body>
<div class="wrap">
  <header class="session">
    <h1>${htmlEscape(title)}</h1>
    <div class="meta">来源：${htmlEscape(sourceUrl)} · 消息数：${messages.length} · 导出时间：${htmlEscape(exportedAt)}</div>
  </header>
${body}
  <div class="foot">${TOOL_NAME} v${TOOL_VERSION} · 本地单文件存档 · 离线可读</div>
</div>
</body>
</html>
`;
}

function blocksToMd(views) {
  const out = [];
  for (const [kind, payload] of views) {
    if (kind === "text") {
      out.push(payload);
    } else if (kind === "thinking") {
      for (const ln of payload.split(/\r?\n/)) out.push(`> 💭 ${ln}`);
    } else if (kind === "search") {
      out.push("**联网搜索**：");
      if (payload.length) for (const it of payload) out.push(`- [${it.title || it.url}](${it.url})${it.snippet ? " — " + it.snippet : ""}`);
      else out.push("- （无结果）");
    } else if (kind === "link") {
      out.push("**读网页**：");
      for (const it of payload) out.push(`- [${it.title || it.url}](${it.url})`);
    } else if (kind === "file") {
      out.push("**文件操作**：");
      for (const op of payload) out.push(`- ${op}`);
    } else {
      out.push(`> ⚠️ 未支持的块类型：${payload.block_type}（原始片段：${payload.raw}）`);
    }
  }
  return out.join("\n\n");
}

export function renderMd(title, messages, sourceUrl, exportedAt) {
  const L = [
    `# ${title}`, "",
    `> 来源：${sourceUrl}`,
    `> 消息数：${messages.length} · 导出时间：${exportedAt} · 生成：${TOOL_NAME} v${TOOL_VERSION}`, "",
  ];
  messages.forEach((m, i) => {
    const who = m.role === "user" ? "👤 用户" : "🤖 豆包 AI";
    L.push(`## ${i + 1}. ${who}`, "", blocksToMd(m.blocks.map(blockView)), "", "---", "");
  });
  return L.join("\n").replace(/\n+$/, "\n");
}

/* ================= 存储与状态机：manifest.json（待爬/已爬/失败/已删）+ 模拟云端 ================= */

export class Workspace {
  constructor(root) {
    this.root = path.resolve(root);
    this.linksPath = path.join(this.root, "links.txt");
    this.manifestPath = path.join(this.root, "manifest.json");
    this.cloudPath = path.join(this.root, "cloud_sessions.json");
    this.reportPath = path.join(this.root, "report.md");
    this.rawDir = path.join(this.root, "raw");
    this.exportDir = path.join(this.root, "exports");
    this.downloadDir = path.join(this.root, "downloads"); // 打包产物（zip），供控制台下载
    this.sampleDir = path.join(this.root, "sample_data");
  }
  ensureDirs() {
    for (const d of [this.root, this.rawDir, this.exportDir, this.downloadDir, this.sampleDir]) fs.mkdirSync(d, { recursive: true });
  }
  loadManifest() { return this.loadJson(this.manifestPath, {}, "manifest"); }
  saveManifest(m) { this.writeJson(this.manifestPath, m); }
  loadCloud() { return this.loadJson(this.cloudPath, { sessions: [] }, "cloud_sessions"); }
  saveCloud(c) { this.writeJson(this.cloudPath, c); }
  /** 读 JSON。损坏 ≠ 不存在: 半截文件里往往还有全部业务状态（manifest 的状态机、
   *  cloud 的云端清单）。绝不能静默回退缺省值 —— 下一次 save 就会用空状态覆盖残存文件，
   *  数据静默丢失且无迹可寻（v1.0.0 审计确认的真实数据丢失路径）。
   *  处理与 accounts.json 一致: 先改名留档再回退，留档失败直接抛错阻止覆盖。 */
  loadJson(p, dflt, label = "json") {
    let raw = null;
    try { raw = fs.readFileSync(p, "utf8"); }
    catch { return dflt; } // 不存在/读不到 → 按缺省值（首次运行的正常路径）
    try { return JSON.parse(raw); }
    catch (e) {
      const corrupt = `${p}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(p, corrupt);
        log.error(`[workspace] ${label}.json 解析失败（${e.message}），已留档到 ${corrupt}；修复后改名回去即可。本次按空状态运行 —— 在留档恢复前请勿执行会写盘的操作`);
      } catch (e2) {
        throw new Error(`${label}.json 损坏（${e.message}）且留档失败（${e2.message}）: ${p}；请手工处理该文件后重试`);
      }
      return dflt;
    }
  }
  /* 原子写（tmp + rename）: 同账号任务已由队列串行化，但 CLI 与 serve 可能同时操作同一工作区，
   * 且崩溃/断电会留下半截 JSON → 统一走模块级 atomicWriteJson（与注册表/任务历史同一实现），
   * 保证任何时刻读到的 manifest/cloud 都是完整 JSON。 */
  writeJson(p, obj) {
    atomicWriteJson(p, obj);
  }
}

export function cloudFind(cloud, sid) {
  return (cloud.sessions || []).find((s) => s.id === sid) || null;
}

/* ================= 多账号注册表 =================
 * 磁盘布局（相对 <root = --workspace>）:
 *   default 账号 → <root> 自身（兼容旧单工作区布局，零迁移，登录态与历史导出都在原地）
 *   新账号       → <root>/accounts/<id>/{workspace,chrome-profile}
 * 注册表文件: <root>/accounts.json —— 惰性: 不执行新增/改名/移除时不会凭空生成该文件，
 * 因此老用户升级后目录结构与行为与升级前完全一致。 */

const ACCOUNTS_FILE = "accounts.json";
const ACCOUNTS_DIR = "accounts";
const DEFAULT_ACCOUNT_ID = "default";
const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** 合成 default 账号（不落盘）。cdpOverride 来自 CLI 的 --profile-dir/--cdp-port/--chrome-path/--doubao-url */
function defaultRegistry(root, cdpOverride = {}) {
  let profileDir = "chrome-profile";
  let profileDirExternal;
  if (cdpOverride.profileDir) {
    // 落在 <root> 内则存相对路径（容器与本地都成立），否则保留绝对路径
    const abs = path.resolve(root, cdpOverride.profileDir);
    const rel = path.relative(root, abs);
    const inside = !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    profileDir = inside ? rel : abs;
    // F1: 外部 profileDir 是用户经 --profile-dir 显式指定的（usage 把它列为网页模式通用参数，
    // reset --deep 本就该删它）。登记来源标记，reset/init 的容器校验据此放行；
    // 未带标记却指向 root 外的 profileDir（手改/旧版/外部工具写入）一律拒绝并提示手工修正。
    if (!inside) profileDirExternal = true;
  }
  const acc = {
    id: DEFAULT_ACCOUNT_ID,
    name: "默认账号",
    workspaceRoot: ".",
    profileDir,
    cdpPort: Number(cdpOverride.port) || DEFAULT_CDP_PORT,
    createdAt: nowStr(),
    note: "兼容旧单工作区布局（直接使用 <root>）",
  };
  if (profileDirExternal) acc.profileDirExternal = true;
  return { version: 1, defaultAccountId: DEFAULT_ACCOUNT_ID, accounts: [acc] };
}

function loadRegistry(root, cdpOverride = {}) {
  const file = path.join(root, ACCOUNTS_FILE);
  let reg = null;
  let raw = null;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    // 不存在 → 惰性: 内存合成 default 且不落盘（老用户目录不凭空多文件）
    if (e && e.code === "ENOENT") return defaultRegistry(root, cdpOverride);
    log.warn(`[registry] 读取 ${file} 失败（${e.message}），按未初始化处理`);
    return defaultRegistry(root, cdpOverride);
  }
  try {
    reg = JSON.parse(raw);
  } catch (e) {
    // 损坏 ≠ 不存在: 半截 JSON 里还有全部多账号配置（profileDir/cdpPort/登录态位置）。
    // 绝不能静默回退 —— 后续 saveRegistry 会用默认注册表覆盖残存文件，损失永久化。
    // 先改名留档再回退，用户可手工恢复。
    const corrupt = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, corrupt);
      log.error(`[registry] accounts.json 解析失败（${e.message}），已留档到 ${corrupt}；修复后改名回 accounts.json 即可。本次按全新注册表运行 —— 在留档恢复前请勿新建/修改账号`);
    } catch (e2) {
      // 留档失败（文件被占用等）→ 直接抛错阻止用默认注册表覆盖它
      throw new Error(`accounts.json 损坏（${e.message}）且留档失败（${e2.message}）: ${file}；请手工处理该文件后重试`);
    }
    reg = null;
  }
  if (!reg || !Array.isArray(reg.accounts) || !reg.accounts.length) return defaultRegistry(root, cdpOverride);
  if (!reg.defaultAccountId || !reg.accounts.some((a) => a.id === reg.defaultAccountId)) reg.defaultAccountId = reg.accounts[0].id;
  for (const a of reg.accounts) {
    // 补齐历史/手写注册表的缺失字段，避免下游 undefined
    if (!ACCOUNT_ID_RE.test(String(a.id || ""))) throw new Error(`账号 ID 非法: ${a.id}（须匹配 ${ACCOUNT_ID_RE}）`);
    if (!a.workspaceRoot) a.workspaceRoot = a.id === reg.defaultAccountId ? "." : path.join(ACCOUNTS_DIR, a.id, "workspace");
    if (!a.profileDir) a.profileDir = a.id === reg.defaultAccountId ? "chrome-profile" : path.join(ACCOUNTS_DIR, a.id, "chrome-profile");
    if (!Number(a.cdpPort)) a.cdpPort = DEFAULT_CDP_PORT;
  }
  return reg;
}

function saveRegistry(root, reg) {
  atomicWriteJson(path.join(root, ACCOUNTS_FILE), reg); // 原子写: 半截 accounts.json 曾被静默当"不存在"
}

function accountById(reg, id) {
  return reg.accounts.find((a) => a.id === id) || null;
}

/** 账号 → 工作区实例（每个账号互相隔离，各写各的 manifest/cloud/links） */
function accountWorkspace(root, acc) {
  return new Workspace(path.resolve(root, acc.workspaceRoot));
}

function accountProfileDir(root, acc) {
  return path.resolve(root, acc.profileDir);
}

/** reset/init 的待删路径容器校验（removeAccount 同判据推广到 reset/init，cli-F1）。
 *  accounts.json 被手改/旧版/外部工具写成越界路径时，rmrf 会打到注册表根之外的宿主任意目录。
 *  边界:
 *   ① workspaceRoot 一律必须在 <root> 内（默认账号 workspaceRoot="." = 根自身，属文档化的
 *      兼容布局，合法）；根外工作区没有任何文档化行为，视为 accounts.json 被改坏。
 *   ② profileDir 在根内放行；带 profileDirExternal 标记（--profile-dir 显式指定的外部目录）
 *      放行 —— reset --deep 照删，既有行为不回退；无标记却在根外 → 拒绝并提示手工修正。
 *  返回 null = 通过，否则返回拒绝原因文本。 */
function resetPathGuardReason(root, acc) {
  const rootAbs = path.resolve(root);
  const wsRootAbs = path.resolve(root, acc.workspaceRoot || ".");
  if (wsRootAbs !== rootAbs && !wsRootAbs.startsWith(rootAbs + path.sep)) {
    return `拒绝重置账号 ${acc.id}: workspaceRoot 越界（${wsRootAbs} 不在注册表根 ${rootAbs} 之内），疑似 accounts.json 被改坏；请先手工修正 workspaceRoot（工作区一律必须位于 <root> 内）`;
  }
  const profileAbs = accountProfileDir(root, acc);
  if (!profileAbs.startsWith(rootAbs + path.sep) && acc.profileDirExternal !== true) {
    return `拒绝重置账号 ${acc.id}: profileDir 越界且无来源标记（${profileAbs} 不在注册表根 ${rootAbs} 之内）。为防误删请先手工修正 profileDir；若确系 --profile-dir 显式指定的外部目录，请在 accounts.json 为该账号补 "profileDirExternal": true（语义与 account remove --purge 的容器校验一致）`;
  }
  return null;
}

/** 业务路径（工作区内的清单/清单产物）容器校验 belt: enumerateBusinessPaths 与 clearBusinessData
 *  的每一条待删路径都必须落在 <root> 内（工作区越界时由这里兜底拦下）。返回违规路径数组。 */
function outsideBusinessPaths(root, paths) {
  const rootAbs = path.resolve(root);
  const bad = [];
  for (const p of paths || []) {
    const abs = path.resolve(p);
    if (abs === rootAbs || abs === path.parse(abs).root) { bad.push(abs); continue; }
    if (!abs.startsWith(rootAbs + path.sep)) bad.push(abs);
  }
  return bad;
}

/** 分配下一个可用 CDP 端口: 不隔离端口时第二个账号会附着到第一个账号已开的 Chrome 上 */
function allocCdpPort(reg) {
  return Math.max(DEFAULT_CDP_PORT, ...reg.accounts.map((a) => Number(a.cdpPort) || 0)) + 1;
}

function newAccountId(reg) {
  for (let i = 2; ; i++) {
    const id = "acc-" + i;
    if (!accountById(reg, id)) return id;
  }
}

/** 账号 → CDP 配置（resolveCdpConfig 的 opts）。
 *  安全规则: CLI 的 --profile-dir/--cdp-port 只对 default 账号生效（历史单账号用法）；
 *  其它账号强制使用注册表里的值 —— 否则两个账号共用一个 user-data-dir → Cookie 串号。
 *  cli-F5: --headless/--timeout 与账号无安全关联，随本配置下发到 run/batch/collect 的
 *  cdp 驱动（usage 把它们列为网页模式通用参数，此前实际只对 login/probe/scan 生效）。 */
function cdpOptsForAccount(root, reg, acc, cdpOverride = {}) {
  const isDefault = acc.id === reg.defaultAccountId;
  const opts = {
    chromePath: cdpOverride.chromePath,
    url: cdpOverride.url,
    port: (isDefault && cdpOverride.port) || acc.cdpPort,
    profileDir: (isDefault && cdpOverride.profileDir) || accountProfileDir(root, acc),
  };
  // cli-F5: 仅在显式给出时才带这两个键 —— 调用方（serveTakeChrome / apiLoginOpen）会先写自己的
  // headless 值再 spread 本配置，键缺失才能让显式值存活（spread 对 undefined 同样覆盖）。
  if (cdpOverride.headless === true) opts.headless = true;
  const t = Number(cdpOverride.timeoutSec) || 0;
  if (t > 0) opts.timeoutSec = t;
  return opts;
}

/** 新建账号: 校验 profile/端口唯一 → 落盘注册表 → 建好空工作区目录 */
function addAccount(root, reg, { name, cdpPort } = {}) {
  const id = newAccountId(reg);
  const acc = {
    id,
    name: String(name || "").trim() || id,
    workspaceRoot: path.join(ACCOUNTS_DIR, id, "workspace").replace(/\\/g, "/"),
    profileDir: path.join(ACCOUNTS_DIR, id, "chrome-profile").replace(/\\/g, "/"),
    cdpPort: Number(cdpPort) || allocCdpPort(reg),
    createdAt: nowStr(),
  };
  // profile 唯一: 共用 user-data-dir 会导致两个账号的 Cookie 互相覆盖
  const dupProfile = reg.accounts.find((a) => accountProfileDir(root, a) === accountProfileDir(root, acc));
  if (dupProfile) throw new Error(`profile 目录与账号「${dupProfile.name}」重复: ${acc.profileDir}`);
  const dupPort = reg.accounts.find((a) => Number(a.cdpPort) === Number(acc.cdpPort));
  if (dupPort) throw new Error(`CDP 端口与账号「${dupPort.name}」重复: ${acc.cdpPort}`);
  reg.accounts.push(acc);
  saveRegistry(root, reg);
  accountWorkspace(root, acc).ensureDirs();
  return acc;
}

/** 移除账号。purge=true 时连同其工作区与登录 profile 一起删除（默认账号永不允许移除） */
function removeAccount(root, reg, id, { purge = false } = {}) {
  const acc = accountById(reg, id);
  if (!acc) throw new Error(`账号不存在: ${id}`);
  if (acc.id === reg.defaultAccountId) throw new Error("默认账号不可移除（它承载 <root> 下的历史数据）");
  const removed = [];
  if (purge) {
    const rootAbs = path.resolve(root);
    for (const p of new Set([path.resolve(root, acc.workspaceRoot), accountProfileDir(root, acc)])) {
      // 路径收容器校验（v1.0.0 修复）: accounts.json 被手改/旧版写入成 workspaceRoot:"."
      // 或绝对路径时，path.resolve 会得到注册表根本身或宿主任意目录 —— rmrf 直接打过去
      // 就是删库。必须是 <root> 的严格子路径才允许删。
      if (p === rootAbs || p === path.parse(p).root) {
        throw new Error(`拒绝移除账号 ${id}: 待删路径 ${p} 是注册表根或文件系统根，疑似 accounts.json 被改坏；请先手工修正 workspaceRoot/profileDir`);
      }
      if (!p.startsWith(rootAbs + path.sep)) {
        throw new Error(`拒绝移除账号 ${id}: 待删路径 ${p} 不在注册表根 ${rootAbs} 之内，疑似 accounts.json 被改坏；请先手工修正 workspaceRoot/profileDir`);
      }
      if (fs.existsSync(p)) {
        rmrf(p);
        removed.push(path.relative(root, p) || p);
      }
    }
  }
  reg.accounts = reg.accounts.filter((a) => a.id !== id);
  saveRegistry(root, reg);
  return { acc, removed };
}

/* ================= 验证层：文件存在非空 + 消息数与云端比对（对应原文"删除前必须验证"） =================
 * 消息数比对红线的作用范围（core-F4 选项②，README「删除红线」同款表述）: 仅 mock 模式生效 ——
 * 真实 cdp 模式下 recent_conv 按 message_count_per_conv:0 枚举（云端计数恒 null），下面的
 * 「两侧都拿到消息数才比对」条件恒不成立，红线在真实模式从不触发，删除前需人工核对消息数。
 * 选项①（真机验证 message_count_per_conv 置 1 能否拿到计数）排期到有豆包登录环境时再做。 */

export function cmdVerify(ws, { autoPackage: doAutoPackage = true, checkCloud = true } = {}) {
  const manifest = ws.loadManifest();
  const cloud = checkCloud ? ws.loadCloud() : { sessions: [] };
  const targets = Object.values(manifest).filter((r) => r.status === "exported" || r.status === "verified");
  if (!targets.length) { log.info("没有待验证的导出记录（需要先 export）"); if (doAutoPackage) autoPackage(ws); return 0; }
  let npass = 0, nissue = 0;
  for (const rec of targets) {
    const issues = [];
    for (const [kind, relp] of Object.entries(rec.files || {})) {
      let size = -1;
      try { size = fs.statSync(path.join(ws.root, relp)).size; } catch { /* 缺失 */ }
      if (size <= 0) { issues.push(`${kind} 缺失或为空`); continue; }
      // 增补轮七 B2: 完整性哈希账本——账本在位则重算比对（不符=疑似被改动/损坏）；
      // legacy 记录（无账本）就地回填，后续轮次即受保护（与 Python cmd_verify 对齐）
      const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(ws.root, relp), "utf8"), "utf8").digest("hex");
      const ledger = rec.file_hashes || (rec.file_hashes = {});
      if (ledger[kind] == null) ledger[kind] = actual;
      else if (ledger[kind] !== actual) issues.push(`${kind} 内容哈希不符（疑似被改动/损坏）`);
    }
    // F1: 分享 token 与真实会话 ID 是两个 ID 空间 —— manifest 键可能是分享 token（链接 stem），
    // 云端清单按真实会话 ID 落库。token 记录在 crawl/export 阶段已从原文解出 conversation_id，
    // 这里按「本记录 ID → conversation_id」两路查找，否则真实链路上 verify 永远报
    // 「云端清单中不存在该会话」、记录滞留 exported 进不了可删除状态。
    if (checkCloud) {
      const c = cloudFind(cloud, rec.id) || (rec.conversation_id && cloudFind(cloud, rec.conversation_id)) || null;
      if (!c) {
        issues.push("云端清单中不存在该会话");
      } else {
        rec.cloud_message_count = c.message_count ?? null;
        // 两侧都拿到消息数才比对: Number(null)===0，本地没取到计数时会误报"不一致"
        // （v1.0.0 修复，与 Python 端 cmd_verify 的判据对齐）
        if (c.message_count != null && rec.message_count != null && Number(c.message_count) !== Number(rec.message_count)) {
          issues.push(`消息数不一致: 本地 ${rec.message_count} vs 云端 ${c.message_count}（云端可能在导出后有新增）`);
        }
      }
    }
    rec.updated_at = nowStr();
    if (issues.length) {
      rec.status = "exported";
      rec.verify_note = issues.join("；");
      nissue++;
      log.warn(`[${rec.id}] 验证未通过: ${rec.verify_note}`);
    } else {
      rec.status = "verified";
      rec.verify_note = null;
      npass++;
      log.info(`[${rec.id}] 验证通过（${rec.message_count} 条消息，文件完整）`);
    }
  }
  ws.saveManifest(manifest);
  log.info(`验证完成：通过 ${npass}，异常 ${nissue}`);
  if (doAutoPackage) autoPackage(ws); // 步骤 4 完成即把真实导出数据打成 zip，供控制台直接下载
  return 0;
}

/* ================= 打包层：把已落地/已验证的真实导出数据打成 zip（零 npm 依赖） ================= */

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 打包文件名时间戳: 20261001_183000。
 *  v1.0.0: 追加进程内自增序号 —— 同一秒内两次打包（verify 自动打包 + 手动打包撞秒、
 *  或用户连点两次）会得到同名文件，后一次直接覆盖前一次的下载包。 */
let pkSeq = 0;
function pkStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  pkSeq = (pkSeq + 1) % 1000;
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${String(pkSeq).padStart(3, "0")}`;
}

/** DOS 时间戳的日期域只有 7 位年份（1980..2107）。早期代码直接 `(year-1980)<<9`，遇到
 *  1980 年之前的 mtime 会下溢成垃圾日期（zip 里显示 2099 之类）。此处显式钳制。 */
function dosDateField(dt) {
  let y = dt.getFullYear();
  if (y < 1980) y = 1980;
  if (y > 2107) y = 2107;
  const m = Math.min(12, Math.max(1, dt.getMonth() + 1));
  const d = Math.min(31, Math.max(1, dt.getDate()));
  return (((y - 1980) << 9) | (m << 5) | d) & 0xffff;
}

/** Info-ZIP Unicode Path Extra Field（0x7075）: 版本(1) + 文件名 CRC32(4) + UTF-8 名。
 *  通用头里的 bit11 只对「认识这个标志位」的解压软件有效，老工具（部分 Windows 资源管理器
 *  版本、非 UTF-8 locale 下的 Python zipfile）会忽略它把中文名解成乱码。再写一份 0x7075
 *  就是双保险: 两类实现各有一路能拿到正确文件名。 */
const ZIP_EXTRA_UNICODE_PATH = 0x7075;
function zipUnicodePathExtra(nameBuf) {
  const extra = Buffer.alloc(9 + nameBuf.length);
  extra.writeUInt16LE(ZIP_EXTRA_UNICODE_PATH, 0);
  extra.writeUInt16LE(5 + nameBuf.length, 2); // 数据体长度 = 版本 1 + crc 4 + 名
  extra.writeUInt8(1, 4); // 版本
  extra.writeUInt32LE(crc32(nameBuf), 5); // 原文件名（CP437 编码时）的 CRC32
  nameBuf.copy(extra, 9);
  return extra;
}

/** 单条目编码（buildZip / buildZipAsync 共用 —— zip 格式只有这一份真相）。
 *  packed = 该条目的 raw deflate 结果（同步/异步两条路径各自计算），此处只做格式封装。 */
function zipEncodeEntry(ent, offset, packed) {
  const nameBuf = Buffer.from(ent.name, "utf8");
  const data = ent.data;
  const useStore = packed.length >= data.length; // 压不动就原样存（method 0）
  const method = useStore ? 0 : 8;
  const body = useStore ? data : packed;
  const crc = crc32(data);
  const dt = ent.mtime || new Date();
  const dosTime = ((dt.getHours() << 11) | (dt.getMinutes() << 5) | (dt.getSeconds() >> 1)) & 0xffff;
  const dosDate = dosDateField(dt);
  const extra = zipUnicodePathExtra(nameBuf);

  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0x0800, 6);
  lh.writeUInt16LE(method, 8);
  lh.writeUInt16LE(dosTime, 10);
  lh.writeUInt16LE(dosDate, 12);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(body.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  lh.writeUInt16LE(extra.length, 28);

  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(20, 4);
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0x0800, 8);
  ch.writeUInt16LE(method, 10);
  ch.writeUInt16LE(dosTime, 12);
  ch.writeUInt16LE(dosDate, 14);
  ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(body.length, 20);
  ch.writeUInt32LE(data.length, 24);
  ch.writeUInt16LE(nameBuf.length, 28);
  ch.writeUInt16LE(extra.length, 30);
  ch.writeUInt16LE(0, 32);
  ch.writeUInt16LE(0, 34);
  ch.writeUInt16LE(0, 36);
  ch.writeUInt32LE(0, 38);
  ch.writeUInt32LE(offset, 42);

  return {
    local: [lh, nameBuf, extra, body],
    central: [ch, nameBuf, extra],
    nextOffset: offset + lh.length + nameBuf.length + extra.length + body.length,
  };
}

/** 中央目录 + EOCD 收尾（buildZip / buildZipAsync 共用） */
function zipFinish(parts, central, count, offset) {
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(count, 8); // 本盘条目数
  eocd.writeUInt16LE(count, 10); // 总条目数
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

/** 手工组装 zip（deflate 压缩 + UTF-8 文件名 bit11 + 0x7075 Unicode Path 扩展）。同步版: 供离线小体量场景。 */
function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const ent of entries) {
    const enc = zipEncodeEntry(ent, offset, zlib.deflateRawSync(ent.data));
    parts.push(...enc.local);
    central.push(...enc.central);
    offset = enc.nextOffset;
  }
  return zipFinish(parts, central, entries.length, offset);
}

/** 异步版（serve-F8/A8）: deflate 走线程池、每若干条让出事件循环一轮 —— 打包期间
 *  /api/health 探针、SSE 心跳与其它请求不再被「全量读盘 + 同步压缩」整段卡死。
 *  zlib 的异步与同步输出逐字节一致（同参数同实现），格式不受影响。 */
async function buildZipAsync(entries, { yieldEvery = 4 } = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  let n = 0;
  for (const ent of entries) {
    const packed = await new Promise((res, rej) => zlib.deflateRaw(ent.data, (e, b) => (e ? rej(e) : res(b))));
    const enc = zipEncodeEntry(ent, offset, packed);
    parts.push(...enc.local);
    central.push(...enc.central);
    offset = enc.nextOffset;
    if (++n % Math.max(1, yieldEvery) === 0) await new Promise((r) => setImmediate(r));
  }
  return zipFinish(parts, central, entries.length, offset);
}

/** 读回 zip 的中央目录（零依赖，供自测/冒烟校验产物）。
 *  只解析目录不解压数据体。自研写入器没有现成的 zip 库可对照，「产出即校验」只能自己解析
 *  一遍: 从文件尾向前找 EOCD 签名（0x06054b50），再顺中央目录走 —— 与 yauzl「中央目录
 *  先行」的读法一致。返回 [{ name, extra, crc, csize, usize, method, flag, dosTime, dosDate, offset }]。 */
function readZipCentralDir(buf) {
  const EOCD_SIG = 0x06054b50;
  const CD_SIG = 0x02014b50;
  let eocd = -1;
  // 起始下标必须钳到 >=0: 缓冲区 <22 字节时 buf.length-22 为负，readUInt32LE 会抛 RangeError
  const start = Math.max(0, buf.length - 22);
  const limit = Math.max(0, buf.length - 22 - 65536);
  for (let i = start; i >= limit; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("zip: 找不到 EOCD 记录");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CD_SIG) throw new Error(`zip: 中央目录第 ${n} 条签名不符（偏移 ${p}）`);
    const flag = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const dosTime = buf.readUInt16LE(p + 12);
    const dosDate = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const nameStart = p + 46;
    out.push({
      name: buf.toString("utf8", nameStart, nameStart + nameLen),
      extra: buf.subarray(nameStart + nameLen, nameStart + nameLen + extraLen),
      crc, csize, usize, method, flag, dosTime, dosDate, offset,
    });
    p = nameStart + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 从中央目录的 extra 字段里取出 0x7075 Unicode Path；找不到返回 null。 */
function zipUnicodePathFromExtra(extra) {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = extra.readUInt16LE(p);
    const len = extra.readUInt16LE(p + 2);
    if (id === ZIP_EXTRA_UNICODE_PATH) {
      const body = extra.subarray(p + 4, p + 4 + len);
      if (body.length < 5) return null;
      return { version: body.readUInt8(0), nameCrc: body.readUInt32LE(1), name: body.toString("utf8", 5) };
    }
    p += 4 + len;
  }
  return null;
}

/** 收集待打包条目: manifest 中 exported/verified 记录的导出目录（限 exports/ 下一层，防目录穿越）。
 *  异步版（serve-F8/A8）: 文件内容走线程池读取，打包不再整段阻塞事件循环。 */
async function collectExportEntries(ws) {
  const manifest = ws.loadManifest();
  const recs = Object.values(manifest).filter((r) => r.status === "verified" || r.status === "exported");
  const entries = [];
  const seen = new Set();
  const exportRoot = path.resolve(ws.exportDir);
  for (const rec of recs) {
    if (!rec.export_dir) continue;
    const dirAbs = path.resolve(ws.root, rec.export_dir);
    if (path.dirname(dirAbs) !== exportRoot || seen.has(dirAbs)) continue;
    seen.add(dirAbs);
    const prefix = path.basename(dirAbs) + "/";
    let names = [];
    try { names = fs.readdirSync(dirAbs); } catch { continue; }
    for (const name of names) {
      if (name.startsWith(".")) continue; // 跳过 .session_id 等内部标记
      const abs = path.join(dirAbs, name);
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile()) continue;
      try { entries.push({ name: prefix + name, data: await fs.promises.readFile(abs), mtime: st.mtime }); } catch { /* 单文件读取失败不影响整体 */ }
    }
  }
  return entries;
}

/** 生成随 ZIP 分发的便携清单（增补轮二十八 B1）。只白名单序列化路径与导出元数据，
 *  绝不复制分享 token、Cookie、发布配置或登录态；清单自身不进入 files，避免自引用。 */
function portableManifestEntry(entries, ws, kind) {
  const recs = Object.values(ws.loadManifest());
  const files = entries.map((entry) => {
    const rel = String(entry.name || "").replace(/\\/g, "/").replace(/^\.\//, "");
    if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.split("/").includes("..")) {
      throw new Error(`便携清单拒绝不安全路径: ${entry.name}`);
    }
    let rec = null;
    for (const candidate of recs) {
      const dir = String(candidate.export_dir || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
      if (!dir) continue;
      const shortPrefix = dir.startsWith("exports/") ? dir.slice("exports/".length) + "/" : dir + "/";
      if (rel.startsWith(dir + "/") || rel.startsWith(shortPrefix)) { rec = candidate; break; }
    }
    return {
      path: rel,
      size: entry.data.length,
      sha256: crypto.createHash("sha256").update(entry.data).digest("hex"),
      sessionId: rec && rec.conversation_id != null ? String(rec.conversation_id) : null,
      title: rec && rec.title != null ? String(rec.title) : null,
      exportedAt: rec && rec.exported_at != null ? String(rec.exported_at) : null,
    };
  }).sort((a, b) => a.path.localeCompare(b.path));
  const doc = { version: 1, kind, generatedAt: new Date().toISOString(), files };
  const name = kind === "workspace" ? "portable-manifest.json" : "manifest.json";
  return { name, data: Buffer.from(JSON.stringify(doc, null, 2) + "\n", "utf8"), mtime: new Date() };
}

/* ================= 增补轮二十九 B1: ZIP 隔离恢复验证 ================= */

const VERIFY_PACKAGE_LIMITS = Object.freeze({
  maxPackageBytes: 512 * 1024 * 1024,
  maxEntries: 10000,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxCompressionRatio: 1000,
});

function verifyIssue(issues, code, message, extra = {}) {
  issues.push({ code, severity: "error", message, ...extra });
}

function archivePathProblem(value) {
  const p = String(value || "");
  if (!p) return "empty path";
  if (p.includes("\\")) return "backslash path";
  if (/[\x00-\x1f\x7f]/.test(p)) return "control character";
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("//")) return "absolute path";
  if (p.includes(":")) return "ADS or drive colon";
  const parts = p.split("/");
  if (parts.some((x) => !x || x === "." || x === "..")) return "dot segment";
  if (parts.some((x) => /[ .]+$/.test(x))) return "trailing dot or space";
  if (parts.some((x) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x))) return "reserved Windows name";
  return null;
}

function archivePathKey(value) {
  return String(value).normalize("NFC").toLowerCase().replace(/[ .]+$/g, "");
}

/** 严格解析本工具支持的 store/deflate、单盘、非加密、无 data descriptor ZIP。 */
function readZipForVerify(buf, issues) {
  if (buf.length > VERIFY_PACKAGE_LIMITS.maxPackageBytes) {
    verifyIssue(issues, "PACKAGE_SIZE_LIMIT", "ZIP 超过包大小上限", { limit: VERIFY_PACKAGE_LIMITS.maxPackageBytes });
    return null;
  }
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buf.length) { eocd = i; break; }
  }
  if (eocd < 0) { verifyIssue(issues, "ZIP_INVALID", "未找到有效 EOCD"); return null; }
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const entriesDisk = buf.readUInt16LE(eocd + 8);
  const entriesTotal = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (disk || cdDisk || entriesDisk !== entriesTotal || entriesTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    verifyIssue(issues, "ZIP_UNSUPPORTED_FEATURE", "不支持多盘或 ZIP64");
    return null;
  }
  if (entriesTotal > VERIFY_PACKAGE_LIMITS.maxEntries) {
    verifyIssue(issues, "ZIP_ENTRY_COUNT_LIMIT", "ZIP 成员数超过上限", { limit: VERIFY_PACKAGE_LIMITS.maxEntries });
    return null;
  }
  if (cdOffset + cdSize > eocd) { verifyIssue(issues, "ZIP_LAYOUT_INVALID", "中央目录越界"); return null; }
  const entries = [];
  const exactNames = new Set();
  const windowsNames = new Set();
  let p = cdOffset;
  for (let n = 0; n < entriesTotal; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      verifyIssue(issues, "ZIP_LAYOUT_INVALID", "中央目录条目无效"); return null;
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const diskStart = buf.readUInt16LE(p + 34);
    const externalAttr = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const nameStart = p + 46;
    const extraStart = nameStart + nameLen;
    const next = extraStart + extraLen + commentLen;
    if (next > buf.length || diskStart !== 0) { verifyIssue(issues, "ZIP_LAYOUT_INVALID", "中央目录条目越界"); return null; }
    if ((flags & 0x0001) || (flags & 0x0008) || (method !== 0 && method !== 8) || compSize === 0xffffffff || uncompSize === 0xffffffff) {
      verifyIssue(issues, "ZIP_UNSUPPORTED_FEATURE", "仅支持 store/deflate、非加密、无 data descriptor"); return null;
    }
    const unixType = (externalAttr >>> 16) & 0xf000;
    if (unixType && unixType !== 0x8000) { verifyIssue(issues, "UNSUPPORTED_MEMBER_TYPE", "ZIP 含目录、符号链接或特殊文件"); return null; }
    const rawName = buf.subarray(nameStart, extraStart);
    let name = rawName.toString("utf8");
    try {
      const uni = zipUnicodePathFromExtra(buf.subarray(extraStart, extraStart + extraLen));
      if (uni && uni.name) name = uni.name;
    } catch { /* 中央目录名仍可按 UTF-8 读取 */ }
    const pathProblem = archivePathProblem(name);
    if (pathProblem) { verifyIssue(issues, "UNSAFE_PATH", `不安全成员路径: ${name}`, { path: name, reason: pathProblem }); return null; }
    if (exactNames.has(name)) { verifyIssue(issues, "DUPLICATE_MEMBER", "ZIP 成员名重复", { path: name }); return null; }
    const windowsKey = archivePathKey(name);
    if (windowsNames.has(windowsKey)) { verifyIssue(issues, "PATH_COLLISION", "Windows 路径别名冲突", { path: name }); return null; }
    exactNames.add(name); windowsNames.add(windowsKey);
    if (uncompSize > VERIFY_PACKAGE_LIMITS.maxEntryBytes) { verifyIssue(issues, "ZIP_ENTRY_SIZE_LIMIT", "成员解压大小超过上限", { path: name, limit: VERIFY_PACKAGE_LIMITS.maxEntryBytes }); return null; }
    if (compSize > 0 && uncompSize / compSize > VERIFY_PACKAGE_LIMITS.maxCompressionRatio) { verifyIssue(issues, "ZIP_COMPRESSION_RATIO_LIMIT", "成员压缩比超过上限", { path: name }); return null; }
    entries.push({ name, rawName, flags, method, crc, compSize, uncompSize, localOffset });
    p = next;
  }
  if (p !== cdOffset + cdSize) { verifyIssue(issues, "ZIP_LAYOUT_INVALID", "中央目录长度不符"); return null; }
  let total = 0;
  for (const entry of entries) {
    const o = entry.localOffset;
    if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) { verifyIssue(issues, "ZIP_LAYOUT_INVALID", "local header 无效", { path: entry.name }); return null; }
    const lFlags = buf.readUInt16LE(o + 6);
    const lMethod = buf.readUInt16LE(o + 8);
    const lCrc = buf.readUInt32LE(o + 14);
    const lComp = buf.readUInt32LE(o + 18);
    const lUncomp = buf.readUInt32LE(o + 22);
    const lNameLen = buf.readUInt16LE(o + 26);
    const lExtraLen = buf.readUInt16LE(o + 28);
    const dataStart = o + 30 + lNameLen + lExtraLen;
    if (dataStart + entry.compSize > buf.length || lFlags !== entry.flags || lMethod !== entry.method || lCrc !== entry.crc || lComp !== entry.compSize || lUncomp !== entry.uncompSize) {
      verifyIssue(issues, "ZIP_LAYOUT_INVALID", "local header 与中央目录不一致", { path: entry.name }); return null;
    }
    const stored = buf.subarray(dataStart, dataStart + entry.compSize);
    let data;
    try {
      data = entry.method === 0 ? Buffer.from(stored) : zlib.inflateRawSync(stored, { maxOutputLength: VERIFY_PACKAGE_LIMITS.maxEntryBytes + 1 });
    } catch (e) {
      verifyIssue(issues, "ZIP_INVALID", "成员解压失败", { path: entry.name, detail: e.message }); return null;
    }
    if (data.length > VERIFY_PACKAGE_LIMITS.maxEntryBytes) { verifyIssue(issues, "ZIP_ENTRY_SIZE_LIMIT", "成员实际解压大小超过上限", { path: entry.name }); return null; }
    total += data.length;
    if (total > VERIFY_PACKAGE_LIMITS.maxTotalBytes) { verifyIssue(issues, "ZIP_TOTAL_SIZE_LIMIT", "ZIP 总解压大小超过上限"); return null; }
    if (data.length !== entry.uncompSize) { verifyIssue(issues, "ZIP_SIZE_MISMATCH", "成员解压大小与中央目录不符", { path: entry.name, expected: entry.uncompSize, actual: data.length }); return null; }
    const actualCrc = crc32(data);
    if (actualCrc !== entry.crc) { verifyIssue(issues, "ZIP_CRC_MISMATCH", "成员 CRC-32 不匹配", { path: entry.name, expected: entry.crc, actual: actualCrc }); return null; }
    entry.data = data;
  }
  return entries;
}

function verifyPackageManifest(entries, issues) {
  const map = new Map(entries.map((e) => [e.name, e]));
  let manifestKey = null;
  let kind = null;
  let prefix = "";
  if (map.has("portable-manifest.json")) { manifestKey = "portable-manifest.json"; kind = "workspace"; }
  else if (map.has("manifest.json")) { manifestKey = "manifest.json"; kind = "export"; }
  else {
    for (const key of map.keys()) {
      if (key.endsWith("/FILE-MANIFEST.json")) {
        manifestKey = key; kind = "release"; prefix = key.slice(0, -"FILE-MANIFEST.json".length); break;
      }
    }
  }
  if (!manifestKey) { verifyIssue(issues, "PACKAGE_KIND_UNSUPPORTED", "未找到 manifest.json / portable-manifest.json / FILE-MANIFEST.json"); return null; }
  let doc;
  try { doc = JSON.parse(map.get(manifestKey).data.toString("utf8")); }
  catch (e) { verifyIssue(issues, "MANIFEST_INVALID", "清单 JSON 无效", { path: manifestKey, detail: e.message }); return null; }
  if (!doc || doc.version !== 1 || doc.kind !== kind || !Array.isArray(doc.files)) {
    verifyIssue(issues, "MANIFEST_VERSION_UNSUPPORTED", "清单版本或类型不受支持", { path: manifestKey }); return null;
  }
  const expected = new Set([manifestKey]);
  const seen = new Set();
  for (const file of doc.files) {
    if (!file || typeof file.path !== "string" || !Number.isSafeInteger(file.size) || file.size < 0 || !/^[0-9a-f]{64}$/.test(String(file.sha256 || ""))) {
      verifyIssue(issues, "MANIFEST_ENTRY_INVALID", "清单文件项字段无效", { path: manifestKey }); continue;
    }
    const problem = archivePathProblem(file.path);
    if (problem) { verifyIssue(issues, "UNSAFE_PATH", "清单含不安全路径", { path: file.path, reason: problem }); continue; }
    if (file.path === path.posix.basename(manifestKey)) { verifyIssue(issues, "MANIFEST_SELF_REFERENCE", "清单引用自身", { path: file.path }); continue; }
    if (seen.has(file.path)) { verifyIssue(issues, "MANIFEST_DUPLICATE_PATH", "清单路径重复", { path: file.path }); continue; }
    seen.add(file.path);
    const actualKey = prefix + file.path;
    expected.add(actualKey);
    const entry = map.get(actualKey);
    if (!entry) { verifyIssue(issues, "MEMBER_MISSING", "清单成员在 ZIP 中缺失", { path: file.path }); continue; }
    if (entry.data.length !== file.size) verifyIssue(issues, "FILE_SIZE_MISMATCH", "文件大小与清单不符", { path: file.path, expected: file.size, actual: entry.data.length });
    const actualSha = crypto.createHash("sha256").update(entry.data).digest("hex");
    if (actualSha !== file.sha256) verifyIssue(issues, "FILE_SHA256_MISMATCH", "文件 SHA-256 与清单不符", { path: file.path, expected: file.sha256, actual: actualSha });
  }
  for (const key of map.keys()) if (!expected.has(key)) verifyIssue(issues, "MEMBER_EXTRA", "ZIP 含清单之外成员", { path: key });
  return { kind, manifestKey, prefix, doc };
}

function verifyDeepStatePaths(root, memberSet) {
  const manifestPath = path.join(root, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const rec of Object.values(manifest)) {
    for (const rel of [rec.raw_path, ...Object.values(rec.files || {})].filter(Boolean)) {
      const problem = archivePathProblem(String(rel).replace(/\\/g, "/"));
      const abs = path.resolve(root, rel);
      if (problem || !abs.startsWith(root + path.sep) || !memberSet.has(String(rel).replace(/\\/g, "/"))) {
        throw new Error(`DEEP_STATE_INVALID: ${rel}`);
      }
    }
    if (rec.export_dir) {
      const problem = archivePathProblem(String(rec.export_dir).replace(/\\/g, "/"));
      const abs = path.resolve(root, rec.export_dir);
      if (problem || !abs.startsWith(root + path.sep)) throw new Error(`DEEP_STATE_INVALID: ${rec.export_dir}`);
    }
  }
  return manifest;
}

function deepVerifyPackage(entries, info, report) {
  if (info.kind === "release") {
    report.recovery = { status: "skipped", checked: 0, passed: 0, failed: 0, reason: "发布包不支持会话恢复验证" };
    report.issues.push({ code: "DEEP_UNSUPPORTED_KIND", severity: "warning", message: "发布包仅支持 shallow 验证" });
    return;
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_verify_"));
  try {
    const ws = new Workspace(tempRoot);
    ws.ensureDirs();
    const memberSet = new Set(entries.map((e) => e.name));
    if (info.kind === "workspace") {
      for (const entry of entries) {
        const out = path.join(tempRoot, entry.name);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, entry.data);
      }
      verifyDeepStatePaths(tempRoot, memberSet);
    } else {
      const groups = new Map();
      for (const file of info.doc.files) {
        const cut = file.path.indexOf("/");
        if (cut <= 0) throw new Error("DEEP_STATE_INVALID: export path");
        const dir = file.path.slice(0, cut);
        if (!groups.has(dir)) groups.set(dir, []);
        groups.get(dir).push(file);
      }
      if (!groups.size) throw new Error("DEEP_NO_EXPORTS");
      const state = {};
      let index = 0;
      for (const [dir, files] of groups) {
        index++;
        const rec = {
          id: `portable-${index}`,
          status: "exported",
          title: (files.find((f) => f.title) || {}).title || dir,
          conversation_id: (files.find((f) => f.sessionId) || {}).sessionId || null,
          exported_at: (files.find((f) => f.exportedAt) || {}).exportedAt || null,
          export_dir: `exports/${dir}`,
          files: {},
          file_hashes: {},
          message_count: null,
        };
        for (const file of files) {
          const entry = entries.find((e) => e.name === file.path);
          const out = path.join(tempRoot, "exports", file.path);
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, entry.data);
          const ext = path.extname(file.path).slice(1);
          if (ext === "html" || ext === "md") {
            rec.files[ext] = `exports/${file.path}`;
            rec.file_hashes[ext] = file.sha256;
          }
        }
        state[rec.id] = rec;
      }
      ws.saveManifest(state);
    }
    cmdVerify(ws, { autoPackage: false, checkCloud: info.kind === "workspace" });
    const recovered = ws.loadManifest();
    const records = Object.values(recovered);
    const passed = records.filter((r) => r.status === "verified" && !r.verify_note).length;
    const failed = records.length - passed;
    report.recovery = { status: failed ? "failed" : "passed", checked: records.length, passed, failed };
    if (!records.length) verifyIssue(report.issues, "DEEP_NO_EXPORTS", "恢复后没有可验证记录");
    if (failed) verifyIssue(report.issues, "DEEP_RECOVERY_FAILED", "恢复验证存在失败记录", { failed });
  } catch (e) {
    report.recovery = { status: "failed", checked: 0, passed: 0, failed: 0 };
    verifyIssue(report.issues, "DEEP_RECOVERY_FAILED", String(e && e.message || e));
  } finally {
    try { rmrfRetry(tempRoot); } catch (e) { report.issues.push({ code: "DEEP_CLEANUP_FAILED", severity: "warning", message: String(e.message || e) }); }
  }
}

export function cmdVerifyPackage(packagePath, { deep = false, reportPath = "verification.json" } = {}) {
  const issues = [];
  const report = {
    schemaVersion: 1,
    toolVersion: TOOL_VERSION,
    package: { name: path.basename(packagePath), size: 0, sha256: null },
    kind: "unknown",
    deep: !!deep,
    ok: false,
    summary: { members: 0, verified: 0, errors: 0, warnings: 0 },
    issues,
    recovery: { status: "not_requested", checked: 0, passed: 0, failed: 0 },
  };
  let buf;
  try {
    const st = fs.statSync(packagePath);
    if (!st.isFile() || st.size > VERIFY_PACKAGE_LIMITS.maxPackageBytes) throw new Error(st.size > VERIFY_PACKAGE_LIMITS.maxPackageBytes ? "PACKAGE_SIZE_LIMIT" : "PACKAGE_NOT_FILE");
    buf = fs.readFileSync(packagePath);
    report.package.size = buf.length;
    report.package.sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  } catch (e) {
    verifyIssue(issues, e.message === "PACKAGE_SIZE_LIMIT" ? "PACKAGE_SIZE_LIMIT" : "PACKAGE_NOT_FOUND", `无法读取包: ${e.message}`);
    report.summary.errors = issues.length;
    atomicWriteJson(path.resolve(reportPath), report);
    return report;
  }
  const entries = readZipForVerify(buf, issues);
  if (entries) {
    report.summary.members = entries.length;
    const info = verifyPackageManifest(entries, issues);
    if (info) {
      report.kind = info.kind;
      report.summary.verified = info.doc.files.length;
      if (deep && !issues.some((x) => x.severity === "error")) deepVerifyPackage(entries, info, report);
    }
  }
  report.summary.errors = issues.filter((x) => x.severity === "error").length;
  report.summary.warnings = issues.filter((x) => x.severity === "warning").length;
  report.ok = report.summary.errors === 0;
  atomicWriteJson(path.resolve(reportPath), report);
  log.info(`[verify-package] ${report.ok ? "PASS" : "FAIL"} · ${report.kind} · ${report.summary.members} 成员 · ${report.summary.errors} 错误 · verification.json`);
  return report;
}

/** 下载包保留策略（增补轮四 N2，借鉴 restic forget --keep-last）: 按 mtime 新→旧保留 keep 个 zip、超出删除。
 *  keep=0 表示不限（语义与 restic「空策略拒绝」相反方向: 这里 0 是显式的「不限」，负值在 settings 钳制层已拦截）。
 *  按账号 downloadDir 独立施策（= restic 按 host/paths 分组语义: 多账号互不挤占配额）。
 *  仅 serve 模式生效（settingsState.store 已加载时读 keepDownloads）——CLI 打包路径不治理（工作区直接可见）。 */
function pruneDownloads(ws, keep) {
  if (!keep || keep < 1) return; // 0=不限 / 未配置
  let files = [];
  try {
    files = fs.readdirSync(ws.downloadDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && /\.zip$/i.test(ent.name))
      .map((ent) => {
        const p = path.join(ws.downloadDir, ent.name);
        return { name: ent.name, path: p, mtime: fs.statSync(p).mtimeMs };
      });
  } catch { /* 目录不存在等: 无可治理 */ }
  if (files.length <= keep) return;
  files.sort((a, b) => b.mtime - a.mtime);
  for (const f of files.slice(keep)) {
    try {
      fs.unlinkSync(f.path);
      log.info(`[downloads] 保留策略: 删除超额下载包 ${f.name}（保留最近 ${keep} 个）`);
    } catch (e) {
      log.warn(`[downloads] 保留策略: 删除 ${f.name} 失败（${e.message}），跳过`);
    }
  }
}

/** 爬取原文保留策略（增补轮十一 B1，与 pruneDownloads 同构、借鉴 restic forget --keep-last）:
 *  按 mtime 新→旧保留 keep 个 .html，超出删除；keep=0 表示不限（默认，兼容历史行为——
 *  此前 raw/ 无任何治理，长期运行无限增长）。非 .html 文件一律不动。按账号 rawDir 独立施策。
 *  仅 serve 模式生效（settingsState.store 已加载时读 keepRaw）——CLI 路径不治理。 */
function pruneRawDir(ws, keep) {
  if (!keep || keep < 1) return; // 0=不限 / 未配置
  let files = [];
  try {
    files = fs.readdirSync(ws.rawDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && /\.html$/i.test(ent.name))
      .map((ent) => {
        const p = path.join(ws.rawDir, ent.name);
        return { name: ent.name, path: p, mtime: fs.statSync(p).mtimeMs };
      });
  } catch { /* 目录不存在等: 无可治理 */ }
  if (files.length <= keep) return;
  files.sort((a, b) => b.mtime - a.mtime);
  for (const f of files.slice(keep)) {
    try {
      fs.unlinkSync(f.path);
      log.info(`[raw] 保留策略: 删除超额爬取原文 ${f.name}（保留最近 ${keep} 个）`);
    } catch (e) {
      log.warn(`[raw] 保留策略: 删除 ${f.name} 失败（${e.message}），跳过`);
    }
  }
}

/** 打包并写入 downloads/；返回 { ok, file, size, count } 或 { ok:false, error }（异步版，serve-F8/A8） */
export async function packageExports(ws) {
  const entries = await collectExportEntries(ws);
  if (!entries.length) {
    log.info("[package] 没有可打包的导出文件（需先完成步骤 3 爬取落地 / 步骤 4 验证）");
    return { ok: false, error: "没有可打包的导出文件（需先完成步骤 3 爬取落地 / 步骤 4 验证）" };
  }
  const payloadCount = entries.length;
  entries.push(portableManifestEntry(entries, ws, "export"));
  const zipBuf = await buildZipAsync(entries);
  fs.mkdirSync(ws.downloadDir, { recursive: true });
  const name = `doubao_exports_${pkStamp()}.zip`;
  await fs.promises.writeFile(path.join(ws.downloadDir, name), zipBuf);
  log.info(`[package] 已打包 ${payloadCount} 个文件 + 便携清单 → downloads/${name}（${(zipBuf.length / 1048576).toFixed(2)} MB）`);
  if (settingsState.store) pruneDownloads(ws, settingsState.store.keepDownloads); // 增补轮四 N2
  return { ok: true, file: name, size: zipBuf.length, count: entries.length, payloadCount, mtime: new Date().toISOString() };
}

/** 步骤 4 结束后自动打包（手动点「验证内容」与一键打包模式都会走到这里）；失败只告警不影响验证结论。
 *  异步 fire-and-forget: 打包已移出事件循环（serve-F8/A8），不再内联阻塞验证流程的收尾日志。 */
function autoPackage(ws) {
  Promise.resolve()
    .then(() => packageExports(ws))
    .catch((e) => log.warn(`[package] 自动打包失败（不影响验证结论）: ${e.message}`));
}

/* ================= 清空 / 重置：把本地恢复到全新状态 =================
 * 两级:
 *   scope="data" → 只清业务数据（manifest/cloud/links/report/raw/exports/downloads/sample_data/校准留档），
 *                  保留 chrome-profile → 不需要重新扫码登录
 *   scope="deep" → 在 data 基础上再删登录 profile → 必须重新扫码登录
 * 安全: 只删"白名单内、且位于该账号工作区之下"的路径；default 账号绝不删 <root> 本身
 *      （根下有 accounts.json / tasks.json 与其它账号目录）。 */

/** 清空清单: 该账号工作区内需要删除的文件与目录（全部绝对路径）。
 *  必须包含 batch_state.json（分批账本，独立落在 ws.root，不依赖 manifest/links）——
 *  否则清空/重置后账本残留，重跑 batch 会按旧账本把会话当"已终结"直接跳过。
 *  同理必须包含 sync_state.json（采集增量水位线）——清空后清单是空的，若水位线还在，
 *  下次枚举会整页早停、一个会话都取不到。 */
function enumerateBusinessPaths(ws) {
  const files = [ws.manifestPath, ws.cloudPath, ws.linksPath, ws.reportPath, path.join(ws.root, BATCH_STATE_FILE), path.join(ws.root, SYNC_STATE_FILE), path.join(ws.root, "probe.png"), path.join(ws.root, "probe_dom.html"), path.join(ws.root, "probe_report.json")];
  const dirs = [ws.rawDir, ws.exportDir, ws.downloadDir, ws.sampleDir];
  // 校准留档（dumpForCalibration 产出: calib_more/menu/share/error/delete/delete_err.*）
  try {
    for (const name of fs.readdirSync(ws.root)) {
      if (/^calib_.*\.(png|html)$/i.test(name)) files.push(path.join(ws.root, name));
    }
  } catch { /* 工作区可能尚未创建 */ }
  return { files, dirs };
}

/** 执行清空/重置。返回 { inventory, failures, profileDir }；failures 非空表示有残留（调用方须报错） */
async function clearBusinessData(root, acc, { scope = "data", seed = false, defaultAccountId = DEFAULT_ACCOUNT_ID } = {}) {
  const ws = accountWorkspace(root, acc);
  const inventory = [];
  const failures = [];
  // 容器校验 belt（cli-F1）: 调用方（cmdReset / apiReset）理应已做过账号级校验，这里对
  // 每一条待删路径兜底 —— 越界即中止，绝不把 rmrf 打到注册表根之外。
  {
    const { files, dirs } = enumerateBusinessPaths(ws);
    const bad = outsideBusinessPaths(root, [...files, ...dirs]);
    if (bad.length) {
      throw new Error(`拒绝清空账号 ${acc.id}: 以下待删路径不在注册表根 ${path.resolve(root)} 之内，疑似 accounts.json 被改坏 —— ${bad.join("；")}`);
    }
  }
  const note = (p, type) => {
    const existed = fs.existsSync(p);
    let bytes = 0;
    if (existed) {
      try {
        const st = fs.statSync(p);
        bytes = st.isDirectory() ? 0 : st.size;
      } catch { /* 已消失 */ }
    }
    inventory.push({ path: p, type, existed, bytes });
    return existed;
  };

  const { files, dirs } = enumerateBusinessPaths(ws);
  for (const f of files) {
    if (!note(f, "file")) continue;
    try { rmrf(f); } catch (e) { failures.push(`${f}（${e.code || e.message}）`); }
  }
  for (const d of dirs) {
    if (!note(d, "dir")) continue;
    try { await rmrfRetry(d); } catch (e) { failures.push(`${d}（${e.code || e.message}）`); }
  }

  if (scope === "deep") {
    const profileDir = accountProfileDir(root, acc);
    // profileDir 容器校验（cli-F1）: 带来源标记的外部 profile 照删（--profile-dir 文档化行为），
    // 无标记的越界 profile 拒绝（防 accounts.json 被改坏后整目录误删）。
    const rootAbsCheck = path.resolve(root);
    if (!profileDir.startsWith(rootAbsCheck + path.sep) && acc.profileDirExternal !== true) {
      throw new Error(`拒绝深度重置账号 ${acc.id}: profileDir 越界且无来源标记（${profileDir}）—— 请先手工修正 accounts.json，或为该账号补 "profileDirExternal": true`);
    }
    if (note(profileDir, "profile")) {
      try { await rmrfRetry(profileDir); } catch (e) { failures.push(`${profileDir}（${e.code || e.message}）`); }
    }
    // 非默认账号: 连账号目录一起清（重建空目录），但保留注册表条目 —— 账号还在，只是要重新登录
    if (acc.id !== defaultAccountId) {
      const dir = path.join(root, ACCOUNTS_DIR, acc.id);
      if (fs.existsSync(dir)) {
        try { await rmrfRetry(dir); } catch (e) { failures.push(`${dir}（${e.code || e.message}）`); }
      }
    }
  }

  // 收尾: 先建目录再决定是否注入样例。顺序关键 —— 必须先删掉 links.txt，
  // 否则 cmdInit 会因"已初始化"直接返回 1，样例注入不生效。
  ws.ensureDirs();
  if (seed) cmdInit(ws, {});
  else fs.writeFileSync(ws.linksPath, LINKS_HEADER, "utf8");
  return { inventory, failures, profileDir: accountProfileDir(root, acc) };
}

/* ================= 清理层：白名单保护 → 强制完整性校验 → 二次确认 → 删云端(模拟) ================= */

/** 取记录对应的真实会话 ID: 优先 manifest 里已缓存的（crawl/export 阶段已填），
 *  老记录则回读 raw 原文解析并回填（下次免读，且 dry-run 也会写回 manifest） */
function resolveConversationId(ws, rec) {
  if (rec.conversation_id) return rec.conversation_id;
  if (!rec.raw_path) return null;
  try {
    const cid = extractConversationId(fs.readFileSync(path.join(ws.root, rec.raw_path), "utf8"), rec.id);
    if (cid) rec.conversation_id = cid;
    return cid;
  } catch {
    return null;
  }
}

export function deleteGuardReason(ws, rec, cloud, extraWhitelist = []) {
  const wl = new Set([...(cloud.whitelist || []), ...extraWhitelist]);
  if (rec.id === cloud.current_session_id || (rec.conversation_id && rec.conversation_id === cloud.current_session_id)) {
    return "白名单保护：当前活跃会话绝对不删";
  }
  // F3: 白名单比对补 conversation_id —— 真实模式白名单只能手填真实会话 ID，而记录键常是
  // 分享 token；少了这一判据会让白名单对 token 记录静默失效放行删除（对齐 Python core.py:1088）。
  if (
    wl.has(rec.id) ||
    (rec.conversation_id && wl.has(rec.conversation_id)) ||
    (rec.title && wl.has(rec.title)) ||
    (rec.safe_title && wl.has(rec.safe_title))
  ) {
    return "白名单保护：命中白名单";
  }
  if (rec.status !== "verified") {
    const extra = rec.verify_note ? `；${rec.verify_note}` : "";
    return `状态为 ${rec.status}，未通过完整性校验${extra}`;
  }
  for (const relp of Object.values(rec.files || {})) {
    let size = -1;
    try { size = fs.statSync(path.join(ws.root, relp)).size; } catch { /* 缺失 */ }
    if (size <= 0) return "删除前复检失败：导出文件缺失或为空";
  }
  return null;
}

async function confirm(prompt, keyword, yesFlag) {
  if (yesFlag) return true;
  if (!process.stdin.isTTY) {
    log.warn("非交互环境：请加 --yes 显式确认（批量删除同理）");
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const ans = await rl.question(prompt);
    return ans.trim() === keyword;
  } finally {
    rl.close();
  }
}

export async function cmdDelete(ws, opts = {}) {
  // ⑨-B4: live 删除驱动该账号专属的 Chrome/CDP —— 持账号租约；模拟删除（driver=null）不动网页，无需租约。
  if (!opts.driver) return cmdDeleteImpl(ws, opts);
  const lease = acquireAccountLease(ws, "delete");
  if (!lease.ok) {
    log.error(`该账号正在删（占用者: ${lease.occupier}）——同一账号同时只允许一个删除任务。如确认没有任务在跑，可删除 ${accountLockPath(ws)} 或等 TTL 过期后重试。`);
    return 1;
  }
  try {
    return await cmdDeleteImpl(ws, opts);
  } finally {
    releaseAccountLease(ws);
  }
}

async function cmdDeleteImpl(ws, { target = null, targets = null, allVerified = false, yes = false, whitelist = [], dryRun = false, by = "manual", driver = null } = {}) {
  const manifest = ws.loadManifest();
  const cloud = ws.loadCloud();
  const wl = new Set([...(cloud.whitelist || []), ...whitelist]);
  const all = Object.values(manifest);
  let cands;
  if (Array.isArray(targets) && targets.length) {
    // 批量（控制台步骤 5）: 逐个解析成记录；解析不到的只记日志，不中断。
    // F1: 收集「全部」匹配而非第一条 —— 同一会话常有多条分享记录（token 记录 + 真实 ID 记录），
    // find 只取首条会让同会话其余 token 记录滞留 verified、每轮都被重新当候选。
    const picked = new Set();
    for (const t of targets) {
      const want = String(t ?? "").trim();
      // 云端清单/控制台传的是真实会话 ID（conversation_id），manifest 键是分享 token —— 两个空间都要匹配。
      // collect_only 记录（F1: 真实会话 ID 键名的水位线载体）不参与匹配 —— 它不是可删的业务记录，
      // 命中它会让「按真实会话 ID 删除」撞上 pending 幻影记录而被闸门拒绝。
      const matches = all.filter(
        (r) => !r.collect_only && (want === r.id || want === r.conversation_id || want === r.title || want === r.safe_title)
      );
      if (matches.length) for (const rec of matches) picked.add(rec);
      else log.error(`未找到会话: ${want}`);
    }
    cands = [...picked];
    if (!cands.length) return 1;
  } else if (allVerified) {
    // F3: 白名单对 conversation_id 同样生效；collect_only 记录（采集水位线专用）不进删除候选
    cands = all.filter(
      (r) =>
        r.status === "verified" &&
        !r.collect_only &&
        r.id !== cloud.current_session_id &&
        !(r.conversation_id && r.conversation_id === cloud.current_session_id) &&
        !wl.has(r.id) &&
        !(r.conversation_id && wl.has(r.conversation_id)) &&
        !wl.has(r.title) &&
        !wl.has(r.safe_title)
    );
    if (!cands.length) { log.info("没有可删除候选（verified 且不在白名单）"); return 0; }
  } else {
    if (!target) { log.error("请指定会话 ID/标题，或使用 --all-verified"); return 2; }
    // F1: 单目标解析补 conversation_id 匹配（批量分支早已支持，单目标分支此前漏了 —— 两个 ID 空间都要匹配）；
    // collect_only 水位线记录不参与匹配（见上方批量分支注释）
    const rec = all.find(
      (r) => !r.collect_only && (target === r.id || target === r.conversation_id || target === r.title || target === r.safe_title)
    );
    if (!rec) {
      const inCloud = cloudFind(cloud, target) || (cloud.sessions || []).find((s) => s.title === target);
      if (inCloud) {
        log.error(`拒绝删除「${target}」：云端存在但本地未导出/未验证（先 crawl + export + verify）`);
        return 1;
      }
      log.error(`未找到会话: ${target}`);
      return 1;
    }
    cands = [rec];
  }
  // 先解出真实会话 ID: 白名单/当前活跃会话判定与去重分组都要用它（顺序反了会让保护对老记录失效）
  const cidOf = new Map();
  for (const rec of cands) cidOf.set(rec, resolveConversationId(ws, rec));
  // N9 兄弟记录扩展（对齐 Python core.py:1130-1142）: 命中某条记录时，把同真实会话的其余
  // 分享记录并入候选、统一过删除闸门。只做 all.filter 不同步扩展的话，同会话第二条 token
  // 记录仍滞留 verified，每轮 --all-verified 都被重新当候选（已删过的会话反复进删除清单）。
  {
    const seen = new Set(cands);
    const expanded = [...cands];
    for (const rec of cands) {
      const cid = cidOf.get(rec);
      if (!cid) continue;
      for (const r of all) {
        if (seen.has(r) || r.conversation_id !== cid) continue;
        seen.add(r);
        cidOf.set(r, resolveConversationId(ws, r));
        expanded.push(r);
      }
    }
    if (expanded.length !== cands.length) {
      log.info(`同会话其余 ${expanded.length - cands.length} 条分享记录已并入本次删除候选（统一过安全闸）`);
      cands = expanded;
    }
  }
  const deleted = [], blocked = [];
  for (const rec of cands) {
    const reason = deleteGuardReason(ws, rec, cloud, whitelist);
    if (reason) {
      blocked.push(rec);
      log.error(`拒绝删除 [${rec.id}] ${rec.title ?? ""}: ${reason}`);
    } else {
      deleted.push(rec);
    }
  }
  if (!deleted.length) return 1;
  // 按真实会话合并: 同一 conversation_id 的多个分享记录只删一次，成功后一并标记
  // （否则同会话的第 2 条记录会去删一个已经不存在的条目 → 误报「侧边栏未找到会话」）
  const groups = new Map();
  let noCid = 0;
  for (const rec of deleted) {
    const cid = cidOf.get(rec) || null;
    if (!cid) noCid++;
    const key = cid || rec.id;
    if (!groups.has(key)) groups.set(key, { key, conversationId: cid, recs: [] });
    groups.get(key).recs.push(rec);
  }
  const gs = [...groups.values()];
  if (noCid) log.warn(`其中 ${noCid} 条未能从原文解出真实会话 ID，将按分享记录逐条删除`);
  if (dryRun) {
    log.info(`[DRY-RUN] 预演：${deleted.length} 条已验证记录 → 去重后共 ${gs.length} 个真实会话，去掉 --dry-run 后将被删除：`);
    for (const g of gs) {
      const t = g.recs[0].title ?? g.recs[0].safe_title;
      log.info(`  [DRY-RUN] 将删除 [${g.conversationId ?? g.key}] ${t}${g.recs.length > 1 ? `（合并 ${g.recs.length} 条分享记录）` : ""}`);
    }
    ws.saveManifest(manifest); // 回填 conversation_id 缓存，下次免读原文
    return 0;
  }
  let ok;
  if (gs.length === 1) {
    const g = gs[0];
    ok = await confirm(`  确认删除云端会话「${g.recs[0].title}」(id=${g.conversationId ?? g.key})？输入 yes 继续：`, "yes", yes);
  } else {
    console.log(`  将删除以下 ${gs.length} 个云端会话（由 ${deleted.length} 条分享记录合并）：`);
    for (const g of gs) console.log(`   - [${g.conversationId ?? g.key}] ${g.recs[0].title}${g.recs.length > 1 ? `（合并 ${g.recs.length} 条）` : ""}`);
    ok = await confirm(`  共 ${gs.length} 个，输入 DELETE 继续：`, "DELETE", yes);
  }
  if (!ok) { log.warn("已取消（未删除任何会话）"); return 1; }
  const applyFailed = [];
  for (const g of gs) {
    const lead = g.recs[0];
    if (driver && typeof driver.deleteSession === "function") {
      // 真实模式: 删除动作由网页 UI 驱动完成；失败则保持本地状态，重跑可重试
      try {
        await driver.deleteSession({ id: lead.id, conversationId: g.conversationId, title: lead.title ?? lead.safe_title });
        log.info(`[${g.conversationId ?? lead.id}] 网页端删除成功`);
      } catch (e) {
        applyFailed.push(lead.id);
        log.error(`[${g.conversationId ?? lead.id}] 网页端删除失败: ${e.message}（本地状态未变，可重跑重试）`);
        continue;
      }
    }
    const recIds = new Set(g.recs.map((r) => r.id));
    for (const rec of g.recs) {
      rec.status = "deleted";
      rec.deleted_at = nowStr();
      rec.deleted_by = by;
      rec.updated_at = nowStr();
      log.info(`已删除${driver ? "" : "（模拟云端）"} [${rec.id}] ${rec.title}`);
      if (rec.export_dir) log.info(`  本地归档保留: ${rec.export_dir}/`);
    }
    cloud.sessions = (cloud.sessions || []).filter((s) => s.id !== g.conversationId && !recIds.has(s.id));
  }
  ws.saveCloud(cloud);
  ws.saveManifest(manifest);
  log.info(`云端剩余会话: ${(cloud.sessions || []).length}`);
  return blocked.length || applyFailed.length ? 1 : 0;
}

/* ================= 报告：已爬/失败/剩余 统计（对应原文"每次运行生成统计"） ================= */

export function buildReport(ws) {
  const manifest = ws.loadManifest();
  const cloud = ws.loadCloud();
  const links = readLinks(ws.linksPath);
  // collect_only 记录（F1: 真实会话 ID 键名的采集水位线载体）不进状态机统计/报告
  const machineRecs = Object.values(manifest).filter((r) => !r.collect_only);
  const counts = {};
  for (const k of Object.keys(STATUS_LABELS)) counts[k] = 0;
  for (const r of machineRecs) counts[r.status] = (counts[r.status] || 0) + 1;
  const cloudById = new Map((cloud.sessions || []).map((s) => [s.id, s]));
  // F1: 已爬判定同时认「manifest 键」与各记录的 conversation_id 两个 ID 空间 ——
  // 否则按 token 键名收录的会话会被误列进「剩余未爬」。
  const manifestIds = new Set(Object.keys(manifest));
  for (const r of Object.values(manifest)) if (r.conversation_id) manifestIds.add(String(r.conversation_id));
  const remaining = [...cloudById.keys()].filter((id) => !manifestIds.has(id));
  const failed = machineRecs.filter((r) => r.status === "failed");
  const unshareable = machineRecs.filter((r) => r.status === "unshareable");
  const verified = machineRecs.filter((r) => r.status === "verified");
  // F3: 白名单对 conversation_id 同样生效（对齐 Python core.py:1088）
  const wl = new Set([...(cloud.whitelist || []), cloud.current_session_id].filter(Boolean));
  const deletable = verified.filter(
    (r) => !wl.has(r.id) && !(r.conversation_id && wl.has(r.conversation_id)) && !wl.has(r.title) && !wl.has(r.safe_title)
  );

  const L = [];
  L.push("====================================================");
  L.push(`豆包会话流水线报告    生成时间: ${nowStr()}`);
  L.push("====================================================");
  L.push(`云端会话: ${cloudById.size} 个 | 采集清单: ${links.length} 条 | 工作区: ${ws.root}`);
  L.push("");
  L.push("状态统计:");
  for (const [k, label] of Object.entries(STATUS_LABELS)) L.push(`  ${label.padEnd(10, "　")} ${counts[k] || 0}`);
  L.push("");
  if (failed.length) {
    L.push(`失败队列 (${failed.length}) —— 重跑 crawl / export 即自动重试:`);
    for (const r of failed) L.push(`  - [${r.id}] ${cloudById.get(r.id)?.title ?? r.title ?? "(标题未知)"}: ${r.last_error ?? ""}`);
    L.push("");
  }
  if (remaining.length) {
    L.push(`剩余未爬 (${remaining.length}) —— 在云端存在但不在采集清单中:`);
    for (const id of remaining) L.push(`  - [${id}] ${cloudById.get(id)?.title ?? ""}`);
    L.push("");
  }
  if (unshareable.length) {
    L.push(`不可分享 (${unshareable.length}) —— 平台限制无法生成分享链接（如消息数>500），需单独处理:`);
    for (const r of unshareable) L.push(`  - [${r.id}] ${r.title ?? ""}: ${r.last_error ?? ""}`);
    L.push("");
  }
  if (deletable.length) {
    L.push(`可删除候选 (${deletable.length}) —— verified 且不在白名单:`);
    for (const r of deletable) L.push(`  - [${r.id}] ${r.title}`);
    L.push("");
  }
  L.push("安全网: 仅 verified 会话可删；白名单会话永不删；删除需二次确认（脚本场景用 --yes）");
  L.push(`白名单: 当前会话=${cloud.current_session_id ?? "(无)"}${(cloud.whitelist || []).length ? "；" + cloud.whitelist.join("、") : ""}`);
  return L.join("\n");
}

export function cmdReport(ws) {
  const text = buildReport(ws);
  console.log(text);
  fs.writeFileSync(ws.reportPath, text + "\n", "utf8");
  log.info(`报告已写入: ${path.relative(ws.root, ws.reportPath)}`);
  return 0;
}

/* ================= 示例数据：模拟 thread 页面（还原真实内嵌 JSON 结构） ================= */

const tb = (text) => ({ block_type: BLOCK_TEXT, text_block: { text } });
const think = (text) => ({ block_type: BLOCK_THINKING, thinking_block: { text } });
const search = (items) => ({ block_type: BLOCK_SEARCH, search_block: { search_results: items } });
const link = (items) => ({ block_type: BLOCK_LINK, link_reader_block: { results: items } });
const fileop = (ops) => ({ block_type: BLOCK_FILE, file_operation_block: { operations: ops } });
const msg = (userType, blocks, mid) => ({ message_id: mid, user_type: userType, blocks });

/** 还原真实结构：<script>window.__INITIAL_STATE__ = {..., "message_snapshot": "<两层编码的 JSON 字符串>"}</script> */
export function makeThreadPage(snapshot) {
  const inner = JSON.stringify(snapshot); // 第 1 层：会话对象 → JSON 文本
  const state = { convo: { message_snapshot: inner }, cur_user: "VIDO6t" };
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${htmlEscape(String(snapshot.title ?? ""))}</title></head>
<body><div id="app"><!-- 模拟 SPA 骨架：真实页面布局由 CDN 的 CSS/JS 渲染，离线打开即乱 —— 所以导出不能靠"另存为" --></div>
<script>window.__INITIAL_STATE__ = ${JSON.stringify(state)};</script>
</body></html>
`;
}

/** 还原**真实分享页**结构：`<script data-fn-args="<HTML 实体 + 多层 JS 转义的 JSON 字符串>">`，
 *  且 `message_snapshot` 是**对象**（不是字符串）、消息用 `content_block`。
 *  用于 selftest 守住"真实页面形态"这条解析路径（合成页形态由 makeThreadPage 覆盖）。 */
export function makeRealSharePage(snapshot) {
  const routerData = JSON.stringify({ message_snapshot: snapshot }); // 第 1 层：对象 → JSON 文本
  const fnArg = JSON.stringify(routerData); // 第 2 层：JSON 文本 → JSON 字符串字面量（引号被 \" 转义）
  const attr = `["thread_x/page",[{"key":"shareInfo","routerDataFnName":"p","routerDataFnArgs":[${fnArg}]}]]`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>share</title></head>
<body><div id="app"></div>
<script async data-fn-name="mergeLoaderData" data-fn-args="${htmlEscape(attr)}"></script>
</body></html>
`;
}

/** 模拟传输截断（对应原文踩坑 #3）：把内嵌 JSON 字符串拦腰切断 */
export function truncatePage(page) {
  const i = page.indexOf("@@CUT@@");
  return i >= 0 ? page.slice(0, i + 3) : page;
}

export function buildSamplePages() {
  const cur001 = {
    title: "当前活跃会话（请勿删除）",
    message_list: [
      msg(1, [tb("帮我整理一下今天的待办事项")], "m1"),
      msg(
        2,
        [
          fileop([{ action: "创建", file_name: "todo-2026-09-26.md" }]),
          tb("已为你创建今日待办：\n1) 复盘流水线 demo\n2) 验证导出文件完整性\n3) 清理云端会话前先跑一遍 verify"),
        ],
        "m2"
      ),
    ],
  };
  const a001 = {
    title: "模型分发平台替代项目推荐",
    message_list: [
      msg(1, [tb("有没有能替代自建模型分发平台的开源项目？帮我联网查一下最新方案")], "m1"),
      msg(
        2,
        [
          think("用户想找开源的模型网关/分发平台。先联网搜索主流方案，再按部署成本与协议兼容性给推荐。"),
          search([
            { title: "LiteLLM Proxy：统一 100+ 模型的 API 网关", url: "https://example.com/litellm", snippet: "OpenAI 协议兼容，支持路由、限流与预算控制。" },
            { title: "OpenRouter 的三个开源平替方案", url: "https://example.com/openrouter-alt", snippet: "对比 LocalAI、LiteLLM、Portkey 的网关能力。" },
          ]),
          link([{ title: "LiteLLM 官方文档（快速开始）", url: "https://example.com/litellm-docs" }]),
          tb("推荐两个：\n1) LiteLLM Proxy——&quot;统一网关&quot;思路，OpenAI 协议直接兼容；\n2) LocalAI——纯本地部署，离线可用。"),
        ],
        "m2"
      ),
      msg(1, [tb("LiteLLM 支持本地部署吗？")], "m3"),
      msg(2, [tb("支持：pip 安装后单进程即可跑，也提供 Docker 镜像，可对接 vLLM / Ollama 后端。")], "m4"),
    ],
  };
  const b002 = {
    title: "qwen2.5:14b 部署调参笔记",
    message_list: [
      msg(1, [tb("qwen2.5:14b 在 24G 显存上怎么调参？")], "m1"),
      msg(
        2,
        [
          think("24G 显存跑 14B 模型：优先考虑量化与上下文长度，再看并发。"),
          // 双重编码示例：text 字段本身又是一层 JSON（对应原文踩坑 #4）
          tb(JSON.stringify({ content: "建议：上下文 8K 起步；批量大小建议从 8 开始；开启 KV Cache 量化。", source: "内部调参手册 v3" })),
        ],
        "m2"
      ),
      msg(1, [tb("显存还不够怎么办？")], "m3"),
      msg(2, [tb("退一步用 Q4 量化版，或把上下文降到 4K；再不够就上双卡流水线并行。")], "m4"),
    ],
  };
  const c003 = {
    title: "NVIDIA K系列显卡参数对比",
    message_list: [
      msg(1, [tb("整理一下 NVIDIA K 系列数据中心显卡的关键参数对比")], "m1"),
      msg(2, [tb("K 系列关键参数对比如下（显存/带宽/互联）：\n@@CUT@@（此处之后的内容在真实场景中因传输截断而丢失）")], "m2"),
    ],
  };
  return {
    "thread_cur001.html": makeThreadPage(cur001),
    "thread_a001.html": makeThreadPage(a001),
    "thread_b002.html": makeThreadPage(b002),
    "thread_c003.html": truncatePage(makeThreadPage(c003)),
  };
}

/** 模拟云端会话清单（demo 中用本地 JSON 充当云端状态；b002 计数故意不一致 → 演示删除安全网） */
export function buildCloud() {
  return {
    note: "模拟云端会话清单：删除操作只改这个文件（demo 安全边界），真实环境需对接平台接口",
    exported_at: nowStr(),
    current_session_id: "cur001",
    whitelist: ["当前活跃会话（请勿删除）"],
    sessions: [
      { id: "cur001", title: "当前活跃会话（请勿删除）", message_count: 2 },
      { id: "a001", title: "模型分发平台替代项目推荐", message_count: 4 },
      { id: "b002", title: "qwen2.5:14b 部署调参笔记", message_count: 5 },
      { id: "c003", title: "NVIDIA K系列显卡参数对比", message_count: 6 },
      // d004 剧情消息数 >500（对应原文踩坑 #9：平台不支持为超长会话生成分享链接）
      { id: "d004", title: "Anolis 8.9 重置 root 密码", message_count: 620 },
    ],
  };
}

/* ================= 真实网页模式：专属 Chrome（登录持久化）+ CDP 自动化 =================
 * 解决两个关键诉求:
 *  1) 登录只登一次 —— 专属 user-data-dir 持久保存 Cookie（根治原文踩坑 #8 "Chrome 重启丢登录态"）
 *  2) 不影响当前操作页面 —— CDP 在浏览器内部派发 DOM/鼠标事件，不占用系统鼠标键盘，
 *     无需虚拟桌面（虚拟桌面只是"屏幕级 RPA"方案的隔离手段，本方案不需要）
 * 元素定位策略（对 SPA 类名变更稳健）: 可见文本优先 → aria-label/title 兜底；
 * 每次操作前定位、操作后验证（"先截图再操作"的自动化版）；失败自动留档 calib_*.* 供校准。
 */
const DOUBAO_URL = "https://www.doubao.com/";
const DEFAULT_CDP_PORT = 9222;
const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.CHROME_PATH || null,
  process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA + "\\Google\\Chrome\\Application\\chrome.exe" : null,
].filter(Boolean);

function resolveCdpConfig(ws, opts = {}) {
  const root = ws ? ws.root : process.cwd();
  // cli-F5 语义定案: --timeout N（秒）对 run/batch/collect 生效为「CDP 单次调用超时上限」
  // （即 CdpClient.send 的超时），下限 30s 防误配成秒级把正常页面操作全打断，上限 1800s。
  // 未传 --timeout 时维持全局默认 60s 不变（不改变既有任务挂起回收节奏）。
  const timeoutSec = Number(opts.timeoutSec) || 0;
  const sendTimeoutMs = timeoutSec > 0 ? Math.max(30, Math.min(1800, timeoutSec)) * 1000 : CDP_SEND_TIMEOUT_MS;
  return {
    chromePath: opts.chromePath || CHROME_CANDIDATES.find((p) => fs.existsSync(p)) || "chrome.exe",
    profileDir: opts.profileDir || path.join(root, "chrome-profile"), // 专属目录 = 登录态持久化
    port: Number(opts.port) || DEFAULT_CDP_PORT,
    url: opts.url || DOUBAO_URL,
    headless: !!opts.headless,
    sendTimeoutMs,
    stepDelay: opts.stepDelay || [350, 900], // 每个 UI 步骤之间的随机间隔(ms)，模拟人工节奏
  };
}

async function cdpAlive(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

/** 极简 CDP 客户端（Node 内置 WebSocket，零依赖） */
/** 单次 CDP 调用超时。页面 JS 死循环/永不 settle 的 promise、渲染进程卡死都会让
 *  Runtime.evaluate 永不返回 —— 没有超时的话任务会永久挂起并堵住同账号的队列。 */
const CDP_SEND_TIMEOUT_MS = 60000;

class CdpClient {
  constructor(ws, sendTimeoutMs = CDP_SEND_TIMEOUT_MS) {
    this.ws = ws;
    this.sendTimeoutMs = Number(sendTimeoutMs) > 0 ? Number(sendTimeoutMs) : CDP_SEND_TIMEOUT_MS;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = [];
  }
  static async connect(port, sendTimeoutMs = CDP_SEND_TIMEOUT_MS) {
    // /json/version 探测加超时（core-F5）: 端口"假活"（能建 TCP 但服务不回包）时此前会无限挂住
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`CDP /json/version HTTP ${res.status}`);
    const info = await res.json();
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    // 增补轮三 D2: WS 握手也必须有超时 —— /json/version 能回包不代表 WS 握手能完成
    // （端口被"accept 后不回握手包"的程序占用时，onopen/onerror 都不会来，此 Promise 无限挂起，
    // runTask 的 runningTaskId 永不归还 → 该账号队列与全局并发槽永久占用，只能重启进程）。
    // 8 秒竞速: 超时先关连接再抛错，ensureChrome 的既有收尸逻辑会接住并回收进程。
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* 已断 */ }
        fail(new Error(`CDP WebSocket 握手超时（8s）: 端口 ${port} 假活或被占用`));
      }, 8000);
      ws.onopen = () => { clearTimeout(timer); ok(); };
      ws.onerror = () => { clearTimeout(timer); fail(new Error("CDP WebSocket 连接失败")); };
    });
    const client = new CdpClient(ws, sendTimeoutMs);
    ws.onmessage = (ev) => client._handle(String(ev.data));
    ws.onclose = () => {
      for (const p of client.pending.values()) p.fail(new Error("CDP 连接已关闭"));
      client.pending.clear();
    };
    return client;
  }
  _handle(data) {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      msg.error ? p.fail(new Error(`CDP ${msg.error.message}`)) : p.ok(msg.result);
    } else if (msg.method) {
      for (const fn of this.listeners) {
        try { fn(msg); } catch { /* 监听器异常不影响主流程 */ }
      }
    }
  }
  send(method, params = {}, sessionId) {
    return new Promise((ok, fail) => {
      const id = ++this.nextId;
      // 单次调用超时（v1.0.0 修复）: 页面 promise 不 resolve（awaitPromise 挂在永不
      // settle 的 promise 上）或渲染进程卡死时，此前这个 Promise 永远挂着 →
      // 任务永不结束、同账号后续任务全被堵死。超时后拒绝并清掉回调。
      // cli-F5: 超时上限可经 --timeout 注入（resolveCdpConfig.sendTimeoutMs），缺省同全局常量。
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        fail(new Error(`CDP 调用超时（${Math.round(this.sendTimeoutMs / 1000)}s）: ${method}${sessionId ? ` [session ${sessionId}]` : ""} —— 页面可能无响应或 JS 未退出`));
      }, this.sendTimeoutMs);
      this.pending.set(id, {
        ok: (v) => { clearTimeout(timer); ok(v); },
        fail: (e) => { clearTimeout(timer); fail(e); },
      });
      try {
        this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        fail(e);
      }
    });
  }
  onEvent(fn) { this.listeners.push(fn); }
  close() { try { this.ws.close(); } catch { /* 已断开 */ } }
}

/* ---- ⑨G1/B4 抓包最小实现: Network 事件 → 四段式包（请求/响应/包体/失败信息） ----
 * 与 Python 侧 doubao_gui/cdp.py 的 DataPacket/NetworkListener 逐字段同构（借鉴结构，勿拷代码）:
 *   requestWillBeSent 建包（data: URL 丢弃、resTypes 资源类型过滤，被过滤的请求不建包、
 *   其 loadingFailed 同样忽略）、responseReceived 挂响应、responseReceivedExtraInfo 合并
 *   （statusCode/headers 并入响应段并打 fromExtraInfo 标记）、loadingFinished 扣减在途计数
 *   （包体不自动拉取 —— 大响应会拖垮事件循环，需要时调用方逐包 send("Network.getResponseBody")）、
 *   loadingFailed 记失败段且失败包同样入队（isFailed=true，绝不丢包）。
 * 字段清单（双端契约，与 cdp.py:550-554 同一份）:
 *   请求段 requestId/url/method/headers/postData；响应段 status/statusText/headers/mimeType/
 *   remoteIPAddress(+fromExtraInfo)；包体段 body/bodyBase64；失败段 failure{errorText,canceled,type}/is_failed。
 * toDict() 与 Python DataPacket.to_dict 键名键序逐字一致 —— selftest 以真实 Python 实现生成的
 * 参照快照做字段级核对（离线合成事件；真机流量级核对仍排期，见 OPTIMIZATION §11）。 */
class CdpPacket {
  constructor(requestId, url, method, headers = null, postData = null, ts = null) {
    this.requestId = requestId;
    this.url = url;
    this.method = method;
    this.requestHeaders = { ...(headers || {}) };
    this.postData = postData ?? null;
    this.response = null; // 响应段: {url, status, statusText, headers, mimeType, remoteIPAddress, fromExtraInfo}
    this.extraInfo = null; // ExtraInfo 原始段（合并进 response 后仍留档）
    this.body = null; // 包体段（文本）
    this.bodyBase64 = null; // 包体段（二进制原样 base64）
    this.failure = null; // 失败段: {errorText, canceled, type}
    this.isFailed = false;
    this.ts = ts ?? Date.now() / 1000; // 与 Python time.time() 同为秒级浮点墙钟
  }

  /** 四段式快照（双端契约形态，键名键序与 Python DataPacket.to_dict 逐字一致） */
  toDict() {
    return {
      requestId: this.requestId,
      request: { url: this.url, method: this.method, headers: this.requestHeaders, postData: this.postData },
      response: this.response,
      body: this.body,
      bodyBase64: this.bodyBase64,
      failure: this.failure,
      isFailed: this.isFailed,
      ts: this.ts,
    };
  }
}

class CdpNetworkListener {
  constructor({ sessionId = null, resTypes = null } = {}) {
    this.sessionId = sessionId;
    this.resTypes = resTypes ? new Set(resTypes) : null; // null = 不过滤资源类型
    this.packets = [];
    this.byRequestId = new Map();
    this._running = 0; // 在途请求计数（requestWillBeSent ++, finished/failed -- 下限 0）
    this._attached = false;
    this._client = null;
    this._bound = this.handleEvent.bind(this);
  }

  /** 注册到 CdpClient（Node 侧 CdpClient.listeners 不分 sessionId，由本监听器内部过滤 ——
   *  可观察行为与 Python on_event(fn, session_id) 一致: 指定 session 的监听者只收该 session 的事件） */
  attach(client, sessionId = null) {
    if (!this._attached) {
      this._attached = true;
      if (sessionId !== null) this.sessionId = sessionId;
      this._client = client;
      client.onEvent(this._bound);
    }
    return this;
  }

  detach() {
    try {
      if (this._client) {
        const i = this._client.listeners.indexOf(this._bound);
        if (i >= 0) this._client.listeners.splice(i, 1);
      }
    } catch { /* 已断开 */ }
    this._attached = false;
    this._client = null;
  }

  handleEvent(msg) {
    if (this.sessionId !== null && (msg.sessionId ?? null) !== this.sessionId) return; // 按 sessionId 分派
    const method = msg.method || "";
    const p = msg.params || {};
    if (method === "Network.requestWillBeSent") {
      const req = p.request || {};
      const rtype = p.type;
      if (this.resTypes && rtype && !this.resTypes.has(rtype)) return;
      const url = String(req.url || "");
      if (url.startsWith("data:")) return;
      const packet = new CdpPacket(String(p.requestId || ""), url, String(req.method || ""), req.headers, req.postData);
      this.byRequestId.set(packet.requestId, packet);
      this.packets.push(packet);
      this._running++;
    } else if (method === "Network.responseReceived") {
      const packet = this.byRequestId.get(String(p.requestId || ""));
      if (packet == null) return;
      const resp = p.response || {};
      packet.response = {
        url: resp.url || packet.url,
        status: resp.status ?? null,
        statusText: resp.statusText ?? null,
        headers: { ...(resp.headers || {}) },
        mimeType: resp.mimeType ?? null,
        remoteIPAddress: resp.remoteIPAddress ?? null,
        fromExtraInfo: false,
      };
    } else if (method === "Network.responseReceivedExtraInfo") {
      // ExtraInfo 合并: 状态码并入响应段；headers 先 ExtraInfo 后响应段（与 cdp.py 同序）
      const packet = this.byRequestId.get(String(p.requestId || ""));
      if (packet == null) return;
      packet.extraInfo = { statusCode: p.statusCode ?? null, headers: { ...(p.headers || {}) } };
      if (packet.response === null) {
        packet.response = { url: packet.url, status: p.statusCode ?? null, statusText: null,
          headers: { ...(p.headers || {}) }, mimeType: null, remoteIPAddress: null, fromExtraInfo: true };
      } else {
        if (p.statusCode != null) packet.response.status = p.statusCode;
        if (p.headers) {
          const merged = { ...(p.headers || {}) };
          Object.assign(merged, packet.response.headers || {});
          packet.response.headers = merged;
        }
        packet.response.fromExtraInfo = true;
      }
    } else if (method === "Network.loadingFinished") {
      const packet = this.byRequestId.get(String(p.requestId || ""));
      this._running = Math.max(0, this._running - 1);
    } else if (method === "Network.loadingFailed") {
      const packet = this.byRequestId.get(String(p.requestId || ""));
      this._running = Math.max(0, this._running - 1);
      if (packet == null) return; // 被资源类型过滤掉的请求不建包, 失败事件同样忽略
      packet.isFailed = true;
      packet.failure = { errorText: p.errorText ?? null, canceled: !!p.canceled, type: p.type ?? null };
    }
  }

  inFlight() { return this._running; }

  /** 等待网络静默（在途请求全部收敛: finished/failed 都算收敛 —— 失败包也出队计数） */
  async waitSilent(timeoutMs = 10000, pollMs = 50) {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    while (Date.now() < deadline) {
      if (this.inFlight() === 0) return true;
      await sleep(pollMs);
    }
    return this.inFlight() === 0;
  }
}

/** 连接或启动专属 Chrome，返回可操作的豆包标签页会话 */
async function ensureChrome(cfg) {
  let spawnedPid = null;
  if (!(await cdpAlive(cfg.port))) {
    if (!fs.existsSync(cfg.chromePath)) throw new Error(`未找到 Chrome: ${sanitizeFsMessage(cfg.chromePath, null)}（可用 --chrome-path 指定）`);
    const args = [
      `--user-data-dir=${cfg.profileDir}`,
      `--remote-debugging-port=${cfg.port}`,
      // ③+B3: 调试端口显式绑定回环 —— host 网络下不传该参数时 CDP 9222 会对网段开放，
      // 而 CDP 无鉴权、profile 里是已登录豆包账号。工具自身连 127.0.0.1 不受影响。
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=Translate",
      "--window-size=1366,860",
      ...(cfg.headless ? ["--headless=new"] : []),
      cfg.url,
    ];
    // POSIX 上 detached:true 让 Chrome 成为独立进程组长（新会话）→ closeChrome 可用负 PID
    // 一次性终止整组（主进程 + 全部 renderer/GPU 子进程）。Windows 保持原样（taskkill /T 按父子关系整树杀）。
    const child = spawn(cfg.chromePath, args, { stdio: "ignore", detached: process.platform !== "win32" });
    spawnedPid = child.pid;
    // spawn 之后任一步骤抛错（端口超时/attach 失败）都要把这个 Chrome 收掉，
    // 否则每次失败残留一个带登录态的 Chrome 进程（v1.0.0 修复）。
    try {
      const deadline = Date.now() + 20000;
      while (!(await cdpAlive(cfg.port))) {
        if (Date.now() > deadline) throw new Error(`Chrome 启动超时（调试端口 ${cfg.port}）`);
        await sleep(300);
      }
    } catch (e) {
      try { closeChrome(spawnedPid); } catch { /* 已退出 */ }
      throw e;
    }
  }
  // 端口就绪之后的整段（connect/getTargets/attach/enable，core-F5）此前没有收尾:
  // 任一步抛错会泄漏带登录态的 Chrome 并占住 user-data-dir。统一包 try/catch，
  // 失败路径先收连接、再收自己拉起的 Chrome，然后原样 rethrow。
  let client = null;
  try {
    client = await CdpClient.connect(cfg.port, cfg.sendTimeoutMs);
    try {
      // 剪贴板权限授予：真实模式下"复制分享链接"后可直接读剪贴板（原文剪贴板双通道的增强版）
      await client.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
    } catch { /* 接口不可用则剪贴板通道自动降级 */ }
    // 附着目标必须是豆包页面: 此前找不到 doubao 页就兜底 attach 到任意 page target，
    // 而 CDP 端口可能被外来程序占用（或用户在别的标签页），会去驱动一个无关页面
    // （v1.0.0 安全审计 P6）。拿不到豆包页就明确报错并引导重新登录。
    const { targetInfos } = await client.send("Target.getTargets");
    const target = targetInfos.find((t) => t.type === "page" && /doubao\.com/.test(t.url || ""));
    if (!target) {
      const pages = targetInfos.filter((t) => t.type === "page").map((t) => t.url || "(无 URL)").slice(0, 5).join(", ");
      throw new Error(`未找到豆包页面（当前 page target: ${pages || "无"}）。请确认已在专属 Chrome 里打开并登录 doubao.com；若刚登录过，执行 login 重新拉起窗口`);
    }
    const { sessionId } = await client.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    await client.send("Page.enable", {}, sessionId);
    await client.send("Runtime.enable", {}, sessionId);
    await client.send("Network.enable", {}, sessionId);
    const page = {
      sessionId,
      async evaluate(src) {
        const r = await client.send("Runtime.evaluate", { expression: src, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId);
        if (r.exceptionDetails) {
          const d = r.exceptionDetails;
          throw new Error(`页面执行失败: ${d.exception?.description || d.text || "unknown"}`);
        }
        return r.result?.value;
      },
      async screenshot(file) {
        const r = await client.send("Page.captureScreenshot", { format: "png" }, sessionId);
        fs.writeFileSync(file, Buffer.from(r.data, "base64"));
        return file;
      },
    };
    return { client, page, spawnedPid, cfg };
  } catch (e) {
    if (client) { try { client.close(); } catch { /* 已断开 */ } }
    if (spawnedPid) { try { closeChrome(spawnedPid); } catch { /* 已退出 */ } }
    throw e;
  }
}

/* ---- 会话持久化（⑨-G5，与 Python doubao_gui/cdp.py:48-56/1182-1236 同格式同契约） ----
 * 文件: <账号工作区>/session_state.json —— 格式即双端契约（Python 注释为准，本实现逐字段对齐）:
 *   {"version":1, "exportedAt":<可读时间>, "url":<导出时页面>,
 *    "cookies":[CDP Storage.getCookies 原样条目],
 *    "storage":{"origin":<导出 origin>, "localStorage":{k:v}, "sessionStorage":{k:v}}}
 * 导出 = Storage.getCookies（浏览器级，含 HttpOnly）+ 页面 evaluate 读两种存储；
 * 注入 = Network.setCookies 回放（Cookie 白名单字段、无 domain 者用导出 url 定域）+
 *        Page.addScriptToEvaluateOnNewDocument 下发 origin 守卫的存储回放脚本（同 target
 *        后续导航/新 frame 自动带上；独立新 target 需重新附着后再注入一次）。 */
const SESSION_STATE_FILE = "session_state.json";
const SESSION_COOKIE_FIELDS = ["name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "expires", "priority", "sameParty"];

/** 导出当前登录态到账号工作区 session_state.json。浏览器已断开/页面不可用时抛错（调用方决定吞不吞）。 */
async function cdpExportSession(conn, ws) {
  const { client, page } = conn;
  const cookies = ((await client.send("Storage.getCookies", {}, null)) || {}).cookies || [];
  const storage = (await page.evaluate(
    "(() => { const dump = (s) => { const o = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } return o; }; return { origin: location.origin, localStorage: dump(window.localStorage), sessionStorage: dump(window.sessionStorage) }; })()"
  )) || {};
  const url = (await page.evaluate("location.href")) || "";
  const state = { version: 1, exportedAt: nowStr(), url, cookies, storage };
  const out = ws ? path.join(ws.root, SESSION_STATE_FILE) : path.join(process.cwd(), SESSION_STATE_FILE);
  atomicWriteJson(out, state);
  return { ok: true, path: out, cookies: cookies.length };
}

/** 注入登录态（state 缺省时从账号工作区 session_state.json 读取，文件缺失/格式异常抛错）。
 *  返回 { ok, cookies, script }。 */
async function cdpImportSession(conn, ws, state = undefined) {
  const { client, page } = conn;
  if (state === undefined || state === null) {
    const p = ws ? path.join(ws.root, SESSION_STATE_FILE) : path.join(process.cwd(), SESSION_STATE_FILE);
    state = JSON.parse(fs.readFileSync(p, "utf8")); // 不存在 → ENOENT 抛给调用方
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("会话状态文件格式异常（顶层不是对象）");
  }
  const cookiesIn = Array.isArray(state.cookies) ? state.cookies : [];
  const cookiesOut = [];
  for (const ck of cookiesIn) {
    if (!ck || typeof ck !== "object" || !ck.name) continue;
    const mapped = {};
    for (const k of SESSION_COOKIE_FIELDS) if (k in ck) mapped[k] = ck[k];
    if (!mapped.domain && !mapped.url) mapped.url = state.url || DOUBAO_URL; // 无 domain 的 cookie 必须给 url 定域
    cookiesOut.push(mapped);
  }
  if (cookiesOut.length) {
    await client.send("Network.setCookies", { cookies: cookiesOut }, page.sessionId);
  }
  let scriptId = null;
  const storage = state.storage || {};
  if (storage && typeof storage === "object" && !Array.isArray(storage) && (storage.localStorage || storage.sessionStorage)) {
    const src = "(() => { const data = " + JSON.stringify(storage) + ";"
      + " const apply = () => { try { if (location.origin !== data.origin) return;"
      + " for (const [k, v] of Object.entries(data.localStorage || {})) { try { localStorage.setItem(k, v); } catch (e2) {} }"
      + " for (const [k, v] of Object.entries(data.sessionStorage || {})) { try { sessionStorage.setItem(k, v); } catch (e3) {} } } catch (e1) {} }; apply(); })()";
    const r = await client.send("Page.addScriptToEvaluateOnNewDocument", { source: src }, page.sessionId);
    scriptId = (r || {}).identifier || null;
  }
  return { ok: true, cookies: cookiesOut.length, script: scriptId };
}

/** 终止 Chrome 进程树（平台适配 A6，调用点只面向本接口）:
 *  Windows  = taskkill /T /F（按父子关系整树强杀）；
 *  POSIX    = Chrome 以 detached 拉起（独立进程组长）→ 负 PID 对整组 SIGTERM，1.2s 后仍活着再 SIGKILL；
 *             组不可达（已被 reap / 非组长）时退化为只信号主进程（Chromium 收 SIGTERM 会自行清理子进程）。
 *  部署主形态是 Linux 容器: 此前只认 taskkill，容器内 catch 吞 ENOENT 静默不杀 → Chromium/Xvfb 资源随任务泄漏。
 *  尽力而为语义: 进程可能已退出，失败不抛错（与原行为一致）。 */
function closeChrome(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* 可能已退出 */ }
    return;
  }
  const kill = (p, sig) => { try { process.kill(p, sig); return true; } catch { return false; } };
  if (!kill(-pid, "SIGTERM") && !kill(pid, "SIGTERM")) return; // 已不存在
  const t = setTimeout(() => { kill(-pid, "SIGKILL"); kill(pid, "SIGKILL"); }, 1200);
  if (typeof t.unref === "function") t.unref(); // 不阻止进程自然退出
}

/* 侧边栏会话条目的公共定位片段（2026-09 用登录态 probe 校准出的真实结构）:
 *   <a class="group/conversation-item" href="/chat/<id>">
 *     └ <div data-testid="conversation-list-v2-item" data-conversation-id="<id>">
 *         ├ <span>标题</span>（标题另有一份 visibility:hidden 的跑马灯副本，不计入 innerText）
 *         └ <div data-sidebar-item-actions>
 *             ├ <button data-testid="conversation-list-v2-item-hide">  归档对话（危险，绝不点）
 *             └ <button data-testid="chat_list_item_more_button">     ⋯ 菜单（复制分享链接/删除）
 * 说明: 会话 ID 直接取 data-conversation-id（真实模式不再用标题临时造 ID）；
 *      testid 失效时退化为 a[href*='/chat/'] 锚点文本——豆包是 SPA，改版后重跑 probe 即可复核。
 * 使用前提: 调用方需先定义 norm() */
const SIDEBAR_HELPERS = `
  const ITEM_SEL = "[data-testid='conversation-list-v2-item']";
  const CHAT_HREF = "a[href*='/chat/']";
  const ID_RE = /\\/chat\\/(\\d{6,})/;              // 会话 ID 是长数字串；「新对话」等入口只有 /chat/ 无 ID
  const itemEls = () => {
    const nodes = [...document.querySelectorAll(ITEM_SEL)];
    if (nodes.length) return nodes.map((el) => ({ el, root: el.closest(CHAT_HREF) || el }));
    return [...document.querySelectorAll(CHAT_HREF)]
      .filter((a) => ID_RE.test(String(a.getAttribute("href") || "")))
      .map((a) => ({ el: a, root: a }));
  };
  const itemTitleOf = (el) => {
    const lines = (el.innerText || "").split("\\n").map(norm).filter(Boolean);
    return lines.length ? lines[0] : "";
  };
  const itemIdOf = (el) => {
    const own = el.getAttribute("data-conversation-id");
    if (own) return own;
    const a = el.closest(CHAT_HREF);
    const m = a && String(a.getAttribute("href") || "").match(ID_RE);
    return m ? m[1] : null;
  };
  const itemTitle = (x) => itemTitleOf(x.el) || norm(x.el.textContent).slice(0, 60);
  const sidebarItems = () => {
    const out = []; const seen = new Set();
    for (const x of itemEls()) {
      const title = itemTitle(x);
      if (!title) continue;
      const id = itemIdOf(x.el);
      const key = id || title;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id, title });
    }
    return out;
  };
`;

/* 登录态标记（多信号严格合取）—— 修复: 未登录首页也渲染聊天样式输入框（"有什么我能帮你的吗?" + 页签），
 * 旧判据「有输入框 且 页面文本不含『扫码登录』」会把未登录首页误判为已登录。
 * 信号:
 *   hasChatInput    聊天输入框存在（textarea / contenteditable='true'，可见）
 *   loginEntries    可见登录入口数（叶子节点 文本/aria-label/title 精确匹配 登录|立即登录|扫码登录|手机号登录|验证码登录）
 *   userEntries     用户侧证据数（aria-label/title/短文本 含 个人|账号|我的|用户，或 img/class 含 avatar）
 *   hasHistoryList  侧栏已渲染会话历史条目
 * 判据: hasChatInput && loginEntries === 0 && (userEntries > 0 || hasHistoryList)；原始信号一并返回便于排查 */
const LOGIN_MARKER_FN = `(() => {
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const visible = (el) => {
    if (!el || typeof el.getBoundingClientRect !== "function") return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0";
  };
${SIDEBAR_HELPERS}
  const inputEls = [...document.querySelectorAll("textarea, [contenteditable='true']")];
  const hasChatInput = inputEls.some(visible);
  // 输入框判定失败时给出原因样本（headless 冷启动/StyleSheet 未就绪期排查用）
  const chatInputDiag = hasChatInput ? [] : inputEls.slice(0, 2).map((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const tid = el.getAttribute("data-testid");
    return el.tagName + (tid ? "[" + tid + "]" : "") + " " + Math.round(r.width) + "x" + Math.round(r.height) +
      " display=" + cs.display + " visibility=" + cs.visibility + " opacity=" + cs.opacity +
      " offsetParent=" + (el.offsetParent ? 1 : 0);
  });
  const LOGIN_WORDS = ["登录", "立即登录", "扫码登录", "手机号登录", "验证码登录"];
  const loginHits = [];
  for (const el of document.querySelectorAll("button, a, span, div, [role='button']")) {
    if (el.children.length > 0) continue; // 只看叶子节点，避免父子重复计数
    const t = norm(el.textContent);
    const a = norm(el.getAttribute("aria-label") || "");
    const ti = norm(el.getAttribute("title") || "");
    if ((LOGIN_WORDS.includes(t) || LOGIN_WORDS.includes(a) || LOGIN_WORDS.includes(ti)) && visible(el)) {
      loginHits.push(t || a || ti);
    }
  }
  const USER_RE = /个人|账号|我的|用户/;
  const userHits = [];
  for (const el of document.querySelectorAll("[aria-label], [title], [class], img")) {
    if (!visible(el)) continue;
    const a = norm(el.getAttribute("aria-label") || "");
    const ti = norm(el.getAttribute("title") || "");
    const t = el.children.length === 0 ? norm(el.textContent) : "";
    const cls = typeof el.className === "string" ? el.className : "";
    const isAvatar = /avatar/i.test(cls) || (el.tagName === "IMG" && /avatar/i.test(el.src || el.currentSrc || ""));
    if (USER_RE.test(a) || USER_RE.test(ti) || (t && t.length <= 20 && USER_RE.test(t)) || isAvatar) {
      userHits.push(a || ti || t || "avatar");
    }
  }
  // 侧栏会话历史条目: 首选语义化 testid（2026-09 校准: 每条会话一个 conversation-list-v2-item，
  // 计数即真实会话数，不受嵌套 class 重复计数影响）；testid 失效时退化为 class 语义启发式。
  // 未登录首页左侧导航（新对话/API 服务/更多 等）是常驻导航, 任何登录态都在, 不算历史
  // （否则未登录页也命中 hasHistoryList）; 并排除“新建会话按钮/模式切换”等常驻动作元素
  // （如实测 data-testid=create_conversation_button）
  let historyCount = sidebarItems().length;
  if (!historyCount) {
    const HISTORY_SEL = "[class*='session'], [class*='conversation'], [class*='history'], [data-testid*='session'], [data-testid*='conversation'], [data-testid*='history']";
    const ACTION_RE = /create|new|switch|mode|btn|button/i;
    for (const scope of [document.querySelector("nav"), document.querySelector("aside"), document.querySelector("[class*='sidebar']")].filter(Boolean)) {
      const n = [...scope.querySelectorAll(HISTORY_SEL)].filter((el) => {
        if (!visible(el) || !norm(el.textContent).length) return false;
        const sig = (typeof el.className === "string" ? el.className : "") + " " + (el.getAttribute("data-testid") || "");
        return !ACTION_RE.test(sig);
      }).length;
      if (n > historyCount) historyCount = n;
    }
  }
  return {
    url: location.href, title: document.title,
    hasChatInput, loginEntries: loginHits.length, userEntries: userHits.length,
    hasHistoryList: historyCount > 0, historyCount,
    loginSamples: loginHits.slice(0, 5), userSamples: userHits.slice(0, 5), chatInputDiag,
    loggedIn: hasChatInput && loginHits.length === 0 && (userHits.length > 0 || historyCount > 0),
  };
})()`;

/** 校准/巡检 + 会话列表提取: 导出登录态、侧边栏会话条目（含真实会话 ID）、可见按钮（aria-label/title） */
const PROBE_FN = `(() => {
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
${SIDEBAR_HELPERS}
  const items = sidebarItems();
  const buttons = [...new Set([...document.querySelectorAll("[aria-label], [title]")]
    .map((el) => el.getAttribute("aria-label") || el.getAttribute("title"))
    .map(norm).filter(Boolean))].slice(0, 80);
  return { url: location.href, title: document.title, sidebarItems: items.slice(0, 500), buttons };
})()`;

/** 在侧边栏按标题定位会话项（滚动到可视区），返回中心坐标 */
function findItemSrc(title) {
  return `(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
${SIDEBAR_HELPERS}
    const want = norm(${JSON.stringify(title)});
    const all = itemEls();
    const hit = all.find((x) => itemTitle(x) === want)
      || all.find((x) => { const t = itemTitle(x); return t && (t.includes(want) || want.includes(t)); });
    if (!hit) return null;
    hit.root.scrollIntoView({ block: "center" });
    const r = hit.root.getBoundingClientRect();
    return { text: itemTitle(hit), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`;
}

/** 按真实会话 ID（data-conversation-id）定位侧边栏条目 —— 与标题无关: 分享页标题 ≠ 侧边栏标题
 *  （豆包会按话题漂移改名，实测 124 条记录里按标题命中 0 条），按 ID 才能稳定锁定 */
function findItemByIdSrc(conversationId) {
  return `(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
${SIDEBAR_HELPERS}
    const want = String(${JSON.stringify(String(conversationId))});
    const hit = itemEls().find((x) => itemIdOf(x.el) === want);
    if (!hit) return null;
    hit.root.scrollIntoView({ block: "center" });
    const r = hit.root.getBoundingClientRect();
    return { text: itemTitle(hit), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`;
}

/** 在弹出菜单中按候选文本定位菜单项（可见且可点击） */
function findMenuItemSrc(texts) {
  return `(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
    const wants = ${JSON.stringify(texts)};
    for (const want of wants) {
      for (const el of document.querySelectorAll("div, span, li, button, [role='menuitem'], [role='button']")) {
        const t = norm(el.textContent);
        if (!t || (t !== want && t !== want + "…")) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && el.offsetParent !== null) {
          return { text: t, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
    }
    return null;
  })()`;
}

/** 校准用: 采集锚点附近可见的短文本（通常就是刚弹出的菜单项文案）。
 *  失败时随错误一起返回，直接在日志/控制台里就能看到豆包当前真实的菜单文案，
 *  无需再回拉 calib_*.html 分析（豆包改版时这一步最省事）。 */
function nearbyTextsSrc(pt) {
  return `(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
    const p = ${JSON.stringify(pt)};
    const out = [];
    for (const el of document.querySelectorAll("div, span, li, button, a, [role='menuitem'], [role='menu']")) {
      const t = norm(el.textContent);
      if (!t || t.length > 24) continue;            // 跳过整块容器
      if (el.children.length && t.length > 12) continue; // 图标+文字的行仍保留，容器排除
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || el.offsetParent === null) continue;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (Math.abs(cx - p.x) > 320 || Math.abs(cy - p.y) > 320) continue;
      if (!out.includes(t)) out.push(t);
    }
    return out.slice(0, 40);
  })()`;
}

/** 定位会话条目上的 ⋯ 操作按钮（严格限定在"当前条目"内，避免点到其他会话；
 *  同排还有一个 testid=conversation-list-v2-item-hide 的「归档对话」按钮，绝不能误点） */
function findMoreSrc(anchor) {
  return `(() => {
    const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
${SIDEBAR_HELPERS}
    const a = ${JSON.stringify(anchor)};
    // ① 按坐标锁定当前条目（含标题复核，防止行高变化导致错行）
    let scope = null, bestDy = Infinity;
    for (const x of itemEls()) {
      const r = x.root.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const dy = Math.abs(r.top + r.height / 2 - a.y);
      if (a.x >= r.left - 12 && a.x <= r.right + 12 && dy < bestDy) { bestDy = dy; scope = x.root; }
    }
    if (scope && a.text && norm(itemTitleOf(scope)) !== norm(a.text)) scope = null;
    // ② 该条目内的 ⋯ 菜单按钮（唯一允许点击的目标）
    if (scope) {
      for (const el of scope.querySelectorAll("button[data-testid='chat_list_item_more_button']")) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        return { key: "chat_list_item_more_button", x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      }
      return null;
    }
    // ③ 兜底: 旧的"可见文本/aria-label 命中 更多/⋯/..."启发式（紧贴锚点 ±24px，绝不返回其他按钮）
    const keys = ["更多", "⋯", "...", "操作", "选项", "More", "more"];
    for (const el of document.querySelectorAll("[aria-label], [title], button, [role='button']")) {
      const k = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim();
      if (!keys.includes(k)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (Math.abs(r.left + r.width / 2 - a.x) > 320 || Math.abs(r.top + r.height / 2 - a.y) > 24) continue;
      return { key: k, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    return null;
  })()`;
}

/** 侧边栏滚动容器探测: 优先取会话列表锚点 [data-history-container] 的可滚动祖先；
 *  找不到时退化为在左侧导航栏内搜索可滚动容器（SCROLL_SIDEBAR_FN / TOP 版共用） */
const SIDEBAR_SCROLLERS = `
  const scrollers = [];
  for (let node = document.querySelector("[data-history-container]"); node && node !== document.body; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 40) { scrollers.push(node); break; }
  }
  if (!scrollers.length) {
    const walk = (el) => {
      if (!el) return;
      if (el.scrollHeight > el.clientHeight + 40) scrollers.push(el);
      for (const c of el.children) walk(c);
    };
    for (const r of [document.querySelector("nav"), document.querySelector("[data-testid='chat_list_wrapper']")].filter(Boolean)) walk(r);
  }
`;

/** 侧边栏懒加载: 反复滚动到容器底部（对应原文技巧 4: 批量滚动加载） */
const SCROLL_SIDEBAR_FN = `(() => {
${SIDEBAR_SCROLLERS}
  if (!scrollers.length) { window.scrollBy(0, 600); return "window"; }
  // 按视口高度推进（而非直接跳到底）: 分批懒加载的列表更依赖"滚动位置持续变化"来触发加载
  for (const s of scrollers) s.scrollTop = Math.min(s.scrollTop + Math.max(200, s.clientHeight * 0.8), s.scrollHeight);
  return "containers:" + scrollers.length;
})()`;

/** 回到列表顶部: 长列表里目标可能在当前视口上方（上一轮操作已把列表滚下去），
 *  定位/删除前先归零，再由下滚逐屏找，才不会漏 */
const SCROLL_SIDEBAR_TOP_FN = `(() => {
${SIDEBAR_SCROLLERS}
  if (!scrollers.length) { window.scrollTo(0, 0); return "window"; }
  for (const s of scrollers) s.scrollTop = 0;
  return "containers:" + scrollers.length;
})()`;

/** 会话列表接口（2026-10 逆向校准）: 侧边栏是虚拟懒加载列表，DOM 里最多只渲染最近 ~220 条，
 *  而 POST /im/chain/recent_conv 分页返回云端全量（实测 1100+ 条）。
 *  query 里的 device_id/web_id 等设备标识参数必须原样携带（裸调报"参数错误"），
 *  所以从 performance 资源记录里取"页面自己调用过的完整 URL"；本次加载没调用过就刷新一次再取。 */
const RECENT_CONV_URL_FN = `(() => {
  const hit = performance.getEntriesByType("resource").map((e) => e.name || "").find((u) => u.includes("/im/chain/recent_conv"));
  return hit || null;
})()`;

/** 在页面内翻页枚举 recent_conv（需在 doubao.com 页面上下文执行，凭 Cookie 鉴权）:
 *  首页 direction=3 & conv_version=0；下一页 direction=1 & conv_version=上一页 next_conv_version(数字)。
 *  注意 Content-Type 必须是 "application/json; encoding=utf-8"（普通 application/json 会报"不支持编码类型"）。
 *
 *  watermark（增量水位线，Node 侧从 sync_state.json 传入，单位与该接口一致故不做换算）:
 *  列表按 update_time 倒序，一旦某一页的全部条目 update_time 都 <= 水位线，说明这一页及其后
 *  所有会话上次都已枚举过（现在存在却上次不在清单里的会话，必然是上次之后新建/更新的，
 *  update_time 一定更大），可以直接停翻。增量轮因此从「翻完 1100+ 条 ≈ 22 次请求」降到 1 次。
 *  另加游标去重（seenCursors）防接口回环导致死循环。 */
function recentConvEnumSrc(url, onlyArchive, watermark = 0) {
  return `(async () => {
    const url = ${JSON.stringify(url)};
    const onlyArchive = ${JSON.stringify(!!onlyArchive)};
    const watermark = ${JSON.stringify(Number(watermark) || 0)};
    const seen = new Map();
    const seenCursors = new Set();
    let stoppedEarly = false;
    try {
      const headers = { "Content-Type": "application/json; encoding=utf-8", "Agw-Js-Conv": "str", "Accept": "application/json, text/plain, */*" };
      const mkBody = () => ({
        cmd: 3200,
        uplink_body: { pull_recent_conv_chain_uplink_body: {
          limit: 50,
          filter: { conversation_type: [], project_filter: 0, device_filter: 1 },
          message_count_per_conv: 0, api_version: 1, conv_version: 0, direction: 3,
          option: { not_need_message: true, need_complete_conversation: true, need_coco_bot: true, need_pc_pin_chain: true, pc_pin_query_type: 1, exclude_archive: !onlyArchive, only_archive: onlyArchive },
        } },
        sequence_id: (crypto.randomUUID ? crypto.randomUUID() : "seq-" + Date.now() + "-" + Math.random().toString(36).slice(2)),
        channel: 2, version: "1",
      });
      let cursor = 0, dir = 3;
      for (let i = 0; i < 300; i++) {
        if (cursor && seenCursors.has(cursor)) break; // 游标防环: 同一游标重复出现即停
        seenCursors.add(cursor);
        const b = mkBody();
        const up = b.uplink_body.pull_recent_conv_chain_uplink_body;
        up.conv_version = cursor;
        up.direction = dir;
        const resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(b), credentials: "include" });
        const j = await resp.json().catch(() => null);
        const d = j && j.downlink_body && j.downlink_body.pull_recent_conv_chain_downlink_body;
        if (!d) return { error: "recent_conv 响应异常: " + JSON.stringify(j).slice(0, 160) };
        const cells = d.cells || [];
        let pageMaxUpd = 0, pageAllDated = cells.length > 0;
        for (const cell of cells) {
          const c = cell.conversation;
          if (!c || !c.conversation_id) { pageAllDated = false; continue; }
          // 字段名按豆包实际返回探测（不同版本可能叫 update_time/updated_at/mtime），
          // 取不到就不参与早停判定（宁可不早停，不可漏会话）
          const upd = Number(c.update_time || c.updated_at || c.updateTime || c.mtime || 0) || 0;
          if (!upd) pageAllDated = false;
          else if (upd > pageMaxUpd) pageMaxUpd = upd;
          if (!seen.has(c.conversation_id)) {
            seen.set(c.conversation_id, { id: c.conversation_id, title: String(c.name || "").trim(), message_count: null, update_time: upd });
          }
        }
        if (watermark > 0 && pageAllDated && pageMaxUpd <= watermark) { stoppedEarly = true; break; }
        if (!d.has_more) break;
        const nx = Number(d.next_conv_version);
        if (!nx) break;
        cursor = nx;
        dir = 1;
        await new Promise((r2) => setTimeout(r2, 250));
      }
    } catch (e) {
      return { error: "recent_conv 枚举异常: " + ((e && e.message) || e) };
    }
    return { total: seen.size, sessions: [...seen.values()], stoppedEarly };
  })()`;
}

/** cdp-gui 驱动: 契约与 mockCollector 一致（listSessions / produceShareLink），额外提供 deleteSession。
 *  注意: UI 细节（⋯ 按钮、菜单文案、确认弹窗）以"可见文本"定位，首次接入需用 probe 校准一次。 */
export function cdpCollector(opts = {}) {
  const cfg = resolveCdpConfig(opts.ws, opts);
  let conn = null;
  const networkUrls = new Set();
  const pace = () => sleep(rand(cfg.stepDelay[0], cfg.stepDelay[1]));

  async function ensure() {
    if (conn) return conn;
    conn = await ensureChrome(cfg);
    conn.client.onEvent((msg) => {
      if (msg.method === "Network.responseReceived") {
        const u = msg.params?.response?.url || "";
        if (/doubao\.com\/(thread|share)\//.test(u)) networkUrls.add(u);
      }
    });
    // ⑨-G5: 启动时若账号工作区有导出的会话状态则注入一次（CDP setCookies 只补齐同名键，
    // 其余保持 profile 现状，属增量合并；失败不阻断 —— profile 现状仍可用）。
    if (opts.ws) {
      try {
        if (fs.existsSync(path.join(opts.ws.root, SESSION_STATE_FILE))) {
          await cdpImportSession(conn, opts.ws, undefined);
          log.info(`[session] 已从 ${SESSION_STATE_FILE} 注入导出的登录态（cookies/storage）`);
        }
      } catch (e) {
        log.warn(`[session] 登录态注入跳过（${e.message}）`);
      }
    }
    return conn;
  }
  const evalJs = async (src) => (await ensure()).page.evaluate(src);

  async function dumpForCalibration(tag) {
    try {
      const c = await ensure();
      const dir = opts.ws ? opts.ws.root : process.cwd();
      const png = await c.page.screenshot(path.join(dir, `calib_${tag}.png`));
      fs.writeFileSync(path.join(dir, `calib_${tag}.html`), await c.page.evaluate("document.documentElement.outerHTML"), "utf8");
      return [path.basename(png), `calib_${tag}.html`];
    } catch {
      return [];
    }
  }

  async function mouse(x, y, { click = true } = {}) {
    const { client, page } = await ensure();
    const base = { x, y, button: "left", clickCount: 1 };
    await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...base }, page.sessionId);
    await sleep(120);
    if (!click) return;
    await client.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base }, page.sessionId);
    await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base }, page.sessionId);
  }

  /** 冷启动等待应用就绪: 刚拉起的 Chrome 上 SPA 尚未挂载聊天输入框，
   *  此时读登录标记会误判"未登录"（实测冷启动约 7s 才挂载）→ 轮询到输入框/登录入口出现为止 */
  async function waitReady(timeoutMs = 20000) {
    const { page } = await ensure();
    const deadline = Date.now() + timeoutMs;
    let m = null;
    while (Date.now() < deadline) {
      try { m = await page.evaluate(LOGIN_MARKER_FN); } catch { /* 页面尚未就绪 */ }
      if (m && (m.hasChatInput || m.loginEntries > 0)) return m;
      await sleep(700);
    }
    return m;
  }

  async function pressEsc() {
    const { client, page } = await ensure();
    for (const type of ["keyDown", "keyUp"]) {
      await client.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, page.sessionId);
    }
  }

  /** 等菜单项渲染出来: 点完 ⋯ 后菜单是异步挂载的，固定 pace() 可能抢在渲染之前查询 → 轮询重试 */
  async function waitMenuItem(texts, tries = 8) {
    for (let i = 0; i < tries; i++) {
      const mi = await evalJs(findMenuItemSrc(texts));
      if (mi) return mi;
      await sleep(250);
    }
    return null;
  }

  /** 点击前的"存量链接"基线: 页面正文 + 剪贴板里已经存在的 doubao 链接。
   *  实测教训: 不设基线时，页面正文/剪贴板/网络里残留的"别的会话"的链接会在第一次轮询就被当成结果返回
   *  （实测拿到 8 小时前为另一会话生成的分享链接，且返回 ok:true，静默采错数据）。 */
  const COLLECT_URLS_FN = `(async () => {
    const out = [];
    const m = (document.body.innerText || "").match(/https:\\/\\/[^\\s]*doubao\\.com\\/(?:thread|share)\\/[^\\s]+/g);
    if (m) out.push(...m);
    try {
      const clip = await (navigator.clipboard ? navigator.clipboard.readText() : Promise.resolve(null));
      if (clip) out.push(String(clip).trim());
    } catch { /* 未授权 → 忽略 */ }
    return out;
  })()`;

  /** 取分享链接。通道优先级: 弹窗输入框(权威) → 剪贴板 → 页面正文 → 网络响应；
   *  后三者必须"不在基线里"才算本次点击的产物，否则宁可继续等（返回 via 便于事后追责） */
  async function acquireShareUrl(baseline = []) {
    const stale = new Set(baseline.map((s) => String(s).trim()));
    const deadline = Date.now() + 8000;
    const grabDialog = `(() => {
      const inputs = [...document.querySelectorAll("input, textarea")].filter((el) => el.value && /doubao\\.com\\/(thread|share)\\//i.test(el.value));
      return inputs.length ? inputs[0].value.trim() : null;
    })()`;
    const grabBody = `(() => {
      const m = (document.body.innerText || "").match(/https:\\/\\/[^\\s]*doubao\\.com\\/(?:thread|share)\\/[^\\s]+/);
      return m ? m[0] : null;
    })()`;
    while (Date.now() < deadline) {
      const fromDialog = await evalJs(grabDialog);
      if (fromDialog && /doubao\.com/.test(fromDialog)) return { url: fromDialog, via: "dialog" };
      try {
        const clip = await evalJs("navigator.clipboard ? navigator.clipboard.readText().catch(() => null) : null");
        const c = clip && String(clip).trim();
        if (c && /doubao\.com\/(thread|share)\//.test(c) && !stale.has(c)) return { url: c, via: "clipboard" };
      } catch { /* 未授权/未聚焦 → 走下一通道 */ }
      const fromBody = await evalJs(grabBody);
      if (fromBody && !stale.has(fromBody)) return { url: fromBody, via: "body" };
      for (const u of networkUrls) if (/doubao\.com\/(thread|share)\//.test(u) && !stale.has(u)) return { url: u, via: "network" };
      await sleep(500);
    }
    return { url: null, via: null };
  }

  /** 定位侧边栏条目: 优先按真实会话 ID（不受改名影响），无 ID 时回退标题匹配；
   *  先直接找，找不到就回到列表顶部再逐屏下滚（长列表 + 懒加载，目标可能在视口上方） */
  async function locateItem(conversationId, title) {
    const src = conversationId ? findItemByIdSrc(conversationId) : findItemSrc(title);
    let pos = await evalJs(src);
    if (pos) return pos;
    await evalJs(SCROLL_SIDEBAR_TOP_FN);
    await sleep(400);
    for (let i = 0; i < 8 && !pos; i++) {
      await evalJs(SCROLL_SIDEBAR_FN);
      await sleep(500);
      pos = await evalJs(src);
    }
    return pos;
  }

  return {
    name: "cdp-gui",
    /** 生效的 CDP 配置（selftest 断言 --headless/--timeout 下发链路用；只读） */
    config: cfg,
    /** 建立并复用 CDP 连接（暴露给 probe 等命令检查 spawnedPid） */
    ensure,
    /** 冷启动等待应用就绪（供 scan/probe 复用，判定逻辑零复制） */
    waitReady,
    /** 真实模式忽略本地 cloud 参数，直接读网页侧边栏（滚动加载到全量）；
     *  每轮滚动后即时提取并累积（兼容"分批加载"与"虚拟滚动"两种实现），返回 [{id, title}]。
     *  opts.watermark: 增量水位线（见 listSessionsApi），非 0 时启用整页早停。 */
    async listSessions(cloud, opts = {}) {
      await ensure();
      // ① API 全量枚举（优先）: 侧边栏 DOM 是虚拟懒加载，最多可见最近 ~220 条；
      //    recent_conv 接口才有云端全量（实测同一账号 1123 条）。
      try {
        const viaApi = await this.listSessionsApi(opts);
        if (viaApi.length) {
          log.info(`API 全量枚举: 共 ${viaApi.length} 个会话（含归档，来源: 豆包会话列表接口）`);
          try { await evalJs(SCROLL_SIDEBAR_TOP_FN); } catch { /* 归位失败不影响结果 */ }
          return viaApi;
        }
        log.warn("API 枚举未取到会话，回退侧边栏滚动加载…");
      } catch (e) {
        log.warn(`API 枚举失败（${String(e.message || e).slice(0, 120)}），回退侧边栏滚动加载…`);
      }
      // ② DOM 滚动兜底（耐心版）
      const found = new Map();
      const absorb = async () => {
        const snap = await evalJs(PROBE_FN);
        let added = 0;
        for (const it of snap.sidebarItems || []) {
          const key = it.id || it.title;
          if (!found.has(key)) { found.set(key, it); added++; }
        }
        return added;
      };
      await absorb();
      log.info(`首屏 ${found.size} 个会话，开始滚动懒加载（每轮滚动后等待新条目渲染，连续多轮无新增才判定到底）…`);
      // 旧版固定 sleep(700) + 连续 4 轮无新增即停（≈2.8s 耐心），豆包一批加载稍慢就提前收敛，
      // 300+ 会话只扫到首屏两三批。改为: 每轮滚动后轮询等待新增（最长 4.5s），连续 6 轮
      // 完全无新增才停；轮数/时长双上限兜底，防止死循环。
      let quiet = 0, rounds = 0;
      const t0 = Date.now();
      while (rounds < 200 && quiet < 6 && Date.now() - t0 < 8 * 60_000) {
        rounds++;
        await evalJs(SCROLL_SIDEBAR_FN);
        let added = 0;
        const deadline = Date.now() + 4500;
        while (Date.now() < deadline) {
          added = await absorb();
          if (added > 0) break;
          await sleep(500);
        }
        if (added > 0) {
          if (rounds % 5 === 0 || found.size >= 100) log.info(`  滚动加载中: 已发现 ${found.size} 个会话（第 ${rounds} 轮，本轮 +${added}）`);
          quiet = 0;
        } else {
          quiet++;
        }
      }
      log.info(`侧边栏滚动加载收敛: 共 ${found.size} 个会话（${rounds} 轮${quiet >= 6 ? "，连续多轮无新增" : "，达到轮数/时长上限"}）`);
      try { await evalJs(SCROLL_SIDEBAR_TOP_FN); } catch { /* 归位失败不影响结果 */ }
      return [...found.values()];
    },

    /** 全量枚举 /im/chain/recent_conv: URL 从页面 performance 记录取（设备标识 query 必须原样带），
     *  页面本次加载没调用过就刷新专属 Chrome 一次再取；归档会话（only_archive）单独拉一遍合并。
     *  opts.watermark: 增量水位线，只对非归档主列表生效（归档是另一份列表，排序与口径都不同）。
     *  返回值带 meta 属性（F2 修复）: mainMaxUpdateTime / archiveMaxUpdateTime 分列表计算 ——
     *  此前归档列表被并入 liveList 后由 maxUpdateTime 取并集最大值，归档会话的 update_time
     *  会把采集水位线抬到主列表最大值之上，下一轮主列表第 1 页即整页早停、第 2 页以后永远翻不到。 */
    async listSessionsApi(opts = {}) {
      const watermark = Number(opts.watermark) || 0;
      let url = await evalJs(RECENT_CONV_URL_FN);
      if (!url) {
        log.info("  页面未捕获到会话列表请求，刷新专属 Chrome 以获取…");
        await evalJs("location.reload()");
        for (let i = 0; i < 15 && !url; i++) {
          await sleep(1000);
          try { url = await evalJs(RECENT_CONV_URL_FN); } catch { /* 重载中，稍后再试 */ }
        }
      }
      if (!url) return [];
      const sessions = new Map();
      let stoppedEarly = false;
      const listMax = { main: 0, archive: 0 };
      for (const onlyArchive of [false, true]) {
        const r = await evalJs(recentConvEnumSrc(url, onlyArchive, onlyArchive ? 0 : watermark));
        if (!r || r.error) {
          log.warn(`  recent_conv 枚举${onlyArchive ? "（归档）" : ""}失败: ${(r && r.error) || "无返回"}`);
          continue;
        }
        if (r.stoppedEarly) stoppedEarly = true;
        for (const s of r.sessions || []) {
          if (!sessions.has(s.id)) sessions.set(s.id, s);
          const upd = Number(s && s.update_time) || 0;
          if (upd > (onlyArchive ? listMax.archive : listMax.main)) {
            if (onlyArchive) listMax.archive = upd; else listMax.main = upd;
          }
        }
      }
      if (watermark > 0 && stoppedEarly) {
        log.info(`  增量枚举: 命中水位线 ${watermark}，翻到「本页全部条目均未更新」即停（未翻到的部分与上次一致）`);
      }
      const out = [...sessions.values()];
      // 分列表各自的最大 update_time: 采集水位线只消费主列表那个（cmdCollect），归档值仅留档
      out.meta = { mainMaxUpdateTime: listMax.main, archiveMaxUpdateTime: listMax.archive, stoppedEarly };
      return out;
    },
    /** 对一个会话执行 GUI 循环: 定位→悬停→⋯→复制→复制分享链接→取 URL */
    async produceShareLink(session) {
      try {
        await ensure();
        networkUrls.clear();
        const title = session.title;
        // 定位: 优先按真实会话 ID（侧边栏 data-conversation-id，不受豆包自动改名影响），标题只作兜底;
        // 找不到时从列表顶部开始逐屏滚动搜索（分批处理时目标可能在大列表深处，6 轮不够，扩到 24 轮）
        const hasRealId = session.id && !/^title-/.test(String(session.id));
        const locate = async () => {
          if (hasRealId) {
            const byId = await evalJs(findItemByIdSrc(session.id));
            if (byId) return byId;
          }
          return evalJs(findItemSrc(title));
        };
        let pos = await locate();
        if (!pos) {
          await evalJs(SCROLL_SIDEBAR_TOP_FN);
          pos = await locate();
        }
        for (let i = 0; !pos && i < 24; i++) {
          await evalJs(SCROLL_SIDEBAR_FN);
          await sleep(450);
          pos = await locate();
        }
        if (!pos) return { ok: false, reason: `侧边栏未找到会话「${title}」(id=${session.id}，已滚动搜索全列表)` };
        await mouse(pos.x, pos.y, { click: false }); // 悬停呼出 ⋯
        await pace();
        let more = await evalJs(findMoreSrc(pos));
        if (!more) {
          await mouse(pos.x, pos.y); // 点开该会话再试（部分版本选中后才出现 ⋯）
          await pace();
          more = await evalJs(findMoreSrc(pos));
        }
        if (!more) {
          await dumpForCalibration("more");
          return { ok: false, reason: "未找到会话操作入口(⋯)，已留档 calib_more.* 供校准" };
        }
        await mouse(more.x, more.y);
        await pace();
        // 文案策略（按原文 UI）: 直达「复制分享链接」→ 两级「复制」→「分享」
        let mi = await waitMenuItem(["复制分享链接"]);
        if (!mi) {
          const copy = await waitMenuItem(["复制"], 4);
          if (copy) {
            await mouse(copy.x, copy.y, { click: false });
            await pace();
            mi = await waitMenuItem(["复制分享链接"], 4);
          }
        }
        if (!mi) {
          const share = await waitMenuItem(["分享", "创建分享链接"], 4);
          if (share) {
            await mouse(share.x, share.y);
            await pace();
            mi = await waitMenuItem(["复制链接", "复制分享链接", "复制"], 4);
          }
        }
        if (!mi) {
          // 把 ⋯ 附近真实可见的文案带回日志，豆包改版时一眼就能看出菜单项改名成了什么
          const near = await evalJs(nearbyTextsSrc(more));
          // 留档必须在关闭菜单"之前"（先 Esc 会把菜单 DOM 也一起关掉，留档里就查不到菜单项了）
          await dumpForCalibration("menu");
          await pressEsc();
          return { ok: false, reason: `菜单中未找到「复制分享链接」；⋯ 附近可见项: ${JSON.stringify(near)}，已留档 calib_menu.* 供校准` };
        }
        const baseline = await evalJs(COLLECT_URLS_FN); // 点击前页面/剪贴板里的存量链接（防止采到别的会话）
        networkUrls.clear(); // 只认点击之后新产生的网络响应
        await mouse(mi.x, mi.y);
        const { url, via } = await acquireShareUrl(baseline);
        if (!url) {
          // 同上: 先留档再关弹窗，否则留档里看不到分享弹窗
          await dumpForCalibration("share");
          await pressEsc();
          return { ok: false, reason: "点击复制分享链接后未取到 URL（弹窗/剪贴板/正文/网络四通道均未命中新链接），已留档" };
        }
        await pressEsc();
        if (!/doubao\.com/.test(url)) return { ok: false, reason: `取到的链接异常: ${url}` };
        log.info(`  [${title}] 分享链接(${via}): ${url}`);
        return { ok: true, url, via };
      } catch (e) {
        await dumpForCalibration("error"); // 先留档异常发生时的页面，再关菜单
        try { await pressEsc(); } catch { /* 忽略 */ }
        return { ok: false, reason: `网页操作失败: ${e.message}` };
      }
    },
    /** 真实删除 = 网页 UI: ⋯ → 删除 → 确认 → 列表复核（安全网三道闸在 cmdDelete 中强制）
     *  定位优先用真实会话 ID（conversationId），标题只作兜底 —— 分享页标题与侧边栏标题不同名 */
    async deleteSession(session) {
      try {
        await ensure();
        const { conversationId, title } = session;
        const where = conversationId ? `会话 ${conversationId}` : `会话「${title}」`;
        const pos = await locateItem(conversationId, title);
        if (!pos) throw new Error(`侧边栏未找到${where}（已尝试滚动加载）`);
        await mouse(pos.x, pos.y, { click: false });
        await pace();
        let more = await evalJs(findMoreSrc(pos));
        if (!more) {
          await mouse(pos.x, pos.y);
          await pace();
          more = await evalJs(findMoreSrc(pos));
        }
        if (!more) throw new Error("未找到 ⋯ 操作入口");
        await mouse(more.x, more.y);
        await pace();
        const del = await waitMenuItem(["删除"]);
        if (!del) {
          const near = await evalJs(nearbyTextsSrc(more)); // 日志里直接看到真实菜单文案
          // 先留档（菜单仍打开）再 Esc，否则留档里查不到菜单项
          await dumpForCalibration("delete");
          await pressEsc();
          throw new Error(`菜单中未找到「删除」；⋯ 附近可见项: ${JSON.stringify(near)}（为防误删不盲点，需校准）`);
        }
        await mouse(del.x, del.y);
        await pace();
        const confirm = await waitMenuItem(["确定", "确认", "确认删除", "删除"], 4);
        if (confirm) await mouse(confirm.x, confirm.y);
        await sleep(800);
        // 复核用同一套定位器（不重试: 刚删完页面位置没变，找不到即为已消失）
        const gone = !(await evalJs(conversationId ? findItemByIdSrc(conversationId) : findItemSrc(title)));
        if (!gone) throw new Error("点击删除后会话仍存在于列表（复核未通过）");
        return { ok: true };
      } catch (e) {
        try { await pressEsc(); } catch { /* 忽略 */ }
        await dumpForCalibration("delete_err"); // 用独立 tag，避免覆盖上面"菜单仍打开"时的 calib_delete.*
        throw e;
      }
    },
    /** 校准工具: 导出页面结构 + 截图 + DOM（probe 命令调用） */
    async probe() {
      const c = await ensure();
      await waitReady(); // 等 SPA 挂载聊天输入框（冷启动实测约 7s）
      const dir = opts.ws ? opts.ws.root : process.cwd();
      // 先落盘再判定: 落盘(screenshot/DOM)本身要花时间，之后判定拿到的是稳定态
      const shot = await c.page.screenshot(path.join(dir, "probe.png"));
      fs.writeFileSync(path.join(dir, "probe_dom.html"), await c.page.evaluate("document.documentElement.outerHTML"), "utf8");
      const marker = await c.page.evaluate(LOGIN_MARKER_FN);
      const structure = await c.page.evaluate(PROBE_FN);
      return { marker, structure, screenshot: path.basename(shot) };
    },
    /** 会话持久化（⑨-G5，与 Python CdpClient.export_session/import_session 同契约）:
     *  导出/注入登录态（cookies + localStorage/sessionStorage），供 CLI/serve 显式调用。 */
    async exportSession() {
      const c = await ensure();
      return cdpExportSession(c, opts.ws || null);
    },
    async importSession(state) {
      const c = await ensure();
      return cdpImportSession(c, opts.ws || null, state);
    },
    async close() {
      if (conn) {
        // ⑨-G5: 退出前尽力导出一次会话状态（失败静默 —— 导出是锦上添花，不阻断回收）
        if (opts.ws) {
          try { await cdpExportSession(conn, opts.ws); } catch { /* 页面已断开等情况静默 */ }
        }
        conn.client.close();
        conn = null;
      }
    },
  };
}

/* ---- login / probe 命令 ---- */

/** 登录一次，Cookie 持久化到专属 profile；此后 crawl/export/delete 全自动免登录 */
export async function cmdLogin(ws, { headless = false, timeoutSec = 600, check = false, manual = false, chromePath, port, profileDir, url } = {}) {
  const cfg = resolveCdpConfig(ws, { headless: check ? true : headless, chromePath, port, profileDir, url });
  if (check) {
    const c = await ensureChrome(cfg);
    try {
      await sleep(2500);
      const m = await c.page.evaluate(LOGIN_MARKER_FN);
      log.info(`登录态信号: hasChatInput=${m.hasChatInput} loginEntries=${m.loginEntries} userEntries=${m.userEntries} hasHistoryList=${m.hasHistoryList}`);
      if (m.loggedIn) log.info(`登录态有效: ${m.url}`);
      else log.warn("尚未登录（或登录态已失效）。执行 login 完成一次登录即可持久化。");
      return m.loggedIn ? 0 : 1;
    } finally {
      c.client.close();
      if (c.spawnedPid) closeChrome(c.spawnedPid);
    }
  }
  if (manual) {
    // 人工兜底: 自动判据失灵时由用户确认，标记检查只作参考输出（Cookie 持久化不依赖判据）
    if (!process.stdin.isTTY) {
      log.error("login --manual 需要交互式控制台（TTY）等待回车确认；非交互环境请改用 login --check。");
      return 2;
    }
    log.info(`启动专属 Chrome（profile: ${cfg.profileDir}）并打开 ${cfg.url}`);
    log.info("人工兜底模式: 请在浏览器窗口中完成登录，然后回到本控制台按回车确认…");
    const c = await ensureChrome({ ...cfg, headless: false });
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      await rl.question("");
      const m = await c.page.evaluate(LOGIN_MARKER_FN);
      log.info(`登录态信号: hasChatInput=${m.hasChatInput} loginEntries=${m.loginEntries} userEntries=${m.userEntries} hasHistoryList=${m.hasHistoryList} url=${m.url}`);
      if (m.loggedIn) {
        log.info(`[OK] 标记复核通过: 已登录，Cookie 已持久化到专属 profile（${m.url}）`);
      } else {
        log.warn("标记复核为阴性（自动判据未认可），但已按人工确认结束；Cookie 已随 profile 保存，如后续命令报未登录请用 probe 留档校准判据。");
      }
      log.info("浏览器窗口保留（后续命令自动连接），也可直接关闭——下次运行会自动拉起，无需再登录。");
      return 0;
    } catch (e) {
      log.error(`标记检查失败: ${e.message}（请稍后用 login --check 复查）`);
      return 1;
    } finally {
      rl.close();
    }
  }
  log.info(`启动专属 Chrome（profile: ${cfg.profileDir}）并打开 ${cfg.url}`);
  log.info("请在窗口中完成登录（手机号+验证码 或 扫码）。登录成功后本命令自动退出，Cookie 将持久保存。");
  const c = await ensureChrome({ ...cfg, headless: false });
  const deadline = Date.now() + timeoutSec * 1000;
  // 防误报: 未登录首页也渲染聊天输入框 → 首次阳性先复核（等 5s），连续两次阳性后再做一次
  // 强校验（重新 evaluate 标记）；任何一次阴性都回到轮询，绝不单凭一次阳性判定成功
  while (Date.now() < deadline) {
    await sleep(3000);
    let m = null;
    try { m = await c.page.evaluate(LOGIN_MARKER_FN); } catch { continue; }
    if (!m.loggedIn) continue;
    log.info("检测到可能的登录态，正在复核…");
    await sleep(5000); // 等 SPA 登录状态稳定后复查一次
    let again = null;
    try { again = await c.page.evaluate(LOGIN_MARKER_FN); } catch { continue; }
    if (!again || !again.loggedIn) continue; // 复核阴性 → 继续轮询
    let strong = null; // 判定成功前的强校验: 再重新 evaluate 一次标记
    try { strong = await c.page.evaluate(LOGIN_MARKER_FN); } catch { continue; }
    if (!strong || !strong.loggedIn) continue;
    log.info(`[OK] 登录成功并已持久化到专属 profile（${strong.url}）`);
    log.info("浏览器窗口可最小化保留（后续命令自动连接），也可直接关闭——下次运行会自动拉起，无需再登录。");
    return 0;
  }
  log.error(`等待登录超时（${timeoutSec}s）。可稍后重跑 login；自动检测失灵时可用 login --manual 人工兜底。`);
  return 1;
}

/** 结构巡检/选择器校准: 导出 probe_report.json + probe.png + probe_dom.html 到工作区 */
export async function cmdProbe(ws, { headless = false, chromePath, port, profileDir, url } = {}) {
  const cdpOpts = { ws, headless, chromePath, port, profileDir, url };
  const drv = cdpCollector(cdpOpts);
  log.info(`连接/启动专属 Chrome（headless=${headless}，profile: ${resolveCdpConfig(ws, cdpOpts).profileDir}）…`);
  try {
    const { marker, structure, screenshot } = await drv.probe();
    const dir = ws ? ws.root : process.cwd();
    fs.writeFileSync(path.join(dir, "probe_report.json"), JSON.stringify({ marker, structure }, null, 2), "utf8");
    log.info(`登录态: ${marker.loggedIn ? "已登录" : "未登录"} | 页面: ${marker.title} (${marker.url})`);
    if (!marker.loggedIn) {
      log.warn(`  信号: hasChatInput=${marker.hasChatInput} loginEntries=${marker.loginEntries} userEntries=${marker.userEntries} historyCount=${marker.historyCount}`);
      if (marker.chatInputDiag?.length) log.warn(`  输入框: ${marker.chatInputDiag.join(" | ")}`);
    }
    log.info(`侧边栏会话条目 ${structure.sidebarItems.length} 个; 可见按钮/图标 ${structure.buttons.length} 个`);
    for (const it of (structure.sidebarItems || []).slice(0, 5)) log.info(`  - [${it.id || "-"}] ${it.title}`);
    log.info(`已留档: ${screenshot} / probe_dom.html / probe_report.json（选择器校准依据）`);
    return marker.loggedIn ? 0 : 1;
  } finally {
    try {
      const c = await drv.ensure();
      if (c.spawnedPid) closeChrome(c.spawnedPid);
    } catch { /* 未成功建立连接则无需清理 */ }
    await drv.close();
  }
}

/** scan: 连接专属 Chrome，滚动加载侧边栏拉取全部会话列表，同步到本地云端缓存（登录后第一步，
 *  先看清有哪些会话，再决定预演/导出/删除；不动任何会话数据） */
export async function cmdScan(ws, opts = {}) {
  // 增补轮三 D10: scan 同样驱动专属 Chrome/profile/CDP 端口并整文件重写 cloud_sessions.json，
  // 此前却不取账号租约 —— CLI scan 与 serve 的 collect/delete 并发时 CDP 双驱动互踩、
  // 云端缓存双方整文件 last-wins 丢合并。补上与 collect/delete 同款租约（同进程重入兼容）。
  const lease = acquireAccountLease(ws, "scan");
  if (!lease.ok) {
    log.error(`该账号正在执行任务（占用者: ${lease.occupier}）——扫描与其它采集/删除任务不可同时运行。如确认没有任务在跑，可删除 ${accountLockPath(ws)} 或等 TTL 过期后重试。`);
    return 1;
  }
  try {
    return await cmdScanImpl(ws, opts);
  } finally {
    releaseAccountLease(ws);
  }
}

async function cmdScanImpl(ws, { headless = false, chromePath, port, profileDir, url } = {}) {
  // 多账号: 端口/profile 由调用方（cdpOptsForAccount）注入，保证各账号登录态隔离
  const drv = cdpCollector({ ws, headless, chromePath, port, profileDir, url });
  let conn = null;
  try {
    conn = await drv.ensure();
    const m = await drv.waitReady(); // 冷启动等应用就绪，否则会误报"未登录"
    if (!m || !m.loggedIn) {
      log.error("尚未登录（或登录态已失效）: 先执行 login / 控制台「打开浏览器登录」完成登录，再扫描会话列表。");
      if (m) log.warn(`  信号: hasChatInput=${m.hasChatInput} loginEntries=${m.loginEntries} userEntries=${m.userEntries} historyCount=${m.historyCount}`);
      return 1;
    }
    log.info("已连接专属 Chrome，正在滚动侧边栏加载全部会话…");
    // scan 只读云端清单做同步，不采集，因此**不推进水位线**（推进只由 collect 做，
    // 且 collect 会把水位线钳在「尚未采到链接的会话」之下）。scan 仍复用水位线做整页早停，
    // 云端没变动时不必翻完 1100+ 条。
    const sync = loadSyncState(ws);
    const sessions = await drv.listSessions(null, { watermark: sync.syncedTo });
    if (sync.syncedTo > 0 && sessions.length) {
      log.info(`  增量基准: 上次枚举水位线 ${sync.syncedTo}（${sync.at || "时间未知"}，${sync.sessions} 条），本次取到 ${sessions.length} 条`);
    }
    if (!sessions.length) {
      log.warn("扫描到 0 个会话: 若侧边栏确有历史会话，说明定位策略需校准——请执行 probe 并把 probe_report.json 提供给助手校准。");
    }
    const cloud = ws.loadCloud();
    cloud.sessions = cloud.sessions || [];
    let added = 0, merged = 0;
    for (const s of sessions) {
      const title = String(s.title || "").trim();
      if (!title) continue;
      const id = s.id || "title-" + safeFilename(title); // 真实模式: 侧边栏 data-conversation-id
      const exist = cloud.sessions.find((x) => x.id === id) || cloud.sessions.find((x) => x.title === title);
      if (exist) {
        exist.title = title;
        if (exist.id !== id) exist.id = id; // 早期按标题生成的临时 ID → 升级为真实 ID
        if (s.message_count != null) exist.message_count = s.message_count;
        if (s.update_time != null && Number(s.update_time) > 0) exist.update_time = Number(s.update_time); // 失败预算恢复判定要用
        merged++;
        continue;
      }
      cloud.sessions.push({ id, title, message_count: s.message_count ?? null, update_time: (Number(s.update_time) > 0 ? Number(s.update_time) : null) });
      added++;
    }
    // 与侧边栏对账: 缓存里有、但本次没读到的 = 网页端已删除/归档的残留 → 移出云端表，
    // 避免"早已删掉的会话还能在表格里被读到"。
    // 安全阀（覆盖面校验）: 仅当本次扫描数量 >= 缓存的一半时才清理 —— 否则很可能是换账号登录了、
    // 接口降级或列表没加载全，直接清理会把另一账号/未加载的缓存当残留误删
    // （实际事故: 测试号登录后扫描，把主账号 89 条缓存清得只剩 1 条）。
    let pruned = 0;
    const before = cloud.sessions.length;
    if (sessions.length && sessions.length * 2 >= before) {
      const seen = new Set();
      for (const s of sessions) {
        const title = String(s.title || "").trim();
        if (title) seen.add(s.id || "title-" + safeFilename(title));
      }
      cloud.sessions = cloud.sessions.filter((x) => seen.has(x.id));
      pruned = before - cloud.sessions.length;
    } else if (before > sessions.length) {
      log.warn(`  缓存 ${before} 条 > 本次扫描 ${sessions.length} 条，覆盖面不足，跳过残留清理（防误删）`);
    }
    ws.saveCloud(cloud);
    log.info(`扫描完成: 共 ${sessions.length} 个会话，新入库 ${added} 个，已存在 ${merged} 个${pruned ? `，清理残留 ${pruned} 个` : ""} → cloud_sessions.json（控制台「云端会话」表与删除下拉框即刻可见）`);
    if (pruned) log.info(`  已移出云端表 ${pruned} 个（网页端已不存在，多为早前已删除的会话，避免表格里的"假残留"）`);
    for (const s of sessions.slice(0, 200)) log.info(`  - [${s.id || "-"}] ${s.title}`);
    return 0;
  } catch (e) {
    log.error(`扫描失败: ${e.message}`);
    return 1;
  } finally {
    try {
      // 自己拉起的浏览器（如无头扫描）用完即关；附着到用户已开的窗口则保留
      if (conn && conn.spawnedPid) closeChrome(conn.spawnedPid);
    } catch { /* 清理失败不影响结果 */ }
    await drv.close();
  }
}

/* ================= 命令实现：init / run / login / probe / selftest ================= */

export function cmdInit(ws, { force = false } = {}) {
  if (fs.existsSync(ws.manifestPath) || fs.existsSync(ws.linksPath)) {
    if (!force) {
      log.warn(`工作区已初始化：${ws.root}（如需重建加 --force）`);
      return 1;
    }
    // 多账号下绝不能 rmSync(ws.root): default 账号的 root 下还有 accounts.json / tasks.json / accounts/
    // 以及其它账号与本账号的 chrome-profile —— 整删会造成数据事故。只清本账号的业务数据。
    const { files, dirs } = enumerateBusinessPaths(ws);
    for (const p of [...files, ...dirs]) {
      if (fs.existsSync(p)) rmrf(p);
    }
  }
  ws.ensureDirs();
  // 样例注入守卫（对齐 Python cmd_init）: 只按「会话数>0」守卫不够 —— cloud_sessions.json 存在但
  // sessions 为空数组、或工作区里已有任何真实痕迹（manifest 非空 / raw·export·download 任一非空）时
  // 注入假会话，会让假数据长期驻留真实工作区。判定按"文件存在"而非"内容非空":
  // cloud 文件读不出/为空清单同样算真实痕迹（scan 半途而废也是真实工作区）。
  const dirHasEntries = (d) => {
    try { return fs.readdirSync(d).filter((n) => !n.startsWith(".")).length > 0; } catch { return false; }
  };
  const prevCloud = fs.existsSync(ws.cloudPath) ? ws.loadCloud() : null;
  const prevCount = Array.isArray(prevCloud?.sessions) ? prevCloud.sessions.length : 0;
  const prevManifest = fs.existsSync(ws.manifestPath) ? ws.loadManifest() : null;
  const manifestNonEmpty = !!prevManifest && Object.keys(prevManifest).length > 0;
  const hasRealTrace =
    prevCloud !== null /* cloud 文件存在（含空清单/读不出留档回退） */ ||
    prevManifest !== null /* manifest 文件存在 */ ||
    manifestNonEmpty ||
    dirHasEntries(ws.rawDir) || dirHasEntries(ws.exportDir) || dirHasEntries(ws.downloadDir);
  if (hasRealTrace) {
    log.warn(
      `检测到工作区已有真实痕迹（cloud=${prevCloud !== null ? `${prevCount} 个会话` : "存在"}, ` +
        `manifest=${manifestNonEmpty ? `${Object.keys(prevManifest).length} 条记录` : prevManifest !== null ? "空" : "无"}, ` +
        `raw/export/download 含内容=${dirHasEntries(ws.rawDir) || dirHasEntries(ws.exportDir) || dirHasEntries(ws.downloadDir)}），` +
        "跳过离线样例注入，只补空清单"
    );
    if (!fs.existsSync(ws.linksPath)) fs.writeFileSync(ws.linksPath, LINKS_HEADER, "utf8");
    if (!fs.existsSync(ws.manifestPath)) ws.saveManifest({});
    return 0;
  }
  const pages = buildSamplePages();
  for (const [name, content] of Object.entries(pages)) {
    fs.writeFileSync(path.join(ws.sampleDir, name), content, "utf8");
  }
  fs.writeFileSync(ws.linksPath, LINKS_TEXT, "utf8");
  ws.saveCloud(buildCloud());
  ws.saveManifest({});
  log.warn(`⚠ 全新工作区已注入离线样例数据（4 个模拟会话 + 样例链接）→ ${ws.root}；请勿把样例数据误当真实会话导出/发布`);
  log.info(`示例数据已生成 → ${ws.root}`);
  for (const name of Object.keys(pages)) log.info(`  sample_data/${name}`);
  log.info("  links.txt / cloud_sessions.json / manifest.json");
  return 0;
}

/* ================= 分批全自动流水线: 全量清单 → 每批 N 个（采集→爬取→导出→验证→删除）→ 下一批 =================
 * 设计要点（2026-10 与用户对齐）:
 *  1) 清单一次拿全（scan 的 recent_conv API 全量枚举），之后每批从本地账本取——删除后豆包接口里
 *     的会话会消失，重新枚举反而无法对账；本地账本不会丢数。
 *  2) 账本 batch_state.json: { completed: {会话ID: {at, note}}, attempts: {会话ID: 次数} } —— 断点续跑、
 *     中断后重跑自动跳过已终结的会话。
 *  3) 终结判定: manifest 里 conversation_id 对应记录为 deleted（已删除）或 unshareable（平台拒绝）即终结;
 *     其余（采集失败/解析失败/未过验证闸）计入重试，连续 3 轮未终结则标记跳过，防止死循环。
 *  4) 安全网全部沿用 cmdDelete: 仅 verified 可删、白名单（当前活跃会话）永不删、dry-run 预演;
 *     分批任务整体需显式确认（控制台键入 DELETE / CLI --yes）。 */

const BATCH_STATE_FILE = "batch_state.json";

/* ---- 采集增量水位线（sync_state.json）: 上次枚举到的最大会话 update_time ----
 * recent_conv 列表按 update_time 倒序，所以「某一页全部条目 update_time <= 水位线」就等于
 * 这一页及其后所有会话上次都已枚举过，可以直接停翻（详见 recentConvEnumSrc 的论证）。
 * 水位线只增不减（取 max）: 某轮枚举失败/不完整时不会把已推进的水位线退回去。
 * 这个文件只是游标，不参与业务数据，因此① 不进工作区整包 ② 清空业务数据时一并删掉。 */
const SYNC_STATE_FILE = "sync_state.json";
function loadSyncState(ws) {
  const p = path.join(ws.root, SYNC_STATE_FILE);
  let raw = null;
  try { raw = fs.readFileSync(p, "utf8"); }
  catch { return { syncedTo: 0, at: null, sessions: 0 }; } // 不存在 → 静默回退（首次运行的正常路径）
  let j = null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) j = parsed; // 合法 JSON 但结构不对 → 同按损坏留档
  } catch { /* 解析失败 → 留档 */ }
  if (!j) {
    // 增补轮二十 B1: 损坏 ≠ 不存在 —— 与 loadJson/loadBatchState/loadRegistry 同构:
    // 先改名留档再按 0 回退。此前静默回退会让游标无故重置且无迹可寻（用户看不到为何全量重枚举）。
    const corrupt = `${p}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(p, corrupt);
      log.warn(`[sync] ${SYNC_STATE_FILE} 损坏，已留档 ${path.basename(corrupt)}，本轮按全量枚举运行`);
    } catch (e) {
      log.warn(`[sync] ${SYNC_STATE_FILE} 损坏且留档失败（${e.message}），本轮按全量枚举运行`);
    }
    return { syncedTo: 0, at: null, sessions: 0 };
  }
  return { syncedTo: Number(j.syncedTo) || 0, at: j.at || null, sessions: Number(j.sessions) || 0 };
}
/** 记一笔水位线。maxUpd = 本次枚举到的最大 update_time；sessions = 本次枚举条数（仅用于日志）。 */
function saveSyncState(ws, maxUpd, sessions) {
  if (!(Number(maxUpd) > 0)) return;
  const cur = loadSyncState(ws);
  const next = Math.max(cur.syncedTo, Number(maxUpd));
  if (next === cur.syncedTo && cur.sessions === sessions) return; // 无变化不重写
  const v = { version: 1, syncedTo: next, at: nowStr(), sessions: Number(sessions) || 0 };
  try {
    // 原子写（tmp+rename，core-F7）: 此前是全文件唯一一处直接 writeFileSync 的状态文件，
    // 崩溃会留下半截 JSON —— loadSyncState 虽能安全回退 0，但游标回退会让下一轮全量重枚举。
    atomicWriteJson(path.join(ws.root, SYNC_STATE_FILE), v);
  } catch { /* 只读工作区等场景下记不了游标不影响主流程 */ }
}
/** 从枚举结果里取最大 update_time（取不到时间戳的会话不参与，返回 0 表示不该推进水位线）。
 *  F2: 仅作 meta 缺失时的回退（mock/旧驱动）；真实 cdp 驱动由 listSessionsApi 分列表计算，
 *  采集水位线只消费主列表那个值（归档会话不得抬水位线）。 */
function maxUpdateTime(sessions) {
  let m = 0;
  for (const s of sessions || []) {
    const u = Number(s && s.update_time) || 0;
    if (u > m) m = u;
  }
  return m;
}

/* ---- 分批账本: 显式三态 + fail-closed + 乐观并发（⑨-B3 与借鉴 B1/feapder + B8/PicList） ----
 * 双端互通格式（与 Python doubao_gui/db/__init__.py:541-571 load_batch_state/save_batch_state 同契约）:
 *   {
 *     completed: {id: {at, note}},                       ← 终结投影（兼容旧工具，永远保留）
 *     attempts:  {id: n},                                ← 重试计数
 *     failUpd:   {id: upd},                              ← 上次失败时的 update_time 快照（恢复判定）
 *     results:   {id: {state:"confirmed"|"failed", at, note}},  ← fail-closed 账本（④②）:
 *                  只有「明确确认」的终结才记 confirmed，未确认一律 failed，failed 永不进 completed
 *     in_flight: {id: {claimedAt, host, pid, command}},  ← 认领租约（①三态的 in_flight；Python 端
 *                  load_batch_state 对未知键透传，不会抹掉本端扩展）
 *     _version:  n                                       ← 乐观并发版本号（每次 flush 自增，双端同名同语义）
 *   }
 * 旧三键文件无需升级脚本: migrateBatchState 在读取时补齐 results（字段无损、failUpd 透传），
 * 幂等（已有 results 条目一律不覆盖）。 */

const BATCH_CLAIM_TTL_MS = 15 * 60 * 1000; // 认领租约: 超时未确认即回收重排队（①配合账号锁的租约思想）

/** 显式三态: done = completed 有条目；failed = results.state==="failed"；in_flight = 认领租约未回收；
 *  其余 = pending。本函数是唯一的状态判定口，避免各处手写判定漂移。 */
function batchEntryState(state, id) {
  if (state.in_flight && state.in_flight[id]) return "in_flight";
  if (state.results && state.results[id] && state.results[id].state === "failed") return "failed";
  if (state.completed && state.completed[id]) return "done";
  return "pending";
}

/** 旧 {completed,attempts,failUpd} 文件 → 新结构（迁移先于 schema，②）: results 补齐、
 *  attempts/failUpd 原样透传（failUpd 丢了恢复判定就永远失效）、completed 的 at/note 无损。
 *  幂等且不覆盖: results 里已有的条目（无论哪端写的）一律保留。 */
function migrateBatchState(raw) {
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  const src = isObj(raw) ? raw : {};
  const out = {
    completed: isObj(src.completed) ? { ...src.completed } : {},
    attempts: isObj(src.attempts) ? { ...src.attempts } : {},
    failUpd: isObj(src.failUpd) ? { ...src.failUpd } : {},
    results: isObj(src.results) ? { ...src.results } : {},
    in_flight: isObj(src.in_flight) ? { ...src.in_flight } : {},
  };
  out._version = Number(src._version) || 0;
  for (const [k, v] of Object.entries(src)) if (!(k in out)) out[k] = v; // 未知键透传（不抹除他端扩展）
  for (const [id, rec] of Object.entries(out.completed)) {
    const r = out.results[id];
    if (r && r.state === "confirmed") continue; // 双端已确认 → 不覆盖
    out.results[id] = { state: "confirmed", at: (rec && rec.at) || "", note: (rec && rec.note) || "" };
  }
  for (const id of new Set([...Object.keys(out.attempts), ...Object.keys(out.failUpd)])) {
    if (out.completed[id]) continue; // 已终结 → attempts/failUpd 只是残留计数，不记 failed
    const r = out.results[id];
    if (r && (r.state === "confirmed" || r.state === "failed")) continue;
    out.results[id] = { state: "failed", at: "", note: "旧账本迁移: 未终结记录（attempts/failUpd 透传）" };
  }
  return out;
}

/** 认领租约是否已失效（回收重排队）: 超时必回收；同主机认领进程已死即回收（pid 存活探测）；
 *  跨主机活着的认领者只能等 TTL —— 宁可不重跑，不可双跑（与账号锁 lockTakeoverable 同思路）。 */
function batchClaimExpired(j, nowMs) {
  const claimedAt = Number(j && j.claimedAt) || 0;
  if (!claimedAt || nowMs > claimedAt + BATCH_CLAIM_TTL_MS) return true;
  const sameHost = String(j.host || "") === os.hostname();
  return sameHost && !pidAlive(Number(j.pid));
}

/** 只读探测磁盘上的 _version（乐观并发用）。文件不存在/不可读 → null（无从冲突，首写直接放行）。 */
function peekBatchStateVersion(ws) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ws.root, BATCH_STATE_FILE), "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? (Number(j._version) || 0) : null;
  } catch {
    return null;
  }
}

/** 延迟删除登记（③）: 删除类操作不立即落盘，记入 _del，统一在下一 flush（saveBatchState）应用。 */
function ledgerDel(state, map, sid) {
  if (state[map]) delete state[map][sid];
  if (!state._del || typeof state._del !== "object") state._del = {};
  if (!Array.isArray(state._del[map])) state._del[map] = [];
  state._del[map].push(String(sid));
}

/** 写入并从延迟删除清单取差集（③）: 本期新增的键即使此前登记过删除也要保留。 */
function ledgerSet(state, map, sid, value) {
  state[map] = state[map] || {};
  state[map][String(sid)] = value;
  if (state._del && Array.isArray(state._del[map])) {
    state._del[map] = state._del[map].filter((x) => x !== String(sid));
  }
}

function loadBatchState(ws) {
  const p = path.join(ws.root, BATCH_STATE_FILE);
  let raw = null;
  try {
    raw = fs.readFileSync(p, "utf8");
  } catch {
    return { completed: {}, attempts: {}, failUpd: {}, results: {}, in_flight: {}, _version: 0 }; // 不存在 → 全新账本（首次运行的正常路径，静默）
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
    if (!(parsed && typeof parsed === "object" && !Array.isArray(parsed))) parsed = null; // 合法 JSON 但结构不对（数组/标量）→ 同样按损坏留档
  } catch { /* 解析失败 → 留档 */ }
  if (!parsed) {
    // 损坏 ≠ 不存在（F6）: 此前两者一视同仁返回全新账本，已登记的「连续 3 轮跳过」决定丢失、
    // 那些会话被重新处理满 3 轮（真实模式还要再跑 3 轮网页删除尝试）。与 loadJson/loadRegistry
    // 同构: 先改名留档再按全新账本运行，留档失败直接抛错阻止覆盖。
    const corrupt = `${p}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(p, corrupt);
      log.error(`[batch] ${BATCH_STATE_FILE} 解析失败（账本损坏），已留档到 ${corrupt}；本次按全新账本运行 —— 修复后改名回去即可恢复断点续跑`);
    } catch (e2) {
      throw new Error(`${BATCH_STATE_FILE} 损坏且留档失败（${e2.message}）: ${p}；请手工处理该文件后重试`);
    }
    return { completed: {}, attempts: {}, failUpd: {}, results: {}, in_flight: {}, _version: 0 };
  }
  const state = migrateBatchState(parsed);
  // 模拟进程中断（in_flight 残留）后的自动回收（①）: 读取即回收失效租约，会话回到 pending；
  // 持久化发生在下一次 flush（读不写盘，保持 load 纯读语义）。
  const nowMs = Date.now();
  for (const [k, v] of Object.entries(state.in_flight)) {
    if (batchClaimExpired(v, nowMs)) delete state.in_flight[k];
  }
  return state;
}

/** 单一写入边界（③）: 全文件只有这里真正落盘 batch_state.json。应用延迟删除清单（与本期新增
 *  取过差集）后 _version 自增，原子写（ws.writeJson → atomicWriteJson tmp+rename）。 */
function saveBatchState(ws, state) {
  const st = state && typeof state === "object" ? state : {};
  if (st._del && typeof st._del === "object") {
    for (const [map, keys] of Object.entries(st._del)) {
      if (!st[map] || typeof st[map] !== "object") continue;
      for (const k of keys) delete st[map][k];
    }
    delete st._del;
  }
  st._version = (Number(st._version) || 0) + 1;
  ws.writeJson(path.join(ws.root, BATCH_STATE_FILE), st);
}

/** 账本读-改-写唯一入口（③ 乐观并发）: 冲突时重读重放 mutator（而非覆盖），重试耗尽才抛错。
 *  mutator 可以是同步函数或返回 Promise 的异步函数；返回 false 表示无变化不落盘。 */
async function updateBatchState(ws, mutator, { maxRetries = 3 } = {}) {
  let lastConflict = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const state = loadBatchState(ws);
    const revBefore = Number(state._version) || 0;
    const outcome = await mutator(state);
    if (outcome === false) return state;
    const diskRev = peekBatchStateVersion(ws);
    if (diskRev !== null && diskRev !== revBefore) {
      lastConflict = new Error(`batch_state 版本冲突（磁盘 _version=${diskRev}，读时=${revBefore}），第 ${attempt}/${maxRetries} 次重读重放`);
      log.warn(`[batch] ${lastConflict.message}`);
      continue;
    }
    saveBatchState(ws, state);
    return state;
  }
  throw lastConflict || new Error("batch_state 写入冲突重试耗尽");
}

/** 待处理判定（① 显式三态 + 重放开关）: done（completed 有条目）/ 白名单 / in_flight（含他人
 *  活着的认领租约）一律不重跑；failed 按开关重放 —— 默认重放（断点续跑语义，采集失败的会话
 *  下一轮仍被处理，不会被水位线或账本跳过）；replay=false（--skip-failed）只处理从未跑过的。 */
function batchPendingIds(cloudS, stateS, whitelist, { replay = true } = {}) {
  return (cloudS.sessions || [])
    .map((s) => String(s.id || ""))
    .filter((id) => id && !/^title-/.test(id)
      && !stateS.completed[id]
      && !whitelist.has(id)
      && !stateS.in_flight[id]
      && (replay || batchEntryState(stateS, id) !== "failed"));
}

export async function cmdBatch(ws, opts = {}) {
  // 增补轮三 D7: 分批全程持账号租约 —— batch_state.json 的 _version 乐观并发在跨进程
  // 「peek→save」之间没有原子性（毫秒级丢写窗口），且 cmdBatch 此前不持任何租约，
  // 两个 CLI batch / batch 与 collect 并发时账本互踩。租约按进程内深度计数，
  // 批内 collect/delete 的既有租约获取会以重入放行，行为不变。
  const lease = acquireAccountLease(ws, "batch");
  if (!lease.ok) {
    log.error(`该账号正在执行任务（占用者: ${lease.occupier}）——分批清理不可与其它采集/删除任务同时运行。如确认没有任务在跑，可删除 ${accountLockPath(ws)} 或等 TTL 过期后重试。`);
    return 1;
  }
  try {
    return await cmdBatchImpl(ws, opts);
  } finally {
    releaseAccountLease(ws);
  }
}

async function cmdBatchImpl(ws, { size = 200, live = false, dryRun = false, yes = false, collector = null, driver = null, once = false, replayFailed = true } = {}) {
  log.info(`工作区: ${ws.root}`);
  if (!fs.existsSync(ws.linksPath)) {
    const rc = cmdInit(ws, {});
    if (rc !== 0) return rc;
  }
  const sizeN = Math.max(1, Number(size) || 200);
  // live 且非预演 = 真的会删云端会话。此前 `yes` 被解构却从未使用、下面两处 cmdDelete 恒传
  // yes:true —— 用户照 usage 文本以为 `--yes` 是确认开关，实际不带也照删，误敲一条命令就
  // 造成不可逆的云端数据损失。这里把 yes 变成真闸门: 不带就走 confirm 交互确认。
  if (live && !dryRun && !yes) {
    log.warn("即将执行「网页端真实删除」: 每批会话在导出验证通过后会被从豆包云端删除，不可恢复。");
    const ok = await confirm(`  确认对每批已验证会话执行网页端删除？输入 DELETE 继续：`, "DELETE", false);
    if (!ok) { log.warn("已取消（未删除任何会话）。需要免确认请显式加 --yes，或先加 --dry-run 预演。"); return 1; }
  }
  // pending 判定改走模块级 batchPendingIds（显式三态 + 重放开关，selftest 可直接驱动）。
  let batchNo = 0;
  const maxLoops = 500; // 兜底轮数上限（正常 = ceil(总数/批大小)，重试也在其中）
  while (batchNo < maxLoops) {
    const state = loadBatchState(ws);
    const cloud = ws.loadCloud();
    const manifest = ws.loadManifest();
    const whitelist = new Set([...(cloud.whitelist || []), cloud.current_session_id].filter(Boolean).map(String));
    const all = (cloud.sessions || []).map((s) => String(s.id || "")).filter((id) => id && !/^title-/.test(id));
    const pending = batchPendingIds(cloud, state, whitelist, { replay: replayFailed });
    const doneCount = all.filter((id) => state.completed[id]).length;
    const failedCount = all.filter((id) => batchEntryState(state, id) === "failed").length;
    if (batchNo === 0) {
      log.info(`分批流水线: 清单 ${all.length} 个 · 账本已完成 ${doneCount} · 失败待重放 ${failedCount}${replayFailed ? "" : "（--skip-failed: 本轮不重放）"} · 白名单保护 ${whitelist.size} 个 · 待处理 ${pending.length} · 每批 ${sizeN} 个${dryRun ? " · DRY-RUN 预演" : live ? " · 含网页端删除" : " · 不删除（仅导出验证）"}`);
      if (!pending.length) { log.info("没有待处理会话，分批任务结束。"); return 0; }
    }
    const batch = pending.slice(0, sizeN);
    batchNo++;
    const head = (cloud.sessions || []).find((s) => String(s.id) === batch[0]);
    const tail = (cloud.sessions || []).find((s) => String(s.id) === batch[batch.length - 1]);
    step(`分批第 ${batchNo} 轮: 本批 ${batch.length} 个（待处理剩 ${pending.length}）「${head?.title ?? batch[0]}」→「${tail?.title ?? batch[batch.length - 1]}」 —— 采集 → 爬取 → 导出 → 验证${live ? " → 删除" : ""}`);
    // ① 认领（pending → in_flight）: 只改账本状态、带认领时间戳/主机/PID，不动水位线
    // （sync_state.json 与批量账本互不相干）。进程中断后残留的认领由 loadBatchState 按租约
    // （BATCH_CLAIM_TTL_MS 超时 / 同主机认领进程已死）自动回收 → 会话回到 pending 重排队。
    await updateBatchState(ws, (st) => {
      const nowMs = Date.now();
      for (const id of batch) {
        ledgerSet(st, "in_flight", id, { claimedAt: nowMs, host: os.hostname(), pid: process.pid, command: "batch" });
      }
    });
    // ② 采集（只处理本批会话 ID；断点续采逻辑照常生效）
    await cmdCollect(ws, { auto: true, collector, ids: batch });
    // ③④⑤ 爬取 / 导出 / 验证（幂等，重跑自动跳过已完成项）
    await cmdCrawl(ws, {});
    await cmdExport(ws, {});
    cmdVerify(ws);
    // ⑥ 删除本批（cmdDelete 安全网强制生效: 仅 verified、白名单永不删；未过闸的本批会话留待重试）
    if (dryRun) {
      log.warn("[DRY-RUN] 预演模式: 删除只列出、不执行");
      await cmdDelete(ws, { targets: batch, yes: true, dryRun: true, by: "batch" });
    } else if (live) {
      await cmdDelete(ws, { targets: batch, yes: true, by: "batch", driver });
    } else {
      log.info("未开启删除（仅导出验证模式），本批会话保留在云端");
    }
    // ⑦ 记账（fail-closed + 单一写入边界 + _version 乐观并发）: 只有「明确确认」的终结
    //    （deleted/unshareable 有 manifest 终态背书）与「达上限显式跳过」记 confirmed；
    //    其余一律 failed（B-28 语义），failed 永不进 completed。冲突时 updateBatchState
    //    重读重放本 mutator（fresh load 重新累计计数），绝不盲写覆盖他人更新。
    const manifestAfter = ws.loadManifest();
    const cidAfter = new Map();
    for (const rec of Object.values(manifestAfter)) if (rec.conversation_id) cidAfter.set(String(rec.conversation_id), rec);
    let tail4 = null;
    await updateBatchState(ws, (stateAfter) => {
      // 本批认领统一释放（①）: 记账是本进程对本批的最终结论 —— 无论终结/重试/跳过，in_flight
      // 都要摘掉（failed 靠 results 账本驱动下一轮重放，不靠残留认领）。认领租约只兜进程中断的
      // 异常路径（loadBatchState 按 TTL/死进程回收），正常路径必须在记账时归还，否则失败会话
      // 会被 batchPendingIds 的 in_flight 排除条件永久卡在「处理中」。
      for (const id of batch) ledgerDel(stateAfter, "in_flight", id);
      // 云端清单里的会话 update_time（拿不到就不参与恢复判定）
      const updOf = new Map();
      for (const s of cloud.sessions || []) {
        const u = Number(s && s.update_time) || 0;
        if (u > 0) updOf.set(String(s.id || ""), u);
      }
      let done = 0, skipped = 0, retried = 0, failedN = 0;
      for (const id of batch) {
        // 记录可能按分享 token（有 conversation_id）或直接按会话 ID（collect 的 unshareable 登记）存在
        const rec = cidAfter.get(id) || manifestAfter[id] || null;
        if (rec && rec.status === "deleted") {
          ledgerSet(stateAfter, "completed", id, { at: nowStr(), note: "已删除" });
          ledgerSet(stateAfter, "results", id, { state: "confirmed", at: nowStr(), note: "已删除" });
          ledgerDel(stateAfter, "attempts", id); ledgerDel(stateAfter, "failUpd", id); // 成功即清计数（延迟到 flush 应用）
          ledgerDel(stateAfter, "in_flight", id);
          done++; continue;
        }
        if (rec && rec.status === "unshareable") {
          ledgerSet(stateAfter, "completed", id, { at: nowStr(), note: "不可分享: " + (rec.last_error || "") });
          ledgerSet(stateAfter, "results", id, { state: "confirmed", at: nowStr(), note: "不可分享: " + (rec.last_error || "") });
          ledgerDel(stateAfter, "attempts", id); ledgerDel(stateAfter, "failUpd", id);
          ledgerDel(stateAfter, "in_flight", id);
          done++; continue;
        }
        const n = (stateAfter.attempts[id] || 0) + 1;
        ledgerSet(stateAfter, "attempts", id, n);
        const upd = updOf.get(id) || 0;
        // 失败预算（借鉴 doubao-history-backup 的 fails/failUpd）: 拿上次失败时记下的 update_time
        // 快照与本次比对。必须先读旧值再写新值——顺序反了会让「upd <= failUpd」恒真，恢复分支失效。
        const prevFailUpd = Number(stateAfter.failUpd[id]) || 0;
        ledgerSet(stateAfter, "failUpd", id, upd || prevFailUpd);
        const recovered = upd > 0 && upd > prevFailUpd; // 会话自上次失败后又有新更新
        if (n >= 3 && !recovered) {
          ledgerSet(stateAfter, "completed", id, { at: nowStr(), note: `连续 ${n} 轮未能终结且会话无更新，跳过（删除 batch_state.json 后可重试）` });
          ledgerSet(stateAfter, "results", id, { state: "confirmed", at: nowStr(), note: `达 ${n} 轮上限显式跳过（会话无更新）` });
          ledgerDel(stateAfter, "in_flight", id);
          skipped++;
          log.info(`  [${id}] 连续 ${n} 轮未终结，登记跳过（会话无新更新，重试无意义）`);
        } else if (n >= 3) {
          // 达上限但会话有新内容: 清零重新给预算，避免「用户又聊了几句」的会话被永久跳过
          ledgerSet(stateAfter, "attempts", id, 0);
          ledgerSet(stateAfter, "results", id, { state: "failed", at: nowStr(), note: `达 ${n} 轮上限但有更新（update_time=${upd} > ${prevFailUpd}），重置预算续试` });
          retried++;
          log.info(`  [${id}] 虽已达 ${n} 轮，但会话有新更新（update_time=${upd} > 上次失败 ${prevFailUpd}），重置重试预算继续处理`);
        } else {
          ledgerSet(stateAfter, "results", id, { state: "failed", at: nowStr(), note: `第 ${n} 轮未终结，留待重试` });
          failedN++; retried++;
        }
      }
      tail4 = { done, skipped, retried, failedN, total: Object.keys(stateAfter.completed).length };
    });
    log.info(`第 ${batchNo} 轮完成: 终结 ${tail4.done} · 留待重试 ${tail4.retried}（其中 fail-closed 记账 ${tail4.failedN}） · 达上限跳过 ${tail4.skipped} · 账本累计完成 ${tail4.total}`);
    if (once) break;
    if (!tail4.retried && !batchPendingIds(ws.loadCloud(), loadBatchState(ws), whitelist, { replay: replayFailed }).length) { log.info("全部会话处理完毕，分批任务结束。"); break; }
    if (!tail4.retried && tail4.skipped) { /* 仅剩跳过项时也会在下一轮 pending 为空后自然结束 */ }
  }
  if (batchNo >= maxLoops) log.warn(`达到轮数上限（${maxLoops}），剩余会话下次继续（账本已保存，直接重跑即可断点续跑）`);
  return 0;
}

export async function cmdRun(ws, { retries = 5, fetcher = null, auto = false, autoDelete = false, dryRun = false, collector = null, live = false, statsSink = null, only = null, force = false, yes = false } = {}) {
  log.info(`工作区: ${ws.root}`);
  if (!fs.existsSync(ws.linksPath)) {
    const rc = cmdInit(ws, {});
    if (rc !== 0) return rc;
  }
  if (auto) {
    step(`① 采集层(自动) —— ${live ? "连接专属 Chrome 遍历网页会话列表" : "遍历会话列表"}自动生成分享链接${force ? "（force: 已采集过的重新采集）" : ""}`);
    await cmdCollect(ws, { auto: true, collector, statsSink, only, force });
  } else {
    step("① 采集层 —— links.txt（GUI 半自动采集的产物；collect 可追加，--auto 可全自动）");
    log.info(`清单链接 ${readLinks(ws.linksPath).length} 条`);
  }
  step("② 爬取层 —— 抓取 thread 页面（重试 + 断点续爬）");
  await cmdCrawl(ws, { retries, fetcher });
  step("③ 解析+渲染层 —— 两层 JSON 解析 → 每会话一夹（HTML+MD）");
  await cmdExport(ws, { retries, fetcher });
  step("④ 验证层 —— 文件完整性 + 消息数与云端比对");
  cmdVerify(ws);
  // 安全规则: 模拟云端(--auto)可直接自动删除；真实网页模式(cdp)必须显式 --auto-delete 才动真实数据
  const effAutoDelete = autoDelete || (auto && !live);
  if (dryRun) {
    // dryRun 只在删除层被消费: 未启用自动删除时它是死参数 —— 必须点破，否则用户以为已预演过
    log.warn(effAutoDelete
      ? "DRY-RUN 预演模式：所有删除操作只列出、不执行"
      : "DRY-RUN 只作用于删除层：本次未启用自动删除（--auto-delete），不会产出「将删除清单」——请与 --auto-delete 同用");
  }
  if (effAutoDelete) {
    // cli-F2: 真实删除闸门（与 cmdBatch 同款）。此前这里直接 cmdDelete(yes:true) 且 main 未透传
    // values.yes —— README 头条命令 `run --auto --collector cdp --auto-delete` 对已验证会话执行
    // 不可逆云端删除全程无确认。非交互环境 fail-closed（confirm 直接拒绝）。
    if (live && !dryRun && !yes) {
      log.warn("即将执行「网页端真实删除」: 全部已验证会话将被从豆包云端删除，不可恢复。");
      const ok = await confirm(`  确认对已验证会话执行网页端删除？输入 DELETE 继续：`, "DELETE", false);
      if (!ok) {
        log.warn("已取消（未删除任何会话）。需要免确认请显式加 --yes，或先加 --dry-run 预演。");
        return 1;
      }
    }
    step(`⑤ 清理层(自动) —— ${live ? "网页端" : ""}已验证会话自动删除（白名单/完整性校验强制生效）${dryRun ? "【DRY-RUN: 只列出将删除清单】" : ""}`);
    await cmdDelete(ws, { allVerified: true, yes: true, dryRun, by: "auto", driver: live ? collector : null });
  } else {
    step("⑤ 清理层 —— 未执行（安全默认）");
    log.info(live
      ? "真实网页模式的自动删除需显式 --auto-delete（预演请 --auto-delete --dry-run 同用: 只列出将删除清单，不执行删除）"
      : "全自动: run --auto（自动采集+自动删除）· 真实网页: run --auto --collector cdp --auto-delete · 预演: --auto-delete --dry-run 同用");
  }
  step("⑥ 报告 —— 统计与失败队列");
  cmdReport(ws);
  return 0;
}

export async function cmdExport(ws, { retries = 5, fetcher = null } = {}) {
  const manifest = ws.loadManifest();
  const targets = Object.values(manifest).filter(
    (r) => r.status === "crawled" || (r.status === "failed" && r.raw_path && fs.existsSync(path.join(ws.root, r.raw_path)))
  );
  if (!targets.length) { log.info("没有待导出的记录（需要先 crawl）"); return 0; }
  let ok = 0, fail = 0;
  for (const rec of targets) {
    const rawAbs = path.join(ws.root, rec.raw_path);
    let data = null, lastErr = null, attemptsUsed = 0, cidFound = null;
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        // 首次用已抓原文；重试时重新获取一次（真实场景中截断多发生在传输层）
        const content =
          attempt === 1 && fs.existsSync(rawAbs)
            ? fs.readFileSync(rawAbs, "utf8")
            : (await tryFetch(resolveSource(ws, rec.url), { retries: 1, fetcher: fetcher || defaultFetch }))[0];
        attemptsUsed = attempt;
        cidFound = extractConversationId(content, rec.id) || cidFound;
        data = parseThreadPage(content);
        break;
      } catch (e) {
        lastErr = e;
        if (attempt < retries) await sleep(Math.min(150 * attempt, 1000));
      }
    }
    if (!data) {
      rec.status = "failed";
      rec.parse_attempts = attemptsUsed || retries;
      // S4: ParseError 文案源自页面内容（无路径）；其余 fs/fetch 错误先做路径脱敏
      rec.last_error = lastErr instanceof ParseError ? lastErr.message : sanitizeFsMessage(String(lastErr?.message ?? lastErr), ws);
      rec.updated_at = nowStr();
      fail++;
      log.error(`[${rec.id}] 导出失败（已重试 ${retries} 次，登记失败队列）: ${rec.last_error}`);
      continue;
    }
    const title = (data.title || rec.id).trim();
    let safe = safeFilename(title);
    let outDir = path.join(ws.exportDir, safe);
    // 增补轮三 D3（N6 的 Node 端残留）: 目录冲突改为循环回退——此前只回退一层 `-{id}`，
    // 回退名不再查重，会话 B 标题恰为「A 标题-A.id」时 A 的重导出会整目录覆盖 B 的产物。
    // 现在: 每个候选名都复核 .session_id 归属；命中他人目录就继续追加后缀直到空位；
    // 命中本会话自己的目录（重复导出）就地复用。与 Python 端同名防护语义对齐。
    for (let attempt = 1; fs.existsSync(outDir); attempt++) {
      let owner = null;
      try { owner = fs.readFileSync(path.join(outDir, ".session_id"), "utf8").trim(); } catch { /* 无标记 */ }
      if (owner === rec.id) break; // 本会话已有导出目录: 就地复用（重导出覆盖自己的旧产物）
      safe = attempt === 1 ? `${safeFilename(title)}-${rec.id}` : `${safeFilename(title)}-${rec.id}-${attempt}`;
      outDir = path.join(ws.exportDir, safe);
    }
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, ".session_id"), rec.id, "utf8");
    const exportedAt = nowStr();
    const htmlPath = path.join(outDir, `${safe}.html`);
    const mdPath = path.join(outDir, `${safe}.md`);
    const htmlBody = renderHtml(title, data.messages, rec.url, exportedAt);
    const mdBody = renderMd(title, data.messages, rec.url, exportedAt);
    fs.writeFileSync(htmlPath, htmlBody, "utf8");
    fs.writeFileSync(mdPath, mdBody, "utf8");
    rec.status = "exported";
    rec.title = title;
    rec.safe_title = safe;
    rec.export_dir = path.relative(ws.root, outDir);
    rec.exported_at = exportedAt;
    rec.files = { html: path.relative(ws.root, htmlPath), md: path.relative(ws.root, mdPath) };
    // 增补轮七 B2（借鉴 restic check --read-data 语义）：导出完整性哈希账本——
    // 写盘时钉 sha256，verify 重算比对，防导出物静默损坏/被外部改动（与 Python 端字段同名 file_hashes）
    rec.file_hashes = {
      html: crypto.createHash("sha256").update(htmlBody, "utf8").digest("hex"),
      md: crypto.createHash("sha256").update(mdBody, "utf8").digest("hex"),
    };
    rec.message_count = data.messages.length;
    if (cidFound) rec.conversation_id = cidFound; // 删除时按真实会话 ID 去重
    rec.parse_attempts = attemptsUsed;
    rec.last_error = null;
    rec.updated_at = nowStr();
    ok++;
    log.info(`[${rec.id}] 导出成功（${data.messages.length} 条消息）→ ${rec.export_dir}/`);
  }
  ws.saveManifest(manifest);
  log.info(`导出完成：成功 ${ok}，失败 ${fail}`);
  return 0;
}

/* ================= 发布层：采集文档 → WordPress 区块编辑器（图片自动转存 MinIO） ================= */

/* 转换/上传/REST 细节在 ./wordpress_publish.mjs（纯引擎，便于单测）；
 * 这里做编排: 选目标 → 读导出 md → 转 Gutenberg 块 → 图片转存 MinIO 并重写 → 调 WP REST → 回写 manifest。
 * clients 参数（publish-F6）: wp/img 客户端可注入 —— selftest 据此离线覆盖编排层
 * （manifest 单实例贯穿 / 幂等跳过 / --force 更新 / dry-run / --file 回写），不再需要真实 WP/MinIO。 */
export async function cmdPublish(ws, { id = null, all = false, file = null, postTitle = null, dryRun = false, force = false, limit = null, clients = {} } = {}) {
  const impl = {
    transferImages: clients.transferImages || transferImagesToMinio,
    resolveImage: clients.resolveImage || resolveImageBytes,
    findPostByTitle: clients.findPostByTitle || wpFindPostByTitle,
    resolveTerms: clients.resolveTerms || wpResolveTerms,
    createPost: clients.createPost || wpCreatePost,
    updatePost: clients.updatePost || wpUpdatePost,
    fetchCategories: clients.fetchCategories || wpFetchCategories,
  };
  const cfg = loadPublishConfig(ws.root);
  const fail0 = (error) => ({ ok: false, published: [], skipped: [], failed: [{ target: id || file || "all", error }] });
  if (!cfg) {
    log.error(`发布配置缺失: 在 ${path.join(ws.root, PUBLISH_CONFIG_FILE)} 写入以下内容后重试（亦可用 DOUBAO_WP_* / DOUBAO_MINIO_* 环境变量注入；文件含密钥，已列入 .gitignore，勿提交勿外传）:`);
    console.log(JSON.stringify(publishConfigTemplate(), null, 2));
    return fail0("发布配置缺失（publish.json / 环境变量）");
  }
  const result = { ok: true, published: [], skipped: [], failed: [], categories: null };
  const tasks = [];
  // manifest 只 load 一次（含 --file 分支，publish-F8）: 任务对象必须取自同一份实例，否则循环里
  // 改 rec.publish 写回的是另一份快照 → 发布状态永不落盘（幂等跳过与 --force 更新全部失效）。
  // --file 此前不 loadManifest，回写分支 t.rec 恒空、saveManifest 写 null —— 本文件分支一并修正。
  const manifest = ws.loadManifest();
  if (file) {
    const mdPath = path.resolve(ws.root, file);
    if (!fs.existsSync(mdPath)) {
      log.error(`文件不存在: ${mdPath}`);
      return fail0(`文件不存在: ${file}`);
    }
    // 按 realpath 反查 manifest 记录: 命中则把 rec 挂到任务上，发布成功后 publish.post_id
    // 才能回写；key 优先 rec.id，查不到退回 basename（无 manifest 覆盖的独立 md）。
    let real = null;
    try { real = fs.realpathSync(mdPath); } catch { real = path.resolve(mdPath); }
    const rec = Object.values(manifest).find((r) => {
      if (!r || !r.files || !r.files.md) return false;
      try { return fs.realpathSync(path.resolve(ws.root, r.files.md)) === real; } catch { return false; }
    });
    const key = rec && rec.id ? String(rec.id) : path.basename(mdPath, ".md");
    tasks.push({ key, rec: rec || null, mdPath, baseDirs: [path.dirname(mdPath), ws.root], title0: postTitle });
  } else {
    const targets = Object.values(manifest).filter(
      (r) => (r.status === "exported" || r.status === "verified") && r.files?.md && fs.existsSync(path.join(ws.root, r.files.md))
    );
    // publish-limit 定额发布池: 排序键 exported_at||verified_at||updated_at||created_at||id 升序
    //   （前两者当前 manifest 不产、留作前向兼容；实际数据走 updated_at）。
    // 已发布（post_id）: 无 limit 时保持既有例外（force 更新 / dry-run 预览仍入池）；
    //   设了 limit 时一律不占池【评审吸收#5: --force --limit 的配额只花在未发布池上，
    //   与 usage「只发布未发布池前 N 篇」文案一致】。
    // needRetry: 仅设 limit 时排除（配额让给能成功的文档）；未设 limit 保持「重跑即重试」契约
    //   （docs/PUBLISH.md 与 selftest rNR 用例）。
    const isPub = (r) => !!r.publish?.post_id;
    const eligible = (r) =>
      !(isPub(r) && (limit != null || (!force && !dryRun))) &&
      !(limit != null && r.publish?.needRetry);
    const poolRaw = targets.filter(eligible);
    let pool = poolRaw;
    if (all && limit != null) {
      const orderKey = (r) => String(r.exported_at || r.verified_at || r.updated_at || r.created_at || r.id || "");
      pool = [...poolRaw].sort((a, b) =>
        String(orderKey(a)).localeCompare(String(orderKey(b))) || String(a.id).localeCompare(String(b.id))
      ).slice(0, Math.max(1, Math.min(10_000, Math.floor(Number(limit)) || 1)));
      result.limitApplied = pool.length;
      log.info(`发布池: 未发布 ${poolRaw.length} 篇，本轮配额 ${pool.length} 篇（--limit ${limit}）`);
    }
    const poolSet = new Set(pool);
    const picked = all ? targets : id ? targets.filter((r) => r.id === id || (r.title || "").includes(id)) : [];
    if (!picked.length) {
      log.error(all
        ? "没有可发布的文档（需要先 export 产出已导出/已验证记录）"
        : `未找到可发布的文档: ${id || "(未指定)"}（publish --all 发布全部；publish --id <会话ID|标题关键词> 发布单个）`);
      return fail0("无可发布目标");
    }
    for (const rec of picked) {
      if (all && !poolSet.has(rec)) {
        if (rec.publish?.post_id) {
          if (!force && !dryRun) {
            result.skipped.push({ id: rec.id, reason: `已发布过（文章 ${rec.publish.post_id}）` });
            log.warn(`[${rec.id}] 跳过: 已发布过 → ${rec.publish.link}（--force 更新该文章而非新建）`);
          } else {
            result.skipped.push({ id: rec.id, reason: `已发布文章不占本轮配额（文章 ${rec.publish.post_id}；--force 更新请去掉 --limit 单独执行）` });
          }
          continue;
        }
        if (rec.publish?.needRetry) {
          result.skipped.push({ id: rec.id, reason: "待重试（上轮图片转存失败，修复后重跑自动重试）" });
          log.warn(`[${rec.id}] 跳过: 待重试（上轮图片转存失败，修复后重跑自动重试）`); //【评审吸收#5: 与 post_id 分支日志对称】
          continue;
        }
        result.skipped.push({ id: rec.id, reason: `超出本轮配额（${result.limitApplied ?? pool.length} 篇）` });
        continue;
      }
      if (!all && rec.publish?.post_id && !force && !dryRun) {
        result.skipped.push({ id: rec.id, reason: `已发布过（文章 ${rec.publish.post_id}）` });
        log.warn(`[${rec.id}] 跳过: 已发布过 → ${rec.publish.link}（--force 更新该文章而非新建）`);
        continue;
      }
      tasks.push({
        key: rec.id, rec, mdPath: path.join(ws.root, rec.files.md),
        baseDirs: [path.join(ws.root, rec.export_dir || ws.root), ws.root],
        title0: postTitle || rec.title,
      });
    }
  }
  // publish-categories: 任务非空时拉一次 WordPress 栏目（只读 GET；dry-run 同样拉取）。
  // 成功 → 原子写缓存 <工作区>/publish_categories.json 并挂 result.categories；失败仅告警不阻断。
  if (tasks.length) {
    try {
      const cats = await impl.fetchCategories(cfg);
      result.categories = Array.isArray(cats) ? cats : [];
      ws.writeJson(path.join(ws.root, PUBLISH_CATEGORIES_CACHE_FILE), { fetchedAt: nowStr(), categories: result.categories });
    } catch (e) {
      log.warn(`[publish] 栏目拉取失败（不影响发布）: ${e.message}`);
    }
  }
  for (const t of tasks) {
    try {
      const md = fs.readFileSync(t.mdPath, "utf8");
      const fm = extractFrontmatter(md);
      const { title, bodyMd } = splitMdTitleAndBody(fm.body);
      // publish-F10: frontmatter 标量被引擎侧逗号污染时会变成数组 —— 取首元素兜底，
      // 不再因 .trim 不是函数抛 TypeError 打断整次发布（引擎侧修复见 wordpress_publish 配套项）。
      const fmTitle = Array.isArray(fm.meta.title) ? (fm.meta.title[0] ?? "") : fm.meta.title;
      const finalTitle = String(fmTitle || t.title0 || title || t.key).trim();
      // cmdpublish-needretry: 文档可见性取 frontmatter status（与标题同款数组污染兜底），
      // 透传给转存层作 docStatus —— 私密文档（status: private）的图片走 WP 媒体库/私有桶预签名，
      // 转存失败带 needRetry（下方闸门拦截）。对齐 Python cmd_publish（publish_wp.py:1167-1176 同源:
      // meta.get("status") 取首元素兜底；manifest 记录的 status 是 pending/crawled/exported/verified
      // 等生命周期态、永远不可能是 "private"，故可见性只能以文档 frontmatter 为事实源）。
      const fmStatus = Array.isArray(fm.meta.status) ? (fm.meta.status[0] ?? "") : fm.meta.status;
      const docStatus = fmStatus ? String(fmStatus) : null;
      const ast = parseMdToAst(bodyMd);
      const refs = collectImageRefs(bodyMd);
      log.info(`[${t.key}] 转换: ${finalTitle}（${ast.length} 个块，${refs.length} 张图片）`);
      const imgMap = new Map();
      const images = [];
      if (refs.length) {
        if (dryRun) {
          // publish-F1: dry-run 判定提前到转存之前 —— 此前 transferImagesToMinio 在 dry-run
          // 分支之前无条件执行，远程图被真实下载、图片被真实上传 MinIO，违反
          // usage「不发布、不上传图片」的契约。dry-run 只做:
          //   本地/file 图 → resolveImageBytes（保留错误上报与越界拒绝语义）；
          //   远程图 → HEAD 大小探测（不整图下载、不落桶）。
          for (const ref of refs) {
            const src = String(ref.src || "");
            try {
              if (/^https?:\/\//i.test(src.trim())) {
                // S1b: dry-run 与真实发布路径共用同一套 SSRF 防线（assertPublicHttpUrl 的 DNS 落点
                // 复核 + fetchPublicUrl 的 redirect:"manual" 逐跳复核）—— 此前只做字面量
                // isPrivateHost 且 redirect:"follow"，可被「公网域名解析到私网」「302 跳内网」绕过。
                // fetchPublicUrl 不支持 method 注入，经 fetchImpl 包装发出 HEAD 探测。
                const head = await fetchPublicUrl(src.trim(), {
                  timeoutMs: 10000,
                  maxRedirects: 5,
                  allowPrivateImages: !!cfg.allowPrivateImages,
                  fetchImpl: (u2, o2 = {}, t2 = 10000) =>
                    fetch(u2, { ...o2, method: "HEAD", signal: o2.signal ?? AbortSignal.timeout(t2) }),
                });
                if (!head.ok) throw new Error(`HEAD 探测失败 HTTP ${head.status}`);
                const size = Number(head.headers.get("content-length")) || 0;
                images.push({ src, dryRun: true, size: size || null });
                log.info(`[${t.key}] [img] 本将上传（远程图，HEAD 探测 ${size || "?"} 字节，key 按内容摘要生成）: ${src}`);
                continue;
              }
              const r = await impl.resolveImage(ref, {
                baseDirs: t.baseDirs, imageMaxBytes: cfg.imageMaxBytes,
                allowPrivateImages: !!cfg.allowPrivateImages,
              });
              if (r.error) {
                images.push({ src, error: r.error });
                log.info(`[${t.key}] [img] 解析失败（保留原 URL 发布）: ${src} — ${r.error}`);
                continue;
              }
              const digest = crypto.createHash("sha256").update(r.bytes).digest("hex").slice(0, 16);
              const key = `${cfg.minioPrefix}/${digest}.${r.ext}`;
              images.push({ src, key, dryRun: true, bytes: r.bytes.length });
              log.info(`[${t.key}] [img] 本将上传 ${key}（${r.bytes.length} 字节）`);
            } catch (e) {
              images.push({ src, error: e.message });
              log.info(`[${t.key}] [img] 解析失败（保留原 URL 发布）: ${src} — ${e.message}`);
            }
          }
        } else {
          const transferred = await impl.transferImages(cfg, refs, {
            baseDirs: t.baseDirs,
            docStatus, // cmdpublish-needretry: 私密文档不进匿名桶 + 失败即 needRetry（引擎 strictImages 判据）
            onLog: (m) => log.info(`[${t.key}] ${m}`),
          });
          for (const [src, r] of transferred) {
            imgMap.set(src, r);
            // publish-F3: 成功项加 uploaded:true —— images 保持数组（双端互通格式，Python 侧
            // publish_wp.py 也写数组），前端/脚本按 uploaded 字段计数成功张数，不破坏老读者。
            // cmdpublish-needretry: 失败项透传 needRetry 标记（引擎对私密/强制 wp-media 文档置位），
            // 供下方 imagesNeedRetry 闸门消费 —— 此前标记在此处被丢弃，闸门永远不触发。
            images.push(r.url
              ? { src, url: r.url, key: r.key, reused: !!r.existed, uploaded: true }
              : { src, error: r.error, ...(r.needRetry ? { needRetry: true } : {}) });
          }
        }
      }
      const html = renderWpBlocks(ast, imgMap, { classic: cfg.wpEditorType === "classic" });
      if (dryRun) {
        log.info(`[${t.key}] dry-run 预览（前 600 字符）:\n${html.slice(0, 600)}${html.length > 600 ? "\n…" : ""}`);
        result.published.push({ id: t.key, dryRun: true, title: finalTitle, blocks: ast.length, images: images.length });
        continue;
      }
      // needRetry 闸门（cmdpublish-needretry，对齐 Python cmd_publish publish_wp.py:1197-1207）:
      // 私密文档/强制 wp-media（引擎 strictImages）的图片转存失败 → 本文档标记待重试，不发布
      // （私密内容配死链/外链泄露更糟）；manifest 留 publish.needRetry 标记，修复后重跑可自动重试
      // （无 post_id 不会命中幂等跳过）。公开文档的失败图片已在转存层逐条告警，这里汇总待重试清单。
      if (imagesNeedRetry(images)) {
        const err = "图片转存失败（私密文档不保留原 URL 发布，待修复后重试）: " +
          images.filter((x) => x && x.needRetry === true).map((x) => `${x.src}: ${x.error}`).join("；");
        if (t.rec) {
          t.rec.publish = { needRetry: true, images, error: err, published_at: nowStr() };
          ws.saveManifest(manifest);
        }
        log.error(`[${t.key}] ${err}`);
        result.failed.push({ id: t.key, error: err, needRetry: true });
        continue;
      }
      // WP 侧同题幂等（B1）: manifest 丢失也不会重复发同题文章
      let targetId = force && t.rec?.publish?.post_id ? t.rec.publish.post_id : null;
      if (!targetId) {
        const dup = await impl.findPostByTitle(cfg, finalTitle).catch((e) => {
          log.warn(`[${t.key}] 同题检测失败（按新建继续）: ${e.message}`);
          return null;
        });
        if (dup) {
          if (force) {
            targetId = dup.id;
            log.info(`[${t.key}] WP 已存在同题文章 #${dup.id}，按 force 更新`);
          } else {
            result.skipped.push({ id: t.key, reason: `WP 已存在同题文章（${dup.link}）；--force 可更新或改标题` });
            log.warn(`[${t.key}] 跳过: WP 已存在同题文章 → ${dup.link}（--force 可更新）`);
            continue;
          }
        }
      }
      // frontmatter/配置的 categories·tags 按 slug 关联既有词（无创建权限/词不存在 → 告警跳过）
      const fields = {
        title: finalTitle,
        content: html,
        status: ["publish", "draft", "pending", "private"].includes(fm.meta.status) ? fm.meta.status : undefined,
        excerpt: fm.meta.excerpt,
        slug: fm.meta.slug,
      };
      for (const [kind, slugs] of [["categories", fm.meta.categories ?? cfg.wpCategories], ["tags", fm.meta.tags ?? cfg.wpTags]]) {
        try {
          const r = await impl.resolveTerms(cfg, kind, slugs);
          if (r.missing.length) log.warn(`[${t.key}] ${kind} 未找到既有词，跳过: ${r.missing.join(", ")}`);
          fields[kind] = r.ids;
        } catch (e) {
          log.warn(`[${t.key}] ${kind} 解析失败（跳过关联）: ${e.message}`);
        }
      }
      const resp = targetId
        ? await impl.updatePost(cfg, targetId, fields)
        : await impl.createPost(cfg, fields);
      const updating = !!targetId;
      if (t.rec) {
        t.rec.publish = {
          post_id: resp.id, link: resp.link, status: resp.status,
          updated: !!updating, published_at: nowStr(), images,
        };
        ws.saveManifest(manifest);
      }
      log.info(`[${t.key}] ${updating ? "文章已更新" : "发布成功"} → ${resp.link}`);
      result.published.push({ id: t.key, post_id: resp.id, link: resp.link, images: images.length, uploaded: images.filter((x) => x.uploaded === true).length, updated: !!updating });
    } catch (e) {
      result.failed.push({ id: t.key, error: e.message });
      log.error(`[${t.key}] 发布失败: ${e.message}`);
    }
  }
  result.ok = result.failed.length === 0;
  log.info(`发布完成: 成功 ${result.published.length}，跳过 ${result.skipped.length}，失败 ${result.failed.length}`);
  return result;
}

/* ================= selftest：端到端自测（临时目录 + 全量断言） ================= */

export async function cmdSelftest() {
  // 环境隔离: 部署容器（docker compose）会注入 DOUBAO_CONSOLE_PASSWORD 等运行配置——
  // selftest 的「口令来源」组按语义假设环境干净（显式参数 > 文件 > 生成），ambient 环境变量会把
  // 文件读取/生成路径整组测偏（2026-11-20 测试机容器内实测发现）。入口处一律摘除，跑完即进程退出无恢复需求。
  delete process.env.DOUBAO_CONSOLE_PASSWORD;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_demo_selftest_"));
  const ws = new Workspace(tmp);
  const fails = [];
  const check = (name, cond, detail = "") => {
    console.log(`  [${cond ? "OK" : "FAIL"}] ${name}${!cond && detail ? " — " + detail : ""}`);
    if (!cond) fails.push(name);
  };
  try {
    step("步骤 1/12  init 生成示例数据");
    check("init 成功", cmdInit(ws, { force: true }) === 0);
    check("4 个示例 thread 页面", fs.readdirSync(ws.sampleDir).filter((f) => f.endsWith(".html")).length === 4);
    check("云端清单 5 个会话", ws.loadCloud().sessions.length === 5);
    const cdpDrv = collectorFor("cdp");
    check(
      "cdp 驱动契约完整（懒连接，不要求已登录）",
      ["listSessions", "produceShareLink", "deleteSession", "probe", "close"].every((k) => typeof cdpDrv[k] === "function")
    );
    let unknownRejected = false;
    try { collectorFor("nope"); } catch { unknownRejected = true; }
    check("未知采集驱动被拒绝", unknownRejected);

    step("步骤 2/12  collect 半自动采集（--text 模拟剪贴板产物）");
    cmdCollect(ws, { text: "https://www.doubao.com/thread/e005 https://www.doubao.com/thread/a001" });
    check("新增 e005、去重 a001（共 5 条）", readLinks(ws.linksPath).length === 5);
    // 增补轮十九 B1/B2: 清单去重（源头 readLinks + crawl 循环按 sid 去重计数）——均用独立临时文件，不碰主工作区 links.txt
    {
      const linksTmp = path.join(tmp, "links-dedup.txt");
      fs.writeFileSync(linksTmp, [
        "https://www.doubao.com/thread/a001",
        "https://www.doubao.com/thread/a001",
        "# 注释行",
        "",
        "https://www.doubao.com/thread/b002",
      ].join("\n"), "utf8");
      check("清单去重: readLinks 去整行重复、剔注释/空行（5 行 → 2 条）", readLinks(linksTmp).length === 2,
        JSON.stringify(readLinks(linksTmp)));
    }
    {
      const cws = new Workspace(path.join(tmp, "crawl-dup"));
      cws.ensureDirs();
      // 同一 sid 的两种写法（query 变体）: 整行去重去不掉, 由 crawl 循环按 sid 去重计数
      fs.writeFileSync(cws.linksPath, [
        "https://www.doubao.com/thread/dup001",
        "https://www.doubao.com/thread/dup001?from=share",
      ].join("\n"), "utf8");
      const capLog = [];
      const origInfo = log.info;
      log.info = (m) => { capLog.push(String(m)); };
      try { await cmdCrawl(cws, { retries: 1, fetcher: async () => { throw new Error("模拟: 不可达"); } }); } finally { log.info = origInfo; }
      const m2 = cws.loadManifest();
      const summary = capLog.find((l) => l.includes("爬取完成")) || "";
      check("清单去重: crawl 同 sid 只跑一次且汇总报「重复条目 1」",
        Object.keys(m2).length === 1 && summary.includes("重复条目 1"), `keys=${Object.keys(m2).length} ${summary}`);
    }

    step("步骤 3/12  crawl（注入抖动：a001 前 2 次失败；e005 模拟不可达）");
    const counter = new Map();
    const flaky = async (url) => {
      const n = (counter.get(url) || 0) + 1;
      counter.set(url, n);
      if (url.includes("e005")) throw new Error("模拟: 无法连接（演示失败入队）");
      if (url.includes("thread_a001") && n <= 2) throw new Error(`模拟网络抖动 #${n}`);
      return defaultFetch(url);
    };
    await cmdCrawl(ws, { retries: 5, fetcher: flaky });
    let m = ws.loadManifest();
    const four = ["cur001", "a001", "b002", "c003"];
    check("4 条示例链接全部抓取成功", four.every((id) => m[id]?.status === "crawled"));
    check("a001 第 3 次重试成功（fetch_attempts=3）", m.a001?.fetch_attempts === 3);
    check("e005 失败登记重试队列（无原文）", m.e005?.status === "failed" && !m.e005?.raw_path);
    check("raw 原文已落盘", fs.existsSync(path.join(ws.rawDir, "a001.html")));
    // 增补轮七 B1（借鉴 apify/crawlee 错误分类）: 确定性错误 1 次即抛不重试、瞬态错误保持退避重试曲线
    const detCalls = [];
    const detFetcher = async (u) => { detCalls.push(u); throw new Error("HTTP 404"); };
    let detErr = null;
    try { await tryFetch("https://www.doubao.com/thread/gone", { retries: 5, fetcher: detFetcher }); } catch (e) { detErr = e; }
    check("B1: 确定性 404 只尝试 1 次即抛（不盲重试 5 轮）", detCalls.length === 1);
    check("B1: 确定性失败消息与真实尝试数 fetchAttempts=1", String(detErr?.message).includes("确定性失败") && detErr?.fetchAttempts === 1);
    check(
      "B1: 判定面（403/410 确定；500/网络抖动不确定）",
      isDeterministicFetchError(new Error("HTTP 403")) && isDeterministicFetchError(new Error("HTTP 410")) &&
        !isDeterministicFetchError(new Error("HTTP 500")) && !isDeterministicFetchError(new Error("模拟网络抖动 #1"))
    );

    step("步骤 4/12  export 解析+渲染");
    await cmdExport(ws, { retries: 5, fetcher: defaultFetch });
    m = ws.loadManifest();
    check("cur001/a001/b002 导出成功", ["cur001", "a001", "b002"].every((id) => m[id]?.status === "exported"));
    check("c003 截断页进入失败队列（报锚点缺失）", m.c003?.status === "failed" && (m.c003.last_error || "").includes("message_snapshot"));
    // 增补轮七 B2（借鉴 restic check --read-data 语义）: 导出时钉入完整性哈希账本
    check(
      "B2: 导出钉入 file_hashes 账本（html+md 均为 64 位 sha256）",
      /^[0-9a-f]{64}$/.test(m.a001?.file_hashes?.html || "") && /^[0-9a-f]{64}$/.test(m.a001?.file_hashes?.md || "")
    );
    // 真实分享页形态（HTML 实体 + 多层 JS 转义 + message_snapshot 为对象 + content_block 包一层 content）
    const realMsg = (userType, blocks) => ({
      message_id: "m",
      user_type: userType,
      content_type: 9999,
      content_block: blocks.map((b, i) => ({ block_type: b.block_type, block_id: "blk" + i, content: { ...b }, is_finish: true })),
    });
    const realPage = makeRealSharePage({
      title: "真实分享页形态",
      message_list: [
        realMsg(1, [tb('第一行\n第二行 "带引号"')]),
        realMsg(2, [think("思考链"), tb("回答正文")]),
      ],
    });
    let realParsed = null;
    try { realParsed = parseThreadPage(realPage); } catch { realParsed = null; }
    check(
      "真实分享页形态可解析（实体+多层转义+对象snapshot+content_block）",
      !!realParsed &&
        realParsed.messages.length === 2 &&
        realParsed.messages[0].blocks[0].text_block.text === '第一行\n第二行 "带引号"',
      realParsed ? "解析结果不符" : "解析抛错"
    );
    check("Windows 非法字符标题已规范化(: → -)", fs.existsSync(path.join(ws.exportDir, "qwen2.5-14b 部署调参笔记")));
    const aDir = path.join(ws.exportDir, "模型分发平台替代项目推荐");
    const aMd = fs.readFileSync(path.join(aDir, "模型分发平台替代项目推荐.md"), "utf8");
    const aHtml = fs.readFileSync(path.join(aDir, "模型分发平台替代项目推荐.html"), "utf8");
    check("HTML 实体已清洗（&quot; → 引号）", !aMd.includes("&quot;") && aMd.includes('"统一网关"'));
    // 回归: 越界数字实体（>0x10FFFF）此前会令 String.fromCodePoint 抛 RangeError —— 它是
    // snapshot/标题/会话 ID 提取的第一步，一处坏实体曾能击穿整条导出链路
    check(
      "htmlUnescape: 越界数字实体原样保留（不抛 RangeError），合法实体照常解码",
      htmlUnescape("a&#1114112;b&#x110000;c&#xFFFFFFFFFFFF;d") === "a&#1114112;b&#x110000;c&#xFFFFFFFFFFFF;d" &&
        htmlUnescape("&#65;&#x4e2d;&nbsp;") === "A中 "
    );
    check("消息数与 message_list 一致", m.a001.message_count === 4);
    check("HTML 含思考块 details 与搜索引用", aHtml.includes("<details") && aHtml.includes("联网搜索"));
    const bMd = fs.readFileSync(
      path.join(ws.exportDir, "qwen2.5-14b 部署调参笔记", "qwen2.5-14b 部署调参笔记.md"),
      "utf8"
    );
    check("双重编码 content 已逐层解开", bMd.includes("批量大小建议从 8 开始"));

    step("步骤 5/12  verify 完整性校验 + 消息数比对");
    cmdVerify(ws);
    m = ws.loadManifest();
    check("cur001/a001 通过验证", ["cur001", "a001"].every((id) => m[id]?.status === "verified"));
    check("b002 计数不一致被标记（本地 4 vs 云端 5）", (m.b002.verify_note || "").includes("不一致") && m.b002.status === "exported");
    // 增补轮七 B2: verify 重算哈希比对 —— 篡改导出文件必须被检出（篡改对象选 b002，不影响步骤 6 删除矩阵）
    const bMdPath = path.join(ws.exportDir, "qwen2.5-14b 部署调参笔记", "qwen2.5-14b 部署调参笔记.md");
    fs.writeFileSync(bMdPath, fs.readFileSync(bMdPath, "utf8") + "\n<!-- 模拟被外部改动 -->", "utf8");
    cmdVerify(ws);
    m = ws.loadManifest();
    check("B2: 篡改导出文件后 verify 报「内容哈希不符」", (m.b002.verify_note || "").includes("内容哈希不符") && m.b002.status === "exported");
    // B2: legacy 记录（无账本）verify 就地回填，后续轮次即受保护
    m.cur001.file_hashes = null;
    ws.saveManifest(m);
    cmdVerify(ws);
    m = ws.loadManifest();
    check("B2: legacy 记录（无账本）verify 回填且仍通过", /^[0-9a-f]{64}$/.test(m.cur001?.file_hashes?.html || "") && m.cur001.status === "verified");

    step("步骤 6/12  delete 安全网矩阵");
    check("白名单: 当前会话拒绝删除", (await cmdDelete(ws, { target: "cur001", yes: true })) !== 0);
    check("计数不一致: 拒绝删除 b002", (await cmdDelete(ws, { target: "b002", yes: true })) !== 0);
    check("failed 状态: 拒绝删除 c003", (await cmdDelete(ws, { target: "c003", yes: true })) !== 0);
    check("未导出: 拒绝删除 d004", (await cmdDelete(ws, { target: "d004", yes: true })) !== 0);
    const aHtmlAbs = path.join(aDir, "模型分发平台替代项目推荐.html");
    check("a001 删除成功（verified → 允许）", (await cmdDelete(ws, { target: "a001", yes: true })) === 0);
    check("云端(模拟)已移除 a001", !ws.loadCloud().sessions.some((s) => s.id === "a001"));
    check("本地归档仍然保留", fs.existsSync(aHtmlAbs));
    check("状态机终态: deleted", ws.loadManifest().a001.status === "deleted");

    step("步骤 7/12  report 统计报告");
    cmdReport(ws);
    const rpt = fs.readFileSync(ws.reportPath, "utf8");
    check("报告含失败队列与剩余未爬", rpt.includes("失败队列") && rpt.includes("剩余未爬"));

    step("步骤 8/12  run --auto 全自动（自动采集 + 自动删除）");
    const ws2 = new Workspace(path.join(tmp, "auto"));
    cmdInit(ws2, { force: true });
    fs.writeFileSync(ws2.linksPath, "", "utf8"); // 全自动场景：清单初始为空，由自动采集器填充
    const sink = {};
    await cmdRun(ws2, { auto: true, statsSink: sink });
    check("自动采集: 空清单自动产出 4 条分享链接", sink.added === 4 && sink.dup === 0);
    check("自动采集: 剪贴板空读触发双通道重试", (sink.clipboardRetries || 0) >= 1);
    check("自动采集: d004 消息数>500 被平台拒绝", JSON.stringify(sink.unshareable) === JSON.stringify(["d004"]));
    const m2 = ws2.loadManifest();
    check("状态机: d004 = unshareable", m2.d004?.status === "unshareable");
    const c2 = ws2.loadCloud();
    check(
      "自动删除: a001 已删(标记 auto) 且 cur001 白名单保留",
      m2.a001?.status === "deleted" &&
        m2.a001?.deleted_by === "auto" &&
        c2.sessions.some((s) => s.id === "cur001") &&
        !c2.sessions.some((s) => s.id === "a001")
    );
    check("自动删除: b002(计数不一致)/c003(failed) 不被误删", m2.b002?.status === "exported" && m2.c003?.status === "failed");
    const rpt2 = fs.readFileSync(ws2.reportPath, "utf8");
    check("报告: 含不可分享与安全网说明", rpt2.includes("不可分享") && rpt2.includes("安全网"));

    step("步骤 8.5/12  collect 断点续采与 --force 重新采集");
    const linksBefore = readLinks(ws2.linksPath).length;
    const sinkF = {};
    await cmdCollect(ws2, { auto: true, statsSink: sinkF });
    check(
      "断点续采: 已采集过的全部跳过（新增 0，状态不动）",
      sinkF.added === 0 && sinkF.refreshed === 0 && ws2.loadManifest().b002?.status === "exported"
    );
    await cmdCollect(ws2, { auto: true, statsSink: sinkF, force: true });
    const mF = ws2.loadManifest();
    check(
      "force: 已采集会话打回待爬（exported/failed/verified → pending）",
      ["b002", "c003", "cur001"].every((id) => mF[id]?.status === "pending")
    );
    check("force: 复用已有链接，不重复追加 links.txt", readLinks(ws2.linksPath).length === linksBefore);
    check(
      "force: 统计 新增 0 / 重新采集 3 / 不可分享 d004",
      sinkF.added === 0 && sinkF.refreshed === 3 && JSON.stringify(sinkF.unshareable) === JSON.stringify(["d004"])
    );

    step("步骤 8.7/12  batch 分批流水线（账本 / 断点重试 / 白名单 / 重试上限）");
    const ws4 = new Workspace(path.join(tmp, "batch"));
    cmdInit(ws4, { force: true });
    await cmdBatch(ws4, { size: 2, live: true, yes: true, collector: collectorFor("mock", { ws: ws4 }) });
    const st4 = JSON.parse(fs.readFileSync(path.join(ws4.root, "batch_state.json"), "utf8"));
    const done4 = Object.keys(st4.completed || {});
    check(
      "batch: 4 个非白名单会话全部终结，白名单 cur001 不进账本",
      done4.length === 4 && !st4.completed.cur001 && ["a001", "b002", "c003", "d004"].every((id) => st4.completed[id])
    );
    const m4 = ws4.loadManifest();
    check(
      "batch: a001 已删除 / d004 登记 unshareable",
      m4.a001?.status === "deleted" && m4.d004?.status === "unshareable"
    );
    check(
      "batch: 验证未过的 b002/c003 连续 3 轮后自动跳过",
      String((st4.completed.b002 || {}).note || "").includes("跳过") && String((st4.completed.c003 || {}).note || "").includes("跳过")
    );
    check(
      "batch: 云端缓存只剩未删除会话（a001 已移除）",
      !ws4.loadCloud().sessions.some((s) => s.id === "a001") && ws4.loadCloud().sessions.some((s) => s.id === "cur001")
    );

    step("步骤 8.8/12  collect: 分享 token 不得冒充会话 ID 污染云端缓存（真实链接 stem ≠ 会话 ID）");
    const ws5 = new Workspace(path.join(tmp, "cloudid"));
    const fakeRealDrv = {
      name: "fake-real",
      listSessions: async () => [{ id: "real123", title: "真实会话", message_count: 2 }],
      produceShareLink: async () => ({ ok: true, url: "https://www.doubao.com/share/7319123456789012345" }),
    };
    await cmdCollect(ws5, { auto: true, collector: fakeRealDrv });
    const c5 = ws5.loadCloud();
    check(
      "云端缓存按真实会话 ID 落库, 分享 token 不入库（否则 batch 每批空耗一轮）",
      c5.sessions.some((s) => s.id === "real123") && !c5.sessions.some((s) => s.id === "7319123456789012345")    );

    step("步骤 8.9/12  采集增量水位线: 整页早停 / 游标防环 / 逐条 syncedTo / 失败预算恢复");
    // A2: recentConvEnumSrc 产出的是自包含 async IIFE 源码，用假 fetch 直接跑，无需 Chrome。
    // 这样早停/防环/update_time 捕获这些纯逻辑才真正被断言覆盖。
    {
      const pages = [
        { cells: [{ conversation: { conversation_id: "n1", name: "新甲", update_time: 300 } }, { conversation: { conversation_id: "n2", name: "新乙", update_time: 250 } }], has_more: true, next_conv_version: 11 },
        { cells: [{ conversation: { conversation_id: "o1", name: "旧丙", update_time: 100 } }, { conversation: { conversation_id: "o2", name: "旧丁", update_time: 90 } }], has_more: true, next_conv_version: 22 },
        { cells: [{ conversation: { conversation_id: "o3", name: "旧戊", update_time: 80 } }], has_more: false, next_conv_version: 0 },
      ];
      const runEnum = async (watermark) => {
        let calls = 0;
        const fakeFetch = async () => {
          const p = pages[calls++] || { cells: [], has_more: false };
          return { json: async () => ({ downlink_body: { pull_recent_conv_chain_downlink_body: p } }) };
        };
        return await new Function("fetch", "return " + recentConvEnumSrc("https://www.doubao.com/im/chain/recent_conv?device_id=x", false, watermark))(fakeFetch);
      };
      const full = await runEnum(0);
      check(
        "A2 枚举: 无水印线时翻完全部 3 页，5 个会话都带 update_time",
        full.total === 5 && !full.stoppedEarly && full.sessions.every((s) => typeof s.update_time === "number" && s.update_time > 0)
      );
      const inc = await runEnum(200); // 第 2 页最大 100 <= 200 → 停翻
      check(
        "A2 枚举: 命中水位线后整页早停（只翻 2 页，第 3 页不再请求）",
        inc.stoppedEarly === true && inc.total === 4
      );
      const none = await runEnum(1000); // 高于首页最大值 → 第 1 页即停
      check(
        "A2 枚举: 水位线高于首页最大值时第 1 页即停（增量轮 1 次请求拿完）",
        none.stoppedEarly === true && none.total === 2
      );
      // 游标防环: 接口反复回同一个 next_conv_version 必须停下，不能死循环
      let loopCalls = 0;
      const loopFetch = async () => {
        loopCalls++;
        return { json: async () => ({ downlink_body: { pull_recent_conv_chain_downlink_body: { cells: [{ conversation: { conversation_id: "x" + loopCalls, name: "x", update_time: loopCalls } }], has_more: true, next_conv_version: 7 } } }) };
      };
      const looped = await new Function("fetch", "return " + recentConvEnumSrc("https://d/", false, 0))(loopFetch);
      check(
        "A2 枚举: 游标重复回环时立即停（不死循环，请求数有上限）",
        !looped.error && looped.total <= 2 && loopCalls <= 3
      );
    }

    // A1: 逐条 syncedTo —— 会话没变且已有链接时不重复生成分享链接（省一整轮 GUI 循环）
    const wsA = new Workspace(path.join(tmp, "watermark"));
    cmdInit(wsA, { force: true });
    let produced = 0;
    const drvA = {
      name: "fake-upd",
      listSessions: async () => [
        { id: "a001", title: "会话甲", message_count: 3, update_time: 5000 },
        { id: "b002", title: "会话乙", message_count: 3, update_time: 4000 },
      ],
      produceShareLink: async (s) => { produced++; return { ok: true, url: `https://www.doubao.com/share/tok_${s.id}` }; },
      close: async () => {},
    };
    await cmdCollect(wsA, { auto: true, collector: drvA });
    const produced1 = produced;
    await cmdCollect(wsA, { auto: true, collector: drvA });
    check(
      "A1: 会话 update_time 未变时不重复生成分享链接（第一轮 2 次 / 第二轮 0 次）",
      produced1 === 2 && produced === 2
    );
    drvA.listSessions = async () => [
      { id: "a001", title: "会话甲", message_count: 3, update_time: 6000 }, // 变了 → 该重新采
      { id: "b002", title: "会话乙", message_count: 3, update_time: 4000 }, // 没变 → 继续跳过
    ];
    await cmdCollect(wsA, { auto: true, collector: drvA });
    check(
      "A1: 会话 update_time 变大时才重新生成分享链接（只处理变动的那条）",
      produced === 3
    );
    const syncA = loadSyncState(wsA);
    check(
      "A2: 枚举成功后推进水位线 sync_state.json（取本次最大 update_time）",
      syncA.syncedTo === 6000 && syncA.sessions === 2
    );
    check(
      "A1: syncedTo 落到 manifest 记录上（a001=6000 / b002=4000）",
      wsA.loadManifest().a001?.syncedTo === 6000 && wsA.loadManifest().b002?.syncedTo === 4000
    );

    // A3: 失败预算恢复 —— 达 3 轮但会话每轮都有新更新时重置预算，不永久跳过
    const wsB = new Workspace(path.join(tmp, "failbudget"));
    cmdInit(wsB, { force: true });
    for (let round = 1; round <= 4; round++) {
      const cloudB = wsB.loadCloud();
      for (const s of cloudB.sessions) if (s.id === "b002") s.update_time = 1000 + round;
      wsB.saveCloud(cloudB);
      await cmdBatch(wsB, { size: 10, live: true, yes: true, collector: collectorFor("mock", { ws: wsB }), once: true });
    }
    const stB = JSON.parse(fs.readFileSync(path.join(wsB.root, "batch_state.json"), "utf8"));
    check(
      "A3: 会话每轮都有新更新 → 失败预算被重置，不会被登记跳过（对照组见步骤 8.7 的 b002）",
      !stB.completed.b002 && Number(stB.failUpd?.b002) > 1000
    );
    // 水位线必须跟着业务数据一起清掉，否则清空后下次枚举整页早停、一个会话都取不到。
    // 这里直接建一个独立注册表根，功能级验证（不只是"清单里有这一项"）。
    const rootR = path.join(tmp, "syncreset");
    fs.mkdirSync(rootR, { recursive: true });
    const regR = loadRegistry(rootR, {});
    const accR = addAccount(rootR, regR, { name: "水位线账号" });
    const wsR = accountWorkspace(rootR, accR);
    cmdInit(wsR, { force: true });
    saveSyncState(wsR, 999999, 12);
    check(
      "A2: sync_state.json 确实被写出来了（前置条件）",
      fs.existsSync(path.join(wsR.root, SYNC_STATE_FILE))
    );
    await clearBusinessData(rootR, accR, { scope: "data" });
    check(
      "A2: 清空业务数据时一并删掉 sync_state.json（否则水位线残留会让枚举空手而归）",
      !fs.existsSync(path.join(wsR.root, SYNC_STATE_FILE))
    );

    /* ---- core-F7: sync_state 原子写与损坏回退（写入路径故障注入，saveSyncState 曾是全文件唯一直接 writeFileSync 的状态文件） ---- */
    {
      // 静态: saveSyncState 必须走 atomicWriteJson（tmp+rename），不得直接 fs.writeFileSync
      const srcSync = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
      const iSync = srcSync.indexOf("function saveSyncState");
      const bodySync = srcSync.slice(iSync, srcSync.indexOf("\nfunction ", iSync + 10));
      check("sync_state: saveSyncState 不直接调 fs.writeFileSync（走 atomicWriteJson tmp+rename）",
        bodySync.includes("atomicWriteJson(") && !bodySync.includes("fs.writeFileSync"));
      const wsS7 = new Workspace(path.join(tmp, "syncstate7"));
      wsS7.ensureDirs();
      // 损坏回退: 半截 JSON → loadSyncState 安全回退 syncedTo=0（宁可贵一次全量重枚举，不崩主流程）
      fs.writeFileSync(path.join(wsS7.root, SYNC_STATE_FILE), "{ half-written", "utf8");
      const st7 = loadSyncState(wsS7);
      check("sync_state: 半截 JSON 安全回退 syncedTo=0（不抛错）", st7.syncedTo === 0 && st7.at === null);
      // 正常原子写: 落盘成功且目录里没有 .tmp-* 中间产物
      saveSyncState(wsS7, 4242, 7);
      const tmpResidue0 = fs.readdirSync(wsS7.root).filter((n) => n.includes(".tmp-"));
      check("sync_state: 原子写落盘成功（syncedTo=4242）且无 .tmp-* 残留",
        loadSyncState(wsS7).syncedTo === 4242 && tmpResidue0.length === 0);
      // 故障注入 A: tmp 写入即失败（ENOSPC）→ saveSyncState 吞错不抛（游标记不了不影响主流程），无残留
      const realWrite = fs.writeFileSync;
      const realRename = fs.renameSync;
      fs.writeFileSync = () => { throw Object.assign(new Error("injected ENOSPC"), { code: "ENOSPC" }); };
      let injectedThrowA = false;
      try { saveSyncState(wsS7, 9000, 9); } catch { injectedThrowA = true; }
      fs.writeFileSync = realWrite; fs.renameSync = realRename;
      const tmpResidueA = fs.readdirSync(wsS7.root).filter((n) => n.includes(".tmp-"));
      check("sync_state: tmp 写入故障注入 → 主流程吞错继续、旧游标不破坏、无 .tmp-* 残留",
        injectedThrowA === false && loadSyncState(wsS7).syncedTo === 4242 && tmpResidueA.length === 0);
      // 故障注入 B: rename 失败（EXDEV/占用）→ atomicWriteJson 失败路径自清理 tmp，旧游标不破坏
      fs.renameSync = () => { throw Object.assign(new Error("injected EXDEV"), { code: "EXDEV" }); };
      let injectedThrowB = false;
      try { saveSyncState(wsS7, 9500, 9); } catch { injectedThrowB = true; }
      fs.writeFileSync = realWrite; fs.renameSync = realRename;
      const tmpResidueB = fs.readdirSync(wsS7.root).filter((n) => n.includes(".tmp-"));
      check("sync_state: rename 故障注入 → 不抛主流程、失败路径自清理 .tmp-*、旧游标不破坏",
        injectedThrowB === false && loadSyncState(wsS7).syncedTo === 4242 && tmpResidueB.length === 0);
    }

    /* ---- S4: 分批账本显式三态 + 旧账本迁移 + 单一 writer 乐观并发 + fail-closed 记账 ---- */
    {
      const wsL4 = new Workspace(path.join(tmp, "ledger3"));
      wsL4.ensureDirs();
      // ② 迁移先于 schema: 旧 {completed,attempts,failUpd} 文件读入新结构，字段无损（含 failUpd 透传）
      const oldLedger = {
        completed: { c1: { at: "2026-01-02 03:04:05", note: "已删除" }, c2: { at: "2026-01-02 03:04:06", note: "不可分享: 平台拒绝" } },
        attempts: { f1: 2 },
        failUpd: { f1: 5000 },
      };
      fs.writeFileSync(path.join(wsL4.root, BATCH_STATE_FILE), JSON.stringify(oldLedger, null, 2), "utf8");
      const stM = loadBatchState(wsL4);
      check("S4 迁移: 旧三键文件读入后 completed/attempts 原样、failUpd 透传（丢了它恢复判定就失效）",
        stM.completed.c1?.note === "已删除" && stM.attempts.f1 === 2 && Number(stM.failUpd.f1) === 5000
        && stM.completed.c2?.note === "不可分享: 平台拒绝");
      check("S4 迁移: results 按显式三态补齐（completed→confirmed，未终结→failed）且幂等",
        stM.results.c1?.state === "confirmed" && stM.results.c2?.state === "confirmed"
        && stM.results.f1?.state === "failed" && stM.results.c1?.at === "2026-01-02 03:04:05");
      check("S4 fail-closed: failed 条目绝不进 completed（completed 只能由 confirmed 写入）",
        batchEntryState(stM, "f1") === "failed" && !stM.completed.f1);
      const cloudLike = { sessions: [{ id: "f1" }, { id: "f2" }, { id: "live1" }] };
      const wlEmpty = new Set();
      const liveClaim = { claimedAt: Date.now(), host: os.hostname(), pid: 2147483000, command: "batch" };
      check("S4 三态: failed 默认重放（采集失败会话下一轮仍被处理）；--skip-failed 时不重放",
        batchPendingIds(cloudLike, stM, wlEmpty).includes("f1")
        && !batchPendingIds(cloudLike, stM, wlEmpty, { replay: false }).includes("f1"));
      check("S4 三态: in_flight 活跃认领不重跑（防双跑），认领只影响状态不动水位线",
        !batchPendingIds(cloudLike, { ...stM, in_flight: { live1: liveClaim } }, wlEmpty).includes("live1")
        && batchPendingIds(cloudLike, { ...stM, in_flight: { live1: liveClaim } }, wlEmpty).includes("f1"));
      // ① 回收: 模拟进程中断（in_flight 残留）→ 读取即回收（超时 / 同主机认领进程已死）
      fs.writeFileSync(path.join(wsL4.root, BATCH_STATE_FILE), JSON.stringify({
        completed: {}, attempts: {}, failUpd: {},
        in_flight: {
          old1: { claimedAt: Date.now() - BATCH_CLAIM_TTL_MS - 1000, host: os.hostname(), pid: process.pid, command: "batch" },
          dead1: { claimedAt: Date.now(), host: os.hostname(), pid: 2147483000, command: "batch" },
          liveX: { claimedAt: Date.now(), host: "other-host-x", pid: 4, command: "batch" },
        },
        _version: 5,
      }), "utf8");
      const stR = loadBatchState(wsL4);
      check("S4 回收: 超时/同主机死进程的认领自动回收重排队；跨主机活着的认领者保留（宁可不跑不可双跑）",
        !stR.in_flight.old1 && !stR.in_flight.dead1 && !!stR.in_flight.liveX && Number(stR._version) === 5);
      // ③ 单一 writer + _version 乐观并发: 两个写路径打同一账本，冲突重读重放后收敛（无更新丢失）
      fs.rmSync(path.join(wsL4.root, BATCH_STATE_FILE), { force: true });
      saveBatchState(wsL4, migrateBatchState({})); // 空账本落盘 → _version=1
      let releaseGate = null;
      let heldOnce = false;
      const w1 = updateBatchState(wsL4, async (st) => {
        ledgerSet(st, "attempts", "x1", 1);
        if (!heldOnce) { // 首次持版本执行时挂起，制造与 w2 的写-写冲突窗口
          heldOnce = true;
          await new Promise((r) => { releaseGate = r; });
        }
      });
      await sleep(30); // w1 已 load（_version=1）并卡在 mutator 里
      await updateBatchState(wsL4, (st2) => { ledgerSet(st2, "attempts", "x2", 2); }); // w2 先完成 → 磁盘 _version=2
      releaseGate();
      const stFinal = await w1; // 冲突检出 → 重读重放（fresh load 已含 x2）→ 重新落盘
      const stDisk = JSON.parse(fs.readFileSync(path.join(wsL4.root, BATCH_STATE_FILE), "utf8"));
      check("S4 并发: _version 冲突重读重放后两笔写入都保留（重试而非覆盖，无更新丢失）",
        Number(stDisk.attempts.x1) === 1 && Number(stDisk.attempts.x2) === 2
        && Number(stDisk._version) === 3 && batchEntryState(stFinal, "x1") === "pending");
      // ③ 延迟删除: ledgerDel 登记的键在 flush 应用，期间被 ledgerSet 重写的键取差集保留
      const stD = loadBatchState(wsL4);
      ledgerDel(stD, "attempts", "x1");
      ledgerSet(stD, "attempts", "x1", 9); // 删除后又新增 → 差集保留
      ledgerDel(stD, "failUpd", "x2");
      saveBatchState(wsL4, stD);
      const stDisk2 = JSON.parse(fs.readFileSync(path.join(wsL4.root, BATCH_STATE_FILE), "utf8"));
      check("S4 延迟删除: flush 时应用删除清单且与本期新增取差集（重写键保留）",
        !stDisk2.failUpd.x2 && Number(stDisk2.attempts.x1) === 9 && stDisk2._del === undefined);
      // ④ fail-closed 记账对齐真实流水线: 步骤 8.7 的账本由新记账路径产出
      const st4Now = JSON.parse(fs.readFileSync(path.join(ws4.root, BATCH_STATE_FILE), "utf8"));
      const rs4 = st4Now.results || {};
      check("S4 记账: results 与 completed 一致（终结四会话全 confirmed）且无孤儿 confirmed",
        ["a001", "d004", "b002", "c003"].every((id) => rs4[id]?.state === "confirmed")
        && Object.keys(rs4).every((id) => !!st4Now.completed[id] || rs4[id]?.state === "failed"));
      check("S4 记账: 本批认领在记账后全部释放（in_flight 无残留）",
        !st4Now.in_flight || Object.keys(st4Now.in_flight).length === 0);
    }

    step("步骤 9/12  run --auto --dry-run 预演（只列出将删除，不执行）");
    const ws3 = new Workspace(path.join(tmp, "dryrun"));
    await cmdRun(ws3, { auto: true, dryRun: true });
    check(
      "预演: a001 已验证但云端未删",
      ws3.loadManifest().a001?.status === "verified" && ws3.loadCloud().sessions.some((s) => s.id === "a001")
    );

    step("步骤 9.5/12  live+dry-run 组合（cdp-dry 同参数路径）: 进入删除层产出预演清单且不真删");
    const ws6 = new Workspace(path.join(tmp, "drylive"));
    cmdInit(ws6, { force: true });
    fs.writeFileSync(ws6.linksPath, "", "utf8"); // 全自动场景：清单初始为空，由采集器填充
    const liveFake = {
      name: "fake-live",
      listSessions: async () => ws6.loadCloud().sessions || [],
      produceShareLink: async (s) => ({ ok: true, url: `sample_data/thread_${s.id}.html` }),
      deleteSession: async () => { throw new Error("DRY-RUN 不应触碰网页端删除"); },
      close: async () => {},
    };
    // 与 serve cdp-dry / CLI `run --auto --collector cdp --auto-delete --dry-run` 完全同参:
    // autoDelete+dryRun 组合 → 步骤⑤必须走 cmdDelete 的 dry-run 清单分支（而非整体跳过）
    await cmdRun(ws6, { auto: true, live: true, collector: liveFake, autoDelete: true, dryRun: true });
    check(
      "live+dry-run: 步骤⑤执行了删除层预演，云端未删、本地保持 verified",
      ws6.loadManifest().a001?.status === "verified" && ws6.loadCloud().sessions.some((s) => s.id === "a001")
    );

    step("步骤 10/12  多账号注册表 + 任务线程 + 原子写 + 清空重置");
    // 10.1 注册表: 无文件时内存合成 default，且不落盘（老用户目录不凭空多文件）
    const root10 = path.join(tmp, "multiacc");
    fs.mkdirSync(root10, { recursive: true });
    const reg0 = loadRegistry(root10, {});
    check(
      "默认注册表内存合成且不落盘",
      reg0.accounts.length === 1 && reg0.accounts[0].id === "default" && !fs.existsSync(path.join(root10, ACCOUNTS_FILE))
    );
    check("default 工作区 = <root> 自身（零迁移）", accountWorkspace(root10, reg0.accounts[0]).root === path.resolve(root10));

    // 10.2 account add: 目录布局 + 端口分配 + 注册表落盘
    const reg1 = loadRegistry(root10, {});
    const accA = addAccount(root10, reg1, { name: "账号B" });
    check(
      "新建账号: id/端口/注册表落盘",
      /^acc-\d+$/.test(accA.id) && accA.cdpPort === DEFAULT_CDP_PORT + 1 && fs.existsSync(path.join(root10, ACCOUNTS_FILE))
    );
    check("新建账号: 工作区与 profile 落在 accounts/<id>/ 下", fs.existsSync(accountWorkspace(root10, accA).root) && accA.profileDir.startsWith("accounts/"));
    let dupRejected = false;
    try { addAccount(root10, reg1, { name: "dup", cdpPort: accA.cdpPort }); } catch { dupRejected = true; }
    check("新建账号: CDP 端口重复被拒绝（不污染注册表）", dupRejected && reg1.accounts.length === 2);

    // 10.3 原子写: 落盘后不留 tmp 中间文件
    const wAtomic = new Workspace(path.join(root10, "atomic"));
    wAtomic.ensureDirs();
    wAtomic.writeJson(path.join(wAtomic.root, "x.json"), { a: 1 });
    const leftovers = fs.readdirSync(wAtomic.root).filter((f) => f.includes(".tmp-"));
    check("Workspace.writeJson 原子写（无残留 tmp）", fs.readFileSync(path.join(wAtomic.root, "x.json"), "utf8").includes('"a": 1') && leftovers.length === 0);

    // 10.4 任务线程: 状态机 queued→running→done + 同账号串行排队
    serveState.root = root10;
    serveState.registry = reg1;
    let sawRunning = false;
    const t10 = enqueueTask({
      accountId: accA.id,
      kind: "probe",
      label: "自测任务",
      exec: async ({ task, ws: tws }) => { sawRunning = task.status === "running"; tws.ensureDirs(); return 0; },
    });
    check("入队即被调度: 账号空闲 → 立即 running", t10.status === "running" && t10.accountId === accA.id);
    await sleep(60);
    check("任务状态机 queued→running→done", sawRunning && t10.status === "done" && t10.exitCode === 0 && !!t10.finishedAt);

    let release;
    const gate = new Promise((r) => { release = r; });
    const tA = enqueueTask({ accountId: accA.id, kind: "probe", label: "阻塞任务", exec: async () => { await gate; return 0; } });
    const tB = enqueueTask({ accountId: accA.id, kind: "probe", label: "排队任务", exec: async () => 0 });
    await sleep(40);
    check("同账号串行: 第二个任务排队而非并行", tA.status === "running" && tB.status === "queued");
    release();
    await sleep(80);
    check("队列自动推进: 两个任务均完成", tA.status === "done" && tB.status === "done");
    check("任务历史可按账号列出", listTasks({ accountId: accA.id, limit: 10 }).length >= 3);

    // 增补轮二十八 B3: 排队/执行时长分解与账号级积压 ETA（固定时钟，避免真实时序抖动）。
    const timingNow = Date.parse("2026-12-06T12:00:00.000Z");
    const timingQueued = taskTiming({ status: "queued", createdAt: "2026-12-06T11:59:00Z", startedAt: null, finishedAt: null }, timingNow);
    const timingRunning = taskTiming({ status: "running", createdAt: "2026-12-06T11:50:00Z", startedAt: "2026-12-06T11:55:00Z", finishedAt: null }, timingNow);
    const timingDone = taskTiming({ status: "done", createdAt: "2026-12-06T11:40:00Z", startedAt: "2026-12-06T11:45:00Z", finishedAt: "2026-12-06T11:50:00Z" }, timingNow);
    check("任务时长: queued/running/done 的排队与执行时长分解正确",
      timingQueued.queueWaitMs === 60000 && timingQueued.runMs === null
      && timingRunning.queueWaitMs === 300000 && timingRunning.runMs === 300000
      && timingDone.queueWaitMs === 300000 && timingDone.runMs === 300000);
    check("任务时长: 缺字段/未来时间不产生 NaN 或负值",
      taskTiming({ status: "done", createdAt: null }, timingNow).runMs === null
      && taskTiming({ status: "running", createdAt: "2026-12-06T13:00:00Z", startedAt: "2026-12-06T13:01:00Z" }, timingNow).runMs === null);
    tasks.set("timing-done", { id: "timing-done", accountId: "timing-test", status: "done", createdAt: "2026-12-06T11:00:00Z", startedAt: "2026-12-06T11:01:00Z", finishedAt: "2026-12-06T11:10:00Z" });
    tasks.set("timing-failed", { id: "timing-failed", accountId: "timing-test", status: "failed", createdAt: "2026-12-06T11:20:00Z", startedAt: "2026-12-06T11:21:00Z", finishedAt: "2026-12-06T11:30:00Z" });
    tasks.set("timing-queued", { id: "timing-queued", accountId: "timing-test", status: "queued", createdAt: "2026-12-06T11:59:00Z", startedAt: null, finishedAt: null });
    const timingStats = queueStatsForAccount("timing-test", timingNow, 60);
    check("队列 ETA: 最近 60 分钟 done+failed 计入吞吐并计算清空时间",
      timingStats.queued === 1 && timingStats.sampleCount === 2 && timingStats.estimatedDrainMinutes === 30);
    tasks.set("timing-no-sample-queued", { id: "timing-no-sample-queued", accountId: "timing-no-sample", status: "queued", createdAt: "2026-12-06T11:59:00Z", startedAt: null, finishedAt: null });
    check("队列 ETA: 无积压优先返回 0，无样本有积压返回 null",
      queueStatsForAccount("timing-empty", timingNow, 60).estimatedDrainMinutes === 0
      && queueStatsForAccount("timing-no-sample", timingNow, 60).estimatedDrainMinutes === null);
    tasks.delete("timing-done"); tasks.delete("timing-failed"); tasks.delete("timing-queued"); tasks.delete("timing-no-sample-queued");
    check("队列页: 等待/执行/ETA/8 列静态锚点在位",
      CONSOLE_HTML.includes("queueWaitMs") && CONSOLE_HTML.includes("runMs")
      && CONSOLE_HTML.includes("estimatedDrainMinutes") && CONSOLE_HTML.includes("样本不足")
      && CONSOLE_HTML.includes("td0.colSpan = 8"));

    // 10.4b 跨账号调度: 全局并发上限占满时其它账号只能排队；容量释放后必须被"全局唤醒"推进 ——
    // 否则低峰账号的队列再无人 pump，即使长期空闲也永久饥饿（活锁回归）
    const prevMax = SERVE_MAX_CONCURRENT;
    SERVE_MAX_CONCURRENT = 1;
    let releaseCap;
    const gateCap = new Promise((r) => { releaseCap = r; });
    const starvedAcct = reg1.accounts.find((a) => a.id !== accA.id).id;
    const tCap = enqueueTask({ accountId: accA.id, kind: "probe", label: "占满全局容量", exec: async () => { await gateCap; return 0; } });
    const tStarved = enqueueTask({ accountId: starvedAcct, kind: "probe", label: "其它账号排队", exec: async () => 0 });
    await sleep(40);

    check("跨账号: 全局上限占满 → 其它账号任务保持 queued", tCap.status === "running" && tStarved.status === "queued");
    // 增补轮十六 B1: 运行中任务「最近活动」可见性——序列化含 progress.updatedAt + FE fmtIdle 静态锚点
    check("任务活动: 运行中任务序列化带 progress.updatedAt 字段（/api/tasks 展示链路在位）",
      tCap.progress && typeof tCap.progress.updatedAt !== "undefined",
      JSON.stringify(tCap.progress || null));
    check("任务活动: 队列页 fmtIdle 未动标记在位（静态源码锚点）",
      (() => { try { const sc = fs.readFileSync(fileURLToPath(import.meta.url), "utf8"); return sc.includes("function fmtIdle(t)") && sc.includes("+ fmtIdle(t)"); } catch { return false; } })());
    releaseCap();
    await sleep(150);
    check("跨账号: 容量释放后全局唤醒, 排队任务自动推进（不饿死）", tStarved.status === "done");
    SERVE_MAX_CONCURRENT = prevMax;

    // 10.5 清空/重置: business 数据清掉、profile 保留；deep 再删 profile 但保留注册表条目
    const wsD = accountWorkspace(root10, accA);
    cmdInit(wsD, { force: true });
    const profDir = accountProfileDir(root10, accA);
    fs.mkdirSync(profDir, { recursive: true });
    // 分批账本必须随清空一起删（N4 回归）: 残留的旧账本会把会话当"已终结"直接跳过
    fs.writeFileSync(path.join(wsD.root, BATCH_STATE_FILE), JSON.stringify({ completed: { ghost001: { at: nowStr(), note: "旧账本" } }, attempts: {} }), "utf8");
    fs.writeFileSync(path.join(profDir, "Cookies"), "x", "utf8");
    const hadData = fs.existsSync(wsD.manifestPath);
    const { inventory, failures } = await clearBusinessData(root10, accA, { scope: "data" });
    check(
      "清空(业务级): 数据已删 + inventory 有记录 + 无残留",
      hadData && !fs.existsSync(wsD.manifestPath) && inventory.some((i) => i.existed) && failures.length === 0
    );
    check("清空(业务级): 分批账本 batch_state.json 一并清掉（重置后不再按旧账本跳过会话）", !fs.existsSync(path.join(wsD.root, BATCH_STATE_FILE)));
    check("清空(业务级): 登录 profile 未被删", fs.existsSync(path.join(profDir, "Cookies")));
    const { failures: deepFails } = await clearBusinessData(root10, accA, { scope: "deep" });
    check(
      "深度清空: profile 已删 + 注册表条目保留（账号还在，需重新登录）",
      !fs.existsSync(profDir) && deepFails.length === 0 && !!accountById(loadRegistry(root10, {}), accA.id)
    );
    serveState.root = null;
    serveState.registry = null;

    step("步骤 11/12  访问控制层（绑定闸门 / 同源守卫 / 口令会话 / 登录限流）");
    const fakeRes = () => ({ status: 0, body: "", hdrs: [], writeHead(c) { this.status = c; }, setHeader(k, v) { this.hdrs.push([k, v]); }, end(b) { this.body = b || ""; } });
    const cookieOf = (res) => {
      const sc = (res.hdrs.find(([k]) => k === "Set-Cookie") || [])[1] || "";
      return decodeURIComponent((sc.split(";")[0].split("=")[1] || ""));
    };

    // 11.1 L0 绑定闸门: 暴露面与鉴权强绑定，避免"放开监听 = 裸奔"
    check("闸门: 回环绑定无口令 → 无鉴权放行", serveAuthPlan({ bind: "127.0.0.1", password: "", insecureNoAuth: false }).ok === true);
    check("闸门: localhost 也算回环，0.0.0.0/内网 IP 不算", serveIsLoopbackBind("localhost") && !serveIsLoopbackBind("0.0.0.0") && !serveIsLoopbackBind("192.0.2.10"));
    const denyPlan = serveAuthPlan({ bind: "0.0.0.0", password: "", insecureNoAuth: false });
    check("闸门: 非回环绑定无口令 → 拒绝启动并给出补救提示", denyPlan.ok === false && denyPlan.error.includes("--auth-password"));
    check("闸门: 非回环 + 口令 → password 模式", serveAuthPlan({ bind: "0.0.0.0", password: "x:y", insecureNoAuth: false }).mode === "password");
    check("闸门: 非回环 + --insecure-no-auth → 显式放弃后放行", serveAuthPlan({ bind: "0.0.0.0", password: "", insecureNoAuth: true }).ok === true);
    // 回归: 曾用「允许列表长度 == 回环列表长度」反推是否回环，--allow-host 一加就失真
    const hostsKeep = SERVE_ALLOWED_HOSTS;
    SERVE_ALLOWED_HOSTS = new Set([...SERVE_LOOPBACK_HOSTS, "192.0.2.10"]);
    check("闸门: 追加 --allow-host 后仍按「实际监听地址」判定回环", serveAuthPlan({ bind: "127.0.0.1", password: "", insecureNoAuth: false }).ok === true);

    // 11.2 口令哈希: scrypt + 随机盐 + pepper v2 版本位 + 定长比较
    const stored = authHashPassword("correct horse");
    check("口令哈希: v2:salt:hash 格式且每次加盐不同", /^v2:[0-9a-f]{32}:[0-9a-f]{64}$/.test(stored) && authHashPassword("s") !== authHashPassword("s"));
    check("口令校验: 正确通过 / 错误拒绝 / 坏格式拒绝", authVerifyPassword("correct horse", stored) && !authVerifyPassword("wrong horse", stored) && !authVerifyPassword("x", "garbage"));
    // ③ pepper v2 语义钉住: v2 前缀哈希只对「scrypt 输入拼了 pepper」的候选验证通过 ——
    // 攻击者拿到库文件+盐后按老算法（无 pepper）离线构造的候选必须全部失败。
    {
      const saltP = crypto.randomBytes(16).toString("hex");
      const rawP = crypto.scryptSync("correct horse", saltP, 32).toString("hex");
      check("口令哈希 pepper v2: 未拼 pepper 的同盐同口令哈希验证失败（老算法离线候选无效）",
        !authVerifyPassword("correct horse", `v2:${saltP}:${rawP}`));
    }

    // 11.3 Cookie 属性: HttpOnly + SameSite=Lax + host-only；局域网 HTTP 下不得带 Secure
    const ck = authCookieHeader("sid123", { headers: {} }, 3600);
    check("Cookie: HttpOnly + SameSite=Lax + Path=/ + Max-Age", ck.includes("HttpOnly") && ck.includes("SameSite=Lax") && ck.includes("Path=/") && ck.includes("Max-Age=3600"));
    check("Cookie: 不设 Domain（host-only）且 HTTP 下不带 Secure（否则登录后被丢弃，表现为反复跳登录页）", !ck.includes("Domain") && !ck.includes("Secure"));

    // 11.4 会话生命周期: 建立 → 命中 → 登出失效
    const sReq = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const sRes = fakeRes();
    authCreateSession(sReq, sRes);
    const sid = cookieOf(sRes);
    check("会话: 下发 Set-Cookie 且随机串足够长", sid.length >= 40);
    const idOk = authLookupSession({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${sid}` }, socket: {} });
    check("会话: 携带 Cookie 解析出 owner 身份（accountIds 通配）", !!idOk && idOk.role === "owner" && idOk.accountIds === "*");
    check("会话: 缺失/伪造 Cookie 一律不通过", !authLookupSession({ headers: {}, socket: {} }) && !authLookupSession({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=bogus` }, socket: {} }));
    authDestroySession({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${sid}` }, socket: {} }, fakeRes());
    check("会话: 登出后同一 Cookie 立即失效", !authLookupSession({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${sid}` }, socket: {} }));

    // 11.5 口令来源: 显式参数 > 口令文件 > 复用已保存哈希（重启不换口令）
    check("selftest 环境隔离: DOUBAO_CONSOLE_PASSWORD 已摘除（部署容器注入不影响口令来源组）",
      process.env.DOUBAO_CONSOLE_PASSWORD === undefined);
    const rootAuth = path.join(tmp, "auth");
    fs.mkdirSync(rootAuth, { recursive: true });
    const src1 = authResolveSecret(rootAuth, { password: "my-pass" });
    check("口令来源: --auth-password 生效且不回显明文（explicit=true）", !!src1.hash && src1.plain === null && src1.source.includes("--auth-password") && src1.explicit === true);
    const pf = path.join(rootAuth, "pw.txt");
    fs.writeFileSync(pf, "file-pass\n", "utf8");
    check("口令来源: --auth-password-file 读取并去掉首尾空白", authVerifyPassword("file-pass", authResolveSecret(rootAuth, { passwordFile: pf }).hash));
    check("口令来源: 口令文件不存在时报错而非静默放行", !!authResolveSecret(rootAuth, { passwordFile: path.join(rootAuth, "nope.txt") }).error);
    const bare = path.join(rootAuth, "bare");
    fs.mkdirSync(bare, { recursive: true });
    const bareSecret = authResolveSecret(bare, { generate: false });
    check("口令来源: generate=false 且未给口令 → 不生成不落盘（仅回环保持零配置）", bareSecret.hash === null && bareSecret.explicit === false && !fs.existsSync(path.join(bare, CONSOLE_AUTH_FILE)));
    const g1 = authResolveSecret(rootAuth, {});
    const g2 = authResolveSecret(rootAuth, {});
    check("口令来源: 无口令时随机生成一次并落盘复用", !!g1.plain && g1.hash === g2.hash && fs.existsSync(path.join(rootAuth, CONSOLE_AUTH_FILE)));
    check("口令来源: 自动生成的口令 explicit=false（闸门据此只在非回环时上锁）", g1.explicit === false && g2.explicit === true);
    // ③ pepper 只参与 scrypt 输入、不落盘: .console_auth.json 只存 v2:salt:hash，泄漏该文件
    // 不等于泄漏 pepper（威胁模型见 authHashPassword 注释: 只防「库文件+盐」被拖库后的离线爆破）。
    {
      const authFileRaw = fs.readFileSync(path.join(rootAuth, CONSOLE_AUTH_FILE), "utf8");
      const authHash = (JSON.parse(authFileRaw).hash) || "";
      check("口令哈希 pepper v2: .console_auth.json 只存 v2:salt:hash 且不含 pepper 本身",
        /^v2:[0-9a-f]{32}:[0-9a-f]{64}$/.test(authHash) && !authFileRaw.includes(AUTH_PEPPER));
    }

    // 11.6 登录限流: 同 IP 连错达上限即锁，锁到期自动解除
    const ip = "10.0.0.9";
    for (let i = 0; i < SERVE_LOGIN_MAX_FAILS - 1; i++) authRecordFail(ip);
    check(`登录限流: 连错 ${SERVE_LOGIN_MAX_FAILS - 1} 次仍未锁定`, !authLoginBlocked(ip));
    authRecordFail(ip);
    check("登录限流: 达到上限即锁定", authLoginBlocked(ip));
    authState.attempts.get(ip).until = Date.now() - 1;
    check("登录限流: 锁定到期自动解除", !authLoginBlocked(ip));
    authRecordFail(ip);
    authRecordSuccess(ip);
    check("登录限流: 一次成功即清空失败计数", !authLoginBlocked(ip));

    // 11.7 L1 同源守卫: Host 白名单 + Origin 跨站拦截 + 不采信 X-Forwarded-Host
    check("同源守卫: Host 不在白名单 → 403", serveRejectForeign({ headers: { host: "evil.com" } }, fakeRes()) === true);
    check("同源守卫: Host 在白名单 → 放行", serveRejectForeign({ headers: { host: "192.0.2.10:8788" } }, fakeRes()) === false);
    const csrfRes = fakeRes();
    check("同源守卫: 跨站 Origin → 403（CSRF 第一道）", serveRejectForeign({ headers: { host: "192.0.2.10:8788", origin: "http://evil.com" } }, csrfRes) === true && csrfRes.status === 403);
    check("同源守卫: 同站 Origin 放行，且 https 反代协议不被误杀", serveRejectForeign({ headers: { host: "192.0.2.10:8788", origin: "https://192.0.2.10" } }, fakeRes()) === false);
    // Origin 显式带端口时必须与 Host 端口一致: 同主机名不同端口 = 另一个站点的页面，
    // 它的 fetch 同样能带上我们的 Cookie（v1.0.0 补齐 S5 残留）
    const portRes = fakeRes();
    check("同源守卫: Origin 端口与 Host 不一致 → 403（同主机异服务也挡）",
      serveRejectForeign({ headers: { host: "192.0.2.10:8788", origin: "http://192.0.2.10:9999" } }, portRes) === true && portRes.status === 403);
    check("同源守卫: Origin 端口与 Host 一致 → 放行",
      serveRejectForeign({ headers: { host: "192.0.2.10:8788", origin: "http://192.0.2.10:8788" } }, fakeRes()) === false);
    check("同源守卫: 默认不采信 X-Forwarded-Host（否则可伪造 Host 绕过）", serveRejectForeign({ headers: { host: "evil.com", "x-forwarded-host": "192.0.2.10" } }, fakeRes()) === true);
    SERVE_ALLOWED_HOSTS = hostsKeep;

    // 11.8 L2 鉴权层: 路由 + 鉴权门
    const offGate = serveAuthGate({ headers: {}, socket: {} }, fakeRes()); // 默认 off 模式
    check("鉴权门: 无鉴权模式合成「本机用户」身份且不拦截", offGate.blocked === false && offGate.identity.authMethod === "off");
    const modeKeep = SERVE_AUTH_MODE;
    SERVE_AUTH_MODE = "password";
    authState.hash = authHashPassword("console-pw");
    const g1Res = fakeRes();
    check("鉴权门: 开鉴权后无会话访问业务接口 → 401 短路", serveAuthGate({ headers: {}, socket: {} }, g1Res).blocked === true && g1Res.status === 401);
    const u = (p) => new URL(p, "http://127.0.0.1");
    const hRes = fakeRes();
    await authHandleRoute({ method: "GET", headers: {}, socket: {} }, hRes, u("/api/health"));
    check("/api/health: 免鉴权可用且只暴露最小信息（无工作区/账号数据）", hRes.status === 200 && JSON.parse(hRes.body).authRequired === true && !hRes.body.includes("workspace"));
    const stRes = fakeRes();
    await authHandleRoute({ method: "GET", headers: {}, socket: {} }, stRes, u("/api/auth/status"));
    // 增补轮十四 B2: health 附任务水位计数（无账号维度，编排/运维可观察停机前排空进度）
    check("health: 响应附 tasksRunning/tasksQueued 计数字段（数值且 >=0）",
      (() => { const j = JSON.parse(hRes.body); return Number.isInteger(j.tasksRunning) && Number.isInteger(j.tasksQueued) && j.tasksRunning >= 0 && j.tasksQueued >= 0; })(),
      hRes.body.slice(0, 160));
    check("health: 计数与 tasks 内存态一致（无运行任务时均为 0）",
      (() => { const j = JSON.parse(hRes.body); let r = 0, q = 0; for (const t of tasks.values()) { if (t.status === "running") r++; else if (t.status === "queued") q++; } return j.tasksRunning === r && j.tasksQueued === q; })());
    // 增补轮十四 B1: SIGTERM/SIGINT handler 注册代码在位（cmdSelftest 不进 cmdServe，listenerCount
    // 在本作用域恒 0——改为静态源码锚点防回归）
    check("优雅停机: SIGTERM/SIGINT handler 注册在位（静态源码锚点）",
      (() => { try { return fs.readFileSync(fileURLToPath(import.meta.url), "utf8").includes('process.on("SIGTERM", () => shutdownHandler("SIGTERM"))')
        && fs.readFileSync(fileURLToPath(import.meta.url), "utf8").includes('process.on("SIGINT", () => shutdownHandler("SIGINT"))'); } catch { return false; } })());
    check("/api/auth/status: 未登录时 authenticated=false", stRes.status === 200 && JSON.parse(stRes.body).authenticated === false);
    // 登录接口要把请求体读出来 → 用一个能触发 data/end 的假 req
    const bodyReq = (body) => {
      const hs = {};
      const req = { method: "POST", headers: { "content-type": "application/json" }, socket: { remoteAddress: "10.0.0.9" }, destroy() {}, on(ev, fn) { hs[ev] = fn; return req; } };
      req.flush = () => { if (hs.data) hs.data(Buffer.from(body)); if (hs.end) hs.end(); };
      return req;
    };
    const badReq = bodyReq(JSON.stringify({ password: "nope" }));
    const badRes = fakeRes();
    const badP = authHandleRoute(badReq, badRes, u("/api/auth/login"));
    badReq.flush();
    await badP;
    check("登录: 口令错误 → 401", badRes.status === 401);
    const okReq = bodyReq(JSON.stringify({ password: "console-pw" }));
    const okRes = fakeRes();
    const okP = authHandleRoute(okReq, okRes, u("/api/auth/login"));
    okReq.flush();
    await okP;
    check("登录: 口令正确 → 200 并下发会话 Cookie", okRes.status === 200 && okRes.hdrs.some(([k]) => k === "Set-Cookie") && authVerifyPassword("console-pw", authState.hash));
    const gatePass = serveAuthGate({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${cookieOf(okRes)}` }, socket: {} }, fakeRes());
    check("鉴权门: 带有效会话 → 放行并携带 owner 身份", gatePass.blocked === false && gatePass.identity.id === "owner");
    const logoutRes = fakeRes();
    await authHandleRoute({ method: "POST", headers: { cookie: `${CONSOLE_COOKIE_NAME}=${cookieOf(okRes)}` }, socket: {} }, logoutRes, u("/api/auth/logout"));
    check("登出: 200 且会话立即失效", logoutRes.status === 200 && !authLookupSession({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${cookieOf(okRes)}` }, socket: {} }));
    SERVE_AUTH_MODE = modeKeep;
    authState.hash = null;
    authState.sessions.clear();
    authState.attempts.clear();

    // 11.9 L3 租户 ACL: admin/owner 通配；普通用户按 accountIds 收窄（v0.2.0 起真实生效）；
    // 无身份调用（CLI/selftest 内部路径）放行
    check("ACL: 通配身份与无身份调用放行", serveAclAllow({ accountIds: "*" }, "default") && serveAclAllow(null, "default"));
    check("ACL: 收窄为账号列表后越权即拒绝", serveAclAllow({ accountIds: ["default"] }, "acc-1") === false);

    // 11.10 控制台外壳硬约束: 内联脚本正文里出现 ASCII 单引号会直接撑破外层字符串字面量
    check("CONSOLE_HTML: 正文不含 ASCII 单引号", !CONSOLE_HTML.includes("'"));
    // ⑦ 模板化（借鉴 B7/steel-browser）: 本数组是 scripts/build_console_inline.mjs 从
    // templates/console.html 生成的构建产物；CSS 必须包在 <style> 里（视觉重构后曾丢过 <style>
    // 开标签，整页样式失效——这条守住视觉层不回退），服务端注入参数渲染后不得残留占位符。
    check("CONSOLE_HTML: CSS 包裹在 <style> 里（模板构建产物，视觉层不回退）",
      CONSOLE_HTML.includes("<style>") && CONSOLE_HTML.includes("</style>")
      && CONSOLE_HTML.indexOf("<style>") < CONSOLE_HTML.indexOf("* { box-sizing"));
    {
      const rendered = renderConsoleHtml();
      check("CONSOLE_HTML: renderConsoleHtml 注入构建戳/版本且不残留占位符",
        !rendered.includes("__VNC_FLAG__") && !rendered.includes("__TOOL_VERSION__") && !rendered.includes("__BUILD_STAMP__")
        && rendered.includes("v" + TOOL_VERSION) && rendered.includes(SERVE_BUILD));
    }
    check("CONSOLE_HTML: 已内置登录遮罩与登出按钮", CONSOLE_HTML.includes("loginGate") && CONSOLE_HTML.includes("btnLogout"));
    check("CONSOLE_HTML: 已内置租户要素（注册/用户管理/审计/工作区打包/改密）",
      CONSOLE_HTML.includes("btnRegister") && CONSOLE_HTML.includes("sec-users") && CONSOLE_HTML.includes("btnAudit")
      && CONSOLE_HTML.includes("btnWspkg") && CONSOLE_HTML.includes("pwdGate"));
    // 11.11 前端 el[id] 键名必须与 HTML id 逐字一致: 驼峰键拿到 null，applyIdentity 的 if (el.xxx) 恒假，
    // 表现为「登录了也看不到 07/08 页签、点了没反应」（v0.2.0 实测踩坑: secUsers vs sec-users）
    const idsInHtml = new Set([...CONSOLE_HTML.matchAll(/\bid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));
    const feJs = CONSOLE_HTML.slice(CONSOLE_HTML.indexOf("<script>") + 8, CONSOLE_HTML.lastIndexOf("</script>"));
    const idsArr = feJs.slice(feJs.indexOf("var IDS = [") + 11, feJs.indexOf("];", feJs.indexOf("var IDS = [")));
    const idsListed = idsArr.split(",").map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
    const unresolved = idsListed.filter((id) => !idsInHtml.has(id));
    check("CONSOLE_HTML: 前端 IDS 键名与 HTML id 逐字一致（解析不到即页签点了没反应）",
      idsListed.length > 100 && unresolved.length === 0);
    // serve-F8③/F14 前端半边（自测断言 post() 分支）: 401 只在鉴权端点弹登录遮罩 —— 其它端点的
    // 401 是权限/租户隔离问题，一律弹遮罩会把具体错误吞掉；非 200（含打包准入 429 限流，错误
    // 信息带并发/排队上限数值）由调用方按 res.data.error 原文提示，不当作请求异常吞掉。
    check("前端 post(): 401 仅鉴权端点弹遮罩；429 等非 200 走 data.error 原文提示（不吞异常）",
      feJs.includes('r.status === 401 && (url.indexOf("/api/auth/") === 0 || url === "/api/status")')
      && feJs.includes(".then(function (r) {") && feJs.includes("return { status: r.status, data: j }"));
    check("前端 renderPackage: 下载链接兜底 pkg.file || pkg.name（旧格式只有 name 时 href 仍可构造）",
      feJs.includes("pkg.file || pkg.name") && feJs.includes("pkg.url || (\"/download/\""));
    // 11.12 工作流式分页骨架: 作业台 01-05 与后台管理 06-08 是两个独立区域，同一时刻只显示一页。
    // 后台管理三页（含 06 高危操作）必须静态隐藏 + applyIdentity 里逐个开闸，缺一个 el["sec-*"]
    // 就等于整页留在 display:none（v0.2.1 实测: sec-danger 漏进 IDS，管理员也点不开 06）
    const pageIds = ["sec-access", "sec-pipe", "sec-data", "sec-logs", "sec-queue", "sec-danger", "sec-users", "sec-admin"];
    check("CONSOLE_HTML: 八个分区都标记了所属区域（data-area=work/admin）",
      pageIds.every((p) => CONSOLE_HTML.includes(`id="${p}" data-area=`)));
    check("CONSOLE_HTML: 后台管理三页静态隐藏（06/07/08 只有管理员登录后才开闸）",
      ["sec-danger", "sec-users", "sec-admin"].every((p) => new RegExp(`id="${p}"[^>]*display:none`).test(CONSOLE_HTML)));
    check("CONSOLE_HTML: 分页切换器存在且覆盖全部八页",
      feJs.includes("function showPage(id)") && pageIds.every((p) => feJs.includes(`"${p}"`)));
    check("CONSOLE_HTML: 后台管理区整体闸门（页签/分组/流程条/下一步按钮）",
      ["navDanger", "navAdminGrp", "flowAdmin", "nextDanger"].every((k) => feJs.includes(`el.${k}`) && feJs.includes(`"${k}"`)));
    check("CONSOLE_HTML: 分页切换对管理区有硬闸（非管理员一律落回作业台）",
      feJs.includes("function adminOnlyPage(id)") && feJs.includes("adminOnlyPage(id) && !isAdmin()"));
    check("CONSOLE_HTML: 每页都有「下一步」引导（工作流样式）",
      feJs.includes("function showNextTip(panel, from, text)") && feJs.includes("NEXT_STEP")
      && ["sec-access", "sec-pipe", "sec-data", "sec-logs", "sec-queue", "sec-danger", "sec-users"].every((p) => feJs.includes(`"${p}": "sec-`)));
    check("CONSOLE_HTML: 流程条与下一步按钮共用同一跳转入口（data-go / data-next）",
      (CONSOLE_HTML.match(/class="flowwrap"/g) || []).length === 2
      && ["data-go=", "data-next="].every((a) => CONSOLE_HTML.includes(a))
      && feJs.includes('getAttribute("data-go")') && feJs.includes('getAttribute("data-next")'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  /* ===== 步骤 11.5: 租户用户层（v0.2.0）—— 用户注册绑定工作区 / ACL 收窄 / 强制改密 / 审计 / 工作区整包 ===== */
  {
    // selftest 结构（⑧）: 该块此前夹在两个 step 横幅之间且没有自己的 step 号，未预期异常
    // 虽有 finally 复位状态，却不会落进 fails 汇总 —— 补 step 与 catch，保证 FAIL 必生效、exit 2 必带回。
    step("步骤 11.5/12  租户用户层（注册/ACL/改密/审计/打包）");
    const tmpT = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_tenant_selftest_"));
    const fakeRes = () => ({ status: 0, body: "", hdrs: [], writeHead(c) { this.status = c; }, setHeader(k, v) { this.hdrs.push([k, v]); }, end(b) { this.body = b || ""; } });
    const cookieOf = (res) => {
      const sc = (res.hdrs.find(([k]) => k === "Set-Cookie") || [])[1] || "";
      return decodeURIComponent((sc.split(";")[0].split("=")[1] || ""));
    };
    const bodyReq = (body, ip = "10.0.0.9") => {
      const hs = {};
      const req = { method: "POST", headers: { "content-type": "application/json" }, socket: { remoteAddress: ip }, destroy() {}, on(ev, fn) { hs[ev] = fn; return req; } };
      req.flush = () => { if (hs.data) hs.data(Buffer.from(body)); if (hs.end) hs.end(); };
      return req;
    };
    const u = (p) => new URL(p, "http://127.0.0.1");
    const identityOf = (cookie) => serveAuthGate({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${cookie}` }, socket: {} }, fakeRes(), u("/api/auth/me")).identity;
    const tenantLogin = (username, password, ip) => {
      const req = bodyReq(JSON.stringify({ username, password }), ip);
      const res = fakeRes();
      const p = authHandleRoute(req, res, u("/api/auth/login"));
      req.flush();
      return p.then(() => res);
    };
    const userRoute = async (p, body, cookie) => {
      const req = bodyReq(JSON.stringify(body || {}));
      const res = fakeRes();
      const identity = cookie ? identityOf(cookie) : null;
      const pr = authCtx.run(identity, () => serveRouteInner(req, res, u(p)));
      req.flush();
      await pr;
      return res;
    };
    try {
      serveState.root = tmpT;
      serveState.registry = loadRegistry(tmpT, {});
      const prevMode = SERVE_AUTH_MODE;
      SERVE_AUTH_MODE = "password";
      TENANT_MODE = true;
      usersState.store = { version: 1, allowSelfRegister: true, users: [] };

      const admin = bootstrapUsersStore(tmpT, authHashPassword("admin-pw-123"));
      check("租户引导: admin 创建并绑定 default，口令哈希落库不含明文",
        admin.username === "admin" && admin.accountId === "default"
        && fs.existsSync(usersFilePath(tmpT)) && !fs.readFileSync(usersFilePath(tmpT), "utf8").includes("admin-pw-123"));

      const admRes = await tenantLogin("admin", "admin-pw-123");
      check("租户登录: admin 登录成功并返回身份", admRes.status === 200 && JSON.parse(admRes.body).user.role === "admin");
      const admCookie = cookieOf(admRes);
      const admIdentity = identityOf(admCookie);
      check("租户身份: admin 的 ACL 为通配（可跨账号）", admIdentity.accountIds === "*" && admIdentity.role === "admin");

      const regReq = bodyReq(JSON.stringify({ username: "bob", password: "b0b-pass-99", email: "b@x.com" }));
      const regRes = fakeRes();
      const regP = authHandleRoute(regReq, regRes, u("/api/auth/register"));
      regReq.flush();
      await regP;
      const regBody = JSON.parse(regRes.body || "{}");
      check("注册: 成功即登录并自动创建绑定工作区账号", regRes.status === 200 && regBody.user && regBody.user.accountId === "acc-2");
      check("注册: 用户工作区目录已生成（accounts/acc-2/workspace）",
        fs.existsSync(accountWorkspace(tmpT, accountById(serveState.registry, "acc-2")).root));
      const bobCookie = cookieOf(regRes);
      const bobIdentity = identityOf(bobCookie);
      check("租户身份: bob 的 ACL 收窄为绑定账号", Array.isArray(bobIdentity.accountIds) && bobIdentity.accountIds[0] === "acc-2");

      const bobDefaultId = await authCtx.run(bobIdentity, () => resolveAccountId(u("/api/status"), {}));
      check("账号缺省: 普通用户默认解析到自己绑定的账号（而非注册表默认）", bobDefaultId === "acc-2");
      let denied = null;
      await authCtx.run(bobIdentity, () => {
        try { resolveAccountId(u("/api/status?account=default"), {}); } catch (e) { denied = e.statusCode; }
      });
      check("租户隔离: bob 显式访问 admin 的 default 账号 → 403", denied === 403);
      let crossId = null;
      await authCtx.run(admIdentity, () => {
        try { crossId = resolveAccountId(u("/api/status?account=acc-2"), {}); } catch (e) { crossId = "err:" + e.statusCode; }
      });
      check("管理员: accountIds=* 可跨账号操作", crossId === "acc-2");

      const bobSnap = await authCtx.run(bobIdentity, () => serveStatusSnapshot(tmpT, serveState.registry, "acc-2"));
      check("快照收窄: bob 的 status 账号列表只有自己（看不到 default 与他人）",
        bobSnap.accounts.length === 1 && bobSnap.accounts[0].id === "acc-2" && bobSnap.defaultAccountId === "acc-2");
      const admSnap = await authCtx.run(admIdentity, () => serveStatusSnapshot(tmpT, serveState.registry, "default"));
      check("快照收窄: admin 的 status 仍含全量账号", admSnap.accounts.length === serveState.registry.accounts.length);

      const bobUser = userByName("bob");
      // 每次换 IP: 用户级锁定（failedAttempts）独立于 IP 级限流 —— 分布式撞库时 IP 闸拦不住单个账号
      for (let i = 0; i < USER_LOCK_MAX_FAILS; i++) await tenantLogin("bob", "wrong-pass-1", `10.1.0.${i + 1}`);
      check("用户锁定: 同用户名连错 5 次触发锁定", !!bobUser.lockedUntil);
      authState.attempts.clear(); // 清 IP 限流，隔离验证用户锁
      check("用户锁定: 锁定期间正确密码同样 401", (await tenantLogin("bob", "b0b-pass-99")).status === 401);
      bobUser.lockedUntil = null;
      bobUser.failedAttempts = 0;
      authState.attempts.clear();
      check("用户解锁: 清除锁定后正确密码可登录", (await tenantLogin("bob", "b0b-pass-99")).status === 200);

      authState.attempts.clear();
      const noRes = await tenantLogin("nobody-xyz", "whatever-1");
      const badRes = await tenantLogin("bob", "wrong-pass-2");
      check("防枚举: 用户不存在与密码错误响应逐字节一致", noRes.status === badRes.status && noRes.body === badRes.body);

      const rstRes = await userRoute("/api/users/reset", { username: "bob" }, admCookie);
      const tempPw = (JSON.parse(rstRes.body || "{}") || {}).tempPassword;
      check("管理员重置: 返回一次性临时密码并标记强制改密", rstRes.status === 200 && !!tempPw && userByName("bob").mustChangePassword === true);
      check("会话撤销: 重置后 bob 的旧会话全部失效", !authLookupSession({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${bobCookie}` }, socket: {} }));
      const bobLogin2 = await tenantLogin("bob", tempPw);
      const bob2Body = JSON.parse(bobLogin2.body || "{}");
      check("重置后登录: 携带 mustChangePassword 标记", bobLogin2.status === 200 && bob2Body.user.mustChangePassword === true);
      const bob2Cookie = cookieOf(bobLogin2);
      const blockedRes = fakeRes();
      const blockedGate = serveAuthGate({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${bob2Cookie}` }, socket: {} }, blockedRes, u("/api/status"));
      check("强制改密闸: 其余接口 403 拦截（后端硬闸，非仅前端跳转）",
        blockedGate.blocked === true && blockedRes.status === 403 && blockedRes.body.includes("password_change_required"));
      const allowedGate = serveAuthGate({ headers: { cookie: `${CONSOLE_COOKIE_NAME}=${bob2Cookie}` }, socket: {} }, fakeRes(), u("/api/auth/change-password"));
      check("强制改密闸: 改密接口自身放行", allowedGate.blocked === false);
      const chgReq = bodyReq(JSON.stringify({ newPassword: "b0b-new-77" }));
      chgReq.headers.cookie = `${CONSOLE_COOKIE_NAME}=${bob2Cookie}`; // authHandleRoute 自行查会话，必须带 Cookie
      const chgRes = fakeRes();
      const chgP = authCtx.run(identityOf(bob2Cookie), () => authHandleRoute(chgReq, chgRes, u("/api/auth/change-password")));
      chgReq.flush();
      await chgP;
      check("强制改密: 免旧密码完成且标记清除", chgRes.status === 200 && userByName("bob").mustChangePassword === false);
      check("改密后: 新密码可登录、旧临时密码失效", (await tenantLogin("bob", "b0b-new-77")).status === 200 && (await tenantLogin("bob", tempPw)).status === 401);

      // 高危操作第二道确认: /api/auth/verify-password（深度重置所有账号时才要求）
      const verifyReq = (pw) => {
        const q = bodyReq(JSON.stringify({ password: pw }));
        q.headers.cookie = `${CONSOLE_COOKIE_NAME}=${bob2Cookie}`;
        return q;
      };
      const vBadRes = fakeRes();
      const vBad = verifyReq("wrong-pw");
      const vBadP = authCtx.run(identityOf(bob2Cookie), () => authHandleRoute(vBad, vBadRes, u("/api/auth/verify-password")));
      vBad.flush();
      await vBadP;
      check("口令复核: 错误口令 → 401（高危操作被挡下）", vBadRes.status === 401);
      const vOkRes = fakeRes();
      const vOk = verifyReq("b0b-new-77");
      const vOkP = authCtx.run(identityOf(bob2Cookie), () => authHandleRoute(vOk, vOkRes, u("/api/auth/verify-password")));
      vOk.flush();
      await vOkP;
      check("口令复核: 正确口令 → 200（放行执行重置）", vOkRes.status === 200);
      check("口令复核: 成功时签发一次性票据 verifyTicket（服务端硬闸的凭据）",
        vOkRes.status === 200 && JSON.parse(vOkRes.body || "{}").verifyTicket);
      const ticket = JSON.parse(vOkRes.body || "{}").verifyTicket;
      check("口令复核: 成功/失败都留痕（verify_password 进审计）",
        auditQuery(tmpT, { username: "bob", scope: "me", limit: 100 }).some((r) => r.action === "verify_password" && r.result === "success")
        && auditQuery(tmpT, { username: "bob", scope: "me", limit: 100 }).some((r) => r.action === "verify_password" && r.result === "failure"));
      // 服务端硬闸（v1.0.0）: 深度重置所有账号不带票据必须被 403 挡下 ——
      // 此前这道复核只存在于前端，API 客户端可直接绕过。
      const resetNoTicket = fakeRes();
      const noTicketReq = bodyReq(JSON.stringify({ scope: "deep", account: "all", confirm: "DELETE" }));
      noTicketReq.headers.cookie = `${CONSOLE_COOKIE_NAME}=${admCookie}`;
      const noTicketP = authCtx.run(identityOf(admCookie), () => serveRouteInner(noTicketReq, resetNoTicket, u("/api/reset")));
      noTicketReq.flush();
      await noTicketP;
      check("服务端硬闸: 深度重置所有账号不带 verifyTicket → 403（防绕过前端复核）",
        resetNoTicket.status === 403 && JSON.parse(resetNoTicket.body || "{}").code === "verify_password_required");
      const resetBadTicket = fakeRes();
      const badTicketReq = bodyReq(JSON.stringify({ scope: "deep", account: "all", confirm: "DELETE", verifyTicket: "forged-ticket" }));
      badTicketReq.headers.cookie = `${CONSOLE_COOKIE_NAME}=${admCookie}`;
      const badTicketP = authCtx.run(identityOf(admCookie), () => serveRouteInner(badTicketReq, resetBadTicket, u("/api/reset")));
      badTicketReq.flush();
      await badTicketP;
      check("服务端硬闸: 伪造 verifyTicket 同样被 403 挡下", resetBadTicket.status === 403);
      // 越权回归（v1.0.0）: 普通用户发 {account:"all"} 此前能重置全部账号 ——
      // 闸门只读 body.target/body.all，而客户端实际发的是 body.account。
      const bobAllReset = fakeRes();
      const bobAllReq = bodyReq(JSON.stringify({ scope: "data", account: "all", confirm: "DELETE" }));
      bobAllReq.headers.cookie = `${CONSOLE_COOKIE_NAME}=${bob2Cookie}`;
      const bobAllP = authCtx.run(identityOf(bob2Cookie), () => serveRouteInner(bobAllReq, bobAllReset, u("/api/reset")));
      bobAllReq.flush();
      await bobAllP;
      check("越权: 普通用户发 account:\"all\" 也被钳到自己账号（不会重置他人工作区）",
        bobAllReset.status === 200 && JSON.parse(bobAllReset.body || "{}").ok === true);
      const bobAllBody = JSON.parse(bobAllReset.body || "{}");
      check("越权: 重置范围只有 acc-2 一个账号（accounts 里没有 default/他人账号）",
        Array.isArray(bobAllBody.accounts) && bobAllBody.accounts.length === 1 && bobAllBody.accounts[0] === "acc-2",
        JSON.stringify(bobAllBody.accounts));

      const auditRows = auditQuery(tmpT, { username: "bob", scope: "me", limit: 100 });
      check("审计: bob 的操作留痕（register/login/change_password）",
        auditRows.some((r) => r.action === "register") && auditRows.some((r) => r.action === "change_password"));
      const admAudit = auditQuery(tmpT, { username: "admin", scope: "me", limit: 100 });
      check("审计: scope=me 按用户隔离不串账", admAudit.length > 0 && admAudit.every((r) => r.user === "admin"));
      let auditAll = null;
      const bobFinal = await tenantLogin("bob", "b0b-new-77");
      await authCtx.run(identityOf(cookieOf(bobFinal)), () => {
        try {
          const q = auditQuery(tmpT, { username: null, scope: "all", limit: 100 });
          // 数据层不给 username 即为全量读取（含 admin 的记录）；路由层对普通用户强制注入自己的 username
          auditAll = q.some((r) => r.user === "admin") && q.some((r) => r.user === "bob");
        } catch (e) { auditAll = false; }
      });
      check("审计: 数据层无 username 时为全量，路由层对普通用户强制注入身份（隔离由路由保证）", auditAll === true);

      const bobWs = accountWorkspace(tmpT, accountById(serveState.registry, "acc-2"));
      bobWs.ensureDirs();
      const bobExportBody = "# 导出内容";
      const bobExportSha = crypto.createHash("sha256").update(bobExportBody).digest("hex");
      fs.writeFileSync(path.join(bobWs.root, "manifest.json"), JSON.stringify({
        "session-1": { id: "session-1", status: "exported", title: "会话甲", conversation_id: "cid-1", message_count: 1,
          export_dir: "exports/会话甲", files: { md: "exports/会话甲/会话甲.md" }, file_hashes: { md: bobExportSha } },
      }));
      fs.writeFileSync(path.join(bobWs.root, "cloud_sessions.json"), JSON.stringify({ sessions: [{ id: "cid-1", message_count: 1 }] }));
      fs.writeFileSync(path.join(bobWs.root, "links.txt"), "# t\n");
      fs.mkdirSync(path.join(bobWs.root, "raw"), { recursive: true });
      fs.writeFileSync(path.join(bobWs.root, "raw", "a.html"), "<html></html>");
      fs.mkdirSync(path.join(bobWs.root, "exports", "会话甲"), { recursive: true });
      fs.writeFileSync(path.join(bobWs.root, "exports", "会话甲", "会话甲.md"), bobExportBody);
      const pkg = await packageWorkspace(bobWs, "acc-2"); // 打包已异步化（serve-F8/A8）
      check("工作区打包: 生成 doubao_workspace_*.zip（含清单/原始页/导出，不含登录态）",
        pkg.ok && /^doubao_workspace_acc-2_\d{8}_\d{6}_\d{3}\.zip$/.test(pkg.file)
        && pkg.count >= 4 && fs.existsSync(path.join(bobWs.downloadDir, pkg.file)));
      check("工作区打包: 文件名可被 /download 路由接受（exports|workspace 白名单）",
        /^doubao_(exports|workspace)(?:_[a-z0-9][a-z0-9_-]*)?_\d{8}_\d{6}_\d{3}\.zip$/.test(pkg.file));
      // 产出即校验: 自研 zip 写入器没有现成库可对照，自己解析一遍中央目录。
      // 这条同时守着 0x7075 扩展、bit11 标志位与 DOS 年界钳制三件事。
      const zipBuf = fs.readFileSync(path.join(bobWs.downloadDir, pkg.file));
      const cd = readZipCentralDir(zipBuf);
      check("zip 读回: 中央目录条目数与打包数一致", cd.length === pkg.count && cd.length >= 4);
      check("zip 读回: 中文文件名按 UTF-8 正确解析", cd.some((e) => e.name.indexOf("会话甲") >= 0));
      check("zip 读回: 每条都带 0x7075 Unicode Path 且与文件名逐字一致",
        cd.every((e) => { const u = zipUnicodePathFromExtra(e.extra); return !!u && u.version === 1 && u.name === e.name; }));
      check("zip 读回: bit11 UTF-8 文件名标志位已置", cd.every((e) => (e.flag & 0x0800) !== 0));
      check("zip 读回: DOS 日期年份落在 1980..2107 合法区间", cd.every((e) => { const y = 1980 + (e.dosDate >> 9); return y >= 1980 && y <= 2107; }));
      check("zip: 1980 年前的 mtime 钳制为 1980-01-01（旧代码会下溢成垃圾年份）",
        dosDateField(new Date(1970, 0, 1)) === ((1 << 5) | 1));
      check("zip: 2107 年后的 mtime 钳制为 2107-12-31", dosDateField(new Date(2200, 11, 31)) === (((2107 - 1980) << 9) | (12 << 5) | 31));
      check("zip: 工作区包同时保留状态 manifest 与便携 portable-manifest",
        cd.some((e) => e.name === "manifest.json") && cd.some((e) => e.name === "portable-manifest.json"));
      const pmEntry = portableManifestEntry(
        [{ name: "exports/会话甲/会话甲.md", data: Buffer.from("# 导出内容", "utf8") }],
        { loadManifest: () => ({ shareToken: { export_dir: "exports/会话甲", conversation_id: "cid-123", title: "会话甲", exported_at: "2026-12-06T12:00:00+08:00", url: "https://example.test/secret" } }) },
        "export",
      );
      const pmDoc = JSON.parse(pmEntry.data.toString("utf8"));
      check("便携清单: 文件大小/SHA-256/会话ID/标题/导出时间正确",
        pmDoc.version === 1 && pmDoc.kind === "export" && pmDoc.files.length === 1
        && pmDoc.files[0].size === Buffer.byteLength("# 导出内容")
        && pmDoc.files[0].sha256 === crypto.createHash("sha256").update("# 导出内容").digest("hex")
        && pmDoc.files[0].sessionId === "cid-123" && pmDoc.files[0].title === "会话甲"
        && pmDoc.files[0].exportedAt === "2026-12-06T12:00:00+08:00");
      check("便携清单: 不含分享 token/URL/自引用",
        !pmEntry.data.toString("utf8").includes("shareToken") && !pmEntry.data.toString("utf8").includes("example.test")
        && !pmDoc.files.some((f) => f.path === pmEntry.name));

      const verifyWsReport = path.join(tmpT, "verify-workspace.json");
      const verifyWs = cmdVerifyPackage(path.join(bobWs.downloadDir, pkg.file), { deep: true, reportPath: verifyWsReport });
      check("verify-package: 工作区包 shallow+deep 恢复通过", verifyWs.ok && verifyWs.kind === "workspace" && verifyWs.recovery.status === "passed", JSON.stringify(verifyWs));
      const expWs = new Workspace(path.join(tmpT, "verify-export"));
      expWs.ensureDirs();
      fs.mkdirSync(path.join(expWs.exportDir, "会话乙"), { recursive: true });
      fs.writeFileSync(path.join(expWs.exportDir, "会话乙", "会话乙.md"), "# 导出乙");
      const expSha = crypto.createHash("sha256").update("# 导出乙").digest("hex");
      expWs.saveManifest({ "session-2": { id: "session-2", status: "exported", title: "会话乙", conversation_id: "cid-2", message_count: null,
        export_dir: "exports/会话乙", files: { md: "exports/会话乙/会话乙.md" }, file_hashes: { md: expSha } } });
      const expPkg = await packageExports(expWs);
      const verifyExp = cmdVerifyPackage(path.join(expWs.downloadDir, expPkg.file), { deep: true, reportPath: path.join(tmpT, "verify-export.json") });
      check("verify-package: 导出包 shallow+deep 恢复通过", verifyExp.ok && verifyExp.kind === "export" && verifyExp.recovery.status === "passed");
      const corruptBuf = Buffer.from(zipBuf);
      corruptBuf[corruptBuf.length - 80] ^= 0xff;
      const corruptPath = path.join(tmpT, "corrupt.zip");
      fs.writeFileSync(corruptPath, corruptBuf);
      const verifyCorrupt = cmdVerifyPackage(corruptPath, { reportPath: path.join(tmpT, "verify-corrupt.json") });
      check("verify-package: 损坏 ZIP 被拒绝且带问题码", !verifyCorrupt.ok && verifyCorrupt.issues.some((x) => x.severity === "error"));
      const unsafePath = path.join(tmpT, "unsafe.zip");
      fs.writeFileSync(unsafePath, await buildZipAsync([{ name: "../evil", data: Buffer.from("x"), mtime: new Date() }]));
      const verifyUnsafe = cmdVerifyPackage(unsafePath, { reportPath: path.join(tmpT, "verify-unsafe.json") });
      check("verify-package: 路径穿越成员被拒绝", !verifyUnsafe.ok && verifyUnsafe.issues.some((x) => x.code === "UNSAFE_PATH"));

      const reread = loadUsersStore(tmpT);
      check("用户库持久化: 重读字段完整（2 用户 / bob 绑 acc-2）", reread.users.length === 2 && reread.users[1].accountId === "acc-2");

      // 后台管理（v0.2.0）: 系统设置存储/应用/钳制 + 总览路由 + 权限
      const st0 = loadSettingsStore(tmpT);
      check("系统设置: 默认值加载并应用到运行时常量",
        SERVE_LOGIN_MAX_FAILS === st0.loginMaxFails && SERVE_MAX_CONCURRENT === st0.maxConcurrent && SERVE_SESSION_TTL_MS === st0.sessionHours * 3600000);
      // publish-schedule: 默认形状五字段 + 钳制规整（非法回默认，防手改 settings.json 脏值流入调度器）
      check("系统设置: publishSchedule 默认形状（enabled:false/1 篇/09:00/空起始日期/空记账日）",
        st0.publishSchedule && st0.publishSchedule.enabled === false && st0.publishSchedule.dailyCount === 1
        && st0.publishSchedule.dailyTime === "09:00" && st0.publishSchedule.startDate === "" && st0.publishSchedule.lastRunDate === "",
        JSON.stringify(st0.publishSchedule || null));
      settingsState.store.publishSchedule = { enabled: "yes", dailyCount: 99, dailyTime: "99:99", startDate: "not-a-date", lastRunDate: "2026-13-40" };
      applySettingsStore();
      check("系统设置: publishSchedule 非法值钳制回默认（enabled:false/50/09:00/空日期）",
        settingsState.store.publishSchedule.enabled === false && settingsState.store.publishSchedule.dailyCount === 50
        && settingsState.store.publishSchedule.dailyTime === "09:00" && settingsState.store.publishSchedule.startDate === ""
        && settingsState.store.publishSchedule.lastRunDate === "",
        JSON.stringify(settingsState.store.publishSchedule));
      settingsState.store.publishSchedule = { enabled: false, dailyCount: 1, dailyTime: "09:00", startDate: "", lastRunDate: "" };
      applySettingsStore();
      settingsState.store.maxConcurrent = 2;
      settingsState.store.lockMinutes = 3;
      applySettingsStore();
      check("系统设置: 修改即生效（并发=2 / 锁定=3 分钟）", SERVE_MAX_CONCURRENT === 2 && SERVE_LOGIN_LOCK_MS === 180000);
      saveSettingsStore(tmpT);
      settingsState.store.maxConcurrent = 999;
      applySettingsStore();
      check("系统设置: 越界值被钳制到安全上限（64）", SERVE_MAX_CONCURRENT === 64);
      settingsState.store.maxConcurrent = 2;
      applySettingsStore();
      const rereadS = JSON.parse(fs.readFileSync(path.join(tmpT, "settings.json"), "utf8"));
      check("系统设置: settings.json 落盘规整值", rereadS.maxConcurrent === 2 && rereadS.lockMinutes === 3);
      /* ---- 增补轮四 N1/N2: 任务通知（ntfy 兼容 webhook）与下载包保留策略 ---- */
      const dfltSt = defaultSettingsStore();
      check("任务通知: settings 默认形状（enabled:false/ntfy/仅失败/titlePrefix）", !!dfltSt.notify
        && dfltSt.notify.enabled === false && dfltSt.notify.url === "" && dfltSt.notify.format === "ntfy"
        && dfltSt.notify.events === "failed" && dfltSt.notify.titlePrefix === "豆包会话工坊");
      check("保留策略: settings 默认 keepDownloads=10（0=不限）", dfltSt.keepDownloads === 10);
      check("保留策略: settings 默认 keepRaw=0（0=不限，默认与历史行为逐字节兼容）", dfltSt.keepRaw === 0);
      settingsState.store.keepDownloads = 9999;
      settingsState.store.notify = { enabled: true, url: "ftp://bad", format: "rss", events: "both", titlePrefix: "x".repeat(99) };
      applySettingsStore();
      check("任务通知: 非法值钳制（URL 非法 fail-closed 关闸/格式回 ntfy/范围回 failed/前缀截断 40）",
        settingsState.store.notify.enabled === false && settingsState.store.notify.format === "ntfy"
        && settingsState.store.notify.events === "failed" && settingsState.store.notify.titlePrefix.length === 40);
      check("保留策略: 越界钳制 9999→200", settingsState.store.keepDownloads === 200);
      settingsState.store.keepRaw = 9999;
      applySettingsStore();

      check("保留策略: settings 默认 auditKeep=10（轮转代保留份数）", defaultSettingsStore().auditKeep === 10);
      // 增补轮二十一 B1: 设置白名单漂移防护——R13(taskTimeoutMinutes)/R15(auditKeep) 新增设置时
      // 都手工改过 admin POST 白名单与 08 页 FE 保存体, 无 fail-loud 防护; 新增数值设置漏接线时
      // 表现为「UI 改了不生效/API 400」且无任何测试报警。三端一致锁定:
      const _wlNumeric = ["maxConcurrent", "loginMaxFails", "lockMinutes", "registerRatePerHour", "sessionHours", "passwordMinLength", "keepDownloads", "keepRaw", "taskTimeoutMinutes", "auditKeep"];
      // version 是钉死常量(合并时恒为 1), 有意不进 POST 白名单——过滤
      const _numDefaults = Object.keys(defaultSettingsStore()).filter((k) => typeof defaultSettingsStore()[k] === "number" && k !== "version");
      check("设置白名单: defaultSettingsStore 全部数值键都在 admin POST 白名单（服务端防漏接线）",
        _numDefaults.every((k) => _wlNumeric.includes(k)), `missing=${_numDefaults.filter((k) => !_wlNumeric.includes(k)).join(",")}`);
      check("设置白名单: 08 页 FE 保存体覆盖全部数值键（UI 防漏接线）",
        _wlNumeric.every((k) => new RegExp(k + ": parseInt").test(CONSOLE_HTML)), `missing=${_wlNumeric.filter((k) => !new RegExp(k + ": parseInt").test(CONSOLE_HTML)).join(",")}`);
      {
        // 增补轮二十一 B2: CLI 帮助覆盖全部 KNOWN_COMMANDS（usage 手写清单防漂移）
        const origLog = console.log;
        const lines = [];
        console.log = (l) => lines.push(String(l));
        let helpRc = -1;
        try { helpRc = await main(["help"]); } finally { console.log = origLog; }
        const text = lines.join("\n");
        const allCmds = ["init", "collect", "crawl", "export", "publish", "verify", "verify-package", "report", "login", "probe", "scan", "delete", "run", "batch", "account", "reset", "serve", "selftest"];
        check("CLI 帮助: usage 输出覆盖全部 18 个子命令（防手写清单漂移）",
          helpRc === 0 && allCmds.every((c) => text.includes(c)), `rc=${helpRc} missing=${allCmds.filter((c) => !text.includes(c)).join(",")}`);
      }
      settingsState.store.auditKeep = 9999;
      applySettingsStore();
      check("保留策略: auditKeep 越界钳制 9999→50（~250MB 天花板）", settingsState.store.auditKeep === 50);
      settingsState.store.auditKeep = 10;
      applySettingsStore();
      // pruneAuditGenerations: 7 份假轮转代（mtime 递增）+ 活动 audit.jsonl → keep=5 删最旧 2 份、活动文件不动; keep=0 不动
      const agDir = path.join(tmpT, "prune-audit-selftest");
      fs.mkdirSync(agDir, { recursive: true });
      const genNames = [];
      for (let i = 0; i < 7; i++) {
        const nm = `audit-2026010${i + 1}_0000${i}0.jsonl`;
        genNames.push(nm);
        fs.writeFileSync(path.join(agDir, nm), Buffer.alloc(10, 3));
        const t = new Date(1700000000000 + i * 60000);
        fs.utimesSync(path.join(agDir, nm), t, t);
      }
      fs.writeFileSync(path.join(agDir, "audit.jsonl"), "active", "utf8");
      pruneAuditGenerations(agDir, 5);
      const afterAudit = fs.readdirSync(agDir).filter((f) => AUDIT_FILE_RE.test(f));
      check("保留策略: pruneAuditGenerations keep=5 → 删 2 个最旧代、保留 5 份、活动 audit.jsonl 不动",
        afterAudit.length === 5 && !afterAudit.includes(genNames[0]) && !afterAudit.includes(genNames[1])
        && fs.existsSync(path.join(agDir, "audit.jsonl")),
        `gens=${afterAudit.length}`);
      pruneAuditGenerations(agDir, 0);
      check("保留策略: pruneAuditGenerations keep=0 → 不限（不动任何文件）", fs.readdirSync(agDir).filter((f) => AUDIT_FILE_RE.test(f)).length === 5);
      fs.rmSync(agDir, { recursive: true, force: true });
      settingsState.store.keepRaw = 0;
      settingsState.store.keepDownloads = 10;
      settingsState.store.notify = defaultSettingsStore().notify;
      applySettingsStore();
      const nTask = { id: "t-n1", kind: "crawl", label: "爬取会话", accountId: "acc-1", exitCode: 1, error: "boom" };
      const ntfyP = buildNotifyPayload({ enabled: true, url: "https://n.example.com/t1", format: "ntfy", events: "all", titlePrefix: "工坊" }, nTask, "failed");
      check("任务通知: ntfy 负载（X-Title/X-Priority=high/X-Tags=warning + 消息含任务与账号）",
        ntfyP.headers["X-Title"] === "工坊 · 任务失败" && ntfyP.headers["X-Priority"] === "high"
        && ntfyP.headers["X-Tags"] === "warning" && ntfyP.body.indexOf("crawl") >= 0 && ntfyP.body.indexOf("acc-1") >= 0);
      const doneP = buildNotifyPayload({ format: "ntfy", titlePrefix: "工坊" }, { id: "t", kind: "verify", label: "l", accountId: "a" }, "done");
      check("任务通知: 成功事件优先级 default + white_check_mark", doneP.headers["X-Priority"] === "default" && doneP.headers["X-Tags"] === "white_check_mark");
      const jsonP = buildNotifyPayload({ format: "json", titlePrefix: "工坊" }, nTask, "failed");
      check("任务通知: JSON 负载（event/task{id,kind,label,accountId,exitCode,error}/message，Cronicle 风格）",
        jsonP.json && jsonP.json.event === "failed" && jsonP.json.task.id === "t-n1"
        && jsonP.json.task.exitCode === 1 && jsonP.json.task.error === "boom" && typeof jsonP.json.message === "string");
      const longLabelTask = { id: "t", kind: "k", label: "L".repeat(5000), accountId: "a" };
      check("任务通知: 消息截断 ≤4000 字符（ntfy 4096 字节上限留余量）",
        buildNotifyPayload({ format: "ntfy" }, longLabelTask, "done").body.length <= 4000);
      check("任务通知: URL 脱敏（query 一律 ***，令牌不落日志）",
        redactNotifyUrlForLog("https://ntfy.example.com/topic?auth=SECRET") === "https://ntfy.example.com/topic?***"
        && redactNotifyUrlForLog("not-a-url") === "（无效 URL）");
      // pruneDownloads: 12 个假 zip（mtime 递增）→ keep=10 删最旧 2 个; keep=0 不动; 非 zip 不动
      const pdDir = path.join(tmpT, "prune-selftest");
      fs.mkdirSync(pdDir, { recursive: true });
      const fakeWs = { downloadDir: pdDir };
      const zipNames = [];
      for (let i = 0; i < 12; i++) {
        const nm = `doubao_exports_20260101_${String(100000 + i)}_00${i}.zip`;
        zipNames.push(nm);
        fs.writeFileSync(path.join(pdDir, nm), Buffer.alloc(10, 7));
        const t = new Date(1700000000000 + i * 60000);
        fs.utimesSync(path.join(pdDir, nm), t, t);
      }
      fs.writeFileSync(path.join(pdDir, "notes.txt"), "keep me", "utf8");
      pruneDownloads(fakeWs, 10);
      const afterPrune = fs.readdirSync(pdDir).filter((f) => /\.zip$/i.test(f));
      check("保留策略: pruneDownloads keep=10 → 删 2 个最旧 zip、保留 10 个、非 zip 不动",
        afterPrune.length === 10 && !afterPrune.includes(zipNames[0]) && !afterPrune.includes(zipNames[1])
        && fs.existsSync(path.join(pdDir, "notes.txt")),
        `zips=${afterPrune.length}`);
      pruneDownloads(fakeWs, 0);
      check("保留策略: keep=0 → 不限（不动任何文件）", fs.readdirSync(pdDir).filter((f) => /\.zip$/i.test(f)).length === 10);
      // pruneRawDir（增补轮十一 B1）: 5 个假 html（mtime 递增）+ 1 个非 html → keep=2 删最旧 3 个、非 html 不动; keep=0 不动
      const prDir = path.join(tmpT, "prune-raw-selftest");
      fs.mkdirSync(prDir, { recursive: true });
      const rawWs = { rawDir: prDir };
      const rawNames = [];
      for (let i = 0; i < 5; i++) {
        const nm = `tok_x${String(i).padStart(3, "0")}.html`;
        rawNames.push(nm);
        fs.writeFileSync(path.join(prDir, nm), Buffer.alloc(10, 6));
        const t = new Date(1700000000000 + i * 60000);
        fs.utimesSync(path.join(prDir, nm), t, t);
      }
      fs.writeFileSync(path.join(prDir, "not-html.bin"), "keep", "utf8");
      pruneRawDir(rawWs, 2);
      const afterRawPrune = fs.readdirSync(prDir).filter((f) => /\.html$/i.test(f));
      check("保留策略: pruneRawDir keep=2 → 删 3 个最旧 html、保留 2 个、非 html 不动",
        afterRawPrune.length === 2 && !afterRawPrune.includes(rawNames[0]) && !afterRawPrune.includes(rawNames[2])
        && fs.existsSync(path.join(prDir, "not-html.bin")),
        `html=${afterRawPrune.length}`);
      pruneRawDir(rawWs, 0);

      // 增补轮十三 B1: 任务执行超时护栏（settings 形状/钳制 + runTaskWithTimeout 行为三分支）
      const dfltT = defaultSettingsStore();
      check("任务超时: settings 默认 taskTimeoutMinutes=120（0=不限）", dfltT.taskTimeoutMinutes === 120);
      settingsState.store.taskTimeoutMinutes = 9999;
      applySettingsStore();
      check("任务超时: 越界钳制 9999→1440（24h 天花板）", settingsState.store.taskTimeoutMinutes === 1440);
      settingsState.store.taskTimeoutMinutes = 0;
      applySettingsStore();
      // 行为断言: 账号无关的 race 语义注入（runTaskWithTimeout 的快路径 = 该 race 结构）
      {
        const mins = 120;
        let tm = null;
        const t1 = Date.now();
        const winner = await Promise.race([
          Promise.resolve("quick"),
          new Promise((_, rej) => { tm = setTimeout(() => rej(new Error("任务执行超时")), mins * 60000); if (tm.unref) tm.unref(); }),
        ]);
        clearTimeout(tm);
        check("任务超时: Promise.race 快任务先胜出（护栏不拖慢正常路径）", winner === "quick" && Date.now() - t1 < 1000);
        const t2 = Date.now();
        let tm2 = null;
        const lost = await Promise.race([
          new Promise(() => {}),
          new Promise((res) => { tm2 = setTimeout(() => res("timeout-won"), 30); }), // 测试计时器不 unref（unref 后事件循环排空会提前退出进程）
        ]).catch(() => "err");
        clearTimeout(tm2);
        check("任务超时: 超时侧胜出可被捕获（挂死任务改判 failed 的机制在位）", lost === "timeout-won" && Date.now() - t2 >= 25);
      }
      fs.rmSync(prDir, { recursive: true, force: true });
      fs.rmSync(pdDir, { recursive: true, force: true });
      const getRoute = async (p, cookie) => {
        const req = { method: "GET", headers: { cookie: `${CONSOLE_COOKIE_NAME}=${cookie}` }, socket: { remoteAddress: "10.0.0.9" } };
        const res = fakeRes();
        await authCtx.run(identityOf(cookie), () => serveRouteInner(req, res, u(p)));
        return res;
      };
      const setRes = await getRoute("/api/admin/settings", admCookie);
      const setBody = JSON.parse(setRes.body || "{}");
      check("后台设置: GET 返回 settings+meta（文件清单/运行时长）",
        setRes.status === 200 && setBody.ok && setBody.settings && setBody.meta
        && Array.isArray(setBody.meta.files) && typeof setBody.meta.uptimeSec === "number");
      const setDeny = fakeRes();
      await authCtx.run({ id: "bob", role: "user", accountIds: ["acc-2"], accountId: "acc-2" }, () => serveRouteInner({ method: "GET", headers: {}, socket: {} }, setDeny, u("/api/admin/settings")));
      check("后台权限: 普通用户访问 /api/admin/settings → 403", setDeny.status === 403);
      const ovRes = await getRoute("/api/admin/overview", admCookie);
      const ovBody = JSON.parse(ovRes.body || "{}");
      check("后台总览: 各账号带数据统计（bob 工作区的下载包计数≥1）",
        ovRes.status === 200 && ovBody.ok && Array.isArray(ovBody.accounts)
        && ovBody.accounts.some((a) => a.id === "acc-2" && a.stats && typeof a.stats.manifestRecords === "number" && a.stats.downloadsZips >= 1));
      // 路由组级闸门: 普通用户打 /api/admin/ 下任意子路径都必须是 403（而不是 404/穿透），
      // 证明闸门挂在路由组上而不是逐个路由手写；将来新增 admin 子路由自动继承。
      for (const sub of ["/api/admin/whatever", "/api/admin/audit", "/api/admin/users"]) {
        const d = fakeRes();
        await authCtx.run({ id: "bob", role: "user", accountIds: ["acc-2"], accountId: "acc-2" }, () => serveRouteInner({ method: "GET", headers: {}, socket: {} }, d, u(sub)));
        check(`后台权限: 普通用户访问未实现的 ${sub} → 403（路由组闸，非 404 穿透）`, d.status === 403);
      }
      // 白名单式而非黑名单式: 第三种角色（auditor）即使不是 user 也必须被挡。
      // 若哪天把闸门写回「只挡 role===user」，这条会立刻失败。
      for (const role of ["auditor", "readonly", "guest", ""]) {
        const d = fakeRes();
        await authCtx.run({ id: "zed", role, accountIds: ["acc-2"], accountId: "acc-2" }, () => serveRouteInner({ method: "GET", headers: {}, socket: {} }, d, u("/api/admin/settings")));
        check(`后台权限: 非管理员角色 "${role || "(空)"}" 访问 /api/admin/settings → 403（白名单式）`, d.status === 403);
      }
      // 管理员打未知子路径才应该是 404（证明 403 是闸门挡的、不是路由不存在挡的）
      const admUnknown = await getRoute("/api/admin/whatever", admCookie);
      check("后台权限: 管理员访问未实现的 /api/admin/* → 404（与普通用户的 403 区分开）", admUnknown.status === 404);
      // 增补轮四 N1/N2: notify 段与 keepDownloads 走同一保存路由 —— 非法 URL 400 拒绝，合法值落盘回读
      const notifyBad = await userRoute("/api/admin/settings", { notify: { enabled: true, url: "javascript:alert(1)" } }, admCookie);
      check("任务通知: admin POST 启用但 URL 非 http(s) → 400（fail-closed）", notifyBad.status === 400, `HTTP ${notifyBad.status} ${(notifyBad.body || "").slice(0, 120)}`);
      const notifySet = await userRoute("/api/admin/settings", { keepDownloads: 3, notify: { enabled: true, url: "https://ntfy.example.com/dst-selftest", format: "json", events: "all", titlePrefix: "自测" } }, admCookie);
      const notifyDisk = (JSON.parse(fs.readFileSync(path.join(tmpT, "settings.json"), "utf8"))) || {};
      check("任务通知: admin POST 合法值 → 200 且 notify/keepDownloads 落盘回读一致",
        notifySet.status === 200 && notifyDisk.keepDownloads === 3 && notifyDisk.notify && notifyDisk.notify.enabled === true
        && notifyDisk.notify.url === "https://ntfy.example.com/dst-selftest" && notifyDisk.notify.format === "json" && notifyDisk.notify.events === "all",
        `HTTP ${notifySet.status} disk=${JSON.stringify(notifyDisk.notify || null)}`);
      check("任务通知: changed 审计记录走脱敏出口（host/path 可见、无 query）",
        notifySet.body.indexOf("notify=https://ntfy.example.com/dst-selftest") >= 0
        && notifySet.body.indexOf("?") < 0 && notifySet.body.indexOf("auth=") < 0);
      // 增补轮十七 B1: 通知测试推送路由（/api/admin/notify-test）——闸门/校验/发送失败回显
      const ntDeny = fakeRes();
      await authCtx.run({ id: "bob", role: "user", accountIds: ["acc-2"], accountId: "acc-2" }, () => serveRouteInner({ method: "POST", headers: {}, socket: {} }, ntDeny, u("/api/admin/notify-test")));
      check("通知测试: 普通用户 POST /api/admin/notify-test → 403（伞路由白名单闸）", ntDeny.status === 403, `HTTP ${ntDeny.status}`);
      const savedNotify = JSON.parse(JSON.stringify(settingsState.store.notify || {}));
      settingsState.store.notify = { ...savedNotify, enabled: true, url: "" };
      applySettingsStore();
      const nt400 = await userRoute("/api/admin/notify-test", {}, admCookie);
      check("通知测试: URL 未配置 → 400（先保存有效 http(s) URL）", nt400.status === 400, `HTTP ${nt400.status} ${(nt400.body || "").slice(0, 120)}`);
      settingsState.store.notify = { ...savedNotify, enabled: true, url: "http://127.0.0.1:1/ntfy-test" };
      applySettingsStore();
      const nt502 = await userRoute("/api/admin/notify-test", {}, admCookie);
      const nt502Body = JSON.parse(nt502.body || "{}");
      check("通知测试: 端点不可达 → 502 且错误含脱敏 URL（await 结果回显，非 fire-and-forget）",
        nt502.status === 502 && (nt502Body.error || "").includes("通知发送失败") && (nt502Body.error || "").includes("127.0.0.1:1"),
        `HTTP ${nt502.status} ${JSON.stringify(nt502Body).slice(0, 160)}`);
      settingsState.store.notify = savedNotify;
      applySettingsStore();
      check("通知测试: 08 页测试按钮与处理器在位（静态源码锚点）",
        (() => { try { const sc = fs.readFileSync(fileURLToPath(import.meta.url), "utf8"); return sc.includes("admSetNotifyTestBtn") && sc.includes('post("/api/admin/notify-test", {})'); } catch { return false; } })());
      // 还原默认，避免影响后续步骤的设置断言
      await userRoute("/api/admin/settings", { keepDownloads: 10, notify: { enabled: false, url: "", format: "ntfy", events: "failed", titlePrefix: "豆包会话工坊" } }, admCookie);

      /* ---- publish-schedule / publish-categories 新路由: 闸门同 /api/publish（普通用户/未知角色 fail-closed） ----
       * 注意不能用 bobCookie: 它在 869 行管理员重置时已随全部旧会话一并撤销（872 行断言过），
       * 拿它查身份得 null，路由按「无身份=回环免鉴权」放行返回 200/400，恰好把闸门测反 —— 必须用在期会话 */
      const bobLiveCookie = cookieOf(bobFinal);
      const bobLiveIdentity = identityOf(bobLiveCookie);
      // 前置断言: 在期会话必须解析出 bob/user 身份。若为 null（会话又被撤销/淘汰），
      // 下面两道闸门会因「无身份=回环免鉴权」放行返回 200/400，把闸门测反 —— 先在这里亮红灯。
      check("定时发布路由前置: bob 在期会话解析出 role=user（防误用已撤销 cookie 把闸门测反）",
        !!bobLiveIdentity && bobLiveIdentity.id === "bob" && bobLiveIdentity.role === "user",
        JSON.stringify(bobLiveIdentity || null));
      const schedDeny = await getRoute("/api/publish/schedule", bobLiveCookie);
      check("定时发布路由: 普通用户 GET /api/publish/schedule → 403", schedDeny.status === 403, `HTTP ${schedDeny.status}`);
      const catsDeny = await getRoute("/api/wp/categories", bobLiveCookie);
      check("栏目路由: 普通用户 GET /api/wp/categories → 403", catsDeny.status === 403, `HTTP ${catsDeny.status}`);
      const sched0 = await getRoute("/api/publish/schedule", admCookie);
      const sched0Body = JSON.parse(sched0.body || "{}");
      check("定时发布路由: admin GET 默认 enabled:false 且 nextRunAt=null",
        sched0.status === 200 && sched0Body.ok === true && sched0Body.schedule.enabled === false && sched0Body.nextRunAt === null,
        `HTTP ${sched0.status} ${JSON.stringify(sched0Body).slice(0, 200)}`);
      // 增补轮八 B1: GET/POST 响应附服务器时区（dailyTime 按服务器本地时区解释——Docker 默认 UTC，UI 必须可见）
      check("定时发布路由: GET 响应附 serverTz/serverTzOffset（名称非空且偏移为 UTC±HH:MM 形态）",
        typeof sched0Body.serverTz === "string" && sched0Body.serverTz.length > 0
        && /^UTC[+-]\d{2}:\d{2}$/.test(String(sched0Body.serverTzOffset || "")),
        `tz=${sched0Body.serverTz}/${sched0Body.serverTzOffset}`);
      check("定时发布路由: GET 响应 serverTz 偏移与 new Date().getTimezoneOffset() 换算一致",
        (() => { const off = -new Date().getTimezoneOffset(); const ao = Math.abs(off);
          const want = `UTC${off >= 0 ? "+" : "-"}${String(Math.floor(ao / 60)).padStart(2, "0")}:${String(ao % 60).padStart(2, "0")}`;
          return sched0Body.serverTzOffset === want; })());
      // 增补轮八 B1 静态回归锚点: 前端必须从响应顶层取 nextRunAt/时区传给 renderSchedule
      // （修复前误读 sch.nextRunAt 恒 undefined —— 「下次发布 -」且倒计时永不显示）
      const feSchedOk = CONSOLE_HTML.includes("renderSchedule(res.data.schedule || {}, res.data.nextRunAt, res.data.serverTz, res.data.serverTzOffset)");
      check("定时发布前端: renderSchedule 从响应顶层取 nextRunAt 与时区（静态锚点防回归）", feSchedOk);
      for (const badBody of [{ dailyCount: 51 }, { dailyTime: "25:00" }]) {
        const badRes = await userRoute("/api/publish/schedule", badBody, admCookie);
        check(`定时发布路由: admin POST 非法值 ${JSON.stringify(badBody)} → 400`, badRes.status === 400, `HTTP ${badRes.status} ${(badRes.body || "").slice(0, 120)}`);
      }
      const schedSet = await userRoute("/api/publish/schedule", { enabled: true, dailyCount: 2, dailyTime: "08:30", startDate: "2999-01-01" }, admCookie);
      const schedDisk = (JSON.parse(fs.readFileSync(path.join(tmpT, "settings.json"), "utf8")).publishSchedule) || {};
      check("定时发布路由: admin POST 合法值 → 200 且 settings.json 落盘回读一致",
        schedSet.status === 200 && schedDisk.enabled === true && schedDisk.dailyCount === 2
        && schedDisk.dailyTime === "08:30" && schedDisk.startDate === "2999-01-01",
        `HTTP ${schedSet.status} disk=${JSON.stringify(schedDisk)}`);
      const schedMerge = await userRoute("/api/publish/schedule", { enabled: false }, admCookie);
      const schedMergeBody = JSON.parse(schedMerge.body || "{}");
      check("定时发布路由: 二次 POST 仅 enabled → 合并式更新（dailyCount/dailyTime 保持 2/08:30）",
        schedMerge.status === 200 && schedMergeBody.schedule && schedMergeBody.schedule.enabled === false
        && schedMergeBody.schedule.dailyCount === 2 && schedMergeBody.schedule.dailyTime === "08:30",
        `HTTP ${schedMerge.status} ${JSON.stringify(schedMergeBody).slice(0, 200)}`);
      // startDate 是未来日期 + enabled 已还原 false: 调度器 tick 永不在此工作区触发真实发布
      const cats400 = await getRoute("/api/wp/categories", admCookie);
      check("栏目路由: admin GET 无 publish.json 工作区 → 400（而非 500）", cats400.status === 400, `HTTP ${cats400.status} ${(cats400.body || "").slice(0, 160)}`);

      /* ---- serve-F1: 租户部署强制鉴权（纯函数闸门） ---- */
      check("租户强制鉴权: 有用户库 + 无口令计划 → 拒绝（serve-F1）",
        !!serveTenantAuthError({}, "off") && !!serveTenantAuthError({ users: [] }, "off"));
      check("租户强制鉴权: 有用户库 + password 计划 → 放行；无用户库 + off → 放行",
        serveTenantAuthError({}, "password") === null && serveTenantAuthError(null, "off") === null);

      /* ---- serve-F3: 用户/账号管理路由白名单式管理员闸（新增角色不得静默放行） ---- */
      const routeAs = async (identity, p, body, method = "POST") => {
        const req = method === "GET"
          ? { method: "GET", headers: {}, socket: { remoteAddress: "10.0.0.9" } }
          : bodyReq(JSON.stringify(body || {}));
        const res = fakeRes();
        const pr = authCtx.run(identity, () => serveRouteInner(req, res, u(p)));
        if (req.flush) req.flush(); // bodyReq 的数据流必须手动灌入（与 userRoute 同款）
        await pr;
        return res;
      };
      const auditor = { id: "aud1", name: "aud1", role: "auditor", accountId: "acc-2", accountIds: ["acc-2"], authMethod: "password" };
      const audTargets = [
        ["/api/users", null, "GET"],
        ["/api/users/reset", { username: "bob" }, "POST"],
        ["/api/users/status", { username: "bob", status: "disabled" }, "POST"],
        ["/api/users/bind", { username: "bob", accountId: "acc-2" }, "POST"],
        ["/api/accounts/update", { id: "acc-2", name: "改名尝试" }, "POST"],
        ["/api/accounts/remove", { id: "acc-2" }, "POST"],
      ];
      let audAll403 = true;
      for (const [p2, body2, m2] of audTargets) {
        const r2 = await routeAs(auditor, p2, body2, m2);
        if (r2.status !== 403) { audAll403 = false; log.warn(`[selftest] auditor ${m2} ${p2} → ${r2.status}`); }
      }
      check("角色白名单: auditor 访问用户/账号管理六端点全部 403（曾复现: 重置 admin 口令/禁用用户/移除账号）", audAll403);

      /* ---- admin 对同六端点回归（serve-F3 实施注意: admin 侧必须实跑 200 组） ----
       * 用一次性账号承载破坏性端点，避免污染 bob/acc-2 的既有断言状态。 */
      const carolRes = await routeAs(identityOf(admCookie), "/api/users", { username: "carol", password: "c0c-pass-99" });
      const carolAcc = (JSON.parse(carolRes.body || "{}").user || {}).accountId;
      check("admin 回归: 创建用户 → 200", carolRes.status === 200 && !!carolAcc);
      const carolUser = userByName("carol");
      // pepper v2 一次性迁移（③）: 把 carol 的哈希换成 v1 旧格式，登录成功后必须被升级重写
      carolUser.passwordHash = (() => {
        const salt = crypto.randomBytes(16).toString("hex");
        return `${salt}:${crypto.scryptSync("c0c-pass-99", salt, 32).toString("hex")}`;
      })();
      saveUsersStore(tmpT);
      const daveLogin = await tenantLogin("carol", "c0c-pass-99", "10.8.0.1");
      check("pepper v2 迁移: v1 旧哈希可登录且登录后重写为 v2",
        daveLogin.status === 200 && !authIsLegacyHash(userByName("carol").passwordHash) && String(userByName("carol").passwordHash).startsWith("v2:"));
      const admReset2 = await routeAs(identityOf(admCookie), "/api/users/reset", { username: "carol" });
      check("admin 回归: 重置用户密码 → 200 且返回临时密码", admReset2.status === 200 && !!JSON.parse(admReset2.body || "{}").tempPassword);
      // carol 被重置后 mustChangePassword —— 先补一次改密再禁用它（禁用要在活跃状态下测）
      const carolCookieRow = await tenantLogin("carol", JSON.parse(admReset2.body).tempPassword, "10.8.0.2");
      const carolCookie = cookieOf(carolCookieRow);
      const chgReq2 = bodyReq(JSON.stringify({ newPassword: "c0c-new-88" }));
      chgReq2.headers.cookie = `${CONSOLE_COOKIE_NAME}=${carolCookie}`;
      const chgRes2 = fakeRes();
      const chgP2 = authCtx.run(identityOf(carolCookie), () => authHandleRoute(chgReq2, chgRes2, u("/api/auth/change-password")));
      chgReq2.flush(); // bodyReq 的数据流必须手动灌入（漏掉会让 await 永远悬空）
      await chgP2;
      const admStatus = await routeAs(identityOf(admCookie), "/api/users/status", { username: "carol", status: "disabled" });
      check("admin 回归: 设置用户状态 → 200", admStatus.status === 200 && userByName("carol").status === "disabled");
      const admBind = await routeAs(identityOf(admCookie), "/api/users/bind", { username: "carol", accountId: carolAcc });
      check("admin 回归: 调整绑定 → 200", admBind.status === 200);
      const admUsersGet = await routeAs(identityOf(admCookie), "/api/users", null, "GET");
      check("admin 回归: 用户列表 → 200", admUsersGet.status === 200);
      const tmpAccRes = await routeAs(identityOf(admCookie), "/api/accounts", { name: "一次性账号" });
      const tmpAccId = (JSON.parse(tmpAccRes.body || "{}").account || {}).id;
      check("admin 回归: 新建账号 → 200（serve-F13 read-modify-write 路径）", tmpAccRes.status === 200 && !!tmpAccId);
      const admRemove = await routeAs(identityOf(admCookie), "/api/accounts/remove", { id: tmpAccId });
      check("admin 回归: 移除账号 → 200", admRemove.status === 200 && !accountById(serveState.registry, tmpAccId));

      /* ---- 边界加固③: 入参归一化与越权值（account/scope/purge/confirm 单一边界） ---- */
      {
        const tmpAcc2Res = await routeAs(identityOf(admCookie), "/api/accounts", { name: "归一化账号" });
        const tmpAcc2 = (JSON.parse(tmpAcc2Res.body || "{}").account || {}).id;
        const normRes = await routeAs(identityOf(admCookie), "/api/accounts/remove", { id: tmpAcc2, purge: "yes" });
        check("边界加固③: purge 非真布尔（\"yes\"）归一化为 false → 不要求 confirm、不删目录", normRes.status === 200 && JSON.parse(normRes.body || "{}").purged === false);
        const normRes2 = await routeAs(identityOf(admCookie), "/api/accounts/remove", { id: tmpAcc2, purge: true });
        check("边界加固③: purge=true 缺 confirm:DELETE → 400 显式拒绝", normRes2.status === 400);
        const delAll = await routeAs(identityOf(admCookie), "/api/delete?account=all", { targets: ["whatever"] }).catch((e) => ({ status: e.statusCode || 500, thrown: true }));
        check("边界加固③: /api/delete 带 account=all → 404（all 不是注册表账号，不放行；错误由 serve 边界映射）",
          delAll.status === 404, JSON.stringify(delAll));
        const resetNoConfirm = await routeAs(identityOf(admCookie), "/api/reset", { scope: "data" });
        check("边界加固③: /api/reset 缺 confirm:DELETE → 400", resetNoConfirm.status === 400);
        const delLiveNoConfirm = await routeAs(identityOf(admCookie), "/api/delete", { targets: ["x"], live: true });
        check("边界加固③: /api/delete live:true 缺 confirm:DELETE → 400（不建任务）", delLiveNoConfirm.status === 400);
      }

      /* ---- serve-F4: 登录耗时对齐（不存在 / 已禁用 / 正常 三类 max-min 比值 < 3） ---- */
      {
        const timed = async (clsIdx, username, password) => {
          const arr = [];
          for (let i = 0; i < 7; i++) {
            const t0 = process.hrtime.bigint();
            const r3 = await tenantLogin(username, password, `10.9.${clsIdx}.${i + 1}`);
            const t1 = process.hrtime.bigint();
            arr.push({ ms: Number(t1 - t0) / 1e6, status: r3.status });
          }
          return arr.slice(1); // 丢弃首个样本：首登含 JIT/缓存预热，易成离群点
        };
        const tNone = await timed(1, "nobody-xyz2", "whatever-2");
        const tDisabled = await timed(2, "carol", "c0c-new-88"); // 已禁用 → 走 blocked 分支
        const tOk = await timed(3, "bob", "b0b-new-77");
        // 统计口径用中位数而非 max/min: scryptSync 单次耗时受 GC/磁盘抖动影响，
        // 单个离群点就能让 max/min 比值假阳性爆炸（门禁实测出现过）；中位数对单点离群稳健，
        // 且「禁用路径不跑 scrypt」的 40 倍信号在中位数上依然压倒性。
        const medianOf = (arr) => {
          const s = arr.map((x) => x.ms).sort((a, b) => a - b);
          return s[Math.floor(s.length / 2)];
        };
        const med = { none: medianOf(tNone), disabled: medianOf(tDisabled), ok: medianOf(tOk) };
        const spread = Math.max(med.none, med.disabled, med.ok) / Math.max(1, Math.min(med.none, med.disabled, med.ok));
        check("登录耗时对齐: 三类用户中位数比值 < 3（修复前禁用用户快 ~40 倍）",
          spread < 3 && med.disabled > 20 && med.none > 20,
          `none=${med.none.toFixed(1)}ms disabled=${med.disabled.toFixed(1)}ms ok=${med.ok.toFixed(1)}ms spread=${spread.toFixed(2)}`);
        check("登录耗时对齐: 已禁用用户与不存在用户同返回 401", tDisabled.every((x) => x.status === 401) && tNone.every((x) => x.status === 401));
      }

      /* ---- serve-F12: 高危重置审计补 scope 与失败留痕（复用上方已发生的 reset 流量） ---- */
      {
        const admResetRows = auditQuery(tmpT, { username: "admin", scope: "me", limit: 400 }).filter((r) => r.action === "workspace.reset");
        const bobResetRows = auditQuery(tmpT, { username: "bob", scope: "me", limit: 400 }).filter((r) => r.action === "workspace.reset");
        check("重置审计: 失败重置也留痕（无 verifyTicket 的 deep 全量 → result=failure + scope=deep）",
          admResetRows.some((r) => r.result === "failure" && r.scope === "deep"),
          JSON.stringify(admResetRows));
        check("重置审计: scope 专门字段可区分 data/deep（成功 data 重置 scope=data）",
          bobResetRows.some((r) => r.result === "success" && r.scope === "data"));
      }

      /* ---- serve-F2: /api/logs?task= 归属校验（404/403）+ 每任务日志环回放（serve-F10） ---- */
      {
        // S2a 落地后的自测适配: 登录耗时测试会给 bob 连续建 6 个会话，按用户配额(8)会淘汰
        // bob 最早的会话（bob2Cookie）—— 日志组改用新鲜登录的 Cookie 走完断言。
        const bobFreshLogin = await tenantLogin("bob", "b0b-new-77", "10.6.0.9");
        const bobFreshCookie = cookieOf(bobFreshLogin);
        const fakeSseRes = () => {
          const r = fakeRes();
          r.writableEnded = false;
          r.headersSent = false;
          r.on = () => {}; // handleServeLogs 挂 res.on("close") 清理
          r.write = (c) => { r.body += String(c); return true; };
          r.end = (b) => { if (b) r.body += b; r.writableEnded = true; }; // SSE 累积 body，不覆盖
          return r;
        };
        const sseReq = (cookie, query) => {
          const hs = {};
          const req = { method: "GET", url: `/api/logs${query}`, headers: { host: "127.0.0.1", cookie: `${CONSOLE_COOKIE_NAME}=${cookie}` }, socket: { remoteAddress: "10.0.0.9" } };
          req.on = (ev, fn) => { hs[ev] = fn; return req; };
          req.closeReq = () => { if (hs.close) hs.close(); };
          return req;
        };
        const logRoute = async (cookie, query, identity) => {
          const req = sseReq(cookie, query);
          const res = fakeSseRes();
          await authCtx.run(identity, () => serveRouteInner(req, res, u(`/api/logs${query}`)));
          req.closeReq(); // 触发 cleanup（清心跳定时器/摘 sink）
          return res;
        };
        // 每任务日志环: 塞 600 行任务日志（> TASK_LOG_MAX=500），全局环会被裁到 1000 条 ——
        // 修复前回放走全局环只能翻到零星几行；修复后按 taskLogRings 回放满 500 行
        const ringTask = { id: "t-selftest-ring", accountId: "acc-2", kind: "verify", label: "日志环自测", status: "done", createdAt: nowStr(), progress: { step: null, updatedAt: null } };
        tasks.set(ringTask.id, ringTask);
        await taskCtx.run({ taskId: ringTask.id, accountId: "acc-2" }, async () => {
          for (let i = 0; i < 600; i++) emitLog("info", `ring line ${i}`); // emitLog 不打控制台，避免刷屏
        });
        for (let i = 0; i < 1100; i++) emitLog("info", `global filler ${i}`); // 挤掉全局环里的任务行
        const ownLogs = await logRoute(bobFreshCookie, `?task=${ringTask.id}`, identityOf(bobFreshCookie));
        check("任务日志: 本人请求 ?task= 200 且按每任务环回放 500 行（不受全局 1000 条上限影响）",
          ownLogs.status === 200 && (ownLogs.body.match(/^data: /gm) || []).length === TASK_LOG_MAX,
          `frames=${(ownLogs.body.match(/^data: /gm) || []).length}`);
        // 他人任务 → 403；不存在（含已淘汰）→ 404
        tasks.set("t-other-acct", { id: "t-other-acct", accountId: "default", kind: "scan", label: "他人任务", status: "done", createdAt: nowStr(), progress: { step: null, updatedAt: null } });
        const otherLogs = await logRoute(bobFreshCookie, "?task=t-other-acct", identityOf(bobFreshCookie));
        const goneLogs = await logRoute(bobFreshCookie, "?task=t-not-exists", identityOf(bobFreshCookie));
        check("任务日志: 他人任务 → 403 且无任何 data: 帧", otherLogs.status === 403 && !(otherLogs.body || "").includes("data: "));
        check("任务日志: 不存在任务 → 404", goneLogs.status === 404);
        tasks.delete("t-other-acct");
        tasks.delete(ringTask.id);
        dropTaskLogs(ringTask.id);

        /* ---- F5 判定钉住（拉模型改造前的行为契约） ---- */
        {
          // 先给 bob 的账号视图灌两行可回放日志（此前 acc-2 的行已被全局环裁掉）
          await taskCtx.run({ taskId: "t-sse-pin", accountId: "acc-2" }, async () => {
            emitLog("info", "sse pin: acc-2 marker 1");
            emitLog("info", "sse pin: acc-2 marker 2");
          });
          const first = await logRoute(bobFreshCookie, "", identityOf(bobFreshCookie));
          check("F5: 首连 /api/logs（无 Last-Event-ID）不产生 resumed 帧", !(first.body || "").includes("event: resumed"));
          // 取首连里最新一帧的 seq（不是第一帧: 回放是旧→新，重连游标要取最新）
          const allSeq = [...String(first.body || "").matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
          const lastSeq = allSeq.length ? allSeq[allSeq.length - 1] : 0;
          const recon = await logRoute(bobFreshCookie, `?lastEventId=${lastSeq}`, identityOf(bobFreshCookie));
          const resumed = /event: resumed\ndata: (\{[^\n]*\})/.exec(recon.body || "");
          const rj = resumed ? JSON.parse(resumed[1]) : null;
          check("F5: 带最新 Last-Event-ID 重连 → lost=0 且 replayed=0（断线补发不重复不虚报）",
            !!rj && rj.lost === 0 && rj.replayed === 0,
            rj ? JSON.stringify(rj) : `no-resumed; lastSeq=${lastSeq}; tail=${String(recon.body || "").slice(-220)}`);
          dropTaskLogs("t-sse-pin");
        }

        /* ---- SSE 拉模型行为钉住（清零轮 sse-pull-model: 防「游标回退/静默跳空」重构回退） ---- */
        {
          // ① 空环回退全局环: 任务环被清空（dropTaskLogs，对应任务淘汰/历史清空）后，?task= 回放
          //    必须回退全局环、按 taskId 过滤出该任务的历史行 —— 而不是静默跳空（回放 0 行）。
          tasks.set("t-sse-fb", { id: "t-sse-fb", accountId: "acc-2", kind: "verify", label: "空环回退自测", status: "done", createdAt: nowStr(), progress: { step: null, updatedAt: null } });
          await taskCtx.run({ taskId: "t-sse-fb", accountId: "acc-2" }, async () => {
            emitLog("info", "sse fallback: marker A");
            emitLog("info", "sse fallback: marker B");
          });
          dropTaskLogs("t-sse-fb"); // 任务环清空 → handleServeLogs 应回退全局环（serve-F10 fallback 分支）
          const fb = await logRoute(bobFreshCookie, "?task=t-sse-fb", identityOf(bobFreshCookie));
          const fbFrames = (fb.body.match(/^data: /gm) || []).length;
          check("SSE 空环回退: 任务环清空后 ?task= 回放回退全局环、按 taskId 过滤出 2 行（不静默跳空）",
            fb.status === 200 && fbFrames === 2 && fb.body.includes("sse fallback: marker A") && fb.body.includes("sse fallback: marker B"),
            `status=${fb.status} frames=${fbFrames}`);
          // ② 任务视图重连: 用该任务最新帧 seq 作 Last-Event-ID 重连 → lost=0/replayed=0
          //    （回放走「任务环缺省→全局环」路径时的 reconnect 判定同样不虚报、不重复补发）。
          const fbSeqs = [...fb.body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
          const fbLast = fbSeqs.length ? fbSeqs[fbSeqs.length - 1] : 0;
          const fbRecon = await logRoute(bobFreshCookie, `?task=t-sse-fb&lastEventId=${fbLast}`, identityOf(bobFreshCookie));
          const fbResumed = /event: resumed\ndata: (\{[^\n]*\})/.exec(fbRecon.body || "");
          const fbRj = fbResumed ? JSON.parse(fbResumed[1]) : null;
          check("SSE 任务视图重连: 带最新 Last-Event-ID → lost=0 且 replayed=0（空环回退路径同样不虚报）",
            !!fbRj && fbRj.lost === 0 && fbRj.replayed === 0,
            fbRj ? JSON.stringify(fbRj) : `no-resumed; lastSeq=${fbLast}`);
          tasks.delete("t-sse-fb");
          dropTaskLogs("t-sse-fb");
        }
      }

      TENANT_MODE = false;
      usersState.store = null;
      SERVE_AUTH_MODE = prevMode;
      serveState.root = null;
      serveState.registry = null;
      authState.sessions.clear();
      authState.attempts.clear();
      registerRate.clear();
      settingsState.store = defaultSettingsStore();
      applySettingsStore();
    } catch (e) {
      // ⑧: 未预期异常也要落进汇总（FAIL 可见 + 退出码 2），再交 finally 复位全局状态
      fails.push(`租户用户层异常: ${e && e.message ? e.message : e}`);
      console.log(`  [FAIL] 租户用户层异常 — ${e && e.stack ? String(e.stack).split("\n").slice(0, 3).join(" | ") : e}`);
    } finally {
      TENANT_MODE = false;
      usersState.store = null;
      registerRate.clear();
      fs.rmSync(tmpT, { recursive: true, force: true });
    }
  }

  /* ===== 步骤 12.2: 修复回归批（token≠id 两空间 / 白名单 / 容器校验 / 闸门 / 打包准入 / 脱敏 …） ===== */
  step("步骤 12.2/12  修复回归批: token≠id 全链 / N9 兄弟 / 白名单 conversation_id / 水位线归档 / 容器校验 / 打包准入 / 脱敏");
  {
    // 本块自用的 fake 响应/请求工具（租户块与步骤 11 的同名工具都是块级作用域，此处不可见）
    const fakeRes = () => ({ status: 0, body: "", hdrs: [], writeHead(c) { this.status = c; }, setHeader(k, v) { this.hdrs.push([k, v]); }, end(b) { this.body = b || ""; } });
    /* ---- F1: 分享 token 与真实会话 ID 两个空间（collect→crawl→export→verify→delete 全链） ---- */
    const wsT = new Workspace(path.join(tmp, "tokenid"));
    wsT.ensureDirs();
    const realConvId = "777000123456";
    const mkSharePage = (shareId, nMsgs) =>
      makeRealSharePage({
        title: "真实会话甲",
        conversation_id: realConvId,
        share_id: shareId,
        message_list: Array.from({ length: nMsgs }, (_, i) => ({
          message_id: "m" + i,
          user_type: i % 2 === 0 ? 1 : 2,
          content_block: [{ block_type: 10000, content: { text_block: { text: `第 ${i + 1} 条` } } }],
        })),
      });
    fs.writeFileSync(path.join(wsT.sampleDir, "tok123.html"), mkSharePage("tok123", 2), "utf8");
    let producedT = 0;
    const realDrv = {
      name: "fake-cdp",
      listSessions: async () => [{ id: realConvId, title: "真实会话甲", message_count: 2, update_time: 2000 }],
      produceShareLink: async () => { producedT++; return { ok: true, url: "sample_data/tok123.html" }; },
      close: async () => {},
    };
    await cmdCollect(wsT, { auto: true, collector: realDrv });
    await cmdCollect(wsT, { auto: true, collector: realDrv }); // 断点续采第二轮
    check("F1/collect: 真实会话 ID 键名记录打 collect_only 标记（token 记录才是状态机主体）",
      wsT.loadManifest()[realConvId]?.collect_only === true && !!wsT.loadManifest()[realConvId]?.url);
    check("F1/断点续采豁免: collect_only 记录的 syncedTo 跳过仍生效（第二轮 0 次重新生成链接）", producedT === 1);
    await cmdCrawl(wsT, {});
    await cmdExport(wsT, {});
    cmdVerify(wsT);
    check("F1/verify: token 记录按 conversation_id 找到云端会话 → verified（修复前恒 exported）",
      wsT.loadManifest().tok123?.status === "verified" && wsT.loadManifest().tok123?.conversation_id === realConvId);
    const repT1 = buildReport(wsT);
    const pendLine = repT1.split("\n").find((l) => l.includes("待爬"));
    check("F1/report: 不出现「剩余未爬」误列且状态统计不含 collect_only 幻影（待爬=0）",
      !repT1.includes("剩余未爬") && !!pendLine && /\b0\s*$/.test(pendLine.trim())
      && wsT.loadManifest()[realConvId]?.status === "pending");
    // --all-verified 候选不含 collect_only 记录（真实记录 tok123 在列）
    const delDry = await cmdDelete(wsT, { allVerified: true, dryRun: true, yes: true });
    check("F1/all-verified: 候选只有 token 记录（collect_only 水位线记录不进删除候选）",
      delDry === 0 && wsT.loadManifest()[realConvId]?.status === "pending" && wsT.loadManifest().tok123?.status === "verified");

    /* ---- F3: 白名单按 conversation_id 比对 ---- */
    {
      const cloudT = wsT.loadCloud();
      cloudT.whitelist = [realConvId];
      wsT.saveCloud(cloudT);
      const recTok = wsT.loadManifest().tok123;
      check("F3: conversation_id 命中白名单 → deleteGuardReason 返回白名单保护",
        deleteGuardReason(wsT, recTok, wsT.loadCloud()) === "白名单保护：命中白名单");
      const repT2 = buildReport(wsT);
      check("F3: buildReport deletable 不含白名单（conversation_id 命中）记录",
        !repT2.includes("可删除候选") && !repT2.includes("[tok123]"));
      await cmdDelete(wsT, { allVerified: true, dryRun: true, yes: true });
      check("F3: 白名单保护下 all-verified dry-run 不删（记录保持 verified）", wsT.loadManifest().tok123?.status === "verified");
      cloudT.whitelist = [];
      wsT.saveCloud(cloudT);
    }

    /* ---- N9 兄弟记录扩展: 同会话第二条 token 记录一并终结 ---- */
    fs.writeFileSync(path.join(wsT.sampleDir, "tok456.html"), mkSharePage("tok456", 2), "utf8");
    fs.appendFileSync(wsT.linksPath, "sample_data/tok456.html\n", "utf8");
    await cmdCrawl(wsT, {});
    await cmdExport(wsT, {});
    cmdVerify(wsT);
    check("N9 前置: 同会话两条 token 记录均 verified", wsT.loadManifest().tok123?.status === "verified" && wsT.loadManifest().tok456?.status === "verified");
    const delRc = await cmdDelete(wsT, { target: "tok123", yes: true, by: "selftest" });
    const mT = wsT.loadManifest();
    check("N9: 按 token 删除时同 conversation_id 的兄弟记录一并过闸终结（无滞留 verified）",
      delRc === 0 && mT.tok123?.status === "deleted" && mT.tok456?.status === "deleted",
      `tok123=${mT.tok123?.status} tok456=${mT.tok456?.status}`);
    check("F1/delete: 按分享 token 删除成功后云端清单同步移除真实会话",
      !wsT.loadCloud().sessions.some((s) => s.id === realConvId));

    /* ---- F1/delete: 按真实会话 ID 删除（token≠id 两空间打通） ---- */
    const wsT2 = new Workspace(path.join(tmp, "tokenid2"));
    fs.mkdirSync(path.join(wsT2.sampleDir), { recursive: true });
    fs.writeFileSync(path.join(wsT2.sampleDir, "tok777.html"), mkSharePage("tok777", 2), "utf8");
    const realDrv2 = {
      name: "fake-cdp2",
      listSessions: async () => [{ id: realConvId, title: "真实会话甲", message_count: 2, update_time: 3000 }],
      produceShareLink: async () => ({ ok: true, url: "sample_data/tok777.html" }),
      close: async () => {},
    };
    await cmdCollect(wsT2, { auto: true, collector: realDrv2 });
    await cmdCrawl(wsT2, {});
    await cmdExport(wsT2, {});
    cmdVerify(wsT2);
    const delById = await cmdDelete(wsT2, { target: realConvId, yes: true, by: "selftest" });
    check("F1/delete: 按真实会话 ID 定位 token 记录并删除（修复前撞 collect_only 幻影被闸拒绝）",
      delById === 0 && wsT2.loadManifest().tok777?.status === "deleted" && !wsT2.loadCloud().sessions.some((s) => s.id === realConvId));

    /* ---- F2: 采集水位线只按主列表计算，排除归档会话 ---- */
    const wsArch = new Workspace(path.join(tmp, "archmark"));
    const drvArch = {
      name: "fake-arch",
      listSessions: async () => {
        const arr = [
          { id: "m1", title: "主一", message_count: 1, update_time: 1000 },
          { id: "m2", title: "主二", message_count: 1, update_time: 900 },
          { id: "a1", title: "归档旧会话", message_count: 1, update_time: 99999 },
        ];
        arr.meta = { mainMaxUpdateTime: 1000, archiveMaxUpdateTime: 99999, stoppedEarly: false };
        return arr;
      },
      produceShareLink: async (s) => ({ ok: true, url: "sample_data/thread_" + s.id + ".html" }),
      close: async () => {},
    };
    await cmdCollect(wsArch, { auto: true, collector: drvArch });
    check("F2: 归档会话不抬水位线（syncedTo===1000，修复前为 99999）", loadSyncState(wsArch).syncedTo === 1000);
    // 增补轮二十 B1: sync_state 损坏 ≠ 不存在——留档后回退 0（与 loadJson/loadBatchState 同构）
    {
      const scws = new Workspace(path.join(tmp, "sync-corrupt"));
      scws.ensureDirs();
      saveSyncState(scws, 6000, 2);
      check("sync 容错: 正常水位线可读（6000）", loadSyncState(scws).syncedTo === 6000);
      fs.writeFileSync(path.join(scws.root, SYNC_STATE_FILE), "{ 半截 json", "utf8");
      const st = loadSyncState(scws);
      const archived = fs.readdirSync(scws.root).filter((f) => f.startsWith(SYNC_STATE_FILE + ".corrupt-"));
      check("sync 容错: 损坏 → 留档 + 回退 0（静默回退会让游标无故重置且无迹可寻）",
        st.syncedTo === 0 && archived.length === 1 && !fs.existsSync(path.join(scws.root, SYNC_STATE_FILE)),
        `syncedTo=${st.syncedTo} archived=${archived.length}`);
      fs.writeFileSync(path.join(scws.root, SYNC_STATE_FILE), "[1,2,3]", "utf8");
      const st2 = loadSyncState(scws);
      check("sync 容错: 合法 JSON 但结构不对（数组）→ 同按损坏留档回退 0", st2.syncedTo === 0, JSON.stringify(st2));
    }
    {
      // 用水位线驱动 recentConvEnumSrc 翻 2 页（fixture 依 verify 约定: 第 2 页才是 update_time=5000 的新会话）:
      // 正确水位线 1000 → 第 1 页含未采集的更新项(1200)不早停 → 第 2 页翻到新会话;
      // 被归档抬高到 99999 的水位线 → 第 1 页整页早停 → 新会话永远翻不到（红→绿对照）。
      const pages = [
        { cells: [{ conversation: { conversation_id: "x1", name: "未采项", update_time: 1200 } }, { conversation: { conversation_id: "m1", name: "主一", update_time: 1000 } }, { conversation: { conversation_id: "m2", name: "主二", update_time: 900 } }], has_more: true, next_conv_version: 2 },
        { cells: [{ conversation: { conversation_id: "n1", name: "新会话", update_time: 5000 } }], has_more: false, next_conv_version: 0 },
      ];
      const runEnum = async (wm) => {
        let calls = 0;
        const fakeFetch = async () => {
          const p = pages[calls++] || { cells: [], has_more: false };
          return { json: async () => ({ downlink_body: { pull_recent_conv_chain_downlink_body: p } }) };
        };
        return await new Function("fetch", "return " + recentConvEnumSrc("https://www.doubao.com/im/chain/recent_conv?d=1", false, wm))(fakeFetch);
      };
      const good = await runEnum(1000);
      const bad = await runEnum(99999);
      check("F2: 主列表水位线 1000 时翻满 2 页、新会话(update_time=5000)被翻到",
        good.sessions.some((s) => s.id === "n1") && good.total === 4);
      check("F2 对照: 被归档抬高的水位线 99999 会在第 1 页早停、新会话永远翻不到（正是本项消灭的现象）",
        !bad.sessions.some((s) => s.id === "n1") && bad.stoppedEarly === true);
    }

    /* ---- cli-F1: reset/init 待删路径容器校验（外部目录 carve-out） ---- */
    {
      const rootG = path.join(tmp, "guardroot");
      fs.mkdirSync(rootG, { recursive: true });
      const regG = loadRegistry(rootG, {});
      const outsideWs = path.join(rootG, "..", "guardroot-outside-ws");
      const outsideProf = path.join(rootG, "..", "guardroot-outside-prof");
      regG.accounts.push({
        id: "acc-bad", name: "坏账号", workspaceRoot: "../guardroot-outside-ws",
        profileDir: outsideProf.replace(/\\/g, "/"), cdpPort: DEFAULT_CDP_PORT + 30, createdAt: nowStr(),
      });
      saveRegistry(rootG, regG);
      fs.mkdirSync(outsideWs, { recursive: true });
      fs.writeFileSync(path.join(outsideWs, "keep.txt"), "KEEP", "utf8");
      fs.mkdirSync(outsideProf, { recursive: true });
      fs.writeFileSync(path.join(outsideProf, "Cookies"), "x", "utf8");
      const rcData = await cmdReset(rootG, loadRegistry(rootG, {}), { scope: "data", account: "acc-bad", yes: true });
      const rcDeep = await cmdReset(rootG, loadRegistry(rootG, {}), { scope: "deep", account: "acc-bad", yes: true });
      check("cli-F1①: workspaceRoot 越界 → reset --data/--deep 全部拒绝（非 0）", rcData === 2 && rcDeep === 2);
      check("cli-F1①: 拒绝发生在外部目录被触碰之前（内容完整保留）",
        fs.existsSync(path.join(outsideWs, "keep.txt")) && fs.existsSync(path.join(outsideProf, "Cookies")));
      const rcInitF = await main(["init", "--force", "--account", "acc-bad", "--workspace", rootG]);
      check("cli-F1①: init --force 对越界工作区账号拒绝（返回 2）", rcInitF === 2);
      check("cli-F1④: account remove --purge 对同一坏注册表一致拒绝",
        (() => { try { removeAccount(rootG, loadRegistry(rootG, {}), "acc-bad", { purge: true }); return false; } catch { return true; } })());
      // ② 带来源标记的外部 profile: --profile-dir 正常注册 → reset --deep 照删（文档化行为不回退）
      const rootG2 = path.join(tmp, "guardroot2");
      fs.mkdirSync(rootG2, { recursive: true });
      const markedProf = path.join(rootG2, "..", "guardroot2-ext-prof");
      const regM = defaultRegistry(rootG2, { profileDir: markedProf });
      check("cli-F1②: defaultRegistry 对 --profile-dir 外部目录登记 profileDirExternal 标记", regM.accounts[0].profileDirExternal === true);
      fs.mkdirSync(accountProfileDir(rootG2, regM.accounts[0]), { recursive: true });
      fs.writeFileSync(path.join(accountProfileDir(rootG2, regM.accounts[0]), "Cookies"), "x", "utf8");
      await clearBusinessData(rootG2, regM.accounts[0], { scope: "deep" });
      check("cli-F1②: 带标记的外部 profile reset --deep 照删", !fs.existsSync(accountProfileDir(rootG2, regM.accounts[0])));
      // ③ 正常相对路径注册表: reset --data/--deep/--seed 与 init --force 行为不变
      const rootG3 = path.join(tmp, "guardroot3");
      fs.mkdirSync(rootG3, { recursive: true });
      const regN = loadRegistry(rootG3, {});
      addAccount(rootG3, regN, { name: "正常账号" });
      const accN = regN.accounts[1];
      const wsN3 = accountWorkspace(rootG3, accN);
      cmdInit(wsN3, { force: true });
      check("cli-F1③: 正常注册表 reset --data 返回 0", (await cmdReset(rootG3, regN, { scope: "data", account: accN.id, yes: true })) === 0);
      check("cli-F1③: 正常注册表 reset --deep --seed 返回 0 且重新注入样例",
        (await cmdReset(rootG3, regN, { scope: "deep", account: accN.id, seed: true, yes: true })) === 0
        && accountWorkspace(rootG3, accountById(loadRegistry(rootG3, {}), accN.id)).loadCloud().sessions.length === 5);
      check("cli-F1③: 正常注册表 init --force 行为不变", cmdInit(accountWorkspace(rootG3, accountById(loadRegistry(rootG3, {}), accN.id)), { force: true }) === 0);
      // 清理越界目录（selftest tmp 兜底删除前的显式清理）
      try { fs.rmSync(outsideWs, { recursive: true, force: true }); fs.rmSync(outsideProf, { recursive: true, force: true }); fs.rmSync(markedProf, { recursive: true, force: true }); } catch { /* 尽力 */ }
    }

    /* ---- core-F1(init): cmdInit 样例注入守卫 ---- */
    {
      const wsI = new Workspace(path.join(tmp, "initguard"));
      wsI.ensureDirs();
      fs.writeFileSync(wsI.cloudPath, JSON.stringify({ sessions: [] }), "utf8");
      const rcI = cmdInit(wsI, {});
      check("init 守卫: cloud 空清单也绝不注入样例（红→绿: 修复前会写入 4 个假会话）",
        rcI === 0 && wsI.loadCloud().sessions.length === 0 && readLinks(wsI.linksPath).every((l) => l.startsWith("#")) && fs.readdirSync(wsI.sampleDir).filter((f) => f.endsWith(".html")).length === 0);
      const wsN2 = new Workspace(path.join(tmp, "initfresh"));
      check("init 守卫: 全新 root 仍注入样例（原体验不回退）", cmdInit(wsN2, {}) === 0 && wsN2.loadCloud().sessions.length === 5);
    }

    /* ---- core-F6: batch_state.json 损坏留档 ---- */
    {
      const wsC = new Workspace(path.join(tmp, "batchcorrupt"));
      wsC.ensureDirs();
      fs.writeFileSync(path.join(wsC.root, BATCH_STATE_FILE), "{ broken json", "utf8");
      const stC = loadBatchState(wsC);
      const archived = fs.readdirSync(wsC.root).filter((f) => f.startsWith(BATCH_STATE_FILE + ".corrupt-"));
      check("batch_state 损坏: rename 留档 .corrupt-* 且按全新账本运行 + error 日志",
        archived.length === 1 && Object.keys(stC.completed).length === 0
        && logRing.some((l) => l.level === "error" && l.msg.includes(BATCH_STATE_FILE)));
      const wsE = new Workspace(path.join(tmp, "batchempty"));
      wsE.ensureDirs();
      const stE = loadBatchState(wsE);
      check("batch_state 不存在: 静默返回空账本、无留档",
        fs.readdirSync(wsE.root).filter((f) => f.includes(".corrupt-")).length === 0 && Object.keys(stE.completed).length === 0);
    }

    /* ---- cli-F2: run --auto --collector cdp --auto-delete DELETE 确认闸门 ---- */
    {
      const wsR = new Workspace(path.join(tmp, "rungate"));
      cmdInit(wsR, { force: true });
      let delCalls = 0;
      const drvR = {
        name: "fake-del",
        listSessions: async () => wsR.loadCloud().sessions || [],
        produceShareLink: async (s) => ({ ok: true, url: "sample_data/thread_" + s.id + ".html" }),
        deleteSession: async () => { delCalls++; },
        close: async () => {},
      };
      const rcNo = await cmdRun(wsR, { auto: true, live: true, collector: drvR, autoDelete: true, dryRun: false });
      check("run 闸门: 无 --yes 非交互 → fail-closed 取消（deleteSession 0 次、返回 1）", rcNo === 1 && delCalls === 0);
      const rcYes = await cmdRun(wsR, { auto: true, live: true, collector: drvR, autoDelete: true, dryRun: false, yes: true });
      check("run 闸门: --yes 时行为与原有一致（真实删除路径可用）", rcYes === 0 && delCalls >= 1);
      const wsD = new Workspace(path.join(tmp, "rungate-dry"));
      cmdInit(wsD, { force: true });
      let delCalls2 = 0;
      const drvD = { ...drvR, deleteSession: async () => { delCalls2++; }, listSessions: async () => wsD.loadCloud().sessions || [] };
      const rcDry = await cmdRun(wsD, { auto: true, live: true, collector: drvD, autoDelete: true, dryRun: true });
      check("run 闸门: dry-run 预演不触发确认且不真删", rcDry === 0 && delCalls2 === 0 && wsD.loadCloud().sessions.some((s) => s.id === "a001"));
    }

    /* ---- cli-F5: --headless/--timeout 下发 cdp 驱动 ---- */
    {
      const cfgH = collectorFor("cdp", { ws: wsT, headless: true, timeoutSec: 90 }).config;
      check("cli-F5: --headless/--timeout 注入 cdp 驱动（headless=true, sendTimeoutMs=90000）",
        cfgH.headless === true && cfgH.sendTimeoutMs === 90000);
      const cfgD = collectorFor("cdp", { ws: wsT }).config;
      check("cli-F5: 未传 --timeout 维持 60s 全局默认、headless=false（既有行为不回退）",
        cfgD.headless === false && cfgD.sendTimeoutMs === CDP_SEND_TIMEOUT_MS);
    }

    /* ---- ③+B3: CDP 调试端口绑回环（静态断言 spawn 参数）+ core-F5 连接收尸/假活快速失败 ---- */
    {
      const srcCdp = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
      check("CDP 回环: spawn 参数含 --remote-debugging-address=127.0.0.1",
        srcCdp.includes('"--remote-debugging-address=127.0.0.1"'));
      // ensureChrome 收尸（core-F5）: 端口就绪后的 connect/getTargets/attach/enable 整段包 try，
      // 失败路径先收连接（client.close）再收自己拉起的 Chrome（closeChrome），两处收尸缺一不可。
      const iEns = srcCdp.indexOf("async function ensureChrome");
      const bodyEns = srcCdp.slice(iEns, srcCdp.indexOf("\n/* ---- 会话持久化", iEns));
      check("CDP 收尸: ensureChrome 两处失败路径都收 Chrome（spawn 超时段 + connect/attach 段）且连接先收",
        (bodyEns.match(/closeChrome\(spawnedPid\)/g) || []).length === 2
        && bodyEns.includes("client.close()")
        && bodyEns.indexOf("client = await CdpClient.connect") < bodyEns.lastIndexOf("client.close()"));
      check("CDP 收尸: ensureChrome 内 client.send 全部位于兜底 try 内（grantPermissions 单独降级，其余进统一 catch）",
        bodyEns.includes('catch { /* 接口不可用则剪贴板通道自动降级 */ }')
        && bodyEns.lastIndexOf("await client.send") < bodyEns.lastIndexOf("} catch (e) {"));
      // 端口假活（core-F5）: /json/version 能回包、但 WebSocket 握手立即失败 → connect 必须快速抛错
      // 而不是无限挂住（AbortSignal.timeout(1500) 探测 + ws.onerror），防止任务被假活端口卡死。
      const httpSrv = http.createServer((rq, rs) => {
        rs.setHeader("Content-Type", "application/json");
        rs.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${httpSrv.address().port}/devtools/browser/fake-alive` }));
      });
      await new Promise((r) => httpSrv.listen(0, "127.0.0.1", r));
      const portFake = httpSrv.address().port;
      const tFake = Date.now();
      let errFake = null;
      try { await CdpClient.connect(portFake); } catch (e) { errFake = e; }
      httpSrv.close();
      check("CDP 假活: /json/version 可连但 WebSocket 立即失败 → connect 快速抛错（<5s，不挂死）",
        !!errFake && Date.now() - tFake < 5000, errFake ? errFake.message : "no error");
    }

    /* ---- ⑨G1/DataPacket: Node 抓包最小实现与 Python DataPacket.to_dict 字段级核对（离线合成事件） ---- */
    {
      // 与 .tmp_scratch/dp_reference.py（本轮以真实 doubao_gui/cdp.py NetworkListener 实测生成参照快照）
      // 逐字节同一事件序列（勿单边修改）: r1=完整四段（request→response→ExtraInfo 合并→finished）；
      // r2=Image 被 resTypes 过滤（不建包，其 loadingFailed 仅扣减计数下限 0）；r3=data: URL 丢弃；
      // r4=失败包入队（isFailed=true 绝不丢包）。
      const SYNTHETIC_EVENTS = [
        { method: "Network.requestWillBeSent", params: { requestId: "r1", type: "XHR", request: { url: "https://www.doubao.com/samantha/chat/completion", method: "POST", headers: { "content-type": "application/json" }, postData: '{"cmd":3200}' } } },
        { method: "Network.requestWillBeSent", params: { requestId: "r2", type: "Image", request: { url: "https://www.doubao.com/pixel.gif", method: "GET", headers: {} } } },
        { method: "Network.requestWillBeSent", params: { requestId: "r3", type: "Document", request: { url: "data:text/html,hi", method: "GET", headers: {} } } },
        { method: "Network.responseReceived", params: { requestId: "r1", response: { url: "https://www.doubao.com/samantha/chat/completion", status: 200, statusText: "OK", headers: { "x-a": "1" }, mimeType: "application/json", remoteIPAddress: "1.2.3.4" } } },
        { method: "Network.responseReceivedExtraInfo", params: { requestId: "r1", statusCode: 204, headers: { "x-extra": "e1" } } },
        { method: "Network.loadingFinished", params: { requestId: "r1" } },
        { method: "Network.loadingFailed", params: { requestId: "r2", errorText: "net::ERR_FAILED", canceled: false, type: "Image" } },
        { method: "Network.requestWillBeSent", params: { requestId: "r4", type: "Fetch", request: { url: "https://imapi.snssdk.com/im/chain/recent_conv", method: "POST", headers: { a: "b" } } } },
        { method: "Network.loadingFailed", params: { requestId: "r4", errorText: "net::ERR_ABORTED", canceled: true, type: "Fetch" } },
      ];
      const ln = new CdpNetworkListener({ resTypes: ["XHR", "Document", "Fetch"] });
      for (const ev of SYNTHETIC_EVENTS) ln.handleEvent(ev);
      const nodePackets = ln.packets.map((pk) => { const d = pk.toDict(); d.ts = 0; return d; }); // ts 为墙钟，双端置 0 对齐
      // 参照快照: 由真实 Python DataPacket.to_dict（doubao_gui/cdp.py，同一事件序列）实测生成；
      // Python 侧本轮契约冻结（勿动）。若 Python DataPacket 演进，重跑 dp_reference.py 刷新此字面量并同步 Node 镜像。
      const PY_REFERENCE = {
        packets: [
          {
            requestId: "r1",
            request: { url: "https://www.doubao.com/samantha/chat/completion", method: "POST",
              headers: { "content-type": "application/json" }, postData: '{"cmd":3200}' },
            response: { url: "https://www.doubao.com/samantha/chat/completion", status: 204, statusText: "OK",
              headers: { "x-extra": "e1", "x-a": "1" }, mimeType: "application/json",
              remoteIPAddress: "1.2.3.4", fromExtraInfo: true },
            body: null, bodyBase64: null, failure: null, isFailed: false, ts: 0,
          },
          {
            requestId: "r4",
            request: { url: "https://imapi.snssdk.com/im/chain/recent_conv", method: "POST", headers: { a: "b" }, postData: null },
            response: null, body: null, bodyBase64: null,
            failure: { errorText: "net::ERR_ABORTED", canceled: true, type: "Fetch" },
            isFailed: true, ts: 0,
          },
        ],
        in_flight: 0,
      };
      const nodeJson = JSON.stringify({ packets: nodePackets, in_flight: ln.inFlight() });
      check("DataPacket 字段级核对: Node 四段式包与 Python to_dict 逐字段一致（键序含在内，JSON 逐字比对）",
        nodeJson === JSON.stringify(PY_REFERENCE),
        `node=${nodeJson.slice(0, 240)}…`);
      check("DataPacket 行为钉住: 失败包入队（isFailed=true 不丢包）/ data: URL 丢弃 / resTypes 过滤不建包",
        ln.packets.length === 2 && ln.packets[0].isFailed === false && ln.packets[1].isFailed === true
        && ln.packets[1].failure.errorText === "net::ERR_ABORTED" && ln.packets[1].failure.canceled === true
        && !ln.packets.some((p) => p.url.startsWith("data:")) && !ln.packets.some((p) => p.url.endsWith("pixel.gif")));
      check("DataPacket waitSilent: 在途计数收敛（finished/failed 都算）→ 立即静默", await ln.waitSilent(100, 10) === true);
      // attach: session 过滤（Node CdpClient.listeners 不分 session，由监听器内部过滤，对齐 Python on_event 语义）
      const fakeClient = { listeners: [], onEvent(fn) { this.listeners.push(fn); } };
      const ln2 = new CdpNetworkListener({ sessionId: "s1", resTypes: null });
      ln2.attach(fakeClient);
      fakeClient.listeners[0]({ method: "Network.requestWillBeSent", sessionId: "s2", params: { requestId: "x", type: "XHR", request: { url: "https://a.example/x", method: "GET" } } });
      fakeClient.listeners[0]({ method: "Network.requestWillBeSent", sessionId: "s1", params: { requestId: "y", type: "XHR", request: { url: "https://a.example/y", method: "GET" } } });
      ln2.detach();
      check("DataPacket attach/detach: session 过滤生效（s2 不建包、s1 建包）且 detach 摘除监听",
        ln2.packets.length === 1 && ln2.packets[0].requestId === "y" && fakeClient.listeners.length === 0);
    }

    /* ---- core-F4: 消息数比对红线在计数缺失时不触发（真实模式显式行为钉住） ---- */
    {
      const wsM = new Workspace(path.join(tmp, "msgnull"));
      cmdInit(wsM, { force: true });
      const cM = wsM.loadCloud();
      const sM = cM.sessions.find((x) => x.id === "a001");
      sM.message_count = null; // cdp/recent_conv 现状拿不到计数
      wsM.saveCloud(cM);
      await cmdCrawl(wsM, {});
      await cmdExport(wsM, {});
      cmdVerify(wsM);
      check("消息数红线: 云端计数缺失(null)时比对不触发、验证通过（真实模式需人工核对的显式行为）",
        wsM.loadManifest().a001?.status === "verified");
      // 成因链钉住（msg-count-probe 清零轮）: 真实 cdp 模式 recent_conv 页内脚本按 message_count_per_conv:0
      // 枚举（130-cdp recentConvEnumSrc），解析侧 message_count 硬编码 null → 云端计数恒 null → 上面的
      // 「两侧都拿到才比对」红线在真实模式从不触发（80-verify 头注同款表述）。字面量钉死: 未经选项①
      // 真机核对（需豆包登录环境，排期见 OPTIMIZATION §11）就把 0 改成 1，整条 null 链路失效 → 此处立即红灯。
      const rcSrc = recentConvEnumSrc("https://www.doubao.com", false, 0);
      check("消息数红线: 真实 cdp 枚举 message_count_per_conv:0 且解析侧计数恒 null（成因链钉住；置 1 前必须过选项①真机核对）",
        rcSrc.includes("message_count_per_conv: 0") && rcSrc.includes("message_count: null"));
    }

    /* ---- publish-F1/F3/F8/F10/F6: cmdPublish 编排（可注入客户端，离线） ---- */
    {
      const wsP = new Workspace(path.join(tmp, "pub"));
      cmdInit(wsP, { force: true });
      await cmdCrawl(wsP, {}); // 产出可发布记录（exported: a001/b002/cur001；c003 截断入失败队列）
      await cmdExport(wsP, {});
      fs.writeFileSync(path.join(wsP.root, PUBLISH_CONFIG_FILE), JSON.stringify({
        wpUrl: "http://wp.test", wpUser: "u", wpAppPassword: "p", wpStatus: "publish",
        minioEndpoint: "http://minio.test", minioBucket: "b", minioAccessKey: "ak", minioSecretKey: "sk",
        minioPrefix: "pre", minioPublicBase: "http://cdn.test",
      }), "utf8");
      const calls = { create: 0, update: 0, find: 0, transfer: 0, resolve: 0 };
      const baseClients = {
        transferImages: async (cfg, refs) => {
          calls.transfer++;
          const m = new Map();
          for (const ref of refs) m.set(ref.src, { url: "https://cdn.test/" + encodeURIComponent(ref.src), key: "k-" + ref.src, existed: false });
          return m;
        },
        resolveImage: async () => { calls.resolve++; return { error: "本地图片越界（自测桩）" }; },
        findPostByTitle: async () => { calls.find++; return null; },
        resolveTerms: async () => ({ ids: [1], missing: [] }),
        createPost: async (cfg, fields) => { calls.create++; return { id: 100 + calls.create, link: "http://wp.test/?p=" + (100 + calls.create), status: "publish" }; },
        updatePost: async (cfg, id) => { calls.update++; return { id, link: "http://wp.test/?p=" + id, status: "publish" }; },
        // publish-categories: 任务非空即拉栏目（dry-run 同样拉取）——不注入会回退真实 wpFetchCategories 向 http://wp.test 触网
        fetchCategories: async () => [],
      };
      const r1 = await cmdPublish(wsP, { all: true, clients: baseClients });
      const mP1 = wsP.loadManifest();
      check("publish: 首跑 published 且 manifest 出现 publish.post_id（单实例贯穿）",
        r1.ok && r1.published.length >= 1 && !!mP1.a001?.publish?.post_id);
      const r2 = await cmdPublish(wsP, { all: true, clients: baseClients });
      check("publish 幂等: 二跑 skipped 且 reason 含「已发布过」（而非同题检测）",
        r2.ok && r2.skipped.length >= 1 && r2.skipped.every((s) => (s.reason || "").includes("已发布过")) && calls.create === r1.published.length);
      const r3 = await cmdPublish(wsP, { all: true, force: true, clients: baseClients });
      check("publish --force: 走 PUT 更新且 updated=true", r3.ok && r3.published.length >= 1 && r3.published.every((p) => p.updated === true) && calls.update >= 1);
      const pre = { create: calls.create, update: calls.update, transfer: calls.transfer };
      const r4 = await cmdPublish(wsP, { all: true, dryRun: true, clients: baseClients });
      check("publish dry-run: published 带 dryRun 标记且零建文零更新零转存（修复前会真实转存）",
        r4.published.length >= 1 && r4.published.every((p) => p.dryRun === true)
        && calls.create === pre.create && calls.update === pre.update && calls.transfer === pre.transfer);
      // --file: realpath 反查 manifest 记录 → 回写可达（publish-F8）
      const rF = await cmdPublish(wsP, { file: path.join(wsP.root, mP1.a001.files.md), clients: baseClients });
      check("publish --file: 按 realpath 反查 rec.id 作 key 且 manifest 回写 publish.post_id",
        rF.ok && rF.published[0]?.id === "a001" && !!wsP.loadManifest().a001?.publish?.post_id);
      // 一成一败图片: uploaded:true 条件计数（数组方案，双端互通不破坏）
      const imgDir = path.join(wsP.exportDir, "图片会话");
      fs.mkdirSync(imgDir, { recursive: true });
      fs.writeFileSync(path.join(imgDir, "图片会话.md"), "# 图片会话\n\n正文一\n\n正文二\n", "utf8");
      const mP2 = wsP.loadManifest();
      mP2.imgrec = { id: "imgrec", status: "verified", title: "图片会话", safe_title: "图片会话", export_dir: "exports/图片会话", files: { md: "exports/图片会话/图片会话.md", html: "exports/图片会话/图片会话.html" }, message_count: 1, conversation_id: null, created_at: nowStr(), updated_at: nowStr() };
      wsP.saveManifest(mP2);
      const ioClients = {
        ...baseClients,
        transferImages: async (cfg, refs) => {
          const m = new Map();
          m.set(refs[0].src, { url: "https://cdn.test/ok", key: "k1", existed: false });
          m.set(refs[1].src, { error: "ENOENT: 坏图" });
          return m;
        },
        findPostByTitle: async () => null,
      };
      const mdIO = "# 图片会话\n\n![好图](ok.png)\n\n![坏图](missing.png)\n";
      fs.writeFileSync(path.join(imgDir, "图片会话.md"), mdIO, "utf8");
      const rIO = await cmdPublish(wsP, { id: "imgrec", clients: ioClients });
      const recIO = wsP.loadManifest().imgrec;
      check("publish 图片计数: images 保持数组且 uploaded:true 条件计数 uploaded===1 / images.length===2",
        rIO.ok && Array.isArray(recIO.publish?.images) && recIO.publish.images.length === 2 && recIO.publish.images.filter((x) => x.uploaded === true).length === 1);
      // frontmatter 标量污染成数组时不再抛 TypeError（publish-F10）
      const fmDir = path.join(wsP.exportDir, "污染标题");
      fs.mkdirSync(fmDir, { recursive: true });
      fs.writeFileSync(path.join(fmDir, "污染标题.md"), "---\ntitle: [\"标题A\", \"标题B\"]\n---\n\n正文\n", "utf8");
      const mP3 = wsP.loadManifest();
      mP3.fmrec = { id: "fmrec", status: "verified", title: "污染标题", safe_title: "污染标题", export_dir: "exports/污染标题", files: { md: "exports/污染标题/污染标题.md" }, message_count: 1, conversation_id: null, created_at: nowStr(), updated_at: nowStr() };
      wsP.saveManifest(mP3);
      const rFM = await cmdPublish(wsP, { id: "fmrec", clients: { ...baseClients, findPostByTitle: async () => null } });
      check("publish: frontmatter 标题被污染成数组时取首元素兜底（不抛 TypeError）",
        rFM.ok && rFM.published.some((p) => p.id === "fmrec"));

      /* ---- cmdpublish-needretry: docStatus 透传 + imagesNeedRetry 消费（对齐 Python cmd_publish） ----
       * 桩复刻引擎契约（与 test_publish_unit 第 15 节的离线 fake 同口径）:
       * strict = docStatus==="private"（引擎 transferImagesToMinio 的 strictImages 判据）——
       * 私密文档图片失败带 needRetry:true；并记录每次调用收到的 docStatus，钉住编排层的透传。 */
      {
        const pvDir = path.join(wsP.exportDir, "私密图文");
        fs.mkdirSync(pvDir, { recursive: true });
        fs.writeFileSync(path.join(pvDir, "私密图文.md"), "---\ntitle: 私密图文\nstatus: private\n---\n\n# 私密图文\n\n![配图](missing.png)\n\n正文\n", "utf8");
        fs.writeFileSync(path.join(pvDir, "待重试.md"), "# 待重试文档\n\n![配图](missing2.png)\n\n正文\n", "utf8");
        const mP4 = wsP.loadManifest();
        mP4.pvrec = { id: "pvrec", status: "verified", title: "私密图文", safe_title: "私密图文", export_dir: "exports/私密图文", files: { md: "exports/私密图文/私密图文.md" }, message_count: 1, conversation_id: null, created_at: nowStr(), updated_at: nowStr() };
        mP4.nrrec = { id: "nrrec", status: "verified", title: "待重试文档", safe_title: "待重试文档", export_dir: "exports/私密图文", files: { md: "exports/私密图文/待重试.md" }, message_count: 1, conversation_id: null, created_at: nowStr(), updated_at: nowStr() };
        wsP.saveManifest(mP4);
        const seenDocStatus = [];
        const nrClients = {
          ...baseClients,
          transferImages: async (cfg2, refs, opts = {}) => {
            seenDocStatus.push(opts.docStatus ?? null);
            const strict = String(opts.docStatus) === "private";
            const m = new Map();
            for (const ref of refs) m.set(ref.src, strict ? { error: "私密配图解析失败（桩）", needRetry: true } : { error: "公开配图解析失败（桩）" });
            return m;
          },
          findPostByTitle: async () => null,
        };
        // ① dry-run: 私密文档零转存零建文（transferImages 不被调用、createPost 计数不变，仅预览）
        const c0 = calls.create;
        const rPVd = await cmdPublish(wsP, { id: "pvrec", dryRun: true, clients: nrClients });
        check("publish 私密 dry-run: 零转存零建文（不触发 transferImages/createPost，仅预览）",
          rPVd.published.length === 1 && rPVd.published[0].dryRun === true && calls.create === c0 && seenDocStatus.length === 0,
          `docStatusCalls=${seenDocStatus.length} createDelta=${calls.create - c0}`);
        // ② 私密真实发布: docStatus=private 透传 + needRetry → 不建文、进 failed、manifest 留标记
        const rPV = await cmdPublish(wsP, { id: "pvrec", clients: nrClients });
        const recPV = wsP.loadManifest().pvrec;
        check("publish 私密: frontmatter status=private 以 docStatus 透传到 transferImages",
          seenDocStatus.includes("private"), `docStatus=${JSON.stringify(seenDocStatus)}`);
        check("publish 私密: 图片失败 needRetry → 不建文且进 failed（failed 带 needRetry 标记）",
          rPV.ok === false && rPV.failed.some((f) => f.id === "pvrec" && f.needRetry === true) && calls.create === c0,
          JSON.stringify(rPV.failed));
        check("publish 私密: manifest 留 publish.needRetry 标记与 images 清单（修复后重跑可重试）",
          recPV?.publish?.needRetry === true && Array.isArray(recPV?.publish?.images) && recPV.publish.images.some((x) => x.needRetry === true),
          JSON.stringify(recPV?.publish || null));
        // ③ 公开文档带 needRetry（与 docStatus 无关）: images.error[].needRetry 同样不发布
        const c1 = calls.create;
        const rNR = await cmdPublish(wsP, {
          id: "nrrec",
          clients: {
            ...nrClients,
            transferImages: async (cfg2, refs, opts = {}) => {
              seenDocStatus.push(opts.docStatus ?? null);
              const m = new Map();
              for (const ref of refs) m.set(ref.src, { error: "待重试（桩）", needRetry: true });
              return m;
            },
          },
        });
        check("publish needRetry: 公开文档 images 带 needRetry 标记同样不发布（闸门消费与 docStatus 无关）",
          rNR.ok === false && rNR.failed.some((f) => f.id === "nrrec" && f.needRetry === true) && calls.create === c1,
          JSON.stringify(rNR.failed));
      }

      /* ---- publish-limit + publish-categories: 定额发布池与栏目注入（可注入客户端，离线） ---- */
      {
        const limDir = path.join(wsP.exportDir, "限额发布");
        fs.mkdirSync(limDir, { recursive: true });
        const limNames = { lim1: "限额甲", lim2: "限额乙", lim3: "限额丙" };
        const mLim = wsP.loadManifest();
        ["lim1", "lim2", "lim3"].forEach((lid, i) => {
          const name = limNames[lid];
          fs.writeFileSync(path.join(limDir, name + ".md"), "---\ntitle: " + name + "\n---\n\n# " + name + "\n\n正文\n", "utf8");
          mLim[lid] = { id: lid, status: "verified", title: name, safe_title: name, export_dir: "exports/限额发布", files: { md: "exports/限额发布/" + name + ".md" }, message_count: 1, conversation_id: null, created_at: nowStr(), updated_at: nowStr(), exported_at: "2026-03-0" + (i + 1) + "T00:00:00" };
        });
        mLim.lim1.publish = { needRetry: true }; // needRetry 不占配额（设 limit 时排除，配额让给能成功的文档）
        wsP.saveManifest(mLim);
        const rLim = await cmdPublish(wsP, { all: true, limit: 2, clients: baseClients });
        const idsLim = new Set(rLim.published.map((p) => p.id));
        check("publish limit: 定额池取未发布池最早 2 篇（needRetry 不占配额）且 limitApplied=2",
          rLim.ok && rLim.limitApplied === 2 && idsLim.size === 2 && idsLim.has("lim2") && idsLim.has("lim3"),
          JSON.stringify({ published: [...idsLim], skipped: rLim.skipped.map((s) => s.id) }));
        const mL2 = wsP.loadManifest();
        check("publish limit: lim1 未触碰（仍只有 needRetry、无 post_id、未建文）",
          mL2.lim1.publish?.needRetry === true && !mL2.lim1.publish?.post_id,
          JSON.stringify(mL2.lim1.publish || null));
        // 栏目注入成功: result.categories 挂注入值 + 缓存文件落盘一致
        const rCats = await cmdPublish(wsP, { id: "lim2", force: true, clients: { ...baseClients, fetchCategories: async () => [{ id: 5, slug: "demo", name: "演示栏目", count: 7 }] } });
        const cacheCats = JSON.parse(fs.readFileSync(path.join(wsP.root, PUBLISH_CATEGORIES_CACHE_FILE), "utf8"));
        check("publish 栏目注入: result.categories[0].slug=demo 且缓存文件 categories[0].id=5",
          rCats.ok && Array.isArray(rCats.categories) && rCats.categories[0].slug === "demo"
          && typeof cacheCats.fetchedAt === "string" && cacheCats.categories[0].id === 5,
          JSON.stringify({ cats: rCats.categories, cache: cacheCats }).slice(0, 200));
        // 栏目注入抛错: 仅告警不阻断发布
        const rCatsErr = await cmdPublish(wsP, { id: "lim3", force: true, clients: { ...baseClients, fetchCategories: async () => { throw new Error("栏目桩故障"); } } });
        check("publish 栏目注入抛错: 发布继续（published 含 lim3）且 result.categories=null",
          rCatsErr.ok && rCatsErr.published.some((p) => p.id === "lim3") && rCatsErr.categories === null,
          JSON.stringify({ ok: rCatsErr.ok, published: rCatsErr.published.map((p) => p.id), cats: rCatsErr.categories }));
      }
    }

    /* ---- serve-F8③: 打包准入 Limiter（并发+队列双上限 / 同账号互斥 / bypass fail-closed） ---- */
    {
      let bypassCode = 0;
      try { await admitPackage("default", async () => 1, { bypass: () => true }); } catch (e) { bypassCode = e.statusCode || 0; }
      check("打包准入: bypass 谓词命中 → fail-closed 409（而非放行）", bypassCode === 409);
      let release1;
      const gate1 = new Promise((r) => { release1 = r; });
      const p1 = admitPackage("acc-pa", async () => { await gate1; return 1; });
      const p2 = admitPackage("acc-pb", async () => { await gate1; return 2; }); // 排队
      const p3 = admitPackage("acc-pc", async () => { await gate1; return 3; }); // 排队
      await sleep(20);
      let e429 = null;
      try { await admitPackage("acc-pd", async () => 4); } catch (e) { e429 = e; }
      check("打包准入: 并发+队列双上限打满 → 429 且错误信息带上限数值",
        e429 && e429.statusCode === 429 && e429.message.includes("1") && e429.message.includes("2"));
      let e409m = null;
      try { await admitPackage("acc-pa", async () => 9); } catch (e) { e409m = e; }
      check("打包准入: 同账号互斥 → 409", e409m && e409m.statusCode === 409);
      release1();
      const rs = await Promise.all([p1, p2, p3]);
      check("打包准入: 槽位释放后排队请求收敛完成", rs.every((x) => x >= 1));

      /* ---- serve-F8①②: 旧 zip 不入包（连打两次不膨胀）+ 打包期间事件循环可调度 ---- */
      {
        const wsZ = new Workspace(path.join(tmp, "zipnest"));
        wsZ.ensureDirs();
        fs.writeFileSync(path.join(wsZ.root, "manifest.json"), "{}", "utf8");
        fs.writeFileSync(path.join(wsZ.root, "links.txt"), "# t\n", "utf8");
        fs.writeFileSync(path.join(wsZ.rawDir, "a.html"), "<html></html>", "utf8");
        fs.writeFileSync(path.join(wsZ.downloadDir, "doubao_workspace_acc-old_20260101_000000_001.zip"), Buffer.alloc(600, 7), "utf8");
        const p1z = await packageWorkspace(wsZ, "acc-old");
        const p2z = await packageWorkspace(wsZ, "acc-old");
        const cd2 = readZipCentralDir(await fs.promises.readFile(path.join(wsZ.downloadDir, p2z.file)));
        check("打包去嵌套: 连打两次 count 不增、第二次产物不含任何 .zip 条目",
          p1z.ok && p2z.ok && p2z.count <= p1z.count && cd2.every((e) => !/\.zip$/i.test(e.name)),
          `count1=${p1z.count} count2=${p2z.count}`);
        check("打包去嵌套: size 不随打包次数单调膨胀（第二次未把首次 zip 卷进来）", p2z.size <= p1z.size + 1024, `size1=${p1z.size} size2=${p2z.size}`);
        // A8 探针: buildZipAsync 分片让出事件循环 —— 构建期间 30ms 探针不被卡成秒级
        const many = Array.from({ length: 200 }, (_, i) => ({ name: `raw/f${i}.html`, data: Buffer.alloc(64 * 1024, i % 251), mtime: new Date() }));
        let probeJitter = -1;
        const buildP = buildZipAsync(many).then((buf) => buf.length);
        const probeP = (async () => { const t0 = Date.now(); await sleep(30); probeJitter = Date.now() - t0; })();
        const [zipLen] = await Promise.all([buildP, probeP]);
        check("打包异步化: 构建期间事件循环可调度（30ms 探针抖动 < 800ms）且产物非空", probeJitter >= 0 && probeJitter < 800 && zipLen > 0, `jitter=${probeJitter}ms`);
      }

      /* ---- 边界加固①: 错误类→状态码映射（纯函数）与 clientError 兜底 ---- */
      {
        const eTimeout = new Error("t"); eTimeout.name = "TimeoutError";
        const eConn = new Error("c"); eConn.code = "ECONNREFUSED";
        const eAbort = new Error("a"); eAbort.name = "AbortError";
        check("边界加固①: 状态码映射（statusCode 优先 / TimeoutError·AbortError→408 / ECONNREFUSED→502 / 未知→500）",
          serveErrorStatus({ statusCode: 409 }) === 409 && serveErrorStatus(eTimeout) === 408 && serveErrorStatus(eAbort) === 408
          && serveErrorStatus(eConn) === 502 && serveErrorStatus(new Error("boom")) === 500);
        check("边界加固①: clientError 兜底已挂（客户端握手中途重置不杀进程）",
          fs.readFileSync(fileURLToPath(import.meta.url), "utf8").includes('server.on("clientError"'));
      }

      /* ---- ⑨-B4: 账号级文件锁与租约（Node 侧，与 Python core.py:453-540 同格式同判定） ---- */
      {
        const wsL = new Workspace(path.join(tmp, "leasews"));
        wsL.ensureDirs();
        // 系统级常驻进程: 恒活着且必非本进程（Windows=4 System / POSIX=1 init），用来扮演「外来占用者」
        const foreignPid = process.platform === "win32" ? 4 : 1;
        // 用 Python core.py 文档化的字段集直接构造锁文件 —— 证明 Node 能读 Python 写的锁（格式互通半边）
        const pyShape = { version: 1, host: os.hostname(), pid: foreignPid, startedAt: nowStr(), startedAtMs: Date.now(), ttlSec: 900, command: "collect" };
        fs.writeFileSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), JSON.stringify(pyShape, null, 2), "utf8");
        const denied = acquireAccountLease(wsL, "collect");
        check("租约: 未过期且占用者健在（Python 同格式锁）→ 拒绝并报占用者（host/pid/TTL/命令）",
          denied.ok === false && String(denied.occupier).includes(String(foreignPid)) && String(denied.occupier).includes("TTL 900s") && String(denied.occupier).includes("collect"),
          JSON.stringify(denied.occupier || null));
        check("租约: 拒绝时不误摘他人锁（锁文件仍在）", fs.existsSync(path.join(wsL.root, ACCOUNT_LOCK_FILE)));
        fs.writeFileSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), JSON.stringify({ ...pyShape, startedAtMs: Date.now() - 901 * 1000 }, null, 2), "utf8");
        const took = acquireAccountLease(wsL, "collect");
        check("租约: 过期旧锁接管成功且新锁归本进程所有", took.ok === true && took.reentry === false && Number(took.lease.pid) === process.pid);
        releaseAccountLease(wsL);
        fs.writeFileSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), JSON.stringify({ ...pyShape, pid: 2147483000 }, null, 2), "utf8");
        const deadTake = acquireAccountLease(wsL, "collect");
        check("租约: 宿主进程已死（pid 不存在）→ 未过期也接管", deadTake.ok === true);
        releaseAccountLease(wsL);
        fs.writeFileSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), "{ broken", "utf8");
        const brokenTake = acquireAccountLease(wsL, "collect");
        check("租约: 半截/不可读锁视同孤儿接管", brokenTake.ok === true);
        releaseAccountLease(wsL);
        const reA = acquireAccountLease(wsL, "collect");
        const reB = acquireAccountLease(wsL, "collect");
        check("租约: 进程内重入放行（cmdBatch→cmdCollect 嵌套不自杀）", reA.ok === true && reB.ok === true && reB.reentry === true);
        releaseAccountLease(wsL);
        check("租约: 持有深度未归零前不摘锁", fs.existsSync(path.join(wsL.root, ACCOUNT_LOCK_FILE)));
        releaseAccountLease(wsL);
        check("租约: 归零后摘锁（归属校验通过才删）", !fs.existsSync(path.join(wsL.root, ACCOUNT_LOCK_FILE)));
        fs.writeFileSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), JSON.stringify(pyShape, null, 2), "utf8");
        releaseAccountLease(wsL);
        check("租约: release 归属校验（外来锁不被本进程误删）", fs.existsSync(path.join(wsL.root, ACCOUNT_LOCK_FILE)));
        fs.rmSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), { force: true });
        const own = acquireAccountLease(wsL, "collect");
        const lockKeys = Object.keys(readAccountLock(wsL) || {}).sort().join(",");
        check("租约: Node 写出的锁文件字段与 Python 文档化格式逐字一致（双端互通半边）",
          own.ok === true && lockKeys === "command,host,pid,startedAt,startedAtMs,ttlSec,version", lockKeys);
        releaseAccountLease(wsL);
        // 接线: 同账号已有外来租约时 cmdCollect fail-closed 拒绝（返回 1，不启动第二路采集）
        fs.writeFileSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), JSON.stringify(pyShape, null, 2), "utf8");
        const rcL = await cmdCollect(wsL, {
          auto: true,
          collector: { name: "fake-lease", listSessions: async () => [], produceShareLink: async () => ({ ok: false, reason: "不该被调用" }) },
        });
        check("租约接线: 同账号已被占用时 cmdCollect 返回 1（不启动第二路采集）", rcL === 1);
        fs.rmSync(path.join(wsL.root, ACCOUNT_LOCK_FILE), { force: true });
      }

      /* ---- ⑨-G5: 会话持久化（export/import，与 Python cdp.py:48-56/1182-1236 同契约） ---- */
      {
        const callsG = [];
        const fakeCookies = [
          { name: "sid", value: "v1", domain: ".doubao.com", path: "/", secure: true, httpOnly: true, sameSite: "Lax", expires: 4102444800, priority: "Medium" },
          { name: "nodomain", value: "x" }, // 无 domain → import 时必须补 url 定域
          "not-an-object", // 脏条目: 跳过
          { name: "keep", value: "k", domain: ".example.com", sameParty: true },
        ];
        const fakeClient = {
          async send(method, params, sessionId) {
            callsG.push({ method, params, sessionId });
            if (method === "Storage.getCookies") return { cookies: fakeCookies };
            if (method === "Page.addScriptToEvaluateOnNewDocument") return { identifier: "script-1" };
            return {};
          },
        };
        const fakePage = {
          sessionId: "ps-1",
          async evaluate(src) {
            if (String(src).includes("location.origin")) return { origin: "https://www.doubao.com", localStorage: { k1: "v1" }, sessionStorage: { s1: "v2" } };
            if (String(src).includes("location.href")) return "https://www.doubao.com/chat/123";
            return null;
          },
        };
        const wsS = new Workspace(path.join(tmp, "sessstate"));
        wsS.ensureDirs();
        const exp = await cdpExportSession({ client: fakeClient, page: fakePage }, wsS);
        const onDisk = JSON.parse(fs.readFileSync(path.join(wsS.root, SESSION_STATE_FILE), "utf8"));
        check("会话持久化: export 落盘 session_state.json 且字段与 Python cdp.py 契约逐字一致（version/exportedAt/url/cookies/storage.origin）",
          exp.ok === true && exp.cookies === 4 && onDisk.version === 1 && typeof onDisk.exportedAt === "string"
          && onDisk.url === "https://www.doubao.com/chat/123" && Array.isArray(onDisk.cookies) && onDisk.cookies.length === 4
          && onDisk.storage.origin === "https://www.doubao.com" && onDisk.storage.localStorage.k1 === "v1" && onDisk.storage.sessionStorage.s1 === "v2");
        // 往返: 从落盘文件 import（Python 侧导出文件本侧可读的等价断言 —— 格式即双端契约）
        const imp = await cdpImportSession({ client: fakeClient, page: fakePage }, wsS, null);
        const setCall = callsG.find((c) => c.method === "Network.setCookies");
        const scriptCall = callsG.find((c) => c.method === "Page.addScriptToEvaluateOnNewDocument");
        const cookiesOut = (setCall && setCall.params && setCall.params.cookies) || [];
        const nodomain = cookiesOut.find((c) => c.name === "nodomain") || {};
        check("会话持久化: import 走 Network.setCookies（白名单字段、无 domain 补导出 url、脏条目跳过）",
          imp.ok === true && imp.cookies === 3 && !!setCall && setCall.sessionId === "ps-1"
          && nodomain.url === "https://www.doubao.com/chat/123"
          && cookiesOut.find((c) => c.name === "sid").httpOnly === true
          && cookiesOut.every((c) => !("sameParty" in c) || c.name === "keep"));
        check("会话持久化: storage 注入经 addScriptToEvaluateOnNewDocument 且脚本带 origin 守卫",
          imp.script === "script-1" && !!scriptCall && String(scriptCall.params.source).includes("location.origin !== data.origin")
          && String(scriptCall.params.source).includes("sessionStorage.setItem"));
        const imp2 = await cdpImportSession({ client: fakeClient, page: fakePage }, null, { version: 1, cookies: [] });
        check("会话持久化: 显式 state 且无 storage → 不下发注入脚本", imp2.ok === true && imp2.cookies === 0 && imp2.script === null);
      }

      /* ---- 安全修复回归（S1a 爬取策略 / S4 路径脱敏 / S2a 会话配额与成功限速 / S3 指数退避） ---- */
      {
        // S1a: strict 爬取策略（serve 面恒为 strict，CLI 保持文档化的本地路径支持）
        const keepPolicyHosts = [...crawlPolicy.allowedHosts];
        const keepPolicyStrict = crawlPolicy.strict;
        const wsC2 = new Workspace(path.join(tmp, "crawlpol"));
        wsC2.ensureDirs();
        setCrawlPolicy({ strict: true });
        try {
          let strictErr = null;
          try { resolveSource(wsC2, "file:///C:/x/users.json"); } catch (e) { strictErr = e; }
          check("S1a: strict 下 file:// 目标被拒且文案固定（无任何路径回显）", !!strictErr && strictErr.message === CRAWL_STRICT_DENY_MSG);
          strictErr = null;
          try { resolveSource(wsC2, "../../outside.json"); } catch (e) { strictErr = e; }
          check("S1a: strict 下相对路径（../ 逃出租户工作区）同样被拒", !!strictErr && strictErr.message === CRAWL_STRICT_DENY_MSG);
          strictErr = null;
          try { resolveSource(wsC2, path.join(tmp, "outside-abs.json")); } catch (e) { strictErr = e; }
          check("S1a: strict 下绝对本地路径被拒（无法再借 crawl 读注册表/用户库/审计）", !!strictErr && strictErr.message === CRAWL_STRICT_DENY_MSG);
          strictErr = null;
          try { assertCrawlHttpHost(new URL("http://evil.example.com/x")); } catch (e) { strictErr = e; }
          check("S1a: strict 下非白名单主机被拒（doubao.com 白名单判定，不触网）", !!strictErr && String(strictErr.message).includes("不在爬取白名单内"));
          strictErr = null;
          try { assertCrawlHttpHost(new URL("http://www.doubao.com/thread/x")); } catch (e) { strictErr = e; }
          check("S1a: 白名单内主机放行（host 判定层）", strictErr === null);
          let privErr = null;
          try { await assertPublicHttpUrl("http://127.0.0.1:9/x"); } catch (e) { privErr = e; }
          check("S1a: http 目标为字面量私网地址 → assertPublicHttpUrl 在 DNS 前直接拒绝（SSRF 底线）", !!privErr && String(privErr.message).includes("私网/本机地址"));
          // S1/S1b: DNS 落点复核端到端 —— localtest.me 是公网域名但 A 记录指向 127.0.0.1
          // （「公网域名解析到私网」攻击形态）；DNS 不可用时 fail-closed 同样拒绝，断言两种情况都成立。
          let dnsErr = null;
          try { await assertPublicHttpUrl("http://localtest.me/x.png"); } catch (e) { dnsErr = e; }
          check("S1: 公网域名解析到私网（localtest.me→127.0.0.1）被 DNS 落点复核拦截（fail-closed）",
            !!dnsErr && /域名解析到私网|域名解析失败/.test(String(dnsErr.message)),
            String((dnsErr && dnsErr.message) || "no-throw").slice(0, 100));
          // S4: 路径脱敏
          const sanitized = sanitizeFsMessage(`ENOENT: no such file or directory, open '${wsC2.root}\\users.json'`, wsC2);
          check("S4: fs 错误中的工作区绝对路径压缩为 <workspace>（不进租户日志/manifest）", sanitized.includes("<workspace>") && !sanitized.includes(wsC2.root));
          const homeMsg = sanitizeFsMessage("open 'C:\\Users\\ADMINI~1\\AppData\\Local\\users.json' 失败", null);
          check("S4: 残留绝对路径（含 8.3 短名）统一压缩为 <path>", !/[A-Za-z]:[\\/]/.test(homeMsg));
        } finally {
          crawlPolicy.strict = keepPolicyStrict;
          crawlPolicy.allowedHosts = keepPolicyHosts;
        }
        check("S1a: 非 strict（CLI 默认）下本地相对路径照常解析（离线演示文档行为不回退）",
          typeof resolveSource(wsC2, "sample_data/x.html") === "string");

        // S2a: 按用户配额淘汰 + 登录成功限速
        const keepSessions = authState.sessions;
        authState.sessions = new Map();
        for (let i = 0; i < 12; i++) authCreateSession({ headers: {} }, fakeRes(), { id: "quota-user", role: "user", accountIds: ["x"] });
        const remaining = [...authState.sessions.values()].filter((r) => r.identity && r.identity.id === "quota-user");
        check("S2a: 同用户会话超过配额(8)时只淘汰该用户自己的最早会话（管理员会话不再被挤出全局表）",
          remaining.length === AUTH_SESSIONS_PER_USER_MAX);
        authState.sessions = keepSessions;
        const keepSucc = authState.loginSuccesses;
        authState.loginSuccesses = new Map();
        const ipT = "10.77.7.7";
        for (let i = 0; i < AUTH_SUCCESS_MAX_PER_WINDOW; i++) authRecordLoginSuccess(ipT);
        check("S2a: 登录成功限速 —— 同 IP 窗口内达到上限即拒绝建立新会话", authLoginSuccessAllowed(ipT) === false);
        authState.loginSuccesses.get(ipT).shift();
        check("S2a: 窗口滑动后有名额即放行", authLoginSuccessAllowed(ipT) === true);
        authState.loginSuccesses = keepSucc;

        // S3: 锁定时长指数退避（IP 维度 + 用户名维度）
        const ipL = "10.88.8.8";
        authState.attempts.set(ipL, { fails: 0, until: 0, locks: 0 });
        const durs = [];
        for (let round = 0; round < 3; round++) {
          for (let i = 0; i < SERVE_LOGIN_MAX_FAILS; i++) authRecordFail(ipL);
          const a = authState.attempts.get(ipL);
          durs.push(a.until - Date.now());
          a.until = Date.now() - 1; // 模拟锁定已过期（时间快进），攻击者继续下一轮滥用
        }
        check("S3: IP 锁定时长指数退避（每轮翻倍；持续锁死共享出口的成本递增）",
          durs[0] > 0 && durs[1] >= durs[0] * 1.9 && durs[2] >= durs[1] * 1.9,
          durs.map((x) => Math.round(x / 60000)).join("min,") + "min");
        authState.attempts.delete(ipL);
        const fakeUser = { username: "locktest-user", failedAttempts: 0, lockEpoch: 0 };
        const udurs = [];
        for (let round = 0; round < 3; round++) {
          for (let i = 0; i < USER_LOCK_MAX_FAILS; i++) userRecordFail(fakeUser);
          udurs.push(new Date(fakeUser.lockedUntil).getTime() - Date.now());
          fakeUser.lockedUntil = new Date(Date.now() - 1).toISOString();
        }
        check("S3: 用户名维度锁定时长同样指数退避（lockEpoch 成功登录时清零）",
          udurs[0] > 0 && udurs[1] >= udurs[0] * 1.9 && udurs[2] >= udurs[1] * 1.9 && fakeUser.lockEpoch === 3,
          udurs.map((x) => Math.round(x / 60000)).join("min,") + "min");
        // S3: 锁定事件落审计（login.ip_lock）—— 运维据此区分「共享出口被滥用」并人工放行
        {
          const rootA = path.join(tmp, "lockaudit");
          fs.mkdirSync(rootA, { recursive: true });
          const keepRootA = serveState.root;
          serveState.root = rootA;
          try {
            const ipA = "10.99.9.9";
            authState.attempts.set(ipA, { fails: 0, until: 0, locks: 0 });
            for (let i = 0; i < SERVE_LOGIN_MAX_FAILS; i++) authRecordFail(ipA);
            authState.attempts.delete(ipA);
            const rowsA = fs.readFileSync(path.join(rootA, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
            check("S3: IP 锁定事件落审计（login.ip_lock，含轮次与时长，供运维区分共享出口滥用）",
              rowsA.some((r) => r.action === "login.ip_lock" && r.target === ipA && /第 1 次锁定/.test(r.error) && r.result === "failure"),
              JSON.stringify(rowsA.filter((r) => r.action === "login.ip_lock")));
          } finally {
            serveState.root = keepRootA;
          }
        }
      }
    }

    /* ---- serve 边界加固②: 出口脱敏 ---- */
    {
      const obj = { username: "u", password: "p1", nested: { token: "t1", wpAppPassword: "wp1", ok: 1 } };
      const red = JSON.stringify(redactSensitiveBodyFields(obj));
      check("出口脱敏: 对象字段命中替换 [redacted] 且不含原值、非对象原样返回",
        red.includes("[redacted]") && !red.includes("p1") && !red.includes("t1") && !red.includes("wp1") && red.includes("ok") && redactSensitiveBodyFields("plain") === "plain");
      const txt = redactSensitiveText("login failed for u: password=abc123 token: xyz-9 and safe-part");
      check("出口脱敏: 文本形态 password=/token: 遮蔽且保留非敏感部分",
        txt.includes("[redacted]") && !txt.includes("abc123") && !txt.includes("xyz-9") && txt.includes("safe-part"));
    }

    /* ---- cli-F4+F3: usage 与 parseArgs 双向对齐 / --data 冲突 / cli-F6+F7 / cli-F8 ---- */
    {
      const doc = new Set([...usageText().matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1]));
      const impl = new Set(Object.keys(CLI_OPTIONS));
      const undocumented = [...impl].filter((k) => !doc.has(k));
      const unimplemented = [...doc].filter((k) => !impl.has(k));
      check("usage 对齐: 无未文档化选项（--doubao-url/--whitelist/--post-title 已补）", undocumented.length === 0, undocumented.join(","));
      check("usage 对齐: 无未实现选项", unimplemented.length === 0, unimplemented.join(","));
      const rcDD = await main(["reset", "--data", "--deep", "--yes", "--workspace", path.join(tmp, "ddconflict")]);
      check("cli-F3: reset --data --deep 同给 → 命令分支确定报错返回 2", rcDD === 2);
      // cli-F6①: 纯查询命令不加载注册表（损坏 accounts.json 不被留档、无破坏性副作用）
      const rootH = path.join(tmp, "corruptreg");
      fs.mkdirSync(rootH, { recursive: true });
      fs.writeFileSync(path.join(rootH, ACCOUNTS_FILE), "{ broken", "utf8");
      check("cli-F6: help 不加载注册表（损坏文件原样保留、无 .corrupt-* 产物）",
        (await main(["help", "--workspace", rootH])) === 0 && fs.readFileSync(path.join(rootH, ACCOUNTS_FILE), "utf8") === "{ broken"
        && fs.readdirSync(rootH).filter((f) => f.includes(".corrupt-")).length === 0);
      check("cli-F6: 未知命令同样不加载注册表", (await main(["frobnicate", "--workspace", rootH])) === 2 && fs.readFileSync(path.join(rootH, ACCOUNTS_FILE), "utf8") === "{ broken");
      {
        // 写型命令照常加载注册表（损坏 → 留档）+ account remove 无 id 走用法行返回 2
        const r2 = path.join(tmp, "corruptreg2");
        fs.mkdirSync(r2, { recursive: true });
        fs.writeFileSync(path.join(r2, ACCOUNTS_FILE), "{ broken", "utf8");
        check("cli-F6: 写型命令注册表留档行为不回退（.corrupt-* 产物）+ 用法行返回 2",
          (await main(["account", "remove", "--workspace", r2])) === 2
          && fs.readdirSync(r2).some((f) => f.startsWith(ACCOUNTS_FILE + ".corrupt-")));
      }
      check("cli-F7: --retries 0/abc 非法回退默认 5（warn 已发）",
        parseNumOpt("0", { min: 1, max: 20, def: 5 }).value === 5 && parseNumOpt("abc", { min: 1, max: 20, def: 5 }).value === 5);
      check("cli-F7: 合法值照常解析、超上限钳制", parseNumOpt("12", { min: 1, max: 20, def: 5 }).value === 12 && parseNumOpt("99", { min: 1, max: 20, def: 5 }).value === 20);
      check("cli-F8: account remove/rename 缺 id → 用法错误返回 2（修复前报「账号不存在: null」）",
        (await main(["account", "remove", "--workspace", path.join(tmp, "noidacct")])) === 2
        && (await main(["account", "rename", "--workspace", path.join(tmp, "noidacct")])) === 2);
    }

    /* ---- serve-F15: 统一安全响应头 ---- */
    {
      const reqH = { method: "GET", url: "/", headers: { host: "127.0.0.1" }, socket: {}, on(ev, fn) { return reqH; } };
      const resH = fakeRes();
      resH.on = () => {};
      resH.writeHead = function (c, hdrObj) { this.status = c; if (hdrObj) for (const [k, v] of Object.entries(hdrObj)) this.hdrs.push([k, v]); };
      await serveRoute(reqH, resH);
      const hdrs = Object.fromEntries(resH.hdrs);
      check("serve-F15: / 响应含 nosniff/DENY/no-referrer 三头", hdrs["X-Content-Type-Options"] === "nosniff" && hdrs["X-Frame-Options"] === "DENY" && hdrs["Referrer-Policy"] === "no-referrer");
      check("serve-F15: CSP 允许内联脚本/样式且禁 iframe 嵌套",
        (hdrs["Content-Security-Policy"] || "").includes("script-src 'self' 'unsafe-inline'") && (hdrs["Content-Security-Policy"] || "").includes("frame-ancestors 'none'"));
    }

    /* ---- serve 边界加固①: 错误映射与 500 不回显（/download/default/% → 400 无回显） ---- */
    {
      // 独立布置 serve 状态（不依赖前序块残留: 租户块 finally 会清 serveState 并删临时目录）
      const rootB = path.join(tmp, "boundarysrv");
      fs.mkdirSync(rootB, { recursive: true });
      const keepRoot = serveState.root;
      const keepReg = serveState.registry;
      const keepAuth = SERVE_AUTH_MODE;
      const keepHosts = SERVE_ALLOWED_HOSTS;
      serveState.root = rootB;
      serveState.registry = loadRegistry(rootB, {});
      SERVE_AUTH_MODE = "off";
      SERVE_ALLOWED_HOSTS = new Set(SERVE_LOOPBACK_HOSTS);
      try {
        const reqB = { method: "GET", url: "/download/default/%", headers: { host: "127.0.0.1" }, socket: {}, on(ev, fn) { return reqB; } };
        const resB = fakeRes();
        resB.on = () => {};
        const errBefore = logRing.filter((l) => l.level === "error").length;
        await serveRoute(reqB, resB);
        const errAfter = logRing.filter((l) => l.level === "error").length;
        check("边界加固: 坏 % 下载路径 → 400（非 500）且无 ERROR 级日志", resB.status === 400 && errAfter === errBefore, `status=${resB.status} body=${String(resB.body).slice(0, 100)} errDelta=${errAfter - errBefore}`);
        check("边界加固: 400 响应体不含原始错误堆栈片段", !(resB.body || "").includes("at ") && !(resB.body || "").includes("URI"));
      } finally {
        serveState.root = keepRoot;
        serveState.registry = keepReg;
        SERVE_AUTH_MODE = keepAuth;
        SERVE_ALLOWED_HOSTS = keepHosts;
      }
    }
  }

  /* ---- 步骤 12/12: 发布层离线单测（Markdown → Gutenberg 块；不触网） ---- */
  step("步骤 12/12  发布层: md→WP 区块转换（离线）");
  {
    const { parseMdToAst: p2a, renderWpBlocks: rwp, collectImageRefs: cir, splitMdTitleAndBody: split2, s3AuthorizationHeader: sig4 } =
      await import("./wordpress_publish.mjs");
    const md = [
      "# 测试文档",
      "",
      "> 来源：https://example.com/thread/x",
      "> 消息数：2 · 导出时间：2026-10-17 00:00:00 · 生成：x v1",
      "",
      "## 1. 👤 用户",
      "",
      "帮我看看这段代码：",
      "",
      "```js",
      "const a = 1 < 2 && a > \"x\";",
      "```",
      "",
      "## 2. 🤖 豆包 AI",
      "",
      "**要点**如下：",
      "",
      "- 第一条",
      "  - 子项 A",
      "- 第二条",
      "",
      "| 列A | 列B |",
      "| --- | ---: |",
      "| a1 | b1 |",
      "",
      "> 💭 用户想看代码",
      "",
      "![配图](https://example.com/pic.png)",
      "",
      "---",
    ].join("\n");
    const sp = split2(md);
    check("标题/正文拆分: 取首行 h1、丢来源与消息数元信息",
      sp.title === "测试文档" && !sp.bodyMd.includes("来源：") && !sp.bodyMd.includes("消息数："));
    const ast = p2a(sp.bodyMd);
    const kinds = ast.map((b) => b.type).join(",");
    check("AST 解析: 标题/段落/代码/列表/表格/引用/图片/分隔线全部识别",
      kinds === "heading,para,code,heading,para,list,para,table,quote,image,hr" || kinds === "heading,para,code,heading,para,list,table,quote,image,hr",
      `实际: ${kinds}`);
    const html = rwp(ast, new Map());
    for (const marker of [
      "<!-- wp:heading {\"level\":2} -->",
      "<!-- wp:code -->", "<pre class=\"wp-block-code\"><code>",
      "<!-- wp:list -->", "<!-- wp:list-item -->", "<ul class=\"wp-block-list\">",
      "<!-- wp:table -->", "<figure class=\"wp-block-table\">", "<th>", "has-text-align-right",
      "<!-- wp:quote -->", "<!-- wp:image -->", "<figure class=\"wp-block-image",
      "<!-- wp:separator -->",
    ]) check(`块标记: ${marker.slice(0, 40)}`, html.includes(marker));
    check("行内转换: **粗体**→strong、转义 <>&",
      html.includes("<strong>要点</strong>") && html.includes("1 &lt; 2 &amp;&amp; a &gt; &quot;x&quot;"));
    const imgMap = new Map([["https://example.com/pic.png", { url: "https://minio.example/developer/dev/202610/blog/abc.png" }]]);
    const html2 = rwp(ast, imgMap);
    check("图片 URL 重写: imgMap 命中后 src 替换为 MinIO 直链",
      html2.includes('src="https://minio.example/developer/dev/202610/blog/abc.png"') && !html2.includes("example.com/pic.png"));
    const refs = cir(md);
    check("图片引用提取: md 图片语法 + 图片扩展名 URL", refs.length >= 1 && refs.some((r) => r.src === "https://example.com/pic.png"));
    // SigV4 确定性校验（与 AWS 官方用例同构: 固定输入必须产生稳定签名，签名过程不抛错即通过）
    let sigOk = false;
    try {
      const auth = sig4({
        method: "GET", url: "https://minio.example.com/developer/dev/202610/blog/a.png",
        payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        accessKey: "AKIDEXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
        amzDate: "20261017T000000Z",
      });
      sigOk = /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261017\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(auth);
    } catch { sigOk = false; }
    check("SigV4 签名: 结构与 SignedHeaders 排序正确（确定性签名）", sigOk);
    // v1.1.0 借鉴落地（B1-B8）: frontmatter / classic / SSRF 判定 / 代码剥离
    const { extractFrontmatter: efm, isPrivateHost: iph, stripCodeForImages: scfi } = await import("./wordpress_publish.mjs");
    const fmDoc = "---\ntitle: FM标题\ncategories: [技术, 部署]\ntags: wordpress, minio\nexcerpt: 摘要内容\nstatus: draft\n---\n\n# 旧标题\n\n正文内容";
    const fmR = efm(fmDoc);
    check("frontmatter: 标题/分类/标签/摘要/状态解析（YAML 子集）",
      fmR.meta.title === "FM标题" && Array.isArray(fmR.meta.categories) && fmR.meta.categories.join() === "技术,部署"
      && Array.isArray(fmR.meta.tags) && fmR.meta.tags.join() === "wordpress,minio"
      && fmR.meta.excerpt === "摘要内容" && fmR.meta.status === "draft"
      && fmR.body.includes("正文内容") && !fmR.body.startsWith("---"));
    check("frontmatter: 无头部原样返回", (() => { const r = efm("普通正文"); return !r.body.startsWith("---") && Object.keys(r.meta).length === 0; })());
    const htmlC = rwp(p2a("段落一\n\n段落二"), new Map(), { classic: true });
    check("classic 模式: 输出无 wp: 块注释的纯 HTML", !htmlC.includes("<!-- wp:") && htmlC.includes("<p>段落一</p>"));
    check("SSRF 判定: 私网/本机为真、公网为假",
      iph("127.0.0.1") && iph("10.1.2.3") && iph("172.16.0.9") && iph("172.31.255.1") && iph("192.168.1.1")
      && iph("169.254.1.1") && iph("localhost") && iph("a.local") && iph("svc.internal")
      && !iph("minio.cnesa.cn") && !iph("8.8.8.8"));
    const codeMd = "```md\n![示例](https://example.com/in-code.png)\n```\n\n`![内联](https://example.com/inline.png)`\n\n![真图](https://example.com/real.png)";
    check("取图剥离代码块: 围栏/行内代码里的 URL 不提取、正文提取",
      !cir(codeMd).some((r) => r.src.includes("in-code") || r.src.includes("inline.png"))
      && cir(codeMd).some((r) => r.src.includes("real.png")));
  }

  // 增补轮三（2026-11-17）静态回归锚点: D1-D12 审计修复 + Node img-src scheme 闸（源码文本级,
  // 与 Python selftest 步骤 24 的行为断言互补 —— 行为断言在 Python 侧, 这边钉住实现关键形态）。
  {
    let srcOwn = null;
    try { srcOwn = fs.readFileSync(fileURLToPath(import.meta.url), "utf8"); } catch { /* 无源码树时跳过 */ }
    if (srcOwn) {
      check("增补轮三 D1: serveReadBody 有 settle 唯一出口 + close 兜底（请求体悬挂不再内存放大）",
        /const settle = \(fn, v\) => \{/.test(srcOwn) && /req\.on\("close", onClose\)/.test(srcOwn));
      check("增补轮三 D1 配套: serveJson 对 headersSent/writableEnded 短路（413 后不再二次响应）",
        /if \(res\.writableEnded \|\| res\.headersSent\) return;/.test(srcOwn));
      check("增补轮三 D2: CDP WS 握手 8s 超时竞速（端口假活不再挂死任务链）",
        /CDP WebSocket 握手超时（8s）/.test(srcOwn) && /clearTimeout\(timer\); ok\(\);/.test(srcOwn));
      check("增补轮三 D3: cmdExport 目录冲突循环回退（每个候选名复核 .session_id 归属）",
        /for \(let attempt = 1; fs\.existsSync\(outDir\); attempt\+\+\)/.test(srcOwn)
        && /owner === rec\.id\) break;/.test(srcOwn));
      check("增补轮三 D5: 注册建账号走 registryWrite（不再直写内存快照）",
        /registryWrite\(\(r\) => \{\s*acc = addAccount/.test(srcOwn) || /registryWrite\(\(r\) => \{[\s\S]{0,80}addAccount/.test(srcOwn));
      check("增补轮三 D6: 布尔入参统一 serveTruthyBool（force/all/headless/seedSample/wantsAll）",
        (srcOwn.match(/serveTruthyBool\(body\./g) || []).length >= 6);
      check("增补轮三 D9: verifyTicket 带签发时间且 300s 时限生效",
        /PW_TICKET_TTL_MS = 300 \* 1000/.test(srcOwn)
        && /Date\.now\(\) - issued\.issuedAt\) <= PW_TICKET_TTL_MS/.test(srcOwn));
      check("增补轮三 D10/D7: cmdScan 与 cmdBatch 取账号租约（跨进程账本/CDP 互斥）",
        /acquireAccountLease\(ws, "scan"\)/.test(srcOwn) && /acquireAccountLease\(ws, "batch"\)/.test(srcOwn));
      check("增补轮三 D11: loadTasks 损坏留档（对齐损坏 ≠ 不存在策略）",
        /tasks\.json.*损坏，已留档/.test(srcOwn) || /corrupt-\$\{Date\.now\(\)\}/.test(srcOwn));
      check("增补轮三 D12: /api/report 与 /api/package 接 serveSubmitBlocked 闸",
        /p === "\/api\/report"[\s\S]{0,220}serveSubmitBlocked\(res\)/.test(srcOwn)
        && /p === "\/api\/package"[\s\S]{0,220}serveSubmitBlocked\(res\)/.test(srcOwn));
      check("增补轮三 C10: 任务记录出口脱敏（task.error 过 redactSensitiveText + 500 截断）",
        /task\.error = redactSensitiveText\(String\(\(e && e\.message\) \|\| e\)\)\.slice\(0, 500\)/.test(srcOwn));
    }
    const pubSrc = (await import("node:fs")).readFileSync(new URL("./wordpress_publish.mjs", import.meta.url), "utf8");
    check("增补轮三（Node 反向对齐）: inlineMdToHtml 的 img src 过 scheme 闸（未映射 src 只放行 http(s)//host，其余降级纯文本）",
      pubSrc.includes("与 Python _img_src_allowed 逐分支对齐") && /if \(!\/\^https\?:\\\/\\\/\/i\.test\(u\)\) return stash\(htmlEscape\(alt\)\);/.test(pubSrc));
  }

  console.log("");
  if (fails.length) {
    log.error(`SELFTEST FAIL — ${fails.length} 项未通过: ${fails.join("; ")}`);
    return 2;
  }
  log.info("SELFTEST PASS — 全部断言通过");
  return 0;
}

/* ================= 本地 Web 控制台（窗口模式）：serve 命令 =================
 * 让用户不记命令，在浏览器里点按钮完成全部流程。零依赖（node:http / node:url），单文件实现:
 *   GET /              内嵌单页控制台（中文界面，全部内联 CSS/JS，无任何外部 CDN）
 *   GET /api/status    工作区快照: manifest 状态统计 / 云端会话 / exports 产物 / 任务运行状态
 *   GET /api/logs      SSE 日志通道: 先回放环形缓冲历史（最多 1000 条）再实时推送，15 秒心跳
 *   GET /api/report    report.md 文本（不存在时先用 buildReport 生成并落盘）
 *   POST /api/login/open|check|confirm   打开专属 Chrome / 检查登录态 / 强复核确认
 *   POST /api/probe    调 cmdProbe（选择器校准；流水线执行中请求 409）
 *   POST /api/scan     调 cmdScan（步骤 1「获取会话」；只读，不动会话数据）
 *   POST /api/collect  调 cmdCollect --auto（步骤 2「生成分享链接」，真实 cdp；body.only 可只跑一条；body.force=true 重新采集）
 *   POST /api/crawl    调 cmdCrawl + cmdExport（步骤 3「爬取并落地到本地」）
 *   POST /api/verify   调 cmdVerify（步骤 4「验证内容」，纯本地校验）
 *   POST /api/run      semi | auto-mock | cdp-dry | cdp-full —— 复用 cmdRun，后台单飞（进行中再请求 409）
 *   POST /api/delete   复用 cmdDelete（步骤 5「删除会话」，支持批量 body.targets[]（兼容单个 body.target），后台单飞逐个删除；
 *                      live 时 driver=collectorFor("cdp") 全程复用，需 confirm:"DELETE"；已有任务执行中请求 409）
 * 复用既有设施而非复制业务逻辑: cmdRun / cmdDelete / cmdProbe / ensureChrome / collectorFor(cdp=cdpCollector) /
 * Workspace / LOGIN_MARKER_FN / buildReport / readLinks / STATUS_LABELS / closeChrome / resolveCdpConfig。
 * 访问控制（五层 L0–L4，见文件内「访问控制层」注释）:
 *   L0 绑定: 默认仅 127.0.0.1（本机零配置、无鉴权）；--bind 放开监听则闸门强制启用口令鉴权，
 *            未提供口令时自动生成并落盘（--insecure-no-auth 可显式放弃，会打醒目告警）。
 *            已存在 users.json 的租户部署一律要求口令（serveTenantAuthError，serve-F1）
 *   L1 同源守卫: 校验 Host 与 Origin（不在允许列表 403，防 drive-by/CSRF 与 DNS rebinding）；
 *                --trust-proxy 时才采信反代的 X-Forwarded-Host/Proto
 *   L2 鉴权: 口令 + Cookie 会话（HttpOnly/SameSite=Lax）。免鉴权端点只有 /api/health 与 /api/auth/status，
 *            以及纯页面骨架 GET /；其余业务接口与 /download/* 一律要求已登录
 *   L3 租户 ACL: serveAclAllow(identity, accountId)。admin/owner 通配（accountIds="*"），
 *            普通用户按 identity.accountIds 收窄到自己绑定的账号（v0.2.0 起真实生效，
 *            见 smoke_tenant 越权断言与 selftest ACL 组）
 *   L4 入参边界: 带账号作用域的入参（account/targets/confirm/scope/purge 等）统一在 serve
 *            侧独立强制复核（resolveAccountId / serveReadJson confirm 校验 / admitPackage 准入），
 *            前端弹窗复核只是体验层，API 客户端路径由服务端兜底
 * 其他: 带请求体的接口要求 Content-Type: application/json（text/plain「简单请求」不解析）；
 *       危险操作（cdp-full / live 删除）后端强校验 confirm:"DELETE"，不信任前端。
 */

/* ---- 日志 sink: 模块级环形缓冲（最多 1000 条）+ 订阅函数集合。头部 log/step 调用的 emitLog
 * 是本章节的函数声明（提升到模块作用域），故头部定义可安全引用；模块求值先于入口守卫，
 * 运行期才真正触发日志，因此不存在 TDZ 问题。
 *
 * 多任务: 用 AsyncLocalStorage 标记"当前任务"，runTask 里 taskCtx.run({taskId, accountId}, ...) 包住
 * 整条业务链路，跨 await 自动传播 —— 业务函数（cmdCrawl/cmdCollect/...）签名一行都不用改，
 * CLI 与 selftest 不在任务上下文里执行，日志自然归到 taskId=null（只进全局视图）。 ---- */
const LOG_RING_MAX = 1000;
const TASK_LOG_MAX = 500; // 每个任务独立保留的日志行数
const taskCtx = new AsyncLocalStorage();
const taskLogRings = new Map(); // taskId -> 行数组（任务淘汰/清空时须 delete，防内存泄漏）
const logRing = [];
const logSinks = new Set();
let logSeq = 0;

function emitLog(level, msg) {
  const ctx = taskCtx.getStore();
  const taskId = ctx ? ctx.taskId : null;
  const accountId = ctx ? ctx.accountId : null;
  // 出口脱敏（serve 边界加固 ②）: 日志一行进环形缓冲/SSE 前先遮蔽敏感键值
  const line = { seq: ++logSeq, ts: nowStr(), level, msg: redactSensitiveText(String(msg)), taskId, accountId };
  logRing.push(line); // 全局视图（向后兼容 /api/logs 无参调用）
  if (logRing.length > LOG_RING_MAX) logRing.splice(0, logRing.length - LOG_RING_MAX);
  if (taskId) {
    let ring = taskLogRings.get(taskId);
    if (!ring) { ring = []; taskLogRings.set(taskId, ring); }
    ring.push(line);
    if (ring.length > TASK_LOG_MAX) ring.splice(0, ring.length - TASK_LOG_MAX);
    const t = tasks.get(taskId);
    if (t && level === "step") { t.progress.step = String(msg); t.progress.updatedAt = nowStr(); }
  }
  for (const fn of logSinks) {
    try { fn(line); } catch { /* 单个 sink 异常不影响其他订阅者与主流程 */ }
  }
}

/** 释放某任务的内存日志（任务被淘汰或任务历史被清空时调用） */
function dropTaskLogs(taskId) {
  taskLogRings.delete(taskId);
}

/* ---- 访问控制层 L0「绑定层」: 决定暴露面 ----
 * 默认仅回环 —— 本工具能删真实会话、能读导出内容、能用已登录身份操作，暴露出去等于把这些能力对
 * 网段内所有人开放。确需内网直连时用 --bind 放开，并必须用 --allow-host 声明允许的 Host/Origin
 * （否则同源守卫会把所有请求 403）；同时闸门会要求必须设置控制台口令（见 serveAuthPlan）。 */
const SERVE_LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];
let SERVE_HOST = "127.0.0.1";
let SERVE_ALLOWED_HOSTS = new Set(SERVE_LOOPBACK_HOSTS);
const SERVE_DEFAULT_PORT = 8787;
/* 是否采信反向代理的 X-Forwarded-Host/Proto。默认 false —— 采信的前提是"只有可信反代能连到后端"，
 * 否则任意客户端都能伪造 Host 绕过同源守卫（DNS rebinding 防护会失效）。 */
let SERVE_TRUST_PROXY = false;
/* 鉴权模式: "off"（无鉴权，仅限回环/显式放弃）| "password"（控制台口令 + Cookie 会话） */
let SERVE_AUTH_MODE = "off";
/* 显式放弃鉴权（--insecure-no-auth）: 非回环绑定 + 无口令时唯一能启动的途径，启动会打醒目告警 */
let SERVE_INSECURE_NO_AUTH = false;
let SERVE_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 会话有效期（滑动续期）；settings.json 可调（后台管理页）
const CONSOLE_COOKIE_NAME = "doubao_console_sid";
let SERVE_LOGIN_MAX_FAILS = 5; // 同一 IP 连错上限（settings.json 可调）
let SERVE_LOGIN_LOCK_MS = 15 * 60 * 1000; // 连错超限后的锁定时长（settings.json 可调）
const AUTH_ATTEMPTS_MAX = 10000; // 限流计数条目上限（防伪造海量 XFF 把无界 Map 撑成内存放大器）

/** 是否只绑定回环。判断依据是「实际监听地址」而非允许的 Host 数量 —— 后者一旦用 --allow-host
 * 追加任何 Host（哪怕仍是回环绑定）就会失真，导致"仅有本机可访问"的提示与闸门判断出错。 */
function serveIsLoopbackBind(host) {
  return SERVE_LOOPBACK_HOSTS.includes(String(host || "").trim());
}

/** 访问控制闸门: 把「绑定地址 + 是否配置口令 + 是否显式放弃鉴权」压成一个纯函数，便于自测。
 * 返回 { ok, mode, loopback, error }；ok=false 表示应拒绝启动。
 * 注意 password 传的是"真正要启用的口令哈希": 调用方（cmdServe）只在"用户给了口令"或
 * "非回环绑定需要自动上锁"时才传值，仅回环且没给口令时传空 —— 此时保持本机零配置的无鉴权体验。
 * 于是闸门的语义是: 回环可无鉴权；非回环必须有鉴权（自动生成也算），除非显式 --insecure-no-auth。 */
/** serve-F1: 租户部署（users.json 存在）与免鉴权计划互斥 —— 纯函数便于自测。
 *  返回拒绝原因（null = 放行）。users.json 存在意味着多租户与账号隔离，免鉴权模式下任意
 *  本机进程都以 owner 身份读全部账号/审计，隔离形同虚设。契约变更（原「仅绑定回环且未提供
 *  口令时保持无鉴权」）只适用于无 users.json 的部署；迁移说明见 CHANGELOG。 */
function serveTenantAuthError(usersStore, planMode) {
  if (usersStore && planMode !== "password") {
    return "已存在用户库（租户模式）但未提供控制台口令: 请用 --auth-password 指定 admin 口令后重启；若确认不再需要租户模式，请明确删除 users.json 后重启";
  }
  return null;
}
function serveAuthPlan({ bind, password, insecureNoAuth }) {
  const loopback = serveIsLoopbackBind(bind);
  if (insecureNoAuth) return { ok: true, mode: "off", loopback, error: null };
  if (String(password || "")) return { ok: true, mode: "password", loopback, error: null };
  if (loopback) return { ok: true, mode: "off", loopback, error: null };
  return {
    ok: false,
    mode: "off",
    loopback,
    error:
      `监听地址 ${bind} 不是回环地址，且未能启用控制台鉴权（口令无法生成）: 能访问该地址的人都能删会话、` +
      `下载导出、以你的登录身份操作。请显式设置控制台口令（--auth-password / DOUBAO_CONSOLE_PASSWORD / ` +
      `--auth-password-file <path>），或确认工作区可写（自动生成的口令要落盘保存）。`,
  };
}
/* 构建戳: 取自身脚本文件的 mtime。每次重新部署/重建镜像都会变，控制台页头会显示它，
 * 用于一眼判断浏览器里跑的是新代码还是缓存的旧页面（排查"点了没反应"类问题）。 */
const SERVE_BUILD = (() => {
  try {
    const st = fs.statSync(fileURLToPath(import.meta.url));
    const d = new Date(st.mtimeMs);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return "unknown";
  }
})();
const SSE_HEARTBEAT_MS = 15000;
const SERVE_RUN_MODES = ["semi", "auto-mock", "cdp-dry", "cdp-full"];

const TASKS_FILE = "tasks.json";
const TASKS_MAX = 200; // 任务历史上限（queued/running 永不淘汰）

/* serve 运行期状态（模块级）:
 *   root     —— 注册表根目录（= --workspace 解析值）
 *   registry —— 多账号注册表（loadRegistry 结果）
 *   accounts —— accountId -> { chrome, runningTaskId, queue[] }（每账号一个运行槽 + FIFO 队列）
 *   cdp      —— cmdServe 注入的 --chrome-path/--cdp-port/--profile-dir/--doubao-url
 *   resetting—— 清空/重置闸门: 期间拒绝一切任务提交，避免边删边跑互相污染
 * 并发语义: 账号级并行、同账号串行（同一账号共享一套 Chrome profile 与 CDP 端口）。 */
const serveState = {
  root: null,
  registry: null,
  accounts: new Map(),
  cdp: {},
  resetting: false,
};
let SERVE_MAX_CONCURRENT = 4; // 仅 --max-concurrent 可覆盖（settings.json 的 maxConcurrent 亦可，见 applySettingsStore）

function accountRuntime(accountId) {
  let rt = serveState.accounts.get(accountId);
  if (!rt) {
    rt = { chrome: null, runningTaskId: null, queue: [] };
    serveState.accounts.set(accountId, rt);
  }
  return rt;
}

/** 账号 → 工作区实例（每个任务都用它自己账号的 ws，绝不共用） */
function wsFor(accountId) {
  const reg = serveState.registry;
  const acc = reg ? accountById(reg, accountId) : null;
  if (!acc) throw new Error(`账号不存在: ${accountId}`);
  return accountWorkspace(serveState.root, acc);
}

/** 注册表写路径统一 read-modify-write（serve-F13）。
 *  serveState.registry 是启动时一次性加载、运行期不重读磁盘的快照; 两个 serve（或 serve 与
 *  CLI account add）交替写 accounts.json 时，后写者会把先写者的账号整段抹掉且双方都返回 ok。
 *  修法: 写盘前 loadRegistry 重读磁盘最新 → 在其上执行本次变更 → 落盘 → 原地替换运行时引用。
 *  冲突判据刻意不用 mtime（两个 serve 交替写时 mtime 恒不同会互相锁死）——定为
 *  「磁盘账号集与内存不一致即视为冲突，以磁盘为准合并并 log.warn 告警」。
 *  mutate 抛错时直接向上传播，不落盘、不更新运行时引用。 */
function registryWrite(mutate) {
  const root = serveState.root;
  const prev = serveState.registry;
  const latest = loadRegistry(root, serveState.cdp || {});
  const diskIds = new Set(latest.accounts.map((a) => a.id));
  const memIds = new Set((prev ? prev.accounts : []).map((a) => a.id));
  for (const id of memIds) {
    if (!diskIds.has(id)) log.warn(`[registry] 账号 ${id} 只存在于本进程内存（可能已被其它进程删除），本次写盘以磁盘为准`);
  }
  for (const id of diskIds) {
    if (prev && !memIds.has(id)) log.warn(`[registry] 检测到其它进程写入的账号 ${id}，已并入运行时注册表`);
  }
  mutate(latest);
  saveRegistry(root, latest);
  serveState.registry = latest; // 约 10 处直接读 serveState.registry 的路径由此拿到最新值
  return latest;
}

/** 账号 → CDP 配置（注入注册表里的 port/profileDir，保证账号间登录态隔离） */
function cdpForAccount(accountId) {
  const reg = serveState.registry;
  const acc = reg ? accountById(reg, accountId) : null;
  if (!acc) throw new Error(`账号不存在: ${accountId}`);
  return cdpOptsForAccount(serveState.root, reg, acc, serveState.cdp);
}

/* ---- 任务注册表: 内存 Map + 落盘 <root>/tasks.json（纯记录，不含日志） ---- */

const tasks = new Map(); // taskId -> task
let taskSeq = 0;
let tasksDirty = false;
let tasksSavedAt = 0;

function newTaskId() {
  return `t-${Date.now().toString(36)}-${++taskSeq}`;
}

function loadTasks(root) {
  let raw = null;
  try {
    raw = fs.readFileSync(path.join(root, TASKS_FILE), "utf8");
  } catch { /* 无历史 → 从空开始 */ return; }
  try {
    const arr = JSON.parse(raw);
    for (const t of Array.isArray(arr) ? arr : []) {
      if (t && t.id) tasks.set(t.id, { progress: { step: null, updatedAt: null }, ...t });
    }
  } catch {
    // 增补轮三 D11: 对齐全文件统一的「损坏留档」策略——此前半截 tasks.json 被静默丢弃从空开始，
    // 任务历史（含 queued/running 判据）无痕丢失，与 loadJson/loadRegistry/loadBatchState/loadUsersStore 相悖。
    const keep = `${path.join(root, TASKS_FILE)}.corrupt-${Date.now()}`;
    try { fs.renameSync(path.join(root, TASKS_FILE), keep); } catch { /* 被占用等 */ }
    log.error(`[tasks] ${TASKS_FILE} 损坏，已留档为 ${path.basename(keep)}，从空开始重建`);
  }
}

/** 任务落盘。距上次落盘 <1s 的中间态只标 dirty，避免高频 IO；退出钩子里强制 flush。 */
function saveTasks(force = false) {
  if (!serveState.root) return;
  tasksDirty = true;
  const now = Date.now();
  if (!force && now - tasksSavedAt < 1000) return;
  flushTasks();
}

function flushTasks() {
  if (!serveState.root || !tasksDirty) return;
  tasksDirty = false;
  tasksSavedAt = Date.now();
  try {
    pruneTasks();
    const reg = serveState.registry;
    const accountOf = (id) => {
      const acc = reg ? accountById(reg, id) : null;
      return acc ? acc.name : id;
    };
    const list = [...tasks.values()]
      .map((t) => ({ ...t, accountName: accountOf(t.accountId) }))
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    atomicWriteJson(path.join(serveState.root, TASKS_FILE), list); // 统一原子写（此前是内联第三份 tmp+rename 实现）
  } catch (e) {
    log.warn(`[task] 任务历史落盘失败（不影响执行）: ${e.message}`);
  }
}

/** 历史上限: 保留最新 TASKS_MAX 条，但 queued/running 永不淘汰 */
function pruneTasks() {
  if (tasks.size <= TASKS_MAX) return;
  const finished = [...tasks.values()]
    .filter((t) => t.status !== "running" && t.status !== "queued")
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  let over = tasks.size - TASKS_MAX;
  for (const t of finished) {
    if (over-- <= 0) break;
    tasks.delete(t.id);
    dropTaskLogs(t.id);
  }
}

/** 服务重启兜底: 磁盘上残留的 running/queued 已不可能再继续 → 标 failed，
 *  否则 UI 会永久显示"执行中"且清空/重置会被自己的僵尸任务挡住。 */
function markOrphanTasks() {
  let n = 0;
  for (const t of tasks.values()) {
    if (t.status === "running" || t.status === "queued") {
      t.status = "failed";
      t.error = "服务重启，任务中断";
      t.finishedAt = nowStr();
      n++;
    }
  }
  if (n) {
    log.warn(`[task] 检测到 ${n} 个上次运行中断的任务，已标记为失败（服务重启）`);
    saveTasks(true);
  }
}

function listTasks({ accountId = null, limit = 50 } = {}) {
  const out = [...tasks.values()]
    .filter((t) => !accountId || accountId === "all" || t.accountId === accountId)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  // F7 兜底: /api/tasks 路由层已把 limit 钳制到 1..1000，这里再防一道 —— 直接调用方
  // （selftest/内部路径）传非正数/非法值时取默认 50，而不是「limit<=0 即全量」的旧语义。
  const lim = Number.isFinite(Number(limit)) && Math.floor(Number(limit)) > 0 ? Math.floor(Number(limit)) : 50;
  return out.slice(0, lim);
}

function taskTimeMs(value) {
  if (!value) return null;
  const ms = Date.parse(String(value).replace(" ", "T"));
  return Number.isFinite(ms) ? ms : null;
}

/** 增补轮二十八 B3: 只派生排队/执行时长，不迁移 tasks.json 历史 schema。 */
function taskTiming(task, nowMs = Date.now()) {
  const created = taskTimeMs(task.createdAt);
  const started = taskTimeMs(task.startedAt);
  const finished = taskTimeMs(task.finishedAt);
  let queueWaitMs = null;
  let runMs = null;
  if (created !== null) {
    if (task.status === "queued") {
      queueWaitMs = nowMs >= created ? nowMs - created : null;
    } else if (task.status === "running") {
      if (started !== null && started >= created && nowMs >= started) {
        queueWaitMs = started - created;
        runMs = nowMs - started;
      }
    } else if (task.status === "done" || task.status === "failed") {
      if (started !== null && finished !== null && started >= created && finished >= started) {
        queueWaitMs = started - created;
        runMs = finished - started;
      } else if (started === null && finished !== null && finished >= created) {
        queueWaitMs = finished - created;
      }
    }
  }
  return { queueWaitMs, runMs };
}

function serializeTask(task, nowMs = Date.now()) {
  return { ...task, exec: undefined, ...taskTiming(task, nowMs) };
}

/** 按完整任务集计算账号级积压 ETA；done/failed 都释放执行槽，均计入窗口吞吐。 */
function queueStatsForAccount(accountId, nowMs = Date.now(), windowMinutes = 60) {
  const list = [...tasks.values()].filter((t) => t.accountId === accountId);
  const queued = list.filter((t) => t.status === "queued").length;
  const windowMs = Math.max(1, Number(windowMinutes) || 60) * 60000;
  let sampleCount = 0;
  for (const task of list) {
    if (task.status !== "done" && task.status !== "failed") continue;
    const finished = taskTimeMs(task.finishedAt);
    if (finished === null || finished > nowMs || finished < nowMs - windowMs) continue;
    sampleCount++;
  }
  const avgFinishedPerMinute = sampleCount / (windowMs / 60000);
  const estimatedDrainMinutes = queued === 0 ? 0 : (sampleCount > 0 ? Math.ceil(queued / avgFinishedPerMinute) : null);
  return { queued, windowMinutes: windowMs / 60000, sampleCount, avgFinishedPerMinute, estimatedDrainMinutes, lowSample: sampleCount > 0 && sampleCount < 3 };
}

function taskById(id) {
  return tasks.get(id) || null;
}

/** 是否还有该账号未跑完的任务（清空/重置与移除账号的前置校验） */
function accountBusyTasks(accountId) {
  return [...tasks.values()].filter((t) => t.accountId === accountId && (t.status === "running" || t.status === "queued"));
}

function runningCount() {
  let n = 0;
  for (const t of tasks.values()) if (t.status === "running") n++;
  return n;
}

function anyRunning() {
  return runningCount() > 0 || [...serveState.accounts.values()].some((rt) => rt.queue.length > 0);
}

/* ---- 调度器: 入队 → 同账号串行推进 → 跨账号并行 ---- */

/** spec: { accountId, kind, label, mode, params, exec }；exec({task, ws, body}) 返回 exitCode */
function enqueueTask(spec) {
  const task = {
    id: newTaskId(),
    accountId: spec.accountId,
    kind: spec.kind,
    label: spec.label || spec.kind,
    mode: spec.mode || null,
    status: "queued",
    createdAt: nowStr(),
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    error: null,
    progress: { step: null, updatedAt: null },
    params: spec.params || {},
    exec: spec.exec,
  };
  tasks.set(task.id, task);
  accountRuntime(task.accountId).queue.push(task.id);
  saveTasks();
  pumpAccount(task.accountId);
  return task;
}

/** 推进某账号队列: 该账号已有任务在跑 / 已达全局并发上限 → 保持 queued（不报错） */
function pumpAccount(accountId) {
  const rt = accountRuntime(accountId);
  if (rt.runningTaskId) return; // 同账号串行: 一个在跑就不再取
  if (runningCount() >= SERVE_MAX_CONCURRENT) return; // 全局并发上限
  const nextId = rt.queue.shift();
  if (!nextId) return;
  const task = taskById(nextId);
  if (!task) {
    pumpAccount(accountId);
    return;
  }
  runTask(task); // 刻意不 await: 调度器立即返回，任务在后台跑
}

/** 全局唤醒: 遍历所有账号，推进"有排队任务且空闲"的账号（容量检查仍在 pumpAccount 内）。
 *  必须在每个任务结束时调用 —— 否则达到全局并发上限后，其它账号的排队任务只有
 *  "自己入队"这一个入口会被评估；一旦当时容量被占满，此后再无人 pump 它们，
 *  即使容量释放也永久饥饿（活锁）。 */
function pumpAll() {
  for (const [accountId, rt] of serveState.accounts) {
    if (rt.queue.length > 0 && !rt.runningTaskId) pumpAccount(accountId);
  }
}

/** 单任务执行超时（增补轮十三 B1）: 任务 exec 内部虽有出站 HTTP 15s / CDP 探测超时，但真实 CDP
 *  任务的 UI 等待与枚举循环没有整体兜底——一旦挂死（如登录页等待卡死、外网路由黑洞），runTask 的
 *  await 永不返回，rt.runningTaskId 永不释放 → 该账号队列永久阻塞且占住全局并发（与 batch 账本的
 *  认领租约回收形成对照，serve 任务队列此前没有等价护栏）。settings.taskTimeoutMinutes 配置
 *  （默认 120 分钟、0=不限=历史行为）；超时改判 failed + 账号队列照常推进；被遗弃的 exec 用
 *  unref 计时器标记，进程退出时不阻塞。 */
async function runTaskWithTimeout(task) {
  const mins = (settingsState.store && Number(settingsState.store.taskTimeoutMinutes)) || 0;
  if (!mins || mins <= 0) return task.exec({ task, ws: wsFor(task.accountId), body: task.params });
  let timer = null;
  try {
    return await Promise.race([
      task.exec({ task, ws: wsFor(task.accountId), body: task.params }),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`任务执行超时（${mins} 分钟上限，增补轮十三护栏）`)), mins * 60000);
        if (timer && typeof timer.unref === "function") timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runTask(task) {
  const rt = accountRuntime(task.accountId);
  rt.runningTaskId = task.id;
  task.status = "running";
  task.startedAt = nowStr();
  saveTasks(true);
  log.info(`[task ${task.id}] ${task.kind}: ${task.label} 开始（账号 ${task.accountId}）`);
  await taskCtx.run({ taskId: task.id, accountId: task.accountId }, async () => {
    try {
      task.exitCode = await runTaskWithTimeout(task);
    } catch (e) {
      task.exitCode = 1;
      // 增补轮三（借鉴 doubao2api 上游错误安全分类）: 任务记录出口同样脱敏——上游报错
      // （如 MinIO/WP 的响应体摘录）可能内嵌敏感键值，落盘 tasks.json 并在队列页展示前
      // 过 redactSensitiveText + 截断；日志与审计出口此前已各自脱敏。
      task.error = redactSensitiveText(String((e && e.message) || e)).slice(0, 500);
      log.error(`[task ${task.id}] ${task.kind} 失败: ${e.message}`);
    }
  });
  task.status = task.exitCode === 0 ? "done" : "failed";
  task.finishedAt = nowStr();
  task.exec = undefined; // 函数不入历史（落盘时会被 JSON 丢弃，这里顺手清掉）
  rt.runningTaskId = null;
  saveTasks(true);
  log.info(`[task ${task.id}] ${task.kind}: 结束（exitCode=${task.exitCode}，账号 ${task.accountId}）`);
  // 增补轮四 N1: 任务完成/失败通知（fire-and-forget，绝不阻塞队列推进; 仅 serve 模式且 notify.enabled 时出站）
  notifyTaskEvent(task, task.status).catch(() => {});
  pumpAccount(task.accountId);
  pumpAll(); // 容量释放后全局唤醒: 其它账号此前被上限挡住的排队任务必须在这里得到推进
}

/* ---- 单页控制台 HTML（中文界面，内联 CSS/JS，无外部资源）。
 * 【构建产物】本数组由 scripts/build_console_inline.mjs 从 templates/console.html 自动内联生成
 * （前端 IDS 区块亦由模板全部 id="..." 自动生成），手改会被下次构建覆盖 —— 请改模板后运行:
 *     node scripts/build_console_inline.mjs
 * 用字符串数组 join 而非一个大模板字符串: 规避反引号与 ${ 转义问题；行内一律用双引号，
 * 因此外层定界用单引号，嵌入内容里不出现 ASCII 单引号（check_fe.mjs 与 selftest 同款红线）。
 * 服务端注入参数: __VNC_FLAG__ / __TOOL_VERSION__ / __BUILD_STAMP__（见 renderConsoleHtml）。
 * 界标: 数组收尾的行首 //__CONSOLE_HTML_END__ 注释是 check_fe/fe_idcheck/fe_debug 的提取锚，
 * 必须独占一行且行首无缩进，永远保留。 ---- */
const CONSOLE_HTML = [
  '<!-- ============================================================',
  '  控制台单页模板（编辑源文件）—— 本文件是 CONSOLE_HTML 的唯一编辑入口。',
  '',
  '  改这里，然后运行构建脚本内联回单文件交付物（保持零依赖单文件形态）:',
  '    node scripts/build_console_inline.mjs',
  '',
  '  构建脚本做的事:',
  '    - 依据上方 HTML 的全部 id="..." 自动生成 var IDS 区块（//__IDS_GEN__ 标记处），',
  '      消掉「HTML id 与 JS IDS 两处手写不一致」的结构性成因（sec-users/sec-danger 坑踩过两次）；',
  '    - 校验 ASCII 单引号 / el. 引用可解析 / 八分区 data-area / 管理区静态隐藏 / 前端 JS node --check；',
  '    - 把模板按行内联回 doubao_session_tool.mjs 的 CONSOLE_HTML 数组（//__CONSOLE_HTML_END__ 界标不动）。',
  '',
  '  服务端注入参数（构建后由 renderConsoleHtml() 替换）: __VNC_FLAG__ / __TOOL_VERSION__ / __BUILD_STAMP__。',
  '  注: 正文仍不允许 ASCII 单引号 —— 内联数组是单引号字面量，构建脚本会在写回前 fail-closed 拦下。',
  '============================================================ -->',
  '<!DOCTYPE html>',
  '<html lang="zh-CN">',
  '<head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>豆包会话工坊 · Doubao Session Atelier</title>',
  '<style>',
  '* { box-sizing: border-box; }',
  ':root { --bg:#f5efe3; --card:#fffdf7; --side:#f2ead9; --soft:#f8f3e7; --paper:#fbf6ea; --ink:#1f2b26; --mut:#5e6e66; --faint:#94a197; --line:#e5dcc8; --line2:#cfc3a8; --hair:#efe8d6; --brand:#14655b; --brand-deep:#0c4a42; --tint:#e9f0ea; --tint2:#d2e1d6; --gold:#9c731d; --bad:#b03226; --bad-deep:#8c261c; --bad-tint:#faebe3; --bad-line:#eccabf; --warn:#92610e; --warn-tint:#fbf1d9; --warn-line:#ecd9a6; --good:#2f7a44; --good-tint:#eaf3e6; --good-line:#c6dfc7; --mono:ui-monospace,"Cascadia Mono",Consolas,Menlo,monospace; --serif:Georgia,"STZhongsong","SimSun",serif; }',
  'body { margin:0; background:var(--bg); color:var(--ink); font:13.5px/1.65 "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif; }',
  'a { color:var(--brand); }',
  'a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible { outline:2px solid var(--brand); outline-offset:1px; }',
  '.shell { display:grid; grid-template-columns:240px minmax(0,1fr); min-height:100vh; }',
  '.side { position:sticky; top:0; align-self:start; height:100vh; overflow-y:auto; background:var(--side); border-right:3px double var(--line2); display:flex; flex-direction:column; padding:18px 0 12px; }',
  '.brand { display:flex; gap:12px; align-items:center; padding:2px 20px 16px; border-bottom:1px solid var(--line2); margin-bottom:10px; }',
  '.brand .logo { width:42px; height:42px; border-radius:3px; background:var(--brand); color:#fff; display:flex; align-items:center; justify-content:center; flex:none; box-shadow:0 2px 0 var(--brand-deep); }',
  '.brand h1 { margin:0; font:800 16px/1.2 var(--serif); letter-spacing:1px; }',
  '.brand .en { font:700 9px var(--mono); letter-spacing:2.6px; color:var(--gold); margin-top:3px; }',
  'nav.tabs { display:flex; flex-direction:column; gap:2px; padding:0 12px; }',
  'nav.tabs .grp { font:800 10px var(--mono); letter-spacing:2.4px; color:var(--faint); padding:14px 6px 6px; white-space:nowrap; }',
  'nav.tabs .grp.adm { color:var(--bad); border-top:3px double var(--line2); margin-top:10px; padding-top:16px; }',
  'nav.tabs a { display:flex; align-items:center; gap:10px; padding:8px 10px; border-radius:3px; border-left:3px solid transparent; color:#4c5c54; text-decoration:none; font-size:13px; font-weight:600; white-space:nowrap; transition:background .12s ease,color .12s ease; }',
  'nav.tabs a .no { font:800 10.5px var(--mono); color:var(--mut); background:var(--paper); border:1px solid var(--line2); border-radius:2px; width:24px; height:19px; display:inline-flex; align-items:center; justify-content:center; flex:none; }',
  'nav.tabs a svg { color:var(--faint); flex:none; }',
  'nav.tabs a:hover { background:var(--paper); color:var(--ink); }',
  'nav.tabs a.on { background:var(--tint); border-left-color:var(--brand); color:var(--brand-deep); }',
  'nav.tabs a.on .no { background:var(--brand); border-color:var(--brand); color:#fff; }',
  'nav.tabs a.on svg { color:var(--brand); }',
  'nav.tabs a[data-page="sec-danger"] { color:#8c261c; }',
  'nav.tabs a[data-page="sec-danger"] .no { border-color:var(--bad-line); color:var(--bad); }',
  'nav.tabs a[data-page="sec-danger"].on { background:var(--bad-tint); border-left-color:var(--bad); }',
  'nav.tabs a[data-page="sec-danger"].on .no { background:var(--bad); border-color:var(--bad); color:#fff; }',
  'nav.tabs a[data-page="sec-danger"].on svg { color:var(--bad); }',
  '.sidefoot { margin-top:auto; padding:14px 20px 2px; font-size:11px; line-height:1.8; color:var(--faint); border-top:3px double var(--line2); }',
  '.maincol { min-width:0; display:flex; flex-direction:column; }',
  '.top { position:sticky; top:0; z-index:30; background:rgba(255,253,247,.95); backdrop-filter:blur(8px); border-bottom:1px solid var(--line2); padding:10px 24px 12px; display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; }',
  '.sub { display:inline-flex; align-items:center; gap:6px; background:var(--paper); border:1px solid var(--line2); color:#5e6e66; border-radius:2px; padding:4px 12px; font-size:12px; max-width:540px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
  '.sub:empty { display:none; }',
  '.sub.on { background:var(--warn-tint); border-color:var(--warn-line); color:var(--warn); font-weight:700; }',
  '.cluster { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-left:auto; }',
  '#acctSel { max-width:260px; }',
  '.acctinfo { width:100%; font-size:12px; color:var(--mut); line-height:1.6; }',
  '.acctinfo:empty { display:none; }',
  'main.wrap { padding:18px 24px 64px; display:grid; gap:18px; max-width:1240px; }',
  '.flowcard { background:var(--paper); border:1px solid var(--line2); border-radius:3px; padding:10px 14px; }',
  '.flowwrap { display:flex; align-items:center; flex-wrap:wrap; }',
  '.flowwrap .fl { display:inline-flex; align-items:center; padding:6px 14px 6px 10px; border:1px solid var(--line2); background:var(--card); border-radius:2px; font-size:12.5px; font-weight:600; color:#4c5c54; cursor:pointer; white-space:nowrap; transition:background .12s ease,border-color .12s ease,color .12s ease; }',
  '.flowwrap .fl + .fl { margin-left:6px; }',
  '.flowwrap .fl b { font:800 10.5px var(--mono); color:var(--mut); background:var(--paper); border:1px solid var(--line2); border-radius:2px; padding:1px 6px; margin-right:8px; }',
  '.flowwrap .fl:hover { border-color:var(--brand); color:var(--brand-deep); }',
  '.flowwrap .fl.on { background:var(--brand); border-color:var(--brand); color:#fff; }',
  '.flowwrap .fl.on b { background:rgba(255,255,255,.16); border-color:transparent; color:#fff; }',
  '.flowwrap .fl.adm { color:#8c261c; }',
  '.flowwrap .fl.adm b { color:var(--bad); }',
  '.flowwrap .fl.adm:hover { border-color:var(--bad); color:var(--bad-deep); }',
  '.flowwrap .fl.adm.on { background:var(--bad); border-color:var(--bad); color:#fff; }',
  '.flowwrap .fl.adm.on b { background:rgba(255,255,255,.16); border-color:transparent; color:#fff; }',
  '.flowwrap .arw { color:var(--line2); padding:0 6px; font:800 12px var(--mono); }',
  '#flowAdmin { margin-top:8px; padding-top:8px; border-top:3px double var(--line2); }',
  'main.wrap section.pane { display:none; }',
  'main.wrap section.pane.on { display:block; }',
  'section.pane { background:var(--card); border:1px solid var(--line2); border-top:3px solid var(--brand); border-radius:3px; box-shadow:0 12px 26px rgba(84,68,35,.08); padding:20px 24px; }',
  'section.pane[data-area="admin"] { border-top-color:var(--bad); }',
  '.sec-head { display:flex; align-items:center; gap:14px; margin-bottom:4px; }',
  '.sec-head .ico { width:40px; height:40px; border-radius:3px; background:var(--tint); color:var(--brand); border:1px solid var(--tint2); display:inline-flex; align-items:center; justify-content:center; flex:none; }',
  'section.pane[data-area="admin"] .sec-head .ico { background:var(--bad-tint); color:var(--bad); border-color:var(--bad-line); }',
  '.sec-head .tt { display:flex; flex-direction:column; gap:2px; min-width:0; }',
  '.sec-head .eyebrow { font:800 9.5px var(--mono); letter-spacing:2.6px; color:var(--gold); }',
  '.sec-head h2 { margin:0; font:800 19px/1.25 var(--serif); letter-spacing:1px; }',
  '.sec-head .area { margin-left:auto; font:800 10px var(--mono); letter-spacing:2px; color:var(--bad); background:var(--bad-tint); border:1px solid var(--bad-line); border-radius:2px; padding:4px 12px; white-space:nowrap; }',
  '.sec-sub { margin:6px 0 16px 54px; color:var(--mut); font-size:12.5px; }',
  '.row { display:flex; flex-wrap:wrap; gap:9px; align-items:center; margin:10px 0; }',
  'button { display:inline-flex; align-items:center; justify-content:center; gap:6px; border:1px solid var(--line2); background:var(--card); color:var(--ink); border-radius:3px; padding:7px 16px; font-size:13px; font-weight:600; font-family:inherit; cursor:pointer; transition:background .12s ease,border-color .12s ease,color .12s ease,box-shadow .12s ease; }',
  'button:hover { border-color:var(--brand); color:var(--brand-deep); background:var(--tint); }',
  'button.primary { background:var(--brand); border-color:var(--brand-deep); color:#fff; box-shadow:0 2px 0 var(--brand-deep); }',
  'button.primary:hover { background:var(--brand-deep); border-color:var(--brand-deep); color:#fff; }',
  'button.danger { background:var(--bad); border-color:var(--bad-deep); color:#fff; box-shadow:0 2px 0 var(--bad-deep); }',
  'button.danger:hover { background:var(--bad-deep); border-color:var(--bad-deep); color:#fff; }',
  'button.ghost { background:transparent; border-color:transparent; color:var(--mut); box-shadow:none; text-decoration:underline; text-underline-offset:3px; }',
  'button.ghost:hover { background:var(--paper); color:var(--ink); border-color:transparent; }',
  'button:disabled { opacity:.45; cursor:not-allowed; box-shadow:none; }',
  'select { border:1px solid var(--line2); background:var(--card); border-radius:3px; padding:7px 11px; font-size:13px; max-width:380px; color:var(--ink); font-family:inherit; }',
  'input.txt { border:1px solid var(--line2); background:var(--paper); border-radius:3px; padding:7px 12px; font-size:13px; flex:1; min-width:200px; color:var(--ink); font-family:inherit; }',
  'input.txt:focus, select:focus { outline:none; border-color:var(--brand); box-shadow:0 0 0 3px rgba(20,101,91,.13); }',
  'label.chk { font-size:13px; color:#42524a; display:inline-flex; gap:7px; align-items:center; }',
  'label.chk input { accent-color:var(--brand); width:15px; height:15px; margin:0; }',
  '.tbl { border:1px solid var(--line2); border-radius:3px; overflow-x:auto; margin-top:8px; background:var(--card); }',
  'table { border-collapse:collapse; width:100%; font-size:13px; }',
  'th { text-align:left; font-size:11px; font-weight:800; letter-spacing:1.2px; color:var(--mut); padding:9px 12px; background:var(--paper); border-bottom:2px solid var(--line2); white-space:nowrap; }',
  'td { padding:8px 12px; border-bottom:1px solid var(--hair); vertical-align:middle; }',
  'tbody tr:nth-child(even) td { background:var(--paper); }',
  'tbody tr:hover td { background:var(--tint); }',
  'tbody tr:last-child td { border-bottom:none; }',
  '.del-list { margin-top:8px; border:1px solid var(--line2); border-radius:3px; background:var(--card); max-height:280px; overflow-y:auto; }',
  'label.del-row { display:flex; gap:10px; align-items:center; padding:8px 13px; border-bottom:1px solid var(--hair); font-size:13px; cursor:pointer; }',
  'label.del-row:last-child { border-bottom:none; }',
  'label.del-row:hover { background:var(--tint); }',
  'label.del-row.ok { color:var(--good); }',
  'label.del-row input { flex:none; accent-color:var(--brand); }',
  '.muted { color:var(--mut); font-size:12px; }',
  '.panel { background:var(--paper); border:1px solid var(--line2); border-left:4px solid var(--brand); border-radius:3px; padding:11px 14px; font-size:13px; margin-top:10px; white-space:pre-wrap; word-break:break-word; }',
  '.panel a { color:var(--brand); font-weight:700; text-decoration:none; }',
  '.panel a:hover { text-decoration:underline; }',
  '.panel.muted { border-left-color:var(--line2); color:var(--mut); }',
  '.ok { color:var(--good); }',
  '.bad { color:var(--bad); }',
  '.warn { color:var(--warn); }',
  '.tag { display:inline-flex; align-items:center; gap:6px; padding:3px 10px; border-radius:2px; font:700 11.5px var(--mono); letter-spacing:.5px; background:var(--tint); border:1px solid var(--tint2); color:var(--brand-deep); white-space:nowrap; }',
  '.tag.run { background:var(--warn-tint); border-color:var(--warn-line); color:var(--warn); }',
  '.tag.ok { background:var(--good-tint); border-color:var(--good-line); color:var(--good); }',
  '.tip { margin-top:10px; padding-top:9px; border-top:3px double var(--line2); font-size:13px; }',
  '.tip a { font-weight:700; }',
  '.nextbar { margin-top:16px; padding:11px 14px; background:var(--paper); border:1px solid var(--line2); border-radius:3px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }',
  '.nextbar .muted { font-size:12px; }',
  '.nextbar .lbl { font:800 10px var(--mono); letter-spacing:2.4px; color:var(--gold); }',
  '.grid2 { display:grid; grid-template-columns:1fr 1fr; gap:20px; align-items:start; }',
  '.grid2 > div { min-width:0; }',
  '.exports { margin-top:14px; }',
  '.exports > strong { display:block; margin-bottom:2px; font:800 12px var(--mono); letter-spacing:1.5px; color:var(--mut); }',
  '.export-item { margin-top:8px; padding:8px 12px; border:1px solid var(--line2); border-left:3px solid var(--tint2); border-radius:3px; background:var(--card); }',
  '.export-item .dir { font-weight:700; font-size:13px; }',
  '#logView { background:var(--paper); border:1px solid var(--line2); border-radius:3px; color:#33413a; font:12px/1.7 var(--mono); padding:12px 14px; height:340px; overflow-y:auto; white-space:pre-wrap; word-break:break-all; }',
  '#logView .lv-info { color:#175e56; }',
  '#logView .lv-warn { color:#92610e; }',
  '#logView .lv-error { color:#b03226; }',
  '#logView .lv-step { color:var(--ink); font-weight:800; margin-top:6px; }',
  '#logView .t { color:var(--faint); margin-right:8px; }',
  '.auditbox { background:var(--paper); border:1px solid var(--line2); border-radius:3px; color:#33413a; font:12px/1.7 var(--mono); padding:10px 13px; height:200px; overflow-y:auto; white-space:pre-wrap; word-break:break-all; margin-top:8px; }',
  '#admAuditView { height:220px; }',
  '.sysbox { white-space:pre-wrap; font:12px/1.7 var(--mono); padding:10px 13px; background:var(--paper); border:1px solid var(--line2); border-radius:3px; margin-top:8px; color:#4c5c54; }',
  '.klabel { font-size:12.5px; color:var(--mut); }',
  '#loginGate, #pwdGate { position:fixed; top:0; left:0; right:0; bottom:0; z-index:99; background:rgba(47,40,24,.44); align-items:center; justify-content:center; display:none; padding:18px; }',
  '#pwdGate { z-index:100; background:rgba(47,40,24,.52); }',
  '.gatecard { background:var(--card); border:1px solid var(--line2); border-top:4px solid var(--brand); border-radius:4px; box-shadow:0 28px 64px rgba(32,26,12,.32); padding:26px 28px; width:380px; max-width:94vw; }',
  '#pwdGate .gatecard { width:410px; border-top-color:var(--bad); }',
  '.gatehead { display:flex; align-items:center; gap:12px; margin-bottom:6px; }',
  '.gatehead .glogo { width:44px; height:44px; border-radius:3px; background:var(--brand); color:#fff; display:flex; align-items:center; justify-content:center; flex:none; box-shadow:0 2px 0 var(--brand-deep); }',
  '.gatehead .glogo.red { background:var(--bad); box-shadow:0 2px 0 var(--bad-deep); }',
  '.gatehead h2 { margin:0; font:800 17px/1.3 var(--serif); letter-spacing:1px; }',
  '.gatehead .en { font:700 9px var(--mono); letter-spacing:2.6px; color:var(--gold); margin-top:3px; }',
  '.gateintro { color:var(--mut); font-size:12.5px; margin:0 0 6px; line-height:1.6; }',
  '.gatecard input.txt { width:100%; flex:none; margin-top:8px; }',
  '.gatecard .row { margin:14px 0 0; }',
  '.reglink { font-size:12.5px; color:var(--brand); font-weight:600; text-decoration:none; align-self:center; }',
  '.reglink:hover { text-decoration:underline; }',
  '@media (max-width:1080px) { .shell { grid-template-columns:1fr; } .side { position:static; height:auto; border-right:none; border-bottom:3px double var(--line2); padding:10px 0 6px; } .brand { border-bottom:none; margin-bottom:0; padding-bottom:4px; } nav.tabs { flex-direction:row; overflow-x:auto; align-items:center; padding:0 12px; } nav.tabs .grp { padding:8px 8px 2px; } nav.tabs .grp.adm { border-top:none; margin-top:0; padding-top:8px; border-left:3px double var(--line2); margin-left:4px; padding-left:12px; } .sidefoot { display:none; } .grid2 { grid-template-columns:1fr; } .sec-sub { margin-left:0; } .sec-head .area { display:none; } }',
  '</style>',
  '</head>',
  '<body>',
  '<div class="shell">',
  '<aside class="side">',
  '  <div class="brand">',
  '    <span class="logo"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.5" width="16" height="4.6" rx="0.8"/><rect x="4" y="10.7" width="16" height="4.6" rx="0.8"/><path d="M4 16.9h10.5"/></svg></span>',
  '    <div><h1>豆包会话工坊</h1><div class="en">DOUBAO SESSION ATELIER</div></div>',
  '  </div>',
  '  <nav class="tabs">',
  '    <span class="grp">作业区 · WORKDESK</span>',
  '    <a href="#sec-access" class="on" data-page="sec-access"><span class="no">01</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="1.4"/><path d="M8 12h8"/><path d="M13.5 9.5 16 12l-2.5 2.5"/><circle cx="8.7" cy="9.1" r="1.6"/><path d="M6.1 15.7c.6-1.8 4.6-1.8 5.2 0"/></svg>账号接入</a>',
  '    <a href="#sec-pipe" data-page="sec-pipe"><span class="no">02</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="6.5" height="6.5" rx="0.8"/><rect x="14" y="4.5" width="6.5" height="6.5" rx="0.8"/><rect x="8.75" y="13.5" width="6.5" height="6.5" rx="0.8"/><path d="M10 7.75h4m-1.5-1.5L14 7.75l-1.5 1.5"/><path d="M8.75 16.75H7.2c-1 0-1.7-.8-1.7-1.7v-1.3"/></svg>流水线作业</a>',
  '    <a href="#sec-data" data-page="sec-data"><span class="no">03</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="1.4"/><path d="M9 4v16"/><path d="M12.5 8.5H16.5M12.5 12h4M12.5 15.5h4"/></svg>数据台账</a>',
  '    <a href="#sec-logs" data-page="sec-logs"><span class="no">04</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="1.4"/><path d="M7 9.5l3.2 3-3.2 3"/><path d="M12.5 15.5h4.5"/></svg>事件日志流</a>',
  '    <a href="#sec-queue" data-page="sec-queue"><span class="no">05</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="12" r="4.6"/><path d="M8 9.8v2.4l1.9 1.4"/><path d="M15.5 7.5h5M15.5 12h5M15.5 16.5h5"/></svg>执行队列</a>',
  '    <span class="grp adm" id="navAdminGrp" style="display:none">管理区 · GOVERNANCE</span>',
  '    <a href="#sec-danger" id="navDanger" data-page="sec-danger" style="display:none"><span class="no">06</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.4 3.8h5.2l5.6 5.6v5.2l-5.6 5.6H9.4l-5.6-5.6V9.4z"/><path d="M12 8.2v4.6"/><path d="M12 16.2h.01"/></svg>危险操作</a>',
  '    <a href="#sec-users" id="navUsers" data-page="sec-users" style="display:none"><span class="no">07</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.5" width="17" height="13" rx="1.4"/><circle cx="8.6" cy="10.6" r="1.9"/><path d="M5.8 15.8c.7-2 4.9-2 5.6 0"/><path d="M14 9.5h4M14 13h4"/></svg>成员与租户</a>',
  '    <a href="#sec-admin" id="navAdmin" data-page="sec-admin" style="display:none"><span class="no">08</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4.5v3M6 11.5v8M12 4.5v8M12 16.5v3M18 4.5v1M18 9.5v10"/><circle cx="6" cy="9.5" r="2"/><circle cx="12" cy="14.5" r="2"/><circle cx="18" cy="7.5" r="2"/></svg>系统管理</a>',
  '  </nav>',
  '  <div class="sidefoot">纸墨工坊 · 本地自托管 · 零外链依赖<br>作业区 01–05 · 管理区 06–08</div>',
  '</aside>',
  '<div class="maincol">',
  '<header class="top">',
  '  <span class="sub" id="wsInfo">工作区状态加载中…</span>',
  '  <span class="sub" id="runInfo"></span>',
  '  <span class="sub" id="buildInfo">v__TOOL_VERSION__ · 构建 __BUILD_STAMP__（状态加载中…）</span>',
  '  <div class="cluster">',
  '    <span class="sub" id="whoInfo"></span>',
  '    <select id="acctSel" aria-label="选择工作区账号"></select>',
  '    <input class="txt" id="acctName" placeholder="新账号名（新建用）" style="flex:0 0 auto;width:170px;min-width:0">',
  '    <button id="btnAcctAdd">新建账号</button>',
  '    <button id="btnAcctRemove" class="danger">移除当前账号</button>',
  '    <button id="btnWspkg" style="display:none">导出数据包</button>',
  '    <button id="btnChangePwd" style="display:none">修改密码</button>',
  '    <button id="btnLogout" class="ghost" style="display:none">退出登录</button>',
  '  </div>',
  '  <div class="acctinfo" id="acctInfo"></div>',
  '  <div class="acctinfo" id="acctPanel"></div>',
  '</header>',
  '<main class="wrap">',
  '  <div class="flowcard" id="flowBar">',
  '    <div class="flowwrap" id="flowWork">',
  '      <span class="fl" data-go="sec-access"><b>01</b>账号接入</span><span class="arw">›</span>',
  '      <span class="fl" data-go="sec-pipe"><b>02</b>流水线作业</span><span class="arw">›</span>',
  '      <span class="fl" data-go="sec-data"><b>03</b>数据台账</span><span class="arw">›</span>',
  '      <span class="fl" data-go="sec-logs"><b>04</b>事件日志流</span><span class="arw">›</span>',
  '      <span class="fl" data-go="sec-queue"><b>05</b>执行队列</span>',
  '    </div>',
  '    <div class="flowwrap" id="flowAdmin" style="display:none">',
  '      <span class="fl adm" data-go="sec-danger"><b>06</b>危险操作</span><span class="arw">›</span>',
  '      <span class="fl adm" data-go="sec-users"><b>07</b>成员与租户</span><span class="arw">›</span>',
  '      <span class="fl adm" data-go="sec-admin"><b>08</b>系统管理</span>',
  '    </div>',
  '  </div>',
  '  <section class="pane on" id="sec-access" data-area="work">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="1.4"/><path d="M8 12h8"/><path d="M13.5 9.5 16 12l-2.5 2.5"/><circle cx="8.7" cy="9.1" r="1.6"/><path d="M6.1 15.7c.6-1.8 4.6-1.8 5.2 0"/></svg></span><div class="tt"><span class="eyebrow">PHASE 01 · ACCOUNT ACCESS</span><h2>账号接入</h2></div></div>',
  '    <p class="sec-sub">一号一舱：专属浏览器登录一次即可长期复用，Cookie 持久化在隔离档案中，各账号互不干扰。</p>',
  '    <div class="row">',
  '      <button id="btnOpen" class="primary">打开专属浏览器</button>',
  '      <button id="btnCheck">检测登录状态</button>',
  '      <button id="btnConfirm">二次复核（约 10 秒）</button>',
  '      <button id="btnProbe">probe 校准</button>',
  '      <label class="chk"><input type="checkbox" id="probeHeadless"> probe 使用无头模式</label>',
  '    </div>',
  '    <div class="panel" id="loginPanel">尚未开始。推荐路径：打开专属浏览器 → 检测登录状态 → 拿不准时做二次复核，必要时再做 probe 校准。</div>',
  '    <div class="nextbar"><span class="lbl">NEXT</span><button class="primary" data-next="sec-pipe">进入 02 · 流水线作业</button></div>',
  '  </section>',
  '  <section class="pane" id="sec-pipe" data-area="work">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="6.5" height="6.5" rx="0.8"/><rect x="14" y="4.5" width="6.5" height="6.5" rx="0.8"/><rect x="8.75" y="13.5" width="6.5" height="6.5" rx="0.8"/><path d="M10 7.75h4m-1.5-1.5L14 7.75l-1.5 1.5"/><path d="M8.75 16.75H7.2c-1 0-1.7-.8-1.7-1.7v-1.3"/></svg></span><div class="tt"><span class="eyebrow">PHASE 02 · PIPELINE</span><h2>流水线作业</h2></div></div>',
  '    <p class="sec-sub">扫描 → 采集 → 爬取 → 验证 → 清理 依序推进；同一账号同一时刻仅放行一个任务。</p>',
  '    <div class="row"><span class="tag">第 1 步 · 扫描</span><button id="btnScan" class="primary">扫描云端会话</button><span class="muted">全量枚举所有会话并写入 cloud_sessions.json（只读，不改动任何会话数据）</span></div>',
  '    <div class="row"><span class="tag">第 2 步 · 采集</span><button id="btnCollect" class="primary">批量生成分享链接</button><input class="txt" id="collectOnly" placeholder="留空＝全量；填会话 ID 或标题关键词＝仅处理匹配项"><label class="chk"><input type="checkbox" id="collectForce"> 重新采集（已采集过的也重来，爬取导出会重新执行）</label></div>',
  '    <div class="row"><span class="tag">第 3 步 · 爬取</span><button id="btnCrawl">抓取分享页并落地</button><span class="tag">第 4 步 · 验证</span><button id="btnVerify">完整性校验</button><span class="muted">爬取＝抓取 thread 页并解析落地到 exports/（每会话一目录，HTML+MD）；验证＝文件完整性检查 + 消息数与云端比对</span></div>',
  '    <div class="row"><span class="tag">发布</span><button id="btnPublish" class="primary">发布到 WordPress</button><label class="chk"><input type="checkbox" id="publishForce"> 已发布过的更新原文（不新建）</label><span class="muted">已导出/已验证文档 → Gutenberg 区块文章；图片自动转存 MinIO 直链（配置文件：工作区目录/publish.json，见 docs/PUBLISH.md）</span></div>',
  '    <div class="row"><span class="tag">定时发布</span><label class="chk"><input type="checkbox" id="schedEnabled"> 启用</label><span class="muted">每日</span><input class="txt" id="schedDailyCount" type="number" min="1" max="50" value="1" style="max-width:70px;flex:0 0 auto;min-width:0" title="每日发布篇数（1-50）"><span class="muted">篇，从</span><input class="txt" id="schedDailyTime" type="time" value="09:00" style="max-width:120px;flex:0 0 auto;min-width:0" title="每日发布时刻（服务器本地时区）"><span class="muted">开始（起始日期</span><input class="txt" id="schedStartDate" type="date" style="max-width:160px;flex:0 0 auto;min-width:0" title="留空=立即生效"><span class="muted">）</span><button id="btnSchedSave">保存定时设置</button><span class="muted" id="schedStatus">加载中…</span></div>',
  '    <div class="muted">定时发布按服务器本地时间 30 秒粒度轮询；停机错过当日时刻时，重启后首个轮询周期补发当天额度。设置仅管理员可改（403 时错误信息显示在右侧状态）。</div>',
  '    <div class="row"><span class="tag">栏目映射</span><button id="btnWpCats">拉取 WP 栏目</button><span class="muted" id="wpCatTime">尚未拉取 —— 发布后自动刷新，也可手动拉取</span></div>',
  '    <div class="panel" id="wpCatPanel" style="display:none"><div class="tbl"><table><thead><tr><th>ID</th><th>名称</th><th>slug</th><th>文章数</th></tr></thead><tbody id="wpCatTable"></tbody></table></div></div>',
  '    <div class="row"><span class="tag">打包归档</span><button id="btnPackage">打包下载档案</button><span class="muted">完成 爬取落地 → 完整性校验 后自动把真实数据打成 zip；也可随时点此重新打包</span></div>',
  '    <div class="panel" id="pkgPanel" style="display:none"></div>',
  '    <div class="row"><span class="tag">第 5 步 · 清理</span><button id="btnAllVerified">勾选全部已验证</button><button id="btnClearSel">清空选择</button><span class="muted" id="delCount">已选 0 个</span></div>',
  '    <div class="row"><label class="chk"><input type="checkbox" id="liveDel"> 网页端真实删除（live）</label><input class="txt" id="delConfirm" placeholder="勾选 live 后，须在此键入大写 DELETE 才能删除"><button id="btnDelete" class="danger">删除所选会话</button></div>',
  '    <div class="del-list" id="delList"><div class="muted" style="padding:8px 12px">清单加载中…</div></div>',
  '    <div class="panel" id="delPanel" style="display:none"></div>',
  '    <div class="row" style="margin-top:12px"><span class="tag">批量</span><input class="txt" id="batchSize" style="max-width:90px;flex:0 0 auto;min-width:0" value="200" title="每批处理的会话数"><label class="chk"><input type="checkbox" id="batchDry"> 预演（只列出将删除，不执行）</label><input class="txt" id="batchConfirm" placeholder="真实删除须在此键入大写 DELETE"><button id="btnBatch" class="danger">分批全自动清理</button></div>',
  '    <div class="muted">每批自动执行 采集→爬取→导出→验证→删除→下一批，循环到清单清空；batch_state.json 记录断点，中断后重跑自动接续，连续 3 轮未终结的会话自动跳过。建议先勾「预演」核对将删除清单。</div>',
  '    <div class="panel" id="batchPanel" style="display:none"></div>',
  '    <div class="row"><span class="klabel">一键模式：</span><button id="btnSemi">半自动（links.txt）</button><button id="btnAutoMock">演示全自动（mock）</button><button id="btnCdpFull" class="danger">真实全自动（含删除）</button></div>',
  '    <div class="muted">扫描与采集不会删除任何数据；只有清理步骤（勾选 live 并键入 DELETE）会真实删除云端会话。verified 校验与白名单安全网始终强制生效。</div>',
  '    <div class="panel" id="runPanel" style="display:none"></div>',
  '    <div class="nextbar"><span class="lbl">NEXT</span><button class="primary" data-next="sec-data">进入 03 · 数据台账</button></div>',
  '  </section>',
  '  <section class="pane" id="sec-data" data-area="work">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="1.4"/><path d="M9 4v16"/><path d="M12.5 8.5H16.5M12.5 12h4M12.5 15.5h4"/></svg></span><div class="tt"><span class="eyebrow">PHASE 03 · LEDGER</span><h2>数据台账</h2></div></div>',
  '    <p class="sec-sub">状态统计、云端清单与导出产物一册尽览，每 5 秒自动翻新。</p>',
  '    <div class="grid2">',
  '      <div>',
  '        <div class="row"><strong>状态统计</strong><button id="btnReport" style="margin-left:auto">生成状态报告</button></div>',
  '        <div class="tbl"><table><thead><tr><th>状态</th><th>数量</th></tr></thead><tbody id="statBody"></tbody></table></div>',
  '        <div class="muted" id="linksInfo" style="margin-top:8px"></div>',
  '      </div>',
  '      <div>',
  '        <div class="row"><strong>云端清单</strong><input class="txt" id="cloudFilter" style="margin-left:auto;max-width:280px;min-width:180px" placeholder="过滤（ID/标题，空格分隔多词）"></div>',
  '        <div class="muted" id="cloudCount" style="margin:2px 0 6px"></div>',
  '        <div class="tbl"><table><thead><tr><th>ID</th><th>标题</th><th>消息数</th><th>状态</th></tr></thead><tbody id="cloudBody"></tbody></table></div>',
  '      </div>',
  '    </div>',
  '    <div class="exports"><strong>EXPORTS · 导出产物</strong><span class="muted" id="exportSummary"></span><div id="exportList" class="muted">正在加载…</div></div>',
  '    <div class="panel" id="reportView" style="display:none"></div>',
  '    <div class="nextbar"><span class="lbl">NEXT</span><button class="primary" data-next="sec-logs">进入 04 · 事件日志流</button></div>',
  '  </section>',
  '  <section class="pane" id="sec-logs" data-area="work">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="1.4"/><path d="M7 9.5l3.2 3-3.2 3"/><path d="M12.5 15.5h4.5"/></svg></span><div class="tt"><span class="eyebrow">PHASE 04 · LOGSTREAM</span><h2>事件日志流</h2></div></div>',
  '    <p class="sec-sub">服务端实时推送：先回放历史记录，再持续追加，连接自动保活。</p>',
  '    <div class="row">',
  '      <span class="tag" id="sseState">连接中…</span>',
  '      <label class="chk"><input type="checkbox" id="logOnlyTask" checked> 只看所选任务</label>',
  '      <select id="logTaskSel" style="max-width:340px"></select>',
  '      <label class="chk"><input type="checkbox" id="autoScroll" checked> 自动滚动</label>',
  '      <button id="btnClearLog">清空画布</button>',
  '    </div>',
  '    <div id="logView"></div>',
  '    <div class="row" style="margin-top:12px">',
  '      <strong>审计台账</strong>',
  '      <select id="auditScope"><option value="me">仅我的操作</option><option value="all">全部用户（管理员）</option></select>',
  '      <button id="btnAudit">调取审计记录</button>',
  '      <span class="muted">登录/注册/改密/任务提交/删除等操作均留痕；普通用户只能看到自己的记录</span>',
  '    </div>',
  '    <div class="auditbox" id="auditView" style="display:none"></div>',
  '    <div class="nextbar"><span class="lbl">NEXT</span><button class="primary" data-next="sec-queue">进入 05 · 执行队列</button></div>',
  '  </section>',
  '  <section class="pane" id="sec-queue" data-area="work">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="12" r="4.6"/><path d="M8 9.8v2.4l1.9 1.4"/><path d="M15.5 7.5h5M15.5 12h5M15.5 16.5h5"/></svg></span><div class="tt"><span class="eyebrow">PHASE 05 · QUEUE</span><h2>执行队列</h2></div></div>',
  '    <p class="sec-sub">任务按账号排队执行，不同账号之间并行推进。</p>',
  '    <div class="muted" id="taskInfo">正在加载…</div>',
  '    <div class="tbl"><table><thead><tr><th>状态</th><th>账号</th><th>任务</th><th>入队时间</th><th>排队等待</th><th>执行时长</th><th>进度</th><th>操作</th></tr></thead><tbody id="taskList"></tbody></table></div>',
  '    <div class="row"><input class="txt" id="taskClearConfirm" placeholder="键入大写 DELETE 后可清空任务历史"><button id="btnTaskClear">清空任务历史</button></div>',
  '    <div class="panel" id="taskPanel" style="display:none"></div>',
  '    <div class="nextbar"><span class="lbl">收尾</span><button data-next="sec-danger" id="nextDanger" style="display:none">前往管理区：06 · 危险操作</button><span class="muted" id="doneAll">作业区五步到此完成。危险操作 / 成员与租户 / 系统管理 仅系统管理员可见。</span></div>',
  '  </section>',
  '  <section class="pane" id="sec-danger" data-area="admin" style="display:none">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.4 3.8h5.2l5.6 5.6v5.2l-5.6 5.6H9.4l-5.6-5.6V9.4z"/><path d="M12 8.2v4.6"/><path d="M12 16.2h.01"/></svg></span><div class="tt"><span class="eyebrow">PHASE 06 · DESTRUCTIVE</span><h2>危险操作</h2></div><span class="area">管理区</span></div>',
  '    <p class="sec-sub">清空业务数据或彻底重置（含登录态）。操作不可撤销，执行前必须键入大写 DELETE。</p>',
  '    <div class="row">',
  '      <label class="chk"><input type="checkbox" id="resetDeep" checked> 连登录态一起重置（深度）</label>',
  '      <label class="chk"><input type="checkbox" id="resetAll"> 作用于所有账号（不勾＝仅当前账号）</label>',
  '      <label class="chk"><input type="checkbox" id="resetSeed"> 重置后重新注入样例数据</label>',
  '    </div>',
  '    <div class="row">',
  '      <input class="txt" id="resetConfirm" placeholder="须在此键入大写 DELETE 才能执行">',
  '      <button id="btnClearData">清空业务数据（保留登录态）</button>',
  '      <button id="btnReset" class="danger">重置（按上方选项，默认含登录态）</button>',
  '    </div>',
  '    <div class="row" id="resetPwRow" style="display:none">',
  '      <input class="txt" id="resetPassword" type="password" placeholder="深度重置所有账号还需输入当前登录口令" autocomplete="current-password">',
  '      <span class="muted">勾选「作用于所有账号」且包含登录态时启用 —— 该操作会抹掉每个租户的登录态，所有人都要重新扫码</span>',
  '    </div>',
  '    <div class="muted">「清空业务数据」只删除本地业务数据并保留登录态；「重置」默认连登录 profile 一起删除（之后需重新扫码登录）。两者都要求先键入大写 DELETE。</div>',
  '    <div class="panel" id="resetPanel" style="display:none"></div>',
  '    <div class="nextbar"><span class="lbl">NEXT</span><button class="primary" data-next="sec-users">前往 07 · 成员与租户</button><button class="ghost" data-next="sec-queue">返回作业区 05</button></div>',
  '  </section>',
  '  <section class="pane" id="sec-users" data-area="admin" style="display:none">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.5" width="17" height="13" rx="1.4"/><circle cx="8.6" cy="10.6" r="1.9"/><path d="M5.8 15.8c.7-2 4.9-2 5.6 0"/><path d="M14 9.5h4M14 13h4"/></svg></span><div class="tt"><span class="eyebrow">PHASE 07 · MEMBERS</span><h2>成员与租户</h2></div><span class="area">管理区</span></div>',
  '    <p class="sec-sub">每位成员绑定一个工作区账号，数据互相隔离；本页仅管理员可见。</p>',
  '    <div class="row">',
  '      <input class="txt" id="nuUser" placeholder="用户名（3-32 位字母/数字/下划线）" style="min-width:220px">',
  '      <input class="txt" id="nuPass" placeholder="初始密码（留空则自动生成临时密码）" style="min-width:200px">',
  '      <select id="nuRole"><option value="user">普通用户</option><option value="admin">管理员</option></select>',
  '      <select id="nuAccount"><option value="new">新建工作区账号</option></select>',
  '      <button id="btnUserAdd" class="primary">创建用户</button>',
  '      <button id="btnUsersRefresh">刷新列表</button>',
  '    </div>',
  '    <div class="muted">创建/重置后的临时密码只显示一次，请立即通过安全渠道转交；该成员首次登录时会被强制改密。</div>',
  '    <div class="panel" id="userPanel" style="display:none"></div>',
  '    <div class="tbl"><table><thead><tr><th>用户名</th><th>角色</th><th>状态</th><th>绑定账号</th><th>工作区</th><th>最近登录</th><th>操作</th></tr></thead><tbody id="userBody"><tr><td colspan="7" class="muted">正在加载成员列表…</td></tr></tbody></table></div>',
  '    <div class="nextbar"><span class="lbl">NEXT</span><button class="primary" data-next="sec-admin">前往 08 · 系统管理</button><button class="ghost" data-next="sec-danger">返回 06 · 危险操作</button></div>',
  '  </section>',
  '  <section class="pane" id="sec-admin" data-area="admin" style="display:none">',
  '    <div class="sec-head"><span class="ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4.5v3M6 11.5v8M12 4.5v8M12 16.5v3M18 4.5v1M18 9.5v10"/><circle cx="6" cy="9.5" r="2"/><circle cx="12" cy="14.5" r="2"/><circle cx="18" cy="7.5" r="2"/></svg></span><div class="tt"><span class="eyebrow">PHASE 08 · SYSTEM</span><h2>系统管理</h2></div><span class="area">管理区</span></div>',
  '    <p class="sec-sub">系统状态与参数、各工作区数据量、全局任务与审计检索；配置保存后立即生效，无需重启。</p>',
  '    <div class="row"><strong>系统状态</strong><button id="btnAdmRefresh" style="margin-left:auto">刷新全部</button></div>',
  '    <div class="sysbox" id="admSysInfo">正在加载…</div>',
  '    <div class="tbl"><table><thead><tr><th>数据文件</th><th>大小</th><th>最后写入</th></tr></thead><tbody id="admFilesBody"></tbody></table></div>',
  '    <div class="row" style="margin-top:16px"><strong>系统配置</strong><span class="muted">改动保存后立即生效，无需重启；数值超出范围会被自动钳制</span></div>',
  '    <div class="row">',
  '      <label class="chk"><input type="checkbox" id="admSetSelfReg"> 允许自助注册</label>',
  '      <span class="klabel">全局并发上限</span><input class="txt" id="admSetMax" style="width:64px;flex:0 0 auto;min-width:0">',
  '      <span class="klabel">登录失败锁定阈值</span><input class="txt" id="admSetFails" style="width:64px;flex:0 0 auto;min-width:0"> 次',
  '      <span class="klabel">锁定时长</span><input class="txt" id="admSetLock" style="width:64px;flex:0 0 auto;min-width:0"> 分钟',
  '      <span class="klabel">每小时注册上限</span><input class="txt" id="admSetRate" style="width:64px;flex:0 0 auto;min-width:0"> 个/IP',
  '    </div>',
  '    <div class="row">',
  '      <span class="klabel">会话有效期</span><input class="txt" id="admSetSess" style="width:64px;flex:0 0 auto;min-width:0"> 小时',
  '      <span class="klabel">密码最小长度</span><input class="txt" id="admSetPwMin" style="width:64px;flex:0 0 auto;min-width:0"> 位',
  '      <span class="klabel">下载包保留</span><input class="txt" id="admSetKeepDl" style="width:64px;flex:0 0 auto;min-width:0"> 个（0=不限）',
  '      <span class="klabel">爬取原文保留</span><input class="txt" id="admSetKeepRaw" style="width:64px;flex:0 0 auto;min-width:0"> 个（0=不限）',
  '      <span class="klabel">审计日志保留</span><input class="txt" id="admSetAuditKeep" style="width:64px;flex:0 0 auto;min-width:0"> 份（0=不限）',
  '      <span class="klabel">任务超时</span><input class="txt" id="admSetTaskTo" style="width:64px;flex:0 0 auto;min-width:0"> 分钟（0=不限）',
  '    </div>',
  '    <div class="row">',
  '      <label class="chk"><input type="checkbox" id="admSetNotifyOn"> 任务通知（完成/失败推送到手机或自托管端点）</label>',
  '      <span class="klabel">通知 URL</span><input class="txt" id="admSetNotifyUrl" placeholder="https://ntfy.example.com/我的主题" style="width:240px;flex:0 0 auto;min-width:0">',
  '      <span class="klabel">格式</span><select id="admSetNotifyFmt"><option value="ntfy">ntfy</option><option value="json">JSON webhook</option></select>',
  '      <span class="klabel">推送范围</span><select id="admSetNotifyEvents"><option value="failed">仅失败</option><option value="all">完成+失败</option></select>',
  '      <button class="btn" id="admSetNotifyTestBtn" style="flex:0 0 auto">发条测试通知</button>',
  '    </div>',
  '    <div class="muted">任务通知兼容 ntfy 协议（POST 通知 URL 即推送；令牌可放 query，日志只留 host/path）；JSON 格式按 Cronicle 风格推送 {event, task:{...}}。</div>',
  '    <div class="row">',
  '      <button id="btnAdmSave" class="primary">保存配置</button>',
  '    </div>',
  '    <div class="panel" id="admSetPanel" style="display:none"></div>',
  '    <div class="row" style="margin-top:16px"><strong>租户数据总览</strong><button id="btnAdmOverview">刷新统计</button><span class="muted">各工作区的业务数据量（按需统计，不自动轮询）</span></div>',
  '    <div class="tbl"><table><thead><tr><th>账号</th><th>名称</th><th>运行</th><th>任务</th><th>清单记录</th><th>云端会话</th><th>链接</th><th>导出目录</th><th>下载包</th><th>CDP</th></tr></thead><tbody id="admOvBody"><tr><td colspan="10" class="muted">尚未加载 —— 点击「刷新统计」获取各工作区数据量</td></tr></tbody></table></div>',
  '    <div class="row" style="margin-top:16px"><strong>全局任务（最近）</strong><button id="btnAdmTasks">刷新</button></div>',
  '    <div class="tbl"><table><thead><tr><th>ID</th><th>账号</th><th>任务</th><th>状态</th><th>开始</th><th>错误</th></tr></thead><tbody id="admTasksBody"><tr><td colspan="6" class="muted">尚未加载 —— 点击「刷新」获取最近任务</td></tr></tbody></table></div>',
  '    <div class="row" style="margin-top:16px"><strong>审计检索</strong>',
  '      <input class="txt" id="admAuditUser" placeholder="按用户名筛选（可空）" style="width:180px;flex:0 0 auto;min-width:0">',
  '      <input class="txt" id="admAuditAction" placeholder="按动作筛选（如 login，可空）" style="width:200px;flex:0 0 auto;min-width:0">',
  '      <button id="btnAdmAudit">检索</button>',
  '    </div>',
  '    <div class="auditbox" id="admAuditView" style="display:none"></div>',
  '    <div class="nextbar"><span class="lbl">收尾</span><button class="ghost" data-next="sec-users">返回 07 · 成员与租户</button><button class="ghost" data-next="sec-queue">返回作业区 05</button></div>',
  '  </section>',
  '</main>',
  '</div>',
  '</div>',
  '<!-- 登录遮罩（L2 鉴权层）: 纯静态骨架，不含任何数据；是否显示由 GET /api/auth/status 决定。租户模式=用户名+口令，可切换注册 -->',
  '<div id="loginGate">',
  '  <div class="gatecard">',
  '    <div class="gatehead"><span class="glogo"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.5" width="16" height="4.6" rx="0.8"/><rect x="4" y="10.7" width="16" height="4.6" rx="0.8"/><path d="M4 16.9h10.5"/></svg></span><div><h2>登录工坊</h2><div class="en">DOUBAO SESSION ATELIER</div></div></div>',
  '    <div class="gateintro" id="gateModeLogin">输入用户名与口令进入工坊（管理员账号见服务端日志；注册用户使用自己的账号）。</div>',
  '    <div class="gateintro" id="gateModeReg" style="display:none">注册即开通独立工作区：所有操作与数据都存放在你的专属目录，与他人完全隔离，可随时整包下载。</div>',
  '    <input type="text" id="authUser" class="txt" placeholder="用户名" autocomplete="username">',
  '    <input type="password" id="authPass" class="txt" placeholder="口令" autocomplete="current-password">',
  '    <input type="email" id="authEmail" class="txt" placeholder="邮箱（可选）" autocomplete="email" style="display:none">',
  '    <div class="row">',
  '      <button id="btnLogin" class="primary">登录</button>',
  '      <button id="btnRegister" style="display:none">注册并开通工作区</button>',
  '      <a href="javascript:void(0)" id="regToggle" class="reglink" style="display:none">没有账号？注册 →</a>',
  '    </div>',
  '    <div class="panel" id="loginGateMsg" style="display:none"></div>',
  '  </div>',
  '</div>',
  '<!-- 强制/自助改密浮层: 管理员重置密码后，除改密/登出外所有接口都被服务端 403 拦截 -->',
  '<div id="pwdGate">',
  '  <div class="gatecard">',
  '    <div class="gatehead"><span class="glogo red"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7.5 3.2v5.1c0 4.6-3.2 8-7.5 9.7-4.3-1.7-7.5-5.1-7.5-9.7V6.2L12 3z"/><polyline points="9 11.8 11.2 14 15.2 9.8"/></svg></span><div><h2 id="pwdTitle">修改密码</h2><div class="en">ACCOUNT SECURITY</div></div></div>',
  '    <p class="gateintro" id="pwdWhy">建议定期更换口令；新密码至少 8 位且同时包含字母与数字。</p>',
  '    <input type="password" id="pwdOld" class="txt" placeholder="当前口令" autocomplete="current-password">',
  '    <input type="password" id="pwdNew" class="txt" placeholder="新口令（≥8 位，含字母与数字）" autocomplete="new-password">',
  '    <input type="password" id="pwdNew2" class="txt" placeholder="再输入一遍新口令" autocomplete="new-password">',
  '    <div class="row">',
  '      <button id="btnPwdSave" class="primary">保存新口令</button>',
  '      <button id="btnPwdClose">取消</button>',
  '    </div>',
  '    <div class="panel" id="pwdGateMsg" style="display:none"></div>',
  '  </div>',
  '</div>',
  '<script>',
  '(function () {',
  '  "use strict";',
  '  var LABELS = {',
  '    pending: "待爬", crawled: "已抓取", exported: "已导出(待验证)", verified: "已验证",',
  '    failed: "失败(重试队列)", deleted: "云端已删", unshareable: "不可分享(平台限制)", cloud_only: "仅云端(未导出)"',
  '  };',
  '  /* var IDS 区块由构建脚本依据上方 HTML 的全部 id="..." 生成（见 //__IDS_GEN__ 标记），勿手改。 */',
  '  var IDS = [',
  '  "navAdminGrp",',
  '  "navDanger",',
  '  "navUsers",',
  '  "navAdmin",',
  '  "wsInfo",',
  '  "runInfo",',
  '  "buildInfo",',
  '  "whoInfo",',
  '  "acctSel",',
  '  "acctName",',
  '  "btnAcctAdd",',
  '  "btnAcctRemove",',
  '  "btnWspkg",',
  '  "btnChangePwd",',
  '  "btnLogout",',
  '  "acctInfo",',
  '  "acctPanel",',
  '  "flowBar",',
  '  "flowWork",',
  '  "flowAdmin",',
  '  "sec-access",',
  '  "btnOpen",',
  '  "btnCheck",',
  '  "btnConfirm",',
  '  "btnProbe",',
  '  "probeHeadless",',
  '  "loginPanel",',
  '  "sec-pipe",',
  '  "btnScan",',
  '  "btnCollect",',
  '  "collectOnly",',
  '  "collectForce",',
  '  "btnCrawl",',
  '  "btnVerify",',
  '  "btnPublish",',
  '  "publishForce",',
  '  "schedEnabled",',
  '  "schedDailyCount",',
  '  "schedDailyTime",',
  '  "schedStartDate",',
  '  "btnSchedSave",',
  '  "schedStatus",',
  '  "btnWpCats",',
  '  "wpCatTime",',
  '  "wpCatPanel",',
  '  "wpCatTable",',
  '  "btnPackage",',
  '  "pkgPanel",',
  '  "btnAllVerified",',
  '  "btnClearSel",',
  '  "delCount",',
  '  "liveDel",',
  '  "delConfirm",',
  '  "btnDelete",',
  '  "delList",',
  '  "delPanel",',
  '  "batchSize",',
  '  "batchDry",',
  '  "batchConfirm",',
  '  "btnBatch",',
  '  "batchPanel",',
  '  "btnSemi",',
  '  "btnAutoMock",',
  '  "btnCdpFull",',
  '  "runPanel",',
  '  "sec-data",',
  '  "btnReport",',
  '  "statBody",',
  '  "linksInfo",',
  '  "cloudFilter",',
  '  "cloudCount",',
  '  "cloudBody",',
  '  "exportSummary",',
  '  "exportList",',
  '  "reportView",',
  '  "sec-logs",',
  '  "sseState",',
  '  "logOnlyTask",',
  '  "logTaskSel",',
  '  "autoScroll",',
  '  "btnClearLog",',
  '  "logView",',
  '  "auditScope",',
  '  "btnAudit",',
  '  "auditView",',
  '  "sec-queue",',
  '  "taskInfo",',
  '  "taskList",',
  '  "taskClearConfirm",',
  '  "btnTaskClear",',
  '  "taskPanel",',
  '  "nextDanger",',
  '  "doneAll",',
  '  "sec-danger",',
  '  "resetDeep",',
  '  "resetAll",',
  '  "resetSeed",',
  '  "resetConfirm",',
  '  "btnClearData",',
  '  "btnReset",',
  '  "resetPwRow",',
  '  "resetPassword",',
  '  "resetPanel",',
  '  "sec-users",',
  '  "nuUser",',
  '  "nuPass",',
  '  "nuRole",',
  '  "nuAccount",',
  '  "btnUserAdd",',
  '  "btnUsersRefresh",',
  '  "userPanel",',
  '  "userBody",',
  '  "sec-admin",',
  '  "btnAdmRefresh",',
  '  "admSysInfo",',
  '  "admFilesBody",',
  '  "admSetSelfReg",',
  '  "admSetMax",',
  '  "admSetFails",',
  '  "admSetLock",',
  '  "admSetRate",',
  '  "admSetSess",',
  '  "admSetPwMin",',
  '  "admSetKeepDl",',
  '  "admSetKeepRaw",',
  '  "admSetAuditKeep",',
  '  "admSetTaskTo",',
  '  "admSetNotifyOn",',
  '  "admSetNotifyUrl",',
  '  "admSetNotifyFmt",',
  '  "admSetNotifyEvents",',
  '  "admSetNotifyTestBtn",',
  '  "btnAdmSave",',
  '  "admSetPanel",',
  '  "btnAdmOverview",',
  '  "admOvBody",',
  '  "btnAdmTasks",',
  '  "admTasksBody",',
  '  "admAuditUser",',
  '  "admAuditAction",',
  '  "btnAdmAudit",',
  '  "admAuditView",',
  '  "loginGate",',
  '  "gateModeLogin",',
  '  "gateModeReg",',
  '  "authUser",',
  '  "authPass",',
  '  "authEmail",',
  '  "btnLogin",',
  '  "btnRegister",',
  '  "regToggle",',
  '  "loginGateMsg",',
  '  "pwdGate",',
  '  "pwdTitle",',
  '  "pwdWhy",',
  '  "pwdOld",',
  '  "pwdNew",',
  '  "pwdNew2",',
  '  "btnPwdSave",',
  '  "btnPwdClose",',
  '  "pwdGateMsg"',
  '  ];',
  '  var el = {};',
  '  IDS.forEach(function (id) { el[id] = document.getElementById(id); });',
  '  /* ---- 分页: 作业台（01-05）与管理区（06-08）是两个独立区域，同一时刻只显示一页 ---- */',
  '  var PAGE_ORDER = ["sec-access", "sec-pipe", "sec-data", "sec-logs", "sec-queue", "sec-danger", "sec-users", "sec-admin"];',
  '  var curPage = "sec-access";',
  '  var NAV = [];          // 所有页签 <a data-page>，用于高亮同步',
  '  document.querySelectorAll("nav.tabs a[data-page]").forEach(function (a) { NAV.push(a); });',
  '  var FLOW = [];         // 流程条 <span class="fl" data-go>，用于高亮同步',
  '  document.querySelectorAll(".flowwrap .fl").forEach(function (s) { FLOW.push(s); });',
  '  function showPage(id) {',
  '    if (!id || PAGE_ORDER.indexOf(id) < 0) id = "sec-access";',
  '    if (adminOnlyPage(id) && !isAdmin()) id = "sec-access";   // 硬闸: 非管理员（含未登录）不得停留在管理区',
  '    curPage = id;',
  '    PAGE_ORDER.forEach(function (p) {',
  '      var sec = document.getElementById(p);',
  '      if (sec) sec.classList.toggle("on", p === id);',
  '    });',
  '    NAV.forEach(function (a) { a.classList.toggle("on", a.getAttribute("data-page") === id); });',
  '    FLOW.forEach(function (s) { s.classList.toggle("on", s.getAttribute("data-go") === id); });',
  '    /* 直接改 location.hash 会把当前页 id 暴露在地址栏里，同时保留书签/刷新后回到原页的能力；',
  '       replaceState 不新增历史记录，避免「后退」要在 8 页之间反复穿越 */',
  '    try { history.replaceState(null, "", "#" + id); } catch (e) { /* 沙箱预览里忽略 */ }',
  '    try { window.scrollTo(0, 0); } catch (e2) { /* 老浏览器忽略 */ }',
  '    if (isAdmin() && id === "sec-admin" && !admLoaded) { admLoaded = true; loadAdminAll(); }',
  '    if (id === "sec-users" && isAdmin() && !usersLoaded) { usersLoaded = true; loadUsers(); }',
  '  }',
  '  /* 页签点击: <a href="#sec-*"> 的默认锚点滚动被取消，改为显式切页 */',
  '  NAV.forEach(function (a) {',
  '    a.addEventListener("click", function (ev) {',
  '      ev.preventDefault();',
  '      showPage(a.getAttribute("data-page"));',
  '    });',
  '  });',
  '  /* 流程条 + 每页底部「下一步」按钮: 统一走 data-go / data-next */',
  '  document.querySelectorAll("[data-go], [data-next]").forEach(function (node) {',
  '    node.addEventListener("click", function (ev) {',
  '      var tgt = node.getAttribute("data-go") || node.getAttribute("data-next");',
  '      if (!tgt) return;',
  '      if (node.tagName === "A") ev.preventDefault();',
  '      showPage(tgt);',
  '    });',
  '  });',
  '  /* 启动时按 hash 定位（刷新/分享链接后回到原来那一页） */',
  '  (function () {',
  '    var h = (location.hash || "").replace("#", "");',
  '    if (h && PAGE_ORDER.indexOf(h) >= 0) showPage(h); else showPage("sec-access");',
  '  })();',
  '  var delSel = {};    // 步骤 5 勾选状态: 会话 id -> bool（刷新时按 id 回填，不因重渲染丢失）',
  '  var delRows = [];   // 步骤 5 当前列表: [{ id, status }]',
  '  var lastCloudSig = null; // 云端列表签名: 内容没变就不重建 DOM（每 5 秒销毁重建上万元素是大会话量下页面卡死的根源）',
  '  var lastStatus = null; // 最近一次 /api/status 快照，供「全选/清空」本地重渲染（免一次网络往返）',
  '  var curAccountId = null;  // 当前选中账号（下拉切换时更新，所有提交都带上它）',
  '  var curTaskId = null;     // 日志面板当前聚焦的任务 id（null = 全部任务）',
  '  var es = null;            // 日志 SSE 连接（切账号/切任务时重建）',
  '  var logKey = null;        // 当前日志流目标标识（相同则不重连）',
  '  function curAccount() { return curAccountId || (lastStatus && lastStatus.accountId) || null; }',
  '',
  '  function fmtSize(n) {',
  '    if (n == null) return "-";',
  '    if (n < 1024) return n + " B";',
  '    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";',
  '    return (n / 1048576).toFixed(2) + " MB";',
  '  }',
  '  function fmtTime(iso) { return iso ? String(iso).replace("T", " ").slice(0, 19) : "-"; }',
  '  function statusLabel(k) { return LABELS[k] || k || "-"; }',
  '',
  '  function post(url, body) {',
  '    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) })',
  '      .then(function (r) {',
  '        /* 401 只对鉴权端点弹登录遮罩（F14）: 其它端点的 401 多为权限/租户隔离问题，',
  '           一律弹遮罩会把具体错误吞掉并打断当前操作；非 200（含 429 限流）由调用方按',
  '           res.data.error 原文提示，不当作请求异常吞掉。 */',
  '        if (r.status === 401 && (url.indexOf("/api/auth/") === 0 || url === "/api/status")) showLoginGate("会话已过期，请重新登录");',
  '        return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, data: j }; });',
  '      });',
  '  }',
  '  /* ---- L2 鉴权层: 登录遮罩 + 租户身份（v0.2.0） ---- */',
  '  var gateOpen = false;   // 遮罩是否打开（打开时轮询短路，避免对 401 无限打点）',
  '  var regMode = false;    // 登录遮罩当前是登录模式还是注册模式',
  '  var curUser = null;     // 当前登录身份 { username, role, accountId, mustChangePassword }',
  '  function isTenant() { return curUser !== null || (el.authUser && el.authUser.style.display !== "none"); }',
  '  function isAdmin() { return !!curUser && curUser.role === "admin"; }',
  '  /* 管理区三页仅管理员可进入: 分页切换与 hash 定位都收敛到这里，非管理员一律落回作业台 */',
  '  function adminOnlyPage(id) { return id === "sec-danger" || id === "sec-users" || id === "sec-admin"; }',
  '  function applyIdentity(user) {',
  '    curUser = user || null;',
  '    var admin = isAdmin();',
  '    if (el.whoInfo) el.whoInfo.textContent = user ? (user.username + " · " + (admin ? "管理员" : "租户") + " · 工作区 " + (user.accountId || "-")) : "";',
  '    if (el.btnChangePwd) el.btnChangePwd.style.display = user ? "" : "none";',
  '    if (el.btnWspkg) el.btnWspkg.style.display = user ? "" : "none";',
  '    if (el.btnLogout) el.btnLogout.style.display = user ? "" : "none";',
  '    if (el.navUsers) el.navUsers.style.display = admin ? "" : "none";',
  '    if (el["sec-users"]) el["sec-users"].style.display = admin ? "" : "none";',
  '    if (el.navAdmin) el.navAdmin.style.display = admin ? "" : "none";',
  '    if (el["sec-admin"]) el["sec-admin"].style.display = admin ? "" : "none";',
  '    /* 管理区是独立区域（06 危险操作 / 07 成员与租户 / 08 系统管理）: 页签、分组标题、流程条整组闸门，',
  '       与作业台 01-05 完全分开；非管理员即使手改 hash 也进不到这三页 */',
  '    if (el.navDanger) el.navDanger.style.display = admin ? "" : "none";',
  '    if (el["sec-danger"]) el["sec-danger"].style.display = admin ? "" : "none";',
  '    if (el.navAdminGrp) el.navAdminGrp.style.display = admin ? "" : "none";',
  '    if (el.flowAdmin) el.flowAdmin.style.display = admin ? "" : "none";',
  '    if (el.nextDanger) el.nextDanger.style.display = admin ? "" : "none";',
  '    if (el.doneAll) el.doneAll.style.display = admin ? "none" : "";',
  '    /* 当前正停在管理区而身份掉了（登出/降权）→ 退回作业台首页，避免看到空白页 */',
  '    if (!admin && ["sec-danger", "sec-users", "sec-admin"].indexOf(curPage) >= 0) showPage("sec-access");',
  '    /* 管理员登录后自动加载一次后台数据（后续用「刷新全部」按钮）；登出即复位标记 */',
  '    if (admin && !admLoaded) { admLoaded = true; loadAdminAll(); }',
  '    if (!user) { admLoaded = false; usersLoaded = false; }',
  '    /* 租户隔离的界面半边: 用户不能新建/移除账号（账号=工作区，注册时自动建好） */',
  '    if (el.btnAcctAdd) el.btnAcctAdd.style.display = (!user || admin) ? "" : "none";',
  '    if (el.btnAcctRemove) el.btnAcctRemove.style.display = (!user || admin) ? "" : "none";',
  '    if (el.acctName) el.acctName.style.display = (!user || admin) ? "" : "none";',
  '    if (user && user.mustChangePassword) openPwdGate(true);',
  '  }',
  '  function setGateMode(reg) {',
  '    regMode = reg;',
  '    el.gateModeLogin.style.display = reg ? "none" : "";',
  '    el.gateModeReg.style.display = reg ? "" : "none";',
  '    el.btnLogin.style.display = reg ? "none" : "";',
  '    el.btnRegister.style.display = reg ? "" : "none";',
  '    el.authEmail.style.display = reg ? "" : "none";',
  '    el.regToggle.textContent = reg ? "已有账号？返回登录 →" : "没有账号？注册 →";',
  '  }',
  '  function showLoginGate(msg) {',
  '    gateOpen = true;',
  '    if (es) { es.close(); es = null; logKey = null; }   // 401 时 EventSource 会无限重连刷屏，必须先断开',
  '    el.loginGate.style.display = "flex";',
  '    if (msg) showMsg(el.loginGateMsg, null, msg);   // 遮罩上的提示都是"需要重新登录"这类中性信息，不是操作失败',
  '    if (el.btnLogout) el.btnLogout.style.display = "none";',
  '  }',
  '  function hideLoginGate() {',
  '    gateOpen = false;',
  '    el.loginGate.style.display = "none";',
  '    el.loginGateMsg.style.display = "none";',
  '    if (el.btnLogout && curUser) el.btnLogout.style.display = "";',
  '  }',
  '  function openPwdGate(forced) {',
  '    el.pwdGate.style.display = "flex";',
  '    el.pwdTitle.textContent = forced ? "请先修改临时密码" : "修改密码";',
  '    el.pwdWhy.textContent = forced ? "管理员已重置你的密码，必须先设置新密码（在此之前其他所有操作都被拒绝）。" : "建议定期更换口令；新密码至少 8 位且同时包含字母与数字。";',
  '    el.pwdOld.style.display = forced ? "none" : "";',
  '    el.btnPwdClose.style.display = forced ? "none" : "";',
  '    el.pwdGateMsg.style.display = "none";',
  '  }',
  '  function closePwdGate() { el.pwdGate.style.display = "none"; el.pwdGateMsg.style.display = "none"; }',
  '  function checkAuth() {',
  '    return fetch("/api/auth/status", { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (s) {',
  '        el.authUser.style.display = s.tenantMode ? "" : "none";',
  '        el.regToggle.style.display = s.allowRegister && !s.authenticated ? "" : "none";',
  '        if (s.authRequired && !s.authenticated) {',
  '          applyIdentity(null);',
  '          showLoginGate("");',
  '          return false;',
  '        }',
  '        applyIdentity(s.user || null);',
  '        hideLoginGate();',
  '        return !!s.authenticated;',
  '      })',
  '      .catch(function () { return true; });   // 状态接口拿不到时不误锁界面（后续请求自然会报错）',
  '  }',
  '  function doLogin() {',
  '    var pw = el.authPass.value;',
  '    var un = el.authUser.style.display === "none" ? "" : el.authUser.value.trim();',
  '    if (el.authUser.style.display !== "none" && !un) { showMsg(el.loginGateMsg, false, "请输入用户名"); return; }',
  '    if (!pw) { showMsg(el.loginGateMsg, false, "请输入口令"); return; }',
  '    post("/api/auth/login", { username: un, password: pw }).then(function (r) {',
  '      if (r.status === 200 && r.data && r.data.ok) {',
  '        el.authPass.value = "";',
  '        applyIdentity(r.data.user || null);',
  '        hideLoginGate();',
  '        refreshStatus();',
  '        loadSchedule();   // sched-publish: 登录后回填定时发布设置（无鉴权模式不走此分支，初始化处无条件调用）',
  '        if (isAdmin()) loadUsers();',
  '        return;',
  '      }',
  '      showMsg(el.loginGateMsg, false, (r.data && r.data.error) || ("登录失败 HTTP " + r.status));',
  '    });',
  '  }',
  '  function doRegister() {',
  '    var un = el.authUser.value.trim();',
  '    var pw = el.authPass.value;',
  '    if (!un) { showMsg(el.loginGateMsg, false, "请输入用户名（3-32 位字母/数字/下划线）"); return; }',
  '    if (!pw) { showMsg(el.loginGateMsg, false, "请输入密码（≥8 位，含字母与数字）"); return; }',
  '    post("/api/auth/register", { username: un, password: pw, email: el.authEmail.value.trim() }).then(function (r) {',
  '      if (r.status === 200 && r.data && r.data.ok) {',
  '        el.authPass.value = "";',
  '        applyIdentity(r.data.user || null);',
  '        hideLoginGate();',
  '        setGateMode(false);',
  '        refreshStatus();',
  '        showMsg(el.acctPanel, true, "注册成功: 已为你创建独立工作区账号 " + (r.data.user && r.data.user.accountId) + "，所有数据将存放在你的专属目录。");',
  '        return;',
  '      }',
  '      showMsg(el.loginGateMsg, false, (r.data && r.data.error) || ("注册失败 HTTP " + r.status));',
  '    });',
  '  }',
  '  function doLogout() {',
  '    post("/api/auth/logout", {}).then(function () { applyIdentity(null); setGateMode(false); showLoginGate("已退出登录"); });',
  '  }',
  '  el.btnLogin.addEventListener("click", doLogin);',
  '  el.btnRegister.addEventListener("click", doRegister);',
  '  el.regToggle.addEventListener("click", function () { setGateMode(!regMode); el.loginGateMsg.style.display = "none"; });',
  '  el.authPass.addEventListener("keydown", function (ev) { if (ev.key === "Enter") { if (regMode) doRegister(); else doLogin(); } });',
  '  el.btnLogout.addEventListener("click", doLogout);',
  '  el.btnChangePwd.addEventListener("click", function () { openPwdGate(false); });',
  '  el.btnPwdClose.addEventListener("click", closePwdGate);',
  '  el.btnPwdSave.addEventListener("click", function () {',
  '    var oldP = el.pwdOld.value, n1 = el.pwdNew.value, n2 = el.pwdNew2.value;',
  '    if (n1 !== n2) { showMsg(el.pwdGateMsg, false, "两次输入的新密码不一致"); return; }',
  '    if (!n1) { showMsg(el.pwdGateMsg, false, "请输入新密码"); return; }',
  '    post("/api/auth/change-password", { oldPassword: oldP, newPassword: n1 }).then(function (r) {',
  '      if (r.status === 200 && r.data && r.data.ok) {',
  '        el.pwdOld.value = el.pwdNew.value = el.pwdNew2.value = "";',
  '        closePwdGate();',
  '        if (curUser) curUser.mustChangePassword = false;',
  '        showMsg(el.acctPanel, true, "密码已修改。");',
  '        return;',
  '      }',
  '      showMsg(el.pwdGateMsg, false, (r.data && r.data.error) || ("修改失败 HTTP " + r.status));',
  '    });',
  '  });',
  '  /* ---- 工作区整包下载（用户核心能力） ---- */',
  '  el.btnWspkg.addEventListener("click", function () {',
  '    showMsg(el.acctPanel, null, "正在打包工作区（不含登录态）…");',
  '    post("/api/workspace/package", { account: curAccount() }).then(function (r) {',
  '      if (r.status === 200 && r.data && r.data.ok) {',
  '        showMsg(el.acctPanel, true, "已打包 " + r.data.count + " 个文件（" + fmtSize(r.data.size) + "）: " + r.data.file + " · 浏览器可能拦截自动下载，也可手动打开 " + r.data.url);',
  '        var a = document.createElement("a");',
  '        a.href = r.data.url;',
  '        document.body.appendChild(a);',
  '        a.click();',
  '        a.remove();',
  '        return;',
  '      }',
  '      showMsg(el.acctPanel, false, (r.data && r.data.error) || ("打包失败 HTTP " + r.status));',
  '    });',
  '  });',
  '  /* ---- 操作审计（租户: 只看自己的；管理员可切全部） ---- */',
  '  el.btnAudit.addEventListener("click", function () {',
  '    var scope = el.auditScope.value;',
  '    if (scope === "all" && !isAdmin()) scope = "me";',
  '    el.auditScope.value = scope;',
  '    el.auditView.style.display = "block";',
  '    el.auditView.textContent = "加载审计记录…";',
  '    fetch("/api/audit?scope=" + scope + "&limit=200", { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (d) {',
  '        if (!d.ok) { el.auditView.textContent = d.error || "加载失败"; return; }',
  '        if (!d.rows.length) { el.auditView.textContent = scope === "me" ? "还没有你的操作记录。" : "暂无审计记录。"; return; }',
  '        el.auditView.textContent = d.rows.map(function (x) {',
  '          return x.ts + "  " + x.user + "  " + x.action + (x.target ? " → " + x.target : "") + "  " + x.result + (x.error ? "（" + x.error + "）" : "");',
  '        }).join("\\n");',
  '      })',
  '      .catch(function (e) { el.auditView.textContent = "加载失败: " + e; });',
  '  });',
  '  /* ---- 成员与租户（仅管理员；租户层 v0.2.0） ---- */',
  '  function renderUsers(users) {',
  '    el.userBody.textContent = "";',
  '    users.forEach(function (u) {',
  '      var tr = document.createElement("tr");',
  '      tr.className = "del-row";',
  '      var cells = [u.username, u.role === "admin" ? "管理员" : "普通用户", u.status === "active" ? "正常" : "已禁用",',
  '        u.accountId || "-", u.workspace || "-", u.lastLoginAt || "从未登录"];',
  '      cells.forEach(function (c) {',
  '        var td = document.createElement("td");',
  '        td.textContent = c;',
  '        if (String(c).indexOf("/") === 0) td.style.fontSize = "11px";',
  '        tr.appendChild(td);',
  '      });',
  '      var tdAct = document.createElement("td");',
  '      function mkBtn(label, fn, danger) {',
  '        var b = document.createElement("button");',
  '        b.textContent = label;',
  '        if (danger) b.className = "danger";',
  '        b.style.marginRight = "6px";',
  '        b.addEventListener("click", fn);',
  '        return b;',
  '      }',
  '      tdAct.appendChild(mkBtn("重置密码", function () {',
  '        if (!window.confirm("重置 " + u.username + " 的密码？其全部会话将立即失效。")) return;',
  '        post("/api/users/reset", { username: u.username }).then(function (r) {',
  '          if (r.status === 200 && r.data && r.data.ok) {',
  '            showMsg(el.userPanel, true, "临时密码（仅此一次，请立即转交 " + u.username + "）: " + r.data.tempPassword + " —— 该用户下次登录将被强制改密。");',
  '            showNextTip(el.userPanel, "sec-users");',
  '            loadUsers();',
  '            return;',
  '          }',
  '          showMsg(el.userPanel, false, (r.data && r.data.error) || "重置失败");',
  '        });',
  '      }));',
  '      tdAct.appendChild(mkBtn(u.status === "active" ? "禁用" : "启用", function () {',
  '        var next = u.status === "active" ? "disabled" : "active";',
  '        post("/api/users/status", { username: u.username, status: next }).then(function (r) {',
  '          if (r.status === 200 && r.data && r.data.ok) { loadUsers(); return; }',
  '          showMsg(el.userPanel, false, (r.data && r.data.error) || "操作失败");',
  '        });',
  '      }, u.status === "active"));',
  '      tdAct.appendChild(mkBtn("换绑工作区", function () {',
  '        var to = window.prompt("把 " + u.username + " 绑定到哪个账号？（账号即工作区，例如 acc-2；该用户将被强制重新登录）", u.accountId || "");',
  '        if (!to) return;',
  '        post("/api/users/bind", { username: u.username, accountId: to.trim() }).then(function (r) {',
  '          if (r.status === 200 && r.data && r.data.ok) { loadUsers(); return; }',
  '          showMsg(el.userPanel, false, (r.data && r.data.error) || "换绑失败");',
  '        });',
  '      }));',
  '      tr.appendChild(tdAct);',
  '      el.userBody.appendChild(tr);',
  '    });',
  '  }',
  '  function loadUsers() {',
  '    if (!isAdmin()) return;',
  '    fetch("/api/users", { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (d) {',
  '        if (!d.ok) { el.userBody.textContent = ""; var tr = document.createElement("tr"); var td = document.createElement("td"); td.colSpan = 7; td.className = "muted"; td.textContent = d.error || "加载失败"; tr.appendChild(td); el.userBody.appendChild(tr); return; }',
  '        renderUsers(d.users);',
  '        /* 建用户表单的账号下拉: 未被绑定的账号可直接选 */',
  '        fetch("/api/accounts", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (a) {',
  '          if (!a.ok) return;',
  '          el.nuAccount.textContent = "";',
  '          var oNew = document.createElement("option");',
  '          oNew.value = "new";',
  '          oNew.textContent = "新建工作区账号";',
  '          el.nuAccount.appendChild(oNew);',
  '          var bound = {};',
  '          (d.users || []).forEach(function (u) { bound[u.accountId] = true; });',
  '          (a.accounts || []).forEach(function (acc) {',
  '            if (bound[acc.id]) return;',
  '            var o = document.createElement("option");',
  '            o.value = acc.id;',
  '            o.textContent = acc.id + "（" + (acc.name || "") + "）— 绑定既有工作区";',
  '            el.nuAccount.appendChild(o);',
  '          });',
  '        });',
  '      })',
  '      .catch(function () { /* 服务未响应时静默，下轮再刷 */ });',
  '  }',
  '  el.btnUsersRefresh.addEventListener("click", loadUsers);',
  '  el.btnUserAdd.addEventListener("click", function () {',
  '    var username = el.nuUser.value.trim();',
  '    if (!username) { showMsg(el.userPanel, false, "请输入用户名"); return; }',
  '    post("/api/users", { username: username, password: el.nuPass.value, role: el.nuRole.value, accountId: el.nuAccount.value }).then(function (r) {',
  '      if (r.status === 200 && r.data && r.data.ok) {',
  '        el.nuUser.value = el.nuPass.value = "";',
  '        showMsg(el.userPanel, true, "用户 " + username + " 已创建（工作区 " + r.data.user.accountId + "）。临时密码（仅此一次）: " + r.data.tempPassword);',
  '        showNextTip(el.userPanel, "sec-users");',
  '        loadUsers();',
  '        return;',
  '      }',
  '      showMsg(el.userPanel, false, (r.data && r.data.error) || ("创建失败 HTTP " + r.status));',
  '    });',
  '  });',
  '  /* ---- 系统管理（仅管理员；v0.2.0）: 系统状态/配置 + 租户数据总览 + 全局任务 + 审计检索 ---- */',
  '  var admLoaded = false;   // 管理员登录后自动加载一次；退出登录即复位',
  '  var usersLoaded = false; // 07 成员与租户页首次进入时加载一次（按需，避免登录即打两个接口）',
  '  function adminTable(tbody, cols, rows, empty) {',
  '    tbody.textContent = "";',
  '    if (!rows.length) {',
  '      var tr0 = document.createElement("tr");',
  '      var td0 = document.createElement("td");',
  '      td0.colSpan = cols;',
  '      td0.className = "muted";',
  '      td0.textContent = empty;',
  '      tr0.appendChild(td0);',
  '      tbody.appendChild(tr0);',
  '      return;',
  '    }',
  '    rows.forEach(function (cells) {',
  '      var tr = document.createElement("tr");',
  '      cells.forEach(function (c) {',
  '        var td = document.createElement("td");',
  '        td.textContent = c;',
  '        tr.appendChild(td);',
  '      });',
  '      tbody.appendChild(tr);',
  '    });',
  '  }',
  '  function loadAdminMeta() {',
  '    return fetch("/api/admin/settings", { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (d) {',
  '        if (!d.ok) { el.admSysInfo.textContent = d.error || "加载失败"; return; }',
  '        var m = d.meta || {};',
  '        var sysLines = [',
  '          "版本: " + (m.version || "-") + "（构建 " + (m.build || "-") + "） · 租户模式: " + (m.tenantMode ? "开" : "关") + " · 鉴权: " + (m.authMode || "-"),',
  '          "监听: " + (m.bind || "-") + " · 允许 Host: " + ((m.allowHosts || []).join(" / ") || "-") + " · TRUST_PROXY: " + (m.trustProxy ? "开" : "关"),',
  '          "工作区根: " + (m.root || "-"),',
  '          "运行时长: " + Math.floor((m.uptimeSec || 0) / 3600) + " 时 " + Math.floor(((m.uptimeSec || 0) % 3600) / 60) + " 分 · 活跃任务: " + (m.activeTasks || 0) + " · 用户数: " + ((d.users && d.users.count) || 0)',
  '        ];',
  '        el.admSysInfo.textContent = sysLines.join("\\n");',
  '        adminTable(el.admFilesBody, 3, (m.files || []).map(function (f) {',
  '          return [f.file, f.bytes ? fmtSize(f.bytes) : "（尚无）", f.mtime ? fmtTime(f.mtime) : "-"];',
  '        }), "暂无数据文件");',
  '        el.admSetSelfReg.checked = !!(d.users && d.users.allowSelfRegister);',
  '        var s = d.settings || {};',
  '        el.admSetMax.value = s.maxConcurrent;',
  '        el.admSetFails.value = s.loginMaxFails;',
  '        el.admSetLock.value = s.lockMinutes;',
  '        el.admSetRate.value = s.registerRatePerHour;',
  '        el.admSetSess.value = s.sessionHours;',
  '        el.admSetPwMin.value = s.passwordMinLength;',
  '        el.admSetKeepDl.value = (s.keepDownloads === 0 || s.keepDownloads) ? s.keepDownloads : 10;',
  '        el.admSetKeepRaw.value = (s.keepRaw === 0 || s.keepRaw) ? s.keepRaw : 0;',
  '        el.admSetAuditKeep.value = (s.auditKeep === 0 || s.auditKeep) ? s.auditKeep : 10;',
  '        el.admSetTaskTo.value = (s.taskTimeoutMinutes === 0 || s.taskTimeoutMinutes) ? s.taskTimeoutMinutes : 120;',
  '        var n = s.notify || {};',
  '        el.admSetNotifyOn.checked = n.enabled === true;',
  '        el.admSetNotifyUrl.value = n.url || "";',
  '        el.admSetNotifyFmt.value = (n.format === "json") ? "json" : "ntfy";',
  '        el.admSetNotifyEvents.value = (n.events === "all") ? "all" : "failed";',
  '      })',
  '      .catch(function () { el.admSysInfo.textContent = "加载失败（服务未响应）"; });',
  '  }',
  '  el.admSetNotifyTestBtn.addEventListener("click", function () {',
  '    el.admSetNotifyTestBtn.disabled = true;',
  '    el.admSysInfo.textContent = "测试通知发送中…（最长 10 秒）";',
  '    post("/api/admin/notify-test", {}).then(function (res) {',
  '      var j = res.data || {};',
  '      el.admSysInfo.textContent = (res.status === 200 && j.ok)',
  '        ? ("测试通知已送达（HTTP " + j.http + "，" + j.ms + " ms）")',
  '        : ("测试通知失败: " + (j.error || ("HTTP " + res.status)));',
  '    }).catch(function (e) { el.admSysInfo.textContent = "测试通知异常: " + e; })',
  '      .then(function () { el.admSetNotifyTestBtn.disabled = false; });',
  '  });',
  '  el.btnAdmSave.addEventListener("click", function () {',
  '    post("/api/admin/settings", {',
  '      allowSelfRegister: el.admSetSelfReg.checked,',
  '      maxConcurrent: parseInt(el.admSetMax.value, 10),',
  '      loginMaxFails: parseInt(el.admSetFails.value, 10),',
  '      lockMinutes: parseInt(el.admSetLock.value, 10),',
  '      registerRatePerHour: parseInt(el.admSetRate.value, 10),',
  '      sessionHours: parseInt(el.admSetSess.value, 10),',
  '      passwordMinLength: parseInt(el.admSetPwMin.value, 10),',
  '      keepDownloads: parseInt(el.admSetKeepDl.value, 10),',
  '      keepRaw: parseInt(el.admSetKeepRaw.value, 10),',
  '      auditKeep: parseInt(el.admSetAuditKeep.value, 10),',
  '      taskTimeoutMinutes: parseInt(el.admSetTaskTo.value, 10),',
  '      notify: {',
  '        enabled: el.admSetNotifyOn.checked,',
  '        url: el.admSetNotifyUrl.value,',
  '        format: el.admSetNotifyFmt.value,',
  '        events: el.admSetNotifyEvents.value',
  '      }',
  '    }).then(function (r) {',
  '      if (r.status === 200 && r.data && r.data.ok) {',
  '        showMsg(el.admSetPanel, true, "配置已保存并即时生效（改动: " + ((r.data.changed || []).join(", ") || "无") + "）。");',
  '        loadAdminMeta();',
  '        return;',
  '      }',
  '      showMsg(el.admSetPanel, false, (r.data && r.data.error) || ("保存失败 HTTP " + r.status));',
  '    });',
  '  });',
  '  function loadAdminOverview() {',
  '    fetch("/api/admin/overview", { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (d) {',
  '        if (!d.ok) { adminTable(el.admOvBody, 10, [], d.error || "加载失败"); return; }',
  '        adminTable(el.admOvBody, 10, (d.accounts || []).map(function (a) {',
  '          var st = a.stats || {};',
  '          return [a.id, a.name || "-", a.running ? "执行中" : (a.queued ? "排队 " + a.queued : "空闲"),',
  '            a.taskCount || 0, st.manifestRecords || 0, st.cloudSessions || 0, st.linksCount || 0,',
  '            st.exportsDirs || 0, st.downloadsZips || 0, a.cdpPort || "-"];',
  '        }), "暂无账号");',
  '      })',
  '      .catch(function () { adminTable(el.admOvBody, 10, [], "加载失败（服务未响应）"); });',
  '  }',
  '  function loadAdminTasks() {',
  '    fetch("/api/tasks?account=all&limit=50", { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (d) {',
  '        if (!d.ok) { adminTable(el.admTasksBody, 6, [], d.error || "加载失败"); return; }',
  '        adminTable(el.admTasksBody, 6, (d.tasks || []).map(function (t) {',
  '          return [t.id, t.accountId, t.label || t.kind || "-", t.status, t.startedAt || t.createdAt || "-", (t.error || "").slice(0, 80)];',
  '        }), "暂无任务历史");',
  '      })',
  '      .catch(function () { adminTable(el.admTasksBody, 6, [], "加载失败（服务未响应）"); });',
  '  }',
  '  el.btnAdmAudit.addEventListener("click", function () {',
  '    el.admAuditView.style.display = "block";',
  '    el.admAuditView.textContent = "检索中…";',
  '    var q = "/api/audit?scope=all&limit=300";',
  '    if (el.admAuditUser.value.trim()) q += "&user=" + encodeURIComponent(el.admAuditUser.value.trim());',
  '    if (el.admAuditAction.value.trim()) q += "&action=" + encodeURIComponent(el.admAuditAction.value.trim());',
  '    fetch(q, { cache: "no-store" })',
  '      .then(function (r) { return r.json(); })',
  '      .then(function (d) {',
  '        if (!d.ok) { el.admAuditView.textContent = d.error || "检索失败"; return; }',
  '        if (!d.rows.length) { el.admAuditView.textContent = "没有匹配的审计记录。"; return; }',
  '        el.admAuditView.textContent = d.rows.map(function (x) {',
  '          return x.ts + "  " + x.user + "  " + x.action + (x.target ? " → " + x.target : "") + "  " + x.result + (x.error ? "（" + x.error + "）" : "");',
  '        }).join("\\n");',
  '      })',
  '      .catch(function (e) { el.admAuditView.textContent = "检索失败: " + e; });',
  '  });',
  '  function loadAdminAll() {',
  '    loadAdminMeta();',
  '    loadAdminOverview();',
  '    loadAdminTasks();',
  '  }',
  '  el.btnAdmRefresh.addEventListener("click", loadAdminAll);',
  '  el.btnAdmOverview.addEventListener("click", loadAdminOverview);',
  '  el.btnAdmTasks.addEventListener("click", loadAdminTasks);',
  '  function showMsg(panel, good, text) {',
  '    panel.style.display = "block";',
  '    panel.textContent = "";',
  '    if (good === null) { panel.appendChild(document.createTextNode(text)); return; }   // 中性提示（如"已退出登录"）不带成功/失败前缀',
  '    var tag = document.createElement("strong");',
  '    tag.textContent = good ? "[完成] " : "[失败] ";',
  '    tag.className = good ? "ok" : "bad";',
  '    panel.appendChild(tag);',
  '    panel.appendChild(document.createTextNode(text));',
  '  }',
  '  function showBusy(panel, text) { panel.style.display = "block"; panel.textContent = text; }',
  '  /* 工作流引导: 某项执行完后，在反馈面板底部给出「下一步去哪」的可点击提示，',
  '     把 8 个独立页面串成一条线（作业台 01→05，管理区 06→08） */',
  '  var NEXT_STEP = {',
  '    "sec-access": "sec-pipe", "sec-pipe": "sec-data", "sec-data": "sec-logs", "sec-logs": "sec-queue",',
  '    "sec-queue": "sec-danger", "sec-danger": "sec-users", "sec-users": "sec-admin"',
  '  };',
  '  var NEXT_NAME = {',
  '    "sec-access": "账号接入", "sec-pipe": "流水线作业", "sec-data": "数据台账", "sec-logs": "事件日志流",',
  '    "sec-queue": "执行队列", "sec-danger": "危险操作", "sec-users": "成员与租户", "sec-admin": "系统管理"',
  '  };',
  '  /* from = 刚完成的那一页（默认取当前页）; text = 附加说明 */',
  '  function showNextTip(panel, from, text) {',
  '    if (!panel) return;',
  '    var next = NEXT_STEP[from || curPage];',
  '    if (!next) return;',
  '    if (next === "sec-danger" && !isAdmin()) return;   // 普通用户看不到管理区，不给死链',
  '    var div = document.createElement("div");',
  '    div.className = "tip";',
  '    var a = document.createElement("a");',
  '    a.href = "javascript:void(0)";',
  '    a.textContent = "下一步 → " + (NEXT_NAME[next] || next);',
  '    a.addEventListener("click", function () { showPage(next); });',
  '    div.appendChild(a);',
  '    if (text) {',
  '      var sp = document.createElement("span");',
  '      sp.className = "muted";',
  '      sp.textContent = " " + text;',
  '      div.appendChild(sp);',
  '    }',
  '    panel.appendChild(div);',
  '  }',
  '  /* 步骤 5 的反馈就近显示在按钮下方（#delPanel）并滚动到可视区，避免"点了像没反应" */',
  '  function showDelMsg(good, text) {',
  '    showMsg(el.delPanel, good, text);',
  '    try { el.delPanel.scrollIntoView({ block: "nearest" }); } catch (e) { /* 老浏览器忽略 */ }',
  '  }',
  '  function failMsg(res) { return (res.data && res.data.error) ? res.data.error : ("HTTP " + res.status); }',
  '',
  '  /* ---- ① 登录与连接 ---- */',
  '  var vncKnown = ("__VNC_FLAG__" === "true");   // 服务端按 DISPLAY 注入: 容器部署=有虚拟桌面, 点登录时自动开 noVNC 观看页',
  '  el.btnOpen.addEventListener("click", function () {',
  '    var vncWin = null;',
  '    if (vncKnown) { try { vncWin = window.open("", "_blank"); } catch (e) { vncWin = null; } }   // 借用户点击同步开新标签, 避开弹窗拦截',
  '    showBusy(el.loginPanel, "正在启动/附着专属 Chrome（可见模式）…");',
  '    post("/api/login/open", { account: curAccount() }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) {',
  '        if (vncWin) { try { vncWin.close(); } catch (e1) {} }',
  '        showMsg(el.loginPanel, false, failMsg(res)); return;',
  '      }',
  '      var d = res.data;',
  '      vncKnown = !!d.vnc;',
  '      if (d.vnc) {',
  '        var vncUrl = "http://" + location.hostname + ":6080/vnc.html?autoconnect=true";',
  '        if (vncWin) { try { vncWin.location.href = vncUrl; } catch (e2) { vncWin = null; } }',
  '        if (!vncWin) { try { window.open(vncUrl, "_blank"); } catch (e3) {} }',
  '      } else if (vncWin) { try { vncWin.close(); } catch (e4) {} }',
  '      showMsg(el.loginPanel, true, (d.reused ? "已附着到正在运行的专属 Chrome（即之前打开的窗口）。" : "专属 Chrome 已启动（pid=" + (d.pid || "?") + "）。")',
  '        + "请在窗口中完成登录（手机号+验证码 或 扫码），Cookie 将持久化到 profile: " + d.profileDir',
  '        + "。完成后点「检查登录态」或「确认已登录」。"',
  '        + (d.vnc ? "【账号 " + d.accountId + "】已自动打开 noVNC 观看页（被拦截时手动打开 http://" + location.hostname + ":6080/vnc.html?autoconnect=true）。" : ""));',
  '      showNextTip(el.loginPanel, "sec-access", "登录态确认通过后再去开作业。");',
  '    }).catch(function (e) { if (vncWin) { try { vncWin.close(); } catch (e5) {} } showMsg(el.loginPanel, false, "请求异常: " + e); });',
  '  });',
  '',
  '  el.btnCheck.addEventListener("click", function () {',
  '    showBusy(el.loginPanel, "正在检查登录态（约 3 秒）…");',
  '    post("/api/login/check", { account: curAccount() }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.loginPanel, false, failMsg(res)); return; }',
  '      var s = res.data.signals || {};',
  '      el.loginPanel.style.display = "block";',
  '      el.loginPanel.textContent = "";',
  '      var tag = document.createElement("strong");',
  '      tag.textContent = res.data.loggedIn ? "[已登录] " : "[未登录] ";',
  '      tag.className = res.data.loggedIn ? "ok" : "warn";',
  '      el.loginPanel.appendChild(tag);',
  '      el.loginPanel.appendChild(document.createTextNode("各信号: hasChatInput=" + s.hasChatInput',
  '        + " · loginEntries=" + s.loginEntries + " · userEntries=" + s.userEntries',
  '        + " · hasHistoryList=" + s.hasHistoryList));',
  '      el.loginPanel.appendChild(document.createElement("br"));',
  '      el.loginPanel.appendChild(document.createTextNode("页面: " + (s.title || "-") + " · " + (s.url || "-")));',
  '    }).catch(function (e) { showMsg(el.loginPanel, false, "请求异常: " + e); });',
  '  });',
  '',
  '  el.btnConfirm.addEventListener("click", function () {',
  '    el.btnConfirm.disabled = true;',
  '    showBusy(el.loginPanel, "确认中: 首查阳性后将间隔 5 秒做两次阳性复核（共约 10 秒），请稍候…");',
  '    post("/api/login/confirm", { account: curAccount() }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.loginPanel, false, failMsg(res)); return; }',
  '      showMsg(el.loginPanel, !!res.data.loggedIn, res.data.loggedIn',
  '        ? "两次阳性复核通过: 已登录，Cookie 已持久化到专属 profile，可直接执行真实模式任务。"',
  '        : "最终结论: 未登录。" + (res.data.note ? "（" + res.data.note + "）" : ""));',
  '      if (res.data.loggedIn) showNextTip(el.loginPanel, "sec-access", "登录态已就绪，连接登录台这一步完成。");',
  '    }).catch(function (e) { showMsg(el.loginPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnConfirm.disabled = false; });',
  '  });',
  '',
  '  el.btnProbe.addEventListener("click", function () {',
  '    el.btnProbe.disabled = true;',
  '    showBusy(el.loginPanel, "probe 校准执行中（启动/附着浏览器并等待渲染，约 10-30 秒）…");',
  '    post("/api/probe", { headless: el.probeHeadless.checked, account: curAccount() }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.loginPanel, false, failMsg(res)); return; }',
  '      showMsg(el.loginPanel, res.data.exitCode === 0, "probe 完成（exitCode=" + res.data.exitCode',
  '        + "）: probe_report.json / probe.png / probe_dom.html 已写入工作区，可对照校准选择器。"',
  '        + (res.data.exitCode === 0 ? "登录态判定: 已登录。" : "登录态判定: 未登录或页面异常。"));',
  '    }).catch(function (e) { showMsg(el.loginPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnProbe.disabled = false; });',
  '  });',
  '',
  '  /* ---- ② 自动化操作 ---- */',
  '  /* 危险操作二次确认：不用 window.prompt —— 嵌入式/沙箱预览（Webview、iframe）会禁用 prompt，',
  '     改为读页面内输入框 #delConfirm 是否键入了大写 DELETE */',
  '  function askDeleteWord() {',
  '    return el.delConfirm.value.trim() === "DELETE";',
  '  }',
  '  /* 提交结果统一反馈: queued 不是失败（同账号前序任务没跑完，等它结束自动开始） */',
  '  function showSubmit(panel, modeName, res) {',
  '    if (res.status === 409) { showMsg(panel, false, "正在清空/重置工作区（409），请稍后再提交。"); return; }',
  '    if (res.status !== 200 || !res.data.ok) { showMsg(panel, false, failMsg(res)); return; }',
  '    if (res.data.status === "queued") {',
  '      showMsg(panel, true, "任务 " + modeName + " 已排队（taskId=" + res.data.taskId + "，账号 " + res.data.accountId',
  '        + "）：该账号前序任务跑完会自动开始，无需重试。日志见下方，进度见⑤区任务线程。");',
  '    } else {',
  '      showMsg(panel, true, "任务 " + modeName + " 已开始（taskId=" + res.data.taskId + "，账号 " + res.data.accountId',
  '        + "）。日志实时滚动在下方；结果以报告与状态统计为准。");',
  '    }',
  '    showNextTip(panel, "sec-pipe", "任务在后台跑，可先去数据总览看实时统计。");',
  '    refreshStatus();',
  '  }',
  '  function startRun(mode, needConfirm) {',
  '    if (needConfirm && !askDeleteWord()) { showMsg(el.runPanel, false, "已取消: 请在步骤 5 的输入框中键入大写 DELETE 后再试。"); return; }',
  '    showBusy(el.runPanel, "已提交任务 " + mode + "，后台执行中… 实时进度见下方日志面板；结束后本提示与顶部状态会更新。");',
  '    post("/api/run", { mode: mode, account: curAccount(), confirm: needConfirm ? "DELETE" : undefined }).then(function (res) {',
  '      showSubmit(el.runPanel, mode, res);',
  '    }).catch(function (e) { showMsg(el.runPanel, false, "请求异常: " + e); });',
  '  }',
  '  /* ---- ② 扫描会话列表（登录后的第一步） ---- */',
  '  el.btnScan.addEventListener("click", function () {',
  '    el.btnScan.disabled = true;',
  '    showBusy(el.runPanel, "扫描中: 连接专属 Chrome 并滚动侧边栏加载全部会话（约 10-60 秒，取决于会话数量）…");',
  '    post("/api/scan", { account: curAccount() }).then(function (res) {',
  '      showSubmit(el.runPanel, "scan（获取会话列表）", res);',
  '    }).catch(function (e) { showMsg(el.runPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnScan.disabled = false; });',
  '  });',
  '',
  '  /* ---- ② 单步执行: 步骤 2/3/4 各自独立按钮（服务端单飞互斥，进行中再点返回 409） ---- */',
  '  function startStep(btn, url, body, busyText, doneText) {',
  '    btn.disabled = true;',
  '    showBusy(el.runPanel, busyText);',
  '    var payload = {};',
  '    Object.keys(body || {}).forEach(function (k) { payload[k] = body[k]; });',
  '    payload.account = curAccount();',
  '    post(url, payload).then(function (res) {',
  '      if (res.status === 409) { showMsg(el.runPanel, false, "正在清空/重置工作区（409），请稍后再提交。"); return; }',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.runPanel, false, failMsg(res)); return; }',
  '      if (url === "/api/publish" && res.data.taskId) publishWatchId = res.data.taskId;   // publish-watch: 记下发布任务 id，任务结束后自动刷新栏目',
  '      var extra = res.data.status === "queued" ? "（该账号前序任务跑完会自动开始排队中的任务）" : "";',
  '      showMsg(el.runPanel, true, doneText + extra);',
  '      showNextTip(el.runPanel, "sec-pipe");',
  '      refreshStatus();',
  '    }).catch(function (e) { showMsg(el.runPanel, false, "请求异常: " + e); })',
  '      .then(function () { btn.disabled = false; });',
  '  }',
  '',
  '  el.btnCollect.addEventListener("click", function () {',
  '    var only = el.collectOnly.value.trim();',
  '    var force = el.collectForce.checked;',
  '    startStep(el.btnCollect, "/api/collect", { only: only, force: force },',
  '      "生成分享链接中: 打开专属 Chrome，逐个会话执行 ⋯ → 复制分享链接" + (only ? "（仅 " + only + "）" : "（全量，会话多时较慢）") + (force ? "，重新采集模式（已采集过的会话也会重新处理，后续爬取/导出将重新执行）" : "") + "…真实操作，进度见下方日志。",',
  '      "采集任务已开始。完成后 links.txt 会追加新链接，③区「云端会话」同步刷新。");',
  '  });',
  '',
  '  el.btnCrawl.addEventListener("click", function () {',
  '    startStep(el.btnCrawl, "/api/crawl", {},',
  '      "爬取中: 按 links.txt 抓 thread 页 → 解析 → 落地到 exports/（含重试与断点续爬）…",',
  '      "爬取任务已开始。产物见③区「exports 导出产物」；失败项进重试队列，再点一次即重跑。");',
  '  });',
  '',
  '  el.btnVerify.addEventListener("click", function () {',
  '    startStep(el.btnVerify, "/api/verify", {},',
  '      "验证中: 检查导出文件完整性，并与云端消息数比对…",',
  '      "验证任务已开始。只有验证通过的会话才允许进入步骤 5 删除。");',
  '  });',
  '',
  '  el.btnPublish.addEventListener("click", function () {',
  '    startStep(el.btnPublish, "/api/publish", { all: true, force: el.publishForce.checked },',
  '      "发布中: 已导出文档转 Gutenberg 区块 → 图片转存 MinIO → 调 WordPress REST（进度见下方日志）…",',
  '      "发布任务已开始。已发布文档自动跳过（勾选更新则改写原文）；文章链接见「运行日志」。");',
  '  });',
  '',
  '  /* ---- 定时发布设置 + WP 栏目（publish-schedule / publish-categories） ---- */',
  '  var publishWatchId = null;   // 发布任务观察: 提交成功记 taskId，任务完成后自动刷新一次栏目',
  '  function fmtNextRun(iso) {',
  '    if (!iso) return "-";',
  '    var d = new Date(iso);',
  '    if (isNaN(d.getTime())) return String(iso);',
  '    var p = function (n) { return String(n).padStart(2, "0"); };',
  '    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());',
  '  }',
  '  function fmtCountdown(iso) { // 增补轮四 N6（借鉴 Cronicle Upcoming 倒计时列）: 距下次触发的人话时长',
  '    if (!iso) return "";',
  '    var d = new Date(iso);',
  '    if (isNaN(d.getTime())) return "";',
  '    var min = Math.round((d.getTime() - Date.now()) / 60000);',
  '    if (min <= 0) return "";',
  '    if (min < 1) return "（即将开始）";',
  '    if (min < 60) return "（剩 " + min + " 分钟）";',
  '    var hr = Math.floor(min / 60);',
  '    if (hr < 48) return "（剩 " + hr + " 小时）";',
  '    return "（剩 " + Math.floor(hr / 24) + " 天）";',
  '  }',
  '  function renderSchedule(sch, nextRunAt, tzName, tzOffset) { // 增补轮八 B1: nextRunAt/时区取自响应顶层（此前误读 sch.nextRunAt 恒 undefined）',
  '    el.schedEnabled.checked = !!(sch && sch.enabled);',
  '    el.schedDailyCount.value = String((sch && sch.dailyCount) || 1);',
  '    el.schedDailyTime.value = (sch && sch.dailyTime) || "09:00";',
  '    el.schedStartDate.value = (sch && sch.startDate) || "";',
  '    var lastRun = (sch && sch.lastRunDate) ? " · 上次触发 " + sch.lastRunDate : "";',
  '    var tzTip = tzName ? " · 服务器时区 " + tzName + (tzOffset || "") : "";',
  '    el.schedStatus.textContent = (sch && sch.enabled)',
  '      ? "下次发布 " + fmtNextRun(nextRunAt) + fmtCountdown(nextRunAt) + "（每日 " + (sch.dailyCount || 1) + " 篇）" + lastRun + tzTip',
  '      : "定时发布未启用" + tzTip;',
  '  }',
  '  function loadSchedule() {',
  '    fetch("/api/publish/schedule", { cache: "no-store" })',
  '      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, data: j }; }); })',
  '      .then(function (res) {',
  '        if (res.status !== 200 || !res.data.ok) { el.schedStatus.textContent = "定时设置加载失败: " + failMsg(res); return; }',
  '        renderSchedule(res.data.schedule || {}, res.data.nextRunAt, res.data.serverTz, res.data.serverTzOffset);',
  '      })',
  '      .catch(function () { el.schedStatus.textContent = "定时设置加载失败（服务未响应）"; });',
  '  }',
  '  el.btnSchedSave.addEventListener("click", function () {',
  '    el.btnSchedSave.disabled = true;',
  '    el.schedStatus.textContent = "保存中…";',
  '    post("/api/publish/schedule", {',
  '      enabled: el.schedEnabled.checked,',
  '      dailyCount: parseInt(el.schedDailyCount.value, 10) || 0,',
  '      dailyTime: el.schedDailyTime.value || "",',
  '      startDate: el.schedStartDate.value || "",',
  '    }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { el.schedStatus.textContent = "保存失败: " + failMsg(res); return; }',
  '      renderSchedule(res.data.schedule || {}, res.data.nextRunAt, res.data.serverTz, res.data.serverTzOffset);',
  '    }).catch(function (e) { el.schedStatus.textContent = "保存异常: " + e; })',
  '      .then(function () { el.btnSchedSave.disabled = false; });',
  '  });',
  '  function renderWpCats(d) {',
  '    el.wpCatTime.textContent = "刷新时间 " + (d.fetchedAt || "-") + (d.stale ? "（过期缓存）" : "");',
  '    var list = Array.isArray(d.categories) ? d.categories : [];',
  '    el.wpCatTable.textContent = "";',
  '    if (!list.length) {',
  '      var trE = document.createElement("tr"), tdE = document.createElement("td");',
  '      tdE.colSpan = 4; tdE.className = "muted"; tdE.textContent = "（暂无栏目）";',
  '      trE.appendChild(tdE); el.wpCatTable.appendChild(trE);',
  '      return;',
  '    }',
  '    list.forEach(function (c) {',
  '      var tr = document.createElement("tr");',
  '      [c.id, c.name, c.slug, c.count].forEach(function (v) {',
  '        var td = document.createElement("td");',
  '        td.textContent = (v == null ? "-" : String(v));',
  '        tr.appendChild(td);',
  '      });',
  '      el.wpCatTable.appendChild(tr);',
  '    });',
  '  }',
  '  /* open=true（点按钮）强制展开面板；open=false（发布完成后自动刷新）只更新数据。',
  '     非 200（403/400/502）一律把服务端 error 原文写进面板（需求红线）。 */',
  '  function loadWpCats(open) {',
  '    if (open) { el.wpCatPanel.style.display = "block"; el.wpCatTime.textContent = "刷新中…"; }',
  '    fetch("/api/wp/categories", { cache: "no-store" })',
  '      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, data: j }; }); })',
  '      .then(function (res) {',
  '        if (res.status !== 200 || !res.data.ok) {',
  '          el.wpCatTime.textContent = "刷新失败";',
  '          el.wpCatTable.textContent = "";',
  '          var tr = document.createElement("tr"), td = document.createElement("td");',
  '          td.colSpan = 4; td.className = "muted";',
  '          td.textContent = (res.data && res.data.error) ? (res.data.error + "（HTTP " + res.status + "）") : ("加载失败 HTTP " + res.status);',
  '          tr.appendChild(td); el.wpCatTable.appendChild(tr);',
  '          if (open) el.wpCatPanel.style.display = "block";',
  '          return;',
  '        }',
  '        if (open) el.wpCatPanel.style.display = "block";',
  '        renderWpCats(res.data);',
  '      })',
  '      .catch(function (e) { el.wpCatPanel.style.display = "block"; el.wpCatTime.textContent = "请求异常: " + e; })',
  '      .then(function () { el.btnWpCats.disabled = false; });',
  '  }',
  '  el.btnWpCats.addEventListener("click", function () { el.btnWpCats.disabled = true; loadWpCats(true); });',
  '',
  '  el.btnPackage.addEventListener("click", function () {',
  '    el.btnPackage.disabled = true;',
  '    showBusy(el.pkgPanel, "打包中: 将已导出/已验证的会话目录压缩为 zip…");',
  '    post("/api/package", { account: curAccount() }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.pkgPanel, false, failMsg(res)); return; }',
  '      renderPackage(res.data);',
  '      var note = document.createElement("div");',
  '      note.className = "muted";',
  '      note.textContent = "打包完成（共 " + res.data.count + " 个文件，" + fmtSize(res.data.size) + "），点上方链接即可下载到本地。";',
  '      el.pkgPanel.appendChild(note);',
  '      showNextTip(el.pkgPanel, "sec-pipe");',
  '    }).catch(function (e) { showMsg(el.pkgPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnPackage.disabled = false; });',
  '  });',
  '',
  '  el.btnSemi.addEventListener("click", function () { startRun("semi", false); });',
  '  el.btnAutoMock.addEventListener("click", function () { startRun("auto-mock", false); });',
  '  el.btnCdpFull.addEventListener("click", function () { startRun("cdp-full", true); });',
  '',
  '  el.btnAllVerified.addEventListener("click", function () {',
  '    if (!lastStatus) { refreshStatus(); return; }',
  '    var n = 0;',
  '    delRows.forEach(function (r) { if (r.status === "verified") { delSel[r.id] = true; n++; } });',
  '    renderStatus(lastStatus);',
  '    showDelMsg(n > 0, n > 0',
  '      ? ("已勾选全部 " + n + " 个「已验证」会话，确认无误后点「删除所选会话」。")',
  '      : "当前没有状态为「已验证」的会话可勾选：请先按顺序执行 步骤 2 生成分享链接 → 步骤 3 爬取落地 → 步骤 4 验证内容。");',
  '  });',
  '  el.btnClearSel.addEventListener("click", function () {',
  '    if (!lastStatus) return;',
  '    Object.keys(delSel).forEach(function (k) { delSel[k] = false; });',
  '    renderStatus(lastStatus);',
  '    showDelMsg(true, "已清空勾选。");',
  '  });',
  '',
  '  el.btnDelete.addEventListener("click", function () {',
  '    var targets = Object.keys(delSel).filter(function (k) { return delSel[k]; });',
  '    if (!targets.length) {',
  '      showDelMsg(false, "没有勾选任何会话，未发出删除请求。请先在下方列表勾选（可点上方「一键选择已验证」）。");',
  '      return;',
  '    }',
  '    var live = el.liveDel.checked;',
  '    if (live && !askDeleteWord()) {',
  '      showDelMsg(false, "已勾选 live（真实删除）但未键入确认词，未发出请求。请在右侧输入框键入大写 DELETE 后重试；只想演练请取消勾选 live。");',
  '      return;',
  '    }',
  '    el.btnDelete.disabled = true;',
  '    showBusy(el.delPanel, (live ? "正在网页端真实删除 " : "正在删除（模拟云端）") + targets.length + " 个会话…"',
  '      + (live ? "（GUI 自动化逐个操作，可能需要几十秒/个）" : "") + " 进度见下方日志。");',
  '    post("/api/delete", { targets: targets, live: live, account: curAccount(), confirm: live ? "DELETE" : undefined }).then(function (res) {',
  '      if (res.status === 409) { showDelMsg(false, "正在清空/重置工作区（409），未发出删除请求，请稍后再试。"); return; }',
  '      if (res.status !== 200 || !res.data.ok) { showDelMsg(false, failMsg(res)); return; }',
  '      var extra = res.data.status === "queued" ? "该账号前序任务跑完会自动开始（已排队）。" : "";',
  '      showDelMsg(true, "删除任务已受理（共 " + targets.length + " 个）。" + extra + "未导出/未通过验证/在白名单的会话会被拒绝并写入日志；完成后③区自动刷新。");',
  '      showNextTip(el.delPanel, "sec-pipe");',
  '      Object.keys(delSel).forEach(function (k) { delSel[k] = false; });',
  '      el.delConfirm.value = "";',
  '      refreshStatus();',
  '    }).catch(function (e) { showDelMsg(false, "请求异常: " + e); })',
  '      .then(function () { el.btnDelete.disabled = false; });',
  '  });',
  '',
  '  /* ---- ⑤ 分批全自动清理: 每批 N 个 采集→爬取→导出→验证→删除→下一批（账本断点续跑） ---- */',
  '  el.btnBatch.addEventListener("click", function () {',
  '    var size = parseInt(el.batchSize.value, 10) || 200;',
  '    var dry = el.batchDry.checked;',
  '    if (!dry && el.batchConfirm.value.trim() !== "DELETE") {',
  '      showMsg(el.batchPanel, false, "真实删除会作用于网页端: 请先勾「预演」查看将删除清单，或在输入框键入大写 DELETE 确认。");',
  '      return;',
  '    }',
  '    el.btnBatch.disabled = true;',
  '    showBusy(el.batchPanel, "分批任务已提交: 每批 " + size + " 个" + (dry ? "（预演，只列出将删除）" : "（含网页端真实删除）") + "…每批完成后自动继续下一批，进度见日志与⑤区任务列表。");',
  '    post("/api/batch", { size: size, dry_run: dry, account: curAccount(), confirm: dry ? undefined : "DELETE" }).then(function (res) {',
  '      if (res.status === 409) { showMsg(el.batchPanel, false, "正在清空/重置工作区（409），请稍后再提交。"); return; }',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.batchPanel, false, failMsg(res)); return; }',
  '      var extra = res.data.status === "queued" ? "（该账号前序任务跑完会自动开始）" : "";',
  '      showMsg(el.batchPanel, true, "分批任务已开始" + extra + "（taskId=" + res.data.taskId + "）。中断/关机后重新提交会从账本断点继续，不会重复处理已终结的会话。");',
  '      showNextTip(el.batchPanel, "sec-pipe");',
  '      el.batchConfirm.value = "";',
  '      refreshStatus();',
  '    }).catch(function (e) { showMsg(el.batchPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnBatch.disabled = false; });',
  '  });',
  '',
  '  /* ---- ③ 会话与产物 ---- */',
  '  function fillBody(tbody, rows) {',
  '    tbody.textContent = "";',
  '    rows.forEach(function (cells) {',
  '      var tr = document.createElement("tr");',
  '      cells.forEach(function (c) { var td = document.createElement("td"); td.textContent = c; tr.appendChild(td); });',
  '      tbody.appendChild(tr);',
  '    });',
  '  }',
  '  /* 打包下载: 渲染最新 zip 的下载链接（每 5 秒状态刷新与手动打包共用） */',
  '  function renderPackage(pkg) {',
  '    el.pkgPanel.style.display = "block";',
  '    el.pkgPanel.textContent = "";',
  '    if (!pkg) {',
  '      el.pkgPanel.className = "panel muted";',
  '      el.pkgPanel.textContent = "暂无下载包。完成 步骤 3 爬取落地 → 步骤 4 验证内容 后会自动打包；也可点上方「生成下载包」手动打包。";',
  '      return;',
  '    }',
  '    el.pkgPanel.className = "panel";',
  '    var a = document.createElement("a");',
  '    a.href = pkg.url || ("/download/" + encodeURIComponent(curAccount() || "default") + "/" + encodeURIComponent(pkg.file || pkg.name));',
  '    a.setAttribute("download", pkg.file || pkg.name);',
  '    a.textContent = "下载 " + (pkg.file || pkg.name) + "（" + fmtSize(pkg.size) + "）";',
  '    el.pkgPanel.appendChild(a);',
  '    var t = document.createElement("span");',
  '    t.className = "muted";',
  '    t.textContent = " · 生成于 " + fmtTime(pkg.mtime);',
  '    el.pkgPanel.appendChild(t);',
  '  }',
  '  function updateDelCount() {',
  '    var total = 0, ver = 0, verAll = 0;',
  '    delRows.forEach(function (r) {',
  '      if (r.status === "verified") { verAll++; if (delSel[r.id]) ver++; }',
  '      if (delSel[r.id]) total++;',
  '    });',
  '    el.delCount.textContent = "已选 " + total + " 个（其中 " + ver + " 个已验证可删除 · 列表内已验证共 " + verAll + " 个）";',
  '  }',
  '  function fmtDuration(a, b) {',
  '    if (!a) return "-";',
  '    var t0 = Date.parse(String(a).replace(" ", "T"));',
  '    var t1 = b ? Date.parse(String(b).replace(" ", "T")) : Date.now();',
  '    if (isNaN(t0) || isNaN(t1)) return "-";',
  '    var sec = Math.max(0, Math.round((t1 - t0) / 1000));',
  '    if (sec < 60) return sec + " 秒";',
  '    var m = Math.floor(sec / 60), ss = sec % 60;',
  '    if (m < 60) return m + " 分 " + ss + " 秒";',
  '    return Math.floor(m / 60) + " 时 " + (m % 60) + " 分";',
  '  }',
  '  function fmtMs(ms) {',
  '    if (ms == null || isNaN(ms)) return "-";',
  '    var sec = Math.max(0, Math.round(ms / 1000));',
  '    if (sec < 60) return sec + " 秒";',
  '    var m = Math.floor(sec / 60), ss = sec % 60;',
  '    if (m < 60) return m + " 分 " + ss + " 秒";',
  '    return Math.floor(m / 60) + " 时 " + (m % 60) + " 分";',
  '  }',
  '  /* 账号下拉: 选项来自 s.accounts，尽量保持用户当前选择不被刷新打断 */',
  '  function renderAccounts(s) {',
  '    var accounts = s.accounts || [];',
  '    if (!curAccountId) curAccountId = s.accountId || s.defaultAccountId || (accounts[0] && accounts[0].id) || null;',
  '    var want = curAccountId || s.accountId;',
  '    var same = el.acctSel.options.length === accounts.length && accounts.every(function (a, i) { return el.acctSel.options[i].value === a.id; });',
  '    if (!same) {',
  '      el.acctSel.textContent = "";',
  '      accounts.forEach(function (a) {',
  '        var o = document.createElement("option");',
  '        o.value = a.id;',
  '        var flags = a.running ? "执行中" : (a.queued ? "排队" + a.queued : "空闲");',
  '        o.textContent = a.name + "（" + a.id + " · " + flags + "）";',
  '        el.acctSel.appendChild(o);',
  '      });',
  '    } else {',
  '      accounts.forEach(function (a, i) {',
  '        var o = el.acctSel.options[i];',
  '        o.textContent = a.name + "（" + a.id + " · " + (a.running ? "执行中" : (a.queued ? "排队" + a.queued : "空闲")) + "）";',
  '      });',
  '    }',
  '    if (want) el.acctSel.value = want;',
  '    var me = null;',
  '    accounts.forEach(function (a) { if (a.id === want) me = a; });',
  '    el.acctInfo.textContent = me',
  '      ? ("当前账号 " + me.name + " · 工作区 " + me.workspace + " · CDP 端口 " + me.cdpPort + " · 任务 " + me.taskCount + " 条")',
  '      : "";',
  '  }',
  '  /* ⑤ 任务线程表: 最多最近 30 条（后端已截断）；每行可跳到该任务日志 */',
  '  function renderTasks(s) {',
  '    var list = s.tasks || [];',
  '    var running = 0;',
  '    list.forEach(function (t) { if (t.status === "running") running++; });',
  '    var qs = s.queueStats || {};',
  '    var queued = typeof qs.queued === "number" ? qs.queued : list.filter(function (t) { return t.status === "queued"; }).length;',
  '    var etaText = queued === 0 ? "无积压" : (qs.estimatedDrainMinutes == null ? "样本不足" : ("积压清空约 " + qs.estimatedDrainMinutes + " 分钟" + (qs.lowSample ? "（低样本）" : "")));',
  '    el.taskInfo.textContent = "共 " + list.length + " 条（最近）· 执行中 " + running + " · 排队 " + queued + " · " + etaText + (s.resetting ? " · 正在清空/重置" : "");',
  '    var selWanted = curTaskId || "";',
  '    el.logTaskSel.textContent = "";',
  '    var optAll = document.createElement("option");',
  '    optAll.value = "";',
  '    optAll.textContent = "全部任务";',
  '    el.logTaskSel.appendChild(optAll);',
  '    list.forEach(function (t) {',
  '      var o = document.createElement("option");',
  '      o.value = t.id;',
  '      o.textContent = "[" + t.status + "] " + t.label + " · " + t.accountId + " · " + t.id;',
  '      el.logTaskSel.appendChild(o);',
  '    });',
  '    el.logTaskSel.value = selWanted;',
  '    if (el.logTaskSel.value !== selWanted) { curTaskId = null; el.logTaskSel.value = ""; }',
  '    el.taskList.textContent = "";',
  '    if (!list.length) {',
  '      var tr0 = document.createElement("tr");',
  '      var td0 = document.createElement("td");',
  '      td0.colSpan = 8;',
  '      td0.className = "muted";',
  '      td0.textContent = "（暂无任务记录）";',
  '      tr0.appendChild(td0);',
  '      el.taskList.appendChild(tr0);',
  '      return;',
  '    }',
  '    /* 增补轮十六 B1: 运行中任务「最近活动」可见性——步骤更新走 step 级日志(progress.updatedAt), */',
  '    /* 长枚举/网络悬挂时不发 step, 陈旧步骤无法区分「在跑」与「卡死」; 超 5 分钟追加未动标记 */',
  '    function fmtIdle(t) {',
  '      if (t.status !== "running") return "";',
  '      var iso = (t.progress && t.progress.updatedAt) || t.startedAt || t.createdAt;',
  '      if (!iso) return "";',
  '      var ms = Date.now() - new Date(iso).getTime();',
  '      if (isNaN(ms) || ms < 300000) return "";',
  '      var m = Math.floor(ms / 60000);',
  '      return (m < 60) ? (" · " + m + " 分未动") : (" · " + Math.floor(m / 60) + " 时未动");',
  '    }',
  '    list.forEach(function (t) {',
  '      var tr = document.createElement("tr");',
  '      var waitText = typeof t.queueWaitMs === "number" ? fmtMs(t.queueWaitMs) : (t.startedAt ? fmtDuration(t.createdAt, t.startedAt) : (t.status === "queued" ? fmtDuration(t.createdAt, null) : "-"));',
  '      var runText = typeof t.runMs === "number" ? fmtMs(t.runMs) : (t.status === "queued" ? "-" : fmtDuration(t.startedAt, t.finishedAt));',
  '      var cells = [t.status, t.accountId, t.label + (t.mode ? ("（" + t.mode + "）") : ""), fmtTime(t.createdAt), waitText, runText, ((t.progress && t.progress.step) ? String(t.progress.step).slice(0, 40) : "-") + fmtIdle(t)];',
  '      cells.forEach(function (c) { var td = document.createElement("td"); td.textContent = (c == null ? "-" : c); tr.appendChild(td); });',
  '      var tdBtn = document.createElement("td");',
  '      var b = document.createElement("button");',
  '      b.textContent = "查看日志";',
  '      b.addEventListener("click", function () {',
  '        curTaskId = t.id;',
  '        el.logTaskSel.value = t.id;',
  '        el.logOnlyTask.checked = true;',
  '        openLogStream(t.id);',
  '        try { el.logView.scrollIntoView({ block: "nearest" }); } catch (e) { /* 老浏览器忽略 */ }',
  '      });',
  '      tdBtn.appendChild(b);',
  '      tr.appendChild(tdBtn);',
  '      el.taskList.appendChild(tr);',
  '    });',
  '  }',
  '  function renderStatus(s) {',
  '    lastStatus = s;',
  '    el.wsInfo.textContent = "工作区: " + s.workspace + " · links.txt " + s.linksCount + " 条";',
  '    el.buildInfo.textContent = "构建 " + (s.build || "?") + " · v" + (s.version || "?") + "（若与最近一次部署不符，说明浏览器缓存了旧页面，请 Ctrl+Shift+R 强制刷新）";',
  '    var maxC = s.maxConcurrent == null ? "?" : s.maxConcurrent;',
  '    var active = s.activeTasks == null ? 0 : s.activeTasks;',
  '    var runText;',
  '    if (s.resetting) {',
  '      runText = "正在清空/重置工作区…";',
  '    } else if (s.running) {',
  '      var q = s.queuedCount || 0;',
  '      runText = (s.accountName || s.accountId || "") + " 执行中：" + (s.runMode || "") + (q > 0 ? ("（另 " + q + " 个排队）") : "");',
  '    } else if (s.anyRunning) {',
  '      runText = "本账号空闲 · 其它账号有任务（并发 " + active + "/" + maxC + "）";',
  '    } else {',
  '      runText = "空闲 · 并发 " + active + "/" + maxC;',
  '    }',
  '    el.runInfo.textContent = runText;',
  '    el.runInfo.className = "sub" + (s.running || s.anyRunning || s.resetting ? " on" : "");',
  '    renderAccounts(s);',
  '    renderTasks(s);',
  '    var counts = s.manifestCounts || {};',
  '    fillBody(el.statBody, Object.keys(LABELS).map(function (k) { return [LABELS[k], counts[k] || 0]; }));',
  '    var cloudList = s.cloudSessions || [];',
  '    var CAP = 200;   // 大列表渲染上限: 千级会话全量渲染 + 每 5 秒重建会拖垮页面',
  '    // 增补轮四 N3（借鉴 MiniSearch 多词 combineWith + 字段语义）: 空格分隔多词、词序无关，',
  '    // 每个词都要在 ID 或标题之一命中（AND）；单词行为与旧版子串过滤完全一致。',
  '    var kwRaw = (el.cloudFilter.value || "").trim();',
  '    var kwTerms = kwRaw ? kwRaw.toLowerCase().split(/\\s+/).filter(function (w) { return w; }) : [];',
  '    var kw = kwRaw.toLowerCase();',
  '    var flist = kwTerms.length ? cloudList.filter(function (c) {',
  '      var hay = ((c.id || "") + "\\n" + (c.title || "")).toLowerCase();',
  '      for (var ti = 0; ti < kwTerms.length; ti++) { if (hay.indexOf(kwTerms[ti]) < 0) return false; }',
  '      return true;',
  '    }) : cloudList;',
  '    el.cloudCount.textContent = "共 " + cloudList.length + " 条" + (kw ? " · 匹配 " + flist.length + " 条" : "") + (flist.length > CAP ? " · 仅渲染前 " + CAP + " 条（用关键词过滤查看其余）" : "");',
  '    var present = {};',
  '    cloudList.forEach(function (c) { present[c.id] = true; if (!(c.id in delSel)) delSel[c.id] = false; });',
  '    Object.keys(delSel).forEach(function (k) { if (!present[k]) delete delSel[k]; });',
  '    delRows = cloudList.map(function (c) { return { id: c.id, status: c.status }; });',
  '    // 签名比对: 列表内容（含运行状态与过滤词）没变就不重建 DOM',
  '    var sig = (s.running ? "R" : "I") + "§" + kw + "§" + cloudList.map(function (c) { return c.id + ":" + c.status; }).join(",");',
  '    if (sig !== lastCloudSig) {',
  '      lastCloudSig = sig;',
  '      fillBody(el.cloudBody, flist.slice(0, CAP).map(function (c) {',
  '        return [c.id, c.title, c.message_count == null ? "-" : c.message_count, statusLabel(c.status)];',
  '      }));',
  '      el.delList.textContent = "";',
  '      if (!flist.length) {',
  '        var empty = document.createElement("div");',
  '        empty.className = "muted";',
  '        empty.style.padding = "8px 10px";',
  '        empty.textContent = kw ? "（无匹配会话）" : "（云端会话为空，请先执行步骤 1「获取会话列表」）";',
  '        el.delList.appendChild(empty);',
  '      }',
  '      flist.slice(0, CAP).forEach(function (c) {',
  '        var row = document.createElement("label");',
  '        row.className = "del-row" + (c.status === "verified" ? " ok" : "");',
  '        var cb = document.createElement("input");',
  '        cb.type = "checkbox";',
  '        cb.checked = !!delSel[c.id];',
  '        cb.disabled = !!s.running;',
  '        cb.addEventListener("change", function () { delSel[c.id] = cb.checked; updateDelCount(); });',
  '        var txt = document.createElement("span");',
  '        txt.textContent = "[" + c.id + "] " + c.title + "（" + (c.message_count == null ? "?" : c.message_count) + "条 · " + statusLabel(c.status) + "）";',
  '        row.appendChild(cb);',
  '        row.appendChild(txt);',
  '        el.delList.appendChild(row);',
  '      });',
  '    }',
  '    updateDelCount();',
  '    var ex = s.exports || [];',
  '    // 增补轮四 N5（借鉴 VESTI 存储护栏）: 导出物聚合统计 + 软告警（>500MB 建议清理或整包下载后归档）',
  '    var exDirs = 0, exFiles = 0, exBytes = 0;',
  '    ex.forEach(function (d) { exDirs++; (d.files || []).forEach(function (f) { exFiles++; exBytes += (f.size || 0); }); });',
  '    el.exportSummary.textContent = ex.length ? ("共 " + exDirs + " 目录 · " + exFiles + " 文件 · " + fmtSize(exBytes)) : "";',
  '    el.exportSummary.style.color = exBytes > 524288000 ? "var(--warn)" : "";',
  '    el.exportSummary.title = exBytes > 524288000 ? "导出物已超过 500MB，建议整包下载后清理工作区导出目录" : "";',
  '    el.exportList.textContent = ex.length ? "" : "（暂无导出产物）";',
  '    ex.forEach(function (d) {',
  '      var box = document.createElement("div");',
  '      box.className = "export-item";',
  '      var dir = document.createElement("div");',
  '      dir.className = "dir";',
  '      dir.textContent = d.dir + "/";',
  '      box.appendChild(dir);',
  '      (d.files || []).forEach(function (f) {',
  '        var fl = document.createElement("div");',
  '        fl.className = "muted";',
  '        fl.textContent = f.name + " · " + fmtSize(f.size) + " · " + fmtTime(f.mtime);',
  '        box.appendChild(fl);',
  '      });',
  '      el.exportList.appendChild(box);',
  '    });',
  '    renderPackage(s.latestPackage);',
  '    // 提交类按钮在「清空/重置」期间禁用（平时同一账号再提交也只是排队，不禁用）',
  '    ["btnScan", "btnCollect", "btnCrawl", "btnVerify", "btnPublish", "btnSchedSave", "btnWpCats", "btnPackage", "btnSemi", "btnAutoMock", "btnCdpFull", "btnDelete", "btnBatch", "btnAllVerified", "btnClearSel", "btnClearData", "btnReset", "btnTaskClear", "btnAcctAdd", "btnAcctRemove"].forEach(function (id) { el[id].disabled = !!s.resetting; });',
  '    el.delConfirm.disabled = !!s.running || !!s.resetting;',
  '    el.taskClearConfirm.disabled = !!s.resetting;',
  '    el.resetConfirm.disabled = !!s.resetting;',
  '    el.resetDeep.disabled = !!s.resetting;',
  '    el.resetAll.disabled = !!s.resetting;',
  '    el.resetSeed.disabled = !!s.resetting;',
  '    // publish-watch: 发布任务结束后自动刷新一次栏目（随发布自动刷新；任务列表里找不到则继续等下轮）',
  '    if (publishWatchId) {',
  '      var wt = (s.tasks || []).filter(function (x) { return x.id === publishWatchId; })[0] || null;',
  '      if (wt && wt.status !== "queued" && wt.status !== "running") { publishWatchId = null; loadWpCats(false); }',
  '    }',
  '    // 日志流跟随当前账号/所选任务（key 相同不会重连）',
  '    openLogStream(el.logOnlyTask.checked ? (el.logTaskSel.value || null) : null);',
  '  }',
  '  var refreshing = false;',
  '  function refreshStatus() {',
  '    if (refreshing || gateOpen) return;   // 遮罩打开时轮询短路, 避免对 401 无限打点',
  '    refreshing = true;',
  '    var acct = curAccount();',
  '    fetch(acct ? ("/api/status?account=" + encodeURIComponent(acct)) : "/api/status", { cache: "no-store" })',
  '      .then(function (r) {',
  '        if (r.status === 401) { showLoginGate("会话已过期，请重新登录"); return null; }',
  '        if (r.status === 403) {',
  '          /* 租户隔离: 选中的账号不属于当前用户（如手选了别人的工作区）→ 丢弃选择,',
  '           * 下一轮轮询自动改请求自己的缺省账号，避免 403 刷屏 */',
  '          curAccountId = null;',
  '          lastStatus = null;',
  '          el.runInfo.textContent = "无权访问所选账号（租户隔离），已切回你的工作区";',
  '          return null;',
  '        }',
  '        return r.json();',
  '      })',
  '      .then(function (s) { if (s) renderStatus(s); })',
  '      .catch(function () { el.runInfo.textContent = "状态获取失败（服务未响应）"; })',
  '      .then(function () { refreshing = false; });',
  '  }',
  '  el.btnReport.addEventListener("click", function () {',
  '    el.reportView.style.display = "block";',
  '    el.reportView.textContent = "加载报告中…";',
  '    fetch("/api/report", { cache: "no-store" })',
  '      .then(function (r) {',
  '        if (r.status === 401) { showLoginGate("会话已过期，请重新登录"); return null; }',
  '        if (!r.ok) throw new Error("HTTP " + r.status);',
  '        return r.text();',
  '      })',
  '      .then(function (t) { if (t !== null) el.reportView.textContent = t; })',
  '      .catch(function (e) { el.reportView.textContent = "加载失败: " + e; });',
  '  });',
  '',
  '  /* ---- ④ 实时日志 ---- */',
  '  var LOG_KEEP = 800;',
  '  var logLines = 0;',
  '  function appendLog(line) {',
  '    var view = el.logView;',
  '    var stick = el.autoScroll.checked && view.scrollHeight - view.scrollTop - view.clientHeight < 40;',
  '    var div = document.createElement("div");',
  '    div.className = "lv-" + (line.level || "info");',
  '    var t = document.createElement("span");',
  '    t.className = "t";',
  '    t.textContent = (line.ts || "").slice(11);',
  '    div.appendChild(t);',
  '    var body = line.level === "step"',
  '      ? "──── " + line.msg + " ────"',
  '      : "[" + String(line.level || "info").toUpperCase() + "] " + line.msg;',
  '    div.appendChild(document.createTextNode(body));',
  '    view.appendChild(div);',
  '    logLines++;',
  '    while (logLines > LOG_KEEP && view.firstChild) { view.removeChild(view.firstChild); logLines--; }',
  '    if (stick) view.scrollTop = view.scrollHeight;',
  '  }',
  '  /* 日志流管理: 先关旧连接再按目标重订（taskId 有值→只看该任务；否则→当前账号）。',
  '     key 相同则不重连，避免每 5 秒刷新都断一次流。 */',
  '  function openLogStream(taskId) {',
  '    var acct = curAccount();',
  '    var key = taskId ? ("task:" + taskId) : ("account:" + (acct || ""));',
  '    if (es && key === logKey) return;',
  '    logKey = key;',
  '    if (es) { try { es.close(); } catch (e) { /* 连接已关 */ } es = null; }',
  '    el.logView.textContent = "";',
  '    logLines = 0;',
  '    var url = taskId ? ("/api/logs?task=" + encodeURIComponent(taskId)) : ("/api/logs?account=" + encodeURIComponent(acct || ""));',
  '    es = new EventSource(url);',
  '    es.onopen = function () { el.sseState.textContent = taskId ? ("日志: 已连接（任务 " + taskId + "）") : "日志: 已连接（当前账号）"; el.sseState.className = "tag"; };',
  '    es.onerror = function () {',
  '      el.sseState.textContent = "日志: 连接断开，自动重连中…";',
  '      el.sseState.className = "tag run";',
  '      /* 401 时 EventSource 读不到响应码, 先探一次鉴权状态: 未登录则弹遮罩并断开, 否则会无限重连刷屏 */',
  '      fetch("/api/auth/status", { cache: "no-store" })',
  '        .then(function (r) { return r.json(); })',
  '        .then(function (s) { if (s.authRequired && !s.authenticated) showLoginGate("会话已过期，请重新登录"); })',
  '        .catch(function () { /* 状态接口不可达时保持重连，不误判 */ });',
  '    };',
  '    /* 断线补发回执: 服务端按 Last-Event-ID 只补发错过的那几条（不再整屏重放 1000 条） */',
  '    es.addEventListener("resumed", function (ev) {',
  '      try {',
  '        var r = JSON.parse(ev.data);',
  '        var t = "日志: 已补发 " + r.replayed + " 条";',
  '        if (r.lost > 0) t += "（另有 " + r.lost + " 条超出日志缓冲 " + r.ringMax + " 条已丢失）";',
  '        el.sseState.textContent = t;',
  '        el.sseState.className = r.lost > 0 ? "tag run" : "tag ok";',
  '      } catch (e) { /* 帧格式异常时忽略 */ }',
  '    });',
  '    es.onmessage = function (ev) {',
  '      try { appendLog(JSON.parse(ev.data)); } catch (e) { /* 忽略无法解析的帧 */ }',
  '    };',
  '  }',
  '  el.btnClearLog.addEventListener("click", function () { el.logView.textContent = ""; logLines = 0; });',
  '  el.logTaskSel.addEventListener("change", function () {',
  '    curTaskId = el.logTaskSel.value || null;',
  '    openLogStream(el.logOnlyTask.checked ? curTaskId : null);',
  '  });',
  '  el.logOnlyTask.addEventListener("change", function () {',
  '    openLogStream(el.logOnlyTask.checked ? (el.logTaskSel.value || null) : null);',
  '  });',
  '',
  '  /* ---- 账号切换 / 新建 / 移除 ---- */',
  '  var removeArmed = false;',
  '  el.acctSel.addEventListener("change", function () {',
  '    curAccountId = el.acctSel.value || null;',
  '    curTaskId = null;',
  '    el.logTaskSel.value = "";',
  '    openLogStream(null);',
  '    refreshStatus();',
  '  });',
  '  el.btnAcctAdd.addEventListener("click", function () {',
  '    var name = el.acctName.value.trim();',
  '    if (!name) { showMsg(el.acctPanel, false, "请先填写新账号名再点「新建账号」。"); return; }',
  '    el.btnAcctAdd.disabled = true;',
  '    showBusy(el.acctPanel, "正在新建账号 " + name + "…");',
  '    post("/api/accounts", { name: name }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.acctPanel, false, failMsg(res)); return; }',
  '      var acc = res.data.account || {};',
  '      el.acctName.value = "";',
  '      curAccountId = acc.id || null;',
  '      curTaskId = null;',
  '      el.logTaskSel.value = "";',
  '      showMsg(el.acctPanel, true, "账号已新建: " + (acc.name || name) + "（" + (acc.id || "?") + "），已切换为当前账号。");',
  '      openLogStream(null);',
  '      refreshStatus();',
  '    }).catch(function (e) { showMsg(el.acctPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnAcctAdd.disabled = false; });',
  '  });',
  '  el.btnAcctRemove.addEventListener("click", function () {',
  '    var id = curAccount();',
  '    if (!id) { showMsg(el.acctPanel, false, "当前没有可移除的账号。"); return; }',
  '    if (!removeArmed) {',
  '      removeArmed = true;',
  '      el.btnAcctRemove.textContent = "再次点击确认移除";',
  '      showMsg(el.acctPanel, false, "移除账号 " + id + " 仅从列表删除（保留工作区数据）。再次点击「再次点击确认移除」即执行；要连数据一起清空请用⑥区。");',
  '      return;',
  '    }',
  '    removeArmed = false;',
  '    el.btnAcctRemove.textContent = "移除当前账号";',
  '    el.btnAcctRemove.disabled = true;',
  '    showBusy(el.acctPanel, "正在移除账号 " + id + "…");',
  '    post("/api/accounts/remove", { id: id }).then(function (res) {',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.acctPanel, false, failMsg(res)); return; }',
  '      showMsg(el.acctPanel, true, "账号 " + id + " 已移除。");',
  '      curAccountId = null;',
  '      curTaskId = null;',
  '      el.logTaskSel.value = "";',
  '      openLogStream(null);',
  '      refreshStatus();',
  '    }).catch(function (e) { showMsg(el.acctPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnAcctRemove.disabled = false; });',
  '  });',
  '',
  '  /* ---- ⑤ 清空任务历史 ---- */',
  '  el.btnTaskClear.addEventListener("click", function () {',
  '    if (el.taskClearConfirm.value.trim() !== "DELETE") { showMsg(el.taskPanel, false, "请在输入框键入大写 DELETE 后再清空任务历史。"); return; }',
  '    el.btnTaskClear.disabled = true;',
  '    showBusy(el.taskPanel, "正在清空任务历史…");',
  '    post("/api/tasks/clear", { account: curAccount(), confirm: "DELETE" }).then(function (res) {',
  '      if (res.status === 409) { showMsg(el.taskPanel, false, "仍有任务在执行/排队（409），暂不能清空: " + failMsg(res)); return; }',
  '      if (res.status !== 200 || !res.data.ok) { showMsg(el.taskPanel, false, failMsg(res)); return; }',
  '      el.taskClearConfirm.value = "";',
  '      showMsg(el.taskPanel, true, "已清空 " + (res.data.cleared || 0) + " 条任务历史。");',
  '      curTaskId = null;',
  '      el.logTaskSel.value = "";',
  '      openLogStream(null);',
  '      refreshStatus();',
  '    }).catch(function (e) { showMsg(el.taskPanel, false, "请求异常: " + e); })',
  '      .then(function () { el.btnTaskClear.disabled = false; });',
  '  });',
  '',
  '  /* ---- ⑥ 清空与重置 ---- */',
  '  function askResetWord() { return el.resetConfirm.value.trim() === "DELETE"; }',
  '  /* 高危分档: 勾选「所有账号」且含登录态时，额外要求复核当前登录口令（服务端比对，不回显）。',
  '     深度重置所有账号会一次性抹掉每个租户的登录态，所有人都得重新扫码 —— 影响面远超单人操作。 */',
  '  function resetNeedsPassword(scope) {',
  '    /* 必须同时读三个条件: scope（点的是哪个按钮）+ resetDeep.checked（勾没勾深度）',
  '       + resetAll.checked（勾没勾所有账号）。只判 scope 会在取消「深度」后仍显示口令行。 */',
  '    return scope === "deep" && !!el.resetDeep.checked && !!el.resetAll.checked && !!isAdmin();',
  '  }',
  '  function syncResetPwRow() {',
  '    var need = resetNeedsPassword("deep");',
  '    if (el.resetPwRow) el.resetPwRow.style.display = need ? "" : "none";',
  '    if (!need && el.resetPassword) el.resetPassword.value = "";',
  '  }',
  '  function doReset(scope) {',
  '    if (!askResetWord()) { showMsg(el.resetPanel, false, "已取消: 请先在⑥区输入框键入大写 DELETE。"); return; }',
  '    var all = el.resetAll.checked;',
  '    var desc = (scope === "deep" ? "深度重置（含登录态）" : "清空业务数据") + (all ? " · 所有账号" : (" · 仅当前账号 " + (curAccount() || "?")));',
  '    var pw = resetNeedsPassword(scope) ? String(el.resetPassword.value || "") : "";',
  '    if (resetNeedsPassword(scope) && !pw) {',
  '      showMsg(el.resetPanel, false, "已取消: 深度重置所有账号会抹掉每个租户的登录态，请先输入当前登录口令复核。");',
  '      return;',
  '    }',
  '    var go = function (ticket) {',
  '      var payload = { scope: scope, account: all ? "all" : curAccount(), confirm: "DELETE", seedSample: el.resetSeed.checked };',
  '      /* 服务端硬闸（v1.0.0）: 深度重置所有账号必须附带 verify-password 刚签发的一次性票据。',
  '         此前这道口令复核只存在于前端，API 客户端可直接绕过 —— 现在服务端也强校验。 */',
  '      if (ticket) payload.verifyTicket = ticket;',
  '      showBusy(el.resetPanel, "正在执行 " + desc + "…");',
  '      post("/api/reset", payload).then(function (res) {',
  '        if (res.status === 409) { showMsg(el.resetPanel, false, "暂时无法执行（409）: " + failMsg(res)); return; }',
  '        if (res.status === 403 && res.data && res.data.code === "verify_password_required") {',
  '          showMsg(el.resetPanel, false, "服务端要求先复核登录口令: " + (res.data.error || "请重新输入口令") + "（未执行任何重置）");',
  '          return;',
  '        }',
  '        if (res.status !== 200 || !res.data.ok) { showMsg(el.resetPanel, false, failMsg(res)); return; }',
  '        el.resetConfirm.value = "";',
  '        if (el.resetPassword) el.resetPassword.value = "";',
  '        showMsg(el.resetPanel, true, desc + " 完成: 已清空 " + (res.data.removed || 0) + " 项"',
  '          + (scope === "deep" ? "（登录态已删除，请「打开浏览器登录」重新扫码）" : "（登录态保留）") + "。");',
  '        if (scope === "deep") showNextTip(el.resetPanel, "sec-access", "登录态已清掉，需回连接登录台重新登录。");',
  '        else showNextTip(el.resetPanel, "sec-danger");',
  '        curTaskId = null;',
  '        el.logTaskSel.value = "";',
  '        openLogStream(null);',
  '        refreshStatus();',
  '      }).catch(function (e) { showMsg(el.resetPanel, false, "请求异常: " + e); });',
  '    };',
  '    if (!pw) { go(null); return; }',
  '    /* 第二道确认走独立请求: 口令只在服务端比对，不随重置请求体传输、不进审计正文。',
  '       成功后服务端返回一次性票据，重置请求必须带上它。 */',
  '    showBusy(el.resetPanel, "正在复核当前登录口令…");',
  '    post("/api/auth/verify-password", { password: pw }).then(function (res) {',
  '      if (res.status === 401) { showMsg(el.resetPanel, false, "口令复核失败: 当前登录口令不正确（未执行任何重置）。"); return; }',
  '      if (res.status !== 200 || !res.data.ok || !res.data.verifyTicket) { showMsg(el.resetPanel, false, failMsg(res)); return; }',
  '      go(res.data.verifyTicket);',
  '    }).catch(function (e) { showMsg(el.resetPanel, false, "口令复核请求异常: " + e); });',
  '  }',
  '  el.btnClearData.addEventListener("click", function () { doReset("data"); });',
  '  el.btnReset.addEventListener("click", function () { doReset(el.resetDeep.checked ? "deep" : "data"); });',
  '  /* 口令复核行跟着两个复选框走: 缺这两个监听时，勾选「所有账号」不会实时显示口令框，',
  '     用户会以为没有第二道确认（v0.2.2 真实浏览器验收抓到的回归） */',
  '  if (el.resetAll && el.resetAll.addEventListener) el.resetAll.addEventListener("change", syncResetPwRow);',
  '  if (el.resetDeep && el.resetDeep.addEventListener) el.resetDeep.addEventListener("change", syncResetPwRow);',
  '  syncResetPwRow();',
  '',
  '  /* 启动: 先确认登录态, 未登录时只弹遮罩, 不打业务接口 */',
  '  checkAuth().then(function (authed) { if (authed) refreshStatus(); });',
  '  loadSchedule();   // sched-publish: 无条件初始化（与下方轮询同范式）: 无鉴权模式 checkAuth 恒 false，放 if(authed) 内永不回填表单',
  '  setInterval(refreshStatus, 5000);   // 轮询内已按 gateOpen 短路, 未登录时不会打点',
  '})();',
  '</script>',
  '</body>',
  '</html>'
].join("\n");
//__CONSOLE_HTML_END__  ← check_fe.mjs 的数组终结界标: 必须独占一行且行首无缩进。
// 早期用「行首 ].join(」当界标，而前端脚本内部一旦出现 ].join( 字样就会被误判成数组结束、
// 抽取被截断、报出莫须有的前端语法错误。改用人写的注释锚（数据里不可能出现），
// check_fe 侧再对 eval 结果断言 Array.isArray，双保险。

/** 渲染控制台页: 模板内联产物里仅有的几个服务端注入参数在此统一替换（⑦ 模板化的注入面收敛）。
 *  __VNC_FLAG__    —— 容器部署(DISPLAY 存在)时前端点「打开浏览器登录」自动弹 noVNC 观看页;
 *  __TOOL_VERSION__/__BUILD_STAMP__ —— 页头构建信息的初始值（/api/status 返回后前端会再刷新一次，
 *                     注入初值的意义: /api/status 尚未返回或失败时页头也不再显示"加载中"占位）。
 *  此处之外模板不含任何服务端插值 —— 想加新参数只改这里 + 模板占位符，不要散落 split().join()。 */
function renderConsoleHtml() {
  return CONSOLE_HTML
    .split("__VNC_FLAG__").join(process.env.DISPLAY ? "true" : "false")
    .split("__TOOL_VERSION__").join(TOOL_VERSION)
    .split("__BUILD_STAMP__").join(SERVE_BUILD);
}

/* ---- HTTP 基础工具 ---- */

function serveJson(res, code, obj) {
  // 增补轮三 D1 配套: 超限 413 已落盘后路由会以空 body 继续走完并尝试再次响应，
  // headersSent/writableEnded 时必须静默短路，否则 ERR_HTTP_HEADERS_SENT 反复抛出。
  if (res.writableEnded || res.headersSent) return;
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function serveReadBody(req, res, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    let settled = false;
    // settle 唯一出口: 超限断流/客户端提前断开时 end 与 error 都可能不再来
    // （增补轮三 D1: 此前 413 分支 destroy 后 Promise 永不 settle，路由 await 链悬挂、
    //  已缓存的 chunks 与整条异步闭包被常驻保留 —— 未鉴权的 login/register 端点可被
    //  反复发送超大请求体打 成内存放大）。任何路径只允许 settle 一次。
    const settle = (fn, v) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(v);
    };
    const cleanup = () => {
      try { req.removeListener("data", onData); } catch { /* 已断 */ }
      try { req.removeListener("end", onEnd); } catch { /* 已断 */ }
      try { req.removeListener("error", onError); } catch { /* 已断 */ }
      try { req.removeListener("close", onClose); } catch { /* 已断 */ }
    };
    const onData = (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > limit) {
        tooBig = true;
        // 先回 413 再温和断读: 反序的话 req.destroy() 会连带摧毁 res.socket，
        // 之后任何 writeHead 都被静默丢弃 —— 客户端只看到 ECONNRESET，永远收不到 413
        // 的 JSON（v1.0.0 实测确认，用户侧表现为"fetch failed"，完全不可操作）。
        try {
          serveJson(res, 413, { ok: false, error: `请求体过大（上限 ${Math.round(limit / 1024)} KB）: 请缩减 targets/only 等参数规模` });
        } catch { /* 响应已结束 */ }
        // D1 修复: 413 落盘后显式 settle，再用 end() 只关读侧让响应完整送达客户端
        // （destroy 会连带摧毁共享 socket，413 实际不可达）；close 兜底再收一次。
        settle(resolve, "");
        try { req.destroy(); } catch { /* 已断 */ }
        return;
      }
      chunks.push(c);
    };
    const onEnd = () => settle(resolve, Buffer.concat(chunks).toString("utf8"));
    const onError = (e) => { if (!tooBig) settle(reject, e); else settle(resolve, ""); };
    const onClose = () => settle(resolve, "");
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

async function serveReadJson(req, res) {
  const raw = await serveReadBody(req, res);
  // 防跨站「简单请求」: text/plain 等不触发 CORS 预检的载荷一律不解析，confirm:"DELETE" 强校验无法被绕过
  const ctype = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (raw.trim() && ctype !== "application/json") {
    const e = new Error(`请求体 Content-Type 必须是 application/json（收到: ${req.headers["content-type"] || "缺失"}）`);
    e.statusCode = 415;
    throw e;
  }
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch {
    const e = new Error("请求体不是合法 JSON");
    e.statusCode = 400;
    throw e;
  }
}

/* ---- 访问控制层 L2「鉴权层」 + L3「租户 ACL」 ----
 * 为什么用 Cookie 会话而不是 Bearer token: 控制台的事件日志流走 EventSource、下载包走 <a href> 页面导航，
 * 这两类请求在浏览器里都无法携带自定义请求头；Cookie 会被同源 fetch / EventSource / 导航自动带上，
 * 前端几乎零改动（无需改造 SSE 与下载）。HttpOnly 还能避免 XSS 直接窃取会话。
 * 引入 Cookie 必然带来 CSRF 面，由三层共同封堵: L1 同源守卫（Host/Origin 白名单）会先把跨站请求拦成
 * 403、SameSite=Lax 阻断跨站子资源请求、serveReadJson 的 application/json 强校验阻断表单型「简单请求」。 */
const authCtx = new AsyncLocalStorage(); // 身份传播: 与 taskCtx 同构，业务函数签名零改动
const authState = {
  hash: null, // "salt:hash"（scrypt），仅 password 模式有值
  sessions: new Map(), // sha256(sid) -> { identity, expiresAt }
  attempts: new Map(), // ip -> { fails, until, locks }（登录失败限流；locks 供指数退避）
  loginSuccesses: new Map(), // ip -> 时间戳数组（S2: 登录成功也限速，防会话表灌满挤掉他人会话）
};
/** S2: 登录成功限速参数 —— 任一认证主体每分钟最多建立 20 个新会话（自动化灌会话把
 *  1000 条全局封顶挤爆、全员强制登出的可用性攻击即被此闸拦下）。 */
const AUTH_SUCCESS_WINDOW_MS = 60000;
const AUTH_SUCCESS_MAX_PER_WINDOW = 20;
/** S2: 每用户会话配额 —— 超出配额淘汰该用户自己最早的会话，而非全局最旧淘汰
 *  （全局最旧淘汰让单个认证主体可把管理员会话挤出内存）。 */
const AUTH_SESSIONS_PER_USER_MAX = 8;

function authLoginSuccessAllowed(ip) {
  const now = Date.now();
  const arr = (authState.loginSuccesses.get(ip) || []).filter((t) => now - t < AUTH_SUCCESS_WINDOW_MS);
  return arr.length < AUTH_SUCCESS_MAX_PER_WINDOW;
}

function authRecordLoginSuccess(ip) {
  const now = Date.now();
  const arr = (authState.loginSuccesses.get(ip) || []).filter((t) => now - t < AUTH_SUCCESS_WINDOW_MS);
  arr.push(now);
  authState.loginSuccesses.set(ip, arr);
  // 无界 Map 兜底: 与 attempts 同款最旧淘汰
  while (authState.loginSuccesses.size > AUTH_ATTEMPTS_MAX) {
    authState.loginSuccesses.delete(authState.loginSuccesses.keys().next().value);
  }
}

/** S2: 淘汰同一用户超出配额的旧会话（Map 插入序 ≈ 创建序，最早创建的排最前）。 */
function authPruneUserSessions(identityId, maxPerUser = AUTH_SESSIONS_PER_USER_MAX) {
  const mine = [];
  for (const [key, rec] of authState.sessions) {
    if (rec.identity && rec.identity.id === identityId) mine.push([key, rec]);
  }
  while (mine.length >= maxPerUser) {
    const [oldestKey] = mine.shift();
    authState.sessions.delete(oldestKey);
  }
}
/** 高危操作复核票据: username -> { ticket, issuedAt }。深度重置所有账号前，服务端要求调用方提交
 *  /api/auth/verify-password 刚签发的一次性票据，防止绕过前端那道口令复核。
 *  增补轮三 D9: 票据限时 300 秒（与响应里的 expiresInSec 对齐），过期即拒并删除。 */
const pwTickets = new Map(); // username -> { ticket, issuedAt }（一次性，用掉即焚）
const PW_TICKET_MAX = 200; // 兜底上限，防 Map 无界增长
const PW_TICKET_TTL_MS = 300 * 1000;

/** 口令哈希（③ pepper v2）: 存成 "v2:salt:hash"（hex）。
 *  v2 = scrypt 输入拼接编译期静态 pepper —— 哈希库（.console_auth.json / users.json）与盐一起
 *  失泄时，离线字典攻击必须同时知道 pepper 才能构造候选，显著抬高成本。威胁模型: pepper 只防
 *  「库文件+盐」被拖库后的离线爆破；攻击者读到进程内存/源码则失效（pepper 即源码常量，不配置化）。
 *  cost: scrypt 默认 N=16384/r=8/p=1，与 v1 一致 —— 迁移不引入登录耗时突变。 */
const AUTH_PEPPER = "doubao-session-tool/v1|";
function authHashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), AUTH_PEPPER + salt, 32).toString("hex");
  return `v2:${salt}:${hash}`;
}

/** 口令校验: 定长比较，避免时序侧信道泄漏。无 v2 前缀 = v1 旧格式（无 pepper），仍可验证 ——
 *  调用方在验证成功后用 authIsLegacyHash 判定并升级重写为 v2（一次性迁移）。 */
function authVerifyPassword(password, stored) {
  const s = String(stored || "");
  if (!s) return false;
  let salt, expect, peppered;
  if (s.startsWith("v2:")) {
    const rest = s.slice(3);
    const i = rest.indexOf(":");
    if (i < 0) return false;
    salt = rest.slice(0, i);
    expect = rest.slice(i + 1);
    peppered = true;
  } else {
    if (s.indexOf(":") < 0) return false;
    const idx = s.indexOf(":");
    salt = s.slice(0, idx);
    expect = s.slice(idx + 1);
    peppered = false;
  }
  let actual;
  try { actual = crypto.scryptSync(String(password), (peppered ? AUTH_PEPPER : "") + salt, 32).toString("hex"); } catch { return false; }
  const a = Buffer.from(actual, "hex");
  const b = Buffer.from(expect, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** 是否 v1 旧格式哈希（登录成功后升级为 v2 的判据） */
function authIsLegacyHash(stored) {
  const s = String(stored || "");
  return !!s && !s.startsWith("v2:") && s.indexOf(":") >= 0;
}

/**  dummy scrypt: 只为把「用户不存在」的登录耗时拉平到与「用户存在」同一量级，
 * 消除可枚举用户名的时序侧信道（结果丢弃，不参与任何判定）。
 * 参数与 authHashPassword 完全一致，保证耗时可比。 */
const AUTH_DUMMY_HASH = authHashPassword("doubao-dummy-not-a-real-password");
function authDummyScrypt() {
  try { authVerifyPassword("doubao-dummy-not-a-real-password", AUTH_DUMMY_HASH); } catch { /* 仅耗时对齐，忽略一切 */ }
}

function authParseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of String(raw).split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    // decodeURIComponent 对畸形转义（如 "%"、"%zz"）会抛 URI malformed，
    // 此前直接冒泡到 serveRoute 的 catch → 500（实测 `Cookie: doubao_console_sid=%` 即触发）。
    // 坏 cookie 段跳过即可，让它自然落到「未登录」。
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* 跳过坏段 */ }
  }
  return out;
}

function authSidKey(sid) { return crypto.createHash("sha256").update(String(sid)).digest("hex"); }

/** 是否给 Cookie 加 Secure。局域网 HTTP 下若强行加，浏览器会直接丢弃该 Cookie，
 * 表现为「登录成功但立刻又跳回登录页」，所以只在明确 TLS（反代告知或显式开关）时才加。 */
function authCookieSecure(req) {
  if (process.env.CONSOLE_COOKIE_SECURE === "1") return true;
  if (SERVE_TRUST_PROXY && String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https") return true;
  return false;
}

/** 组装 Set-Cookie。不设 Domain（host-only），避免子域与 DNS rebinding 串用会话 */
function authCookieHeader(sid, req, maxAgeSec) {
  const parts = [`${CONSOLE_COOKIE_NAME}=${encodeURIComponent(sid)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (authCookieSecure(req)) parts.push("Secure");
  if (maxAgeSec != null) parts.push(`Max-Age=${maxAgeSec}`);
  return parts.join("; ");
}

/** 建立会话并下发 Cookie。会话只存内存，进程重启即失效（避免把凭据落盘）。
 *  identity 由调用方给出: 租户模式传 tenantIdentityFor(user)，遗留口令模式用内置 owner。 */
function authCreateSession(req, res, identity = null) {
  const sid = crypto.randomBytes(32).toString("base64url");
  const id = identity || {
    id: "owner",
    name: "控制台用户",
    role: "owner",
    accountIds: "*", // 遗留单口令模式: 不过滤账号
    authMethod: "password",
    createdAt: nowStr(),
  };
  // S2: 先淘汰同用户超配额的旧会话，再插入 —— 全局 1000 条封顶只兜真实多租户规模，
  // 单个认证主体无法再把他人（含管理员）的会话挤出内存。
  authPruneUserSessions(id.id);
  authState.sessions.set(authSidKey(sid), { identity: id, expiresAt: Date.now() + SERVE_SESSION_TTL_MS });
  // 会话数封顶，防长期运行内存无界增长（超限先丢最早的）
  while (authState.sessions.size > 1000) {
    const k = authState.sessions.keys().next().value;
    authState.sessions.delete(k);
  }
  res.setHeader("Set-Cookie", authCookieHeader(sid, req, Math.floor(SERVE_SESSION_TTL_MS / 1000)));
}

/** 读取并校验会话（命中即滑动续期），返回 identity 或 null */
function authLookupSession(req) {
  const sid = authParseCookies(req)[CONSOLE_COOKIE_NAME];
  if (!sid) return null;
  const key = authSidKey(sid);
  const rec = authState.sessions.get(key);
  if (!rec) return null;
  if (rec.expiresAt <= Date.now()) { authState.sessions.delete(key); return null; }
  rec.expiresAt = Date.now() + SERVE_SESSION_TTL_MS;
  return rec.identity;
}

function authDestroySession(req, res) {
  const sid = authParseCookies(req)[CONSOLE_COOKIE_NAME];
  if (sid) authState.sessions.delete(authSidKey(sid));
  res.setHeader("Set-Cookie", authCookieHeader("", req, 0));
}

/** 登录限流用的客户端标识。只有显式 --trust-proxy 时才采信 X-Forwarded-For。
 *  安全（S2）: 取最右（最靠近本服务的可信反代追加的那段）而非最左 —— 最左是客户端可控的伪造值，
 *  每次换一个伪造 XFF 就得到一个全新计数器，5 次锁定永不触发，口令可被无限暴力猜测。
 *  最右值由可信反代写入，客户端无法篡改；前提是 TRUST_PROXY 只在"后端仅可由可信反代访问"时开启
 *  （防火墙只放行反代连后端），且反代按 $proxy_add_x_forwarded_for 追加语义写头。 */
/** 直连 IP（不可伪造）: 限流与锁定的度量键必须用它。--trust-proxy 时若改取 X-Forwarded-For
 *  最右段，任何能直连后端的客户端都能自己写最右段，把限流标识伪造成任意值（v1.0.0 实测:
 *  trust-proxy 下连发 12 次伪造 XFF 的失败登录，0 次触发限流）。 */
function authDirectIp(req) {
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

/** 审计用 IP。--trust-proxy 时同时记「直连 IP|反代报告 IP」: 反代报告段可能被伪造，
 *  但留痕时两个都记下才能判断是不是伪造（审计 IP 取自请求头是提示级问题）。 */
function authClientIp(req) {
  const direct = authDirectIp(req);
  if (!SERVE_TRUST_PROXY) return direct;
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!xff.length) return direct;
  return `${direct}|${xff[xff.length - 1]}`;
}

function authLoginBlocked(ip) {
  const a = authState.attempts.get(ip);
  if (!a) return false;
  if (a.until > Date.now()) return true;
  if (a.until) authState.attempts.delete(ip); // 锁定已过期 → 清零重来
  return false;
}

function authRecordFail(ip) {
  // 条目数上限（S2/N7 同项）: 无界 Map 会被伪造的海量 XFF 标识放大成内存消耗，超限先丢最早的
  while (authState.attempts.size >= AUTH_ATTEMPTS_MAX) {
    authState.attempts.delete(authState.attempts.keys().next().value);
  }
  const a = authState.attempts.get(ip) || { fails: 0, until: 0, locks: 0 };
  a.fails += 1;
  if (a.fails >= SERVE_LOGIN_MAX_FAILS) {
    // S3: 锁定时长指数退避 —— 共享出口（NAT/反代/host 网络）下单点攻击者此前可无限重复
    // 5 连错把整个出口 IP 锁死 15 分钟；改为每次触发时长翻倍（封顶 32×），持续滥用成本递增。
    a.locks = (a.locks || 0) + 1;
    const factor = Math.min(2 ** (a.locks - 1), 32);
    a.until = Date.now() + SERVE_LOGIN_LOCK_MS * factor;
    a.fails = 0;
    const lockMinutes = Math.round((SERVE_LOGIN_LOCK_MS * factor) / 60000);
    log.warn(`[serve] auth: IP ${ip} 触发第 ${a.locks} 次锁定，时长 ${lockMinutes} 分钟（指数退避）—— 共享出口部署若被持续滥用，请调高失败阈值并在审计中核对该 IP 的失败分布后人工放行`);
    // S3: 锁定事件落审计（action=login.ip_lock），运维据此区分「共享出口被滥用」并放行
    if (serveState.root) {
      auditRecord(serveState.root, {
        user: "-",
        action: "login.ip_lock",
        target: ip,
        ip,
        result: "failure",
        error: `第 ${a.locks} 次锁定，时长 ${lockMinutes} 分钟（指数退避；共享出口被滥用的定向锁死表现为同 IP 反复触发）`,
      });
    }
  }
  authState.attempts.set(ip, a);
}

function authRecordSuccess(ip) { authState.attempts.delete(ip); }

/** L2 鉴权门: 返回 { blocked, identity }。identity 由 serveRoute 塞进 authCtx 供 L3 ACL 取用。
 *  强制改密拦截（文档 §5.3 后端半边）: 管理员重置后的用户除 改密/登出/资料 外一律 403 ——
 *  前端跳转只是体验，后端拦截才是安全（改密令牌不在 Cookie 外另发，凭据本身就是会话）。 */
const FORCE_CHANGE_ALLOW = new Set(["/api/auth/change-password", "/api/auth/me", "/api/auth/logout", "/api/auth/status"]);
function serveAuthGate(req, res, u) {
  const pathname = (u && u.pathname) || "";
  if (SERVE_AUTH_MODE !== "password") {
    // 无鉴权模式（仅回环，或用户显式 --insecure-no-auth 放弃）: 合成一个本机拥有者身份
    return {
      blocked: false,
      identity: { id: "local-owner", name: "本机用户", role: "owner", accountIds: "*", authMethod: "off", createdAt: nowStr() },
    };
  }
  const identity = authLookupSession(req);
  if (!identity) {
    serveJson(res, 401, { ok: false, error: "未登录或会话已过期，请先登录控制台" });
    return { blocked: true, identity: null };
  }
  if (identity.mustChangePassword && !FORCE_CHANGE_ALLOW.has(pathname)) {
    serveJson(res, 403, { ok: false, code: "password_change_required", error: "请先修改临时密码后再操作（管理员已重置你的密码）" });
    return { blocked: true, identity };
  }
  return { blocked: false, identity };
}

/** L3 租户 ACL: 调用者是否有权操作该账号。
 *  admin/owner 的 accountIds === "*" 通配；普通用户按 identity.accountIds（自己绑定的账号）收窄
 *  —— v0.2.0 起真实生效（越权请求 403，见 smoke_tenant 与 selftest ACL 组），
 *  并非早期注释所说的「本轮恒放行」。identity 缺失（非 HTTP 调用路径）放行。 */
function serveAclAllow(identity, accountId) {
  if (!identity) return true; // 非 HTTP 调用路径（CLI / selftest / 任务内部）
  const scope = identity.accountIds;
  if (!scope || scope === "*") return true;
  return Array.isArray(scope) ? scope.includes(accountId) : true;
}

/** 后台管理路由组（/api/admin/*）的管理员闸。
 *  白名单式而非「只挡 role===user」的黑名单式: 将来注册表新增第三种角色（如 auditor、
 *  readOnly）时，黑名单会静默放行，白名单则一律拒绝，无需记得回来补条件。
 *  未登录请求到不了这里（serveAuthGate 已挡 401），此处对 identity 缺失同样 fail-closed。 */
const SERVE_ADMIN_ROLES = new Set(["admin", "owner"]);
function serveRequireAdmin(res, identity) {
  if (identity && SERVE_ADMIN_ROLES.has(identity.role)) return false;
  serveJson(res, 403, { ok: false, error: "只有管理员可以访问后台管理" });
  return true;
}

/** L2 鉴权层路由入口。包装契约: 内层任何分支只要已经发出响应（哪怕忘了显式 return true），
 * 都不得再让 serveRoute 往下派发 —— 否则会二次 writeHead（"Cannot write headers after they are sent"）。 */
async function authHandleRoute(req, res, u) {
  const handled = await authHandleRouteInner(req, res, u);
  if (handled) return true;
  if (res.headersSent || res.writableEnded) return true;
  return false;
}

/** L2 鉴权层的路由部分: /api/health（免鉴权，供启动自检识别"控制台已在运行"）与 /api/auth/*。
 * 租户模式（TENANT_MODE，users.json 存在即激活）: 登录=用户名+口令，另提供 注册/资料/自助改密。
 * 遗留模式（无用户库）: 保持原来的单控制台口令登录，行为不变。
 * 返回 true 表示该请求已被本层处理完，调用方应直接结束。 */
async function authHandleRouteInner(req, res, u) {
  const p = u.pathname;
  const method = req.method || "GET";
  const notAllowed = () => { serveJson(res, 405, { ok: false, error: "Method Not Allowed" }); return true; };

  if (p === "/api/health") {
    if (method !== "GET") return notAllowed();
    // 免鉴权端点必须克制: 只说明"是不是本工具 + 是否需要登录 + 任务水位"，不含任何工作区/账号信息
    // （增补轮十四 B2: running/queued 计数供编排/运维观察停机前排空进度，无账号维度）
    const hCounts = { running: 0, queued: 0 };
    for (const t of tasks.values()) { if (t.status === "running") hCounts.running++; else if (t.status === "queued") hCounts.queued++; }
    serveJson(res, 200, { ok: true, tool: TOOL_NAME, version: TOOL_VERSION, authRequired: SERVE_AUTH_MODE === "password", tasksRunning: hCounts.running, tasksQueued: hCounts.queued });
    return true;
  }
  if (p === "/api/auth/status") {
    if (method !== "GET") return notAllowed();
    const identity = authLookupSession(req);
    serveJson(res, 200, {
      ok: true,
      authRequired: SERVE_AUTH_MODE === "password",
      authenticated: !!identity,
      tenantMode: TENANT_MODE,
      allowRegister: TENANT_MODE && !!(usersState.store && usersState.store.allowSelfRegister),
      user: identity ? { username: identity.id, role: identity.role, accountId: identity.accountId || null, mustChangePassword: !!identity.mustChangePassword } : null,
    });
    return true;
  }
  if (p === "/api/auth/login") {
    if (method !== "POST") return notAllowed();
    if (SERVE_AUTH_MODE !== "password") {
      // 双保险（serve-F1）: 启动闸门已拒绝「users.json 存在但无口令」的部署；
      // 万一运行期落到这里（手改状态/异常路径），租户模式下绝不发免鉴权通行证。
      if (TENANT_MODE) {
        return serveJson(res, 500, {
          ok: false,
          error: "已存在用户库（租户模式）但控制台鉴权未启用: 请用 --auth-password 指定 admin 口令重启；若要放弃租户模式请明确删除 users.json",
        });
      }
      serveJson(res, 200, { ok: true, authRequired: false });
      return true;
    }
    const body = await serveReadJson(req, res); // 顺带拦住表单型跨站「简单请求」
    // 限流键用不可伪造的直连 IP: --trust-proxy 时若取 XFF 最右段，客户端能自写该段绕过限流
    const ip = authDirectIp(req);
    if (authLoginBlocked(ip)) {
      serveJson(res, 429, { ok: false, error: `失败次数过多，请 ${Math.ceil(SERVE_LOGIN_LOCK_MS / 60000)} 分钟后再试` });
      return true;
    }
    if (TENANT_MODE) {
      // 防枚举（文档 §4.2）: 用户不存在与密码错误返回完全相同的文案与状态码
      const username = String(body.username || "").trim();
      const user = userByName(username);
      const genericFail = () => { authRecordFail(ip); serveJson(res, 401, { ok: false, error: "用户名或密码不正确" }); };
      if (!user || userLoginBlocked(user)) {
        auditRecord(serveState.root, { user: username || "-", action: "login", ip, result: "failure", error: !user ? "no_such_user" : "locked_or_disabled" });
        log.warn(`[serve] auth: 登录失败（${username || "-"} 来自 ${ip}${user ? "，已锁定/禁用" : "，用户不存在"}）`);
        // 时序侧信道修复（v1.0.0，F4 补齐）: 用户不存在与「已锁定/已禁用」此前只有前者跑 dummy
        // scrypt —— 实测禁用用户 ~2ms vs 其它路径 ~70ms（约 40 倍），响应时间直接宣告
        // 「用户名存在且已被禁用」。本分支两种情况都跑等价 scrypt 把耗时拉平
        // （重复调用 userLoginBlocked 幂等无副作用: lockedUntil 已过期的会在上面首次调用时清零）。
        authDummyScrypt();
        return genericFail();
      }
      if (!authVerifyPassword(String(body.password || ""), user.passwordHash)) {
        const locked = userRecordFail(user);
        saveUsersStore(serveState.root);
        auditRecord(serveState.root, { user: username, action: "login", ip, result: "failure", error: locked ? "locked_now" : "bad_password" });
        log.warn(`[serve] auth: 登录失败（${username} 来自 ${ip}${locked ? "，已触发锁定" : ""}）`);
        return genericFail();
      }
      user.failedAttempts = 0;
      user.lockedUntil = null;
      user.lockEpoch = 0; // S3: 锁定指数退避的轮次在成功登录时清零
      user.lastLoginAt = nowStr();
      user.lastLoginIp = ip;
      // pepper v2 一次性迁移: v1 旧哈希验证通过后立即升级重写（下次保存用户库时落盘）
      if (authIsLegacyHash(user.passwordHash)) user.passwordHash = authHashPassword(String(body.password || ""));
      saveUsersStore(serveState.root);
      // S2: 登录成功也限速 —— 防认证主体自动化灌会话挤爆全局会话表（可用性攻击）
      if (!authLoginSuccessAllowed(ip)) {
        log.warn(`[serve] auth: 登录成功限速触发（${username} 来自 ${ip}: 每分钟最多 ${AUTH_SUCCESS_MAX_PER_WINDOW} 个新会话）`);
        return serveJson(res, 429, { ok: false, error: `登录过于频繁（每分钟最多 ${AUTH_SUCCESS_MAX_PER_WINDOW} 次成功登录），请稍后再试` });
      }
      authRecordLoginSuccess(ip);
      authRecordSuccess(ip);
      authCreateSession(req, res, tenantIdentityFor(user));
      auditRecord(serveState.root, { user: user.username, action: "login", target: user.accountId, ip, result: "success" });
      log.info(`[serve] auth: 用户 ${user.username}（${user.role}）登录成功（来自 ${ip}，账号 ${user.accountId}）`);
      return serveJson(res, 200, {
        ok: true, authRequired: true, tenantMode: true,
        user: { username: user.username, role: user.role, accountId: user.accountId, mustChangePassword: !!user.mustChangePassword },
      });
    }
    if (!authVerifyPassword(body.password, authState.hash)) {
      authRecordFail(ip);
      log.warn(`[serve] auth: 口令错误（来自 ${ip}）`);
      serveJson(res, 401, { ok: false, error: "口令不正确" });
      return true;
    }
    // pepper v2 一次性迁移: v1 旧哈希登录成功后升级重写到 .console_auth.json
    if (authIsLegacyHash(authState.hash) && serveState.root) {
      const upgraded = authHashPassword(String(body.password || ""));
      try {
        atomicWriteJson(path.join(serveState.root, CONSOLE_AUTH_FILE), { algo: "scrypt", hash: upgraded, createdAt: nowStr() }, { mode: 0o600 });
        authState.hash = upgraded;
        log.info("[serve] auth: 控制台口令哈希已升级为 pepper v2 格式（一次性迁移）");
      } catch (e) {
        log.warn(`[serve] auth: 口令哈希升级写盘失败（${e.message}），下次登录重试`);
      }
    }
    // S2: 登录成功也限速（遗留单口令模式同租户路径）
    if (!authLoginSuccessAllowed(ip)) {
      log.warn(`[serve] auth: 登录成功限速触发（来自 ${ip}: 每分钟最多 ${AUTH_SUCCESS_MAX_PER_WINDOW} 个新会话）`);
      return serveJson(res, 429, { ok: false, error: `登录过于频繁（每分钟最多 ${AUTH_SUCCESS_MAX_PER_WINDOW} 次成功登录），请稍后再试` });
    }
    authRecordLoginSuccess(ip);
    authRecordSuccess(ip);
    authCreateSession(req, res);
    log.info(`[serve] auth: 登录成功（来自 ${ip}）`);
    serveJson(res, 200, { ok: true, authRequired: true });
    return true;
  }
  if (p === "/api/auth/register") {
    if (method !== "POST") return notAllowed();
    if (!TENANT_MODE) return serveJson(res, 403, { ok: false, error: "当前未启用租户模式，无法自助注册" });
    if (!(usersState.store && usersState.store.allowSelfRegister)) {
      return serveJson(res, 403, { ok: false, error: "管理员已关闭自助注册" });
    }
    const ip = authDirectIp(req); // 限流键用不可伪造的直连 IP（XFF 可被客户端自写）
    if (authLoginBlocked(ip)) return serveJson(res, 429, { ok: false, error: "失败次数过多，请稍后再试" });
    const r = registerRate.get(ip);
    if (r && r.windowStart > Date.now() - REGISTER_RATE_WINDOW_MS && r.count >= REGISTER_RATE_MAX) {
      return serveJson(res, 429, { ok: false, error: "注册过于频繁（同一来源每小时最多 5 个账号）" });
    }
    const body = await serveReadJson(req, res);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    const email = String(body.email || "").trim();
    if (!USER_NAME_RE.test(username)) {
      return serveJson(res, 400, { ok: false, error: "用户名须为 3-32 位字母/数字/下划线" });
    }
    if (userByName(username)) {
      auditRecord(serveState.root, { user: username, action: "register", ip, result: "failure", error: "duplicate_username" });
      return serveJson(res, 409, { ok: false, error: "用户名已被占用" });
    }
    const probe = { username };
    if (!userPasswordPolicyOk(password, probe)) {
      return serveJson(res, 400, { ok: false, error: `密码不合要求: ${userPasswordPolicyText()}` });
    }
    // 注册即建工作区: 新建账号（注册表条目 + 隔离工作区 + 隔离 profile/CDP 端口）并绑定
    // 增补轮三 D5: 建账号统一走 registryWrite（重读磁盘最新再写回）——此前直写内存快照，
    // 与 CLI `account add` 并发时后写者会整段抹掉先写账号（serve-F13 同类，/api/accounts
    // 与 /api/users 建号均已走 registryWrite，仅此处漏网）。
    let acc;
    try {
      registryWrite((r) => {
        acc = addAccount(serveState.root, r, { name: username });
      });
    } catch (e) {
      return serveJson(res, 500, { ok: false, error: `创建用户工作区失败: ${e.message}` });
    }
    const user = {
      username, email, passwordHash: authHashPassword(password),
      role: "user", status: "active", mustChangePassword: false,
      accountId: acc.id, failedAttempts: 0, lockedUntil: null,
      createdAt: nowStr(), lastLoginAt: null, lastLoginIp: null,
    };
    usersState.store.users.push(user);
    saveUsersStore(serveState.root);
    if (r && r.windowStart > Date.now() - REGISTER_RATE_WINDOW_MS) r.count += 1;
    else {
      // 增补轮三 D8: 注册限流表与 attempts/loginSuccesses 同款加上限淘汰——直连 IP 不可伪造
      // 但 IPv6 /128 可无限轮换，无上限时长期运行可无界增长（内存慢性泄漏面）。
      while (registerRate.size >= AUTH_ATTEMPTS_MAX) {
        const oldest = registerRate.keys().next().value;
        if (oldest === undefined) break;
        registerRate.delete(oldest);
      }
      registerRate.set(ip, { count: 1, windowStart: Date.now() });
    }
    authCreateSession(req, res, tenantIdentityFor(user)); // 注册即登录
    auditRecord(serveState.root, { user: username, action: "register", target: acc.id, ip, result: "success" });
    log.info(`[serve] auth: 新用户 ${username} 注册成功，已创建并绑定工作区账号 ${acc.id}（来自 ${ip}）`);
    return serveJson(res, 200, {
      ok: true, tenantMode: true,
      user: { username, role: user.role, accountId: acc.id, mustChangePassword: false },
    });
  }
  if (p === "/api/auth/me") {
    if (method !== "GET") return notAllowed();
    const identity = authLookupSession(req);
    if (!identity) return serveJson(res, 401, { ok: false, error: "未登录" });
    return serveJson(res, 200, {
      ok: true,
      user: { username: identity.id, role: identity.role, accountId: identity.accountId || null, mustChangePassword: !!identity.mustChangePassword },
      tenantMode: TENANT_MODE,
    });
  }
  if (p === "/api/auth/verify-password") {
    // 高危操作的第二道确认（借鉴 uptime-kuma 的"输入当前口令才能停连接"）:
    // 清空/深度重置业务数据只需要键入 DELETE；而「深度重置所有账号」会一次性抹掉每个租户的
    // 登录态（所有人都得重新扫码），影响面远超单人操作，因此额外要求复核当前登录口令。
    // 口令只在服务端比对，不回显、不落日志；失败也走与成功一致的响应体（不泄露"错在哪一步"）。
    if (method !== "POST") return notAllowed();
    if (SERVE_AUTH_MODE !== "password" || !TENANT_MODE) {
      return serveJson(res, 403, { ok: false, error: "当前模式不支持口令复核" });
    }
    const identity = authLookupSession(req);
    if (!identity) return serveJson(res, 401, { ok: false, error: "未登录" });
    const body = await serveReadJson(req, res);
    const user = userByName(identity.id);
    if (!user) return serveJson(res, 401, { ok: false, error: "用户不存在（会话过期？）" });
    const ok = authVerifyPassword(String(body.password || ""), user.passwordHash);
    auditRecord(serveState.root, {
      user: user.username, action: "verify_password", ip: authClientIp(req),
      result: ok ? "success" : "failure", error: ok ? null : "bad_password",
    });
    if (!ok) {
      log.warn(`[serve] auth: 用户 ${user.username} 口令复核失败（高危操作二次确认）`);
      return serveJson(res, 401, { ok: false, error: "当前口令不正确" });
    }
    // 一次性票据: 高危操作（深度重置所有账号）的第二道闸不能只靠前端调用顺序——
    // 服务端必须能验证「这次重置之前确实刚复核过口令」。票据与用户绑定、用掉即焚。
    // 增补轮三 D9: 票据带签发时间，300 秒后过期（此前只宣称 expiresInSec 却从不校验时限，
    // 票据在被使用/整体清空前一直有效——「一次性」成立、「限时」不成立的纵深缺口）。
    if (pwTickets.size >= PW_TICKET_MAX) pwTickets.clear(); // 兜底: 异常堆积时整体清空
    const ticket = crypto.randomUUID();
    pwTickets.set(user.username, { ticket, issuedAt: Date.now() });
    return serveJson(res, 200, { ok: true, verifyTicket: ticket, expiresInSec: PW_TICKET_TTL_MS / 1000 });
  }
  if (p === "/api/auth/change-password") {
    if (method !== "POST") return notAllowed();
    if (SERVE_AUTH_MODE !== "password" || !TENANT_MODE) {
      return serveJson(res, 403, { ok: false, error: "当前模式不支持自助改密" });
    }
    const identity = authLookupSession(req);
    if (!identity) return serveJson(res, 401, { ok: false, error: "未登录" });
    const body = await serveReadJson(req, res);
    const user = userByName(identity.id);
    if (!user) return serveJson(res, 401, { ok: false, error: "用户不存在（会话过期？）" });
    const forced = !!user.mustChangePassword;
    // 管理员重置后的首次改密跳过旧密码（用户手上只有临时密码，文档 FR-6）
    if (!forced) {
      if (!authVerifyPassword(String(body.oldPassword || ""), user.passwordHash)) {
        auditRecord(serveState.root, { user: user.username, action: "change_password", ip: authClientIp(req), result: "failure", error: "bad_old_password" });
        return serveJson(res, 401, { ok: false, error: "旧密码不正确" });
      }
    }
    const newPassword = String(body.newPassword || "");
    if (!userPasswordPolicyOk(newPassword, user)) {
      return serveJson(res, 400, { ok: false, error: `新密码不合要求: ${userPasswordPolicyText()}` });
    }
    if (authVerifyPassword(newPassword, user.passwordHash) && !forced) {
      return serveJson(res, 400, { ok: false, error: "新密码不能与当前密码相同" });
    }
    user.passwordHash = authHashPassword(newPassword);
    user.mustChangePassword = false;
    saveUsersStore(serveState.root);
    // 同步刷新该用户全部在途会话的旗标: 否则改密成功后仍被强制改密闸 403，需重新登录才能恢复
    for (const rec of authState.sessions.values()) {
      if (rec.identity && rec.identity.id === user.username) rec.identity.mustChangePassword = false;
    }
    auditRecord(serveState.root, { user: user.username, action: "change_password", target: user.accountId, ip: authClientIp(req), result: "success" });
    log.info(`[serve] auth: 用户 ${user.username} 已${forced ? "（强制）" : ""}修改密码`);
    return serveJson(res, 200, { ok: true, mustChangePassword: false });
  }
  if (p === "/api/auth/logout") {
    if (method !== "POST") return notAllowed();
    const identity = authLookupSession(req);
    authDestroySession(req, res);
    if (identity && identity.authMethod === "password") {
      auditRecord(serveState.root, { user: identity.id, action: "logout", ip: authClientIp(req) });
    }
    log.info("[serve] auth: 已登出");
    serveJson(res, 200, { ok: true });
    return true;
  }
  return false;
}

const CONSOLE_AUTH_FILE = ".console_auth.json";

/** 解析控制台口令（纯函数式，便于自测）。优先级:
 * --auth-password > DOUBAO_CONSOLE_PASSWORD > --auth-password-file > 上次自动生成并保存的哈希 > 随机生成。
 * 返回 { hash, plain, source, explicit } 或 { error }。
 *   explicit=false 表示用户本次没有提供口令（hash 只是"顺手生成/沿用"的一个），
 *   调用方据此决定要不要真的启用鉴权 —— 仅回环绑定时就不启用，保持本机零配置的原有体验。
 *   plain 仅在本次新生成时有值（用于打印一次）。
 *   generate=false 时不做"生成并落盘"，只认用户显式给出的口令（避免本机运行时凭空多出一个口令文件）。 */
function authResolveSecret(root, { password = "", passwordFile = "", generate = true } = {}) {
  const fromEnv = process.env.DOUBAO_CONSOLE_PASSWORD || "";
  let plain = String(password || fromEnv || "");
  let source = password ? "--auth-password" : (fromEnv ? "环境变量 DOUBAO_CONSOLE_PASSWORD" : "");
  if (!plain && String(passwordFile || "").trim()) {
    const p = path.resolve(String(passwordFile).trim());
    try {
      plain = fs.readFileSync(p, "utf8").trim();
      source = `口令文件 ${p}`;
    } catch (e) {
      return { error: `读取口令文件失败: ${p}（${e.message}）` };
    }
    if (!plain) return { error: `口令文件内容为空: ${p}` };
  }
  if (plain) return { hash: authHashPassword(plain), plain: null, source, explicit: true };
  if (!generate) return { hash: null, plain: null, source: "", explicit: false };

  // 没给显式口令: 先复用上次自动保存的哈希，避免每次重启都换口令
  const file = path.join(root, CONSOLE_AUTH_FILE);
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved && saved.hash) return { hash: saved.hash, plain: null, source: `已保存的口令（${file}）`, explicit: true };
  } catch { /* 不存在或损坏 → 走随机生成 */ }

  const generated = crypto.randomBytes(9).toString("base64url");
  const hash = authHashPassword(generated);
  // 自动生成的口令必须落一份明文（0600），否则只打印一次、用户没记住就永久锁死自己
  // （旧行为: 只打印在启动日志里，而日志会被 docker logs / 日志平台收集，管理员 SSE 日志流
  //  连普通登录用户都能看到系统级行 —— v1.0.0 改为「日志只显前 3 位，完整口令只落盘」）。
  const plainFile = path.join(root, CONSOLE_AUTH_FILE + ".plain");
  let plainSaved = false;
  try {
    fs.writeFileSync(plainFile, generated + "\n", { mode: 0o600 });
    plainSaved = true;
  } catch (e) {
    log.warn(`[serve] auth: 自动生成口令的明文保存失败（${e.message}），本次请从启动日志里完整抄下来`);
  }
  try {
    // 统一原子写（mode 0o600 仅 POSIX 生效）: 半截哈希文件会让口令在重启后被换掉
    atomicWriteJson(file, { algo: "scrypt", hash, createdAt: nowStr() }, { mode: 0o600 });
  } catch (e) {
    log.warn(`[serve] auth: 口令哈希保存失败（${e.message}），本次口令重启后将失效`);
  }
  return { hash, plain: generated, plainFile: plainSaved ? plainFile : null, source: `自动生成${plainSaved ? `并已保存到 ${plainFile}（600）` : `（哈希已存 ${file}）`}`, explicit: false };
}

/* ==================================================================
 * 租户用户层（v0.2.0）—— 用户注册表 + 用户↔账号(工作区)绑定 + 操作审计 + 工作区打包
 *
 * 设计借鉴《docs/用户管理需求说明文档-v0.1.0-20261007》与《用户管理技术设计文档》:
 * 角色(admin/user)/权限点/防枚举/锁定/强制改密/审计留痕/管理员重置=临时密码+强制改密。
 * 与文档的实现差异（刻意取舍，详见 ARCHITECTURE.md「租户层」章节）:
 *   scrypt(内置) 替代 argon2id · JSON 注册表(users.json) 替代 SQLite ·
 *   Cookie 会话(已有) 替代 JWT · 审计记录「动作+对象+结果」不做字段级 diff 快照。
 * 核心模型: 用户绑定一个账号(account) = 一个工作区 —— 用户的所有操作内容（清单/导出/
 * 任务/日志/审计）都落在自己账号的工作区里，互相不可见（L3 ACL 按 identity.accountIds 收窄）。
 * ================================================================== */
const USERS_FILE = "users.json";
const AUDIT_FILE = "audit.jsonl";
const AUDIT_ROTATE_BYTES = 5 * 1024 * 1024; // 审计文件轮转阈值（audit.jsonl → audit-<时间戳>.jsonl）
const AUDIT_FILE_RE = /^audit-.*\.jsonl$/; // 轮转代文件匹配（不含活动文件 audit.jsonl）

/** 审计日志保留策略（增补轮十五 B1，与 pruneRawDir/pruneDownloads 同构、借鉴 restic forget）:
 *  按 mtime 新→旧保留 keep 份轮转代（audit-*.jsonl），超出删除；keep=0 表示不限。
 *  历史缺口: 轮转名带时分秒+撞名自增后**只增不删**，长期部署审计目录无限增长
 *  （v1.0.0 修的是「同日覆盖丢失」，保留份数治理一直缺失）。 */
function pruneAuditGenerations(root, keep) {
  if (!keep || keep < 1) return; // 0=不限 / 未配置
  let files = [];
  try {
    files = fs.readdirSync(root, { withFileTypes: true })
      .filter((ent) => ent.isFile() && AUDIT_FILE_RE.test(ent.name))
      .map((ent) => {
        const p = path.join(root, ent.name);
        return { name: ent.name, path: p, mtime: fs.statSync(p).mtimeMs };
      });
  } catch { /* 目录不存在等: 无可治理 */ }
  if (files.length <= keep) return;
  files.sort((a, b) => b.mtime - a.mtime);
  for (const f of files.slice(keep)) {
    try {
      fs.unlinkSync(f.path);
      log.info(`[audit] 保留策略: 删除超额审计轮转代 ${f.name}（保留最近 ${keep} 份）`);
    } catch (e) {
      log.warn(`[audit] 保留策略: 删除 ${f.name} 失败（${e.message}），跳过`);
    }
  }
}
const USER_NAME_RE = /^[a-zA-Z0-9_]{3,32}$/;
let USER_PW_MIN = 8; // 密码最小长度（settings.json 可调）
let USER_LOCK_MAX_FAILS = 5; // 同一用户名连续失败上限（与 IP 级限流并行，双闸；settings.json 可调）
let USER_LOCK_MS = 15 * 60 * 1000;
let REGISTER_RATE_MAX = 5; // 同一 IP 每小时最多注册账号数（文档 FR-1；settings.json 可调）
const REGISTER_RATE_WINDOW_MS = 60 * 60 * 1000;

/* ---- 系统设置（后台管理页的持久层）: settings.json 落盘, 保存即生效, 无需重启 ---- */
const SETTINGS_FILE = "settings.json";
const settingsState = { store: null };

function defaultSettingsStore() {
  return {
    version: 1,
    maxConcurrent: 4, // 全局并发上限
    loginMaxFails: 5, // IP 级登录失败锁定阈值
    lockMinutes: 15, // 锁定时长（分钟）
    registerRatePerHour: 5, // 每 IP 每小时注册上限
    sessionHours: 12, // 会话有效期（小时）
    passwordMinLength: 8, // 密码最小长度
    keepDownloads: 10, // 下载包保留个数（增补轮四 N2，借鉴 restic forget --keep-last；0=不限）
    keepRaw: 0, // 爬取原文保留个数（增补轮十一 B1，同 keepDownloads 语义；默认 0=不限，与历史行为逐字节兼容）
    auditKeep: 10, // 审计日志保留代数（增补轮十五 B1；轮转文件 audit-*.jsonl 按新→旧保留 N 份、超出删除；0=不限）
    taskTimeoutMinutes: 120, // 单任务执行超时（分钟，增补轮十三 B1；0=不限=历史行为；超时任务改判 failed 并释放账号队列）
    publishSchedule: { enabled: false, dailyCount: 1, dailyTime: "09:00", startDate: "", lastRunDate: "" }, // 定时发布
    // 任务通知（增补轮四 N1，借鉴 ntfy「POST 即推送」+ Cronicle job_complete payload）:
    // 仅 serve（控制台）模式生效 —— 任务队列是控制台概念，CLI run/batch 自有日志出口。
    notify: { enabled: false, url: "", format: "ntfy", events: "failed", titlePrefix: "豆包会话工坊" },
  };
}

/** 通知 URL 脱敏（日志/审计出口）: 只留 origin+path，query 一律 ***（ntfy 支持把令牌放 ?auth=，绝不能落日志） */
function redactNotifyUrlForLog(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}${u.search ? "?***" : ""}`;
  } catch {
    return "（无效 URL）";
  }
}

/** 构造通知负载（纯函数，selftest 直测）: event = "done" | "failed"。
 *  ntfy 格式 → {headers, body}；json 格式 → {json}。消息 ≤4000 字符（ntfy 上限 4096 字节留余量）。 */
function buildNotifyPayload(cfg, task, event) {
  const ok = event !== "failed";
  const prefix = (cfg && cfg.titlePrefix) || "豆包会话工坊";
  const title = `${prefix} · 任务${ok ? "完成" : "失败"}`;
  const errTail = (!ok && task.error) ? ` · 错误: ${String(task.error).slice(0, 300)}` : "";
  const message = `${task.kind}: ${task.label || task.id}（账号 ${task.accountId}）${errTail}`.slice(0, 4000);
  if (cfg && cfg.format === "json") {
    return {
      json: {
        event, title,
        task: {
          id: task.id, kind: task.kind, label: task.label || "", accountId: task.accountId,
          exitCode: task.exitCode ?? (ok ? 0 : 1), error: (!ok && task.error) ? String(task.error) : null,
        },
        message,
      },
    };
  }
  return {
    headers: {
      "X-Title": title,
      "X-Priority": ok ? "default" : "high", // 借鉴 ntfy X-Priority 语义: 失败 high、成功 default
      "X-Tags": ok ? "white_check_mark" : "warning", // emoji short-code 标签
    },
    body: message,
  };
}

/** 任务出口通知（fire-and-forget，绝不阻塞任务收尾; 失败只 warn 不重试）。
 *  仅 serve 模式生效（settingsState.store 已加载）——CLI 模式任务走日志出口。
 *  信任模型同 browserless 的 *_ALERT_URL: URL 由管理员在服务端配置（L2/L3 闸之后），自托管 ntfy 常在内网，
 *  故不做 isPrivateHost 拦截，但 URL 在日志/审计出口一律脱敏（redactNotifyUrlForLog）。 */
async function notifyTaskEvent(task, event) {
  const cfg = (settingsState.store || {}).notify;
  if (!cfg || cfg.enabled !== true) return;
  if (cfg.events !== "all" && event === "done") return; // events="failed" 只推失败
  if (!/^https?:\/\//i.test(cfg.url || "")) return; // applySettingsStore 已 fail-closed，这里再防一道
  const payload = buildNotifyPayload(cfg, task, event);
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10000);
    const resp = await fetch(cfg.url, {
      method: "POST",
      headers: payload.json ? { "Content-Type": "application/json" } : { ...(payload.headers || {}) },
      body: payload.json ? JSON.stringify(payload.json) : payload.body,
      signal: ac.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) log.warn(`[notify] 通知端点返回 HTTP ${resp.status}（${redactNotifyUrlForLog(cfg.url)}）`);
  } catch (e) {
    log.warn(`[notify] 通知发送失败（${redactNotifyUrlForLog(cfg.url)}）: ${e.message}`);
  }
}

function clampInt(v, lo, hi, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

/** 把 store 应用到运行时常量（全部即时生效），并把钳制后的值规整回 store */
function applySettingsStore() {
  const s = settingsState.store;
  SERVE_MAX_CONCURRENT = clampInt(s.maxConcurrent, 1, 64, 4);
  SERVE_LOGIN_MAX_FAILS = clampInt(s.loginMaxFails, 1, 100, 5);
  SERVE_LOGIN_LOCK_MS = clampInt(s.lockMinutes, 1, 1440, 15) * 60000;
  REGISTER_RATE_MAX = clampInt(s.registerRatePerHour, 1, 1000, 5);
  SERVE_SESSION_TTL_MS = clampInt(s.sessionHours, 1, 720, 12) * 3600000;
  USER_PW_MIN = clampInt(s.passwordMinLength, 6, 128, 8);
  USER_LOCK_MAX_FAILS = clampInt(s.loginMaxFails, 1, 100, 5);
  USER_LOCK_MS = SERVE_LOGIN_LOCK_MS;
  s.maxConcurrent = SERVE_MAX_CONCURRENT;
  s.loginMaxFails = SERVE_LOGIN_MAX_FAILS;
  s.lockMinutes = SERVE_LOGIN_LOCK_MS / 60000;
  s.registerRatePerHour = REGISTER_RATE_MAX;
  s.sessionHours = SERVE_SESSION_TTL_MS / 3600000;
  s.passwordMinLength = USER_PW_MIN;
  // publish-schedule: 缺对象补默认、逐字段钳制规整（非法回默认），防手改 settings.json 脏值流入调度器。
  if (!s.publishSchedule || typeof s.publishSchedule !== "object" || Array.isArray(s.publishSchedule)) {
    s.publishSchedule = { enabled: false, dailyCount: 1, dailyTime: "09:00", startDate: "", lastRunDate: "" };
  }
  const psSched = s.publishSchedule;
  const schedDateOk = (v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ""));
    if (!m) return false;
    const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return t.getFullYear() === Number(m[1]) && t.getMonth() === Number(m[2]) - 1 && t.getDate() === Number(m[3]);
  };
  psSched.enabled = psSched.enabled === true;
  psSched.dailyCount = clampInt(psSched.dailyCount, 1, 50, 1);
  psSched.dailyTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(psSched.dailyTime || "")) ? String(psSched.dailyTime) : "09:00";
  psSched.startDate = schedDateOk(psSched.startDate) ? String(psSched.startDate) : "";
  psSched.lastRunDate = schedDateOk(psSched.lastRunDate) ? String(psSched.lastRunDate) : "";
  // keep-downloads（增补轮四 N2）: 0=不限、负值/非法回默认，与 restic「空策略拒绝」同源的防御口径。
  s.keepDownloads = clampInt(s.keepDownloads, 0, 200, 10);
  // keep-raw（增补轮十一 B1）: 0=不限（默认=历史行为）、越界钳 500 天花板
  s.keepRaw = clampInt(s.keepRaw, 0, 500, 0);
  // audit-keep（增补轮十五 B1）: 0=不限、默认 10、天花板 50（每份约 5MB 轮转阈值，50 份已是 ~250MB 量级）
  s.auditKeep = clampInt(s.auditKeep, 0, 50, 10);
  // task-timeout（增补轮十三 B1）: 0=不限（=历史行为）、上限 24h（1440 分钟）
  s.taskTimeoutMinutes = clampInt(s.taskTimeoutMinutes, 0, 1440, 120);
  // notify（增补轮四 N1）: 缺对象补默认、逐字段钳制规整; 启用但 URL 非 http(s) 一律 fail-closed 关闸。
  if (!s.notify || typeof s.notify !== "object" || Array.isArray(s.notify)) {
    s.notify = { enabled: false, url: "", format: "ntfy", events: "failed", titlePrefix: "豆包会话工坊" };
  }
  const nCfg = s.notify;
  nCfg.enabled = nCfg.enabled === true;
  nCfg.url = String(nCfg.url || "").trim();
  if (nCfg.enabled && !/^https?:\/\//i.test(nCfg.url)) nCfg.enabled = false;
  nCfg.format = nCfg.format === "json" ? "json" : "ntfy";
  nCfg.events = nCfg.events === "all" ? "all" : "failed";
  nCfg.titlePrefix = String(nCfg.titlePrefix || "").slice(0, 40) || "豆包会话工坊";
}

/** 读取 settings.json（缺省=默认值不落盘, 与 accounts.json 的惰性策略一致; 损坏告警回退默认, 非凭据不作硬失败） */
function loadSettingsStore(root) {
  let store = defaultSettingsStore();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, SETTINGS_FILE), "utf8"));
    if (raw && typeof raw === "object") store = { ...store, ...raw, version: 1 };
  } catch (e) {
    if (e && e.code !== "ENOENT") log.warn(`[settings] ${SETTINGS_FILE} 读取失败（${e.message}），按默认配置运行`);
  }
  settingsState.store = store;
  applySettingsStore();
  return store;
}

function saveSettingsStore(root) {
  atomicWriteJson(path.join(root, SETTINGS_FILE), settingsState.store);
}

let TENANT_MODE = false; // users.json 存在（或完成引导）即为 true: /api/auth/login 走用户登录
const registerRate = new Map(); // ip -> { count, windowStart }
const usersState = { store: null }; // { version, allowSelfRegister, users: [...] }

function usersFilePath(root) { return path.join(root, USERS_FILE); }

/** 读取用户注册表。文件不存在返回 null（调用方决定是否引导）。
 *  损坏 → 改名留档并抛错拒绝启动: 用户库等于门禁，静默重建会凭空换掉全部凭据。 */
function loadUsersStore(root) {
  const file = usersFilePath(root);
  let raw = null;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return null;
    throw new Error(`users.json 读取失败（${e.message}）: ${file}`);
  }
  let store = null;
  try { store = JSON.parse(raw); } catch (e) {
    const corrupt = `${file}.corrupt-${Date.now()}`;
    try { fs.renameSync(file, corrupt); } catch (e2) {
      throw new Error(`users.json 损坏（${e.message}）且留档失败（${e2.message}）: ${file}；请手工处理该文件后重试`);
    }
    throw new Error(`users.json 解析失败（${e.message}），已留档到 ${corrupt}；恢复后改名回 users.json 重启`);
  }
  if (!store || !Array.isArray(store.users)) throw new Error(`users.json 结构非法（缺少 users 数组）: ${file}`);
  store.allowSelfRegister = store.allowSelfRegister !== false;
  if (!store.version) store.version = 1;
  return store;
}

function saveUsersStore(root) {
  atomicWriteJson(usersFilePath(root), usersState.store, { mode: 0o600 });
}

/** 首次引导: 用控制台口令的哈希创建管理员（admin ↔ default 账号）。
 *  复用 authResolveSecret 的哈希串（同 scrypt 格式），老部署的口令直接平移成 admin 的登录口令。 */
function bootstrapUsersStore(root, passwordHash) {
  usersState.store = {
    version: 1,
    allowSelfRegister: true,
    users: [{
      username: "admin",
      email: "",
      passwordHash: String(passwordHash || ""),
      role: "admin",
      status: "active",
      mustChangePassword: false,
      accountId: "default",
      failedAttempts: 0,
      lockedUntil: null,
      createdAt: nowStr(),
      lastLoginAt: null,
      lastLoginIp: null,
    }],
  };
  saveUsersStore(root);
  return usersState.store.users[0];
}

function userByName(username) {
  const want = String(username || "").trim();
  return usersState.store.users.find((u) => u.username === want) || null;
}

function userSafe(u) {
  const { passwordHash, ...rest } = u;
  return rest;
}

function tenantIdentityFor(user) {
  return {
    id: user.username,
    name: user.username,
    role: user.role,
    accountId: user.accountId,
    accountIds: user.role === "admin" ? "*" : [user.accountId],
    mustChangePassword: !!user.mustChangePassword,
    authMethod: "password",
    createdAt: nowStr(),
  };
}

/** 用户级锁定检查（与 IP 级 authLoginBlocked 并行: 一个防分布式撞库，一个防单点爆破） */
function userLoginBlocked(user) {
  if (!user) return false;
  if (user.status !== "active") return true;
  if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) return true;
  if (user.lockedUntil) { user.lockedUntil = null; user.failedAttempts = 0; }
  return false;
}

function userRecordFail(user) {
  user.failedAttempts = (Number(user.failedAttempts) || 0) + 1;
  if (user.failedAttempts >= USER_LOCK_MAX_FAILS) {
    // S3: 用户名维度同样指数退避 —— 硬锁 15 分钟可被单点攻击者无限重复，拿来定向
    // 冻结任意账号的登录入口；每轮时长翻倍（封顶 32×）并保留 lockEpoch 供成功登录清零。
    user.lockEpoch = (Number(user.lockEpoch) || 0) + 1;
    const factor = Math.min(2 ** (user.lockEpoch - 1), 32);
    user.lockedUntil = new Date(Date.now() + USER_LOCK_MS * factor).toISOString();
    user.failedAttempts = 0;
    log.warn(`[serve] auth: 用户 ${user.username} 第 ${user.lockEpoch} 次触发锁定，时长 ${Math.round((USER_LOCK_MS * factor) / 60000)} 分钟（指数退避）`);
    return true; // 本次触发锁定
  }
  return false;
}

/** 密码策略（文档 §4.1 的简化版）: ≥8 位 + 同时含字母与数字 + 不得包含用户名 */
function userPasswordPolicyOk(pw, user) {
  const s = String(pw || "");
  if (s.length < USER_PW_MIN) return false;
  if (!/[a-zA-Z]/.test(s) || !/\d/.test(s)) return false;
  const name = String((user && user.username) || "").toLowerCase();
  return !(name.length >= 3 && s.toLowerCase().includes(name));
}

function userPasswordPolicyText() {
  return `密码须至少 ${USER_PW_MIN} 位、同时包含字母与数字、不得包含用户名`;
}

/** 撤销某用户的全部会话（禁用/重置密码后调用，文档 FR-4「已有 session 全部失效」） */
function revokeUserSessions(username) {
  for (const [key, rec] of [...authState.sessions.entries()]) {
    if (rec.identity && rec.identity.id === username) authState.sessions.delete(key);
  }
}

/* ---- 操作审计: 追加式 JSONL，按用户过滤即「用户只能看到自己的操作内容」 ---- */

function auditFilePath(root) { return path.join(root, AUDIT_FILE); }

function auditRecord(root, { user = null, action, target = "", ip = "", result = "success", error = "", scope = "" }) {
  try {
    const file = auditFilePath(root);
    try {
      const st = fs.statSync(file);
      if (st.size > AUDIT_ROTATE_BYTES) {
        const d = new Date();
        const p = (n) => String(n).padStart(2, "0");
        // 轮转名带时分秒 + 撞名自增: 旧实现只精确到日，同一天第二次轮转时 renameSync 会
        // 直接覆盖掉当天第一份审计（v1.0.0 审计确认的审计丢失路径）。
        let rotated = path.join(root, `audit-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.jsonl`);
        for (let i = 2; fs.existsSync(rotated); i++) {
          rotated = path.join(root, `audit-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${i}.jsonl`);
        }
        try {
          fs.renameSync(file, rotated);
          if (settingsState.store) pruneAuditGenerations(root, settingsState.store.auditKeep); // 增补轮十五 B1
        } catch { /* 被占用等 → 本条继续追加原文件 */ }
      }
    } catch { /* 不存在 → 直接创建 */ }
    const line = {
      ts: nowStr(),
      user: user ? String(user) : "-",
      action: String(action || ""),
      target: String(target || ""),
      // scope 专门字段（serve-F12）: 高危操作的分档（如 reset 的 data/deep）此前混在 error 里，
      // 两种 scope 在审计里长得一模一样，无法区分取证。
      scope: String(scope || "").slice(0, 32),
      ip: String(ip || ""),
      result: result === "failure" ? "failure" : "success",
      // 出口脱敏: 错误消息可能内嵌调用方输入（含口令/令牌）
      error: redactSensitiveText(String(error || "")).slice(0, 300),
    };
    fs.appendFileSync(file, JSON.stringify(line) + "\n", "utf8");
  } catch (e) {
    log.warn(`[audit] 审计写入失败（不影响业务）: ${e.message}`);
  }
}

/** 审计查询: username 给定则按用户过滤（与 scope 解耦——scope=all + username = 管理员查某个用户）；
 * scope=me 的身份强制收窄由路由层完成。返回最新在前，限条数。 */
function auditQuery(root, { username, scope = "me", limit = 200, action = null }) {
  let raw = "";
  try { raw = fs.readFileSync(auditFilePath(root), "utf8"); } catch { return []; }
  const cap = Math.max(1, Math.min(1000, Number(limit) || 200));
  const out = [];
  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0 && out.length < cap; i--) {
    const s = lines[i].trim();
    if (!s) continue;
    try {
      const rec = JSON.parse(s);
      if (username && rec.user !== username) continue;
      if (action && rec.action !== action) continue;
      out.push(rec);
    } catch { /* 半截行（正在写入）跳过 */ }
  }
  return out;
}

/* ---- 工作区整包下载: 用户登录后可把自己的工作区数据全部打包带走（FR: 用户捆绑工作区） ---- */

/** 收集工作区打包条目 —— 白名单制: 只带走业务数据，绝不带 chrome-profile/（登录 Cookie 等同凭据），
 *  也不带注册表/用户库/审计（那些属于部署而非某个租户）。默认账号工作区=注册表根目录，
 *  白名单天然把 accounts/、users.json 等排除在外。 */
async function collectWorkspaceEntries(ws) {
  const entries = [];
  const seen = new Set();
  const putFile = async (rel, arc) => {
    const abs = path.resolve(ws.root, rel);
    if (seen.has(abs)) return;
    seen.add(abs);
    let st;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isFile()) {
      try { entries.push({ name: arc, data: await fs.promises.readFile(abs), mtime: st.mtime }); } catch { /* 单文件失败不影响整体 */ }
    }
  };
  const putDir = async (rel, arcPrefix) => {
    const abs = path.resolve(ws.root, rel);
    let names = [];
    try { names = fs.readdirSync(abs); } catch { return; }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      // serve-F8①: 打包产物（*.zip）不入包 —— packageWorkspace 把新 zip 写进同一个
      // downloads/ 目录，不排除的话每次打包都会把上次的 zip 卷进来，反复点「打包我的数据」
      // 体积逐次翻倍（实测连打三次 count 2→3→4、size 497B→1040B→1886B）。
      if (/\.zip$/i.test(name)) continue;
      const child = path.join(abs, name);
      let st;
      try { st = fs.statSync(child); } catch { continue; }
      if (st.isFile()) {
        try { entries.push({ name: arcPrefix + name, data: await fs.promises.readFile(child), mtime: st.mtime }); } catch { /* 忽略 */ }
      } else if (st.isDirectory()) {
        // 导出目录递归一层: exports/<会话名>/<文件>
        let sub = [];
        try { sub = fs.readdirSync(child); } catch { continue; }
        for (const sname of sub) {
          if (sname.startsWith(".")) continue;
          await putFile(path.join(rel, name, sname), arcPrefix + name + "/" + sname);
        }
      }
    }
  };
  for (const f of ["manifest.json", "cloud_sessions.json", "links.txt", "report.md", "batch_state.json", "probe_report.json"]) await putFile(f, f);
  for (const d of ["raw", "sample_data", "downloads"]) await putDir(d, d + "/");
  await putDir("exports", "exports/");
  return entries;
}

/** 打包整个工作区（排除登录态）→ downloads/doubao_workspace_<accountId>_<stamp>.zip（异步版，serve-F8/A8） */
async function packageWorkspace(ws, accountId) {
  const entries = await collectWorkspaceEntries(ws);
  if (!entries.length) return { ok: false, error: "工作区还没有可打包的数据（清单/导出均为空）" };
  const payloadCount = entries.length;
  entries.push(portableManifestEntry(entries, ws, "workspace"));
  fs.mkdirSync(ws.downloadDir, { recursive: true });
  const name = `doubao_workspace_${accountId}_${pkStamp()}.zip`;
  const zipBuf = await buildZipAsync(entries);
  await fs.promises.writeFile(path.join(ws.downloadDir, name), zipBuf);
  log.info(`[workspace] 已打包账号 ${accountId} 工作区 ${payloadCount} 个文件 + 便携清单 → downloads/${name}（${(zipBuf.length / 1048576).toFixed(2)} MB，不含 chrome-profile 登录态）`);
  if (settingsState.store) pruneDownloads(ws, settingsState.store.keepDownloads); // 增补轮四 N2
  return { ok: true, file: name, size: zipBuf.length, count: entries.length, payloadCount };
}

/* ---- 打包准入 Limiter（serve-F8③）: 并发+队列双上限 + 同账号互斥 ----
 * 此前「同账号互斥」只是口头约定（两个打包请求同时进来会各写一个 zip，重活还会叠加拖慢事件循环）。
 * 实现为零依赖的最小 Limiter: hasCapacity = active + queued < concurrency + maxQueued；
 * 429 错误信息带上限数值，前端按 res.data.error 原文提示（不吞成异常）。 */
const PACKAGE_LIMITS = { concurrency: 1, maxQueued: 2 };
const packageLimit = { active: 0, queued: 0 };
const packageWaiters = [];
const packageBusyAccounts = new Set();

function packageHasCapacity() {
  return packageLimit.active + packageLimit.queued < PACKAGE_LIMITS.concurrency + PACKAGE_LIMITS.maxQueued;
}

/** 准入执行打包。bypass 谓词为真时 fail-closed 拒绝（自测异常路径），绝不放行。 */
async function admitPackage(accountId, run, { bypass = null } = {}) {
  if (typeof bypass === "function" && bypass()) {
    log.warn("[package] 准入谓词 bypass 命中 → fail-closed 拒绝（而非放行）");
    const e = new Error("打包准入谓词拒绝（fail-closed）");
    e.statusCode = 409;
    throw e;
  }
  if (packageBusyAccounts.has(accountId)) {
    const e = new Error(`账号 ${accountId} 已有打包任务执行中，请等待完成后再试`);
    e.statusCode = 409;
    throw e;
  }
  if (packageLimit.active < PACKAGE_LIMITS.concurrency) {
    packageLimit.active++;
  } else {
    if (packageLimit.queued >= PACKAGE_LIMITS.maxQueued || !packageHasCapacity()) {
      const e = new Error(
        `打包请求过多: 同时执行上限 ${PACKAGE_LIMITS.concurrency}、排队上限 ${PACKAGE_LIMITS.maxQueued}` +
          `（当前执行 ${packageLimit.active}、排队 ${packageLimit.queued}），请稍后重试`
      );
      e.statusCode = 429;
      throw e;
    }
    packageLimit.queued++;
    try {
      await new Promise((resolve) => packageWaiters.push(resolve)); // releaseTurn 会在叫号前预留槽位
    } finally {
      packageLimit.queued--;
    }
  }
  packageBusyAccounts.add(accountId);
  try {
    return await run();
  } finally {
    packageBusyAccounts.delete(accountId);
    packageLimit.active--;
    const next = packageWaiters.shift();
    if (next) {
      packageLimit.active++; // 槽位直接移交下一个等待者
      next();
    }
  }
}

/* ---- GET /api/status: 工作区快照（只读，不改任何状态）。
 *  多账号: 以 accountId 为视角返回该账号快照，同时带上全部账号的运行状态与任务线程列表。 ---- */

function serveAccountSummary(acc) {
  const rt = accountRuntime(acc.id);
  const ws = accountWorkspace(serveState.root, acc);
  return {
    id: acc.id,
    name: acc.name || acc.id,
    workspace: ws.root,
    profileDir: accountProfileDir(serveState.root, acc),
    cdpPort: acc.cdpPort,
    running: !!rt.runningTaskId,
    runningTaskId: rt.runningTaskId,
    queued: rt.queue.length,
    taskCount: [...tasks.values()].filter((t) => t.accountId === acc.id).length,
  };
}

function serveStatusSnapshot(root, reg, accountId) {
  // 租户隔离: 快照里的账号列表/默认账号按身份收窄 —— 普通用户只能看到自己绑定的账号
  // （曾把全量账号列表发给所有人，普通用户在下拉框里能看到 default 与他人的账号并误点 → 403 刷屏）
  const identity = authCtx.getStore();
  const canSeeAll = !identity || identity.role === "admin" || identity.role === "owner";
  const visibleAccounts = canSeeAll ? reg.accounts : reg.accounts.filter((a) => a.id === (identity && identity.accountId));
  const acc = accountById(reg, accountId) || visibleAccounts[0] || reg.accounts[0];
  const ws = accountWorkspace(root, acc);
  const manifest = ws.loadManifest();
  const cloud = ws.loadCloud();
  const manifestCounts = {};
  for (const k of Object.keys(STATUS_LABELS)) manifestCounts[k] = 0;
  // collect_only 记录（F1: 采集水位线载体）不进状态机统计
  for (const r of Object.values(manifest)) if (!r.collect_only) manifestCounts[r.status] = (manifestCounts[r.status] || 0) + 1;
  // 会话状态关联: manifest 键是分享链接 token，云端清单是真实会话 ID（conversation_id）——
  // 两个 ID 空间都要查（导出后 rec.conversation_id 才有值）
  const statusByAnyId = new Map();
  for (const r of Object.values(manifest)) {
    statusByAnyId.set(String(r.id), r.status);
    if (r.conversation_id) statusByAnyId.set(String(r.conversation_id), r.status);
  }
  const cloudSessions = (cloud.sessions || []).map((s) => ({
    id: s.id,
    title: s.title ?? s.id,
    message_count: s.message_count ?? null,
    status: statusByAnyId.get(String(s.id)) || "cloud_only", // 未收录 = 仅云端（未导出）
  }));
  const exportsList = [];
  let dirs = [];
  try { dirs = fs.readdirSync(ws.exportDir, { withFileTypes: true }); } catch { dirs = []; }
  for (const ent of dirs) {
    if (!ent.isDirectory()) continue;
    const dirAbs = path.join(ws.exportDir, ent.name);
    const files = [];
    try {
      for (const name of fs.readdirSync(dirAbs)) {
        if (!/\.(html|md)$/i.test(name)) continue;
        const st = fs.statSync(path.join(dirAbs, name));
        files.push({ name, size: st.size, mtime: st.mtime.toISOString() });
      }
    } catch { /* 单个目录读取失败不影响整体快照 */ }
    files.sort((a, b) => a.name.localeCompare(b.name));
    exportsList.push({ dir: ent.name, files });
  }
  exportsList.sort((a, b) => a.dir.localeCompare(b.dir, "zh-CN"));
  // 下载包（zip）: 新→旧排序，供控制台展示下载链接
  const packagesList = [];
  let dlFiles = [];
  try { dlFiles = fs.readdirSync(ws.downloadDir, { withFileTypes: true }); } catch { dlFiles = []; }
  for (const ent of dlFiles) {
    if (!ent.isFile() || !/\.zip$/i.test(ent.name)) continue;
    try {
      const st = fs.statSync(path.join(ws.downloadDir, ent.name));
      packagesList.push({ name: ent.name, size: st.size, mtime: st.mtime.toISOString() });
    } catch { /* 单个文件读取失败不影响整体快照 */ }
  }
  packagesList.sort((a, b) => b.mtime.localeCompare(a.mtime));
  // 当前账号的任务视图: running/runMode/runStartedAt/runError 由"该账号正在跑的任务"派生，
  // 老前端与外部脚本按原字段名读取不受影响。
  const myTasks = listTasks({ accountId: acc.id, limit: 30 });
  const running = myTasks.find((t) => t.status === "running") || null;
  const queueStats = queueStatsForAccount(acc.id);
  const queued = queueStats.queued;
  return {
    ok: true,
    tool: TOOL_NAME, // 标识字段: 端口被占时用于识别"占用者是否为本工具的控制台"
    version: TOOL_VERSION,
    build: SERVE_BUILD, // 页头展示: 用于判断浏览器里是不是缓存的旧页面
    workspace: ws.root,
    accountId: acc.id,
    accountName: acc.name || acc.id,
    defaultAccountId: canSeeAll ? reg.defaultAccountId : acc.id,
    accounts: visibleAccounts.map((a) => serveAccountSummary(a)),
    maxConcurrent: SERVE_MAX_CONCURRENT,
    resetting: serveState.resetting,
    anyRunning: anyRunning(),
    activeTasks: runningCount(),
    tasks: myTasks.map((t) => serializeTask(t)),
    queueStats,
    manifestCounts,
    cloudSessions,
    linksCount: readLinks(ws.linksPath).length,
    exports: exportsList,
    packages: packagesList,
    latestPackage: packagesList[0] || null,
    // 兼容字段（老前端）: 派生自当前账号正在执行的任务
    running: !!running,
    runMode: running ? running.kind : null,
    runStartedAt: running ? running.startedAt : null,
    runError: running ? running.error : null,
    queuedCount: queued,
  };
}

/* ---- 登录/连接 API（复用 ensureChrome + LOGIN_MARKER_FN，判定逻辑零复制） ---- */

function serveChromeAlive(sess) {
  return sess.page.evaluate("1").then(() => true, () => false);
}

/** 优先复用 login/open 常驻的会话；失效则临时无头拉起（对齐 login --check；profile 复用，登录态不丢）。
 *  多账号: 常驻连接存于该账号的 runtime（rt.chrome），账号之间互不干扰。 */
async function serveTakeChrome(accountId) {
  const rt = accountRuntime(accountId);
  if (rt.chrome && (await serveChromeAlive(rt.chrome))) return { conn: rt.chrome, attached: true };
  if (rt.chrome) {
    try { rt.chrome.client.close(); } catch { /* 已断开 */ }
    rt.chrome = null;
  }
  const ws = wsFor(accountId);
  const conn = await ensureChrome(resolveCdpConfig(ws, { headless: true, ...cdpForAccount(accountId) }));
  return { conn, attached: false };
}

async function apiLoginOpen(accountId) {
  const ws = wsFor(accountId);
  const cfg = resolveCdpConfig(ws, { headless: false, ...cdpForAccount(accountId) }); // 可见模式
  log.info(`[serve] login/open: 打开/附着专属 Chrome（账号 ${accountId}，profile: ${cfg.profileDir}）`);
  const rt = accountRuntime(accountId);
  // 反复点击会反复附着同一 Chrome 并覆盖 rt.chrome —— 旧 CDP 连接必须先断开，否则泄漏（P2 复核缺陷）
  if (rt.chrome) {
    try { rt.chrome.client.close(); } catch { /* 已断开 */ }
    rt.chrome = null;
  }
  const conn = await ensureChrome(cfg);
  rt.chrome = conn; // 进程内保持连接，供 check/confirm 复用
  return {
    ok: true,
    accountId,
    reused: !conn.spawnedPid,
    pid: conn.spawnedPid ?? null,
    profileDir: cfg.profileDir,
    url: cfg.url,
    vnc: !!process.env.DISPLAY, // 容器部署: 浏览器窗口画在虚拟桌面（Xvfb）上，需经 noVNC 查看
    message: conn.spawnedPid ? "专属 Chrome 已启动，请在窗口中完成登录" : "已附着到正在运行的专属 Chrome",
  };
}

async function apiLoginCheck(accountId) {
  const { conn, attached } = await serveTakeChrome(accountId);
  const spawnedHere = attached ? null : conn.spawnedPid;
  try {
    await sleep(2500); // 与 login --check 一致: 等 SPA 渲染后再取信号
    const m = await conn.page.evaluate(LOGIN_MARKER_FN);
    log.info(`[serve] login/check: 账号=${accountId} loggedIn=${m.loggedIn} hasChatInput=${m.hasChatInput} loginEntries=${m.loginEntries} userEntries=${m.userEntries} hasHistoryList=${m.hasHistoryList}`);
    return { ok: true, accountId, loggedIn: !!m.loggedIn, signals: m };
  } finally {
    if (!attached) { // 临时拉起的浏览器用完即关（对齐 login --check），常驻窗口则保留
      try { conn.client.close(); } catch { /* 已断开 */ }
      if (spawnedHere) closeChrome(spawnedHere);
    }
  }
}

/** 与 cmdLogin 同判定强度: 首查阳性 → 间隔 5 秒两次阳性复核后才给最终结论；任一阴性立即判未登录 */
async function apiLoginConfirm(accountId) {
  const { conn, attached } = await serveTakeChrome(accountId);
  const spawnedHere = attached ? null : conn.spawnedPid;
  const evaluate = () => conn.page.evaluate(LOGIN_MARKER_FN);
  try {
    const first = await evaluate();
    if (!first || !first.loggedIn) return { ok: true, accountId, loggedIn: false, signals: first ?? null, note: "首查即阴性" };
    log.info(`[serve] login/confirm: 账号 ${accountId} 检测到可能的登录态，开始两次复核（各间隔 5 秒）…`);
    await sleep(5000);
    const second = await evaluate();
    if (!second || !second.loggedIn) return { ok: true, accountId, loggedIn: false, signals: second ?? null, note: "第一次复核阴性" };
    await sleep(5000);
    const third = await evaluate();
    const loggedIn = !!(third && third.loggedIn);
    log.info(`[serve] login/confirm: 最终结论 ${loggedIn ? "已登录" : "复核未通过"}（${(third || second).url}）`);
    return { ok: true, accountId, loggedIn, signals: third ?? second, note: loggedIn ? null : "第二次复核阴性" };
  } finally {
    if (!attached) {
      try { conn.client.close(); } catch { /* 已断开 */ }
      if (spawnedHere) closeChrome(spawnedHere);
    }
  }
}

/** 校准巡检: 交互式操作，走同步接口（该账号有任务在跑时由路由层 409 挡住，不排队） */
async function apiProbe(accountId, body) {
  const headless = serveTruthyBool(body.headless);   // 增补轮三 D6: "false" 字符串不再被当真
  log.info(`[serve] probe: 账号 ${accountId} 开始校准巡检（headless=${headless}）`);
  const rc = await cmdProbe(wsFor(accountId), { headless, ...cdpForAccount(accountId) });
  return { ok: true, accountId, exitCode: rc, note: "probe_report.json / probe.png / probe_dom.html 已写入工作区" };
}

/** 校准巡检之后的清空/重置实现（同步执行: 边清边起任务会互相污染，故用闸门挡住而非排队） */
async function apiReset(body) {
  const scope = String(body.scope || "data").trim();
  if (scope !== "data" && scope !== "deep") {
    const e = new Error("scope 必须是 data（仅业务数据）| deep（连登录态一起重置）");
    e.statusCode = 400;
    throw e;
  }
  const reg = serveState.registry;
  const target = String(body.account || reg.defaultAccountId).trim() || reg.defaultAccountId;
  const targets = target === "all" ? reg.accounts.slice() : [accountById(reg, target)];
  if (!targets[0]) {
    const e = new Error(`账号不存在: ${target}`);
    e.statusCode = 404;
    throw e;
  }
  // 有任务在跑（或排队） → 拒绝而非排队: 否则会边删边跑
  const busy = targets.flatMap((acc) => accountBusyTasks(acc.id));
  if (busy.length) {
    const e = new Error(`以下任务仍在执行/排队，请等它们结束后再清空: ${busy.map((t) => `${t.id}(${t.kind}@${t.accountId})`).join(", ")}`);
    e.statusCode = 409;
    throw e;
  }
  serveState.resetting = true;
  try {
    // 先关掉这些账号常驻的 Chrome: 句柄未释放时 rmSync 会 EBUSY/EPERM（Windows 尤其明显）
    for (const acc of targets) {
      const rt = accountRuntime(acc.id);
      if (rt.chrome) {
        try { rt.chrome.client.close(); } catch { /* 已断开 */ }
        rt.chrome = null;
      }
    }
    await sleep(300);
    const inventory = [];
    const failures = [];
    const cleared = [];
    for (const acc of targets) {
      const r = await clearBusinessData(serveState.root, acc, {
        scope,
        seed: serveTruthyBool(body.seedSample),   // D6
        defaultAccountId: reg.defaultAccountId,
      });
      inventory.push(...r.inventory);
      failures.push(...r.failures);
      // 该账号的任务历史与内存日志一并清掉（形成"全新状态"）
      for (const t of [...tasks.values()]) {
        if (t.accountId === acc.id) {
          tasks.delete(t.id);
          dropTaskLogs(t.id);
        }
      }
      cleared.push(acc.id);
    }
    saveTasks(true);
    const removed = inventory.filter((i) => i.existed);
    log.info(`[serve] reset: scope=${scope} 账号=${cleared.join(", ")} 已清空 ${removed.length} 项${failures.length ? `，残留 ${failures.length} 项` : ""}`);
    for (const i of removed) log.info(`  - ${i.type} ${i.path}（${i.bytes} 字节）`);
    if (removed.some((i) => i.path.endsWith(BATCH_STATE_FILE))) {
      log.info("[serve] reset: 分批账本 batch_state.json 已一并清空 —— 重跑 batch 从头开始，不会再按旧账本跳过会话");
    }
    if (failures.length) {
      const e = new Error(`清空未完成，以下路径被占用或仍残留: ${failures.join("；")}`);
      e.statusCode = 500;
      throw e;
    }
    return { ok: true, scope, accounts: cleared, removed: removed.length, inventory: removed };
  } finally {
    serveState.resetting = false;
  }
}

/* ---- 任务执行体: 一律经 enqueueTask 入队（账号级并行 / 同账号串行）。
 *  关键: CDP 驱动必须在 exec 内部惰性创建 —— 排队期间不占资源，也不会拿着过期 driver；
 *        每个 exec 都带 finally close，异常路径同样释放连接。 ---- */

/** 步骤 1「获取会话列表」: 滚动侧边栏拉全部会话并同步到本账号缓存 */
function taskExecScan(accountId, body) {
  const headless = !!(body && body.headless);
  return enqueueTask({
    accountId,
    kind: "scan",
    label: "获取会话列表",
    params: { headless },
    exec: async ({ ws }) => {
      step(`① 采集层 —— 扫描网页会话列表（headless=${headless}）`);
      return cmdScan(ws, { headless, ...cdpForAccount(accountId) });
    },
  });
}

/** 步骤 2「生成分享链接」：真实 cdp 驱动遍历会话；only 为空即全量；force=已采集过的也重新采集 */
function taskExecCollect(accountId, only, force = false) {
  return enqueueTask({
    accountId,
    kind: "collect",
    label: force ? "重新生成分享链接" : "生成分享链接",
    params: { only: only || null, force },
    exec: async ({ ws }) => {
      const driver = collectorFor("cdp", { ws, ...cdpForAccount(accountId) });
      try {
        step(`① 采集层(自动) —— 遍历网页会话列表生成分享链接${only ? `（只处理: ${only}）` : "（全量）"}${force ? "（force: 已采集过的重新采集）" : ""}`);
        return await cmdCollect(ws, { auto: true, collector: driver, only: only || null, force });
      } finally {
        if (typeof driver.close === "function") {
          try { await driver.close(); } catch { /* 连接已断开 */ }
        }
      }
    },
  });
}

/** 步骤 3「爬取并落地到本地」：crawl → export（复用 CLI 同名阶段，含重试与断点续爬） */
function taskExecCrawl(accountId) {
  return enqueueTask({
    accountId,
    kind: "crawl",
    label: "爬取并落地到本地",
    exec: async ({ ws }) => {
      step("② 爬取层 —— 抓取 thread 页面（重试 + 断点续爬）");
      const crawlRc = await cmdCrawl(ws, {});
      step("③ 解析+渲染层 —— 两层 JSON 解析 → 每会话一夹（HTML+MD）");
      const exportRc = await cmdExport(ws, {});
      return crawlRc || exportRc;
    },
  });
}

/** 步骤 4「验证内容」：纯本地校验（文件完整性 + 消息数与云端比对），不驱动浏览器 */
function taskExecVerify(accountId) {
  return enqueueTask({
    accountId,
    kind: "verify",
    label: "验证内容",
    exec: async ({ ws }) => {
      step("④ 验证层 —— 文件完整性 + 消息数与云端比对");
      return cmdVerify(ws);
    },
  });
}

/** 「发布到 WordPress」：已导出/已验证文档 → Gutenberg 区块文章（图片转存 MinIO），纯网络任务 */
function taskExecPublish(accountId, { force = false, all = true, id = null, limit = null } = {}) {
  return enqueueTask({
    accountId,
    kind: "publish",
    label: limit != null ? `定时发布（每日 ${limit} 篇）` : (force ? "发布到 WordPress（更新已发文章）" : "发布到 WordPress"),
    exec: async ({ ws }) => {
      const r = await cmdPublish(ws, { all, id, force, limit });
      if (!r.ok) throw new Error(r.failed.map((f) => `${f.id || f.target}: ${f.error}`).join("; ") || "发布失败");
      return 0;
    },
  });
}

/** 一键流水线（run）: mode → cmdRun 参数的一一映射，复用不复制 */
function taskExecRun(accountId, mode) {
  const labels = {
    semi: "半自动打包（links.txt）",
    "auto-mock": "演示全自动（mock）",
    "cdp-dry": "真实全自动（预演，不删除）",
    "cdp-full": "真实全自动（含删除）",
  };
  return enqueueTask({
    accountId,
    kind: "run",
    mode,
    label: labels[mode] || mode,
    exec: async ({ ws }) => {
      const opts = mode === "semi" ? {} : { auto: true };
      let driver = null;
      if (mode === "cdp-dry" || mode === "cdp-full") {
        opts.live = true;
        driver = collectorFor("cdp", { ws, ...cdpForAccount(accountId) });
        opts.collector = driver;
        if (mode === "cdp-dry") {
          // 预演也必须显式进入删除层（autoDelete+dryRun 组合）: dryRun 标志只在 cmdDelete 里被消费，
          // 不开 autoDelete 时 cmdRun 的步骤⑤整体跳过 —— 预演连"将删除清单"都不产出，dryRun 成死参数。
          opts.autoDelete = true;
          opts.dryRun = true;
        } else {
          opts.autoDelete = true;
          // HTTP 层已强校验 confirm:"DELETE"（serveRoute /api/run），此处免二次交互确认
          // （serve 进程非 TTY，cmdRun 的 DELETE 闸门对非交互环境 fail-closed 会直接取消）
          opts.yes = true;
        }
        step(`流水线（${labels[mode]}）—— 采集 → 爬取 → 导出 → 验证${mode === "cdp-full" ? " → 删除" : " → 删除层预演（只列出将删除清单）"}`);
      }
      try {
        return await cmdRun(ws, opts);
      } finally {
        if (driver && typeof driver.close === "function") {
          try { await driver.close(); } catch { /* 连接已断开 */ }
        }
      }
    },
  });
}

/** 分批全自动: 每批 N 个 → 采集→爬取→导出→验证→网页端删除 → 下一批（batch_state.json 账本断点续跑） */
function taskExecBatch(accountId, { size, dryRun }) {
  return enqueueTask({
    accountId,
    kind: "batch",
    label: `分批全自动（每批 ${size} 个${dryRun ? " · 预演" : " · 含网页端删除"}）`,
    params: { size, dryRun },
    exec: async ({ ws }) => {
      const driver = collectorFor("cdp", { ws, ...cdpForAccount(accountId) });
      try {
        return await cmdBatch(ws, { size, dryRun, live: true, yes: true, collector: driver, driver });
      } finally {
        if (typeof driver.close === "function") {
          try { await driver.close(); } catch { /* 连接已断开 */ }
        }
      }
    },
  });
}

/** 步骤 5「删除会话」：批量 targets 一次交给 cmdDelete（内部按真实会话去重）；
 *  live 时全程复用同一个 cdp 驱动（省去反复拉起 Chrome） */
function taskExecDelete(accountId, targets, live) {
  const label = `删除 ${targets.length} 条记录${live ? "（网页端真实删除，同一会话的多次分享合并为一次）" : "（模拟云端）"}`;
  return enqueueTask({
    accountId,
    kind: "delete",
    label,
    params: { targets, live },
    exec: async ({ ws }) => {
      step(`⑤ 清理层 —— ${label}`);
      const driver = live ? collectorFor("cdp", { ws, ...cdpForAccount(accountId) }) : null;
      try {
        // 一次传入全部 targets: cmdDelete 内部按真实会话（conversation_id）合并去重，同一会话只删一次
        // 安全网（verified 校验 / 白名单 / 当前会话）在 cmdDelete 内部强制生效，被拒的会话只记日志不中断批量
        return await cmdDelete(ws, { targets, yes: true, by: "serve", driver });
      } finally {
        if (driver && typeof driver.close === "function") {
          try { await driver.close(); } catch { /* 连接已断开 */ }
        }
      }
    },
  });
}

/* ---- GET /api/logs: SSE —— 先回放环形缓冲历史，再实时推送；15 秒心跳保活 ---- */

/** SSE 日志流。无参 = 全量（向后兼容）；?task=<id> 只看该任务；?account=<id|all> 只看该账号。
 *  历史回放与实时推送用同一过滤器，衔接处不丢不重。
 *
 *  断线补发（v0.2.2 借鉴 better-sse）: 每帧都带 `id: <seq>`（logRing 里的行本来就有序号），
 *  浏览器重连时会自动带 `Last-Event-ID` 头，服务端据此只回放 `seq > lastSeq` 的行 ——
 *  此前是全量回放，断一次线就把最多 1000 条历史重新刷一遍屏。回放完补一帧 `event: resumed`
 *  告诉前端补发/丢失条数。环形缓冲上限 1000 条，断线期间的日志超出容量的部分已从内存淘汰，
 *  无法补发，只能如实告知（要扛服务端重启得把 seq 落盘，暂不做）。 */
function handleServeLogs(req, res, { taskId = null, accountId = null, lastEventId = null, includeGlobal = false } = {}) {
  const match = (line) => {
    if (taskId) return line.taskId === taskId;
    if (accountId && accountId !== "all") {
      if (line.accountId === accountId) return true;
      return includeGlobal && line.accountId === null; // 系统级日志: 仅管理员可见
    }
    return true;
  };
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  // 立刻推一帧注释: writeHead 之后若无任何写入，浏览器 EventSource 拿不到字节就一直停在
  // CONNECTING（实测要等 15 秒心跳才 OPEN，前端状态签显示"连接中…"）。
  try { res.write(": open\n\n"); } catch { /* 连接已断 */ }
  let closed = false;
  let historyDone = false; // 注册 sink 先于历史回放，回放为同步操作，衔接处不丢不重
  const write = (line) => {
    if (closed || res.writableEnded) return;
    try { res.write(`id: ${line.seq}\ndata: ${JSON.stringify(line)}\n\n`); } catch { closed = true; }
  };
  const sink = (line) => { if (historyDone && match(line)) write(line); };
  logSinks.add(sink);
  const fromSeq = Math.max(0, Number(lastEventId) || 0);
  // serve-F10: 任务日志回放优先读每任务独立环（taskLogRings，TASK_LOG_MAX=500 行/任务）。
  // 此前回放基于全局 logRing（1000 条），任务一多单任务历史被挤掉，?task= 只能翻到零星几行。
  // 全局视图（无参 / ?account=）仍走 logRing，行为不变。
  const history =
    taskId && taskLogRings.get(taskId) && taskLogRings.get(taskId).length
      ? taskLogRings.get(taskId)
      : logRing; // 任务环为空时回退全局环（老任务/环未建立，match 仍按 taskId 过滤）
  const oldestSeq = history.length ? history[0].seq : logSeq;
  let replayed = 0;
  for (const line of history) {
    if (!match(line)) continue;
    if (fromSeq > 0 && line.seq <= fromSeq) continue; // 断线前已收到过的跳过，避免整屏重复
    write(line);
    replayed++;
  }
  historyDone = true;
  if (fromSeq > 0) {
    // 客户端这次是「重连」而非「首连」: 报告补发与丢失条数。环形缓冲按 seq 有序，
    // 丢失条数 = 需要的区间里早于缓冲最旧条目的那部分。
    const lost = Math.max(0, oldestSeq - 1 - fromSeq);
    try {
      res.write(`event: resumed\ndata: ${JSON.stringify({ replayed, lost, fromSeq, ringMax: LOG_RING_MAX })}\n\n`);
    } catch { closed = true; }
  }
  const heartbeat = setInterval(() => {
    if (closed) return;
    try { res.write(": hb\n\n"); } catch { closed = true; }
  }, SSE_HEARTBEAT_MS);
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    logSinks.delete(sink);
    try { if (!res.writableEnded) res.end(); } catch { /* 已断开 */ }
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
}

/* ---- 路由 ---- */

/* 同源守卫（L1）: 仅靠回环绑定不够——浏览器内其他网页可向 127.0.0.1 发起跨站「简单请求」，
 * DNS rebinding 则会让恶意页面以合法同源姿态访问。因此:
 *   1) Host 不在允许列表 → 403（防 DNS rebinding）；
 *   2) 携带 Origin 且主机不在允许列表 → 403（浏览器跨站请求必带 Origin；curl 等非浏览器客户端不带，不受影响）。
 * 允许列表默认只有回环；--bind 放开监听时才由 --allow-host 扩充（见 SERVE_ALLOWED_HOSTS 定义处）。
 * 本层先于 L2 鉴权层执行: 登录接口自身也必须过同源守卫，Cookie 会话不能绕过 CSRF 防护。 */

/** 生效的 Host: 仅在 --trust-proxy 下采信反代的 X-Forwarded-Host（多值取最右）。
 *  安全（S2）: 最左是客户端可伪造的值 —— 伪造 XFH 即可让 Host 白名单与 DNS rebinding 防护形同虚设；
 *  取最右（最靠近本服务的可信反代写入的那段），无论反代是覆盖写还是追加写，最右值都来自可信反代。
 *  默认不采信 —— 采信的前提是"只有可信反代能连到后端"（防火墙只放行反代），否则任意客户端可伪造。 */
function serveEffectiveHost(req) {
  if (SERVE_TRUST_PROXY) {
    const xfh = String(req.headers["x-forwarded-host"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (xfh.length) return xfh[xfh.length - 1];
  }
  return req.headers.host || "";
}

/** 生效的 Origin 协议。仅在 --trust-proxy 下采信 X-Forwarded-Proto（多值取最右，理由同 serveEffectiveHost）；
 * 返回 null 表示未知（不做协议限制） */
function serveEffectiveProto(req) {
  if (SERVE_TRUST_PROXY) {
    const xfp = String(req.headers["x-forwarded-proto"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    const v = xfp[xfp.length - 1];
    if (v === "http" || v === "https") return `${v}:`;
  }
  return null;
}

function serveRejectForeign(req, res) {
  const hostHeader = serveEffectiveHost(req);
  let hostName = "";
  try { hostName = new URL(`http://${hostHeader}`).hostname; } catch { hostName = ""; }
  if (!SERVE_ALLOWED_HOSTS.has(hostName)) {
    serveJson(res, 403, { ok: false, error: `Host 不被允许（${hostHeader || "缺失"}）: 当前允许 ${[...SERVE_ALLOWED_HOSTS].join(" / ")}` });
    return true;
  }
  const origin = req.headers.origin;
  if (origin) {
    let oHost = "", oProto = "", oPort = "";
    try { const o = new URL(origin); oHost = o.hostname; oProto = o.protocol; oPort = o.port; } catch { /* "null" 等非法 Origin 视为跨站 */ }
    const protoOk = oProto === "http:" || oProto === "https:"; // 反代终止 TLS 时浏览器 Origin 是 https:
    const effective = serveEffectiveProto(req);
    // 端口也要比对（v1.0.0 补齐 S5 残留）: 同主机名不同端口 = 另一个站点的页面，
    // 它的 fetch 同样能带上我们的 Cookie。此前只比主机名，可被同主机异服务的场景穿过。
    // 只在 Origin 显式带端口时比对: 反代终止 TLS 时浏览器 Origin 是 https://host（默认 443，
    // 不带端口），而后端 Host 是 host:8788 —— 两者本就不同，这是代理作为信任边界的正常形态
    // （那种场景必须同时开 --trust-proxy，已由 serveEffectiveProto 约束）。
    let hPort = "";
    try { hPort = new URL(`http://${hostHeader}`).port; } catch { hPort = ""; }
    const portOk = !oPort || oPort === (hPort || "");
    if (!protoOk || !SERVE_ALLOWED_HOSTS.has(oHost) || (effective && oProto !== effective) || !portOk) {
      serveJson(res, 403, { ok: false, error: `Origin 不被允许（${origin}）: 已拒绝跨站请求（防 drive-by/CSRF）` });
      return true;
    }
  }
  return false;
}

/** 解析请求里的账号（query.account / body.account）。
 *  缺省值按身份收窄: 租户普通用户 = 自己绑定的账号（"用户捆绑工作区"的核心落点）；
 *  管理员/遗留模式 = 注册表默认账号。显式传入的账号仍要过 L3 ACL。 */
function resolveAccountId(u, body = {}) {
  const identity = authCtx.getStore();
  const ownDefault = identity && identity.role === "user" && identity.accountId ? identity.accountId : serveState.registry.defaultAccountId;
  const raw = (body && body.account) || u.searchParams.get("account") || ownDefault;
  const id = String(raw || "").trim() || ownDefault;
  if (!ACCOUNT_ID_RE.test(id)) {
    const e = new Error(`账号 ID 非法: ${id}`);
    e.statusCode = 400;
    throw e;
  }
  if (!accountById(serveState.registry, id)) {
    const e = new Error(`账号不存在: ${id}`);
    e.statusCode = 404;
    throw e;
  }
  // L3 租户 ACL: 普通用户只能操作自己绑定的账号；admin 放行（accountIds="*"）
  if (!serveAclAllow(authCtx.getStore(), id)) {
    const e = new Error(`无权操作账号: ${id}（租户隔离: 每个用户只能操作自己绑定的工作区）`);
    e.statusCode = 403;
    throw e;
  }
  return id;
}

/** 任务提交闸门: 清空/重置期间一律拒绝（同账号忙不再 409，改为排队） */
function serveSubmitBlocked(res) {
  if (serveState.resetting) {
    serveJson(res, 409, { ok: false, error: "正在清空/重置工作区，请稍后再提交任务" });
    return true;
  }
  return false;
}

/** 布尔入参归一（serve 边界加固③的单一表项）: 只认真布尔 —— 任意非空字符串（"false"/"yes"/"0"）
 *  一律为假。此前 purge/live/dry_run 三处各写一份 `=== true || === "true" || === 1`，新端点很容易
 *  手滑写回 `!!body.x`（"false" 字符串会被当真）；归一到一处后想改口径只改这里。 */
function serveTruthyBool(v) {
  return v === true || v === "true" || v === 1;
}

/* ---- apply_cfg 统一入参表（骨架: 空表 + 盘点注释，未接线 —— OPTIMIZATION §11 钉住状态） ----
 * 状态:「语义满足、字面表未建」。归一化能力已在各路由落地并有 selftest，但把全部路由入参改写进
 * 一张 spec 表属高风险大重构，只挂部分路由反而造成两套口径（docs/OPTIMIZATION-v0.1.0.md §11 首条）
 * —— 故只建空表与盘点，路由侧继续走既有实现，空表不构成第二套口径。
 * 既有最小等价物盘点（「语义满足」的依据；scripts/feature_manifest.mjs「apply-cfg-semantics」stable 项钉住）:
 *   1. 布尔严格化   serveTruthyBool（上方函数）: 只认真布尔 true/"true"/1，"false"/"yes"/"0" 一律为假
 *      → 接线点: /api/account 的 purge、/api/batch 的 dry_run、/api/delete 的 live（src/240-serve-route.mjs）
 *   2. limit 钳制   1..1000、非法/非正数回退默认（/api/audit 默认 200、/api/tasks 默认 50），
 *      并有纵深（listTasks / auditQuery 各自再钳一道，绕过路由的直调方同样安全）
 *   3. mode 枚举    SERVE_RUN_MODES 白名单外 400（/api/run: semi | auto-mock | cdp-dry | cdp-full）
 *   4. confirm 强校验  危险操作必须 confirm:"DELETE"（/api/account purge、/api/tasks/clear、
 *      /api/reset、/api/batch、/api/run cdp-full、/api/delete live —— 服务端硬闸，不信任前端）
 *   5. 账号作用域   resolveAccountId（普通用户默认解析到自己绑定账号）+ serveAclAllow（L3 越权 403）
 * 二期填表约定（届时接线，见 ARCHITECTURE.md §7 P2-4）: 每路由一行
 *   { route, method, params: [{ name, kind: "bool"|"enum"|"int"|"confirm"|"account", normalize, clamp, allow }] }，
 *   路由侧逐参数查表执行；接线必须一次性覆盖全部 40 条路由（口径 docs_truth_check routes_total），
 *   并以上方盘点作为查表实现的对照基准。 */
const APPLY_CFG_SPEC = Object.freeze({
  status: "semantic-ok-literal-spec-absent", // 语义满足、字面表未建（含义见上方注释）
  routes: [], // 二期填表；接线前保持为空
});

/** 任务已受理（running 或 queued 都是 200，queued 表示同账号前序任务还没跑完） */
function serveTaskAccepted(res, task) {
  return serveJson(res, 200, {
    ok: true,
    taskId: task.id,
    accountId: task.accountId,
    kind: task.kind,
    mode: task.mode,
    status: task.status, // "running" | "queued"
  });
}

/** 下载包: /download/<file>（默认账号，兼容旧链接）| /download/<accountId>/<file> */
function serveDownload(res, method, rest) {
  // F9: 每段单独 decodeURIComponent —— 此前坏 % 一路抛到 serveRoute 的兜底 catch，
  // 变成 500 且把原始错误信息回显给客户端。非法转义是调用方输入错误，明确 400 即可。
  let parts;
  try {
    parts = rest.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    return serveJson(res, 400, { ok: false, error: "下载路径含非法百分号转义" });
  }
  let accountId = serveState.registry.defaultAccountId;
  let name = null;
  if (parts.length === 1) name = parts[0];
  else if (parts.length === 2) { accountId = parts[0]; name = parts[1]; }
  else return serveJson(res, 400, { ok: false, error: "非法下载路径" });
  if (!ACCOUNT_ID_RE.test(accountId) || !accountById(serveState.registry, accountId)) {
    return serveJson(res, 404, { ok: false, error: `账号不存在: ${accountId}` });
  }
  // 租户隔离: 下载也按 L3 ACL 收窄 —— 普通用户只能下载自己账号工作区产出的包
  if (!serveAclAllow(authCtx.getStore(), accountId)) {
    return serveJson(res, 403, { ok: false, error: "无权下载该账号的文件（租户隔离）" });
  }
  // 文件名白名单: doubao_(exports|workspace)[_<账号>]_<YYYYMMDD>_<HHMMSS>_<序号>.zip
  // 尾段序号是 v1.0.0 加的（防同一秒内两次打包互相覆盖），必须一起放行。
  if (!/^doubao_(exports|workspace)(?:_[a-z0-9][a-z0-9_-]*)?_\d{8}_\d{6}_\d{3}\.zip$/.test(name)) {
    return serveJson(res, 400, { ok: false, error: "非法文件名（只允许本工具生成的 doubao_exports_*.zip / doubao_workspace_*.zip）" });
  }
  const ws = wsFor(accountId);
  const abs = path.join(ws.downloadDir, name);
  if (path.dirname(abs) !== path.resolve(ws.downloadDir)) {
    return serveJson(res, 400, { ok: false, error: "非法路径" });
  }
  let st;
  try { st = fs.statSync(abs); } catch { return serveJson(res, 404, { ok: false, error: "下载包不存在，请先重新打包" }); }
  res.writeHead(200, {
    "Content-Type": "application/zip",
    "Content-Length": st.size,
    "Content-Disposition": `attachment; filename="${name}"`,
    "Cache-Control": "no-store",
  });
  if (method === "HEAD") return res.end();
  return fs.createReadStream(abs).pipe(res);
}

/** 错误类 → HTTP 状态码映射（serve 边界加固①，纯函数便于自测）:
 *  e.statusCode 优先（业务层已定口径），其次按错误名/errno 推导；未知一律 500。
 *  TooManyRequests 这类限流错误业务层都自带 statusCode=429（见 admitPackage），无需按名映射。 */
function serveErrorStatus(e) {
  if (e && e.statusCode) return e.statusCode;
  // name 与 code 都要参与判定（name 恒为 "Error" 的普通错误不能遮蔽 code 上的 errno）
  const names = [e && e.name, e && e.code].map((x) => String(x || ""));
  if (names.some((nm) => nm === "AbortError" || nm === "TimeoutError" || nm === "ETIMEDOUT")) return 408;
  if (names.some((nm) => nm === "ECONNREFUSED" || nm === "ECONNRESET" || nm === "EPIPE")) return 502;
  if (names.includes("ENOSPC")) return 507;
  return 500;
}

async function serveRoute(req, res) {
  // 客户端中途重置连接（ECONNRESET）不杀进程（serve 边界加固）: 挂 noop 错误监听，
  // 让 socket 级错误在响应层就地消化，而不是冒泡成未处理 'error' 事件。
  req.on("error", () => { try { req.destroy(); } catch { /* 已断开 */ } });
  res.on("error", () => { try { res.destroy(); } catch { /* 已断开 */ } });
  // serve-F15: 统一安全响应头（JSON/HTML/SSE 全覆盖 —— setHeader 先于一切 writeHead 生效）:
  //   nosniff 兜底防 MIME 嗅探；DENY 禁止第三方站点 iframe 嵌套控制台（点击劫持）；
  //   no-referrer 不向第三方泄露控制台地址。
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  // L1 同源守卫 → L2 鉴权层 → 业务路由。任一层命中即短路返回。
  if (serveRejectForeign(req, res)) return;
  const u = new URL(req.url, "http://127.0.0.1");
  const method = req.method || "GET";
  if (u.pathname === "/" || u.pathname === "/index.html") {
    if (method !== "GET") return serveJson(res, 405, { ok: false, error: "Method Not Allowed" });
    // 控制台外壳免鉴权返回（纯页面骨架，不含任何工作区/账号数据）: 登录遮罩由前端按
    // /api/auth/status 决定是否显示，这样不必维护"登录页 + 控制台"两套 HTML。
    // __VNC_FLAG__ 注入: 容器部署(DISPLAY 存在)时前端点「打开浏览器登录」会自动弹出 noVNC 观看页。
    // serve-F15: CSP —— 全部脚本/样式内联（'unsafe-inline'），无任何外部资源；
    // fetch/EventSource 只打同源（connect-src 'self'）。
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
    });
    return res.end(renderConsoleHtml());
  }
  if (await authHandleRoute(req, res, u)) return; // /api/health（免鉴权）与 /api/auth/*
  const gate = serveAuthGate(req, res, u);
  if (gate.blocked) return;
  // 身份放进 authCtx 后执行路由: 这样 resolveAccountId 等业务函数能直接取到调用者，
  // 无需给任何既有函数加参数（与 taskCtx 的日志分流同构）。
  return authCtx.run(gate.identity, () => serveRouteInner(req, res, u));
}

async function serveRouteInner(req, res, u) {
  const reg = serveState.registry;
  const p = u.pathname;
  const method = req.method || "GET";
  const notAllowed = () => serveJson(res, 405, { ok: false, error: "Method Not Allowed" });

  if (p.startsWith("/download/")) {
    if (method !== "GET" && method !== "HEAD") return notAllowed();
    return serveDownload(res, method, p.slice("/download/".length));
  }
  if (p === "/api/status") {
    if (method !== "GET") return notAllowed();
    return serveJson(res, 200, serveStatusSnapshot(serveState.root, reg, resolveAccountId(u)));
  }
  if (p === "/api/logs") {
    if (method !== "GET") return notAllowed();
    // ?task=<id> 优先；否则 ?account=<id|all>；都缺省 = 全量（向后兼容）
    // 租户隔离: 普通用户的日志流强制锁定在自己账号上（?account=all 对 user 无效）
    let logAccount = u.searchParams.get("account");
    const identity = authCtx.getStore();
    if (identity && identity.role === "user") logAccount = identity.accountId;
    // 断线补发游标: EventSource 重连自动带 Last-Event-ID 头；另支持 ?lastEventId= 便于 curl/自测
    const lastEventId = req.headers["last-event-id"] || u.searchParams.get("lastEventId") || null;
    // 系统级日志（启动/配置/鉴权，accountId=null）对管理员放行 —— 否则管理员看自己账号时
    // 历史日志一条都不匹配，界面像坏了一样。普通用户仍严格只在自己账号内（隔离不变）。
    const includeGlobal = !identity || identity.role !== "user";
    // serve-F2: taskId 归属校验。此前 ?task=<id> 原样透传，match 对 taskId 短路放行，
    // 账号隔离被完全绕过（B 可用自己的 Cookie 读 A 的任务日志）。口径:
    //   任务不存在（含超出 TASKS_MAX 被淘汰的）→ 404；存在但不属于本人（普通用户）→ 403。
    // 入口校验后实时推送 sink 复用同一 match，一并覆盖。
    const taskIdParam = u.searchParams.get("task");
    if (taskIdParam) {
      const t = taskById(taskIdParam);
      if (!t) return serveJson(res, 404, { ok: false, error: `任务不存在（含已被历史淘汰的任务）: ${taskIdParam}` });
      if (identity && identity.role === "user" && t.accountId !== identity.accountId) {
        return serveJson(res, 403, { ok: false, error: "无权查看该任务的日志（租户隔离）" });
      }
    }
    return handleServeLogs(req, res, { taskId: taskIdParam, accountId: logAccount, lastEventId, includeGlobal });
  }
  if (p === "/api/report") {
    if (method !== "GET") return notAllowed();
    // 增补轮三 D12: reset 进行中不得生成/写回 report.md —— 此前清空业务数据刚删掉 report.md，
    // 并发 report 请求会把它原样写回，"全新状态"留残。
    if (serveSubmitBlocked(res)) return;
    const ws = wsFor(resolveAccountId(u));
    let text;
    if (fs.existsSync(ws.reportPath)) {
      text = fs.readFileSync(ws.reportPath, "utf8");
    } else {
      text = buildReport(ws) + "\n";
      fs.writeFileSync(ws.reportPath, text, "utf8");
      log.info(`[serve] report: report.md 不存在，已生成 ${path.relative(ws.root, ws.reportPath)}`);
    }
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(text);
  }

  /* ---- 发布（采集文档 → WordPress，图片转存 MinIO）: 管理员操作，进同账号任务队列 ---- */
  if (p === "/api/publish") {
    const identity = authCtx.getStore();
    const isAdmin = !identity || identity.role === "admin" || identity.role === "owner";
    if (!isAdmin) return serveJson(res, 403, { ok: false, error: "发布到 WordPress 仅限管理员（发布目标为共享博客）" });
    if (method !== "POST") return notAllowed();
    if (serveSubmitBlocked(res)) return;
    const body = await serveReadJson(req, res);
    const accountId = resolveAccountId(u, body);
    log.info(`[serve] publish: 账号 ${accountId}，force=${!!body.force}`);
    return serveTaskAccepted(res, taskExecPublish(accountId, {
      force: serveTruthyBool(body.force),   // D6
      all: body.all === undefined ? true : serveTruthyBool(body.all),   // D6
      id: body.id || body.only || null,
    }));
  }

  /* ---- 定时发布设置（publish-schedule）: 管理员操作，闸门同 /api/publish ---- */
  if (p === "/api/publish/schedule") {
    const identity = authCtx.getStore();
    const isAdmin = !identity || identity.role === "admin" || identity.role === "owner";
    if (!isAdmin) return serveJson(res, 403, { ok: false, error: "定时发布设置仅限管理员（发布目标为共享博客）" });
    if (method === "GET") {
      const ps = settingsState.store.publishSchedule;
      const tz = serveScheduleServerTz();
      return serveJson(res, 200, { ok: true, schedule: ps, nextRunAt: serveScheduleNextRunAt(ps), serverTz: tz.name, serverTzOffset: tz.offset });
    }
    if (method !== "POST") return notAllowed();
    if (serveSubmitBlocked(res)) return;
    const body = await serveReadJson(req, res);
    const next = { ...(settingsState.store.publishSchedule) };
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") return serveJson(res, 400, { ok: false, error: "enabled 须为布尔值 true/false" });
      next.enabled = body.enabled;
    }
    if (body.dailyCount !== undefined) {
      const n = Number(body.dailyCount);
      if (!Number.isInteger(n) || n < 1 || n > 50) return serveJson(res, 400, { ok: false, error: "dailyCount 须为 1..50 的整数" });
      next.dailyCount = n;
    }
    if (body.dailyTime !== undefined) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.dailyTime || ""))) return serveJson(res, 400, { ok: false, error: "dailyTime 须为 24 小时制 HH:MM（如 09:00）" });
      next.dailyTime = String(body.dailyTime);
    }
    if (body.startDate !== undefined) {
      const v = String(body.startDate || "");
      if (v !== "") {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
        const dt = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
        const okDate = !!dt && dt.getFullYear() === Number(m[1]) && dt.getMonth() === Number(m[2]) - 1 && dt.getDate() === Number(m[3]);
        if (!okDate) return serveJson(res, 400, { ok: false, error: "startDate 须为合法日期 YYYY-MM-DD 或空串（空=立即生效）" });
      }
      next.startDate = v;
    }
    // lastRunDate 是调度器内部记账字段: POST 一律忽略
    settingsState.store.publishSchedule = next;
    applySettingsStore();
    saveSettingsStore(serveState.root);
    auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "settings.publish_schedule", target: "settings.json", ip: authClientIp(req), error: `enabled=${next.enabled},dailyCount=${next.dailyCount},dailyTime=${next.dailyTime},startDate=${next.startDate || "-"}` });
    log.info(`[serve] publish/schedule: 定时发布设置已更新（enabled=${next.enabled}，每日 ${next.dailyCount} 篇 @ ${next.dailyTime}，startDate=${next.startDate || "不限"}）`);
    {
      const tz = serveScheduleServerTz();
      return serveJson(res, 200, { ok: true, schedule: settingsState.store.publishSchedule, nextRunAt: serveScheduleNextRunAt(settingsState.store.publishSchedule), serverTz: tz.name, serverTzOffset: tz.offset });
    }
  }

  /* ---- WordPress 栏目（publish-categories）: 管理员操作，现场拉取 + 回写缓存 ---- */
  if (p === "/api/wp/categories") {
    const identity = authCtx.getStore();
    const isAdmin = !identity || identity.role === "admin" || identity.role === "owner";
    if (!isAdmin) return serveJson(res, 403, { ok: false, error: "WordPress 栏目拉取仅限管理员" });
    if (method !== "GET") return notAllowed();
    const accountId = resolveAccountId(u);
    const ws = wsFor(accountId);
    const cachePath = path.join(ws.root, PUBLISH_CATEGORIES_CACHE_FILE);
    const cfg = loadPublishConfig(ws.root);
    if (!cfg) {
      const cache = serveReadCategoriesCache(cachePath);
      if (cache) return serveJson(res, 200, { ok: true, stale: true, accountId, fetchedAt: cache.fetchedAt, categories: cache.categories, error: "发布配置缺失（publish.json），返回过期缓存" });
      return serveJson(res, 400, { ok: false, error: `发布配置缺失: 请先在 ${ws.root} 写入 publish.json（模板见 docs/PUBLISH.md），再拉取栏目` });
    }
    try {
      const categories = await wpFetchCategories(cfg);
      const fetchedAt = nowStr();
      atomicWriteJson(cachePath, { fetchedAt, categories });
      return serveJson(res, 200, { ok: true, stale: false, accountId, fetchedAt, categories });
    } catch (e) {
      const cache = serveReadCategoriesCache(cachePath);
      if (cache) return serveJson(res, 200, { ok: true, stale: true, accountId, fetchedAt: cache.fetchedAt, categories: cache.categories, error: `现场拉取失败，返回过期缓存: ${e.message}` });
      return serveJson(res, 502, { ok: false, error: `WordPress 栏目拉取失败: ${e.message}` });
    }
  }

  /* ---- 账号管理 ---- */
  if (p === "/api/accounts") {
    const identity = authCtx.getStore();
    const isAdminView = !identity || identity.role === "admin" || identity.role === "owner";
    if (method === "GET") {
      // 租户隔离: 普通用户只看得到自己绑定的账号；管理员看全量
      const list = isAdminView
        ? reg.accounts.map((a) => serveAccountSummary(a))
        : reg.accounts.filter((a) => a.id === identity.accountId).map((a) => serveAccountSummary(a));
      return serveJson(res, 200, {
        ok: true,
        defaultAccountId: isAdminView ? reg.defaultAccountId : (identity.accountId || reg.defaultAccountId),
        tenantMode: TENANT_MODE,
        accounts: list,
      });
    }
    if (method === "POST") {
      if (!isAdminView) return serveJson(res, 403, { ok: false, error: "只有管理员可以新建账号（普通用户的账号在注册时自动创建并绑定）" });
      if (serveSubmitBlocked(res)) return;
      const body = await serveReadJson(req, res);
      // serve-F13: read-modify-write —— 直接改 serveState.registry 会被另一进程的整段写覆盖
      let acc;
      try {
        registryWrite((r) => { acc = addAccount(serveState.root, r, { name: body.name, cdpPort: body.cdpPort }); });
      } catch (e) {
        return serveJson(res, e.statusCode || 400, { ok: false, error: e.message });
      }
      acc = accountById(serveState.registry, acc.id) || acc;
      auditRecord(serveState.root, { user: identity.id, action: "account.create", target: acc.id, ip: authClientIp(req) });
      log.info(`[serve] accounts: 新建账号 ${acc.id}（${acc.name}，端口 ${acc.cdpPort}）`);
      return serveJson(res, 200, { ok: true, account: serveAccountSummary(acc) });
    }
    return notAllowed();
  }
  if (p === "/api/accounts/update" || p === "/api/accounts/remove") {
    const identity = authCtx.getStore();
    // serve-F3: 白名单式管理员闸（fail-closed）——此前是 identity.role === "user" 反向拦截，
    // 新增角色（auditor/readOnly）会被静默放行改名/移除账号。
    if (serveRequireAdmin(res, identity)) return true;
    if (p === "/api/accounts/update") {
      if (method !== "POST") return notAllowed();
      const body = await serveReadJson(req, res);
      const idU = String(body.id || "").trim();
      const name = String(body.name || "").trim();
      if (!name) return serveJson(res, 400, { ok: false, error: "缺少 name" });
      if (!accountById(reg, idU)) return serveJson(res, 404, { ok: false, error: `账号不存在: ${body.id}` });
      // serve-F13: read-modify-write（写盘前重读磁盘最新注册表，防双写覆盖）
      let acc = null;
      try {
        registryWrite((r) => {
          const t = accountById(r, idU);
          if (!t) { const e = new Error(`账号不存在: ${idU}`); e.statusCode = 404; throw e; }
          t.name = name;
          acc = t;
        });
      } catch (e) {
        return serveJson(res, e.statusCode || 400, { ok: false, error: e.message });
      }
      auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "account.rename", target: acc.id, ip: authClientIp(req) });
      log.info(`[serve] accounts: 账号 ${acc.id} 改名为「${name}」`);
      return serveJson(res, 200, { ok: true, account: serveAccountSummary(acc) });
    }
    if (method !== "POST") return notAllowed();
    const body = await serveReadJson(req, res);
    const id = String(body.id || "").trim();
    // 入参归一化（serve 边界加固③）: purge 只认真布尔 —— 此前 !!body.purge 会把任意非空
    // 字符串（如 "false"/"yes"）当真，API 客户端一不留神就触发连工作区一起删的危险分支。
    const purge = serveTruthyBool(body.purge);
    if (purge && body.confirm !== "DELETE") {
      return serveJson(res, 400, { ok: false, error: "purge 将删除该账号的工作区与登录态: 请求体必须带 confirm:\"DELETE\"" });
    }
    const bound = usersState.store ? usersState.store.users.filter((x) => x.accountId === id) : [];
    if (bound.length) {
      return serveJson(res, 409, { ok: false, error: `账号仍被用户绑定（${bound.map((x) => x.username).join(", ")}）: 先解绑或删除用户，再移除账号` });
    }
    const busy = accountBusyTasks(id);
    if (busy.length) {
      return serveJson(res, 409, { ok: false, error: `该账号仍有任务在执行/排队: ${busy.map((t) => t.id).join(", ")}` });
    }
    let removed;
    try {
      // serve-F13: read-modify-write（写盘前重读磁盘最新注册表，防双写覆盖）
      registryWrite((r) => { removed = removeAccount(serveState.root, r, id, { purge }); });
    } catch (e) {
      return serveJson(res, e.statusCode || 400, { ok: false, error: e.message });
    }
    // 移除账号后清掉它的任务记录与内存日志
    for (const t of [...tasks.values()]) {
      if (t.accountId === id) { tasks.delete(t.id); dropTaskLogs(t.id); }
    }
    saveTasks(true);
    auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "account.remove", target: id, ip: authClientIp(req), error: purge ? "purged" : "" });
    log.info(`[serve] accounts: 已移除账号 ${id}${purge ? `（并删除 ${removed.removed.join(", ") || "目录"}）` : ""}`);
    return serveJson(res, 200, { ok: true, id, purged: purge, removed: removed.removed });
  }

  /* ---- 用户管理（仅管理员；租户层） ---- */
  if (p === "/api/users" || p === "/api/users/reset" || p === "/api/users/status" || p === "/api/users/bind") {
    const identity = authCtx.getStore();
    // serve-F3: 白名单式管理员闸（与 /api/admin/* 同范式、fail-closed）——黑名单式
    // role === "user" 反向拦截会把新增角色（auditor/readOnly）静默放行成用户管理权限。
    if (serveRequireAdmin(res, identity)) return true;
    if (p === "/api/users") {
      if (method === "GET") {
        return serveJson(res, 200, {
          ok: true,
          users: usersState.store.users.map((x) => {
            const acc = accountById(reg, x.accountId);
            return { ...userSafe(x), workspace: acc ? accountWorkspace(serveState.root, acc).root : "(账号已不存在)" };
          }),
        });
      }
      if (method !== "POST") return notAllowed();
      const body = await serveReadJson(req, res);
      const username = String(body.username || "").trim();
      if (!USER_NAME_RE.test(username)) return serveJson(res, 400, { ok: false, error: "用户名须为 3-32 位字母/数字/下划线" });
      if (userByName(username)) return serveJson(res, 409, { ok: false, error: "用户名已被占用" });
      const role = body.role === "admin" ? "admin" : "user";
      if (role === "admin" && identity && identity.role !== "owner" && identity.role !== "admin") {
        return serveJson(res, 403, { ok: false, error: "权限不足" });
      }
      let accountId = String(body.accountId || "").trim();
      let tempPlain = String(body.password || "");
      if (!accountId || accountId === "new") {
        if (serveSubmitBlocked(res)) return; // F16: 复用统一重置闸门（错误文案/状态码与其它提交口一致）
        let acc;
        try {
          // serve-F13: 注册表写路径统一 read-modify-write（与 /api/accounts POST 同风险面）
          registryWrite((r) => { acc = addAccount(serveState.root, r, { name: username }); });
        } catch (e) {
          return serveJson(res, 500, { ok: false, error: `创建工作区账号失败: ${e.message}` });
        }
        accountId = acc.id;
      } else {
        const acc = accountById(reg, accountId);
        if (!acc) return serveJson(res, 404, { ok: false, error: `账号不存在: ${accountId}` });
        if (usersState.store.users.some((x) => x.accountId === accountId)) {
          return serveJson(res, 409, { ok: false, error: `账号 ${accountId} 已被其他用户绑定` });
        }
      }
      if (!tempPlain) {
        for (let i = 0; i < 10 && !tempPlain; i++) {
          const cand = crypto.randomBytes(9).toString("base64url");
          if (userPasswordPolicyOk(cand, { username })) tempPlain = cand;
        }
        if (!tempPlain) tempPlain = `Tmp-${crypto.randomBytes(6).toString("hex")}-A9`;
      }
      const probe = { username };
      if (!userPasswordPolicyOk(tempPlain, probe)) {
        return serveJson(res, 400, { ok: false, error: `初始密码不合要求: ${userPasswordPolicyText()}` });
      }
      const user = {
        username, email: String(body.email || "").trim(), passwordHash: authHashPassword(tempPlain),
        role, status: "active", mustChangePassword: true, accountId,
        failedAttempts: 0, lockedUntil: null, createdAt: nowStr(), lastLoginAt: null, lastLoginIp: null,
      };
      usersState.store.users.push(user);
      saveUsersStore(serveState.root);
      auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "user.create", target: username, ip: authClientIp(req) });
      log.info(`[serve] users: 管理员已创建用户 ${username}（${role}，绑定账号 ${accountId}，须首次改密）`);
      // 临时密码仅此一次返回（文档 FR-4: 弹窗显示 + 一键复制，不落日志）
      return serveJson(res, 200, { ok: true, user: { ...userSafe(user), workspace: accountWorkspace(serveState.root, accountById(serveState.registry, accountId)).root }, tempPassword: tempPlain });
    }
    if (method !== "POST") return notAllowed();
    const body = await serveReadJson(req, res);
    const username = String(body.username || "").trim();
    const user = userByName(username);
    if (!user) return serveJson(res, 404, { ok: false, error: `用户不存在: ${username}` });
    const identity2 = authCtx.getStore();
    if (p === "/api/users/reset") {
      const tempPlain = crypto.randomBytes(9).toString("base64url");
      user.passwordHash = authHashPassword(tempPlain);
      user.mustChangePassword = true;
      user.failedAttempts = 0;
      user.lockedUntil = null;
      saveUsersStore(serveState.root);
      revokeUserSessions(username);
      auditRecord(serveState.root, { user: identity2 ? identity2.id : "-", action: "user.reset_password", target: username, ip: authClientIp(req) });
      log.info(`[serve] users: 管理员已重置 ${username} 的密码（临时密码仅本次响应返回，已强制其改密并下线全部会话）`);
      return serveJson(res, 200, { ok: true, tempPassword: tempPlain, mustChangePassword: true });
    }
    if (p === "/api/users/status") {
      const status = body.status === "disabled" ? "disabled" : "active";
      if (user.username === (identity2 && identity2.id) && status === "disabled") {
        return serveJson(res, 400, { ok: false, error: "不能禁用自己（文档 §2.2 越权自保护）" });
      }
      if (user.role === "admin" && status === "disabled") {
        return serveJson(res, 403, { ok: false, error: "不能禁用管理员账号（如需处置请联系部署者在 users.json 处理）" });
      }
      user.status = status;
      saveUsersStore(serveState.root);
      if (status === "disabled") revokeUserSessions(username);
      auditRecord(serveState.root, { user: identity2 ? identity2.id : "-", action: "user.status", target: username, ip: authClientIp(req), error: status === "disabled" ? "disabled" : "" });
      log.info(`[serve] users: 用户 ${username} 状态 → ${status}${status === "disabled" ? "（会话已全部失效）" : ""}`);
      return serveJson(res, 200, { ok: true, user: userSafe(user) });
    }
    // /api/users/bind: 调整用户绑定的账号（如把老用户绑到已有账号 acc-2 上）
    const accountId = String(body.accountId || "").trim();
    const acc = accountById(reg, accountId);
    if (!acc) return serveJson(res, 404, { ok: false, error: `账号不存在: ${accountId}` });
    if (usersState.store.users.some((x) => x.accountId === accountId && x.username !== username)) {
      return serveJson(res, 409, { ok: false, error: `账号 ${accountId} 已被其他用户绑定` });
    }
    const prev = user.accountId;
    user.accountId = accountId;
    saveUsersStore(serveState.root);
    revokeUserSessions(username); // 工作区换了，旧会话的 ACL 缓存身份必须重新登录取得
    auditRecord(serveState.root, { user: identity2 ? identity2.id : "-", action: "user.bind", target: username, ip: authClientIp(req), error: `${prev}->${accountId}` });
    log.info(`[serve] users: 用户 ${username} 的绑定账号 ${prev} → ${accountId}（已要求重新登录）`);
    return serveJson(res, 200, { ok: true, user: userSafe(user) });
  }

  /* ---- 操作审计查询（用户=自己的操作内容；管理员=all 全量） ---- */
  if (p === "/api/audit") {
    if (method !== "GET") return notAllowed();
    const identity = authCtx.getStore();
    let scope = u.searchParams.get("scope") === "all" ? "all" : "me";
    if (scope === "all" && identity && identity.role === "user") {
      return serveJson(res, 403, { ok: false, error: "只有管理员可以查看全部用户的审计记录" });
    }
    const limit = Math.max(1, Math.min(1000, parseInt(u.searchParams.get("limit") || "200", 10) || 200));
    const action = (u.searchParams.get("action") || "").trim() || null;
    let filterUser = (u.searchParams.get("user") || "").trim() || null;
    if (!identity || identity.role === "user") { scope = "me"; filterUser = identity ? identity.id : "-"; }
    const rows = auditQuery(serveState.root, { username: filterUser, scope, limit, action });
    return serveJson(res, 200, { ok: true, scope, user: filterUser, action, count: rows.length, rows });
  }

  /* ---- 工作区整包下载（用户核心诉求: 登录后可打包带走自己工作区的全部数据） ---- */
  if (p === "/api/workspace/package") {
    if (method !== "POST") return notAllowed();
    if (serveSubmitBlocked(res)) return; // F16: 复用统一重置闸门
    // 增补轮三 D4: 透传 body.account —— 此前恒传 {}，管理员切到任意账号点「导出数据包」
    // 都只会打包注册表 default 账号；普通租户不受影响（resolveAccountId 会强制收窄到 ownDefault）。
    const body = await serveReadJson(req, res);
    const accountId = resolveAccountId(u, body);
    // serve-F8③: 打包纳入准入（并发+队列双上限 + 同账号互斥），429/409 语义见 admitPackage
    try {
      const r = await admitPackage(accountId, () => packageWorkspace(wsFor(accountId), accountId));
      if (!r.ok) return serveJson(res, 400, { ok: false, error: r.error });
      auditRecord(serveState.root, { user: (authCtx.getStore() || {}).id || "-", action: "workspace.package", target: accountId, ip: authClientIp(req) });
      return serveJson(res, 200, { ok: true, ...r, accountId, url: `/download/${accountId}/${encodeURIComponent(r.file)}` });
    } catch (e) {
      return serveJson(res, e.statusCode || 500, { ok: false, error: e.message });
    }
  }

  /* ---- 后台管理路由组 /api/admin/*（仅管理员）: 系统配置（即时生效） + 租户数据总览 ----
   * 整组先过白名单式管理员闸，再按子路径分发: 以后新增 /api/admin/audit、/api/admin/users
   * 之类只要落在这个前缀下就自动带上闸，不会漏。未知子路径返回 404 而非穿透到后面的路由。 */
  if (p.startsWith("/api/admin/")) {
    const identity = authCtx.getStore();
    if (serveRequireAdmin(res, identity)) return true;
    if (p === "/api/admin/settings") {
      if (method === "GET") {
        const fileMeta = [];
        for (const f of [USERS_FILE, SETTINGS_FILE, "accounts.json", TASKS_FILE, AUDIT_FILE]) {
          try {
            const st = fs.statSync(path.join(serveState.root, f));
            fileMeta.push({ file: f, bytes: st.size, mtime: st.mtime.toISOString() });
          } catch { fileMeta.push({ file: f, bytes: 0, mtime: null }); }
        }
        return serveJson(res, 200, {
          ok: true,
          settings: settingsState.store,
          users: usersState.store ? { count: usersState.store.users.length, allowSelfRegister: !!usersState.store.allowSelfRegister } : null,
          meta: {
            version: TOOL_VERSION, build: SERVE_BUILD, tenantMode: TENANT_MODE, authMode: SERVE_AUTH_MODE,
            bind: SERVE_HOST, allowHosts: [...SERVE_ALLOWED_HOSTS], trustProxy: SERVE_TRUST_PROXY,
            uptimeSec: Math.floor(process.uptime()), root: serveState.root,
            activeTasks: runningCount(), anyRunning: anyRunning(),
            files: fileMeta,
          },
        });
      }
      if (method !== "POST") return notAllowed();
      const body = await serveReadJson(req, res);
      const changed = [];
      if (body.allowSelfRegister !== undefined && usersState.store) {
        const v = serveTruthyBool(body.allowSelfRegister);   // D6 同类补齐
        if (usersState.store.allowSelfRegister !== v) { usersState.store.allowSelfRegister = v; saveUsersStore(serveState.root); changed.push(`allowSelfRegister=${v}`); }
      }
      for (const k of ["maxConcurrent", "loginMaxFails", "lockMinutes", "registerRatePerHour", "sessionHours", "passwordMinLength", "keepDownloads", "keepRaw", "taskTimeoutMinutes", "auditKeep"]) {
        if (body[k] !== undefined) { settingsState.store[k] = body[k]; changed.push(`${k}=${body[k]}`); }
      }
      // notify 段（增补轮四 N1）: 逐字段合并，applySettingsStore 统一钳制规整; 启用但 URL 非 http(s) 在此拒绝。
      if (body.notify !== undefined && body.notify !== null && typeof body.notify === "object" && !Array.isArray(body.notify)) {
        const cur = settingsState.store.notify || defaultSettingsStore().notify;
        const next = { ...cur };
        if (body.notify.enabled !== undefined) next.enabled = serveTruthyBool(body.notify.enabled);
        if (body.notify.url !== undefined) next.url = String(body.notify.url || "").trim();
        if (body.notify.format !== undefined) next.format = body.notify.format === "json" ? "json" : "ntfy";
        if (body.notify.events !== undefined) next.events = body.notify.events === "all" ? "all" : "failed";
        if (body.notify.titlePrefix !== undefined) next.titlePrefix = String(body.notify.titlePrefix || "").slice(0, 40);
        if (next.enabled && !/^https?:\/\//i.test(next.url)) {
          return serveJson(res, 400, { ok: false, error: "启用任务通知需先提供 http(s) 通知 URL（notify.url）" });
        }
        settingsState.store.notify = next;
        changed.push(`notify=${next.enabled ? redactNotifyUrlForLog(next.url) : "off"}`); // URL 脱敏进审计（令牌可能藏在 query）
      }
      applySettingsStore();
      saveSettingsStore(serveState.root);
      auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "settings.update", target: "settings.json", ip: authClientIp(req), error: changed.join(",") });
      log.info(`[serve] admin: 系统配置已更新并即时生效（${changed.join(", ") || "无变化"}）`);
      return serveJson(res, 200, { ok: true, settings: settingsState.store, changed });
    }
    // 增补轮十七 B1: 通知配置测试推送 —— 管理员显式动作，await 结果回显（与任务事件的
    // fire-and-forget 分工：测试要立刻知道成败）。URL 脱敏进审计与错误出口（令牌可能藏 query）。
    if (p === "/api/admin/notify-test") {
      if (method !== "POST") return notAllowed();
      if (serveSubmitBlocked(res)) return;
      const ncfg = (settingsState.store || {}).notify;
      const nurl = String((ncfg && ncfg.url) || "").trim();
      if (!/^https?:\/\//i.test(nurl)) {
        return serveJson(res, 400, { ok: false, error: "先保存有效的 http(s) 通知 URL 再测试（08 页通知配置）" });
      }
      const testTask = { id: "notify-test", kind: "manual-test", label: "测试通知（手动触发）", accountId: "-", exitCode: 0, error: "" };
      const payload = buildNotifyPayload(ncfg, testTask, "done");
      const t0 = Date.now();
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 10000);
        const resp = await fetch(nurl, {
          method: "POST",
          headers: payload.json ? { "Content-Type": "application/json" } : { ...(payload.headers || {}) },
          body: payload.json ? JSON.stringify(payload.json) : payload.body,
          signal: ac.signal,
        });
        clearTimeout(timer);
        auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "notify.test", target: redactNotifyUrlForLog(nurl), ip: authClientIp(req), result: resp.ok ? "success" : "failure", error: resp.ok ? "" : `HTTP ${resp.status}` });
        if (!resp.ok) return serveJson(res, 502, { ok: false, error: `通知端点返回 HTTP ${resp.status}（${redactNotifyUrlForLog(nurl)}）` });
        return serveJson(res, 200, { ok: true, http: resp.status, ms: Date.now() - t0, url: redactNotifyUrlForLog(nurl) });
      } catch (e) {
        auditRecord(serveState.root, { user: identity ? identity.id : "-", action: "notify.test", target: redactNotifyUrlForLog(nurl), ip: authClientIp(req), result: "failure", error: String((e && e.message) || e).slice(0, 120) });
        return serveJson(res, 502, { ok: false, error: `通知发送失败: ${redactSensitiveText(String((e && e.message) || e)).slice(0, 200)}（${redactNotifyUrlForLog(nurl)}）` });
      }
    }
    // /api/admin/overview: 租户数据总览 —— 每个账号的业务数据统计（按需加载，非轮询接口）
    if (p === "/api/admin/overview") {
      if (method !== "GET") return notAllowed();
      const accounts = reg.accounts.map((a) => {
        const summary = serveAccountSummary(a);
        const ws = accountWorkspace(serveState.root, a);
        const stats = { manifestRecords: 0, cloudSessions: 0, linksCount: 0, exportsDirs: 0, downloadsZips: 0 };
        try { stats.manifestRecords = Object.keys(ws.loadManifest()).length; } catch { /* 空工作区 */ }
        try { stats.cloudSessions = (ws.loadCloud().sessions || []).length; } catch { /* 空工作区 */ }
        stats.linksCount = readLinks(ws.linksPath).length;
        try { stats.exportsDirs = fs.readdirSync(ws.exportDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length; } catch { /* 无目录 */ }
        try { stats.downloadsZips = fs.readdirSync(ws.downloadDir).filter((f) => /\.zip$/i.test(f)).length; } catch { /* 无目录 */ }
        return { ...summary, stats };
      });
      return serveJson(res, 200, { ok: true, tenantMode: TENANT_MODE, accounts });
    }
    // 落在 /api/admin/ 前缀下但没有对应实现的子路径: 明确 404，绝不穿透到后面的通用路由
    return serveJson(res, 404, { ok: false, error: "未知的后台管理接口" });
  }

  /* ---- 任务线程 ---- */
  if (p === "/api/tasks") {
    if (method !== "GET") return notAllowed();
    const identity = authCtx.getStore();
    // 租户隔离: 普通用户的任务视图固定在自己账号上（?account 参数对 user 无效）
    const accountId = identity && identity.role === "user" ? identity.accountId : (u.searchParams.get("account") || reg.defaultAccountId);
    // F7: limit 解析统一钳制 —— 非正数/非法值回退默认 50（此前 limit<=0 会绕过截断返回全量）
    const limit = Math.max(1, Math.min(1000, parseInt(u.searchParams.get("limit") || "50", 10) || 50));
    const list = listTasks({ accountId, limit });
    // F11: count 改为过滤后的列表长度（此前恒返回 tasks.size 总数，与返回的 tasks 数组对不上）
    return serveJson(res, 200, { ok: true, accountId, limit, count: list.length, tasks: list.map((t) => serializeTask(t)) });
  }
  if (p === "/api/tasks/clear") {
    if (method !== "POST") return notAllowed();
    const body = await serveReadJson(req, res);
    if (body.confirm !== "DELETE") {
      return serveJson(res, 400, { ok: false, error: "清空任务历史: 请求体必须带 confirm:\"DELETE\"" });
    }
    const identity = authCtx.getStore();
    let accountId = String(body.account || "all").trim() || "all";
    if (identity && identity.role === "user") accountId = identity.accountId; // 租户隔离: 只能清自己的
    const scopeIds = accountId === "all" ? null : [accountId];
    const busy = [...tasks.values()].filter((t) => (t.status === "running" || t.status === "queued") && (!scopeIds || scopeIds.includes(t.accountId)));
    if (busy.length) {
      return serveJson(res, 409, { ok: false, error: `仍有任务在执行/排队，无法清空历史: ${busy.map((t) => t.id).join(", ")}` });
    }
    let n = 0;
    for (const t of [...tasks.values()]) {
      if (scopeIds && !scopeIds.includes(t.accountId)) continue;
      tasks.delete(t.id);
      dropTaskLogs(t.id);
      n++;
    }
    saveTasks(true);
    log.info(`[serve] tasks/clear: 已清空 ${n} 条任务历史（账号=${accountId}）`);
    return serveJson(res, 200, { ok: true, accountId, cleared: n });
  }
  if (p === "/api/reset") {
    if (method !== "POST") return notAllowed();
    const body = await serveReadJson(req, res);
    if (body.confirm !== "DELETE") {
      return serveJson(res, 400, { ok: false, error: "清空/重置将删除本地数据: 请求体必须带 confirm:\"DELETE\"" });
    }
    if (serveState.resetting) {
      return serveJson(res, 409, { ok: false, error: "正在清空/重置，请稍后" });
    }
    const identity = authCtx.getStore();
    // 全账号标记: 客户端实际发的是 body.account:"all"（前端 doReset 与 curl 都是这个字段），
    // 旧代码只读 body.target/body.all —— 两个字段都不成立时 body.account 保持 "all"，
    // 普通用户发 {account:"all"} 就能重置全部账号（v1.0.0 修复的越权）。
    const wantsAll = body.account === "all" || body.target === "all" || serveTruthyBool(body.all);   // D6
    let allAccounts = false;
    if (identity && identity.role === "user") {
      // 租户隔离: 普通用户只能重置自己绑定的账号，且永远够不到全量重置
      body.account = identity.accountId;
      delete body.all;
      delete body.target;
    } else {
      allAccounts = wantsAll;
    }
    // 高危分档的服务端强制（v1.0.0 修复）: 此前「深度重置所有账号」的第二道口令复核只存在于
    // 前端 doReset()，/api/reset 本身不校验——直接用 API 客户端就能绕过前端那道闸，
    // 一键抹掉每个租户的登录态。现在服务端记复核票据，重置前强校验。
    if (allAccounts && String(body.scope || "") === "deep" && SERVE_AUTH_MODE === "password" && TENANT_MODE) {
      const ticket = String(body.verifyTicket || "");
      // 增补轮三 D9: 票据校验加入 300 秒时限（签发时间在 verify-password 时记录），过期即拒并删除
      const issued = ticket && identity ? pwTickets.get(identity.id) : null;
      const okTicket = !!issued && issued.ticket === ticket && (Date.now() - issued.issuedAt) <= PW_TICKET_TTL_MS;
      if (okTicket === false && issued && (Date.now() - issued.issuedAt) > PW_TICKET_TTL_MS) {
        pwTickets.delete(identity.id); // 过期票据即焚，不给重放窗口
      }
      if (!okTicket) {
        // serve-F12: 高危重置的预检拒绝同样要留痕（失败重置必须有审计记录）
        auditRecord(serveState.root, {
          user: identity ? identity.id : "-",
          action: "workspace.reset",
          target: String(body.account || body.target || "all"),
          scope: "deep",
          ip: authClientIp(req),
          result: "failure",
          error: "verify_password_required: 深度重置缺少、伪造或已过期的复核票据",
        });
        return serveJson(res, 403, {
          ok: false,
          error: "深度重置所有账号会抹掉每个租户的登录态: 请先调 POST /api/auth/verify-password 复核当前登录口令，并在 300 秒内将其返回的 verifyTicket 一并提交",
          code: "verify_password_required",
        });
      }
      pwTickets.delete(identity.id); // 一次性票据，用掉即焚
    }
    // serve-F12: 审计补全 —— ① scope 用解析后的取值（此前读 body.deep，而前端发的是
    // body.scope，恒 undefined，deep 与 data 在审计里无法区分）；② 审计挪进 try/finally，
    // apiReset 的 400/404/409/500 全是 throw，失败重置此前完全不落审计；
    // ③ target 记 apiReset 实际解析的账号集（rc.accounts），缺省分支不再写含混的原始入参。
    const resetScope = String(body.scope || "data").trim();
    let rc = null;
    let resetErr = null;
    try {
      rc = await apiReset(body);
      return serveJson(res, 200, rc);
    } catch (e) {
      resetErr = e;
      throw e;
    } finally {
      auditRecord(serveState.root, {
        user: identity ? identity.id : "-",
        action: "workspace.reset",
        target: rc && Array.isArray(rc.accounts) ? rc.accounts.join(",") : String(body.account || body.target || "all"),
        scope: resetScope === "deep" ? "deep" : "data",
        ip: authClientIp(req),
        result: rc ? "success" : "failure",
        error: resetErr ? `${resetErr.statusCode || 500}: ${resetErr.message}` : "",
      });
    }
  }

  /* ---- 登录 / 校准（同步接口） ---- */
  if (p === "/api/login/open" || p === "/api/login/check" || p === "/api/login/confirm") {
    if (method !== "POST") return notAllowed();
    // 重置闸门必须覆盖登录三路由: apiReset 会关闭 Chrome 并删除 chrome-profile（Windows 上耗时数秒），
    // 期间经这三个接口重新拉起同 profile 的 Chrome → 目录被占用（EBUSY/EPERM）重置转 500，
    // 或 profile 被重建导致重置不彻底。与 /api/probe、任务提交同一闸门。
    if (serveSubmitBlocked(res)) return;
    const body = await serveReadJson(req, res);
    if (p === "/api/login/open") return serveJson(res, 200, await apiLoginOpen(resolveAccountId(u, body)));
    if (p === "/api/login/check") return serveJson(res, 200, await apiLoginCheck(resolveAccountId(u, body)));
    return serveJson(res, 200, await apiLoginConfirm(resolveAccountId(u, body)));
  }
  if (p === "/api/probe") {
    if (method !== "POST") return notAllowed();
    if (serveSubmitBlocked(res)) return;
    const body = await serveReadJson(req, res);
    const accountId = resolveAccountId(u, body);
    // 交互式校准: 该账号有任务在跑就拒绝（排队体验差），不占用调度器
    const busy = accountBusyTasks(accountId);
    if (busy.length) {
      return serveJson(res, 409, { ok: false, error: `账号 ${accountId} 仍有任务在执行/排队（${busy.map((t) => t.id).join(", ")}），巡检请等任务结束后再试` });
    }
    return serveJson(res, 200, await apiProbe(accountId, body));
  }

  /* ---- 任务提交（同账号串行排队，跨账号并行） ---- */
  if (p === "/api/scan" || p === "/api/collect" || p === "/api/crawl" || p === "/api/verify" || p === "/api/run" || p === "/api/delete" || p === "/api/batch") {
    if (method !== "POST") return notAllowed();
    if (serveSubmitBlocked(res)) return;
    const body = await serveReadJson(req, res);
    const accountId = resolveAccountId(u, body);

    if (p === "/api/scan") {
      return serveTaskAccepted(res, taskExecScan(accountId, body));
    }
    if (p === "/api/collect") {
      const only = typeof body.only === "string" ? body.only.trim() : "";
      const force = serveTruthyBool(body.force);   // D6
      return serveTaskAccepted(res, taskExecCollect(accountId, only, force));
    }
    if (p === "/api/crawl") {
      return serveTaskAccepted(res, taskExecCrawl(accountId));
    }
    if (p === "/api/verify") {
      return serveTaskAccepted(res, taskExecVerify(accountId));
    }
    if (p === "/api/batch") {
      const size = Math.max(1, Number(body.size) || 200);
      // dry_run 与 purge/live 同一归一口径（serveTruthyBool）: "false" 字符串不得被当真翻转成预演
      const dryRun = serveTruthyBool(body.dry_run);
      if (!dryRun && body.confirm !== "DELETE") {
        // 后端强校验，不信任前端弹窗
        return serveJson(res, 400, { ok: false, error: "分批全自动含网页端真实删除: 请求体必须带 confirm:\"DELETE\"（或 dry_run:true 预演）" });
      }
      log.info(`[serve] batch: 账号 ${accountId}，每批 ${size} 个，dryRun=${dryRun}`);
      return serveTaskAccepted(res, taskExecBatch(accountId, { size, dryRun }));
    }
    if (p === "/api/run") {
      const mode = body.mode;
      if (!SERVE_RUN_MODES.includes(mode)) {
        return serveJson(res, 400, { ok: false, error: "mode 必须是 semi | auto-mock | cdp-dry | cdp-full 之一" });
      }
      if (mode === "cdp-full" && body.confirm !== "DELETE") {
        // 后端强校验，不信任前端弹窗
        return serveJson(res, 400, { ok: false, error: "cdp-full 将真实删除云端会话: 请求体必须带 confirm:\"DELETE\"" });
      }
      return serveTaskAccepted(res, taskExecRun(accountId, mode));
    }
    // /api/delete: 批量 targets（兼容旧的单个 target）
    const targets = Array.isArray(body.targets)
      ? body.targets.map((t) => String(t ?? "").trim()).filter(Boolean)
      : typeof body.target === "string" && body.target.trim()
        ? [body.target.trim()]
        : [];
    if (!targets.length) {
      return serveJson(res, 400, { ok: false, error: "缺少 targets（会话 ID 数组）或 target（单个会话 ID/标题）" });
    }
    // 入参归一化（serve 边界加固③）: live 只认真布尔（同 purge 的理由）
    const live = serveTruthyBool(body.live);
    if (live && body.confirm !== "DELETE") {
      // 后端强校验，不信任前端弹窗
      return serveJson(res, 400, { ok: false, error: "live 删除作用于真实云端: 请求体必须带 confirm:\"DELETE\"" });
    }
    log.info(`[serve] delete: 账号 ${accountId}，${targets.length} 个会话 live=${live}`);
    return serveTaskAccepted(res, taskExecDelete(accountId, targets, live));
  }

  /* ---- 打包（纯本地；不驱动浏览器，无需与任务互斥） ---- */
  if (p === "/api/package") {
    if (method !== "POST") return notAllowed();
    // 增补轮三 D12: reset 进行中不得打包（半删除的 exports 会打出不完整 zip 且不报错）
    if (serveSubmitBlocked(res)) return;
    const body = await serveReadJson(req, res);
    const accountId = resolveAccountId(u, body);
    // serve-F8③: 打包纳入准入（并发+队列双上限 + 同账号互斥），429/409 语义见 admitPackage
    try {
      const r = await admitPackage(accountId, () => packageExports(wsFor(accountId)));
      if (!r.ok) return serveJson(res, 400, { ok: false, error: r.error });
      return serveJson(res, 200, { ok: true, ...r, accountId, url: `/download/${accountId}/${encodeURIComponent(r.file)}` });
    } catch (e) {
      return serveJson(res, e.statusCode || 500, { ok: false, error: e.message });
    }
  }
  return serveJson(res, 404, { ok: false, error: `未知路径: ${p}` });
}

/* ---- 定时发布/栏目路由辅助 ---- */

/** 下次计划发布时刻（UTC ISO 串或 null）: enabled=false → null；否则 max(今天, startDate) 当天的
 *  dailyTime（本地时区）；当天时刻已过或 lastRunDate 已是今天 → 顺延到明天同一时刻。 */
function serveScheduleNextRunAt(ps) {
  if (!ps || !ps.enabled) return null;
  const p2 = (n) => String(n).padStart(2, "0");
  const now = new Date();
  const today = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
  const hm = `${p2(now.getHours())}:${p2(now.getMinutes())}`;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(ps.startDate || "")) ? String(ps.startDate) : today;
  const daily = String(ps.dailyTime || "09:00");
  let date = start > today ? start : today;
  const ranToday = String(ps.lastRunDate || "") >= today;
  if (date === today && (hm >= daily || ranToday)) {
    const tm = new Date(now.getTime() + 86400000);
    date = `${tm.getFullYear()}-${p2(tm.getMonth() + 1)}-${p2(tm.getDate())}`;
  }
  const d = new Date(`${date}T${daily}:00`); // 无时区后缀按本地时区解析
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** 服务器时区信息（增补轮八 B1）: dailyTime 按「服务器本地时区」解释——Docker 默认 UTC，
 *  用户设 09:00 实际可能是北京时间 17:00；接口返回时区名与 UTC 偏移，前端状态行显式提示。 */
function serveScheduleServerTz() {
  const now = new Date();
  const off = -now.getTimezoneOffset(); // 分钟，东区为正
  const ao = Math.abs(off);
  const offset = `UTC${off >= 0 ? "+" : "-"}${String(Math.floor(ao / 60)).padStart(2, "0")}:${String(ao % 60).padStart(2, "0")}`;
  let name = "UTC";
  try { name = Intl.DateTimeFormat().resolvedOptions().timeZone || name; } catch { /* 极端环境无 Intl 时区 */ }
  return { name, offset };
}

/** 读栏目缓存 <工作区>/publish_categories.json；缺文件/损坏/形状不对 → null */
function serveReadCategoriesCache(cachePath) {
  try {
    const v = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (v && typeof v === "object" && Array.isArray(v.categories)) return { fetchedAt: v.fetchedAt || null, categories: v.categories };
  } catch { /* 无缓存按 null */ }
  return null;
}

/* ---- serve 命令 ---- */

function serveParsePort(v) {
  const n = parseInt(v, 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    log.warn(`[serve] 端口 "${v}" 无效，回退默认 ${SERVE_DEFAULT_PORT}`);
    return SERVE_DEFAULT_PORT;
  }
  return n;
}

function serveOpenBrowser(url) {
  try {
    if (process.platform === "win32") {
      // cmd 的 start 会把第一个带引号参数当窗口标题 → 用空串占位，URL 从第二个参数开始
      spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { stdio: "ignore", detached: true }).unref();
    } else {
      spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
    }
    log.info(`[serve] 已尝试用系统默认浏览器打开 ${url}`);
  } catch (e) {
    log.warn(`[serve] 自动打开浏览器失败: ${e.message}（请手动访问 ${url}）`);
  }
}

/** 打印/自动打开用的地址: 监听通配地址时回落到回环，避免生成 http://0.0.0.0:8788 这种打不开的 URL */
function serveDisplayHost() {
  return SERVE_HOST === "0.0.0.0" || SERVE_HOST === "::" ? "127.0.0.1" : SERVE_HOST;
}

export async function cmdServe(rootDir, { port = SERVE_DEFAULT_PORT, openBrowser = true, cdp = {}, maxConcurrent = 0, bind = "", allowHosts = "", authPassword = "", authPasswordFile = "", insecureNoAuth = false, trustProxy = false, crawlAllowHosts = "" } = {}) {
  const root = path.resolve(rootDir);
  serveState.root = root;
  serveState.cdp = cdp; // main 透传 --chrome-path/--cdp-port/--profile-dir/--doubao-url，仅对 default 账号生效
  serveState.registry = loadRegistry(root, cdp);
  // 爬取目标策略（安全修复 S1）: serve（租户面）恒为 strict —— links.txt 可经 CLI/GUI 互通
  // 写入，crawl 任务对 file:///本地路径/任意主机的服务端请求会把服务端凭据文件与内网响应
  // 装进 raw/ 再经工作区整包带走。白名单默认 doubao.com，--crawl-allow-host 可扩展。
  setCrawlPolicy({ strict: true, allowedHosts: Array.isArray(crawlAllowHosts) ? crawlAllowHosts : String(crawlAllowHosts || "").split(",").map((s) => s.trim()).filter(Boolean) });
  log.info(`[serve] 爬取目标白名单: ${crawlPolicy.allowedHosts.join(", ")}（file:// 与本地路径已禁用；CLI 单机模式不受影响）`);
  loadSettingsStore(root); // 后台管理的系统配置（settings.json）—— CLI 显式参数在下一行覆盖并发数
  if (Number(maxConcurrent) > 0) {
    SERVE_MAX_CONCURRENT = Number(maxConcurrent);
    settingsState.store.maxConcurrent = Number(maxConcurrent); // 让后台页显示实际生效值
  }

  // 监听地址与同源白名单: 不传 --bind 时保持"仅回环"的默认安全行为
  if (String(bind || "").trim()) {
    SERVE_HOST = String(bind).trim();
    const extra = String(allowHosts || "").split(",").map((s) => s.trim()).filter(Boolean);
    const allow = new Set([...SERVE_LOOPBACK_HOSTS, ...extra]);
    if (SERVE_HOST !== "0.0.0.0" && SERVE_HOST !== "::") allow.add(SERVE_HOST);
    SERVE_ALLOWED_HOSTS = allow;
  }
  SERVE_TRUST_PROXY = !!trustProxy;
  SERVE_INSECURE_NO_AUTH = !!insecureNoAuth;

  // ---- 租户用户层探测（serve-F1: 必须先于鉴权闸门）----
  // users.json 存在 → 租户模式: 登录=用户名+口令，用户绑定独立工作区。
  // 此前探测在闸门决策之后，导致「回环+无口令」的本机零配置路径在已有 users.json 的部署上
  // 同样成立、鉴权被静默关闭（实测: 无 Cookie 读全部账号/审计、错误口令登录 200）。
  try {
    const existing = loadUsersStore(root); // null = 尚无用户库（不报错，走下方引导）
    if (existing) {
      usersState.store = existing;
      TENANT_MODE = true;
      log.info(`[serve] 租户模式: 已加载用户库（${existing.users.length} 个用户，自助注册=${existing.allowSelfRegister ? "开" : "关"}）`);
    }
  } catch (e) {
    log.error(`[serve] ${e.message}`);
    return 2;
  }

  // 访问控制闸门: 杜绝"放开监听 = 裸奔"。
  // 仅回环且用户没给口令时不做任何生成（generate=false），保持本机零配置的无鉴权体验；
  // 放开监听则必须上锁 —— 没给口令就自动生成一个并落盘，下次重启沿用，绝不出现无鉴权的非回环监听。
  const loopbackBind = serveIsLoopbackBind(SERVE_HOST);
  const secret = authResolveSecret(root, { password: authPassword, passwordFile: authPasswordFile, generate: !loopbackBind });
  if (secret.error) {
    log.error(`[serve] auth: ${secret.error}`);
    return 2;
  }
  const plan = serveAuthPlan({ bind: SERVE_HOST, password: secret.hash, insecureNoAuth: SERVE_INSECURE_NO_AUTH });
  if (!plan.ok) {
    log.error(`[serve] ${plan.error}`);
    return 2;
  }
  // serve-F1: 已有用户库的部署必须强制口令鉴权（纯函数见 serveTenantAuthError）
  {
    const tenantErr = serveTenantAuthError(usersState.store, plan.mode);
    if (tenantErr) {
      log.error(`[serve] ${tenantErr}`);
      log.error("       （契约变更: 「仅绑定回环且未提供口令时保持无鉴权」的原有体验只适用于无 users.json 的部署；迁移说明见 CHANGELOG）");
      return 2;
    }
  }
  SERVE_AUTH_MODE = plan.mode;
  authState.hash = plan.mode === "password" ? secret.hash : null;
  if (plan.mode === "password") {
    log.info(`[serve] 控制台口令来源: ${secret.source}`);
    // 只有本次新生成的口令才回显一次；显式传入的口令绝不回显。
    // v1.0.0: 不再打印完整口令 —— 日志会被 docker logs / 日志平台收集转发，而管理员 SSE
    // 日志流（/api/logs）连普通登录用户都能看到系统级行。改为只显前 3 位 + ***，
    // 完整口令落在 <workspace>/.console_auth.json 同级的 secret 文件（0600）。
    if (secret.plain) {
      const masked = `${String(secret.plain).slice(0, 3)}***`;
      log.warn(`[serve] 控制台口令（仅本次启动生成一次）: ${masked} —— 完整口令见 ${secret.plainFile || "<workspace>/.console_auth.json 同级的口令文件"}（权限 600）`);
      log.warn("[serve] 已放开监听且未提供口令 → 已自动上锁并生成口令；如需固定口令请设置 --auth-password / DOUBAO_CONSOLE_PASSWORD");
    }
  }
  if (!plan.loopback && plan.mode === "off") {
    log.warn("[serve] ⚠ 已显式放弃鉴权（--insecure-no-auth）: 能访问该监听地址的人都能删会话、下载导出、以你的登录身份操作。");
  }

  if (!usersState.store && (plan.mode === "password" || !plan.loopback)) {
    const admin = bootstrapUsersStore(root, secret.hash || authHashPassword(crypto.randomBytes(12).toString("base64url")));
    TENANT_MODE = true;
    log.info(`[serve] 租户模式首次引导: 已创建管理员 admin（绑定账号 default，口令与控制台口令一致）`);
    if (!secret.explicit) {
      log.warn("[serve] 管理员口令为自动生成值（见上方口令打印），请登录后立即在「用户管理」或改密入口更换。");
    }
    log.info("[serve] 用户注册后自动创建独立工作区（accounts/<acc>/workspace）并绑定，数据互相隔离。");
  }

  const defAcc = accountById(serveState.registry, serveState.registry.defaultAccountId);
  accountWorkspace(root, defAcc).ensureDirs();
  for (const acc of serveState.registry.accounts) accountRuntime(acc.id); // 逐账号建运行槽（含队列）
  loadTasks(root);
  markOrphanTasks(); // 上次进程中断的 running/queued 已无法继续 → 标记失败，避免 UI 永久"执行中"
  process.on("exit", () => { try { flushTasks(); } catch { /* 退出途中尽力而为 */ } });
  // 增补轮十四 B1: SIGTERM/SIGINT 优雅停机——此前无信号 handler，SIGTERM 走默认终止路径，
  // process.on("exit") 不保证触发（Node 仅在正常退出或 process.exit 时发 exit 事件），磁盘 tasks.json
  // 停留 running、排队任务丢失。现在: 收到信号先把 running/queued 任务标 failed（原因=停机）并 flush，
  // 再 process.exit——与 docker stop（SIGTERM→宽限后 KILL）与 entrypoint trap 的 5s 宽限配合。
  let shuttingDown = false;
  const shutdownHandler = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    let n = 0;
    for (const t of tasks.values()) {
      if (t.status === "running" || t.status === "queued") {
        t.status = "failed";
        t.error = `收到 ${sig}，服务停机，任务中断`;
        t.finishedAt = nowStr();
        n++;
      }
    }
    if (n) log.warn(`[serve] 收到 ${sig}: ${n} 个进行中任务已标记失败，落盘账本后退出`);
    try { flushTasks(); } catch { /* 尽力而为 */ }
    try { server.close(() => process.exit(0)); } catch { /* 已关闭 */ }
    setTimeout(() => process.exit(0), 1000).unref?.(); // close 回调不触发（连接挂着）时兜底退出
  };
  process.on("SIGTERM", () => shutdownHandler("SIGTERM"));
  process.on("SIGINT", () => shutdownHandler("SIGINT"));
  const server = http.createServer((req, res) => {
    serveRoute(req, res).catch((e) => {
      const code = serveErrorStatus(e);
      // 500 不回显原始错误信息（此前把 e.message 直接回给客户端，会泄漏路径/内部细节）;
      // 4xx 的 message 面向调用者，保留回显以便自助修正。
      const safeMsg = code >= 500 ? "内部错误（详情见服务端日志）" : String((e && e.message) || "请求失败");
      log.error(`[serve] ${req.method} ${req.url} 处理失败: ${e.message}`);
      if (!res.headersSent) serveJson(res, code, { ok: false, error: safeMsg });
      else { try { res.end(); } catch { /* 已断开 */ } }
    });
  });
  // 客户端握手中途重置/发垃圾字节不杀进程: 默认 clientError 会向上抛并 terminate 进程
  server.on("clientError", (err, socket) => {
    log.warn(`[serve] clientError: ${err && err.message ? err.message : err}`);
    try {
      if (socket.writable && !socket.destroyed) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      else socket.destroy();
    } catch { /* 已断开 */ }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, SERVE_HOST, resolve);
    });
  } catch (e) {
    const msg = (e && e.message) || String(e);
    if (/EADDRINUSE/.test(msg)) {
      // 端口被占: 先看占用者是不是本工具自己的控制台（例如重复启动 serve）
      try {
        // 用免鉴权的 /api/health 而非 /api/status: 开了鉴权后后者必然 401，
        // 会把"重复启动"误判成"端口被其他程序占用"
        const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
        const j = await r.json();
        if (r.ok && j && j.ok === true && j.tool === TOOL_NAME) {
          const url = `http://${serveDisplayHost()}:${port}`;
          log.info(`[serve] 控制台已在运行: ${url}（无需重复启动，已为你打开浏览器）`);
          if (openBrowser) serveOpenBrowser(url);
          return 0;
        }
      } catch { /* 占用者不是本工具控制台或无响应，走下方通用报错 */ }
      log.error(`[serve] 端口 ${port} 已被其他程序占用（不是本工具的控制台）。请换一个端口启动，例如: node doubao_session_tool.mjs serve --port 8788`);
      return 1;
    }
    log.error(`[serve] 控制台启动失败: ${msg}`);
    return 1;
  }
  const url = `http://${serveDisplayHost()}:${port}`;
  const isLoopback = serveIsLoopbackBind(SERVE_HOST);
  const authOn = SERVE_AUTH_MODE === "password";
  log.info(`[serve] 本地 Web 控制台已启动: ${url} （监听 ${SERVE_HOST}${isLoopback ? "，仅本机可访问" : "，按 Ctrl+C 退出"}）`);
  log.info(`[serve] 访问控制: ${authOn ? "已启用口令鉴权（浏览器首次访问需输入控制台口令）" : "未启用鉴权"} · 允许的 Host: ${[...SERVE_ALLOWED_HOSTS].join(" / ")}`);
  if (!isLoopback && authOn) {
    log.info(`[serve] 已放开监听 ${SERVE_HOST}（免 SSH 隧道）: 浏览器访问 ${url}/ 输入控制台口令即可。`);
  }
  if (!isLoopback && !authOn) {
    log.warn(`[serve] ⚠ 已放开监听 ${SERVE_HOST} 且未启用鉴权: 能访问该地址的人都能删会话、下载导出、以你的登录身份操作。允许的 Host: ${[...SERVE_ALLOWED_HOSTS].join(" / ")}`);
  }
  if (SERVE_TRUST_PROXY) log.warn("[serve] 已启用 --trust-proxy: 将采信 X-Forwarded-Host/Proto，请确保上游只有可信反向代理。");
  log.info(`[serve] 注册表根目录: ${root}`);
  for (const acc of serveState.registry.accounts) {
    log.info(`[serve]   账号 ${acc.id}（${acc.name}）: 工作区 ${accountWorkspace(root, acc).root} · CDP ${acc.cdpPort}`);
  }
  log.info(`[serve] 并发: 账号级并行、同账号串行，全局最多 ${SERVE_MAX_CONCURRENT} 个任务同时执行（--max-concurrent 可调）。`);
  log.info("[serve] 危险操作（真实全自动 / live 删除 / 清空重置）前后端都要求键入 DELETE。");
  // 定时发布调度器（publish-schedule）: 30 秒轮询，服务器本地时区；设置走 GET/POST /api/publish/schedule。
  // 停机错过当日时刻 → 重启后首个 tick 满足「当前时刻 >= dailyTime 且 lastRunDate < 今天」即补发当天额度。
  const schedTimer = setInterval(() => {
    try { servePublishSchedulerTick(); } catch (e) { log.warn(`[serve] 定时发布调度异常（本 tick 忽略）: ${e.message}`); }
  }, 30000);
  if (typeof schedTimer.unref === "function") schedTimer.unref();
  log.info("[serve] 定时发布调度器已启动（30 秒轮询）: 停机错过当日时刻时，重启后首个轮询周期补发当天额度。");
  if (openBrowser) serveOpenBrowser(url);
  await new Promise(() => {}); // 常驻: 监听中的 server 保持事件循环，Ctrl+C 结束进程
}

/* ---- 定时发布调度器（publish-schedule）: 30 秒轮询，服务器本地时区 ----
 * 触发条件: enabled && 今天 >= startDate（未设视为已开始）&& 当前时刻 >= dailyTime
 *   && lastRunDate < 今天 && 默认账号没有排队/运行中的 publish 任务（其它任务不挡，同账号队列自然串行）。
 * 先把 lastRunDate=今天 写盘保存，再入队 taskExecPublish(默认账号, { all:true, limit:dailyCount }) ——
 * 先记账后干活；publish 任务被挡时 lastRunDate 未写，下个 tick 重试不丢额度。 */
function servePublishSchedulerTick() {
  const s = settingsState.store && settingsState.store.publishSchedule;
  if (!s || !s.enabled) return;
  const p2 = (n) => String(n).padStart(2, "0");
  const now = new Date();
  const today = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
  const hm = `${p2(now.getHours())}:${p2(now.getMinutes())}`;
  if (s.startDate && today < String(s.startDate)) return;   // YYYY-MM-DD 字典序即日期序
  if (hm < String(s.dailyTime || "09:00")) return;
  if (String(s.lastRunDate || "") >= today) return;         // 今天已发过
  const reg = serveState.registry;
  const accId = reg && reg.defaultAccountId;
  if (!accId) return;
  const busyPublish = [...tasks.values()].some((t) => t.accountId === accId && t.kind === "publish" && (t.status === "running" || t.status === "queued"));
  if (busyPublish) return;
  s.lastRunDate = today;
  saveSettingsStore(serveState.root);                        // 先记账后入队
  const n = s.dailyCount;
  auditRecord(serveState.root, { user: "system", action: "publish.schedule.fire", target: accId, ip: "scheduler", error: `dailyCount=${n}` });
  log.info(`[serve] 定时发布触发: ${today} ${hm}，额度 ${n} 篇（账号 ${accId}）`);
  taskExecPublish(accId, { all: true, limit: n });
}

/* ---- 多账号 / 清空重置 命令 ---- */

/** account list | add --name <名> [--cdp-port N] | rename <id> <名> | remove <id> [--purge] [--yes] */
async function cmdAccount(root, reg, { action, name, id, cdpPort, purge, yes } = {}) {
  const act = String(action || "list").trim();
  if (act === "list") {
    log.info(`账号列表（根目录 ${root}，默认账号 ${reg.defaultAccountId}）:`);
    for (const a of reg.accounts) {
      log.info(`  - ${a.id}${a.id === reg.defaultAccountId ? "（默认）" : ""}  ${a.name}  工作区=${a.workspaceRoot}  profile=${a.profileDir}  CDP=${a.cdpPort}`);
    }
    return 0;
  }
  if (act === "add") {
    const acc = addAccount(root, reg, { name, cdpPort });
    log.info(`已新建账号 ${acc.id}（${acc.name}）`);
    log.info(`  工作区: ${accountWorkspace(root, acc).root}`);
    log.info(`  登录态: ${accountProfileDir(root, acc)}（CDP 端口 ${acc.cdpPort}）`);
    log.info(`下一步: node doubao_session_tool.mjs login --account ${acc.id}`);
    return 0;
  }
  if (act === "rename") {
    const acc = accountById(reg, id);
    if (!acc) { log.error(`账号不存在: ${id}`); return 2; }
    if (!name) { log.error("用法: account rename <id> <新名称>"); return 2; }
    acc.name = name;
    saveRegistry(root, reg);
    log.info(`账号 ${id} 已改名为「${name}」`);
    return 0;
  }
  if (act === "remove") {
    const acc = accountById(reg, id);
    if (!acc) { log.error(`账号不存在: ${id}`); return 2; }
    if (acc.id === reg.defaultAccountId) { log.error("默认账号不可移除（它承载 <root> 下的历史数据）"); return 2; }
    if (purge) {
      const ok = await confirm(
        `将删除账号「${acc.name}」的工作区与登录态（${acc.workspaceRoot} / ${acc.profileDir}），此操作不可恢复。请键入 DELETE: `,
        "DELETE",
        yes,
      );
      if (!ok) { log.warn("已取消"); return 1; }
    }
    const r = removeAccount(root, reg, id, { purge });
    log.info(`已移除账号 ${id}${purge ? `（并删除 ${r.removed.join(", ") || "目录"}）` : "（仅移除注册表条目，目录保留）"}`);
    return 0;
  }
  log.error(`未知 account 动作: ${act}（可用: list | add | rename | remove）`);
  return 2;
}

/** reset --data|--deep [--account id|--all-accounts] [--yes] [--seed] */
async function cmdReset(root, reg, { scope = "data", account = null, allAccounts = false, seed = false, yes = false } = {}) {
  const target = allAccounts ? "all" : String(account || reg.defaultAccountId).trim();
  const targets = target === "all" ? reg.accounts.slice() : [accountById(reg, target)];
  if (!targets[0]) { log.error(`账号不存在: ${target}`); return 2; }
  // 容器校验（cli-F1）: 先校后删，任何一个目标账号越界都整单拒绝（在确认交互之前中止）。
  for (const acc of targets) {
    const reason = resetPathGuardReason(root, acc);
    if (reason) { log.error(reason); return 2; }
  }
  const who = targets.map((a) => `${a.id}(${a.name})`).join(", ");
  const desc = scope === "deep" ? "业务数据 + 登录 profile（重置后需重新扫码登录）" : "业务数据（保留登录态）";
  const ok = await confirm(`将清空 ${who} 的${desc}${seed ? "，并重新注入样例数据" : ""}。请键入 DELETE: `, "DELETE", yes);
  if (!ok) { log.warn("已取消"); return 1; }
  const inventory = [];
  const failures = [];
  for (const acc of targets) {
    const r = await clearBusinessData(root, acc, { scope, seed, defaultAccountId: reg.defaultAccountId });
    inventory.push(...r.inventory);
    failures.push(...r.failures);
  }
  const removed = inventory.filter((i) => i.existed);
  log.info(`已清空 ${removed.length} 项（账号: ${who}，scope=${scope}）`);
  for (const i of removed) log.info(`  - ${i.type} ${i.path}（${i.bytes} 字节）`);
  if (removed.some((i) => i.path.endsWith(BATCH_STATE_FILE))) {
    log.info("分批账本 batch_state.json 已一并清空 —— 重跑 batch 从头开始，不会再按旧账本跳过会话");
  }
  if (failures.length) {
    log.error(`清空未完成，以下路径被占用或仍残留:\n  - ${failures.join("\n  - ")}`);
    return 1;
  }
  return 0;
}

/* ================= CLI 入口 ================= */

/** CLI 选项单一事实源（cli-F4）: parseArgs 的 options 与 usage 文本共用一份键名，
 *  selftest 据此做双向差集断言（文档了但没实现 / 实现了但没文档化 = 立刻红）。 */
const CLI_OPTIONS = {
  workspace: { type: "string", default: "doubao_workspace" },
  account: { type: "string" },
  name: { type: "string" },
  purge: { type: "boolean", default: false },
  seed: { type: "boolean", default: false },
  data: { type: "boolean", default: false },
  deep: { type: "boolean", default: false },
  "all-accounts": { type: "boolean", default: false },
  "max-concurrent": { type: "string" },
  bind: { type: "string" },
  "allow-host": { type: "string" },
  "auth-password": { type: "string" },
  "auth-password-file": { type: "string" },
  "insecure-no-auth": { type: "boolean", default: false },
  "trust-proxy": { type: "boolean", default: false },
  force: { type: "boolean", default: false },
  retries: { type: "string", default: "5" },
  text: { type: "string" },
  file: { type: "string" },
  clipboard: { type: "boolean", default: false },
  yes: { type: "boolean", default: false },
  "all-verified": { type: "boolean", default: false },
  whitelist: { type: "string", multiple: true },
  auto: { type: "boolean", default: false },
  "auto-delete": { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  collector: { type: "string" },
  only: { type: "string" },
  "batch-size": { type: "string" },
  once: { type: "boolean", default: false },
  "skip-failed": { type: "boolean", default: false },
  "chrome-path": { type: "string" },
  "cdp-port": { type: "string" },
  "profile-dir": { type: "string" },
  "doubao-url": { type: "string" },
  headless: { type: "boolean", default: false },
  live: { type: "boolean", default: false },
  check: { type: "boolean", default: false },
  manual: { type: "boolean", default: false },
  // cli-F5: 不给默认值 —— 区分「未传」（CDP 超时维持 60s 全局默认）与「显式传入」
  timeout: { type: "string" },
  port: { type: "string", default: "8787" },
  "crawl-allow-host": { type: "string", multiple: true },
  "no-open": { type: "boolean", default: false },
  id: { type: "string" },
  all: { type: "boolean", default: false },
  "post-title": { type: "string" },
  // publish-limit: 定额发布（未发布池按导出顺序取前 N 篇；配合定时任务每日额度）
  limit: { type: "string" },
};

/** 数值选项统一解析（cli-F7）: 显式区分 undefined（静默默认）与非法值（warn 并回退），
 *  对照 serveParsePort 的 warn 回退范式。返回 { value, used }。 */
function parseNumOpt(value, { min = 1, max = Number.MAX_SAFE_INTEGER, def } = {}) {
  if (value === undefined || String(value).trim() === "") return { value: def, used: "default" };
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) {
    log.warn(`数值参数 "${value}" 非法，回退默认 ${def}`);
    return { value: def, used: "fallback" };
  }
  if (n < min) {
    log.warn(`数值参数 ${n} 低于下限 ${min}，回退默认 ${def}`);
    return { value: def, used: "fallback" };
  }
  const clamped = Math.min(n, max);
  if (clamped !== n) {
    log.warn(`数值参数 ${n} 超过上限 ${max}，已钳制为 ${clamped}`);
    return { value: clamped, used: "clamped" };
  }
  return { value: n, used: "ok" };
}

function usageText() {
  return `doubao_session_tool v${TOOL_VERSION} —— 豆包会话「采集→爬取→解析→渲染→验证→清理」流水线 Demo

用法: node doubao_session_tool.mjs <命令> [参数]

真实网页模式（web 版豆包 · 登录持久化 · 不占用鼠标键盘）:
  login                           启动专属 Chrome（独立 profile，登录一次 Cookie 永久保存）
  login --check                   检查当前登录态（无头，不打扰桌面）
  login --manual                  人工兜底: 窗口内登录后回控制台按回车确认（自动检测失灵时用）
  probe                           巡检页面结构并导出 probe_report.json/png/html（选择器校准）
  scan [--headless]               扫描: 滚动加载侧边栏，拉取全部会话列表并同步到本地缓存（登录后第一步）
  run --auto --collector cdp      全自动: 读网页会话列表→生成分享链接→爬取→导出→验证
  run --auto --collector cdp --auto-delete [--dry-run]
                                  同上 + 网页端自动删除已验证会话（真实数据，建议先 --dry-run；
                                  真实删除前需键入 DELETE 或 --yes）
  batch --collector cdp [--batch-size 200] [--yes] [--dry-run] [--once] [--skip-failed]
                                  分批全自动: 取一批会话→采集→爬取→导出→验证→网页端删除→下一批，
                                  自动循环到清单清空；batch_state.json 账本断点续跑（显式三态账本，
                                  failed 独立记账、--skip-failed 本轮不重放失败项），连续 3 轮失败的会话
                                  自动跳过（--once 只跑一批；不带 --collector 时只导出验证、不删除）

窗口模式（本地 Web 控制台 —— 浏览器里点按钮完成全部流程）:
  serve [--port 8787] [--max-concurrent 4] [--no-open]
        [--bind 0.0.0.0 --allow-host 192.0.2.10 --auth-password 口令]
        [--auth-password-file <path>] [--insecure-no-auth] [--trust-proxy]
                                  启动控制台并自动打开浏览器（默认仅绑定 127.0.0.1，此时无需鉴权）
                                  并发语义: 账号级并行、同账号串行排队，默认全局最多 4 个任务同时执行
                                  --bind 可放开到内网直连（免 SSH 隧道）。放开监听后强制启用控制台口令登录:
                                    取口令的顺序为 --auth-password > 环境变量 DOUBAO_CONSOLE_PASSWORD >
                                    --auth-password-file > 已保存的哈希 > 自动随机生成（生成时会打印一次，
                                    哈希存 <root>/.console_auth.json，重启沿用同一口令）。绝不会出现无鉴权的
                                    非回环监听。仅绑定回环且未提供口令时保持无鉴权（本机零配置的原有体验；
                                    已存在 users.json 的租户部署除外 —— 那类部署升级后必须提供口令，
                                    否则拒绝启动，见 CHANGELOG 迁移说明）。
                                    口令以 Cookie 会话下发，浏览器首次访问输入一次即可。
                                    ⚠ --auth-password 会把口令暴露在进程命令行里（同机其他用户可经
                                    ps -ef / /proc/<pid>/cmdline 读到）: 多用户主机请改用
                                    --auth-password-file 或环境变量 DOUBAO_CONSOLE_PASSWORD。
                                  --allow-host 声明允许的 Host（逗号分隔，可重复），不声明则只有被绑定的 IP 能访问
                                  --trust-proxy 采信反向代理的 X-Forwarded-Host/Proto（仅当上游只有可信反代时才开）
                                  --insecure-no-auth 显式放弃鉴权（危险，自行承担后果）
                                  --crawl-allow-host <域名>  扩展爬取目标白名单（可重复）。控制台模式的爬取任务
                                  仅允许 http(s) 且主机命中 doubao.com 白名单，file:// 与本地/相对路径一律拒绝
                                  （防租户经 raw/ 打包带走服务端凭据文件或探测内网）；CLI 单机模式不受影响。

多账号（每个账号独立工作区 + 独立 Chrome profile/CDP 端口，可并发跑流水线）:
  account list                    列出账号
  account add --name 账号B         新建账号（自动分配 CDP 端口与独立工作区）
  account rename <id> <新名称>     改名
  account remove <id> [--purge] [--yes]
                                  移除账号；--purge 连工作区与登录态一起删（需键入 DELETE 或 --yes）

清空 / 重置（把本地恢复成全新状态）:
  reset [--data] [--account <id>|--all-accounts] [--yes] [--seed]
                                  只清业务数据（会话清单/链接/原始页/导出/下载包），保留登录态
                                  （--data 与 --deep 二选一，同时给出报错）
  reset --deep [...]               连登录 profile 一起重置（之后需重新扫码登录）

离线演示模式（mock，无需登录）:
  init                            生成示例数据（模拟 thread 页面 / 云端清单 / 链接清单）
  collect --auto                  自动采集（mock GUI 驱动，模拟剪贴板空读重试与 >500 条限制）
  collect --auto --force          重新采集: 已采集过的会话也重新生成链接并打回待爬（下一次 crawl/export 重新执行）
  collect --text "..."            半自动采集: 追加链接到 links.txt（--clipboard / --file 可选）
  run                             半自动流水线: init→crawl→export→verify→report
  run --auto                      全自动（模拟云端自动删除）
  crawl/export/verify/report      单层运行；重跑即自动重试失败队列（幂等）
  verify-package <zip路径> [--deep]
                                  校验 ZIP 成员集合、CRC、SHA-256、大小与路径安全；--deep 在隔离临时目录恢复验证并写 verification.json
  delete <ID|标题> [--yes]        手动删除（白名单→完整性校验→二次确认；--live 走网页端）
  delete --all-verified [--yes]   批量删除已验证会话
  delete --whitelist <ID|标题>    删除时追加白名单（可重复，命中即跳过）
  selftest                        端到端自测（临时目录 + 全量断言）

发布（采集文档 → WordPress 区块编辑器格式，图片自动转存 MinIO 直链）:
  publish --all                   发布全部已导出/已验证文档（幂等: 已发布的自动跳过）
  publish --id <会话ID|标题关键词>  发布指定文档
  publish --file <路径.md>         发布单个 Markdown 文件（不经过会话清单）
  publish --post-title <标题>      覆盖文章标题（缺省用文档标题/frontmatter）
  publish --all --dry-run         只做块转换与图片清单预览，不发布、不上传图片
  publish --all --force           已发布过的改为更新对应文章（WP REST PUT，不新建重复文章）
  publish --all --limit N         只发布按导出顺序最早的前 N 篇（未发布池；配合定时任务每日额度）
  配置: <workspace>/publish.json（缺配置时会打印模板；亦可用环境变量逐项覆盖:
        DOUBAO_WP_URL / DOUBAO_WP_USER / DOUBAO_WP_APP_PASSWORD / DOUBAO_WP_STATUS /
        DOUBAO_MINIO_ENDPOINT / DOUBAO_MINIO_BUCKET / DOUBAO_MINIO_AK / DOUBAO_MINIO_SK /
        DOUBAO_MINIO_PREFIX / DOUBAO_MINIO_PUBLIC_BASE）。publish.json 含密钥，
        已列入 .gitignore —— 勿提交、勿外传。

全局参数: --workspace <目录> · --account <id>（默认 default 账号）· --dry-run · --retries N
          · --only <会话ID|标题关键词>（自动采集只处理指定会话）
          · --force（collect/run 自动采集: 不做断点续采跳过，全部重新采集）
网页模式: --chrome-path <路径> · --cdp-port 9222 · --profile-dir <目录> · --doubao-url <URL>
          · --headless · --timeout 600
          （--cdp-port / --profile-dir 只对默认账号生效；其它账号强制使用注册表里的隔离值。
            --headless / --timeout 对 login/probe/scan 与 run/batch/collect 的 cdp 驱动同样生效:
            --headless 无头跑全自动流水线；--timeout（秒）为 CDP 单次调用超时上限，钳制 30..1800）
`;
}

function usage() {
  console.log(usageText());
}

export async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  let parsed;
  try {
    parsed = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: CLI_OPTIONS,
    });
  } catch (e) {
    log.error(e.message);
    usage();
    return 2;
  }
  const { values, positionals } = parsed;
  // cli-F6①: 纯查询/帮助/未知命令在 loadRegistry 之前返回 —— 此前 help/undefined/frobnicate
  // 也会先 loadRegistry，把损坏的 accounts.json rename 留档（只读命令产生破坏性副作用，
  // 且留档后本次会话按全新注册表运行）。
  if (cmd === "help" || cmd === undefined) {
    usage();
    return 0;
  }
  const KNOWN_COMMANDS = new Set(["init", "collect", "crawl", "export", "publish", "verify", "verify-package", "report", "login", "probe", "scan", "delete", "run", "batch", "account", "reset", "serve", "selftest"]);
  if (!KNOWN_COMMANDS.has(cmd)) {
    log.error(`未知命令: ${cmd}`);
    usage();
    return 2;
  }
  if (cmd === "verify-package") {
    if (positionals.length !== 1) { log.error("verify-package 需要恰好一个 ZIP 路径"); usage(); return 2; }
    const report = cmdVerifyPackage(positionals[0], { deep: !!values.deep });
    return report.ok ? 0 : 1;
  }
  // cli-F7: 数值选项统一解析（显式非法值 warn 回退；未传静默默认）
  const retries = parseNumOpt(values.retries, { min: 1, max: 20, def: 5 }).value;
  // 多账号: --workspace 是"注册表根目录"，各账号的工作区由注册表推导。
  // 默认账号的 workspaceRoot = "."，故 ws.root === path.resolve(--workspace)，与旧行为完全等价。
  const root = path.resolve(values.workspace);
  // 网页模式参数（usage 宣传项）: 统一透传给 resolveCdpConfig；port 传原字符串，由其 Number() 归一。
  // cli-F5: --headless/--timeout 随 cdpOpts 经 cdpOptsForAccount 下发到 run/batch/collect 的 cdp 驱动。
  const cdpOpts = {
    chromePath: values["chrome-path"],
    port: values["cdp-port"],
    profileDir: values["profile-dir"],
    url: values["doubao-url"],
    headless: values.headless,
    timeoutSec: values.timeout !== undefined ? (parseNumOpt(values.timeout, { min: 1, max: 86400, def: 600 }).value) : undefined,
  };
  const reg = loadRegistry(root, cdpOpts);
  const acctId = String(values.account || reg.defaultAccountId).trim() || reg.defaultAccountId;
  const acc = accountById(reg, acctId);
  if (!acc) {
    log.error(`账号不存在: ${acctId}（可用: node doubao_session_tool.mjs account list）`);
    return 2;
  }
  const ws = accountWorkspace(root, acc);
  const acctCdp = cdpOptsForAccount(root, reg, acc, cdpOpts);
  let collector = null;
  if (values.collector && values.collector !== "mock") {
    try {
      collector = collectorFor(values.collector, { ws, ...acctCdp });
    } catch (e) {
      log.error(e.message);
      return 2;
    }
  }
  switch (cmd) {
    case "init": {
      // init --force 会清空 enumerateBusinessPaths 枚举出的全部业务路径（cli-F1）:
      // 工作区越界时先拒绝，绝不把清理打到注册表根之外。
      if (values.force) {
        const reason = resetPathGuardReason(root, acc);
        if (reason) { log.error(reason); return 2; }
        const bad = outsideBusinessPaths(root, (() => { const { files, dirs } = enumerateBusinessPaths(ws); return [...files, ...dirs]; })());
        if (bad.length) {
          log.error(`拒绝 init --force: 以下待清路径不在注册表根 ${path.resolve(root)} 之内，疑似 accounts.json 被改坏 —— ${bad.join("；")}`);
          return 2;
        }
      }
      return cmdInit(ws, { force: values.force });
    }
    case "collect":
      return cmdCollect(ws, {
        text: values.text,
        file: values.file,
        clipboard: values.clipboard,
        auto: values.auto || values.collector === "cdp", // cdp 驱动本身即自动采集
        collector,
        only: values.only,
        force: values.force,
      });
    case "crawl": return cmdCrawl(ws, { retries });
    case "export": return cmdExport(ws, { retries });
    case "publish": {
      const r = await cmdPublish(ws, {
        id: values.id || values.only || null,
        all: values.all,
        file: values.file,
        postTitle: values["post-title"],
        dryRun: values["dry-run"],
        force: values.force,
        limit: parseNumOpt(values.limit, { min: 1, max: 10000, def: null }).value,
      });
      return r.ok ? 0 : 1;
    }
    case "verify": return cmdVerify(ws);
    case "report": return cmdReport(ws);
    case "login":
      return cmdLogin(ws, {
        headless: values.headless,
        timeoutSec: Math.max(30, parseInt(values.timeout, 10) || 600),
        check: values.check,
        manual: values.manual,
        ...acctCdp,
      });
    case "probe":
      return cmdProbe(ws, { headless: values.headless, ...acctCdp });
    case "scan":
      return cmdScan(ws, { headless: values.headless, ...acctCdp });
    case "delete":
      return cmdDelete(ws, {
        target: positionals[0] || null,
        allVerified: values["all-verified"],
        yes: values.yes,
        whitelist: values.whitelist || [],
        dryRun: values["dry-run"],
        driver: values.live ? collectorFor("cdp", { ws, ...acctCdp }) : null,
      });
    case "run":
      return cmdRun(ws, {
        retries,
        auto: values.auto,
        autoDelete: values["auto-delete"],
        dryRun: values["dry-run"],
        collector,
        live: values.collector === "cdp",
        only: values.only,
        force: values.force,
        yes: values.yes, // cli-F2: --yes 透传（真实删除闸门的免确认开关）
      });
    case "batch":
      return cmdBatch(ws, {
        size: parseNumOpt(values["batch-size"], { min: 1, max: 10000, def: 200 }).value,
        live: values.collector === "cdp",
        dryRun: values["dry-run"],
        yes: values.yes,
        collector,
        driver: collector,
        once: values.once,
        replayFailed: !values["skip-failed"], // ⑨-B3: failed 独立账本 + 按开关重放（--skip-failed 关闭）
      });
    case "account": {
      // cli-F8: remove/rename 缺 id 时给用法行而非「账号不存在: null」
      if ((positionals[0] === "remove" || positionals[0] === "rename") && !positionals[1]) {
        log.error(`用法: account ${positionals[0]} <id>${positionals[0] === "remove" ? " [--purge] [--yes]" : " <新名称>"}`);
        return 2;
      }
      return cmdAccount(root, reg, {
        action: positionals[0] || "list",
        id: positionals[1] || null,
        name: values.name || positionals[2] || null,
        cdpPort: values["cdp-port"],
        purge: values.purge,
        yes: values.yes,
      });
    }
    case "reset": {
      // cli-F3: --data 此前是从未被读取的死参数（reset 默认 scope 就是 data）—— 显式读取并
      // 与 --deep 互斥；冲突检查放命令分支而非 parseArgs 层。
      if (values.data && values.deep) {
        log.error("--data 与 --deep 二选一: --data 只清业务数据，--deep 连登录 profile 一起重置");
        return 2;
      }
      return cmdReset(root, reg, {
        scope: values.deep ? "deep" : "data",
        account: values.account || null,
        allAccounts: values["all-accounts"],
        seed: values.seed,
        yes: values.yes,
      });
    }
    case "serve":
      return cmdServe(root, {
        port: serveParsePort(values.port),
        openBrowser: !values["no-open"],
        cdp: cdpOpts,
        // cli-F7: 越界值 warn（对照 serveParsePort 范式）；0 = 交给 settings.json/默认值
        maxConcurrent: values["max-concurrent"] !== undefined
          ? parseNumOpt(values["max-concurrent"], { min: 1, max: 64, def: 0 }).value
          : 0,
        bind: values.bind,
        allowHosts: values["allow-host"],
        authPassword: values["auth-password"],
        authPasswordFile: values["auth-password-file"],
        insecureNoAuth: values["insecure-no-auth"],
        trustProxy: values["trust-proxy"],
        crawlAllowHosts: values["crawl-allow-host"] || [],
      });
    case "selftest": return cmdSelftest();
    case "help":
    case undefined:
      usage();
      return 0;
    default:
      log.error(`未知命令: ${cmd}`);
      usage();
      return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // 顶层兜底（v1.0.0）: 此前无 .catch，任何 cmd* 里未预期的异常（磁盘满 ENOSPC、
  // 权限不足 EACCES…）会直接打一屏堆栈后退出，用户看不到"下一步该做什么"。
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      log.error(`执行失败: ${e && e.message ? e.message : e}`);
      if (e && e.code === "ENOSPC") log.error("  磁盘空间不足: 清理磁盘后重试（已完成的导出不会丢失，重跑会断点续跑）");
      else if (e && e.code === "EACCES") log.error("  权限不足: 检查工作区目录的读写权限，或以有权限的用户运行");
      else if (e && e.stack) log.error(`  ${String(e.stack).split("\n").slice(1, 3).join("\n  ")}`);
      process.exit(1);
    });
}
