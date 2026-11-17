# -*- coding: utf-8 -*-
"""publish_wp.py —— 发布引擎（Python 版，与 Node 版 wordpress_publish.mjs 行为对齐、配置互通）

职责（被 doubao_gui.py 的「发布」按钮与 selftest 调用）:
  1. 配置: 读取工作区 publish.json（+ DOUBAO_WP_* / DOUBAO_MINIO_* 环境变量覆盖），
     与 Node 版共用同一份配置文件（含密钥，已列入 .gitignore，勿提交勿外传）
  2. 转换: 导出 Markdown → WordPress 区块编辑器（Gutenberg）原生块
     （段落/标题/嵌套列表/表格/代码/引用/图片/分隔线 + 行内粗斜体/链接/行内代码）
  3. 图片: 提取文档中的图片引用（Markdown 语法 + 未知块 JSON 片段救援），本地/远程统一
     转存 MinIO（Key 含内容哈希 → 同图复用、绝不覆盖既有对象），正文 URL 重写为匿名直链
  4. 发布: WordPress REST API（应用密码 Basic 认证）创建/更新文章；
     发布状态回写 manifest（幂等跳过 / --force 更新原文）

仅用 Python 标准库（urllib/hashlib/hmac/json），与项目零依赖约定一致。
"""

import base64
import hashlib
import hmac as hmac_mod
import ipaddress
import json
import os
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request

from setting import settings
from utils import log, now_str, html_escape  # 统一入口: HTML 转义不再本模块重复定义
from network import safe_href  # S2: 发布层 img src 与导出层共用同一 scheme 不变量
from network import _is_unc_path  # PY-08: UNC 判定单一实现（re-export 引用，非第二份定义；S7 同源）
from pure_crypto import encrypt_publish_config, decrypt_publish_config, ENC_PBKDF2_ITERATIONS

PUBLISH_CONFIG_FILE = "publish.json"
PUBLISH_CONFIG_ENC_FILE = "publish.json.enc"

# 明文迁移提示每进程只打一次（编排层一次发布可能多次读配置, 重复提示只会淹没日志）
_plain_hint_shown = False

UA = "doubao-session-tool-publish/1.0"

# 出站统一超时（PUT 也走 _http_raw，不再单独 120s）—— 默认值收敛到 setting
OUTBOUND_TIMEOUT = settings.OUTBOUND_TIMEOUT

# ================= 配置 =================

_PUBLISH_ENV_MAP = {
    "wpUrl": "DOUBAO_WP_URL",
    "wpUser": "DOUBAO_WP_USER",
    "wpAppPassword": "DOUBAO_WP_APP_PASSWORD",
    "wpStatus": "DOUBAO_WP_STATUS",
    "wpEditorType": "DOUBAO_WP_EDITOR_TYPE",
    "wpCategories": "DOUBAO_WP_CATEGORIES",
    "wpTags": "DOUBAO_WP_TAGS",
    "minioEndpoint": "DOUBAO_MINIO_ENDPOINT",
    "minioBucket": "DOUBAO_MINIO_BUCKET",
    "minioAccessKey": "DOUBAO_MINIO_AK",
    "minioSecretKey": "DOUBAO_MINIO_SK",
    "minioPrefix": "DOUBAO_MINIO_PREFIX",
    "minioPublicBase": "DOUBAO_MINIO_PUBLIC_BASE",
    "allowPrivateImages": "DOUBAO_ALLOW_PRIVATE_IMAGES",
    "imageTarget": "DOUBAO_IMAGE_TARGET",
    "minioPrivateBucket": "DOUBAO_MINIO_PRIVATE_BUCKET",
    "minioPresignExpiresSec": "DOUBAO_MINIO_PRESIGN_EXPIRES_SEC",
}


def publish_config_template():
    """publish.json 模板（缺配置时打印给用户照抄填写）。

    主口令通道（三选一已取定，写进文档与模板注释）: **环境变量 DOUBAO_PUBLISH_MASTER_KEY 优先**，
    不做交互输入（本引擎可能跑在 GUI 后台线程，input() 会挂死任务队列）；
    未设主口令时：明文 publish.json 照常可用（每次发布打迁移提示），加密 .enc 文件按「配置缺失」fail0
    处理 —— 绝不回退读旧明文（否则加密形同虚设）。解密失败（口令错/文件损坏）同走 fail0。
    环境变量 DOUBAO_WP_* / DOUBAO_MINIO_* 的覆盖优先级不受加密影响。"""
    return {
        "wpUrl": "http://your-wordpress-site:8080",
        "wpUser": "doubao-publisher",
        "wpAppPassword": "xxxx xxxx xxxx xxxx xxxx xxxx",
        "wpStatus": "publish",
        "wpEditorType": "blocks",
        "wpCategories": "",
        "wpTags": "",
        "minioEndpoint": "https://your-minio-endpoint:9000",
        "minioBucket": "your-bucket",
        "minioAccessKey": "your-access-key",
        "minioSecretKey": "your-secret-key",
        "minioPrefix": "blog/2026/01",
        "minioPublicBase": "",
        "imageMaxBytes": 20971520,
        "allowPrivateImages": False,
        "imageTarget": "auto",
        "minioPrivateBucket": False,
        "minioPresignExpiresSec": 3600,
    }


def load_publish_config(ws_root):
    """读配置: publish.json（或加密的 publish.json.enc）为基础，同名环境变量逐项覆盖；
    返回 None = 未配置/不可用（调用方应打印模板并走 fail0）。

    凭据加密（④）: publish.json 含 WP 应用密码与 MinIO Secret Key，明文落盘会被
    备份/同步工具/误贴日志带出去。字节格式与 Node 版完全互通（见 pure_crypto.py 顶部契约）:
      · 设置了 DOUBAO_PUBLISH_MASTER_KEY 且存在明文 publish.json → 加密落盘 .enc、
        往返校验一致后才删除明文（迁移失败保留明文照常工作）;
      · 解密失败 → 按「发布配置缺失」处理并提示主口令错误，**绝不回退读取旧明文**
        （否则加密形同虚设）; 主口令丢失则加密配置无法恢复，只能删除后重配。"""
    global _plain_hint_shown
    plain_path = os.path.join(ws_root, PUBLISH_CONFIG_FILE)
    enc_path = os.path.join(ws_root, PUBLISH_CONFIG_ENC_FILE)
    master_key = os.environ.get("DOUBAO_PUBLISH_MASTER_KEY") or ""

    file_cfg = None
    if os.path.exists(enc_path):
        if not master_key:
            log.error(f"[publish] 检测到加密配置 {enc_path}，但未设置 DOUBAO_PUBLISH_MASTER_KEY —— 无法解密"
                      "（主口令丢失则加密配置无法恢复，只能删除后重配）")
            return None
        try:
            with open(enc_path, "r", encoding="utf-8") as f:
                file_cfg = decrypt_publish_config(f.read(), master_key)
        except Exception as e:
            # 解密失败绝不回退读旧明文: 否则加密形同虚设
            log.error(f"[publish] {enc_path} 解密失败: {e} —— 最常见原因是主口令错误"
                      "（DOUBAO_PUBLISH_MASTER_KEY）；按配置缺失处理，绝不回退读取明文")
            return None
    elif os.path.exists(plain_path):
        try:
            with open(plain_path, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            file_cfg = loaded if (isinstance(loaded, dict) and loaded) else {}
        except (json.JSONDecodeError, OSError) as e:
            log.error(f"{PUBLISH_CONFIG_FILE} 解析失败: {e}（常见原因: 尾逗号/少引号/只写了一半/"
                      "BOM；修复或删除该文件后重试，配置模板见下方输出）")
            return None
        if master_key:
            # 迁移: 明文 → 加密。加密落盘 + 往返校验一致后才删除明文；失败保留明文照常工作。
            try:
                enc_text = encrypt_publish_config(file_cfg, master_key, iterations=ENC_PBKDF2_ITERATIONS)
                with open(enc_path, "w", encoding="utf-8") as f:
                    f.write(enc_text + "\n")
                rt = decrypt_publish_config(enc_text, master_key)
                if json.dumps(rt, ensure_ascii=False, sort_keys=True) != json.dumps(file_cfg, ensure_ascii=False, sort_keys=True):
                    raise RuntimeError("加密往返校验不一致")
                os.remove(plain_path)
                log.error(f"[publish] 凭据已加密迁移: {plain_path} → {enc_path}（明文已删除）。"
                          "主口令来自 DOUBAO_PUBLISH_MASTER_KEY —— 请妥善保管，丢失后加密配置无法恢复")
            except Exception as e:
                log.error(f"[publish] publish.json 加密迁移失败: {e}（保留明文文件，本次按明文继续）")
        elif not _plain_hint_shown:
            _plain_hint_shown = True
            log.error(f"[publish] 提示: publish.json 目前是明文凭据（WP 应用密码 / MinIO Secret Key）。"
                      f"设置环境变量 DOUBAO_PUBLISH_MASTER_KEY 后再运行一次 publish，即自动迁移为加密的 {PUBLISH_CONFIG_ENC_FILE}")

    cfg = dict(file_cfg or {})
    for k, env in _PUBLISH_ENV_MAP.items():
        v = os.environ.get(env)
        if v:
            cfg[k] = v
    need = ["wpUrl", "wpUser", "wpAppPassword", "minioEndpoint", "minioBucket", "minioAccessKey", "minioSecretKey"]
    if any(not str(cfg.get(k) or "").strip() for k in need):
        return None
    # minioPrefix 分段校验（与 Node 对齐）: "../other-bucket" 这类值会写到配置桶之外的路径，
    # 必须在配置层拦下；空段（a//b）会让对象 key 含 "//"，经代理规范化后语义漂移。
    prefix = str(cfg.get("minioPrefix") or "").strip().strip("/")
    if not prefix:
        prefix = "dev/202610/blog"
    all_segs = prefix.split("/")
    bad_seg = next((s for s in all_segs if s == "" or s == "." or s == ".." or "\\" in s
                    or any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)), None)
    if bad_seg is not None:
        raise ValueError(f"发布配置错误: minioPrefix 段不合法（\"{cfg.get('minioPrefix')}\" → 段 "
                         f"\"{bad_seg if bad_seg else '(空段)'}\"）—— 每段须非空、不等于 . 或 ..、不含反斜杠与控制字符")
    cfg["minioPrefix"] = "/".join(all_segs)
    cfg["wpStatus"] = cfg.get("wpStatus") if cfg.get("wpStatus") in ("publish", "draft", "pending", "private") else "publish"
    cfg["wpEditorType"] = "classic" if cfg.get("wpEditorType") == "classic" else "blocks"
    cfg["allowPrivateImages"] = cfg.get("allowPrivateImages") is True or str(cfg.get("allowPrivateImages", "")).lower() == "true"
    # 图片落点路由（④）: imageTarget ∈ auto|wp-media|minio; 私有桶语义与预签名时效
    cfg["imageTarget"] = cfg.get("imageTarget") if cfg.get("imageTarget") in ("auto", "wp-media", "minio") else "auto"
    cfg["minioPrivateBucket"] = cfg.get("minioPrivateBucket") is True or str(cfg.get("minioPrivateBucket", "")).lower() == "true"
    try:
        # PY2-04②（增补轮三，与 Node 下限对齐）: 预签名有效期下限 60s —— 1s 的短签名实际不可用
        cfg["minioPresignExpiresSec"] = max(60, min(604800, int(float(cfg.get("minioPresignExpiresSec") or 3600))))
    except (TypeError, ValueError):
        cfg["minioPresignExpiresSec"] = 3600
    # imageMaxBytes 宽松解析（与 Node Number() || 默认 对齐）: 此前 int("20MB") 直接 ValueError
    # 击穿整个 cmd_publish。非数字且非空 → warn 后回落默认；数值语义（1e7/true 等）保持不变。
    _im = cfg.get("imageMaxBytes")
    try:
        _im_n = int(float(_im)) if _im is not None else None
    except (TypeError, ValueError):
        _im_n = None
    if not _im_n:
        if _im not in (None, ""):
            log.warn(f"imageMaxBytes 配置非法（{_im!r}），回落默认 20971520")
        _im_n = 20971520
    cfg["imageMaxBytes"] = max(1024, _im_n)
    # PY2-03（增补轮三，与 Node 出站超时拆档对齐）: GET/REST 一档 60s，PUT/大对象上传更大一档
    # 180s（弱网上传大图不再挤占同一预算）；publish.json 的 fetchTimeoutMs / fetchTimeoutPutMs
    # 可覆盖。此前 Python 全部 60s 一档，慢链路上传大图必超时而 Node 成功。
    try:
        cfg["fetchTimeoutMs"] = max(1000, int(float(cfg.get("fetchTimeoutMs") or 60000)))
    except (TypeError, ValueError):
        cfg["fetchTimeoutMs"] = 60000
    try:
        cfg["fetchTimeoutPutMs"] = max(cfg["fetchTimeoutMs"], int(float(cfg.get("fetchTimeoutPutMs") or 180000)))
    except (TypeError, ValueError):
        cfg["fetchTimeoutPutMs"] = max(cfg["fetchTimeoutMs"], 180000)
    cfg["minioPublicBase"] = str(cfg.get("minioPublicBase") or "").rstrip("/") or \
        f"{str(cfg['minioEndpoint']).rstrip('/')}/{cfg['minioBucket']}"
    cfg["wpUrl"] = str(cfg["wpUrl"]).rstrip("/")
    return cfg


