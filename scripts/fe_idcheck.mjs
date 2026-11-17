// fe_idcheck.mjs —— 校验前端引用的每个 el[id] 都在 HTML 里有对应元素（严格版）
//
// 抽取界标（v0.2.2 起与 check_fe.mjs 一致）: 用主文件里 CONSOLE_HTML 数组收尾处那行行首注释
//   //__CONSOLE_HTML_END__
// 早期界标是「行首 ].join(」——前端脚本内部一旦出现 ].join( 字样（嵌套数组 joins 等）就会被
// 误判成数组结束、抽取截断、报出莫名奇妙的缺失，很难自查。注释锚不可能出现在数据里，
// 且 eval 后再断言结果确实是数组，双保险。改动主文件时这行注释必须留着。
import fs from "node:fs";

const END_MARK = "//__CONSOLE_HTML_END__";
const src = fs.readFileSync(new URL("../doubao_session_tool.mjs", import.meta.url), "utf8");

const s = src.indexOf("const CONSOLE_HTML = [");
if (s < 0) { console.error("EXTRACT_FAIL: 找不到 const CONSOLE_HTML = ["); process.exit(1); }
const m = src.indexOf("\n" + END_MARK, s);
if (m < 0) {
  console.error(`EXTRACT_FAIL: 找不到界标 ${END_MARK}（它必须独占一行、行首无缩进，紧跟 CONSOLE_HTML 数组的 ].join 之后）`);
  process.exit(1);
}
const region = src.slice(s, m);
// 有界区间内从后往前找 ].join( —— 界标保证了区间里只有 CONSOLE_HTML 一个数组，
// 所以最后一个 ].join( 必定是它的终结符（前端脚本内部出现该字样也不会误判）。
const j = region.lastIndexOf("].join(");
if (j < 0) { console.error("EXTRACT_FAIL: 界标之前找不到 ].join(，CONSOLE_HTML 数组结构被改过？"); process.exit(1); }
let arr;
try {
  arr = eval("(" + region.slice(0, j + 1).replace("const CONSOLE_HTML = ", "") + ")");
} catch (err) {
  console.error("EXTRACT_FAIL: 数组表达式求值异常 ——", String(err && err.message ? err.message : err).slice(0, 300));
  process.exit(1);
}
if (!Array.isArray(arr) || arr.length < 10) {
  console.error(`EXTRACT_FAIL: 界标后的表达式不是预期的数组（length=${arr && arr.length}），界标位置可能被移动过`);
  process.exit(1);
}
const html = arr.join("\n");
const js = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));

// HTML 中定义的 id
const htmlIds = new Set([...html.matchAll(/\bid="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));

// JS 里通过 el.xxx 访问的
const elRefs = [...new Set([...js.matchAll(/\bel\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))].sort();

const missing = elRefs.filter((id) => !htmlIds.has(id));
console.log("html ids:", htmlIds.size, " el refs:", elRefs.length);
console.log(missing.length ? "MISSING HTML IDS:" : "ALL_EL_REFS_RESOLVE");
for (const m of missing) console.log("  MISS " + m);

// IDS 数组逐行解析（逗号可能带尾随空格，按逗号切分更稳）
const arrStart = js.indexOf("var IDS = [");
const arrEnd = js.indexOf("];", arrStart);
const arrBody = js.slice(arrStart + "var IDS = [".length, arrEnd);
const listed = arrBody.split(",").map((x) => x.trim().replace(/^"|"$/g, "").replace(/^'|'$/g, "")).filter(Boolean);
console.log("IDS listed:", listed.length);
const bad = listed.filter((id) => !htmlIds.has(id));
console.log(bad.length ? "IDS entries missing in HTML:" : "ALL_IDS_RESOLVE");
for (const b of bad) console.log("  BAD " + b);
