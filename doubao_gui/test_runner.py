# -*- coding: utf-8 -*-
"""test_runner.py —— Python 侧功能覆盖 runner（三态套件 + JSON/MD 双报告 + 元测试, 零第三方依赖）。

三态语义（与 scripts/feature_runner.mjs 同构, 事项 py-feature-manifest）:
  stable → 门禁: 任何失败 exit 2（红）
  known  → 已知失败: 只在报告里如实记录（knownFailed），不红
  local  → 需真实外网/站点/GUI 会话: 默认跳过（skipped）不计入覆盖; --with-local 才跑

覆盖率语义（--meta 守住, 改计算必先过它; 与 Node coverageStats 同式）:
  features_covered_by_run = passed 数（failed 绝不计入覆盖）
  feature_coverage_percent = passed / (可跑条目数 = total - skipped) × 100，两位小数（failed 留在分母拉低）

用法:
  py -X utf8 doubao_gui/test_runner.py                # 跑 stable（known 只报告; local 跳过）
                                                      #   → reports/python_feature_report.{json,md}
  py -X utf8 doubao_gui/test_runner.py --with-local   # 连 local 一起跑
  py -X utf8 doubao_gui/test_runner.py --meta         # 只跑元测试（覆盖率语义回归）

实现注记:
  - probe.cmd 按空格切分后子进程执行（与 Node runCmd 同式; 本清单命令无引号参数）, 输出按 utf-8 解码
    （子进程一律 py -X utf8）；同一命令被多条 entry 共享时只执行一次（缓存, 同 Node cmdGroup）。
  - expectStr = 输出包含该字面子串（步骤头用字面匹配, 避免 ④/（）等正则元字符转义噪音）;
    expect = 按正则匹配（re.search, 与 Node expect 同语义）。
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)  # 仓库根（reports/ 落这里, 与 Node runner 同一目录树）
sys.path.insert(0, _HERE)
from feature_manifest import FEATURES, EXCLUDED, suites  # noqa: E402

CMD_TIMEOUT_SEC = 600  # selftest 含子进程/租约 TTL 断言, 上限放宽到 10 分钟（Node 300s 同量级）


# ---------- 覆盖率计算（纯函数, 元测试的守卫对象; 与 Node coverageStats 逐字段同式） ----------
def coverage_stats(results, total=None):
    """统计口径: covered=passed；分母=total-skipped（failed 留在分母里拉低覆盖率, 绝不剔除）。
    百分比用「乘 1e4 后 +0.5 取整」模拟 JS Math.round（Python round 是银行家舍入, 不与 Node 同式）。"""
    passed = sum(1 for r in results if r["status"] == "passed")
    failed = sum(1 for r in results if r["status"] == "failed")
    known_failed = sum(1 for r in results if r["status"] == "knownFailed")
    skipped = sum(1 for r in results if r["status"] == "skipped")
    run_total = len(results) if total is None else total
    runnable = run_total - skipped
    percent = int(passed / runnable * 10000 + 0.5) / 100 if runnable > 0 else 0
    return {"total": run_total, "passed": passed, "failed": failed, "knownFailed": known_failed,
            "skipped": skipped, "features_covered_by_run": passed,
            "feature_coverage_percent": percent}


def meta_test():
    """元测试: 守住覆盖率语义（失败不计入覆盖 / skipped 不进分母 / knownFailed 不红）。与 Node metaTest 同例。"""
    fake = [{"id": "a", "status": "passed"}, {"id": "b", "status": "passed"},
            {"id": "c", "status": "failed"}, {"id": "d", "status": "skipped"}]
    s = coverage_stats(fake)
    ok = (s["features_covered_by_run"] == 2 and s["feature_coverage_percent"] == 66.67
          and s["failed"] == 1 and s["skipped"] == 1 and s["knownFailed"] == 0)
    print(f"  [{'OK' if ok else 'FAIL'}] 元测试: passed=2/failed=1/skipped=1/total=4 → covered=2、coverage=66.67%（失败不计入覆盖、skipped 不进分母）")
    s2 = coverage_stats([{"id": "x", "status": "passed"}, {"id": "y", "status": "knownFailed"}], total=3)
    ok2 = s2["features_covered_by_run"] == 1 and s2["feature_coverage_percent"] == 33.33 and s2["knownFailed"] == 1
    print(f"  [{'OK' if ok2 else 'FAIL'}] 元测试: knownFailed 不计入 covered 且不红（covered=1、total=3 → 33.33%）")
    if not (ok and ok2):
        sys.exit(2)
    print("META TEST PASS（覆盖率语义守住）")
    sys.exit(0)


# ---------- probe 执行 ----------
_CMD_CACHE = {}  # cmd → {"code": int, "output": str}（同一命令被多条 entry 共享时只跑一次）


def run_cmd(cmd):
    if cmd in _CMD_CACHE:
        return _CMD_CACHE[cmd]
    args = cmd.split(" ")
    try:
        proc = subprocess.run(args, cwd=_ROOT, capture_output=True, timeout=CMD_TIMEOUT_SEC)
        entry = {"code": proc.returncode,
                 "output": (proc.stdout or b"").decode("utf-8", "replace") + (proc.stderr or b"").decode("utf-8", "replace")}
    except subprocess.TimeoutExpired as e:
        out = e.stdout or b""
        if isinstance(out, str):
            out = out.encode("utf-8", "replace")
        entry = {"code": 124, "output": out.decode("utf-8", "replace") + f"\n[timeout] {CMD_TIMEOUT_SEC}s 到达: {cmd}"}
    except FileNotFoundError as e:
        entry = {"code": 127, "output": f"[spawn 失败] {e}（命令: {cmd}）"}
    _CMD_CACHE[cmd] = entry
    return entry


def eval_probe(probe):
    """与 Node evalProbe 同构: file（mustContain 静态断言）/ multi（全部子断言）/ cmd（exit=0 + 输出匹配）。"""
    kind = probe.get("kind")
    if kind == "file":
        p = os.path.join(_ROOT, probe.get("file") or "")
        if not os.path.isfile(p):
            return {"ok": False, "detail": f"文件不存在: {probe.get('file')}"}
        try:
            with open(p, "r", encoding="utf-8") as f:
                src = f.read()
        except OSError as e:
            return {"ok": False, "detail": f"读取失败: {e}"}
        missing = [s for s in (probe.get("mustContain") or []) if s not in src]
        if missing:
            return {"ok": False, "detail": f"缺少标记: {' ; '.join(missing)}"}
        return {"ok": True, "detail": f"{probe.get('file')} 含全部 {len(probe.get('mustContain') or [])} 个标记"}
    if kind == "multi":
        for sub in probe.get("all") or []:
            r = eval_probe(sub)
            if not r["ok"]:
                return r
        return {"ok": True, "detail": f"{len(probe.get('all') or [])} 个子断言全部通过"}
    if kind == "cmd":
        res = run_cmd(probe.get("cmd") or "")
        if res["code"] != 0:
            return {"ok": False, "detail": f"exit={res['code']}: {res['output'][-300:]}"}
        expect = probe.get("expect")
        if expect and not re.search(expect, res["output"]):
            return {"ok": False, "detail": f"输出未匹配 /{expect}/: {res['output'][-300:]}"}
        expect_str = probe.get("expectStr")
        if expect_str and expect_str not in res["output"]:
            return {"ok": False, "detail": f"输出未包含字面标记 {expect_str!r}: {res['output'][-300:]}"}
        return {"ok": True, "detail": "exit=0" + (" + 输出匹配" if (expect or expect_str) else "")}
    return {"ok": False, "detail": f"未知 probe kind: {kind}"}


# ---------- 主流程 ----------
def main():
    argv = sys.argv[1:]
    if "--meta" in argv:
        meta_test()
    with_local = "--with-local" in argv
    by_suite = suites()
    total = len(FEATURES) + len(by_suite["known"]) + len(by_suite["local"])
    print(f"PYTHON FEATURE RUNNER — stable{'=+local' if with_local else ''}套件，共 {total} 条 entry"
          f"（EXCLUDED {len(EXCLUDED)} 条不入分母）")
    results = []
    for suite, entries in (("stable", by_suite["stable"]), ("known", by_suite["known"]), ("local", by_suite["local"])):
        for f in entries:
            if suite == "local" and not with_local:
                results.append({"id": f["id"], "suite": suite, "status": "skipped",
                                "detail": "local 套件默认跳过（--with-local 连跑）"})
                print(f"  [SKIP] {f['id']}（local）")
                continue
            r = eval_probe(f["probe"])
            if r["ok"]:
                status = "passed"
            elif suite == "known":
                status = "knownFailed"
            else:
                status = "failed"
            results.append({"id": f["id"], "suite": suite, "status": status, "detail": r["detail"]})
            tag = "OK" if r["ok"] else ("KNOWN" if suite == "known" else "FAIL")
            print(f"  [{tag}] {f['id']} — {r['detail'][:160]}")

    stats = coverage_stats(results, total=total)
    report = {
        "ran_at": datetime.now().isoformat(timespec="seconds"),
        "suite_mode": ("stable+known+local" if with_local else "stable+known"),
        **stats,
        "excluded": EXCLUDED,
        "results": results,
    }
    out_dir = os.path.join(_ROOT, "reports")
    os.makedirs(out_dir, exist_ok=True)
    json_path = os.path.join(out_dir, "python_feature_report.json")
    md_path = os.path.join(out_dir, "python_feature_report.md")
    with open(json_path, "w", encoding="utf-8") as f:
        f.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    md = [
        "# Python Feature Coverage Report",
        "",
        f"- 生成时间: {report['ran_at']}（py -X utf8 doubao_gui/test_runner.py{' --with-local' if with_local else ''}）",
        f"- features_total: {stats['total']}（EXCLUDED {len(EXCLUDED)} 条不入分母）",
        f"- features_covered_by_run: **{stats['features_covered_by_run']}**",
        f"- feature_coverage_percent: **{stats['feature_coverage_percent']}%**（failed 不计入覆盖；skipped 不进分母）",
        f"- passed {stats['passed']} / failed {stats['failed']} / knownFailed {stats['knownFailed']} / skipped {stats['skipped']}",
        "",
        "| id | suite | status | detail |",
        "|---|---|---|---|",
    ] + [f"| {r['id']} | {r['suite']} | {r['status']} | {str(r['detail']).replace('|', '\\|')[:120]} |" for r in results] + [
        "",
        "## 不做机检覆盖的宣称（EXCLUDED）",
        "",
    ] + [f"- **{e['id']}**: {e['reason']}" for e in EXCLUDED] + [""]
    with open(md_path, "w", encoding="utf-8") as f:
        f.write("\n".join(md))

    stable_failed = [r for r in results if r["suite"] == "stable" and r["status"] == "failed"]
    print()
    print(f"报告: reports/python_feature_report.json / reports/python_feature_report.md")
    print(f"coverage: {stats['features_covered_by_run']}/{stats['total'] - stats['skipped']} = "
          f"{stats['feature_coverage_percent']}%（failed {stats['failed']} / knownFailed {stats['knownFailed']} / "
          f"skipped {stats['skipped']}）")
    if stable_failed:
        print(f"PYTHON FEATURE RUNNER FAIL — stable 套件 {len(stable_failed)} 项未过: "
              f"{', '.join(r['id'] for r in stable_failed)}")
        return 2
    print("PYTHON FEATURE RUNNER PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