# ================= 通用小工具 =================

def _sha256_hex(b):
    return hashlib.sha256(b).hexdigest()


def _hmac(key, data):
    return hmac_mod.new(key, data.encode("utf-8"), hashlib.sha256).digest()


def _aws_uri_encode(s):
    # RFC3986 严格版（SigV4 规范: !'()* 也要转义）
    return re.sub(r"[!'()*]", lambda c: "%" + format(ord(c.group(0)), "02X").upper(),
                  urllib.parse.quote(str(s), safe="-_.~"))


# ================= SSRF 防护 =================

def _ip_is_private(ip):
    """统一 IP 私网判定: 覆盖 IPv4 私网段、127/8、0/8、169.254/16、100.64/10（CGNAT）、
    IPv6 回环/链路本地/唯一本地（fc00::/7）与 ::ffff:0:0/96（IPv4-mapped，先解映射再判）。"""
    if ip.version == 6:
        mapped = None
        try:
            mapped = getattr(ip, "ipv4_mapped", None)
        except Exception:
            mapped = None
        if mapped is not None:
            ip = mapped  # ::ffff:127.0.0.1 之类按其承载的 IPv4 判定
        elif ip in ipaddress.ip_network("::ffff:0:0/96"):
            return True  # 未映射的 IPv4-translation 段一律视为内网（图源不该出现在这里）
    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return True
    if ip.version == 4:
        if ip.is_private or ip in ipaddress.ip_network("100.64.0.0/10"):
            return True
    else:
        if ip.is_private:  # fc00::/7 unique-local 等
            return True
    return False


def is_private_host(hostname):
    """私网/本机地址判定（SSRF 防护）: 用 ipaddress 覆盖点分十进制之外的字面量
    （::1、::ffff:10.0.0.1、fc00::/7、fe80::/10、100.64.0.0/10、2130706433 等非点分形态
    由 getaddrinfo 兜底 —— 调用方 _assert_public_host 对域名做解析后逐 IP 复判）。"""
    h = str(hostname or "").lower().rstrip(".")
    if not h:
        return True
    if h == "localhost" or h.endswith(".localhost") or h.endswith(".local") or h.endswith(".internal"):
        return True
    host = h[1:-1] if h.startswith("[") and h.endswith("]") else h  # [::1] 形式剥方括号
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None:
        return _ip_is_private(ip)
    m = re.match(r"^(\d{1,3}(?:\.\d{1,3}){3})$", host)
    if m:
        # 形如 IPv4 但段越界（999.1.1.1）: ipaddress 解析不了 → 保守按私网拒绝
        return True
    return False


def assert_public_host(hostname):
    """域名 → getaddrinfo 解析后逐 IP 复判（堵 DNS Rebinding/十进制整数绕过缺口）。
    返回 None=放行；返回字符串=拒绝原因。allowPrivateImages 放开时由调用方短路。"""
    if is_private_host(hostname):
        return (f"私网/本机地址默认拒绝（SSRF 防护；如确有内网图源请在 publish.json 设 "
                f"allowPrivateImages: true）: {hostname}")
    try:
        infos = socket.getaddrinfo(str(hostname), None)
    except Exception as e:
        return f"域名解析失败（SSRF 防护，拒绝无法核实的出站目标）: {hostname}: {e}"
    for info in infos:
        sa = info[4]
        ip_txt = str(sa[0] if sa else "")
        if ip_txt and is_private_host(ip_txt):
            return (f"私网/本机地址默认拒绝（SSRF 防护；DNS 解析到内网地址）: {hostname} → {ip_txt}；"
                    f"如确有内网图源请在 publish.json 设 allowPrivateImages: true")
    return None


# ================= MinIO（S3 SigV4，path-style，标准库实现） =================

