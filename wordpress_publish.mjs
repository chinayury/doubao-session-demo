/* =====================================================================
 * wordpress_publish.mjs —— 发布引擎（无第三方依赖，仅 Node 内置模块）
 *
 * 职责（被 doubao_session_tool.mjs 的 publish 命令 / serve 控制台调用）:
 *   1. 配置: 读取工作区 publish.json（+ 环境变量覆盖），缺失时给出模板；
 *      凭据可加密落盘（publish.json.enc，AES-256-GCM + PBKDF2-SHA512）
 *   2. 转换: 采集导出的 Markdown → WordPress 区块编辑器(Gutenberg) 块标记
 *      —— 段落/标题/列表(含嵌套)/代码/引用/表格/分隔线/图片，逐一映射为
 *      `<!-- wp:xxx -->` 原生块，保证在块编辑器里打开即为可读的结构化内容
 *   3. 图片: 从文档提取图片引用（Markdown 图片语法 + 未知块 JSON 里的图片 URL
 *      启发式救援），本地路径/远程 URL 统一转存 MinIO（按内容哈希命名、
 *      已存在则复用——绝不覆盖既有对象），再把正文里的 URL 重写为 MinIO 直链；
 *      图片落点按文档可见性路由（私密文档走 WP 媒体库/预签名 URL，不进匿名桶）
 *   4. 发布: WordPress REST API（应用密码 Basic 认证）创建/更新文章
 *
 * 安全边界: 本模块不写日志、不碰文件系统以外的全局状态；所有网络请求都
 * 显式限定在配置给出的 MinIO 端点与 WordPress 站点；远程图片下载带 SSRF
 * 防护（IP 字面量 + DNS 落点 + 逐跳重定向复核）。唯一的例外是配置解析失败
 * 时向 stderr 打印一行原因（否则调用方拿不到「配置缺失 + 模板」指引）。
 * ===================================================================== */

import crypto from "node:crypto";
import dnsPromises from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

/* ================= 配置 ================= */

export const PUBLISH_CONFIG_FILE = "publish.json";
export const PUBLISH_CONFIG_ENC_FILE = "publish.json.enc";
/** 栏目缓存文件（publish-categories: cmdPublish 任务非空时拉栏目落盘，serve /api/wp/categories 读/回写） */
export const PUBLISH_CATEGORIES_CACHE_FILE = "publish_categories.json";

/** 配置模板（publish.json 不存在时打印给用户照抄填写） */
export function publishConfigTemplate() {
  return {
    wpUrl: "http://your-wordpress-site:8080",
    wpUser: "doubao-publisher",
    wpAppPassword: "xxxx xxxx xxxx xxxx xxxx xxxx",
    wpStatus: "publish",
    wpEditorType: "blocks",
    wpCategories: "",
    wpTags: "",
    // 端点/桶/前缀一律占位符（S3-low）: 真实基础设施情报只保留在用户本地 publish.json / .env
    minioEndpoint: "https://minio.example.com",
    minioBucket: "your-bucket",
    minioAccessKey: "your-access-key",
    minioSecretKey: "your-secret-key",
    minioPrefix: "your-prefix/202601/blog",
    minioPublicBase: "",
    imageMaxBytes: 20971520,
    allowPrivateImages: false,
    // 图片落点路由（可选）: auto=私密文档走 WP 媒体库/预签名、公开走 MinIO；
    // 也可强制 "wp-media" 或 "minio"。
    imageTarget: "auto",
    // MinIO 桶不开匿名读时置 true: 跳过匿名探测/复核，URL 改为短时效预签名链接。
    minioPrivateBucket: false,
    // 预签名 URL 有效期（秒）。
    minioPresignExpiresSec: 3600,
  };
}

const PUBLISH_ENV_MAP = {
  wpUrl: "DOUBAO_WP_URL",
  wpUser: "DOUBAO_WP_USER",
  wpAppPassword: "DOUBAO_WP_APP_PASSWORD",
  wpStatus: "DOUBAO_WP_STATUS",
  wpEditorType: "DOUBAO_WP_EDITOR_TYPE",
  wpCategories: "DOUBAO_WP_CATEGORIES",
  wpTags: "DOUBAO_WP_TAGS",
  minioEndpoint: "DOUBAO_MINIO_ENDPOINT",
  minioBucket: "DOUBAO_MINIO_BUCKET",
  minioAccessKey: "DOUBAO_MINIO_AK",
  minioSecretKey: "DOUBAO_MINIO_SK",
  minioPrefix: "DOUBAO_MINIO_PREFIX",
  minioPublicBase: "DOUBAO_MINIO_PUBLIC_BASE",
  allowPrivateImages: "DOUBAO_ALLOW_PRIVATE_IMAGES",
  imageTarget: "DOUBAO_IMAGE_TARGET",
  minioPrivateBucket: "DOUBAO_MINIO_PRIVATE_BUCKET",
  minioPresignExpiresSec: "DOUBAO_MINIO_PRESIGN_EXPIRES_SEC",
};

/* ================= 配置凭据加密落盘（AES-256-GCM + PBKDF2-SHA512） =================
 *
 * publish.json 含 WP 应用密码与 MinIO Secret Key —— 明文落盘会被备份/同步工具/
 * 误贴日志带出去。加密文件 publish.json.enc 的字节格式（Python publish_wp.py 侧
 * 以完全相同的格式互通，双端同一主口令可互相解密）:
 *
 *   magic "DPE1"(4B ASCII) | version(1B, =1) | pbkdf2 迭代次数(u32 大端) |
 *   salt(16B, 每次加密随机生成) | iv(12B, 每记录随机) |
 *   AES-256-GCM 密文 + 16B auth tag        —— 整体 base64 文本存储
 *
 * 主口令通道: 环境变量 DOUBAO_PUBLISH_MASTER_KEY 优先（首次发布如无口令则保持
 * 明文兼容读取并提示迁移）。解密失败 → 按「发布配置缺失」分支处理并提示主口令
 * 错误，绝不回退继续读旧明文文件（否则加密形同虚设）。
 * 迁移: 设了主口令且存在明文 publish.json → 加密落盘、往返校验一致后才删除明文。
 */
const ENC_MAGIC = "DPE1";
const ENC_VERSION = 1;
const ENC_PBKDF2_ITERATIONS = 210_000; // ≥10 万（OWASP 2023 对 PBKDF2-SHA512 的建议）

/** 加密配置对象 → base64 文本。盐/IV 每次随机（同主口令两次密文不同）。 */
export function encryptPublishConfig(obj, masterKey, { iterations = ENC_PBKDF2_ITERATIONS } = {}) {
  const iters = Math.max(10_000, Math.min(10_000_000, Number(iterations) || ENC_PBKDF2_ITERATIONS));
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(String(masterKey), salt, iters, 32, "sha512");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(obj), "utf8")),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const head = Buffer.alloc(9);
  head.write(ENC_MAGIC, 0, 4, "ascii");
  head.writeUInt8(ENC_VERSION, 4);
  head.writeUInt32BE(iters, 5);
  return Buffer.concat([head, salt, iv, body]).toString("base64");
}

/** 解密 base64 文本 → 配置对象。口令错误（GCM tag 校验失败）或格式损坏都抛错。 */
export function decryptPublishConfig(encText, masterKey) {
  const raw = Buffer.from(String(encText).replace(/\s+/g, ""), "base64");
  const headerLen = 4 + 1 + 4 + 16 + 12; // magic+ver+iter+salt+iv
  if (raw.length < headerLen + 16 || raw.toString("ascii", 0, 4) !== ENC_MAGIC || raw.readUInt8(4) !== ENC_VERSION) {
    throw new Error("格式无法识别（不是本工具生成的加密文件，或已损坏）");
  }
  const iterations = raw.readUInt32BE(5);
  if (iterations < 10_000 || iterations > 10_000_000) {
    throw new Error("迭代次数字段异常（文件损坏或被篡改）");
  }
  const salt = raw.subarray(9, 25);
  const iv = raw.subarray(25, 37);
  const body = raw.subarray(37);
  const key = crypto.pbkdf2Sync(String(masterKey), salt, iterations, 32, "sha512");
  const tag = body.subarray(body.length - 16);
  const ciphertext = body.subarray(0, body.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]); // tag 不符在此抛错
  const obj = JSON.parse(plain.toString("utf8"));
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("解密结果不是配置对象");
  return obj;
}

/**
 * 读取并解析明文 publish.json；损坏（BOM/尾逗号/写了一半/无权限）→ 打印文件路径
 * 与原因并返回 null，让调用方走「配置缺失 + 模板指引」分支，而不是把裸
 * SyntaxError 抛给 main() 的兜底（serve 路径任务直接 failed 只剩堆栈）。
 */
function readPlainPublishConfig(p) {
  let raw;
  try {
    raw = fs.readFileSync(p, "utf8");
  } catch (e) {
    console.error(`[publish] ${p} 读取失败: ${e.message}（按配置缺失处理；配置模板见下方输出）`);
    return null;
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    console.error(`[publish] ${p} 带 UTF-8 BOM（被记事本等编辑器保存过）—— JSON 无法解析，请用无 BOM 的 UTF-8 重新保存该文件`);
    return null;
  }
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    console.error(`[publish] ${p} 解析失败: ${e.message}（常见原因: 尾逗号/少引号/只写了一半；修复或删除该文件后重试，配置模板见下方输出）`);
    return null;
  }
}

/**
 * 读取发布配置: 工作区 publish.json（或加密的 publish.json.enc）为基础，
 * 同名环境变量逐项覆盖。返回 null 表示未配置/不可用（调用方应打印模板并退出）。
 * minioPrefix 等取值不合法时直接抛错（明确报错退出，而不是带着危险值继续）。
 */
/** 明文迁移提示每进程只打一次的哨兵（见 loadPublishConfig 内注释） */
let _plainHintShown = false;

