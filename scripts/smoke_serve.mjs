#!/usr/bin/env node
/**
 * smoke_serve.mjs —— serve 冒烟测试（零依赖，Node ≥21，配合仓库根 doubao_session_tool.mjs）
 *
 * 流程:
 *   1) 取随机高位端口（18990-19489 区间）与临时工作区目录
 *   2) 以子进程启动 `serve --port <p> --workspace <tmp> --no-open`
 *   3) 等 3 秒后 GET http://127.0.0.1:<p>/api/health，断言 HTTP 200 且 body.ok === true
 *      （子进程尚在启动时允许短暂重试，总等待上限 10 秒）
 *   4) SSE 断线补发: 首连全量回放（每帧带 id: seq）→ 断线 → 带 Last-Event-ID 重连，
 *      断言只回放新帧并收到 event: resumed 回执（回归「断线重连整屏重放 1000 条」）
 *   5) 结束子进程，按结果 process.exit(0 / 1)
 *
 * 用法: node scripts/smoke_serve.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "..", "doubao_session_tool.mjs");
// 端口区间 18990-19489（500 个）。与 smoke_tenant.mjs（19500-19999）、
// fe_tabcheck.mjs（20000-20399）错开，三个冒烟脚本并行跑也不会互撞。
const PORT_BASE = 18990; // 随机高位端口基线: 18990 + rand(0..499)
const INITIAL_WAIT_MS = 3000; // 按约定先等 3 秒
const RETRY_WAIT_MS = 10000; // serve 偶发慢启动时的追加等待上限

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[smoke] ${m}`);

async function getHealth(port) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    const body = await resp.json().catch(() => null);
    return { status: resp.status, body };
  } catch (e) {
    return { status: 0, body: null, error: String(e && e.message ? e.message : e) };
  }
}

/** 读一段 SSE 流，直到凑够 expectFrames 个 data 帧或超时。返回 { frames, lastId, resumed }。
 *  resumed 是服务端 event: resumed 帧的内容（仅重连时下发）。 */
async function readSse(port, headers, expectFrames, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const res = await fetch(`http://127.0.0.1:${port}/api/logs`, { headers, signal: ac.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const frames = [];
  let lastId = null;
  let resumed = null;
  try {
    while (frames.length < expectFrames) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!raw.trim() || raw.startsWith(":")) continue; // 心跳/空帧
        const idm = raw.match(/^id: (\d+)$/m);
        if (idm) lastId = Number(idm[1]);
        if (/^event: resumed/m.test(raw)) {
          const dm = raw.match(/^data: (.*)$/m);
          resumed = dm ? JSON.parse(dm[1]) : {};
          continue;
        }
        const dm = raw.match(/^data: (.*)$/m);
        if (dm) frames.push(JSON.parse(dm[1]));
      }
    }
  } catch { /* 超时中断即返回已收到的部分 */ }
  clearTimeout(timer);
  try { await reader.cancel(); } catch { /* 连接已断 */ }
  return { frames, lastId, resumed };
}