def s3_authorization_header(method, url, payload_hash, access_key, secret_key,
                            region="us-east-1", service="s3", amz_date=None, extra_headers=None,
                            path_already_encoded=False):
    """AWS Signature V4（单请求、定长 payload、path-style）。
    path_already_encoded=True: url 的路径已按段编码（_minio_put_url 产物），canonical URI 直接采用——
    增补轮三 PY-01 与 Node 同形（wordpress_publish.mjs s3AuthorizationHeader 的 pathAlreadyEncoded）:
    此前对已编码路径二次编码，key/prefix 含中文/空格/'!'()*% 时请求路径与签名 URI 不一致，
    MinIO 必返 SignatureDoesNotMatch(403)、全部图片转存失败。"""
    from urllib.parse import urlsplit, parse_qsl
    u = urlsplit(url)
    canonical_uri = u.path if path_already_encoded else ("/".join(_aws_uri_encode(seg) for seg in u.path.split("/")) or "/")
    pairs = sorted((_aws_uri_encode(k), _aws_uri_encode(v)) for k, v in parse_qsl(u.query, keep_blank_values=True))
    canonical_query = "&".join(f"{k}={v}" for k, v in pairs)
    h = {"host": u.netloc,
         "x-amz-content-sha256": payload_hash, "x-amz-date": amz_date}
    for k, v in (extra_headers or {}).items():
        h[k.lower()] = str(v)
    names = sorted(h)
    canonical_headers = "".join(f"{n}:{str(h[n]).strip()}\n" for n in names)
    signed_headers = ";".join(names)
    canonical_request = "\n".join([method.upper(), canonical_uri, canonical_query,
                                   canonical_headers, signed_headers, payload_hash])
    date_stamp = amz_date[:8]
    scope = f"{date_stamp}/{region}/{service}/aws4_request"
    string_to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, _sha256_hex(canonical_request.encode("utf-8"))])
    k_date = _hmac(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_signing = _hmac(_hmac(_hmac(k_date, region), service), "aws4_request")
    signature = hmac_mod.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    return (f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}")


def _minio_public_url(cfg, key):
    return f"{cfg['minioPublicBase']}/" + "/".join(urllib.parse.quote(s) for s in key.split("/"))


def _minio_put_url(cfg, key):
    return f"{str(cfg['minioEndpoint']).rstrip('/')}/{cfg['minioBucket']}/" + "/".join(urllib.parse.quote(s) for s in key.split("/"))


def _http_raw(url, method="GET", headers=None, data=None, timeout=60):
    req = urllib.request.Request(url, method=method, data=data)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    req.add_header("User-Agent", UA)
    ctx = urllib.request.build_opener()
    return ctx.open(req, timeout=timeout)


def _put_timeout(cfg):
    """PY2-03: PUT/大对象上传档（fetchTimeoutPutMs，毫秒→秒，缺省回落 OUTBOUND_TIMEOUT）。"""
    try:
        ms = int(float((cfg or {}).get("fetchTimeoutPutMs") or 0))
    except (TypeError, ValueError):
        ms = 0
    return max(OUTBOUND_TIMEOUT, ms / 1000.0) if ms > 0 else OUTBOUND_TIMEOUT


def _cfg_get_timeout(cfg):
    """PY2-03: GET/REST 档（fetchTimeoutMs，毫秒→秒，缺省回落 OUTBOUND_TIMEOUT）。"""
    try:
        ms = int(float((cfg or {}).get("fetchTimeoutMs") or 0))
    except (TypeError, ValueError):
        ms = 0
    return max(OUTBOUND_TIMEOUT, ms / 1000.0) if ms > 0 else OUTBOUND_TIMEOUT


def minio_upload_if_absent(cfg, key, body, content_type, private_bucket=None):
    """上传对象到 MinIO；已存在直接复用（绝不覆盖）。返回 {url, existed}。
    private_bucket=True（cfg.minioPrivateBucket）: 跳过匿名探测/复核 —— 匿名 GET 必然 403，
    URL 由调用方按需转预签名（私有桶不开放匿名读，④）。"""
    if private_bucket is None:
        private_bucket = bool(cfg.get("minioPrivateBucket"))
    public_url = _minio_public_url(cfg, key)
    if not private_bucket:
        try:
            with _http_raw(public_url) as r:
                if r.status == 200:
                    return {"url": public_url, "existed": True}
                if r.status not in (404, 403):
                    raise RuntimeError(f"MinIO 存在性探测返回 {r.status}")
        except urllib.error.HTTPError as e:
            if e.code not in (404, 403):
                raise RuntimeError(f"MinIO 存在性探测返回 {e.code}")
        except urllib.error.URLError as e:
            raise RuntimeError(f"MinIO 不可达: {e.reason}")
    amz_date = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    payload_hash = _sha256_hex(body)
    authorization = s3_authorization_header(
        "PUT", _minio_put_url(cfg, key), payload_hash,
        cfg["minioAccessKey"], cfg["minioSecretKey"], amz_date=amz_date,
        extra_headers={"content-type": content_type},
        path_already_encoded=True)   # PY-01: put_url 已按段编码，签名不得二次编码
    try:
        with _http_raw(_minio_put_url(cfg, key), method="PUT",
                       headers={"Authorization": authorization, "x-amz-date": amz_date,
                                "x-amz-content-sha256": payload_hash, "Content-Type": content_type,
                                "Content-Length": str(len(body))},
                       data=body, timeout=_put_timeout(cfg)) as r:   # PY2-03: PUT 用大档超时
            if r.status != 200:
                raise RuntimeError(f"MinIO PUT {key} -> {r.status}")
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"MinIO PUT {key} -> {e.code}: {e.read(200)!r}")
    # 匿名 GET 复核（同时确认桶策略允许直链读取；私有桶跳过——匿名必然 403）。
    # HTTPError 必须转成友好 RuntimeError: 否则裸 HTTPError 穿到任务层只剩一句 "HTTP Error 403"。
    if not private_bucket:
        try:
            with _http_raw(public_url) as v:
                if v.status != 200:
                    prefix_scope = "/".join(key.split("/")[:2])
                    raise RuntimeError(f"上传后匿名直链校验失败（GET {public_url} -> {v.status}）—— 检查桶策略是否覆盖 {prefix_scope}/*")
        except urllib.error.HTTPError as e:
            prefix_scope = "/".join(key.split("/")[:2])
            raise RuntimeError(f"上传后匿名直链校验失败（GET {public_url} -> {e.code}）—— 检查桶策略是否覆盖 {prefix_scope}/*")
    return {"url": public_url, "existed": False}


# ================= 图片落点路由（④: 私密文档不进匿名桶） =================

def resolve_image_target(cfg, doc_status, override=None):
    """私密文档的图片不进匿名可读桶 —— 默认（imageTarget=auto）下
    status=private →（minioPrivateBucket ? MinIO+短时效预签名 : WP 媒体库）
    其余           → MinIO 匿名直链（行为与旧版一致）。
    imageTarget=wp-media|minio 为显式强制（private + minio 时仍按私有桶给预签名）。
    （与 Node resolveImageTarget 逐分支对齐。）"""
    t = str(override or (cfg or {}).get("imageTarget") or "auto").lower()
    priv = str(doc_status) == "private"
    if t == "wp-media":
        return "wp-media"
    if t == "minio":
        return "minio-presign" if (priv and (cfg or {}).get("minioPrivateBucket")) else "minio"
    return ("minio-presign" if (cfg or {}).get("minioPrivateBucket") else "wp-media") if priv else "minio"


def images_need_retry(images):
    """编排层辅助: 图片结果里带 needRetry 标记 → 该文档本轮不发布，待修复后重试。"""
    return isinstance(images, list) and any(isinstance(i, dict) and i.get("needRetry") is True for i in images)


def s3_presigned_url(url, expires_in_sec=3600, access_key=None, secret_key=None,
                     region="us-east-1", service="s3", amz_date=None):
    """SigV4 预签名 GET URL（私有桶短时效直链）: 签名放查询串，无需 Authorization 头。
    传入的 url 须为 _minio_public_url/_minio_put_url 产物（路径已严格编码）。
    （与 Node s3PresignedUrl 同算法同字段，双端签名可互相验证。）"""
    from urllib.parse import urlsplit, parse_qsl, urlunsplit
    u = urlsplit(url)
    now = amz_date or time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    date_stamp = now[:8]
    scope = f"{date_stamp}/{region}/{service}/aws4_request"
    q = dict(parse_qsl(u.query, keep_blank_values=True))
    q["X-Amz-Algorithm"] = "AWS4-HMAC-SHA256"
    q["X-Amz-Credential"] = f"{access_key}/{scope}"
    q["X-Amz-Date"] = now
    q["X-Amz-Expires"] = str(max(1, min(604800, int(expires_in_sec or 3600))))
    q["X-Amz-SignedHeaders"] = "host"
    pairs = sorted((_aws_uri_encode(k), _aws_uri_encode(v)) for k, v in q.items())
    canonical_request = "\n".join(["GET", u.path or "/",
                                   "&".join(f"{k}={v}" for k, v in pairs),
                                   f"host:{u.netloc}\n", "host", "UNSIGNED-PAYLOAD"])
    string_to_sign = "\n".join(["AWS4-HMAC-SHA256", now, scope,
                                _sha256_hex(canonical_request.encode("utf-8"))])
    k_date = _hmac(("AWS4" + (secret_key or "")).encode("utf-8"), date_stamp)
    k_signing = _hmac(_hmac(_hmac(k_date, region), service), "aws4_request")
    signature = hmac_mod.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    q["X-Amz-Signature"] = signature
    return urlunsplit((u.scheme, u.netloc, u.path,
                       "&".join(f"{_aws_uri_encode(k)}={_aws_uri_encode(v)}" for k, v in sorted(q.items())),
                       u.fragment))


def wp_upload_media(cfg, filename, body, content_type="image/png"):
    """上传到 WP 媒体库（私密文档图片落点; 零依赖手拼 multipart/form-data）。返回 {id, url}。"""
    auth = base64.b64encode(f"{cfg['wpUser']}:{cfg['wpAppPassword']}".encode("utf-8")).decode("ascii")
    boundary = "----doubaoSessionTool" + _sha256_hex(f"{time.time_ns()}".encode("utf-8"))[:16]
    fn_ascii = re.sub(r"[^\x20-\x7e]", "_", str(filename))
    part = ("\r\n".join([
        f"--{boundary}",
        f'Content-Disposition: form-data; name="file"; filename="{fn_ascii}"',
        f"Content-Type: {content_type}",
        "",
    ]).encode("utf-8") + body + f"\r\n--{boundary}--\r\n".encode("utf-8"))
    req = urllib.request.Request(f"{cfg['wpUrl']}/wp-json/wp/v2/media", method="POST", data=part)
    req.add_header("Authorization", f"Basic {auth}")
    req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
    req.add_header("Content-Disposition", f'attachment; filename="{fn_ascii}"')
    req.add_header("User-Agent", UA)
    try:
        with urllib.request.urlopen(req, timeout=_put_timeout(cfg)) as r:   # PY2-03: 媒体上传用 PUT 大档
            data = json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read().decode("utf-8") or "{}")
        except Exception:
            detail = {}
        raise RuntimeError(f"WordPress 媒体上传失败（POST /wp-json/wp/v2/media -> HTTP {e.code}"
                           f"{(': ' + str(detail.get('message'))) if detail.get('message') else ''}）")
    if not isinstance(data, dict) or data.get("id") is None:
        raise RuntimeError("WordPress 媒体上传响应缺少 id")
    if not data.get("source_url"):
        raise RuntimeError("WordPress 媒体上传响应缺少 source_url")
    return {"id": data["id"], "url": data["source_url"]}