export function loadPublishConfig(wsRoot) {
  let fileCfg = null;
  const plainPath = path.join(wsRoot, PUBLISH_CONFIG_FILE);
  const encPath = path.join(wsRoot, PUBLISH_CONFIG_ENC_FILE);
  const masterKey = process.env.DOUBAO_PUBLISH_MASTER_KEY || "";

  if (fs.existsSync(encPath)) {
    if (!masterKey) {
      console.error(`[publish] 检测到加密配置 ${encPath}，但未设置 DOUBAO_PUBLISH_MASTER_KEY —— 无法解密（主口令丢失则加密配置无法恢复，只能删除后重配）`);
      return null;
    }
    try {
      fileCfg = decryptPublishConfig(fs.readFileSync(encPath, "utf8"), masterKey);
    } catch (e) {
      // 解密失败绝不回退读旧明文: 否则加密形同虚设
      console.error(`[publish] ${encPath} 解密失败: ${e.message} —— 最常见原因是主口令错误（DOUBAO_PUBLISH_MASTER_KEY）；按配置缺失处理，绝不回退读取明文`);
      return null;
    }
  } else if (fs.existsSync(plainPath)) {
    fileCfg = readPlainPublishConfig(plainPath);
    if (fileCfg === null) return null;
    if (masterKey) {
      // 迁移: 明文 → 加密。加密落盘 + 往返校验一致后才删除明文；失败保留明文照常工作。
      try {
        const encText = encryptPublishConfig(fileCfg, masterKey);
        fs.writeFileSync(encPath, encText + "\n", "utf8");
        const roundtrip = decryptPublishConfig(encText, masterKey);
        if (JSON.stringify(roundtrip) !== JSON.stringify(fileCfg)) throw new Error("加密往返校验不一致");
        fs.unlinkSync(plainPath);
        console.error(`[publish] 凭据已加密迁移: ${plainPath} → ${encPath}（明文已删除）。主口令来自 DOUBAO_PUBLISH_MASTER_KEY —— 请妥善保管，丢失后加密配置无法恢复`);
      } catch (e) {
        console.error(`[publish] publish.json 加密迁移失败: ${e.message}（保留明文文件，本次按明文继续）`);
      }
    } else {
      // 每进程只提示一次（编排层一次发布可能多次读配置，重复提示只会淹没日志 —— 门禁输出实测出现两遍）
      if (!_plainHintShown) {
        _plainHintShown = true;
        console.error(`[publish] 提示: publish.json 目前是明文凭据（WP 应用密码 / MinIO Secret Key）。设置环境变量 DOUBAO_PUBLISH_MASTER_KEY 后再运行一次 publish，即自动迁移为加密的 ${PUBLISH_CONFIG_ENC_FILE}`);
      }
    }
  }

  const cfg = { ...(fileCfg || {}) };
  for (const [k, env] of Object.entries(PUBLISH_ENV_MAP)) {
    const v = process.env[env];
    if (v) cfg[k] = v;
  }
  const need = ["wpUrl", "wpUser", "wpAppPassword", "minioEndpoint", "minioBucket", "minioAccessKey", "minioSecretKey"];
  const missing = need.filter((k) => !String(cfg[k] || "").trim());
  if (missing.length) return null;

  // minioPrefix 分段校验（此前只去首尾斜杠）: "../other-bucket" 这类值会被 new URL
  // 规范化后写到配置桶之外的路径，必须在配置层就拦下；空段（a//b）同样拒绝 ——
  // 空段会让对象 key 含 "//"，经代理规范化后语义漂移。
  let prefix = String(cfg.minioPrefix ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!prefix) prefix = "dev/202610/blog";
  const allSegs = prefix.split("/");
  const badSeg = allSegs.find((s) => s === "" || s === "." || s === ".." || s.includes("\\") || /[\u0000-\u001f\u007f]/.test(s));
  if (badSeg !== undefined) {
    throw new Error(`发布配置错误: minioPrefix 段不合法（"${cfg.minioPrefix}" → 段 "${badSeg === "" ? "(空段)" : badSeg}"）—— 每段须非空、不等于 . 或 ..、不含反斜杠与控制字符`);
  }
  cfg.minioPrefix = allSegs.join("/");

  cfg.wpStatus = ["publish", "draft", "pending", "private"].includes(cfg.wpStatus) ? cfg.wpStatus : "publish";
  cfg.wpEditorType = cfg.wpEditorType === "classic" ? "classic" : "blocks";
  cfg.allowPrivateImages = cfg.allowPrivateImages === true || String(cfg.allowPrivateImages).toLowerCase() === "true";
  cfg.imageMaxBytes = Math.max(1024, Number(cfg.imageMaxBytes) || 20971520);
  cfg.minioPublicBase = String(cfg.minioPublicBase || "").replace(/\/+$/, "") ||
    `${String(cfg.minioEndpoint).replace(/\/+$/, "")}/${cfg.minioBucket}`;
  cfg.wpUrl = String(cfg.wpUrl).replace(/\/+$/, "");
  // 出站超时拆档: 普通请求与 PUT/大对象上传分开计预算，允许 publish.json 覆盖
  cfg.fetchTimeoutMs = Math.max(1_000, Number(cfg.fetchTimeoutMs) || FETCH_TIMEOUT_MS);
  cfg.fetchTimeoutPutMs = Math.max(cfg.fetchTimeoutMs, Number(cfg.fetchTimeoutPutMs) || FETCH_TIMEOUT_MS_PUT);
  cfg.bodyReadTimeoutMs = Math.max(1_000, Number(cfg.bodyReadTimeoutMs) || BODY_READ_TIMEOUT_MS);
  // 图片落点路由与私有桶
  cfg.imageTarget = ["auto", "wp-media", "minio"].includes(String(cfg.imageTarget)) ? String(cfg.imageTarget) : "auto";
  cfg.minioPrivateBucket = cfg.minioPrivateBucket === true || String(cfg.minioPrivateBucket).toLowerCase() === "true";
  cfg.minioPresignExpiresSec = Math.min(604_800, Math.max(60, Number(cfg.minioPresignExpiresSec) || 3600));
  // 本地图片额外白名单根（显式配置项；不再隐式信任 process.cwd()）
  cfg.allowExtraImageRoots = Array.isArray(cfg.allowExtraImageRoots) ? cfg.allowExtraImageRoots.map(String) : [];
  return cfg;
}

/* ================= SSRF 防护与出站超时 ================= */

/** 出站请求统一 UA（与 Python publish_wp.py 同值）—— 对 UA 做拦截的 WP 安全插件/WAF/CDN 下双端行为一致 */
export const PUBLISH_UA = "doubao-session-tool-publish/1.0";

/** 出站超时拆档: GET/REST 一档，PUT/大对象上传更大一档（弱网上传大图不再挤占同一预算） */
export const FETCH_TIMEOUT_MS = 60_000;
export const FETCH_TIMEOUT_MS_PUT = 180_000;
/** 响应体读取阶段单独计时（传输完成 ≠ 响应体读完） */
export const BODY_READ_TIMEOUT_MS = 60_000;

/* --- IP 字面量私网判定（纯函数，可单测） --- */

function ipv4ToUint32(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((n) => n > 255)) return null;
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

// [网络地址, 前缀长] —— 0.0.0.0/8（含未指定）、10/8、100.64/10（CGNAT）、127/8、
// 169.254/16（链路本地/云元数据 169.254.169.254）、172.16/12、192.168/16
const PRIVATE_V4_RANGES = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16],
];

function ipv4InPrivate(u32) {
  for (const [base, bits] of PRIVATE_V4_RANGES) {
    const b = ipv4ToUint32(base);
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    if ((u32 & mask) === (b & mask)) return true;
  }
  return false;
}

/** 展开 IPv6 字面量为 16 字节（:: 缩零补齐；::ffff:1.2.3.4 的点分尾巴折成 2 组；非法字面量抛错） */
function expandIpv6(s) {
  if (net.isIP(s) !== 6) throw new Error(`非 IPv6 字面量: ${s}`);
  let head = s;
  let tail = "";
  const dc = s.indexOf("::");
  if (dc >= 0) {
    head = s.slice(0, dc);
    tail = s.slice(dc + 2);
  }
  const seg = (part) => (part === "" ? [] : part.split(":"));
  const groups = [...seg(head), ...seg(tail)];
  // IPv4-mapped/compatible 的点分十进制尾巴（::ffff:127.0.0.1）: 4 个十进制段折成 2 个 16 位组
  if (groups.length && groups[groups.length - 1].includes(".")) {
    const q = groups.pop().split(".");
    if (q.length !== 4 || q.some((x) => !/^\d{1,3}$/.test(x)) || q.map(Number).some((x) => x > 255)) {
      throw new Error(`IPv4 尾段非法: ${s}`);
    }
    const n4 = q.map(Number);
    // 折成 16 位组后必须以十六进制字符串回填（下方统一按 hex 解析）
    groups.push(((n4[0] << 8) | n4[1]).toString(16), ((n4[2] << 8) | n4[3]).toString(16));
  }
  groups.splice(dc >= 0 ? seg(head).length : groups.length, 0, ...Array(8 - groups.length).fill("0"));
  if (groups.length !== 8) throw new Error(`IPv6 组数异常: ${s}`);
  const bytes = [];
  for (const g of groups) {
    const n = parseInt(g || "0", 16);
    if (Number.isNaN(n) || n < 0 || n > 0xffff) throw new Error(`IPv6 组非法: ${g}`);
    bytes.push((n >> 8) & 0xff, n & 0xff);
  }
  return bytes;
}

