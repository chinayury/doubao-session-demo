# -*- coding: utf-8 -*-
"""pure_crypto.py —— 零第三方依赖的 AES-256-GCM + PBKDF2-HMAC-SHA512（凭据加密落盘用）。

publish.json 含 WP 应用密码与 MinIO Secret Key —— 明文落盘会被备份/同步工具/误贴日志带出去。
加密文件 publish.json.enc 的字节格式（与 Node 版 wordpress_publish.mjs 的 encryptPublishConfig
**完全互通**，双端同一主口令可互相解密；Node 侧注释即本契约的权威描述）:

  magic "DPE1"(4B ASCII) | version(1B, =1) | pbkdf2 迭代次数(u32 大端) |
  salt(16B, 每次加密随机生成) | iv(12B, 每记录随机) |
  AES-256-GCM 密文 + 16B auth tag        —— 整体 base64 文本存储

仅标准库: AES/GCM 为纯 Python 实现（配置文件仅几 KB，性能无虞）；
PBKDF2 用 hashlib.pbkdf2_hmac。正确性由 NIST 测试向量 + Node crypto 交叉验证守护（见 selftest/探针）。
"""
import base64
import hashlib
import hmac as hmac_mod
import json
import os
import struct

ENC_MAGIC = "DPE1"
ENC_VERSION = 1
ENC_PBKDF2_ITERATIONS = 210_000  # ≥10 万（OWASP 2023 对 PBKDF2-SHA512 的建议）


# ================= AES 块密码（纯 Python, 仅加密方向 + 等价解密） =================

def _build_aes_tables():
    exp = [0] * 256
    log = [0] * 256
    x = 1
    for i in range(255):
        exp[i] = x
        log[x] = i
        # 生成元 3: x = x ^ xtime(x)
        xt = (x << 1) ^ (0x11B if x & 0x80 else 0)
        x ^= xt & 0xFF
    sbox = [0] * 256
    inv_sbox = [0] * 256
    for a in range(256):
        if a == 0:
            s = 0x63
        else:
            # a = 3^k → a^{-1} = 3^{255-k}; k=0（a=1）时 255-k=255 溢出表 → 对 255 取模回到 exp[0]
            s = exp[(255 - log[a]) % 255]
            # 仿射变换: r_i = s_i ^ s_{(i+4)%8} ^ s_{(i+5)%8} ^ s_{(i+6)%8} ^ s_{(i+7)%8} ^ c_i
            r = 0
            for i in range(8):
                bit = ((s >> i) & 1) ^ ((s >> ((i + 4) % 8)) & 1) ^ ((s >> ((i + 5) % 8)) & 1) \
                    ^ ((s >> ((i + 6) % 8)) & 1) ^ ((s >> ((i + 7) % 8)) & 1) ^ ((0x63 >> i) & 1)
                r |= bit << i
            s = r
        sbox[a] = s
        inv_sbox[s] = a
    return sbox, inv_sbox


_SBOX, _INV_SBOX = _build_aes_tables()
_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36, 0x6C, 0xD8]


def _xtime(a):
    a <<= 1
    if a & 0x100:
        a ^= 0x11B
    return a & 0xFF


def _gmul(a, b):
    p = 0
    for _ in range(8):
        if b & 1:
            p ^= a
        b >>= 1
        a = _xtime(a)
    return p & 0xFF