# ================= 图片引用提取与解析 =================

_MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+\"[^\"]*\")?\s*\)")
_RAW_JSON_URL_RE = re.compile(r"([A-Za-z_]*[iI]mage[A-Za-z_]*)\\?\"?\s*:\s*\\?\"((?:https?:)?//[^\"\\\s)（]+)")
_IMG_EXT_URL_RE = re.compile(r"((?:https?:)?//[^\s\"'\\）()]+\.(?:png|jpe?g|webp|gif|avif|bmp)(?:\?[^\s\"'\\）()]*)?)", re.I)

def _fm_scalar(v):
    """PY2-05: frontmatter 标量归一 —— 被逗号污染成数组的 title/status 取首元素（与 Node publish-F10 一致）；
    空数组归 None（truthy 短路不再吞掉 cfg 默认值）。"""
    if isinstance(v, list):
        return v[0] if v else None
    return v


# PY-08（增补轮三）: UNC 形态在发布层同样禁止 —— 本地图片分支此前先 os.path.isfile 再做
# realpath 越界校验，\\attacker\share\x.png 会直接发起 SMB 出站连接（NTLM 凭据材料外泄/
# 不可达时阻塞），与 network 层 S7 封杀的威胁同源。判定复用 network._is_unc_path（单一实现）。

# PY-02（增补轮三，与 Node inspectImageBytes/looksLikeExecutableMarkup/imageMagicType 同形）:
# 图片魔数白名单 fail-closed —— 扩展名/Content-Type 都可造假，任意二进制此前只要不含
# SVG/HTML 标记即可按扩展名映射 contentType 上传进匿名公开桶。现在: 命中 PNG/JPEG/GIF/
# WebP/AVIF/BMP 魔数白名单才放行，ext/contentType 以魔数为准；可执行标记（script/iframe/
# object/embed/body/html）直接拒绝。
_IMG_MAGIC_EXE_RE = re.compile(rb"<\s*(script|iframe|object|embed|body|html)\b", re.I)


def looks_like_executable_markup(buf):
    return bool(_IMG_MAGIC_EXE_RE.search(bytes(buf[:65536])))


def image_magic_type(buf):
    b = bytes(buf[:16])
    if b.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if b.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if b.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if len(buf) >= 12 and buf[0:4] == b"RIFF" and buf[8:12] == b"WEBP":
        return "webp"
    if len(buf) >= 12 and buf[4:8] == b"ftyp" and bytes(buf[8:12]).lower().startswith(b"avif"):
        return "avif"
    if b.startswith(b"BM"):
        return "bmp"
    return None


def inspect_image_bytes(buf):
    """读字节后的统一校验 → (ext or None, reject_reason or None)。
    fail-closed: SVG/HTML 标记拒、可执行标记拒、魔数白名单不命中一律拒。"""
    low = bytes(buf[:65536]).lower()
    if b"<svg" in low or low.lstrip().startswith(b"<?xml") \
            or b"<!doctype html" in low or b"<html" in low:
        return None, "SVG 图片拒绝转存（可携带脚本，匿名直链有风险）；已保留原 URL"
    if looks_like_executable_markup(buf):
        return None, "图片载荷含可执行标记（script/iframe/object/embed/body/html），拒绝转存"
    ext = image_magic_type(buf)
    if not ext:
        return None, "图片魔数白名单不命中（仅放行 PNG/JPEG/GIF/WebP/AVIF/BMP），拒绝转存；已保留原 URL"
    return ext, None

_EXT_BY_CT = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
              "image/avif": "avif", "image/bmp": "bmp"}
_CT_BY_EXT = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp",
              "gif": "image/gif", "avif": "image/avif", "bmp": "image/bmp"}


def strip_code_for_images(md):
    """剥离围栏代码与行内代码（B7: 示例代码里的 ![]() 不参与图片提取）。"""
    text = re.sub(r"```[\s\S]*?(?:```|$)", " ", str(md))
    text = re.sub(r"~~~[\s\S]*?(?:~~~|$)", " ", text)
    return re.sub(r"`[^`\n]*`", " ", text)


def collect_image_refs(md):
    """提取图片引用（src → {alt, src}，保持出现顺序去重；先剥离代码块，B7）。"""
    md = strip_code_for_images(md)
    refs = {}

    def add(src, alt=""):
        src = src.strip()
        if src and src not in refs:
            refs[src] = {"alt": alt.strip(), "src": src}

    for m in _MD_IMAGE_RE.finditer(md):
        add(m.group(2), m.group(1))
    for m in _RAW_JSON_URL_RE.finditer(md):
        add(m.group(2).replace("\\u002F", "/"))
    for m in _IMG_EXT_URL_RE.finditer(md):
        # PY-04（增补轮三，与 Node extRe 的链接上下文排除同形）: 纯超链接 [文本](https://e.com/manual.png)
        # 的目标 URL 不是图片引用 —— 此前被误收：白费一次下载与上传、manifest 的 images 计数虚高；
        # 私密文档（strict_images）下更会因该"伪图片"解析失败整篇 needRetry 不发布。
        # Python 不支持变长 lookbehind，改为对匹配起点前文本做「以 ]( 结尾」的排除判断
        # （scheme 已包含在匹配串内，无需再排除）。
        if md[:m.start(1)].endswith("]("):
            continue
        add(m.group(1))
    return list(refs.values())


def _ext_from_url(src):
    # S1: svg 从候选剔除 —— 攻击者 URL 后缀 .svg 此前能把 ext 定成 svg、contentType 透传
    # image/svg+xml，载荷进匿名公开桶后即成存储型 XSS 载体。SVG 一律拒绝（含脚本）。
    m = re.search(r"\.(png|jpe?g|webp|gif|avif|bmp)(?:$|[?#])", src, re.I)
    return m.group(1).lower().replace("jpeg", "jpg") if m else None