function isPrivateIPv6(bytes) {
  if (bytes.every((b) => b === 0)) return true; // ::（未指定地址）
  if (bytes[15] === 1 && bytes.slice(0, 15).every((b) => b === 0)) return true; // ::1
  const innerV4 = () => ipv4InPrivate(((bytes[12] << 24) | (bytes[13] << 16) | (bytes[14] << 8) | bytes[15]) >>> 0);
  // IPv4-mapped（::ffff:0:0/96）: byte0..9 全零 + byte10/11 = ff —— 覆盖 [::ffff:127.0.0.1]、
  // [::ffff:7f00:1]、::ffff:169.254.169.254（云元数据）等绕过形态，内嵌 IPv4 走 v4 判定
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return innerV4();
  // IPv4-compatible（::a.b.c.d，已废弃但仍被接受）: byte0..11 全零
  if (bytes.slice(0, 12).every((b) => b === 0)) return innerV4();
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7（ULA，含 fd00::/8）
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10（链路本地）
  return false;
}

/**
 * 私网/本机地址判定（SSRF 防护第一层，纯字面量判定）:
 *   - 本地域名（localhost/.localhost/.local/.internal）
 *   - IPv4 字面量: 私网段 + CGNAT + 链路本地（严格点分十进制；非标准写法如 2130706433/
 *     0x7f.0.0.1/127.1 在调用点已被 new URL() 归一化成点分十进制，见 WHATWG URL 规范）
 *   - IPv6 字面量: ::、::1、fc00::/7、fe80::/10、IPv4-mapped/compatible 内嵌 v4
 * 域名（含 IPv6 非字面量）返回 false —— 由 assertPublicHttpUrl 的 DNS 落点校验兜底。
 */
export function isPrivateHost(hostname) {
  let h = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!h) return true;
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  const v4 = ipv4ToUint32(h);
  if (v4 !== null) return ipv4InPrivate(v4);
  if (net.isIP(h) === 6) {
    try { return isPrivateIPv6(expandIpv6(h)); } catch { return true; } // 解析不了的字面量 fail-closed
  }
  return false;
}

/**
 * 解析并校验出站主机（SSRF 防护第二层），返回本次「已验证」的落点 IP:
 *   - 协议必须 http(s)；主机先做字面量私网判定；
 *   - 是域名则 DNS 解析，任意落点 IP 命中私网/本机段即拒绝 —— fail-closed
 *     （解析失败/解析不到也拒绝）。resolver 可注入供离线单测。
 * S2（DNS rebinding）修复的关键: 调用方必须把返回的 pinned IP 传给实际建连
 * （pinnedRequest 的自定义 lookup），让「校验用的解析」与「建连用的解析」成为
 * 同一次 —— undici/fetch 的独立二次解析被彻底绕开，TTL=0 翻转不再有窗口。
 */
async function resolvePublicHost(u, { resolver = null } = {}) {
  let parsed;
  try { parsed = new URL(u); } catch { throw new Error(`URL 无法解析: ${u}`); }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error(`仅允许 http(s) 请求: ${u}`);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isPrivateHost(host)) {
    throw new Error(`私网/本机地址默认拒绝（SSRF 防护；如确有内网图源请在 publish.json 设 allowPrivateImages: true）: ${host}`);
  }
  let pinned = null;
  const literalFamily = net.isIP(host);
  if (literalFamily !== 0) {
    pinned = { ip: host, family: literalFamily }; // IP 字面量: 建连即该地址，无二次解析问题
  } else {
    let addrs;
    try {
      const lookup = resolver || dnsPromises.lookup;
      addrs = await lookup(host, { all: true, verbatim: true });
    } catch (e) {
      throw new Error(`域名解析失败，拒绝请求（SSRF fail-closed）: ${host} — ${e.message}`);
    }
    if (!Array.isArray(addrs) || !addrs.length) {
      throw new Error(`域名解析不到任何地址，拒绝请求（SSRF fail-closed）: ${host}`);
    }
    const bad = addrs.find((a) => isPrivateHost(String(a?.address || "")));
    if (bad) throw new Error(`域名解析到私网/本机地址，拒绝请求（SSRF 防护）: ${host} → ${bad.address}`);
    pinned = { ip: addrs[0].address, family: addrs[0].family || (String(addrs[0].address).includes(":") ? 6 : 4) };
  }
  return { parsed, host, pinned };
}

/** 兼容导出: 只需「URL 可出站」判定时使用（pinned 见 resolvePublicHost） */
export async function assertPublicHttpUrl(u, { resolver = null } = {}) {
  const { parsed } = await resolvePublicHost(u, { resolver });
  return parsed;
}

/**
 * 固定 IP 的底层请求（S2 修复核心）: 自定义 lookup 恒返回「校验时解析到的那个 IP」，
 * TCP 建连不再触发第二次 DNS 解析 —— 校验与连接之间没有可被翻转的时间窗。
 * Host 头与 TLS SNI/证书校验仍按原域名（servername 显式传回 hostname）。
 * 连接失败按失败处理，绝不回退重新解析（fail-closed）。
 */
function pinnedRequest(target, { method = "GET", headers = {}, pinned, timeoutMs = FETCH_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(target); } catch (e) { reject(new Error(`URL 无法解析: ${target}`)); return; }
    if (!/^https?:$/.test(u.protocol)) { reject(new Error(`仅支持 http(s) 连接: ${target}`)); return; }
    const req = (u.protocol === "https:" ? https : http).request(u, {
      method,
      headers,
      lookup: (hostname, options, callback) => callback(null, pinned.ip, pinned.family),
      servername: u.hostname,
    }, (res) => resolve(wrapNodeResponse(res)));
    req.on("error", reject);
    req.setTimeout(Math.max(1000, timeoutMs), () => req.destroy(new Error(`连接/响应超时（${timeoutMs}ms）: ${target}`)));
    req.end();
  });
}

