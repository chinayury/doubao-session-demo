// make_release.mjs —— 把 Node 单文件版打成 release zip（零第三方依赖）
// 收录: doubao_session_tool.mjs / wordpress_publish.mjs / check_fe.mjs / 文档 / docker 部署件 /
//       scripts 门禁套件（发布门禁 + 冒烟 + 文档门禁，zip 里带的测试必须与交付物同版本）/
//       构建件（spec/bat/manifest 生成器）/ doubao_gui Python 单机版源码
// 目标: zip 解压后按 README 的 `cp .env.sample .env` + `docker compose up -d` 能直接跑起来。
//
// 明确不收: release/（发布产物自身，含 218MB chrome 包）、doubao_gui/dist/、runtime/、
//           *.bak*、doubao_workspace/、.zcode/、.trae/、selftest_result.txt（源码方式跑
//           doubao_gui.py --selftest 会把自测输出写到 doubao_gui/ 根，属本地产物不入包）、
//           Node 源码直接取自仓库根目录的 doubao_session_tool.mjs。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { buildThirdPartyArtifacts } from "./generate_third_party.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const VERSION = (fs.readFileSync(path.join(ROOT, "doubao_session_tool.mjs"), "utf8").match(/const TOOL_VERSION = "([^"]+)"/) || [])[1];
if (!VERSION) { console.error("VERSION_NOT_FOUND"); process.exit(1); }
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
function gitSourceInfo(root) {
  const run = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const commit = run(["rev-parse", "HEAD"]);
    const dirty = run(["status", "--porcelain"]).length > 0;
    return { commit, dirty };
  } catch {
    return { commit: null, dirty: null };
  }
}

// ZIP 的 DOS 时间只精确到偶数秒，年份限于 1980..2107。
function dosTimestamp(year, month, day, hour, minute, second) {
  const y = Math.min(2107, Math.max(1980, year));
  return {
    dosDate: ((y - 1980) << 9) | (month << 5) | day,
    dosTime: (hour << 11) | (minute << 5) | (second >> 1),
  };
}

function sourceTimestamp(epoch) {
  if (epoch === undefined) return null;
  if (!/^\d+$/.test(epoch)) throw new Error("SOURCE_DATE_EPOCH must be a non-negative integer in seconds");
  const min = Date.UTC(1980, 0, 1) / 1000;
  const max = Date.UTC(2107, 11, 31, 23, 59, 58) / 1000;
  const dt = new Date(Math.min(max, Math.max(min, Number(epoch))) * 1000);
  return dosTimestamp(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(),
    dt.getUTCHours(), dt.getUTCMinutes(), dt.getUTCSeconds());
}
const fixedTimestamp = sourceTimestamp(process.env.SOURCE_DATE_EPOCH);

// 单文件（逐个校验存在性，缺失即 MISS 退出）
const INCLUDE_FILES = [
  "doubao_session_tool.mjs",
  "wordpress_publish.mjs",
  "check_fe.mjs",
  "README.md",
  "CHANGELOG.md",
  "ARCHITECTURE.md",
  "SECURITY.md",
  "LICENSE",
  "CONTRIBUTING.md",
  "ROADMAP.md",
  "FAQ.md",
  "requirements.txt",
  "Dockerfile",
  "docker-compose.yml",
  ".env.sample",
  ".gitignore",
  ".gitattributes",
  ".dockerignore",
  "docker/entrypoint.sh",
  // 发布门禁三件套 + 发布引擎离线单测（zip 里交付的 wordpress_publish.mjs 必须带同版本测试）
  "scripts/smoke_publish_serve.mjs",
  "scripts/test_publish_e2e.mjs",
  "scripts/test_traversal_guard.mjs",
  "scripts/test_publish_unit.mjs",
  "scripts/docs_truth_check.mjs",
  // 冒烟/前端门禁
  "scripts/smoke_serve.mjs",
  "scripts/smoke_tenant.mjs",
  "scripts/fe_idcheck.mjs",
  "scripts/fe_tabcheck.mjs",
  "scripts/make_browser_manifest.py",
  "scripts/build_exe.bat",
  "scripts/make_release.mjs", // 自身: 下一个版本直接用 zip 里的脚本再造包
  "scripts/generate_third_party.mjs",
];
// 目录（递归收录全部文件；dist/ 与 __pycache__ 等构建产物按需过滤）
const INCLUDE_DIRS = [
  "docs/",
  "doubao_gui/",
  "third_party/",
  ".github/",
];

