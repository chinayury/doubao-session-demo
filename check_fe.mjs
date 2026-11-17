// 维护工具: 抽取 doubao_session_tool.mjs 里 CONSOLE_HTML 的前端 JS 并做语法校验。
// 背景: 前端 JS 是嵌在字符串里的, node --check 整个文件查不出前端语法错误, 改控制台前端后必须跑:
//   node check_fe.mjs   →  FRONTEND_SYNTAX_OK 即通过
//
// 抽取界标（v0.2.2 改）: 用主文件里 CONSOLE_HTML 数组收尾处那行行首注释
//   //__CONSOLE_HTML_END__
// 早期界标是「行首 ].join(」——前端脚本内部一旦出现 ].join( 字样（嵌套数组 joins 等）就会被
// 误判成数组结束、抽取截断、报出莫须有的前端语法错误，很难自查。注释锚不可能出现在数据里，
// 且 eval 后再断言结果确实是数组，双保险。改动主文件时这行注释必须留着。
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const END_MARK = "//__CONSOLE_HTML_END__";
const src = fs.readFileSync(path.join(import.meta.dirname, "doubao_session_tool.mjs"), "utf8");
const s = src.indexOf("const CONSOLE_HTML = [");
if (s < 0) {
  console.log("FRONTEND_EXTRACT_FAIL: 找不到 const CONSOLE_HTML = [");
  process.exit(1);
}
const m = src.indexOf("\n" + END_MARK, s);
if (m < 0) {
  console.log(`FRONTEND_EXTRACT_FAIL: 找不到界标 ${END_MARK}（它必须独占一行、行首无缩进，紧跟 CONSOLE_HTML 数组的 ].join 之后）`);
  process.exit(1);
}
const region = src.slice(s, m);
// 有界区间内从后往前找 ].join( —— 界标保证了区间里只有 CONSOLE_HTML 一个数组，
// 所以最后一个 ].join( 必定是它的终结符（前端脚本内部出现该字样也不会误判）。
const j = region.lastIndexOf("].join(");
if (j < 0) {
  console.log("FRONTEND_EXTRACT_FAIL: 界标之前找不到 ].join(，CONSOLE_HTML 数组结构被改过？");
  process.exit(1);
}
let arr;
try {
  arr = eval("(" + region.slice(0, j + 1).replace("const CONSOLE_HTML = ", "") + ")");
} catch (err) {
  console.log("FRONTEND_EXTRACT_FAIL: 数组表达式求值异常 ——", String(err && err.message ? err.message : err).slice(0, 300));
  process.exit(1);
}
if (!Array.isArray(arr) || arr.length < 10) {
  console.log(`FRONTEND_EXTRACT_FAIL: 界标后的表达式不是预期的数组（length=${arr && arr.length}），界标位置可能被移动过`);
  process.exit(1);
}
const html = arr.join("\n");
const js = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));

// 附带诊断: CONSOLE_HTML 的字符串元素里不允许出现 ASCII 单引号（会破坏外层字符串字面量）。
// selftest 也有同款断言，这里额外给出精确行列号——约束本身靠工具兜底，但报错必须能定位。
const badQuote = [];
arr.forEach((line, i) => {
  const at = String(line).indexOf("'");
  if (at >= 0) badQuote.push(`  第 ${i + 1} 个元素 第 ${at + 1} 列: ${String(line).slice(Math.max(0, at - 40), at + 40)}`);
});
if (badQuote.length) {
  console.log(`FRONTEND_QUOTE_FAIL: CONSOLE_HTML 有 ${badQuote.length} 处 ASCII 单引号（会破坏外层字符串字面量，改用双引号或 String.fromCharCode(39)）`);
  console.log(badQuote.slice(0, 8).join("\n"));
  process.exit(1);
}

const f = path.join(os.tmpdir(), "console_fe.js");
fs.writeFileSync(f, js);
try {
  execSync(`node --check ${JSON.stringify(f)}`);
  console.log("FRONTEND_SYNTAX_OK", js.length, "chars", `(数组 ${arr.length} 行)`);
} catch (err) {
  console.log("FRONTEND_SYNTAX_FAIL");
  console.log(String(err.stderr).slice(0, 900));
  process.exit(1);
}