/** 把 node:http/https 的 IncomingMessage 包装成与 fetch Response 同形的最小对象 */
function wrapNodeResponse(res) {
  const body = Readable.toWeb(res);
  return {
    ok: res.statusCode >= 200 && res.statusCode < 300,
    status: res.statusCode,
    headers: {
      get: (k) => {
        const v = res.headers[String(k).toLowerCase()];
        return v === undefined ? null : Array.isArray(v) ? v.join(", ") : String(v);
      },
    },
    body,
    text: async () => {
      const reader = body.getReader();
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

/** fetch + 统一出站超时。调用方 opts 已带 signal（fetchPublicUrl 的逐跳 signal）时尊重之，
 *  不再被第三参 timeoutMs 覆盖 —— 否则图片下载的 fetch 阶段预算恒为 FETCH_TIMEOUT_MS，
 *  fetchPublicUrl 传入的逐跳超时形同虚设（延迟 server 实测 400ms 预算下请求等满 2s 才返回）。 */
function fetchT(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  return fetch(url, { ...opts, signal: opts.signal ?? AbortSignal.timeout(timeoutMs) });
}

/**
 * 远程资源抓取（SSRF 防护第三层 + S2 修复）: redirect 改 "manual" 自行逐跳跟随，
 * 每一跳（含 302 → 127.0.0.1 这类公网跳内网）都重跑「解析 → 校验 → 用同一 IP 建连」——
 * 默认路径经 pinnedRequest 固定 IP，DNS rebinding（校验后翻转 A 记录）无时间窗可钻。
 * fetchImpl 注入（测试桩/自定义实现）时保留旧语义，但不做 IP 固定 —— 仅用于离线测试。
 * allowPrivateImages=true 时显式担责，退回 redirect:"follow" 的直连语义。
 */
export async function fetchPublicUrl(src, { fetchImpl = null, timeoutMs = FETCH_TIMEOUT_MS, maxRedirects = 10, allowPrivateImages = false, resolver = null } = {}) {
  if (allowPrivateImages) {
    const f = fetchImpl || fetchT;
    return f(src, { headers: { "User-Agent": PUBLISH_UA }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  }
  let current = src;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { pinned } = await resolvePublicHost(current, { resolver });
    const res = fetchImpl
      ? await fetchImpl(current, { headers: { "User-Agent": PUBLISH_UA }, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) })
      : await pinnedRequest(current, { method: "GET", headers: { "User-Agent": PUBLISH_UA }, pinned, timeoutMs });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers?.get?.("location");
      if (!loc) return res;
      try { await res.body?.cancel?.(); } catch { /* 尽力释放上一跳连接 */ }
      current = new URL(loc, current).href; // 相对 Location 解析为绝对 URL 后下一跳重新校验+固定
      continue;
    }
    return res;
  }
  throw new Error(`重定向超过上限（${maxRedirects} 跳）: ${src}`);
}

/* ================= 通用小工具 ================= */

export function htmlEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function sha256hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

/** AWS URI 编码（RFC3986 严格版，SigV4 规范要求 !'()* 也要转义） */
function awsUriEncode(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/* ================= MinIO（S3 SigV4，path-style，零依赖） ================= */

/**
 * 计算 AWS Signature V4 Authorization 头。
 * 只覆盖本模块需要的场景: 单次请求、固定 payload（已算好哈希）、path-style。
 *
 * pathAlreadyEncoded=true: 调用方传入的 url 已按 awsUriEncode 严格编码
 * （minioObjectUrl 的产物）—— 此时 pathname 就是 canonical URI，绝不再编码，
 * 否则 % → %25 双重编码，MinIO 返回 SignatureDoesNotMatch(403)。默认 false
 * 保持旧行为（对 pathname 每段做一次编码），兼容自行拼 URL 的调用方。
 */
export function s3AuthorizationHeader({ method, url, pathAlreadyEncoded = false, extraHeaders = {}, payloadHash, accessKey, secretKey, region = "us-east-1", service = "s3", amzDate }) {
  const u = new URL(url);
  // path-style: key 里的每个段做 URI 编码，"/" 保留（S3 规范：不解码重编码，保持原始段即可）
  const canonicalUri = pathAlreadyEncoded
    ? (u.pathname || "/")
    : u.pathname.split("/").map((seg) => (seg ? awsUriEncode(seg) : "")).join("/") || "/";
  const pairs = [...u.searchParams.entries()]
    .map(([k, v]) => [awsUriEncode(k), awsUriEncode(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalQuery = pairs.map(([k, v]) => `${k}=${v}`).join("&");
  const h = { host: u.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  for (const [k, v] of Object.entries(extraHeaders)) h[k.toLowerCase()] = String(v);
  const names = Object.keys(h).sort();
  const canonicalHeaders = names.map((n) => `${n}:${String(h[n]).trim()}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [method.toUpperCase(), canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(Buffer.from(canonicalRequest, "utf8"))].join("\n");
  const kDate = hmac(Buffer.from("AWS4" + secretKey, "utf8"), dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmac(kSigning, stringToSign).toString("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/**
 * MinIO 对象 URL（path-style）。签名与请求路径共用同一份「原始 key 段」:
 * canonicalUri 用原始段做 awsUriEncode，请求 URL 也用同一份编码结果 —— 消除
 * 双重编码（此前 URL 侧 encodeURIComponent、签名侧又对已编码 pathname 再
 * awsUriEncode，prefix 含中文/空格/% 时请求路径与 canonical URI 不一致，
 * MinIO 直接 403）。publicUrl 是给正文用的匿名直链，用浏览器标准的
 * encodeURIComponent 形式。
 */
export function minioObjectUrl(cfg, key) {
  const endpoint = String(cfg.minioEndpoint).replace(/\/+$/, "");
  const rawSegs = String(key).split("/").filter((s) => s !== "");
  const encSegs = [String(cfg.minioBucket), ...rawSegs].map(awsUriEncode);
  const url = `${endpoint}/${encSegs.join("/")}`;
  const publicUrl = `${cfg.minioPublicBase}/${rawSegs.map(encodeURIComponent).join("/")}`;
  return { url, publicUrl, canonicalUri: `/${encSegs.join("/")}` };
}

/**
 * SigV4 预签名 GET URL（私有桶短时效直链）: 签名放查询串，无需 Authorization 头。
 * 传入的 url 须为 minioObjectUrl 产物（路径已严格编码）。
 */
export function s3PresignedUrl({ url, expiresInSec = 3600, accessKey, secretKey, region = "us-east-1", service = "s3", amzDate }) {
  const u = new URL(url);
  const now = amzDate || new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dateStamp = now.slice(0, 8);
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const q = u.searchParams;
  q.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  q.set("X-Amz-Credential", `${accessKey}/${scope}`);
  q.set("X-Amz-Date", now);
  q.set("X-Amz-Expires", String(Math.max(1, Math.min(604_800, Math.floor(Number(expiresInSec) || 3600)))));
  q.set("X-Amz-SignedHeaders", "host");
  const pairs = [...q.entries()]
    .map(([k, v]) => [awsUriEncode(k), awsUriEncode(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalRequest = ["GET", u.pathname, pairs.map(([k, v]) => `${k}=${v}`).join("&"), `host:${u.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", now, scope, sha256hex(Buffer.from(canonicalRequest, "utf8"))].join("\n");
  const kDate = hmac(Buffer.from("AWS4" + secretKey, "utf8"), dateStamp);
  const kSigning = hmac(hmac(hmac(kDate, region), service), "aws4_request");
  q.set("X-Amz-Signature", hmac(kSigning, stringToSign).toString("hex"));
  return u.href;
}

/**
 * 上传一个对象到 MinIO；已存在则直接复用（绝不覆盖）。
 * 幂等性由调用方保证: key 里含内容哈希，同图同 key。
 * 返回 { url, existed, key }。私有桶（cfg.minioPrivateBucket）跳过匿名探测/复核
 * （匿名 GET 必然 403），URL 由调用方按需转预签名。
 */
export async function minioUploadIfAbsent(cfg, key, body, contentType, { fetchImpl = fetchT } = {}) {
  const { url, publicUrl } = minioObjectUrl(cfg, key);
  const getTimeout = Number(cfg.fetchTimeoutMs) || FETCH_TIMEOUT_MS;
  const putTimeout = Math.max(getTimeout, Number(cfg.fetchTimeoutPutMs) || FETCH_TIMEOUT_MS_PUT);
  // 1) 匿名 GET 探测是否已存在（developer 桶对 dev/YYYYMM/* 开了匿名读；私有桶跳过）
  if (!cfg.minioPrivateBucket) {
    try {
      const probe = await fetchImpl(publicUrl, { method: "GET" }, getTimeout);
      if (probe.ok) return { url: publicUrl, key, existed: true };
      if (probe.status !== 404 && probe.status !== 403) {
        throw new Error(`MinIO 存在性探测返回 ${probe.status}`);
      }
    } catch (e) {
      if (e instanceof TypeError) throw new Error(`MinIO 不可达: ${e.message}`);
      throw e;
    }
  }
  // 2) SigV4 PUT 上传（显式 Content-Type；body 定长；请求路径已严格编码 → 签名侧不再二次编码）
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const payloadHash = sha256hex(body);
  const authorization = s3AuthorizationHeader({
    method: "PUT", url, pathAlreadyEncoded: true, payloadHash,
    accessKey: cfg.minioAccessKey, secretKey: cfg.minioSecretKey,
    amzDate, extraHeaders: { "content-type": contentType },
  });
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: {
      "Authorization": authorization,
      "User-Agent": PUBLISH_UA,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": payloadHash,
      "Content-Type": contentType,
      "Content-Length": String(body.length),
    },
    body: new Uint8Array(body),
  }, putTimeout);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`MinIO PUT ${key} -> ${res.status}: ${text.slice(0, 200)}`);
  }
  // 3) 匿名 GET 复核（同时确认桶策略允许直链读取；私有桶跳过）
  if (!cfg.minioPrivateBucket) {
    const verify = await fetchImpl(publicUrl, { method: "GET" }, getTimeout);
    if (!verify.ok) {
      throw new Error(`MinIO 上传后匿名直链校验失败（GET ${publicUrl} -> ${verify.status}）—— 检查桶策略是否覆盖 ${key.split("/").slice(0, 2).join("/")}/*，或设 minioPrivateBucket: true 改用预签名 URL`);
    }
  }
  return { url: publicUrl, key, existed: false };
}

/* ================= 图片引用提取与解析 ================= */

const MD_IMAGE_RE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;

/** 从 Markdown 全文提取图片引用（含未知块 JSON 片段里的 URL 启发式救援；先剥离代码块，B7） */
export function collectImageRefs(md) {
  const refs = new Map(); // src -> {alt}
  const clean = stripCodeForImages(md);
  for (const m of clean.matchAll(MD_IMAGE_RE)) {
    const src = m[2].trim();
    if (src && !refs.has(src)) refs.set(src, { alt: m[1].trim(), src });
  }
  // 未知块兜底: `> ⚠️ 未支持的块类型：...（原始片段：{...}）` 里的 JSON 常含图片 URL。
  // 只认出现在名为 *image* 的键后面的 URL，或以图片扩展名结尾的 URL，避免把搜索结果链接误当图片。
  const rawJsonRe = /([a-zA-Z_]*[iI]mage[a-zA-Z_]*)\\?"?\s*:\s*\\?"((?:https?:)?\/\/[^"\\\s)（]+)/g;
  for (const m of clean.matchAll(rawJsonRe)) {
    const src = m[2].replace(/\\u002F/g, "/").trim();
    if (src && !refs.has(src)) refs.set(src, { alt: "", src });
  }
  // 兜底: 裸露的图片扩展名 URL。(?<!\]\(\s*(?:https?:)?) 排除 Markdown 链接上下文 ——
  // [文档](https://e.com/manual.png) 是链接不是图片，此前会被误收（白费一次下载与上传、
  // manifest 的 images 计数虚高）；断言同时覆盖从 "https:" 起匹配与从 "//" 起匹配两种位置。
  // (?<!...) 变长后顾断言 V8 原生支持。
  const extRe = /(?<!\]\(\s*(?:https?:)?)((?:https?:)?\/\/[^\s"'\\）()]+\.(?:png|jpe?g|webp|gif|avif|bmp)(?:\?[^\s"'\\）()]*)?)/gi;
  for (const m of clean.matchAll(extRe)) {
    const src = m[1];
    if (!refs.has(src)) refs.set(src, { alt: "", src });
  }
  return [...refs.values()];
}

const EXT_BY_CT = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "image/bmp": "bmp",
};
const CT_BY_EXT = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  gif: "image/gif", avif: "image/avif", bmp: "image/bmp",
};

function extFromUrl(src) {
  // svg 也要识别: 此前正则无 svg 分支，本地 .svg 被默认成 png 以匿名直链发布
  const m = /\.(png|jpe?g|webp|gif|avif|bmp|svg)(?:$|[?#])/i.exec(src);
  return m ? m[1].toLowerCase().replace("jpeg", "jpg") : null;
}

/** 剥离围栏代码与行内代码（B7：示例代码里的 ![]() 不参与图片提取） */
export function stripCodeForImages(md) {
  return String(md)
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ");
}

const SVG_REJECT_MSG = "SVG 图片拒绝转存（可携带脚本，匿名直链有风险）；已保留原 URL";
const MARKUP_REJECT_MSG = "HTML/可执行标记拒绝转存（对象直链被浏览器嗅探渲染会构成 MinIO 源存储型 XSS）；已保留原 URL";

/** SVG/XML 魔数嗅探: 读前 512 字节 —— 含 <svg 或以 <?xml 开头即拒。
 *  只信魔数不信 Content-Type/扩展名，顺带挡住「扩展名 .png、内容是 HTML」的造假输入。 */
export function looksLikeSvgOrXml(buf) {
  const head = buf.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return head.includes("<svg") || head.startsWith("<?xml");
}

/** 通用可执行标记黑名单（S3 修复）: 头 512 字节内出现 HTML/脚本类标记即拒 ——
 *  覆盖 <!DOCTYPE html、<html、<body onload、<script、<iframe、<object、<embed
 *  （不区分大小写、跳过 BOM/前导空白）。响应方声称 image/png 或 application/octet-stream
 *  也照样拒: 对象直链无 nosniff 时浏览器顶层导航会按 HTML 嗅探渲染。 */
export function looksLikeExecutableMarkup(buf) {
  const head = buf.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (head.startsWith("<?xml") || head.includes("<svg")) return true;
  if (/<!\s*doctype\s+html/.test(head)) return true;
  return /<\s*(script|iframe|object|embed|body|html)\b/.test(head);
}

/** 图像魔数白名单（正向判定，只认字节不认声明，S3 修复）: 返回 { ext, contentType } 或 null。
 *  命中后 contentType/扩展名一律以魔数为准 —— 响应方声明仅作参考，杜绝按声明误命名/误存。 */
export function imageMagicType(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: "png", contentType: "image/png" }; // \x89PNG\r\n\x1a\n
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  if (buf.length >= 6) {
    const six = buf.subarray(0, 6).toString("ascii");
    if (six === "GIF87a" || six === "GIF89a") return { ext: "gif", contentType: "image/gif" };
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return { ext: "webp", contentType: "image/webp" };
  }
  if (buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp"
    && ["avif", "avis"].includes(buf.subarray(8, 12).toString("ascii"))) {
    return { ext: "avif", contentType: "image/avif" };
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ext: "bmp", contentType: "image/bmp" };
  }
  return null;
}

/** 字节级安全检查（本地/远程统一，判定收敛到读字节后、上传前同一处）:
 *  ① SVG（CT 或引用）一律拒传；② HTML/可执行标记魔数一律拒传（S3）；
 *  ③ 图像魔数白名单不命中即拒 —— 不再信任响应方声明的 image/* 或 application/octet-stream；
 *  ④ 命中白名单后 contentType/扩展名以魔数为准。 */
function inspectImageBytes(buf, { ct = "", ext = null, src = "" } = {}) {
  if (ct === "image/svg+xml") return { error: SVG_REJECT_MSG };
  if (looksLikeSvgOrXml(buf)) {
    return { error: `${SVG_REJECT_MSG}（魔数嗅探命中，不信任扩展名与 Content-Type${ct ? `: ${ct}` : ""}）: ${src}` };
  }
  if (ext === "svg") return { error: SVG_REJECT_MSG };
  if (looksLikeExecutableMarkup(buf)) {
    return { error: `${MARKUP_REJECT_MSG}（魔数嗅探命中，不信任声明的 Content-Type${ct ? `: ${ct}` : "（缺失）"}）: ${src}` };
  }
  const magic = imageMagicType(buf);
  if (!magic) {
    return { error: `图片魔数不在白名单（PNG/JPEG/GIF/WebP/AVIF/BMP），不信任响应方声明的 Content-Type${ct ? `（${ct}）` : "（缺失）"}，拒绝转存: ${src}` };
  }
  return { bytes: buf, contentType: magic.contentType, ext: magic.ext };
}

/**
 * 分块读响应体，累计超过 maxBytes 立即 cancel 中止 —— 不再把超大/无限响应体
 * arrayBuffer 全量读进内存后才判大小（实测 64MB 响应体峰值 RSS +283MB）。
 * 兼容无 body 的 Response（老运行时/测试桩）: 退回 arrayBuffer 一次性读取。
 */
async function readBodyWithCap(res, maxBytes, timeoutMs = BODY_READ_TIMEOUT_MS) {
  const oversize = (n) => ({ error: `图片超过大小上限（${n} > ${maxBytes}）` });
  const reader = res?.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;
  if (!reader) {
    if (res && typeof res.arrayBuffer === "function") {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) return oversize(buf.length);
      return { buf };
    }
    return { error: "响应体不可读取（无 body 流）" };
  }
  const chunks = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) {
        try { await reader.cancel(); } catch { /* 尽力释放 */ }
        return { error: `图片下载超时（响应体读取超过 ${timeoutMs}ms）` };
      }
      let timer = null;
      const chunk = await Promise.race([
        reader.read(),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`图片下载超时（响应体读取超过 ${timeoutMs}ms）`)), left); }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      if (chunk.done) break;
      total += chunk.value ? chunk.value.byteLength : 0;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* 尽力释放 */ }
        return oversize(total);
      }
      chunks.push(Buffer.from(chunk.value));
    }
  } catch (e) {
    try { await reader.cancel(); } catch { /* 尽力释放 */ }
    return { error: `图片下载失败: ${e.message}` };
  }
  return { buf: Buffer.concat(chunks) };
}