def _sniff_reject(buf, ct=""):
    """读字节后的统一魔数嗅探（扩展名/Content-Type 都可造假）:
    S1: 对**全量缓冲**扫描全部标记（此前只看前 512 字节且 HTML 只查前缀 —— 攻击者用注释
    填充即可把 <svg/<!doctype html 推出嗅探窗口）: 含 <svg / <?xml / <!doctype html / <html
    任意一处即拒（对真实 PNG/JPEG 是近乎不可能的字节序列, fail-closed）。"""
    low = bytes(buf).lower()
    if b"<svg" in low or low.lstrip().startswith(b"<?xml") \
            or b"<!doctype html" in low or b"<html" in low:
        return "SVG 图片拒绝转存（可携带脚本，匿名直链有风险）；已保留原 URL"
    return None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """禁自动跟随 30x: 由 resolve_image_bytes 自行逐跳复判（每跳都重过 SSRF 校验）。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER_NO_REDIRECT = urllib.request.build_opener(_NoRedirect)


def _fetch_remote_image(src, image_max_bytes, allow_private_images, dry_run=False):
    """逐跳受控的远程图片抓取: 每跳（含重定向目标）都重做 scheme+SSRF 判定。"""
    url = src
    for _hop in range(6):
        try:
            parsed = urllib.parse.urlparse(url)
        except Exception:
            return {"error": "URL 无法解析"}
        if parsed.scheme not in ("http", "https"):
            return {"error": "仅允许 http(s) 图片"}
        if not allow_private_images:
            err = assert_public_host(parsed.hostname)
            if err:
                return {"error": err}
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            r = _OPENER_NO_REDIRECT.open(req, timeout=OUTBOUND_TIMEOUT)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                loc = (e.headers.get("Location") or "").strip()
                if not loc:
                    return {"error": f"重定向缺少 Location（HTTP {e.code}）"}
                url = urllib.parse.urljoin(url, loc)
                continue
            return {"error": f"下载失败 HTTP {e.code}"}
        except Exception as e:
            return {"error": f"下载失败: {e}"}
        try:
            with r:
                if r.status != 200:
                    return {"error": f"下载失败 HTTP {r.status}"}
                ct = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if ct == "image/svg+xml":
                    # S1: 远端自报 SVG 直接拒绝（不等嗅探，双保险）
                    return {"error": "SVG 图片拒绝转存（可携带脚本，匿名直链有风险）；已保留原 URL"}
                # dry-run 只做探测（读前 64KB 做魔数/类型嗅探），不做全量下载 —— 64KB 与
                # 嗅探窗口对齐，注释填充绕不过探测
                buf = r.read(65536 if dry_run else image_max_bytes + 1)
        except Exception as e:
            return {"error": f"下载失败: {e}"}
        if not dry_run and len(buf) > image_max_bytes:
            return {"error": f"图片超过大小上限（{len(buf)} > {image_max_bytes}）"}
        # PY-02: 统一 fail-closed 校验（SVG/可执行标记/魔数白名单），ext 以魔数为准
        ext, reject = inspect_image_bytes(buf)
        if reject:
            return {"error": reject}
        # S1/PY-02: contentType 一律由本端按魔数映射（绝不透传远端头 —— 远端可伪造任意类型）
        return {"bytes": buf, "contentType": _CT_BY_EXT.get(ext, "image/jpeg"), "ext": ext,
                "probe_only": bool(dry_run)}
    return {"error": "重定向次数过多（>5 跳），已中止（SSRF 防护）"}


def resolve_image_bytes(ref, base_dirs=(), image_max_bytes=20971520, allow_private_images=False, dry_run=False):
    """解析一个图片引用 → {bytes, contentType, ext} 或 {error}。

    安全边界（B4/B5/B6）: 远程仅 http(s) 且私网地址默认拒绝（SSRF，逐跳复判 + DNS 解析复核）;
    SVG 一律拒绝转存（按魔数嗅探而非只看扩展名/Content-Type）;
    本地路径 realpath 必须落在允许根目录内（拒绝 ../ 逃逸；允许根只取显式 baseDirs，不再隐式信任 cwd）。
    """
    src = ref["src"].strip()
    if src.startswith("file://"):
        from urllib.parse import urlparse, unquote
        try:
            # Windows: file:///C:/x → pathname "/C:/x"，去掉盘符前导斜杠才是合法本地路径
            src = unquote(re.sub(r"^/([A-Za-z]:)", r"\1", urlparse(src).path))
        except Exception:
            pass
    if re.match(r"^https?://", src, re.I):
        return _fetch_remote_image(src, image_max_bytes, allow_private_images, dry_run=dry_run)
    # PY-08: UNC 形态在任何本地分支都不许触 —— os.path.isfile 对 \\host\share 会发起 SMB
    # 出站连接并自动 NTLM 认证（凭据材料外泄）且不可达时阻塞（与 network 层 S7 同源威胁）。
    if _is_unc_path(src):
        return {"error": f"拒绝 UNC 路径（防 SMB 凭据外泄/阻塞）: {src}"}
    candidates = [src] if os.path.isabs(src) else [os.path.join(d, src) for d in base_dirs]
    found = next((c for c in candidates if os.path.isfile(c)), None)
    if not found:
        return {"error": f"本地文件不存在: {src}（尝试过 {', '.join(candidates)}）"}
    real = os.path.realpath(found)
    if _is_unc_path(real):
        return {"error": f"拒绝 UNC 路径（防 SMB 凭据外泄/阻塞）: {src}"}
    roots = []
    for d in list(base_dirs):  # 允许根只取显式配置（发布目录/工作区），不再并入 os.getcwd()
        try:
            roots.append(os.path.realpath(d).lower())
        except Exception:
            pass
    real_low = real.lower()
    if not roots or not any(real_low == r or real_low.startswith(r + os.sep) for r in roots):
        return {"error": f"本地图片越界（拒绝工作区之外的文件）: {src}"}
    with open(real, "rb") as f:
        buf = f.read(image_max_bytes + 1)
    if len(buf) > image_max_bytes:
        return {"error": f"图片超过大小上限（{len(buf)} > {image_max_bytes}）"}
    # PY-02: 本地分支同样过统一 fail-closed 校验（SVG/可执行标记/魔数白名单）
    ext, reject = inspect_image_bytes(buf)
    if reject:
        return {"error": reject}
    return {"bytes": buf, "contentType": _CT_BY_EXT.get(ext, "image/png"), "ext": ext}


def transfer_images_to_minio(cfg, refs, base_dirs=(), on_log=None, dry_run=False,
                             doc_status=None, image_target=None):
    """一批图片引用转存 → {src: {url, key, existed} | {error, needRetry?}}（key 含内容哈希）。
    dry_run=True: 仍做 resolve（保留「本地图片越界」等错误上报），但跳过真实上传 ——
    本地图打「本将上传 <key>（<n> 字节）」日志；远程图只探测不下载。
    落点路由（④）: resolve_image_target(cfg, doc_status, image_target) ——
      私密文档（doc_status=private）或强制 wp-media → WP 媒体库（或私有桶预签名），不走匿名桶；
    失败语义（不再一律「保留原 URL 发布」）:
      · 私密文档/强制 wp-media（strict）: 失败图片带 needRetry=True —— 编排层该文档进待重试不发布
        （私密内容配死链/外链泄露更糟）；
      · 公开文档: 保留原 URL 发布，逐条显式告警并汇总清单。"""
    emit = on_log or (lambda m: None)
    out = {}
    target = resolve_image_target(cfg, doc_status, image_target)
    strict_images = target == "wp-media" or str(doc_status) == "private"  # 失败即待重试
    failed = []
    for ref in refs:
        src = ref["src"]
        try:
            r = resolve_image_bytes(ref, base_dirs=base_dirs,
                                    image_max_bytes=cfg["imageMaxBytes"],
                                    allow_private_images=bool(cfg.get("allowPrivateImages")),
                                    dry_run=dry_run)
            if "error" in r:
                out[src] = {"error": r["error"], "needRetry": True} if strict_images else {"error": r["error"]}
                failed.append(src)
                emit(f"[img] 解析失败{('（本文档标记待重试，暂不发布）' if strict_images else '（保留原 URL 发布）')}: {src} — {r['error']}")
                continue
            if r.get("probe_only"):
                # 远程图 dry-run 探测通过（未全量下载、未上传）—— 保留原 URL 出预览
                out[src] = {"url": src, "dryRun": True}
                emit(f"[img] 本将转存远程图（探测通过，未全量下载/未上传）: {src}")
                continue
            if dry_run:
                digest = _sha256_hex(r["bytes"])[:16]
                key = f"{cfg['minioPrefix']}/{digest}.{r['ext']}"
                out[src] = {"url": src, "key": key, "existed": False, "dryRun": True}
                emit(f"[img] 本将上传 {key}（{len(r['bytes'])} 字节）")
                continue
            if target == "wp-media":
                filename = f"{_sha256_hex(r['bytes'])[:32]}.{r['ext']}"
                media = wp_upload_media(cfg, filename, r["bytes"], r["contentType"])
                out[src] = {"url": media["url"], "key": filename, "wpMediaId": media["id"]}
                emit(f"[img] 已上传到 WP 媒体库（私密文档不走匿名桶）: {media['url']}")
                continue
            digest = _sha256_hex(r["bytes"])
            key = f"{cfg['minioPrefix']}/{digest}.{r['ext']}"
            up = minio_upload_if_absent(cfg, key, r["bytes"], r["contentType"],
                                        private_bucket=bool(cfg.get("minioPrivateBucket")))
            if target == "minio-presign" or cfg.get("minioPrivateBucket"):
                signed = s3_presigned_url(up["url"], expires_in_sec=cfg.get("minioPresignExpiresSec", 3600),
                                          access_key=cfg["minioAccessKey"], secret_key=cfg["minioSecretKey"])
                out[src] = {"url": signed, "key": key, "existed": up["existed"], "presigned": True}
                emit(f"[img] {'已存在，复用' if up['existed'] else '已上传'}（私有桶，返回 {cfg.get('minioPresignExpiresSec', 3600)}s 预签名 URL）: {key}")
            else:
                out[src] = {"url": up["url"], "key": key, "existed": up["existed"]}
                emit(f"[img] {'已存在，复用' if up['existed'] else '已上传'}: {up['url']}")
        except Exception as e:  # 单图失败不阻断整批
            out[src] = {"error": str(e), "needRetry": True} if strict_images else {"error": str(e)}
            failed.append(src)
            emit(f"[img] 转存失败{('（本文档标记待重试，暂不发布）' if strict_images else '（保留原 URL 发布）')}: {src} — {e}")
    if failed and not strict_images:
        emit(f"[img] {len(failed)} 张图片转存失败，正文将保留原 URL 发布: {', '.join(failed)}")
    return out


# ================= Markdown → Gutenberg 块 =================

def _img_src_allowed(src, img_map):
    """S2: 发布层 <img src> 的 scheme 闸（与导出层 safe_href 同一不变量）:
    转存映射出的 url（MinIO/WP 媒体库, 受控来源）直接放行；否则原始 src 必须是
    http(s)（//host 按 https 补全）—— javascript:/data: 等一律拒绝，调用方降级。"""
    u = (img_map.get(src.strip()) or {}).get("url") if img_map else None
    if u:
        return u
    return safe_href(src)


def inline_md_to_html(text, img_map=None):
    """行内转换: 先整体转义 HTML，再按 Markdown 语法还原受限标签（与 Node 版同序）。"""
    img_map = img_map or {}
    stash = []

    def protect(html):
        stash.append(html)
        return f"\x00{len(stash) - 1}\x00"

    s = html_escape(text)
    s = re.sub(r"`([^`]+)`", lambda m: protect(f"<code>{m.group(1)}</code>"), s)

    def _img_repl(m):
        u = _img_src_allowed(m.group(2), img_map)
        if not u:
            # S2: 非 http(s) 的图片 src（javascript:/data: 等）降级为纯文本 alt —— 不渲染 img 标签
            return protect(html_escape(m.group(1)))
        return protect('<img src="%s" alt="%s" />' % (html_escape(u), html_escape(m.group(1))))

    s = _MD_IMAGE_RE.sub(_img_repl, s)
    s = re.sub(r"\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+\"[^\"]*\")?\s*\)",
               lambda m: f'<a href="{html_escape(m.group(2).strip())}" rel="noreferrer">{m.group(1)}</a>'
               if re.match(r"^(https?://|/|#)", m.group(2).strip(), re.I) else m.group(1), s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"__([^_]+)__", r"<strong>\1</strong>", s)
    s = re.sub(r"(^|[^*])\*([^*\s][^*]*)\*", r"\1<em>\2</em>", s)
    s = re.sub(r"~~([^~]+)~~", r"<del>\1</del>", s)
    s = s.replace("\r\n", "<br>\n").replace("\n", "<br>\n")
    # PY2-07（增补轮三）: 还原前校验 stash 下标 —— 正文含真实 \x00数字\x00 序列时此前
    # IndexError 整篇发布失败；越界下标原样保留为普通文本（Node 同设计产出 "undefined" 继续）。
    s = re.sub(r"\x00(\d+)\x00", lambda m: stash[int(m.group(1))] if int(m.group(1)) < len(stash) else m.group(0), s)
    return s


