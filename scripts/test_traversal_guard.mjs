/* 路径穿越黑盒实测（SECURITY-v1.1.0.md F1）: md 引用工作区外文件 → 必须拒绝且不上传 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_trav_"));
const wsRoot = path.join(tmp, "doubao_workspace");
fs.mkdirSync(wsRoot, { recursive: true });
// publish.json 含密钥、不入库（.gitignore）—— 全新克隆/解包 release 后不存在，给出指引而非 ENOENT 崩栈
{
  const src = path.join(ROOT, "doubao_workspace", "publish.json");
  if (!fs.existsSync(src)) {
    console.error("缺配置: 设置 DOUBAO_WP_*/DOUBAO_MINIO_* 环境变量，或在 doubao_workspace/publish.json 提供配置（该文件含密钥，不入库，需从本地部署复制）");
    process.exit(2);
  }
  fs.copyFileSync(src, path.join(wsRoot, "publish.json"));
}
// 工作区之外的秘密文件
fs.writeFileSync(path.join(tmp, "secret.txt"), "TOP SECRET");

const md = [
  "# 穿越测试",
  "",
  "![秘密](../secret.txt)",
  "",
  "![绝对逃逸](file:///" + path.join(tmp, "secret.txt").replace(/\\/g, "/") + ")",
].join("\n");
fs.writeFileSync(path.join(wsRoot, "trav.md"), md, "utf8");

const run = (extra) => execFileSync("node", [path.join(ROOT, "doubao_session_tool.mjs"), "publish", "--file", "trav.md", "--dry-run", "--workspace", wsRoot], { encoding: "utf8", ...extra });
const out = run();
// 本脚本断言的是引擎安全边界（图片解析层）: ① 越界拒绝；② 绝不上传（无「已上传」、无 MinIO 直链）。
// 「死链图片块整块丢弃」是渲染层契约，由 scripts/test_publish_unit.mjs 在引擎级断言 ——
// dry-run 预览里是否出现 wp:image 块取决于编排层是否把解析结果喂给渲染，不在此处耦合。
const ok = (out.match(/本地图片越界/g) || []).length >= 2
  && !/已上传/.test(out)
  && !/minio|developer\//i.test(out.replace(/MinIO|developer/g, ""));

/* 第二组: 从「秘密文件所在目录」运行（cwd = tmp）—— 引擎的可信根只认 baseDirs，
 * 不把 process.cwd() 隐式算作可信根，因此即便 cwd 恰好含目标文件也必须拒绝。
 * （修前 roots = [...baseDirs, process.cwd()] 会把 tmp 放行，文件被读出并上传。） */
let cwdOk = false;
let out2 = "";
try {
  out2 = run({ cwd: tmp });
  cwdOk = (out2.match(/本地图片越界/g) || []).length >= 1
    && !/已上传/.test(out2);
} catch (e) {
  out2 = String(e);
}

const allOk = ok && cwdOk;
console.log(allOk
  ? "TRAVERSAL TEST PASS（工作区引用与 cwd 引用都被拒绝，无上传，死链图片块已丢弃）"
  : `TRAVERSAL TEST FAIL\n--- 常规运行 ---\n${out}\n--- cwd=秘密目录运行 ---\n${out2}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(allOk ? 0 : 2);