/* ================= 远程图片临时目录卫生 =================
 * 转存链路为「下载 → 落临时文件 → 读回上传 → 释放」。卫生规则:
 *   ① 每个 URL 一个独立 mkdtemp 目录（互不踩踏）；
 *   ② 文件名做白名单替换（[\\/:*?"<>|] 与控制字符 → _，去前导点，限长）；
 *   ③ 引用计数保活 —— 同一 URL 复用同一目录，最后一个引用释放时才删除；
 *   ④ 清理只针对本 store 创建/跟踪的目录，绝不触碰别人的东西。
 */

const UNSAFE_NAME_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

export function createImageTempStore({ root } = {}) {
  const base = root || path.join(os.tmpdir(), "doubao-publish-img");
  fs.mkdirSync(base, { recursive: true });
  const entries = new Map(); // srcKey → { dir, file, refs }
  const srcKey = (src) => crypto.createHash("sha256").update(String(src)).digest("hex").slice(0, 32);
  const safeName = (src) => {
    let raw = "";
    try {
      raw = decodeURIComponent(path.basename(new URL(String(src)).pathname || "")) || "";
    } catch { raw = ""; }
    const safe = raw.replace(UNSAFE_NAME_RE, "_").replace(/^\.+/, "_").slice(0, 120).trim();
    return safe || "image";
  };
  return {
    root: base,
    acquire(src) {
      const k = srcKey(src);
      let e = entries.get(k);
      if (!e) {
        const dir = fs.mkdtempSync(path.join(base, "img-"));
        e = { dir, file: path.join(dir, safeName(src)), refs: 0 };
        entries.set(k, e);
      }
      e.refs++;
      return { dir: e.dir, file: e.file };
    },
    write(src, bytes) {
      const e = entries.get(srcKey(src));
      if (!e) throw new Error("temp store: 先 acquire() 再 write()");
      fs.writeFileSync(e.file, bytes);
      return e.file;
    },
    release(src) {
      const k = srcKey(src);
      const e = entries.get(k);
      if (!e) return;
      if (--e.refs <= 0) {
        try { fs.rmSync(e.dir, { recursive: true, force: true }); } catch { /* 尽力清理 */ }
        entries.delete(k);
      }
    },
    /** 任务结束兜底: 释放本 store 仍持有的全部目录（正常路径每个引用都该已 release） */
    dispose() {
      for (const [k, e] of entries) {
        try { fs.rmSync(e.dir, { recursive: true, force: true }); } catch { /* 尽力清理 */ }
        entries.delete(k);
      }
    },
  };
}

/**
 * 解析一个图片引用为字节与类型:
 *   - http(s) URL → 下载（限 imageMaxBytes，流式分块读 + 超限即断；SSRF: 字面量 +
 *     DNS 落点 + 逐跳重定向复核，allowPrivateImages 放开）
 *   - 本地路径 / file:// → 从磁盘读（依次尝试 baseDirs；realpath 必须落在允许根目录内，
 *     拒绝 ../ 逃逸；不再隐式信任 process.cwd()）
 * 失败返回 { error }，调用方决定回退策略（保留原 URL / 标记待重试 / 跳过）。
 * 传入 tempStore 时远程图片落独立临时目录并返回 { tempFile, fileName }（调用方负责 release）。
 */