// 目录递归时的排除规则（路径分隔符统一成 / 后匹配）:
//   dist/build/__pycache__ 构建产物 · runtime/ 懒下载产物 · 工作区/IDE 目录 · *.bak* 本地备份 ·
//   selftest_result.txt 本地自测产物（源码方式跑 doubao_gui.py --selftest 会写到 doubao_gui/ 根）
const DIR_EXCLUDE = /(^|\/)(dist|build|__pycache__|runtime|doubao_workspace|\.zcode|\.trae|release)(\/|$)|(^|\/)selftest_result\.txt$|\.bak/;

function walkDir(relDir) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) { console.error("MISS " + relDir); process.exit(1); }
  const out = [];
  const stack = [relDir];
  while (stack.length) {
    const rel = stack.pop();
    for (const name of fs.readdirSync(path.join(ROOT, rel)).sort()) {
      // 仅根目录的 .env.sample 是交付模板，由 INCLUDE_FILES 显式收录。
      if (name === ".env" || name.startsWith(".env.")) continue;
      const child = rel + name;
      const st = fs.statSync(path.join(ROOT, child));
      if (st.isDirectory()) {
        if (!DIR_EXCLUDE.test(child.replace(/\\/g, "/") + "/")) stack.push(child + "/");
      } else if (!DIR_EXCLUDE.test(child.replace(/\\/g, "/"))) {
        out.push(child);
      }
    }
  }
  return out.sort();
}

const entries = [];
for (const rel of INCLUDE_FILES) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) { console.error("MISS " + rel); process.exit(1); }
  entries.push({ rel, data: fs.readFileSync(abs), mtime: fs.statSync(abs).mtime });
}
for (const dir of INCLUDE_DIRS) {
  for (const rel of walkDir(dir)) {
    entries.push({ rel, data: fs.readFileSync(path.join(ROOT, rel)), mtime: fs.statSync(path.join(ROOT, rel)).mtime });
  }
}

// 增补轮二十八 B1/B2: 发布包便携清单 + 可离线复现的第三方声明/SBOM。
const thirdParty = buildThirdPartyArtifacts(ROOT);
entries.push(
  { rel: "THIRD_PARTY_NOTICES.txt", data: Buffer.from(thirdParty.notices, "utf8"), mtime: new Date(0) },
  { rel: "sbom.spdx.json", data: Buffer.from(thirdParty.spdx, "utf8"), mtime: new Date(0) },
);
const buildEpoch = /^\d+$/.test(String(process.env.SOURCE_DATE_EPOCH || "")) ? Number(process.env.SOURCE_DATE_EPOCH) : 0;
const buildInfo = {
  version: 1,
  tool: { name: "doubao-session-tool", version: VERSION },
  generatedAt: new Date(buildEpoch * 1000).toISOString(),
  source: gitSourceInfo(ROOT),
  build: { command: "node scripts/make_release.mjs", sourceDateEpoch: buildEpoch },
};
entries.push({ rel: "BUILD-INFO.json", data: Buffer.from(JSON.stringify(buildInfo, null, 2) + "\n", "utf8"), mtime: new Date(0) });
const releaseManifest = {
  version: 1,
  kind: "release",
  versionInfo: VERSION,
  generatedAt: fixedTimestamp ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString() : new Date(0).toISOString(),
  files: entries.map((entry) => ({ path: entry.rel, size: entry.data.length, sha256: sha256(entry.data) }))
    .sort((a, b) => a.path.localeCompare(b.path)),
};
entries.push({ rel: "FILE-MANIFEST.json", data: Buffer.from(JSON.stringify(releaseManifest, null, 2) + "\n", "utf8"), mtime: new Date(0) });

const outDir = path.join(ROOT, "release");
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `doubao-session-tool-v${VERSION}.zip`);

