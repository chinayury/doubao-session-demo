#!/usr/bin/env node
/* docs_truth_check.mjs —— 文档数字门禁（零依赖，只用 Node 标准库）
 *
 * 目的: README/ARCHITECTURE/CHANGELOG 等文档里的每个可验证数字，要么由本脚本回填、
 * 要么被本脚本断言 —— 从机制上消灭「文档数字与代码漂移」。
 *
 * 计数口径（钉死，不得混用；引用处必须标注）:
 *   - 路由数: 「路径判定分支去重」口径 —— 在 serveRouteInner / authHandleRouteInner 两个函数体里，
 *     正则抽取全部 `p === "..."` 与 `p.startsWith("..."）` 的字符串字面量，逐函数去重后求和。
 *     该口径与功能计数基线 httpRoutes:42 一致（serve 34 + auth 8 = 42）；评审口径「唯一路径串」
 *     得 40（42 条全局唯一字面量扣除 /api/admin/ 伞路由吞并的 /api/admin/settings、/api/admin/overview
 *     两条子路由；上一轮基线 40 条时同算法得 39），差别在 /api/admin/ 伞路由是否吞掉子路由 ——
 *     两口径不得混用，本文档只出前者。
 *   - 断言数: selftest 源码内 `check(` 出现次数（静态计数，非运行时 OK 数 —— 运行数请跑
 *     `node doubao_session_tool.mjs selftest`，两者在有循环展开时会不一致，引用时注明口径）。
 *   - 行数/字节/文件数: 文件系统实测（脚本运行时点）。
 *   - 版本号: 源码常量 TOOL_VERSION（doubao_session_tool.mjs / doubao_gui/core.py）。
 *
 * 用法:
 *   node scripts/docs_truth_check.mjs                 # 打印事实表 + 路由口径声明
 *   node scripts/docs_truth_check.mjs --json          # JSON 输出（供回填脚本消费）
 *   node scripts/docs_truth_check.mjs --assert mjs_lines=12468 mjs_bytes=747075 routes_total=42 \
 *     tool_version_mjs=0.1.0 tool_version_py=0.1.0 console_html_chars=108602 console_html_lines=1875 \
 *     node_selftest_checks=365 node_selftest_steps=19 py_selftest_checks=260
 *                                     # 断言模式: 每个 key=value 经 String() 精确比对 —— 全过 exit 0、
 *                                     # 任一不符 exit 2（文件尾 process.exit(bad ? 2 : 0)），CI 接线按 2 判红。
 *                                     # 示例值为收尾轮 --json 实测重钉（2026-11-08 首钉 11843 时点；
 *                                     # 主文件其后再变，2026-11-09、2026-11-10 重钉复核均按最新 --json 重钉。键名以 --json 输出
 *                                     # 为准，如 tool_version_py 而非 py_tool_version）；代码变更后行数/
 *                                     # 字节/断言数漂移属预期，重跑 --json 重钉；release_zip_count 随每次
 *                                     # 发版 +1，属易变值勿作长期门禁。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildThirdPartyArtifacts } from "./generate_third_party.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

/** 函数体抽取: 从 `function <name>` 起，到下一个顶层函数声明为止 */
function functionBody(src, name) {
  const i = src.indexOf(`function ${name}`);
  if (i < 0) return null;
  const rest = src.slice(i + 10);
  const m = rest.search(/\n(?:export )?(?:async )?function /);
  return src.slice(i, m >= 0 ? i + 10 + m : undefined);
}