export async function resolveImageBytes(ref, { baseDirs = [], extraImageRoots = [], imageMaxBytes = 20971520, fetchImpl = null, allowPrivateImages = false, fetchTimeoutMs = FETCH_TIMEOUT_MS, bodyReadTimeoutMs = BODY_READ_TIMEOUT_MS, tempStore = null, resolver = null } = {}) {
  let src = ref.src.trim();
  if (src.startsWith("file://")) {
    try {
      // Windows: file:///C:/x → pathname "/C:/x"，去掉盘符前导斜杠才是合法本地路径
      src = decodeURIComponent(new URL(src).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
    } catch { /* 保持原样 */ }
  }
  if (/^https?:\/\//i.test(src)) {
    let res;
    try {
      res = await fetchPublicUrl(src, { fetchImpl, timeoutMs: fetchTimeoutMs, allowPrivateImages, ...(resolver ? { resolver } : {}) });
    } catch (e) {
      return { error: e.message };
    }
    if (!res.ok) return { error: `下载失败 HTTP ${res.status}` };
    const ct = (res.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
    // 响应体读取阶段单独计时 + 累计超限立即中止
    const read = await readBodyWithCap(res, imageMaxBytes, bodyReadTimeoutMs);
    if (read.error) return read;
    let bytes = read.buf;
    let tempFile = null;
    let fileName = "";
    if (tempStore) {
      try {
        const t = tempStore.acquire(src);
        fs.writeFileSync(t.file, bytes);
        tempFile = t.file;
        fileName = path.basename(t.file);
        bytes = fs.readFileSync(t.file); // 落地后从临时文件读回（下载/上传解耦，任务结束无残留）
      } catch (e) {
        return { error: `图片临时目录写入失败: ${e.message}` };
      }
    }
    const ext = extFromUrl(src) || EXT_BY_CT[ct] || "jpg";
    const ins = inspectImageBytes(bytes, { ct, ext, src });
    if (ins.error) return ins;
    return { ...ins, ...(tempFile ? { tempFile, fileName } : {}) };
  }
  const candidates = path.isAbsolute(src)
    ? [src]
    : baseDirs.map((d) => path.resolve(d, src));
  const found = candidates.map((c) => ({ c, ok: fs.existsSync(c) && fs.statSync(c).isFile() })).find((x) => x.ok);
  if (!found) return { error: `本地文件不存在: ${src}（尝试过 ${candidates.join(", ")}）` };
  // 路径穿越封禁: realpath 必须仍落在某个允许根目录之内（显式 baseDirs + 可选
  // allowExtraImageRoots 白名单；不把 process.cwd() 隐式算作可信根 —— cwd 与
  // 工作区没有任何约束关系，从含目标文件的目录运行 publish 不能成为越界通道）。
  let real;
  try { real = fs.realpathSync(found.c); } catch { return { error: `本地文件不可解析: ${src}` }; }
  const roots = [...baseDirs, ...extraImageRoots].map((d) => {
    try { return fs.realpathSync(d).toLowerCase(); } catch { return null; }
  }).filter(Boolean);
  const realLow = real.toLowerCase();
  if (!roots.some((r) => realLow === r || realLow.startsWith(r + path.sep))) {
    return { error: `本地图片越界（拒绝工作区之外的文件）: ${src}` };
  }
  const buf = fs.readFileSync(real);
  if (buf.length > imageMaxBytes) return { error: `图片超过大小上限（${buf.length} > ${imageMaxBytes}）` };
  const ext = extFromUrl(src) || extFromUrl(real) || "png";
  const ins = inspectImageBytes(buf, { ext, src });
  if (ins.error) return ins;
  return { ...ins, fileName: path.basename(real) };
}

/* ================= 图片落点路由（按文档可见性） ================= */

/**
 * 图片落点路由: 私密文档的图片不进匿名可读桶 —— 默认（imageTarget=auto）下
 *   status=private →（minioPrivateBucket ? MinIO+短时效预签名 : WP 媒体库）
 *   其余           → MinIO 匿名直链（行为与旧版一致）
 * imageTarget=wp-media|minio 为显式强制（private + minio 时仍按私有桶给预签名）。
 */
export function resolveImageTarget(cfg, docStatus, override = null) {
  const t = String(override || cfg?.imageTarget || "auto").toLowerCase();
  const priv = String(docStatus) === "private";
  if (t === "wp-media") return "wp-media";
  if (t === "minio") return priv && cfg?.minioPrivateBucket ? "minio-presign" : "minio";
  return priv ? (cfg?.minioPrivateBucket ? "minio-presign" : "wp-media") : "minio";
}

/** 上传到 WP 媒体库（零依赖 FormData/Blob，Node ≥18）。返回 { id, url }。 */
export async function wpUploadMedia(cfg, { filename, bytes, contentType = "image/png" }, opts = {}) {
  const auth = Buffer.from(`${cfg.wpUser}:${cfg.wpAppPassword}`, "utf8").toString("base64");
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: contentType }), filename);
  const res = await (opts.fetchImpl || fetchT)(`${cfg.wpUrl}/wp-json/wp/v2/media`, {
    method: "POST",
    headers: {
      "Authorization": `Basic ${auth}`,
      "User-Agent": PUBLISH_UA,
      "Content-Disposition": `attachment; filename="${String(filename).replace(/[^\x20-\x7e]/g, "_")}"`,
    },
    body: form,
  }, Number(cfg.fetchTimeoutPutMs) || FETCH_TIMEOUT_MS_PUT);
  const text = await res.text().catch(() => "");
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok || !data || typeof data !== "object" || data.id === undefined) {
    throw new Error(`WordPress 媒体上传失败（POST /wp-json/wp/v2/media -> HTTP ${res.status}${data?.message ? `: ${data.message}` : ""}）`);
  }
  if (!data.source_url) throw new Error("WordPress 媒体上传响应缺少 source_url");
  return { id: data.id, url: data.source_url };
}

/** 编排层辅助: 图片结果里带 needRetry 标记 → 该文档本轮不发布，待修复后重试 */
export function imagesNeedRetry(images) {
  return Array.isArray(images) && images.some((i) => i && i.needRetry === true);
}

/**
 * 把一批图片引用转存到图片落点（MinIO 匿名直链 / 预签名 / WP 媒体库），
 * 返回 src → { url?, error?, needRetry?, key?, existed? } 映射
 * （MinIO key 含完整内容哈希 → 同图复用、绝不覆盖）。
 *
 * 失败语义（不再一律「保留原 URL 发布」）:
 *   - 私密文档（docStatus=private）或强制 wp-media: 失败图片带 needRetry: true，
 *     编排层应让该文档进待重试而不发布（私密内容配死链/外链泄露更糟）；
 *   - 公开文档: 保留原 URL 发布，但逐条显式告警（onLog）。
 * 任务结束（正常/异常）临时目录零残留: 每个引用 finally release + store.dispose 兜底。
 */
export async function transferImagesToMinio(cfg, refs, { baseDirs = [], docStatus = null, imageTarget = null, fetchImpl, onLog = () => {}, tempStore = null, resolver = null } = {}) {
  const out = new Map();
  const target = resolveImageTarget(cfg, docStatus, imageTarget);
  const strictImages = target === "wp-media" || String(docStatus) === "private"; // 失败即待重试
  const store = tempStore || createImageTempStore();
  const ownStore = !tempStore;
  const failed = [];
  try {
    for (const ref of refs) {
      const src = ref.src;
      try {
        const r = await resolveImageBytes(ref, {
          baseDirs,
          extraImageRoots: cfg.allowExtraImageRoots || [],
          imageMaxBytes: cfg.imageMaxBytes,
          allowPrivateImages: !!cfg.allowPrivateImages,
          fetchTimeoutMs: cfg.fetchTimeoutMs,
          bodyReadTimeoutMs: cfg.bodyReadTimeoutMs,
          tempStore: store,
          ...(resolver ? { resolver } : {}),
          ...(fetchImpl ? { fetchImpl } : {}),
        });
        if (r.error) {
          out.set(src, strictImages ? { error: r.error, needRetry: true } : { error: r.error });
          failed.push(src);
          onLog(`[img] 解析失败${strictImages ? "（本文档标记待重试，暂不发布）" : "（保留原 URL 发布）"}: ${src} — ${r.error}`);
          continue;
        }
        const bytes = r.bytes ?? (r.tempFile ? fs.readFileSync(r.tempFile) : null);
        if (!bytes) throw new Error("图片字节不可用");
        if (target === "wp-media") {
          const filename = r.fileName || `${sha256hex(bytes).slice(0, 32)}.${r.ext}`;
          const media = await wpUploadMedia(cfg, { filename, bytes, contentType: r.contentType }, { fetchImpl });
          out.set(src, { url: media.url, key: filename, wpMediaId: media.id });
          onLog(`[img] 已上传到 WP 媒体库（私密文档不走匿名桶）: ${media.url}`);
          continue;
        }
        const digest = sha256hex(bytes); // 完整 64 位十六进制（16 位截断的生日攻击成本仅 ~2^32）
        const key = `${cfg.minioPrefix}/${digest}.${r.ext}`;
        const up = await minioUploadIfAbsent(cfg, key, bytes, r.contentType, { fetchImpl });
        if (target === "minio-presign" || cfg.minioPrivateBucket) {
          const signed = s3PresignedUrl({ url: up.url, expiresInSec: cfg.minioPresignExpiresSec, accessKey: cfg.minioAccessKey, secretKey: cfg.minioSecretKey });
          out.set(src, { url: signed, key, existed: up.existed, presigned: true });
          onLog(`[img] ${up.existed ? "已存在，复用" : "已上传"}（私有桶，返回 ${cfg.minioPresignExpiresSec}s 预签名 URL）: ${key}`);
        } else {
          out.set(src, { url: up.url, key, existed: up.existed });
          onLog(`[img] ${up.existed ? "已存在，复用" : "已上传"}: ${up.url}`);
        }
      } catch (e) {
        out.set(src, strictImages ? { error: e.message, needRetry: true } : { error: e.message });
        failed.push(src);
        onLog(`[img] 转存失败${strictImages ? "（本文档标记待重试，暂不发布）" : "（保留原 URL 发布）"}: ${src} — ${e.message}`);
      } finally {
        try { store.release(src); } catch { /* 尽力清理 */ }
      }
    }
  } finally {
    if (ownStore) store.dispose();
  }
  if (failed.length && !strictImages) {
    onLog(`[img] ${failed.length} 张图片转存失败，正文将保留原 URL 发布: ${failed.join(", ")}`);
  }
  return out;
}

/* ================= Markdown → Gutenberg 块 ================= */

/* --- 行内转换: 先整体转义 HTML，再按 Markdown 语法还原受限的行内标签 --- */

