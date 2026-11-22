# -*- coding: utf-8 -*-
"""setting.py —— 单一默认配置模块（① 借鉴 feapder setting 收敛）。

全部「可调默认值」集中于此，各模块禁止再散落字面量默认值（强制走统一入口）。
类级覆写: 子类化 Settings 改类属性后重新实例化并赋回 setting.settings 即生效；
模块属性级覆写: `setting.settings.X = v` 同样生效（读路径统一经 settings 实例）。
环境变量覆盖（DOUBAO_CDP_TIMEOUT / DOUBAO_WP_* 等）仍留在各使用点 —— setting 只管默认层。
"""

# block_type 蓝图（源自原文识别结果）
BLOCK_TEXT = 10000
BLOCK_THINKING = 10040
BLOCK_SEARCH = 10025
BLOCK_LINK = 10006
BLOCK_FILE = 10019
BLOCK_PAYLOAD_KEYS = ["text_block", "thinking_block", "search_block", "link_reader_block", "file_operation_block"]

STATUS_LABELS = {
    "pending": "待爬",
    "crawled": "已抓取",
    "exported": "已导出(待验证)",
    "verified": "已验证",
    "failed": "失败(重试队列)",
    "deleted": "云端已删",
    "unshareable": "不可分享(平台限制)",
    "cloud_only": "仅云端(未导出)",
}


class Settings:
    """默认配置（类属性 = 类级覆写点）。"""

    TOOL_NAME = "doubao_session_tool"
    TOOL_VERSION = "0.1.0"

    # 浏览器 / CDP
    DOUBAO_URL = "https://www.doubao.com/"
    DEFAULT_CDP_PORT = 9222
    AUTO_PORT_LOW = 9600
    AUTO_PORT_HIGH = 59600
    AUTO_PORT_TTL = 60            # auto_port 占位文件 TTL（秒）
    AUTO_PORT_RETRY = 50          # auto_port 随机重试次数
    STEP_DELAY = (350, 900)       # 网页操作节奏（ms）

    # 账号租约
    ACCOUNT_LOCK_DEFAULT_TTL = 900  # 15 分钟: 一轮全自动采集的保守上限

    # 流水线
    CRAWL_RETRIES = 5             # crawl/export 抓取重试次数
    BATCH_SIZE = 200              # 分批流水线默认批大小
    BATCH_MAX_LOOPS = 500         # 分批轮数上限
    BATCH_MAX_ATTEMPTS = 3        # 连续 N 轮未终结 → 跳过
    KEEP_RAW = 0                  # 爬取原文保留个数（增补轮十二, 与 Node keepRaw 同语义; 0=不限, 默认与历史行为兼容）
    KEEP_DOWNLOADS = 0            # 下载包保留个数（增补轮十二, 与 Node keepDownloads 同语义; 0=不限, GUI 单机默认不限以保持历史行为）

    # 发布
    OUTBOUND_TIMEOUT = 60         # 出站 HTTP 统一超时（秒）
    IMAGE_MAX_BYTES = 20971520    # 图片大小上限（20MB）
    MINIO_PRESIGN_EXPIRES_SEC = 3600
    DEFAULT_MINIO_PREFIX = "dev/202610/blog"


settings = Settings()

# 模块级别名（历史调用点 `from setting import TOOL_NAME` 的统一入口; import 时快照 ——
# 运行期覆写请改 settings.X，读 `settings.X` 的模块会拿到新值）
TOOL_NAME = settings.TOOL_NAME
TOOL_VERSION = settings.TOOL_VERSION
DOUBAO_URL = settings.DOUBAO_URL
DEFAULT_CDP_PORT = settings.DEFAULT_CDP_PORT