/** SSE 断线补发断言组。errors 数组由调用方传入，失败项 push 字符串。 */
async function checkSseResume(port, errors) {
  const ck = (name, cond, extra) => { if (!cond) errors.push(`${name}${extra ? `（${extra}）` : ""}`); };
  try {
    const first = await readSse(port, {}, 3, 4000);
    ck("SSE 首连: 收到历史帧且每帧带 seq",
      first.frames.length >= 1 && first.frames.every((f) => typeof f.seq === "number"),
      JSON.stringify(first.frames.map((f) => f.seq)));
    ck("SSE 首连: lastId 与最后一帧 seq 一致",
      first.lastId !== null && first.frames.length > 0 && first.lastId === first.frames[first.frames.length - 1].seq,
      `lastId=${first.lastId}`);
    ck("SSE 首连: 不下发 resumed 帧（首连不是重连）", first.resumed === null);

    // 造几条新日志后再重连
    await fetch(`http://127.0.0.1:${port}/api/report`).catch(() => { /* 只为产生日志 */ });
    await new Promise((r) => setTimeout(r, 400));

    const second = await readSse(port, { "Last-Event-ID": String(first.lastId) }, 1, 4000);
    ck("SSE 重连: 只回放 lastId 之后的新帧（不再整屏重放 1000 条）",
      second.frames.length >= 1 && second.frames.every((f) => f.seq > first.lastId),
      JSON.stringify(second.frames.map((f) => f.seq)));
    ck("SSE 重连: 收到 resumed 回执且 replayed 与新帧数一致",
      !!second.resumed && second.resumed.replayed === second.frames.length && second.resumed.fromSeq === first.lastId,
      JSON.stringify(second.resumed));
    ck("SSE 重连: resumed 报告 ringMax=1000", !!second.resumed && second.resumed.ringMax === 1000, JSON.stringify(second.resumed));

    const third = await readSse(port, { "Last-Event-ID": "1" }, 1, 4000);
    ck("SSE 极小游标: 能正常回放且 resumed.lost 为数字",
      third.frames.length >= 1 && !!third.resumed && typeof third.resumed.lost === "number", JSON.stringify(third.resumed));
    if (!errors.length) log("OK: SSE 断线补发（id: seq + Last-Event-ID 游标回放 + resumed 回执）");
  } catch (e) {
    errors.push(`SSE 断线补发检查异常: ${e && e.message ? e.message : e}`);
  }
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (process.platform === "win32") {
      // Windows: node 进程可能带子进程，用 taskkill 整树结束
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
      const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 已退出 */ } }, 2000);
      if (typeof t.unref === "function") t.unref();
    }
  } catch { /* 已退出 */ }
}

async function runOnce(attempt) {
  const port = PORT_BASE + Math.floor(Math.random() * 500);
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao_smoke_ws_"));
  const args = [TOOL, "serve", "--port", String(port), "--workspace", wsDir, "--no-open"];
  log(`#${attempt} 子进程启动: node ... serve --port ${port} --workspace ${wsDir} --no-open`);
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  const absorb = (buf, d) => (buf + d.toString("utf8")).slice(-20000);
  child.stdout.on("data", (d) => { out = absorb(out, d); });
  child.stderr.on("data", (d) => { err = absorb(err, d); });

  const errors = [];
  try {
    await sleep(INITIAL_WAIT_MS);
    let r = await getHealth(port);
    for (let i = 0; i < RETRY_WAIT_MS / 500 && r.status !== 200 && child.exitCode === null; i++) {
      await sleep(500);
      r = await getHealth(port);
    }
    if (child.exitCode !== null) errors.push(`子进程提前退出（code=${child.exitCode}）`);
    if (r.status !== 200) {
      errors.push(`GET /api/health HTTP=${r.status}${r.error ? `（${r.error}）` : ""}`);
    } else if (!r.body || r.body.ok !== true) {
      errors.push(`GET /api/health 响应 ok !== true: ${JSON.stringify(r.body)}`);
    } else {
      log(`OK: GET /api/health → 200 · ok=true · tool=${r.body.tool} · version=${r.body.version} · authRequired=${r.body.authRequired}`);
      await checkSseResume(port, errors);
    }
  } catch (e) {
    errors.push(`异常: ${e && e.message ? e.message : e}`);
  } finally {
    killChild(child);
    await sleep(500);
    killChild(child); // 双保险: 首次信号被吞时再补一次
    try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch { /* 临时目录留给系统清理 */ }
  }

  if (errors.length) {
    log(`#${attempt} 失败: ${errors.join("; ")}`);
    if (out.trim()) log(`#${attempt} --- serve stdout（末尾）---\n${out.slice(-1500)}`);
    if (err.trim()) log(`#${attempt} --- serve stderr（末尾）---\n${err.slice(-1500)}`);
    return false;
  }
  log(`#${attempt} 通过: serve 可启动、/api/health 正常、子进程已结束`);
  return true;
}

const ATTEMPTS = 3; // 端口随机碰撞等偶发因素 → 最多换 3 个端口重试
for (let i = 1; i <= ATTEMPTS; i++) {
  if (await runOnce(i)) process.exit(0);
}
log(`连续 ${ATTEMPTS} 次尝试均失败`);
process.exit(1);