function inlineMdToHtml(text, imgMap) {
  const protect = [];
  const stash = (html) => { protect.push(html); return `\u0000${protect.length - 1}\u0000`; };
  let s = htmlEscape(text);
  // 1) 行内代码优先保护（其内容不再参与其它转换）
  s = s.replace(/`([^`]+)`/g, (_, c) => stash(`<code>${c}</code>`));
  // 2) 图片: ![alt](src) → <img>（URL 经 imgMap 重写；独立成行的图片在上层已拆为 wp:image 块）
  // 增补轮三（与 Python _img_src_allowed 逐分支对齐）: imgMap 映射出的受控 URL（MinIO/WP 媒体库）
  // 直接放行；未映射的原始 src 走 safe_href 同款不变量 —— 只放行 http(s) 与协议相对 //host，
  // javascript:/data:/裸相对路径一律拒绝，降级为纯文本 alt（此前 img src 不过 scheme 闸，
  // javascript:/data: 可原样进入发布 HTML，发布出去的就是公开页面）。
  s = s.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_, alt, src) => {
    const raw = src.trim();
    const mapped = imgMap?.get(raw)?.url;
    if (mapped) return stash(`<img src="${htmlEscape(mapped)}" alt="${htmlEscape(alt)}" />`);
    let u = raw;
    if (u.startsWith("//")) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) return stash(htmlEscape(alt));
    return stash(`<img src="${htmlEscape(u)}" alt="${htmlEscape(alt)}" />`);
  });
  // 3) 链接: 只放行 http(s)/相对路径，其它 scheme 降级为纯文本（与导出 HTML 的 safeHref 同思路）
  s = s.replace(/\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_, t, u) => {
    const url = u.trim();
    return /^(https?:\/\/|\/|#)/i.test(url) ? `<a href="${htmlEscape(url)}" rel="noreferrer">${t}</a>` : t;
  });
  // 4) 强调/删除线
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // 5) 换行 → <br>
  s = s.replace(/\r?\n/g, "<br>\n");
  // 还原被保护片段
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => protect[Number(i)]);
  return s;
}

/**
 * 把导出 Markdown 解析成块 AST（与渲染解耦，便于 dry-run 检查与单测）。
 * 块类型: heading/para/code/quote/list/table/image/hr
 */
export function parseMdToAst(md) {
  const lines = String(md).replace(/^﻿/, "").split(/\r?\n/);
  const ast = [];
  const imageOnly = /^\s*!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;
  const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const tableSepRe = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  let i = 0;
  const flushPara = (buf) => {
    if (buf.length) ast.push({ type: "para", text: buf.join("\n") });
    buf.length = 0;
  };
  const paraBuf = [];
  while (i < lines.length) {
    const line = lines[i];
    // 围栏代码块
    const fence = /^\s*```\s*(\S*)\s*$/.exec(line);
    if (fence) {
      flushPara(paraBuf);
      const lang = fence[1] || "";
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++; // 跳过收尾 ```（缺收尾也能容错: 到文件尾即止）
      ast.push({ type: "code", lang, text: body.join("\n") });
      continue;
    }
    // 标题
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flushPara(paraBuf);
      ast.push({ type: "heading", level: h[1].length, text: h[2] });
      i++;
      continue;
    }
    // 分隔线
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) && !paraBuf.length) {
      ast.push({ type: "hr" });
      i++;
      continue;
    }
    // 表格（当前行含 | 且下一行是分隔行）
    if (line.includes("|") && i + 1 < lines.length && tableSepRe.test(lines[i + 1])) {
      flushPara(paraBuf);
      const splitRow = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(splitRow(lines[i++]));
      ast.push({ type: "table", head, align, rows });
      continue;
    }
    // 引用（含 💭 思考过程 / ⚠️ 未支持块警告 —— ⚠️ 行在 stripWarnings 里已处理，这里原样保留其余）
    if (/^\s*>\s?/.test(line)) {
      flushPara(paraBuf);
      const body = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      ast.push({ type: "quote", lines: body });
      continue;
    }
    // 列表（含缩进层级）
    if (listRe.test(line)) {
      flushPara(paraBuf);
      const items = [];
      while (i < lines.length) {
        const m = listRe.exec(lines[i]);
        if (!m) break;
        const indent = m[1].replace(/\t/g, "  ").length;
        items.push({ level: Math.min(4, Math.floor(indent / 2)), ordered: /\d/.test(m[2]), text: m[3] });
        i++;
      }
      ast.push({ type: "list", items });
      continue;
    }
    // 独立成行的图片 → 专属块（Gutenberg 图片块要求独立块）
    const img = imageOnly.exec(line);
    if (img) {
      flushPara(paraBuf);
      ast.push({ type: "image", alt: img[1].trim(), src: img[2].trim() });
      i++;
      continue;
    }
    // 空行 → 段落边界
    if (!line.trim()) {
      flushPara(paraBuf);
      i++;
      continue;
    }
    // 其余 → 段落（行内图片在渲染时处理）
    paraBuf.push(line);
    i++;
  }
  flushPara(paraBuf);
  return ast;
}