// 最小 ZIP 写入器（store 不压缩，零依赖）:
//   选 store 而非 deflate 是刻意为之 —— 收录件以文本为主（Node 单文件已含 36KB 内嵌前端），
//   deflate 收益有限，而 store 让 CRC/大小校验直观、写入路径最短；Node 单文件本身已足够小。
//   文件名编码与主文件 doubao_session_tool.mjs 的 buildZip 保持一致（见下方 0x0800/0x7075）:
//   早期版本只写 UTF-8 字节却不置 bit11、也没有 0x7075 Unicode Path Extra Field，
//   老解压工具（部分 Windows 资源管理器版本、非 UTF-8 locale 下的 Python zipfile）会把
//   docs/ 下的中文文件名解成乱码。
// Node 21、22.0 和 22.1 没有 zlib.crc32，仍使用原有算法。
const crc32 = zlib.crc32 ?? function crc32Fallback(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

/** Info-ZIP Unicode Path Extra Field（0x7075）: version(1) + 文件名 CRC32(4) + UTF-8 名。
 *  通用头里的 bit11 只对「认识这个标志位」的解压软件有效，老工具会忽略它把中文名解成乱码。
 *  再写一份 0x7075 就是双保险: 两类实现各有一路能拿到正确文件名。
 *  （逻辑照搬自主文件 doubao_session_tool.mjs 的 zipUnicodePathExtra，保持两端产物一致。） */
const ZIP_EXTRA_UNICODE_PATH = 0x7075;
function zipUnicodePathExtra(nameBuf) {
  const extra = Buffer.alloc(9 + nameBuf.length);
  extra.writeUInt16LE(ZIP_EXTRA_UNICODE_PATH, 0);
  extra.writeUInt16LE(5 + nameBuf.length, 2); // 数据体长度 = 版本 1 + crc 4 + 名
  extra.writeUInt8(1, 4); // 版本
  extra.writeUInt32LE(crc32(nameBuf), 5); // 原文件名的 CRC32
  nameBuf.copy(extra, 9);
  return extra;
}

const locals = [], central = [];
let offset = 0;
for (const e of entries) {
  const nameBuf = Buffer.from(`doubao-session-tool-v${VERSION}/${e.rel}`, "utf8");
  const crc = crc32(e.data);
  const dt = e.mtime;
  const { dosDate, dosTime } = fixedTimestamp ?? dosTimestamp(dt.getFullYear(), dt.getMonth() + 1,
    dt.getDate(), dt.getHours(), dt.getMinutes(), dt.getSeconds());
  const extra = zipUnicodePathExtra(nameBuf);

  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8); // bit11: 文件名是 UTF-8
  lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12);
  lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(e.data.length, 18); lh.writeUInt32LE(e.data.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(extra.length, 28);
  locals.push(lh, nameBuf, extra, e.data);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
  ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14);
  ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(e.data.length, 20); ch.writeUInt32LE(e.data.length, 24);
  ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt16LE(extra.length, 30); ch.writeUInt16LE(0, 32);
  ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38);
  ch.writeUInt32LE(offset, 42);
  central.push(ch, nameBuf, extra);
  offset += lh.length + nameBuf.length + extra.length + e.data.length;
}
const cdBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
const zip = Buffer.concat([...locals, cdBuf, end]);
const temporary = `${out}.${crypto.randomUUID()}.tmp`;
const fd = fs.openSync(temporary, "wx");
try {
  try {
    fs.writeFileSync(fd, zip);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, out);
} catch (error) {
  fs.rmSync(temporary, { force: true });
  throw error;
}

const md5 = crypto.createHash("md5").update(zip).digest("hex");
const srcMd5 = crypto.createHash("md5").update(fs.readFileSync(path.join(ROOT, "doubao_session_tool.mjs"))).digest("hex");
console.log(`RELEASE_OK v${VERSION}`);
console.log(`zip: ${out}`);
console.log(`zip md5: ${md5}`);
console.log(`zip bytes: ${zip.length}`);
console.log(`src md5: ${srcMd5}`);
console.log(`entries: ${entries.length}`);
console.log(`zip sha256: ${crypto.createHash("sha256").update(zip).digest("hex")}`);
for (const e of entries) console.log("  " + e.rel + "  " + e.data.length + " B");