def _key_expansion(key):
    nk = len(key) // 4  # 8 for AES-256
    nr = nk + 6         # 14
    w = [list(key[4 * i:4 * i + 4]) for i in range(nk)]
    for i in range(nk, 4 * (nr + 1)):
        t = list(w[i - 1])
        if i % nk == 0:
            t = t[1:] + t[:1]
            t = [_SBOX[b] for b in t]
            t[0] ^= _RCON[i // nk - 1]
        elif nk > 6 and i % nk == 4:
            t = [_SBOX[b] for b in t]
        w.append([w[i - nk][j] ^ t[j] for j in range(4)])
    return w, nr


def _aes_encrypt_block(w, nr, block):
    # state 列主序: s[4*c + r] = block[4*c + r]（FIPS-197 的 in[r + 4c] 恰好同序）
    s = list(block)

    def add_round_key(rk):
        for c in range(4):
            for r in range(4):
                s[4 * c + r] ^= w[rk * 4 + c][r]

    add_round_key(0)
    for rnd in range(1, nr):
        s = [_SBOX[b] for b in s]                       # SubBytes
        ns = [0] * 16                                   # ShiftRows: 行 r 循环左移 r
        for r in range(4):
            for c in range(4):
                ns[4 * c + r] = s[4 * ((c + r) % 4) + r]
        s = ns
        for c in range(4):                              # MixColumns（末轮不做）
            a0, a1, a2, a3 = s[4 * c:4 * c + 4]
            s[4 * c] = _gmul(a0, 2) ^ _gmul(a1, 3) ^ a2 ^ a3
            s[4 * c + 1] = a0 ^ _gmul(a1, 2) ^ _gmul(a2, 3) ^ a3
            s[4 * c + 2] = a0 ^ a1 ^ _gmul(a2, 2) ^ _gmul(a3, 3)
            s[4 * c + 3] = _gmul(a0, 3) ^ a1 ^ a2 ^ _gmul(a3, 2)
        add_round_key(rnd)
    s = [_SBOX[b] for b in s]
    ns = [0] * 16
    for r in range(4):
        for c in range(4):
            ns[4 * c + r] = s[4 * ((c + r) % 4) + r]
    s = ns
    add_round_key(nr)
    return bytes(s)


def _aes_decrypt_block(w, nr, block):
    s = list(block)

    def add_round_key(rk):
        for c in range(4):
            for r in range(4):
                s[4 * c + r] ^= w[rk * 4 + c][r]

    add_round_key(nr)
    for rnd in range(nr - 1, 0, -1):
        ns = [0] * 16                                   # InvShiftRows: 行 r 循环右移 r
        for r in range(4):
            for c in range(4):
                ns[4 * c + r] = s[4 * ((c - r) % 4) + r]
        s = [_INV_SBOX[b] for b in ns]                  # InvSubBytes
        add_round_key(rnd)
        for c in range(4):                              # InvMixColumns
            a0, a1, a2, a3 = s[4 * c:4 * c + 4]
            s[4 * c] = _gmul(a0, 14) ^ _gmul(a1, 11) ^ _gmul(a2, 13) ^ _gmul(a3, 9)
            s[4 * c + 1] = _gmul(a0, 9) ^ _gmul(a1, 14) ^ _gmul(a2, 11) ^ _gmul(a3, 13)
            s[4 * c + 2] = _gmul(a0, 13) ^ _gmul(a1, 9) ^ _gmul(a2, 14) ^ _gmul(a3, 11)
            s[4 * c + 3] = _gmul(a0, 11) ^ _gmul(a1, 13) ^ _gmul(a2, 9) ^ _gmul(a3, 14)
    ns = [0] * 16
    for r in range(4):
        for c in range(4):
            ns[4 * c + r] = s[4 * ((c - r) % 4) + r]
    s = [_INV_SBOX[b] for b in ns]
    add_round_key(0)
    return bytes(s)


# ================= GCM 模式 =================

def _gcm_mult(x, y):
    """GF(2^128) 乘（GCM 域, 位序按 MSB first, 与 NIST SP 800-38D 一致）。"""
    z = 0
    v = y
    for i in range(128):
        if (x >> (127 - i)) & 1:
            z ^= v
        if v & 1:
            v = (v >> 1) ^ (0xE1 << 120)
        else:
            v >>= 1
    return z


def _ghash(h, aad, ct):
    def pad16(b):
        if len(b) % 16:
            return b + b"\x00" * (16 - len(b) % 16)
        return b
    y = 0
    for chunk in (pad16(aad)[i:i + 16] for i in range(0, len(pad16(aad)), 16)):
        y = _gcm_mult(y ^ int.from_bytes(chunk, "big"), h)
    for chunk in (pad16(ct)[i:i + 16] for i in range(0, len(pad16(ct)), 16)):
        y = _gcm_mult(y ^ int.from_bytes(chunk, "big"), h)
    lens = struct.pack(">QQ", len(aad) * 8, len(ct) * 8)
    return _gcm_mult(y ^ int.from_bytes(lens, "big"), h)


def _inc32(j0):
    n = (j0 & 0xFFFFFFFF) + 1
    return ((j0 & ~0xFFFFFFFF) | (n & 0xFFFFFFFF))


def _gcm_ctr(key, iv, data):
    """GCM 的 CTR 计数器流变换（加/解同形）——只做 XOR 流，不算 tag。iv 必须 12 字节。"""
    w, nr = _key_expansion(key)
    j0 = int.from_bytes(iv + b"\x00\x00\x00\x01", "big")
    out = bytearray()
    counter = _inc32(j0)
    for off in range(0, len(data), 16):
        cb = _aes_encrypt_block(w, nr, counter.to_bytes(16, "big"))
        chunk = data[off:off + 16]
        out.extend(x ^ y for x, y in zip(chunk, cb))
        counter = _inc32(counter)
    return bytes(out)


def _gcm_tag(key, iv, ct, aad=b""):
    """认证标签 = E(K, J0) ⊕ GHASH_H(A, C) —— GHASH 恒作用在**密文**上（NIST SP 800-38D §7.2）。"""
    w, nr = _key_expansion(key)
    h = int.from_bytes(_aes_encrypt_block(w, nr, b"\x00" * 16), "big")
    j0_block = _aes_encrypt_block(w, nr, iv + b"\x00\x00\x00\x01")
    ghash = _ghash(h, aad, ct)
    return (int.from_bytes(j0_block, "big") ^ ghash).to_bytes(16, "big")


def _gcm_crypt(key, iv, data):
    """兼容入口: 加密方向的 (密文, 标签)。解密侧请用 _gcm_tag 校验后 _gcm_ctr 解流。"""
    ct = _gcm_ctr(key, iv, data)
    return ct, _gcm_tag(key, iv, ct)


# ================= 配置对象加解密（DPE1 格式） =================

def encrypt_publish_config(obj, master_key, iterations=ENC_PBKDF2_ITERATIONS):
    """加密配置对象 → base64 文本。盐/IV 每次随机（同主口令两次密文不同）。"""
    iters = max(10_000, min(10_000_000, int(iterations) or ENC_PBKDF2_ITERATIONS))
    salt = os.urandom(16)
    iv = os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha512", str(master_key).encode("utf-8"), salt, iters, dklen=32)
    body, tag = _gcm_crypt(key, iv, json.dumps(obj, ensure_ascii=False).encode("utf-8"))
    head = struct.pack(">4sB I", ENC_MAGIC.encode("ascii"), ENC_VERSION, iters)
    return base64.b64encode(head + salt + iv + body + tag).decode("ascii")


def decrypt_publish_config(enc_text, master_key):
    """解密 base64 文本 → 配置对象。口令错误（GCM tag 校验失败）或格式损坏都抛错。"""
    raw = base64.b64decode("".join(str(enc_text).split()))
    header_len = 4 + 1 + 4 + 16 + 12  # magic+ver+iter+salt+iv
    if len(raw) < header_len + 16 or raw[:4] != ENC_MAGIC.encode("ascii") or raw[4] != ENC_VERSION:
        raise ValueError("格式无法识别（不是本工具生成的加密文件，或已损坏）")
    (iters,) = struct.unpack(">I", raw[5:9])
    if iters < 10_000 or iters > 10_000_000:
        raise ValueError("迭代次数字段异常（文件损坏或被篡改）")
    salt = raw[9:25]
    iv = raw[25:37]
    body = raw[37:]
    ct, tag = body[:-16], body[-16:]
    key = hashlib.pbkdf2_hmac("sha512", str(master_key).encode("utf-8"), salt, iters, dklen=32)
    # 先校验 tag（恒对密文算 GHASH）再解流 —— 先解密后校验会引入明文 oracle 面
    expect_tag = _gcm_tag(key, iv, ct)
    if not hmac_mod.compare_digest(expect_tag, tag):
        raise ValueError("GCM 校验失败（主口令错误或文件被篡改）")
    plain = _gcm_ctr(key, iv, ct)
    obj = json.loads(plain.decode("utf-8"))
    if not isinstance(obj, dict):
        raise ValueError("解密结果不是配置对象")
    return obj