def parse_md_to_ast(md):
    """导出 Markdown → 块 AST（与 Node 版同规则）。块: heading/para/code/quote/list/table/image/hr。"""
    lines = str(md).lstrip("﻿").split("\n")
    ast = []
    para_buf = []
    i = 0
    list_re = re.compile(r"^(\s*)([-*+]|\d+[.)])\s+(.*)$")
    table_sep_re = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$")
    image_only_re = re.compile(r"^\s*!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+\"[^\"]*\")?\s*\)\s*$")

    def flush():
        if para_buf:
            ast.append({"type": "para", "text": "\n".join(para_buf)})
            para_buf.clear()

    while i < len(lines):
        line = lines[i]
        fence = re.match(r"^\s*```\s*(\S*)\s*$", line)
        if fence:
            flush()
            lang = fence.group(1) or ""
            body = []
            i += 1
            while i < len(lines) and not re.match(r"^\s*```\s*$", lines[i]):
                body.append(lines[i])
                i += 1
            i += 1  # 收尾 ```（缺收尾容错: 到文件尾即止）
            ast.append({"type": "code", "lang": lang, "text": "\n".join(body)})
            continue
        h = re.match(r"^(#{1,6})\s+(.*?)\s*#*\s*$", line)
        if h:
            flush()
            ast.append({"type": "heading", "level": len(h.group(1)), "text": h.group(2)})
            i += 1
            continue
        if re.match(r"^\s*(-{3,}|\*{3,}|_{3,})\s*$", line) and not para_buf:
            ast.append({"type": "hr"})
            i += 1
            continue
        if "|" in line and i + 1 < len(lines) and table_sep_re.match(lines[i + 1]):
            flush()

            def split_row(row):
                return [c.strip() for c in re.sub(r"^\||\|$", "", row.strip()).split("|")]

            head = split_row(line)
            align = ["center" if c.startswith(":") and c.endswith(":") else
                     "right" if c.endswith(":") else
                     "left" if c.startswith(":") else None
                     for c in split_row(lines[i + 1])]
            i += 2
            rows = []
            while i < len(lines) and "|" in lines[i] and lines[i].strip():
                rows.append(split_row(lines[i]))
                i += 1
            ast.append({"type": "table", "head": head, "align": align, "rows": rows})
            continue
        if re.match(r"^\s*>\s?", line):
            flush()
            body = []
            while i < len(lines) and re.match(r"^\s*>\s?", lines[i]):
                body.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            ast.append({"type": "quote", "lines": body})
            continue
        if list_re.match(line):
            flush()
            items = []
            while i < len(lines):
                m = list_re.match(lines[i])
                if not m:
                    break
                indent = len(m.group(1).replace("\t", "  "))
                items.append({"level": min(4, indent // 2),
                              "ordered": any(ch.isdigit() for ch in m.group(2)),
                              "text": m.group(3)})
                i += 1
            ast.append({"type": "list", "items": items})
            continue
        img = image_only_re.match(line)
        if img:
            flush()
            ast.append({"type": "image", "alt": img.group(1).strip(), "src": img.group(2).strip()})
            i += 1
            continue
        if not line.strip():
            flush()
            i += 1
            continue
        para_buf.append(line)
        i += 1
    flush()
    return ast


def _render_list(items, level=0, ordered=None):
    """PY-05（增补轮三，与 Node renderList 同形重写）: 每层以「本组最小 level」为门槛分组递归 ——
    修复两类缺陷: ① 首项带缩进（levels [1,1]）此前落 else 分支补「空父节点」，发布后是空弹点 +
    多余层级；② 跳级（levels [0,2]）此前子层以「父层 level+1」为门槛，子条目落空被静默丢项。
    现改为: level==minLevel 的条目做本层节点，其余挂到前一个节点；无前项可挂的深层条目
    提升为本层节点（渲染不丢项），子层递归用「子条目自身 level」归一，任意跳级顺序都能收敛。
    （level/ordered 两参保留兼容旧调用点: ordered=None 时取首条目。）"""
    if not items:
        return ""
    if ordered is None:
        ordered = bool(items[0].get("ordered"))
    min_level = min(it["level"] for it in items)
    nodes = []
    for it in items:
        if it["level"] == min_level:
            nodes.append({"text": it["text"], "ordered": it["ordered"], "children": []})
        elif nodes:
            nodes[-1]["children"].append(it)
        else:
            # 无前项可挂 → 提升为本层节点（渲染不丢项）
            nodes.append({"text": it["text"], "ordered": it["ordered"], "children": []})
    tag = "ol" if ordered else "ul"
    attr = ' {"ordered":true}' if ordered else ""
    out = [f"<!-- wp:list{attr} -->", f"<{tag} class=\"wp-block-list\">"]
    for n in nodes:
        inner = inline_md_to_html(n["text"])
        if n["children"]:
            inner += "\n" + _render_list(n["children"]).strip()
        out.append(f"<!-- wp:list-item -->\n<li>{inner}</li>\n<!-- /wp:list-item -->")
    out.append(f"</{tag}>")
    out.append("<!-- /wp:list -->")
    return "\n".join(out)


def render_wp_blocks(ast, img_map=None, opts=None):
    img_map = img_map or {}
    opts = opts or {}
    out = []
    for b in ast:
        t = b["type"]
        if t == "heading":
            level = min(6, max(2, b["level"]))
            out.append(f'<!-- wp:heading {{"level":{level}}} -->\n<h{level}>{inline_md_to_html(b["text"], img_map)}</h{level}>\n<!-- /wp:heading -->')
        elif t == "para":
            out.append(f'<!-- wp:paragraph -->\n<p>{inline_md_to_html(b["text"], img_map)}</p>\n<!-- /wp:paragraph -->')
        elif t == "code":
            out.append(f'<!-- wp:code -->\n<pre class="wp-block-code"><code>{html_escape(b["text"])}</code></pre>\n<!-- /wp:code -->')
        elif t == "quote":
            inner = "\n".join(f'<!-- wp:paragraph -->\n<p>{inline_md_to_html(ln, img_map)}</p>\n<!-- /wp:paragraph -->' for ln in b["lines"])
            out.append(f'<!-- wp:quote -->\n<blockquote class="wp-block-quote">\n{inner}\n</blockquote>\n<!-- /wp:quote -->')
        elif t == "list":
            out.append(_render_list(b["items"], 0, bool(b["items"] and b["items"][0]["ordered"])))
        elif t == "table":
            def cell(c, tag, al):
                cls = f' class="has-text-align-{al}"' if al else ""
                return f"<{tag}{cls}>{inline_md_to_html(c, img_map)}</{tag}>"

            def align_at(j):
                # align 由分隔行生成（长度=分隔行列数）; 表头/数据行列数多于分隔行时按下标取值
                # 会 IndexError 击穿整篇发布 —— 长度兜底取 None（与 Node renderWpBlocks 一致）。
                aligns = b.get("align") or []
                return aligns[j] if j < len(aligns) else None
            thead = ("<thead><tr>" + "".join(cell(c, "th", align_at(j)) for j, c in enumerate(b["head"])) + "</tr></thead>") if b["head"] else ""
            tbody = "<tbody>" + "".join("<tr>" + "".join(cell(c, "td", align_at(j)) for j, c in enumerate(r)) + "</tr>" for r in b["rows"]) + "</tbody>" if b["rows"] else ""
            out.append(f'<!-- wp:table -->\n<figure class="wp-block-table"><table>{thead}{tbody}</table></figure>\n<!-- /wp:table -->')
        elif t == "image":
            mapped = img_map.get(b["src"]) or {}
            # 本地图片解析失败（缺失/越界/SVG）→ 整块丢弃（嵌进去也是死链且暴露内部路径）；
            # 远程图片转存失败 → 保留原 URL（读者侧可能仍可访问）。
            if mapped.get("error") and not re.match(r"^https?://", b["src"], re.I):
                continue
            url = _img_src_allowed(b["src"], img_map)
            if not url:
                # S2: 非 http(s) 的图片 src（javascript:/data: 等）整块丢弃 —— 与导出层
                # "一个 javascript: 链接就是一次脚本执行" 的同一不变量
                continue
            out.append(f'<!-- wp:image -->\n<figure class="wp-block-image size-large"><img src="{html_escape(url)}" alt="{html_escape(b["alt"])}"/></figure>\n<!-- /wp:image -->')
        elif t == "hr":
            out.append('<!-- wp:separator -->\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n<!-- /wp:separator -->')
    html = "\n\n".join(out)
    if not opts.get("classic"):
        return html
    # classic 模式（B2）: 块注释只由本渲染器独立成行生成，逐字剥离即得经典编辑器 HTML
    return re.sub(r"<!--\s*/?wp:[^>]*-->\n?", "", html).strip()


# ================= 文档预处理 =================

_FRONTMATTER_HEAD_RE = re.compile(r"^---\s*\r?\n")
_FRONTMATTER_END_RE = re.compile(r"^---\s*(\r?\n|$)", re.M)


def extract_frontmatter(md):
    """解析文章头部 frontmatter（零依赖 YAML 子集，B3）: title/categories/tags/excerpt/status/slug。

    键名大小写不敏感；值支持 `a, b` 与 `[a, b]` 两种列表写法；无 frontmatter 返回 ({}, 原文)。
    """
    text = str(md).lstrip("﻿")
    if not _FRONTMATTER_HEAD_RE.match(text):
        return {}, text
    m = _FRONTMATTER_END_RE.search(text, 4)
    if not m:
        return {}, text
    head = text[4:m.start()]
    body = text[m.end():].lstrip("\r\n")
    meta = {}
    for line in head.split("\n"):
        mm = re.match(r"^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$", line.strip())
        if not mm:
            continue
        key = mm.group(1).lower()
        raw = mm.group(2).strip().strip("\"'")
        # 逗号切列表只对真正的列表键（categories/tags）或显式 [...] 形式生效 ——
        # 此前 title: "A, B" 这类含逗号的普通值会被切成数组，进 WP 后 title 变成 "Array"。
        if re.match(r"^\[.*\]$", raw) or ("," in raw and key in ("categories", "tags")):
            meta[key] = [x.strip().strip("\"'") for x in raw.strip("[]").split(",") if x.strip()]
        else:
            meta[key] = raw
    return meta, body


_PREAMBLE_RE = re.compile(r"^>\s*(来源|消息数)\s*[：:]")
_WARNING_RE = re.compile(r"^>\s*⚠️\s*未支持的块类型")


def split_md_title_and_body(md):
    """取首行 h1 为标题；工具元信息行（> 来源 / > 消息数）与未支持块警告行不进正文。"""
    title = ""
    body = []
    for line in str(md).split("\n"):
        m_h1 = re.match(r"^#\s+(.*)$", line)  # ^#\s+ 与 Node 对齐（"#\t标题" 也算; "#标题" 不算）
        if not title and m_h1:
            title = m_h1.group(1).strip()
            continue
        if _PREAMBLE_RE.match(line) or _WARNING_RE.match(line):
            continue
        body.append(line)
    return {"title": title, "bodyMd": "\n".join(body).lstrip("\n")}


# ================= WordPress REST 客户端 =================

def wp_api_request(cfg, method, api_path, body_obj=None):
    auth = base64.b64encode(f"{cfg['wpUser']}:{cfg['wpAppPassword']}".encode("utf-8")).decode("ascii")
    data = json.dumps(body_obj).encode("utf-8") if body_obj is not None else None
    req = urllib.request.Request(f"{cfg['wpUrl']}{api_path}", method=method, data=data)
    req.add_header("Authorization", f"Basic {auth}")
    req.add_header("Content-Type", "application/json")
    req.add_header("Accept", "application/json")
    req.add_header("User-Agent", UA)
    try:
        # PY2-03: GET 走 60s 档（fetchTimeoutMs），POST/PUT 建文走 PUT 大档
        with urllib.request.urlopen(req, timeout=_put_timeout(cfg) if method.upper() in ("POST", "PUT") else max(1.0, _cfg_get_timeout(cfg))) as r:
            wp_api_request.last_headers = {k.lower(): v for k, v in r.headers.items()}
            data = json.loads(r.read().decode("utf-8") or "{}")
            # PY-06（增补轮三，与 Node wpApiRequest POST/PUT 强校验同形）: HTTP 200 但 body 不含
            # id（反代维护页/WAF 拦截页/网关 JSON 错误页）此前被吞成空响应 —— resp.get("id") 为
            # None 仍写 publish.post_id=None 进 manifest 并打印「发布成功 → None」，下次发布
            # post_id 缺失不命中幂等跳过 → 重复建文。GET 列表端点合法返回数组不受影响。
            if method.upper() in ("POST", "PUT"):
                if not (isinstance(data, dict) and data.get("id") is not None):
                    raise RuntimeError(
                        f"WordPress {method} {api_path} 返回异常（HTTP 200 但响应不含 id，"
                        f"疑似反代维护页/WAF 拦截页/网关错误）: {json.dumps(data, ensure_ascii=False)[:200]}")
            return r.status, data
    except urllib.error.HTTPError as e:
        wp_api_request.last_headers = {k.lower(): v for k, v in e.headers.items()} if e.headers else {}
        try:
            detail = json.loads(e.read().decode("utf-8") or "{}")
        except Exception:
            detail = {}
        raise RuntimeError(f"WordPress {method} {api_path} -> HTTP {e.code}: "
                           f"{detail.get('message') or json.dumps(detail)[:200]}")


wp_api_request.last_headers = {}


def _last_header(name):
    """大小写不敏感读取最近一次 wp_api_request 的响应头（monkeypatch 场景缺省为空）。"""
    return (getattr(wp_api_request, "last_headers", None) or {}).get(name.lower())


def _decode_wp_text(s):
    s = re.sub(r"<[^>]*>", "", str(s or ""))
    s = (s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
         .replace("&quot;", '"').replace("&#39;", "'").replace("&apos;", "'")   # PY2-06: 补 &apos;（与 Node decodeWpText 对齐，缺它同题幂等比对失败会重复发文）
         .replace("&hellip;", "…").replace("&nbsp;", " "))
    return re.sub(r"&#(\d+);", lambda m: chr(int(m.group(1))), s).strip()


def wp_find_post_by_title(cfg, title, per_page=100, max_pages=10):
    """WP 侧同题幂等（B1）: 按标题精确检索既有文章；无命中返回 None。
    per_page 提到 100 + orderby=date&order=asc + 按 X-WP-TotalPages 翻页 —— 此前写死
    per_page=20 且不分页，同题文章排在第 20 条之后时漏检 → 重复发文。"""
    needle = str(title or "").strip()
    if not needle:
        return None
    try:
        per_page = min(100, max(1, int(per_page or 100)))
    except (TypeError, ValueError):
        per_page = 100
    try:
        max_pages = max(1, min(50, int(max_pages or 10)))
    except (TypeError, ValueError):
        max_pages = 10
    for page in range(1, max_pages + 1):
        api = (f"/wp-json/wp/v2/posts?per_page={per_page}&page={page}"
               f"&orderby=date&order=asc&search={urllib.parse.quote(needle)}&_fields=id,title,link")
        try:
            _status, posts = wp_api_request(cfg, "GET", api)
        except RuntimeError as e:
            # WP 对「page 超出总页数」返回 400/404 —— 翻到头了，视为没有更多页而非错误
            if page > 1 and ("HTTP 400" in str(e) or "HTTP 404" in str(e)):
                break
            raise
        for p in posts if isinstance(posts, list) else []:
            if _decode_wp_text((p.get("title") or {}).get("rendered")) == needle:
                return {"id": p["id"], "link": p.get("link")}
        try:
            total_pages = int(_last_header("X-WP-TotalPages") or "1")
        except (TypeError, ValueError):
            total_pages = 1
        if page >= total_pages or not (posts if isinstance(posts, list) else []):
            break
    return None


def wp_resolve_terms(cfg, kind, slugs):
    """按 slug 解析分类/标签 ID（只关联既有词；无创建权限/词不存在 → 返回 missing 由调用方告警，B3）。"""
    lst = [s.strip() for s in (slugs if isinstance(slugs, list) else str(slugs or "").split(",")) if s.strip()]
    if not lst:
        return [], []
    taxonomy = "tags" if kind == "tags" else "categories"
    _, terms = wp_api_request(cfg, "GET", f"/wp-json/wp/v2/{taxonomy}?per_page=100&_fields=id,slug,name")
    terms = terms if isinstance(terms, list) else []
    ids, missing = [], []
    for slug in lst:
        hit = next((t for t in terms if t.get("slug") == slug or t.get("name") == slug), None)
        if hit:
            ids.append(hit["id"])
        else:
            missing.append(slug)
    return ids, missing


def _build_post_fields(fields):
    body = {"title": fields["title"], "content": fields["content"]}
    status = fields.get("status")
    if status in ("publish", "draft", "pending", "private"):
        body["status"] = status
    if fields.get("excerpt"):
        body["excerpt"] = fields["excerpt"]
    if fields.get("slug"):
        body["slug"] = fields["slug"]
    if fields.get("categories"):
        body["categories"] = fields["categories"]
    if fields.get("tags"):
        body["tags"] = fields["tags"]
    return body


# ================= 编排: cmd_publish（与 Node 版 cmdPublish 行为对齐） =================

def cmd_publish(ws, sid=None, all_docs=False, file=None, post_title=None, dry_run=False, force=False):
    """发布已导出文档到 WordPress。返回 {ok, published[], skipped[], failed[]}。

    注意: manifest 只 load 一次 —— 任务对象必须取自同一份实例，
    否则发布状态写到旧快照上永不落盘（Node 版修过的同款坑）。
    """
    def fail0(error):
        return {"ok": False, "published": [], "skipped": [],
                "failed": [{"target": sid or file or "all", "error": error}]}

    try:
        cfg = load_publish_config(ws.root)
    except Exception as e:
        return fail0(f"发布配置读取失败: {e}")

    if cfg is None:
        log.error(f"发布配置缺失: 在 {os.path.join(ws.root, PUBLISH_CONFIG_FILE)} 写入以下内容后重试"
                  f"（亦可用 DOUBAO_WP_* / DOUBAO_MINIO_* 环境变量注入；文件含密钥，勿提交勿外传）:")
        log.error(json.dumps(publish_config_template(), ensure_ascii=False, indent=2))
        return fail0("发布配置缺失（publish.json / 环境变量）")

    result = {"ok": True, "published": [], "skipped": [], "failed": []}
    tasks = []
    manifest = None
    if file:
        md_path = os.path.abspath(os.path.join(ws.root, file))
        if not os.path.isfile(md_path):
            log.error(f"文件不存在: {md_path}")
            return fail0(f"文件不存在: {file}")
        # publish-F8 对齐: --file 分支同样 load manifest 并按 realpath 反查记录 ——
        # 此前 rec 恒为 None，发布状态（post_id/needRetry）永远不落盘。
        manifest = ws.load_manifest()
        try:
            real = os.path.realpath(md_path)
        except OSError:
            real = md_path
        rec_hit = None
        for r in manifest.values():
            fmd = (r.get("files") or {}).get("md")
            if not fmd:
                continue
            try:
                if os.path.realpath(os.path.join(ws.root, fmd)) == real:
                    rec_hit = r
                    break
            except OSError:
                continue
        tasks.append({"key": (rec_hit or {}).get("id") or os.path.splitext(os.path.basename(md_path))[0],
                      "rec": rec_hit, "md_path": md_path,
                      "base_dirs": [os.path.dirname(md_path), ws.root], "title0": post_title})
    else:
        manifest = ws.load_manifest()
        targets = [r for r in manifest.values()
                   if r.get("status") in ("exported", "verified")
                   and (r.get("files") or {}).get("md")
                   and os.path.isfile(os.path.join(ws.root, r["files"]["md"]))]
        picked = targets if all_docs else ([r for r in targets if r.get("id") == sid or sid in (r.get("title") or "")] if sid else [])
        if not picked:
            log.error("没有可发布的文档（需要先爬取导出，或检查 publish --sid/--all 参数）"
                      if not all_docs else "没有可发布的文档（需要先导出产出已导出/已验证记录）")
            return fail0("无可发布目标")
        for rec in picked:
            pub = rec.get("publish") or {}
            if pub.get("post_id") and not force and not dry_run:
                result["skipped"].append({"id": rec["id"], "reason": f"已发布过（文章 {pub['post_id']}）"})
                log.warn(f"[{rec['id']}] 跳过: 已发布过 → {pub.get('link')}（勾选/传入 force 可更新该文章而非新建）")
                continue
            tasks.append({"key": rec["id"], "rec": rec,
                          "md_path": os.path.join(ws.root, rec["files"]["md"]),
                          "base_dirs": [os.path.join(ws.root, rec.get("export_dir") or ws.root), ws.root],
                          "title0": post_title or rec.get("title")})
    for t in tasks:
        try:
            with open(t["md_path"], "r", encoding="utf-8") as f:
                md = f.read()
            meta, fm_body = extract_frontmatter(md)
            sp = split_md_title_and_body(fm_body)
            # PY2-05（增补轮三，与 Node publish-F10 双处兜底对齐）: title 被逗号污染成数组时
            # 取首元素归一 —— 此前列表 truthy 短路直接 .strip() 抛 AttributeError 整篇发布失败。
            _fm_title = _fm_scalar(meta.get("title"))
            final_title = (str(_fm_title) if _fm_title is not None else "") or t.get("title0") or sp["title"] or t["key"]
            final_title = final_title.strip()
            ast = parse_md_to_ast(sp["bodyMd"])
            refs = collect_image_refs(sp["bodyMd"])
            log.info(f"[{t['key']}] 转换: {final_title}（{len(ast)} 个块，{len(refs)} 张图片）")
            img_map = {}
            images = []
            # 图片落点路由（④）: frontmatter status=private → WP 媒体库/私有桶预签名，不进匿名桶；
            # frontmatter 标量被引擎侧逗号污染成数组时取首元素兜底（与 Node publish-F10 一致）。
            fm_status = _fm_scalar(meta.get("status"))
            if refs:
                # dry-run 提前: 转存层只做解析/探测（保留越界等错误上报），绝不真实上传/全量下载 ——
                # 此前 dry_run 判定在转存之后，--dry-run 也会真实写 MinIO。
                transferred = transfer_images_to_minio(
                    cfg, refs, base_dirs=t["base_dirs"], dry_run=dry_run,
                    doc_status=str(fm_status) if fm_status else None,
                    on_log=lambda m: log.info(f"[{t['key']}] {m}"))
                for src, r in transferred.items():
                    img_map[src] = r
                    if "url" in r:
                        images.append({"src": src, "url": r["url"], "key": r.get("key"),
                                       "reused": bool(r.get("existed")),
                                       **({"wpMediaId": r["wpMediaId"]} if r.get("wpMediaId") is not None else {}),
                                       **({"presigned": True} if r.get("presigned") else {})})
                    else:
                        err_item = {"src": src, "error": r.get("error")}
                        if r.get("needRetry"):
                            err_item["needRetry"] = True
                        images.append(err_item)
            html = render_wp_blocks(ast, img_map, {"classic": cfg.get("wpEditorType") == "classic"})
            if dry_run:
                log.info(f"[{t['key']}] dry-run 预览（前 600 字符）:\n{html[:600]}{'…' if len(html) > 600 else ''}")
                result["published"].append({"id": t["key"], "dryRun": True, "title": final_title,
                                            "blocks": len(ast), "images": len(images)})
                continue
            # needRetry 闸门（④）: 私密文档/强制 wp-media 的图片失败 → 本文档标记待重试，不发布
            # （私密内容配死链/外链泄露更糟）。公开文档的失败图片已在转存层逐条告警，这里汇总清单。
            if images_need_retry(images):
                err = ("图片转存失败（私密文档不保留原 URL 发布，待修复后重试）: " + "；".join(
                    f"{i.get('src')}: {i.get('error')}" for i in images if isinstance(i, dict) and i.get("needRetry")))
                rec = t.get("rec")
                if rec is not None:
                    rec["publish"] = {"needRetry": True, "images": images, "error": err,
                                      "published_at": now_str()}
                    ws.save_manifest(manifest)
                log.error(f"[{t['key']}] {err}")
                result["failed"].append({"id": t["key"], "error": err, "needRetry": True})
                continue
            _failed_public = [i for i in images if isinstance(i, dict) and i.get("error") and not i.get("needRetry")]
            if _failed_public:
                log.warn(f"[{t['key']}] 公开文档 {len(_failed_public)} 张图片转存失败，正文将保留原 URL 发布: "
                         + ", ".join(str(i.get("src")) for i in _failed_public))
            rec = t.get("rec")
            target_id = (rec.get("publish") or {}).get("post_id") if (force and rec) else None
            if not target_id:
                # WP 侧同题幂等（B1）: manifest 丢失也不会重复发同题文章
                try:
                    dup = wp_find_post_by_title(cfg, final_title)
                except Exception as e:
                    log.warn(f"[{t['key']}] 同题检测失败（按新建继续）: {e}")
                    dup = None
                if dup:
                    if force:
                        target_id = dup["id"]
                        log.info(f"[{t['key']}] WP 已存在同题文章 #{dup['id']}，按 force 更新")
                    else:
                        result["skipped"].append({"id": t["key"],
                                                  "reason": f"WP 已存在同题文章（{dup['link']}）；force 可更新或改标题"})
                        log.warn(f"[{t['key']}] 跳过: WP 已存在同题文章 → {dup['link']}（force 可更新）")
                        continue
            updating = bool(target_id)
            # 状态兜底下沉到新建分支（与 Node wpUpdatePost 只在 fields.status!==undefined 时才带对齐）:
            # 更新既有文章（PUT）时只有 frontmatter 明确给了 status 才写 —— 否则会把 WP 里
            # draft/pending/private 的文章静默改成发布态。新建时兜底 frontmatter → 配置 → publish
            # （WP 默认建草稿会让同题幂等的 REST search 漏检，v1.1.0 审计修复，保持不变）。
            # PY2-05: status 数组污染在此归一 —— 此前 `meta.get("status")` 为列表时 truthy 短路，
            # _build_post_fields 判定不通过丢弃 status → WP 默认建草稿（同题幂等漏检）。
            _raw_status = _fm_scalar(meta.get("status"))
            status_field = _raw_status if updating else (_raw_status or cfg.get("wpStatus") or "publish")
            fields = {"title": final_title, "content": html, "status": status_field,
                      "excerpt": meta.get("excerpt"), "slug": meta.get("slug")}
            for kind in ("categories", "tags"):
                try:
                    ids, missing = wp_resolve_terms(cfg, kind, meta.get(kind, cfg.get(f"wp{kind.capitalize()}")))
                    if missing:
                        log.warn(f"[{t['key']}] {kind} 未找到既有词，跳过: {', '.join(missing)}")
                    fields[kind] = ids
                except Exception as e:
                    log.warn(f"[{t['key']}] {kind} 解析失败（跳过关联）: {e}")
            if updating:
                status, resp = wp_api_request(cfg, "PUT", f"/wp-json/wp/v2/posts/{target_id}", _build_post_fields(fields))
            else:
                status, resp = wp_api_request(cfg, "POST", "/wp-json/wp/v2/posts", _build_post_fields(fields))
            if rec is not None:
                rec["publish"] = {"post_id": resp.get("id"), "link": resp.get("link"), "status": resp.get("status"),
                                  "updated": updating, "published_at": now_str(), "images": images}
                ws.save_manifest(manifest)
            log.info(f"[{t['key']}] {'文章已更新' if updating else '发布成功'} → {resp.get('link')}")
            result["published"].append({"id": t["key"], "post_id": resp.get("id"), "link": resp.get("link"),
                                        "images": len(images), "updated": updating,
                                        "imageKeys": [i.get("key") for i in images if isinstance(i, dict) and i.get("key")]})
        except Exception as e:
            result["failed"].append({"id": t["key"], "error": str(e)})
            log.error(f"[{t['key']}] 发布失败: {e}")
    result["ok"] = not result["failed"]
    log.info(f"发布完成: 成功 {len(result['published'])}，跳过 {len(result['skipped'])}，失败 {len(result['failed'])}")
    return result