/** 路由口径: p === "..." / p.startsWith("...") 字面量，逐函数去重 */
function routeStats(body) {
  if (!body) return { eq: 0, startsWith: 0, unique: 0, literals: [] };
  const eq = [...body.matchAll(/p\s*===\s*"([^"]+)"/g)].map((m) => m[1]);
  const sw = [...body.matchAll(/p\.startsWith\("([^"]+)"\)/g)].map((m) => m[1]);
  const uniq = [...new Set([...eq, ...sw])];
  return { eq: eq.length, startsWith: sw.length, unique: uniq.length, literals: uniq };
}

/** CONSOLE_HTML 抽取（界标与 check_fe.mjs/fe_idcheck.mjs 一致） */
function consoleHtmlStats(src) {
  const s = src.indexOf("const CONSOLE_HTML = [");
  if (s < 0) return null;
  const m = src.indexOf("\n//__CONSOLE_HTML_END__", s);
  if (m < 0) return null;
  const region = src.slice(s, m);
  const j = region.lastIndexOf("].join(");
  if (j < 0) return null;
  try {
    const arr = eval("(" + region.slice(0, j + 1).replace("const CONSOLE_HTML = ", "") + ")");
    if (!Array.isArray(arr)) return null;
    return { chars: arr.join("\n").length, lines: arr.length };
  } catch {
    return null;
  }
}

/** selftest 区域: cmdSelftest 起，到下一个区块注释/顶层函数为止 */
function selftestRegion(src) {
  const start = src.indexOf("export async function cmdSelftest");
  if (start < 0) return "";
  const nextSection = src.indexOf("\n/* ==", start);
  const nextFnRel = src.slice(start + 10).search(/\n(?:export )?(?:async )?function /);
  const nextFn = nextFnRel >= 0 ? start + 10 + nextFnRel : Infinity;
  return src.slice(start, Math.min(nextSection === -1 ? Infinity : nextSection, nextFn));
}

function collectFacts() {
  const facts = {};
  const mjs = read("doubao_session_tool.mjs");
  facts.tool_version_mjs = (mjs.match(/const TOOL_VERSION = "([^"]+)"/) || [])[1] || "NOT_FOUND";
  // Python 侧版本事实源: doubao_gui/setting.py（TOOL_VERSION = "x" 定义处；此前在 core.py，
  // 重构后 core.py 只 `from setting import TOOL_VERSION` —— 只扫 core.py 会得 NOT_FOUND）。
  // 依次尝试 setting.py → core.py，命中第一个含字面量赋值的文件；两处都没命中才是 NOT_FOUND。
  facts.tool_version_py = "NOT_FOUND";
  for (const pyRel of ["doubao_gui/setting.py", "doubao_gui/core.py"]) {
    if (!exists(pyRel)) continue;
    const hit = (read(pyRel).match(/^\s*TOOL_VERSION\s*=\s*["']([^"']+)["']/m) || [])[1];
    if (hit) { facts.tool_version_py = hit; break; }
  }
  facts.mjs_lines = mjs.split("\n").length;
  facts.mjs_bytes = Buffer.byteLength(mjs);

  const fe = consoleHtmlStats(mjs);
  facts.console_html_chars = fe ? fe.chars : "EXTRACT_FAIL";
  facts.console_html_lines = fe ? fe.lines : "EXTRACT_FAIL";

  // 路由（口径见头注）: 判定分支去重
  const serve = routeStats(functionBody(mjs, "serveRouteInner"));
  const auth = routeStats(functionBody(mjs, "authHandleRouteInner"));
  facts.routes_serve = serve.unique;
  facts.routes_auth = auth.unique;
  facts.routes_total = serve.unique + auth.unique;
  facts._routes_detail = { serve_eq_branches: serve.eq, serve_startsWith_branches: serve.startsWith, auth_eq_branches: auth.eq, auth_startsWith_branches: auth.startsWith };

  const st = selftestRegion(mjs);
  facts.node_selftest_checks = (st.match(/\bcheck\(/g) || []).length;
  facts.node_selftest_steps = (st.match(/\bstep\(/g) || []).length;

  if (exists("doubao_gui/selftest.py")) {
    const py = read("doubao_gui/selftest.py");
    facts.py_selftest_checks = (py.match(/\bcheck\(/g) || []).length;
  }

  // 文件计数（实测枚举）
  facts.scripts_files = fs.readdirSync(path.join(ROOT, "scripts")).filter((f) => fs.statSync(path.join(ROOT, "scripts", f)).isFile()).length;
  facts.scripts_mjs = fs.readdirSync(path.join(ROOT, "scripts")).filter((f) => f.endsWith(".mjs")).length;
  facts.gui_py_files = fs.readdirSync(path.join(ROOT, "doubao_gui")).filter((f) => f.endsWith(".py") && fs.statSync(path.join(ROOT, "doubao_gui", f)).isFile()).length;
  facts.docs_md = fs.readdirSync(path.join(ROOT, "docs")).filter((f) => f.endsWith(".md")).length;

  // 增补轮二十八 B2: 第三方声明/SBOM 必须可生成、可解析且必需组件齐全。
  facts.third_party_components = 0;
  facts.third_party_required_ok = false;
  facts.third_party_spdx_ok = false;
  facts.third_party_error = "";
  try {
    const artifacts = buildThirdPartyArtifacts(ROOT, {});
    const spdx = JSON.parse(artifacts.spdx);
    const ids = new Set(artifacts.components.map((c) => c.id));
    const required = ["node-base-image", "websocket-client", "chrome-for-testing", "debian-chromium", "debian-novnc", "debian-websockify", "debian-tini"];
    facts.third_party_components = artifacts.components.length;
    facts.third_party_required_ok = required.every((id) => ids.has(id));
    facts.third_party_spdx_ok = spdx.spdxVersion === "SPDX-2.3" && Array.isArray(spdx.packages) && spdx.packages.length === artifacts.components.length + 1;
    if (!facts.third_party_required_ok) facts.third_party_error = "required component missing";
    if (!facts.third_party_spdx_ok) facts.third_party_error = "invalid SPDX document";
  } catch (error) {
    facts.third_party_error = String(error && error.message || error);
  }

  // release 版本带（按语义序）
  if (exists("release")) {
    const vers = fs.readdirSync(path.join(ROOT, "release"))
      .map((f) => /^doubao-session-tool-v(.+)\.zip$/.exec(f))
      .filter(Boolean)
      .map((m) => m[1])
      .sort((a, b) => {
        const pa = a.split(".").map(Number);
        const pb = b.split(".").map(Number);
        for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
        return 0;
      });
    facts.release_versions = vers.length ? `v${vers[0]}–v${vers[vers.length - 1]}` : "EMPTY";
    facts.release_zip_count = vers.length;
  }

  // 发布门禁脚本存在性（make_release INCLUDE_FILES 同步性检查）
  const mr = exists("scripts/make_release.mjs") ? read("scripts/make_release.mjs") : "";
  const incBlock = mr.slice(mr.indexOf("const INCLUDE_FILES = ["), mr.indexOf("];", mr.indexOf("const INCLUDE_FILES = [")));
  const inc = [...incBlock.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((x) => x.includes("/"));
  facts.release_include_files = inc.length;
  facts.release_include_missing = inc.filter((rel) => !exists(rel));

  // DEPLOY 文档「替换源文件」的根级列表 ⊆ make_release INCLUDE_FILES 根级条目 ——
  // 防止升级文档漏列新文件（v1.1.0 起漏 wordpress_publish.mjs 会让服务器 docker compose build 直接失败）。
  // 对当前套件（DEPLOY-v0.1.0.md）与历史版（DEPLOY-v1.0.0.md）两份部署文档各查一遍，取缺失并集。
  facts.deploy_files_missing_from_include = [];
  const rootInclude = new Set([...incBlock.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((x) => !x.includes("/")));
  for (const dep of ["docs/DEPLOY-v0.1.0.md", "docs/DEPLOY-v1.0.0.md"]) {
    if (!exists(dep) || !incBlock) continue;
    const dm = /for f in ([^;]+); do/.exec(read(dep));
    if (dm) {
      for (const f of dm[1].trim().split(/\s+/)) {
        if (!rootInclude.has(f) && !facts.deploy_files_missing_from_include.includes(f)) {
          facts.deploy_files_missing_from_include.push(f);
        }
      }
    }
  }
  return facts;
}

const facts = collectFacts();
const argv = process.argv.slice(2);
const jsonMode = argv.includes("--json");
const assertIdx = argv.indexOf("--assert");
const pairs = assertIdx >= 0 ? argv.slice(assertIdx + 1) : [];

if (jsonMode) {
  console.log(JSON.stringify(facts, null, 2));
  process.exit(0);
}

console.log("DOCS TRUTH FACTS（实测于脚本运行时点；引用进文档时必须标注本脚本与口径）");
console.log(`  路由计数口径: 「路径判定分支去重」= serveRouteInner 与 authHandleRouteInner 内
  p===/p.startsWith 字面量逐函数去重求和（与功能基线 httpRoutes:42 同口径；
  「唯一路径串」口径得 40（/api/admin/ 伞路由吞并 settings、overview 两条），两口径不得混用）`);
for (const [k, v] of Object.entries(facts)) {
  if (k === "_routes_detail") continue;
  console.log(`  ${k}: ${Array.isArray(v) ? (v.length ? v.join(", ") : "(无)") : v}`);
}
console.log(`  路由明细: serve eq=${facts._routes_detail.serve_eq_branches} startsWith=${facts._routes_detail.serve_startsWith_branches} 去重=${facts.routes_serve} | auth eq=${facts._routes_detail.auth_eq_branches} 去重=${facts.routes_auth}`);

let bad = 0;
if (facts.third_party_error || !facts.third_party_required_ok || !facts.third_party_spdx_ok) {
  console.log(`DOCS TRUTH FAIL — third-party compliance: ${facts.third_party_error || "required/SPDX check failed"}`);
  bad++;
}
if (pairs.length) {
  for (const p of pairs) {
    const [k, expect] = p.split("=");
    const actual = String(facts[k]);
    const ok = actual === expect;
    console.log(`  [${ok ? "OK" : "FAIL"}] assert ${k}=${expect}${ok ? "" : `（实际 ${actual}）`}`);
    if (!ok) bad++;
  }
  console.log(bad ? `DOCS TRUTH ASSERT FAIL — ${bad} 项不符` : "DOCS TRUTH ASSERT PASS");
} else if (bad) {
  // 合规失败已在上方输出，避免被后续 else-if 的 OK 覆盖。
} else if (facts.release_include_missing.length) {
  console.log(`DOCS TRUTH WARN — make_release INCLUDE_FILES 缺文件: ${facts.release_include_missing.join(", ")}`);
  bad = 1;
} else if (facts.deploy_files_missing_from_include.length) {
  console.log(`DOCS TRUTH WARN — DEPLOY 文档文件列表含 INCLUDE_FILES 之外的条目: ${facts.deploy_files_missing_from_include.join(", ")}`);
  bad = 1;
} else {
  console.log("DOCS TRUTH OK（事实表输出完毕；用 --assert key=value 做文档门禁）");
}
process.exit(bad ? 2 : 0);