/** 渲染为 Gutenberg 块标记（imgMap: 原始 src → MinIO 直链；opts.classic=true 时输出纯 HTML 无块注释，B2） */
export function renderWpBlocks(ast, imgMap = new Map(), opts = {}) {
  const out = [];
  // 分组递归渲染: 每层以「本组最小 level」为门槛，修复两类整篇中断的崩溃 ——
  //   ① 首项带缩进（levels [1,1]）: 此前 nodes 为空时 nodes[nodes.length-1] 取 undefined 抛
  //      TypeError（顶层以 level=0 起调，首项 level>0 直接落 else 分支）；
  //   ② 跳级（levels [0,2]）: 此前子层以「父层 level+1」为门槛，子条目 level 落空后同样取
  //      undefined 崩溃。现改为子层用「子条目自身 level」（配合最小 level 归一），任意跳级
  //      顺序都能收敛；无前项可挂的深层条目提升为本层节点（渲染不丢项）。
  //   与 Python publish_wp.py 的同名实现保持逐字一致的输出（同口径）。
  const renderList = (items) => {
    if (!items.length) return "";
    const minLevel = Math.min(...items.map((it) => it.level));
    const nodes = [];
    for (const it of items) {
      if (it.level === minLevel) nodes.push({ text: it.text, ordered: it.ordered, children: [] });
      else if (nodes.length) nodes[nodes.length - 1].children.push(it);
      else nodes.push({ text: it.text, ordered: it.ordered, children: [] }); // 无前项可挂 → 提升为本层节点
    }
    const tag = items[0].ordered ? "ol" : "ul";
    const attr = items[0].ordered ? ' {"ordered":true}' : "";
    let html = `<!-- wp:list${attr} -->\n<${tag} class="wp-block-list">\n`;
    for (const n of nodes) {
      const childItems = n.children.length ? renderList(n.children) : "";
      html += `<!-- wp:list-item -->\n<li>${inlineMdToHtml(n.text, imgMap)}${n.children.length ? "\n" + childItems : ""}</li>\n<!-- /wp:list-item -->\n`;
    }
    html += `</${tag}>\n<!-- /wp:list -->\n`;
    return html;
  };
  for (let idx = 0; idx < ast.length; idx++) {
    const b = ast[idx];
    if (b.type === "heading") {
      const level = Math.min(6, Math.max(2, b.level));
      out.push(`<!-- wp:heading {"level":${level}} -->\n<h${level}>${inlineMdToHtml(b.text, imgMap)}</h${level}>\n<!-- /wp:heading -->`);
    } else if (b.type === "para") {
      out.push(`<!-- wp:paragraph -->\n<p>${inlineMdToHtml(b.text, imgMap)}</p>\n<!-- /wp:paragraph -->`);
    } else if (b.type === "code") {
      out.push(`<!-- wp:code -->\n<pre class="wp-block-code"><code>${htmlEscape(b.text)}</code></pre>\n<!-- /wp:code -->`);
    } else if (b.type === "quote") {
      const inner = b.lines
        .map((ln) => `<!-- wp:paragraph -->\n<p>${inlineMdToHtml(ln, imgMap)}</p>\n<!-- /wp:paragraph -->`)
        .join("\n");
      out.push(`<!-- wp:quote -->\n<blockquote class="wp-block-quote">\n${inner}\n</blockquote>\n<!-- /wp:quote -->`);
    } else if (b.type === "list") {
      out.push(renderList(b.items).trim());
    } else if (b.type === "table") {
      const cell = (c, tag, al) => `<${tag}${al ? ` class="has-text-align-${al}"` : ""}>${inlineMdToHtml(c, imgMap)}</${tag}>`;
      const thead = b.head?.length
        ? `<thead><tr>${b.head.map((c, j) => cell(c, "th", b.align[j])).join("")}</tr></thead>`
        : "";
      const tbody = b.rows.length
        ? `<tbody>${b.rows.map((r) => `<tr>${r.map((c, j) => cell(c, "td", b.align[j])).join("")}</tr>`).join("")}</tbody>`
        : "";
      out.push(`<!-- wp:table -->\n<figure class="wp-block-table"><table>${thead}${tbody}</table></figure>\n<!-- /wp:table -->`);
    } else if (b.type === "image") {
      const mapped = imgMap.get(b.src);
      // 本地图片解析失败（缺失/越界/SVG）→ 整块丢弃（嵌进去也是死链且暴露内部路径）；
      // 远程图片转存失败 → 保留原 URL（读者侧可能仍可访问）。
      if (mapped?.error && !/^https?:\/\//i.test(b.src)) continue;
      const url = mapped?.url || b.src;
      out.push(`<!-- wp:image -->\n<figure class="wp-block-image size-large"><img src="${htmlEscape(url)}" alt="${htmlEscape(b.alt)}"/></figure>\n<!-- /wp:image -->`);
    } else if (b.type === "hr") {
      out.push(`<!-- wp:separator -->\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n<!-- /wp:separator -->`);
    }
  }
  const html = out.join("\n\n");
  if (!opts.classic) return html;
  // classic 模式: 块注释只由本渲染器独立成行生成，逐字剥离即得经典编辑器 HTML
  return html.replace(/<!--\s*\/?wp:[^>]*-->\n?/g, "").trim();
}

/* ================= 文档预处理 ================= */

/**
 * 解析文章头部的 frontmatter（零依赖 YAML 子集，B3）:
 *   --- \n key: value / key: [a, b] / key: a, b \n ---
 * 支持键: title / categories / tags / excerpt / status / slug（键名大小写不敏感；值去引号）。
 * 其余键忽略；无 frontmatter 返回 { meta: {}, body: 原文 }。
 *
 * 行为变化（v1.1.1）: 含逗号的标量值不再被一刀切拆成数组 —— 此前 title: a, b 会被
 * 污染成数组（下游 .trim is not a function、status 数组使 includes 恒 false、slug 数组
 * 直发 REST）。现在只有「显式 [a, b] 形式」或「键名属于 categories/tags」才拆分，
 * 其余键原样保留字符串。
 */
const FRONTMATTER_LIST_KEYS = new Set(["categories", "tags"]);

export function extractFrontmatter(md) {
  const text = String(md).replace(/^\uFEFF/, "");
  if (!/^---\s*\r?\n/.test(text)) return { meta: {}, body: text };
  const sliced = text.slice(4); // 去掉开头 "---\n"
  const end = sliced.search(/^---\s*(\r?\n|$)/m);
  if (end < 0) return { meta: {}, body: text };
  const head = sliced.slice(0, end);
  const body = sliced.slice(end).replace(/^---[^\r\n]*(?:\r?\n)?/, "").replace(/^\r?\n/, "");
  const meta = {};
  for (const line of head.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    const raw = m[2].trim().replace(/^["']|["']$/g, "");
    if (/^\[.*\]$/.test(raw) || (FRONTMATTER_LIST_KEYS.has(key) && raw.includes(","))) {
      meta[key] = raw.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      meta[key] = raw;
    }
  }
  return { meta, body };
}

/**
 * 从导出 Markdown 里分离标题与正文:
 *   - 首个 `# 标题` 行作为文章标题
 *   - 工具元信息引用行（> 来源：… / > 消息数：…）丢弃
 *   - `> ⚠️ 未支持的块类型：…` 警告行丢弃（其图片 URL 已由 collectImageRefs 救援）
 */
export function splitMdTitleAndBody(md) {
  const lines = String(md).split(/\r?\n/);
  let title = "";
  const body = [];
  for (const line of lines) {
    if (!title && /^#\s+/.test(line)) {
      title = line.replace(/^#\s+/, "").trim();
      continue;
    }
    if (/^>\s*(来源|消息数)\s*[：:]/.test(line)) continue;
    if (/^>\s*⚠️\s*未支持的块类型/.test(line)) continue;
    body.push(line);
  }
  return { title, bodyMd: body.join("\n").replace(/^\n+/, "") };
}

/* ================= WordPress REST 客户端 ================= */

/**
 * 底层请求: 发出请求并解析 JSON。解析失败（反代维护页/WAF 拦截页/登录跳转页）
 * 时 data=null 且不抛 —— 是否致命由上层按 method 决定。
 */
async function wpApiSend(cfg, method, apiPath, bodyObj, opts = {}) {
  const auth = Buffer.from(`${cfg.wpUser}:${cfg.wpAppPassword}`, "utf8").toString("base64");
  const res = await (opts.fetchImpl || fetchT)(`${cfg.wpUrl}${apiPath}`, {
    method,
    headers: {
      "Authorization": `Basic ${auth}`,
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Agent": PUBLISH_UA,
    },
    body: bodyObj === undefined ? undefined : JSON.stringify(bodyObj),
  }, Number(cfg.fetchTimeoutMs) || FETCH_TIMEOUT_MS);
  // res.text 可能不存在（测试桩/异常响应对象）—— 统一兜底成空串，别让 TypeError 盖过真实错误
  const text = await Promise.resolve(typeof res?.text === "function" ? res.text.call(res) : "").catch(() => "");
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { res, data, text };
}

export async function wpApiRequest(cfg, method, apiPath, bodyObj, opts = {}) {
  const { res, data, text } = await wpApiSend(cfg, method, apiPath, bodyObj, opts);
  if (!res.ok) {
    throw new Error(`WordPress ${method} ${apiPath} -> HTTP ${res.status}: ${(data && data.message) || text.slice(0, 200)}`);
  }
  // POST/PUT（创建/更新）强校验: HTTP 200 但没有含 id 的 JSON 对象 —— 此前被吞成 {}
  // 后，编排层会把 publish:{post_id:undefined} 写进 manifest 并打印「发布成功 → undefined」，
  // 下次发布重复建文章。GET 列表端点合法返回数组，不做此校验（调用方已有 Array.isArray 防御）。
  const m = String(method).toUpperCase();
  if ((m === "POST" || m === "PUT" || opts.strictResponse === true)
    && (!data || typeof data !== "object" || Array.isArray(data) || data.id === undefined)) {
    throw new Error(`WordPress ${method} ${apiPath} 响应异常（HTTP ${res.status} 但未返回含 id 的 JSON 对象）—— 可能是反代维护页/WAF 拦截页/登录跳转页，请检查站点可写性`);
  }
  return data;
}

function decodeWpText(s) {
  return String(s ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&hellip;/g, "…").replace(/&nbsp;/g, " ").trim();
}

/**
 * WP 侧同题幂等（B1）: 按标题精确检索既有文章（search 命中标题/内容，这里再做标题精确比对）。
 * per_page 提到 100 + orderby=date&order=asc + 按 X-WP-TotalPages 翻页 —— 此前写死
 * per_page=20 且不分页，同题文章排在第 20 条之后时漏检 → 重复发文。
 */
export async function wpFindPostByTitle(cfg, title, opts = {}) {
  const needle = String(title || "").trim();
  if (!needle) return null;
  const perPage = Math.min(100, Math.max(1, Number(opts.perPage) || 100));
  const maxPages = Math.max(1, Math.min(50, Number(opts.maxPages) || 10));
  for (let page = 1; page <= maxPages; page++) {
    const api = `/wp-json/wp/v2/posts?per_page=${perPage}&page=${page}&orderby=date&order=asc&search=${encodeURIComponent(needle)}&_fields=id,title,link`;
    const { res, data, text } = await wpApiSend(cfg, "GET", api, undefined, opts);
    if (!res.ok) {
      // WP 对「page 超出总页数」返回 400/404 —— 翻到头了，视为没有更多页而非错误
      if ((res.status === 400 || res.status === 404) && page > 1) break;
      throw new Error(`WordPress GET ${api} -> HTTP ${res.status}: ${(data && data.message) || text.slice(0, 200)}`);
    }
    const posts = Array.isArray(data) ? data : [];
    const hit = posts.find((p) => decodeWpText(p.title?.rendered) === needle);
    if (hit) return { id: hit.id, link: hit.link };
    const totalPages = Number(res.headers?.get?.("x-wp-totalpages") || "1") || 1;
    if (page >= totalPages || posts.length === 0) break;
  }
  return null;
}

/** 拉取 WordPress 栏目（publish-categories: 只读 GET，复用 wpApiRequest 与统一超时/UA）。
 *  返回 [{ id, slug, name, count }]；响应非数组即抛错（反代维护页/登录跳转页）。
 *  opts 透传 wpApiRequest（fetchImpl 可注入供离线单测）。
 *  per_page=100 单页，>100 栏目截断（与 wpResolveTerms 同边界，不做翻页——范围锁定）。 */
export async function wpFetchCategories(cfg, opts = {}) {
  const data = await wpApiRequest(cfg, "GET",
    "/wp-json/wp/v2/categories?per_page=100&_fields=id,slug,name,count", undefined, opts);
  if (!Array.isArray(data)) throw new Error("WordPress categories 响应不是数组（可能是反代维护页/登录跳转页）");
  return data.filter((c) => c && c.id !== undefined).map((c) => ({
    id: c.id, slug: String(c.slug || ""), name: decodeWpText(c.name || ""), count: Number(c.count) || 0,
  }));
}

/** 按 slug 解析分类/标签 ID（只关联既有词；无创建权限/词不存在时由调用方告警跳过，B3） */
export async function wpResolveTerms(cfg, kind, slugs, opts = {}) {
  const list = (Array.isArray(slugs) ? slugs : String(slugs || "").split(",")).map((s) => s.trim()).filter(Boolean);
  if (!list.length) return { ids: [], missing: [] };
  const taxonomy = kind === "tags" ? "tags" : "categories";
  const terms = await wpApiRequest(cfg, "GET",
    `/wp-json/wp/v2/${taxonomy}?per_page=100&_fields=id,slug,name`, undefined, opts);
  const ids = [];
  const missing = [];
  for (const slug of list) {
    const hit = (Array.isArray(terms) ? terms : []).find((t) => t.slug === slug || t.name === slug);
    if (hit) ids.push(hit.id);
    else missing.push(slug);
  }
  return { ids, missing };
}

/** 组装文章字段（title/content/status + 可选 excerpt/slug/categories/tags） */
function buildPostFields({ title, content, status, excerpt, slug, categories, tags }) {
  const body = { title, content };
  body.status = ["publish", "draft", "pending", "private"].includes(status) ? status : undefined;
  if (excerpt) body.excerpt = excerpt;
  if (slug) body.slug = slug;
  if (Array.isArray(categories) && categories.length) body.categories = categories;
  if (Array.isArray(tags) && tags.length) body.tags = tags;
  return body;
}

/** 创建文章（status 优先级: 参数 > frontmatter > cfg.wpStatus）→ 返回 REST 响应（含 id/link） */
export async function wpCreatePost(cfg, fields = {}, opts = {}) {
  return wpApiRequest(cfg, "POST", "/wp-json/wp/v2/posts",
    buildPostFields({ ...fields, status: fields.status || cfg.wpStatus || "publish" }), opts);
}

/** 更新已有文章（--force 重发布 / WP 同题更新时走这里，不产生重复文章） */
export async function wpUpdatePost(cfg, postId, fields = {}, opts = {}) {
  const body = {};
  if (fields.title !== undefined) body.title = fields.title;
  if (fields.content !== undefined) body.content = fields.content;
  if (fields.status !== undefined) body.status = fields.status;
  if (fields.excerpt) body.excerpt = fields.excerpt;
  if (fields.slug) body.slug = fields.slug;
  if (Array.isArray(fields.categories) && fields.categories.length) body.categories = fields.categories;
  if (Array.isArray(fields.tags) && fields.tags.length) body.tags = fields.tags;
  return wpApiRequest(cfg, "PUT", `/wp-json/wp/v2/posts/${postId}`, body, opts);
}
