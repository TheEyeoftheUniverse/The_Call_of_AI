#!/usr/bin/env python3
"""联调一期启动器（门缝）。

职责（见 agent_notes/ds-order-wiring.md 第 1 节）：
  1. 组装引擎 config（provider 全部指向 dev-main），密钥只读进内存；
  2. 进程内起引擎：asyncio 后台线程里 `await plugin.initialize()`，
     initialize() 内部沿用引擎自己的 start_webui_server（Hypercorn）绑 8901；
  3. 前台 stdlib ThreadingHTTPServer（默认 8900，WIRING_PORT 可改）：
       /trpg/*  → 反向代理到 127.0.0.1:8901（透传 method/headers/cookie/body/状态码）
       其余路径 → 静态供 files/h5-page/，响应时若无 trpg_session cookie 则补种一个
       /        → index.html
  4. OAuth（玩家魔粒路线，见 agent_notes/oauth-design.md）：
       /login         → 302 跳魔搭 OIDC 授权端点（无 OAUTH_CLIENT_ID 时 503）
       /auth/callback → 校验 state → 换 token → 存服务器端 token 表 → 303 回 /
       /logout        → 删当前会话 token → 303 回 /
       /oauth/status  → {"enabled": bool, "logged_in": bool}（绝不含 token）
       代理转发 POST /trpg/api/start|action 时按会话注入 custom_api（玩家自己的魔粒）

只依赖 stdlib + 引擎自带的 Quart/Hypercorn/httpx，不新增任何第三方依赖。
引擎仓库只读：本文件不写引擎目录下任何文件。

红线：access_token 与 OAUTH_CLIENT_SECRET 绝不写日志、绝不回给浏览器、
绝不进任何 cookie（token 只存本进程内存表，key = trpg_session cookie 值）。
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import http.client
import importlib
import ipaddress
import json
import mimetypes
import os
import re
import secrets as _secrets
import socket
import sys
import threading
import time
import types
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, quote, unquote, urlencode, urlsplit

# ── 环境消毒（必须在引擎被 import 之前）──────────────────────────
# 本机 VM 的 no_proxy 含 "[::1]" 这类带括号条目：httpx 在构造客户端解析
# no_proxy 时会抛 InvalidURL("Invalid port: ':1]'")，引擎每个 provider
# 调用都在建 client 时死掉（表现为「所有候选模型都不可用」，2026-11-23
# 验收时抓到）。启动器进程的出网只有本地隧道 / 部署环境的直连 API，
# 一律不需要代理：摘掉全部 *_proxy 并把 no_proxy 收成干净值。
for _k in ("http_proxy", "https_proxy", "all_proxy",
           "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
    os.environ.pop(_k, None)
os.environ["no_proxy"] = "localhost,127.0.0.1,::1"
os.environ["NO_PROXY"] = "localhost,127.0.0.1,::1"

# agent_notes/wiring/launcher.py → 上三级 = 目标工作区根
WIRING_DIR = os.path.dirname(os.path.abspath(__file__))
# 仓库布局：<repo>/h5/launcher.py，引擎就在上一级，前端静态文件就在本目录。
ENGINE_ROOT = os.environ.get("TCOAI_ENGINE_ROOT") or os.path.dirname(WIRING_DIR)
H5_ROOT = os.environ.get("TCOAI_H5_ROOT") or WIRING_DIR
# 回合模式由服务端决定（前端不传 merge_mode）：1 = 一层 UnifiedAI，0 = 三层。
MERGE_MODE = (os.environ.get("TCOAI_MERGE_MODE") or "1").strip() not in ("0", "false", "no")

SECRETS_PATH = os.path.expanduser("~/workspace/.secrets/magpie-caller.env")
PACKAGE_NAME = "tcoai"

DEV_PROVIDER_ID = "dev-main"
# 联调用模型（仅本机开发配置，不是比赛预置模型决定）：DS-V4.1-Flash 在魔搭
# 推理上对引擎形提示词会把 <think> 内联进 content，RuleAI 的严格 JSON 解析
# 直接死（2026-11-23 抓包实证）；GLM-5.2 的 reasoning 与 content 分离、输出
# 干净 JSON，先用它把联调打通。预置模型 DS vs GLM 的同段试玩仍按原计划后置。
# 2026-11-23 主开发者拍板：弃 GLM-5.2（「太蠢」），改用 SCNet 的 GLM-5.3-Flash
#（Magpie 路由 scnet-glm/GLM-5.3-Flash）。注意：5.3F 不在魔搭 API-Inference
# 名单上，此为开发/联调路线；比赛预置路线在 API 期另定。实测：JSON 干净、
# reasoning 分离、13 秒级。
DEV_MODEL = os.environ.get("PROVIDER_MODEL") or "scnet-glm/GLM-5.3-Flash"
ENGINE_MODULE_NAME = "default_module"

COOKIE_NAME = "trpg_session"
COOKIE_MAX_AGE = 604800  # 7 天，与引擎 GET /trpg/ 一致

# ── OAuth（玩家魔粒路线，见 agent_notes/oauth-design.md）──────────────
# 平台运行时注入这些 env（创空间 OAuth 设置启用后）；本地联调一个都没有，
# /login 返回 503、/oauth/status enabled=false，其余行为与现状完全一致。
OPENID_PROVIDER_URL = (
    os.environ.get("OPENID_PROVIDER_URL") or "https://www.modelscope.cn/openid"
).rstrip("/")
OAUTH_CLIENT_ID = os.environ.get("OAUTH_CLIENT_ID") or ""
OAUTH_CLIENT_SECRET = os.environ.get("OAUTH_CLIENT_SECRET") or ""
OAUTH_SCOPES = os.environ.get("OAUTH_SCOPES") or "openid profile api-inference"
STUDIO_HOST = os.environ.get("STUDIO_HOST") or ""
# 魔搭登录玩家走魔搭 API-Inference 时用的模型。必须是魔搭上的模型 ID，
# 不能沿用 PROVIDER_MODEL（那是主办方网关的路由组名，魔搭不认）。
# 默认注入模型（2026-11-28 实测改定）：V4-Pro-0813 一层大调用 40~65 秒且
# 2026-11-27 有多次超时史；V4.1-Flash-1017 同调用约 10 秒、结果 ok。
# 默认求稳，玩家可在设置页「魔搭登录」标签自选（含 V4-Pro）。
OAUTH_INJECT_MODEL = os.environ.get("MODELSCOPE_MODEL") or "deepseek-ai/DeepSeek-V4.1-Flash-1017"
OAUTH_INJECT_BASE_URL = "https://api-inference.modelscope.cn/v1"
# 仅本地测试注入逻辑用：塞一个假 token 进 token 表。绝不出现在任何部署配置里。
OAUTH_FAKE_TOKEN_FOR_TEST = os.environ.get("OAUTH_FAKE_TOKEN_FOR_TEST") or ""

OAUTH_STATE_TTL = 600.0  # 授权 state 有效期（秒）
OAUTH_ENABLED = bool(OAUTH_CLIENT_ID and OAUTH_CLIENT_SECRET)

_oauth_lock = threading.Lock()
# state → 到期时间戳（服务器端存，绝不进 cookie）
_oauth_states: dict = {}
# trpg_session cookie 值 → access_token（只存本进程内存，绝不落盘/回浏览器）
_oauth_tokens: dict = {}
# trpg_session cookie 值 → 玩家在设置页选的魔搭模型 id（空 = 用 OAUTH_INJECT_MODEL 默认）
_oauth_models: dict = {}
# trpg_session cookie 值 → (拉取时间戳, 该令牌可调用的模型 id 列表)，进程内缓存
_oauth_model_lists: dict = {}
# OIDC 发现结果进程内缓存：{"authorization_endpoint":..., "token_endpoint":...}
_oidc_cache: dict = {}


def _oidc_endpoints() -> dict:
    """GET {OPENID_PROVIDER_URL}/.well-known/openid-configuration，进程内缓存。

    只取 authorization_endpoint / token_endpoint 两个值。失败抛 RuntimeError，
    由调用方转成 502/503，绝不把响应体细节写日志。
    """
    if _oidc_cache.get("authorization_endpoint") and _oidc_cache.get("token_endpoint"):
        return _oidc_cache
    url = f"{OPENID_PROVIDER_URL}/.well-known/openid-configuration"
    import httpx

    resp = httpx.get(url, timeout=10.0, follow_redirects=True)
    resp.raise_for_status()
    doc = resp.json()
    _oidc_cache["authorization_endpoint"] = doc["authorization_endpoint"]
    _oidc_cache["token_endpoint"] = doc["token_endpoint"]
    return _oidc_cache


def _new_state() -> str:
    """生成随机 state 并登记到期时间；顺手清掉过期条目。"""
    state = _secrets.token_urlsafe(24)
    now = time.time()
    with _oauth_lock:
        for stale in [s for s, exp in _oauth_states.items() if exp <= now]:
            _oauth_states.pop(stale, None)
        _oauth_states[state] = now + OAUTH_STATE_TTL
    return state


def _consume_state(state: str) -> bool:
    """校验并一次性消费 state（对不上/过期 → False）。"""
    if not state:
        return False
    with _oauth_lock:
        exp = _oauth_states.pop(state, None)
    return bool(exp and exp >= time.time())


def _token_for(session_key: str) -> str:
    with _oauth_lock:
        return _oauth_tokens.get(session_key, "")


def _store_token(session_key: str, access_token: str) -> None:
    with _oauth_lock:
        _oauth_tokens[session_key] = access_token


def _drop_token(session_key: str) -> None:
    with _oauth_lock:
        _oauth_tokens.pop(session_key, None)
        _oauth_models.pop(session_key, None)
        _oauth_model_lists.pop(session_key, None)


def _selected_model(session_key: str) -> str:
    with _oauth_lock:
        return _oauth_models.get(session_key, "")


def _model_for(session_key: str) -> str:
    """该会话注入用的模型：玩家选了就用选的，没选回落部署默认。"""
    return _selected_model(session_key) or OAUTH_INJECT_MODEL


def _set_model(session_key: str, model: str) -> None:
    with _oauth_lock:
        if model:
            _oauth_models[session_key] = model
        else:
            _oauth_models.pop(session_key, None)


# 魔搭可调用模型：明显不是对话模型的条目不进下拉（图像编辑 / SQL / 评审 / 视觉）
_MODELS_DENY = ("image-edit", "xiyansql", "compassjudger", "internvl")
# 下拉置顶顺序：实测能跑完一层回合的优先，其余按字母序跟在后面
_MODELS_PREFERRED = (
    "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    "deepseek-ai/DeepSeek-V4-Pro-0813",
    "deepseek-ai/DeepSeek-V4-Flash-0731",
    "deepseek-ai/DeepSeek-V4.1-Flash",
    "Qwen/Qwen3.8-Flash-Next",
    "Qwen/Qwen3.5-35B-A3B",
    "moonshotai/Kimi-K3.1-Pro",
    "MiniMax/MiniMax-M3",
    "stepfun-ai/Step-3.5-Flash",
)


def _fetch_modelscope_models(access_token: str) -> list:
    """用玩家自己的令牌拉 api-inference 的可调用模型列表（令牌不出服务器）。"""
    req = urllib.request.Request(
        OAUTH_INJECT_BASE_URL + "/models",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    ids = [
        str(m.get("id"))
        for m in data.get("data", [])
        if isinstance(m, dict) and m.get("id")
    ]
    ids = [i for i in ids if not any(d in i.lower() for d in _MODELS_DENY)]
    head = [m for m in _MODELS_PREFERRED if m in ids]
    tail = sorted(i for i in ids if i not in head)
    return head + tail


def _exchange_code(code: str, redirect_uri: str) -> str:
    """用授权码换 access_token，只返回 token 字符串本身（失败抛异常）。

    红线：token / client_secret 绝不进日志、绝不进异常消息。
    """
    import httpx

    token_endpoint = _oidc_endpoints()["token_endpoint"]
    resp = httpx.post(
        token_endpoint,
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": OAUTH_CLIENT_ID,
            "client_secret": OAUTH_CLIENT_SECRET,
        },
        headers={"Accept": "application/json"},
        timeout=15.0,
        follow_redirects=True,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"token exchange failed: HTTP {resp.status_code}")
    access_token = (resp.json() or {}).get("access_token") or ""
    if not access_token:
        raise RuntimeError("token exchange failed: no access_token in response")
    return access_token


def _validated_byok(custom_api) -> dict:
    """玩家自带的 OpenAI 兼容接口：只放行解析到公网地址的 https，防止借服务端访问内网。"""
    entry = custom_api.get("unified") if isinstance(custom_api, dict) and isinstance(custom_api.get("unified"), dict) else custom_api
    if not isinstance(entry, dict):
        return {}
    base_url = str(entry.get("base_url") or "").strip().rstrip("/")
    api_key = str(entry.get("api_key") or "").strip()
    model = str(entry.get("model") or "").strip()
    parts = urlsplit(base_url)
    if not (api_key and model and parts.hostname) or (parts.scheme != "https" and not BYOK_ALLOW_PRIVATE):
        return {}
    if not BYOK_ALLOW_PRIVATE:
        try:
            infos = socket.getaddrinfo(parts.hostname, parts.port or 443)
        except OSError:
            return {}
        if not infos or any(not ipaddress.ip_address(info[4][0]).is_global for info in infos):
            return {}
    return {"unified": {"base_url": base_url, "api_key": api_key, "model": model}}


def _prepare_engine_body(body: bytes, session_key: str, is_action: bool) -> tuple:
    """改写 /start|/action|/retry 请求体，返回 (新 body, 是否走主办方网关额度)。

    - 请求自带 custom_api 只在通过 _validated_byok 时保留；否则有魔搭登录令牌就注入令牌；
    - 回合请求强制一层模式；走主办方网关的回合写入 round_limit（前端自带值不采信）。
    """
    try:
        payload = json.loads(body.decode("utf-8"))
    except Exception:
        payload = None
    if not isinstance(payload, dict):
        return body, GATEWAY_LIMITS and not _token_for(session_key)
    byok = _validated_byok(payload.pop("custom_api", None))
    access_token = _token_for(session_key)
    if byok:
        payload["custom_api"] = byok
    elif access_token:
        # 键名必须是引擎认的槽位名：UnifiedAI._resolve_custom_api 只解析
        # unified/story/narrative/rule/rhythm。此前误用 "oauth" 键，引擎解析
        # 不到 → 注入被静默忽略，登录玩家掉回主办方网关（2026-11-28 实锤）。
        payload["custom_api"] = {
            "unified": {"base_url": OAUTH_INJECT_BASE_URL, "api_key": access_token, "model": _model_for(session_key)}
        }
    limited = GATEWAY_LIMITS and not payload.get("custom_api")
    payload.pop("round_limit", None)
    if is_action:
        payload["merge_mode"] = True
        if limited:
            payload["round_limit"] = ROUND_LIMIT
    return json.dumps(payload, ensure_ascii=False).encode("utf-8"), limited


# ── 主办方网关模式的体验额度（玩家用魔搭登录走自己额度时不受限）──────────
# 每人每天局数按 cookie 与 IP 各记一份（任一用完即拦）；全站每日总局数是真正的成本上限。
# cookie / IP 都能被刻意绕过，所以必须同时设 TCOAI_DAILY_GAME_CAP。
GATEWAY_LIMITS = (os.environ.get("TCOAI_GATEWAY_LIMITS") or "1").strip() not in ("0", "false", "no")
DAILY_GAMES_PER_PLAYER = int(os.environ.get("TCOAI_DAILY_GAMES_PER_PLAYER") or 1)
DAILY_GAME_CAP = int(os.environ.get("TCOAI_DAILY_GAME_CAP", "10").strip() or 0)  # 显式设 0 = 不设全站上限
ROUND_LIMIT = int(os.environ.get("TCOAI_ROUND_LIMIT") or 10)
# 本地开发才设为 1：允许自带接口指向 http / 内网地址
BYOK_ALLOW_PRIVATE = (os.environ.get("TCOAI_BYOK_ALLOW_PRIVATE") or "0").strip() in ("1", "true", "yes")
QUOTA_FILE = os.environ.get("TCOAI_QUOTA_FILE") or os.path.join(ENGINE_ROOT, "data", "gateway_quota.json")
_quota_lock = threading.Lock()


def _today() -> str:
    # 按北京时间切日
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() + 8 * 3600))


def _load_quota() -> dict:
    try:
        with open(QUOTA_FILE, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        data = {}
    if data.get("date") != _today():
        data = {"date": _today(), "total": 0, "players": {}}
    return data


def _save_quota(data: dict) -> None:
    os.makedirs(os.path.dirname(QUOTA_FILE), exist_ok=True)
    tmp = QUOTA_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False)
    os.replace(tmp, QUOTA_FILE)


def _quota_block_reason(keys: list) -> str:
    with _quota_lock:
        data = _load_quota()
    if DAILY_GAME_CAP and data["total"] >= DAILY_GAME_CAP:
        return "今天的免费试玩名额已经发完了。可以明天再来；也可以在设置里接入你自己的模型接口，或登录魔搭用自己的额度，不限局数与轮数。"
    if any(data["players"].get(k, 0) >= DAILY_GAMES_PER_PLAYER for k in keys):
        return f"免费试玩每人每天 {DAILY_GAMES_PER_PLAYER} 局，今天的次数已经用完了。可以明天再来；也可以在设置里接入你自己的模型接口，或登录魔搭用自己的额度，不限局数与轮数。"
    return ""


def _quota_record(keys: list) -> None:
    with _quota_lock:
        data = _load_quota()
        data["total"] += 1
        for k in keys:
            data["players"][k] = data["players"].get(k, 0) + 1
        _save_quota(data)


FRONTEND_PORT = int(os.environ.get("WIRING_PORT") or 8900)
STATIC_NOSTORE = (os.environ.get("TCOAI_STATIC_NOSTORE") or "0").strip() in ("1", "true", "yes")
ENGINE_PORT = int(os.environ.get("WIRING_ENGINE_PORT") or 8901)
ENGINE_HOST = "127.0.0.1"


# ─────────────────────────── config 组装 ───────────────────────────
def read_secrets(path: str = SECRETS_PATH) -> dict:
    """只读进内存。绝不打印、绝不落盘。

    部署模式（创空间）：PROVIDER_API_KEY 直接以环境变量注入（Studio 保密
    变量），不读任何文件；base_url / model 同理由 PROVIDER_BASE_URL /
    PROVIDER_MODEL 覆盖。本地开发模式才读 magpie-caller.env。
    """
    env_key = os.environ.get("PROVIDER_API_KEY")
    if env_key:
        return {
            "base_url": os.environ.get("PROVIDER_BASE_URL")
            or "https://api-inference.modelscope.cn/v1",
            "api_key": env_key,
        }
    if not os.path.exists(path):
        # 无任何凭据（创空间还没配保密变量时）：空 key 启动，页面照常打开、
        # 接口探活失败自动降级为样例演示；配好变量重启即真机。绝不崩启动。
        return {
            "base_url": os.environ.get("PROVIDER_BASE_URL")
            or "https://api-inference.modelscope.cn/v1",
            "api_key": "",
        }
    values = {}
    with open(path, "r", encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    # 环境变量优先于文件值：文件里存的是 tailnet 直连地址，本机（及创空间容器）
    # 根本路由不到 tailnet IP；run_dev.sh / 部署环境会把 MAGPIE_BASE_URL
    # 覆盖成实际可达的地址（本地 SSH 隧道 127.0.0.1:<port>/v1 等）。
    base_url = os.environ.get("MAGPIE_BASE_URL") or values.get("MAGPIE_BASE_URL", "")
    api_key = values.get("MAGPIE_CALLER_KEY", "") or values.get("MAGPIE_KEY", "")
    if not base_url or not api_key:
        raise RuntimeError("magpie-caller.env 缺少 MAGPIE_BASE_URL 或 MAGPIE_CALLER_KEY")
    return {"base_url": base_url, "api_key": api_key}


def build_config(secrets: dict) -> dict:
    """引擎各层选 provider 的键（见 _conf_schema.json + main.initialize()）全部指向 dev-main。

    选 provider 的键共 6 个：
      rule_ai_provider / rule_ai_provider_fallbacks
      rhythm_ai_provider / rhythm_ai_provider_fallbacks
      narrative_ai_provider / narrative_ai_provider_fallbacks
    （story_ai 复用 narrative_ai_provider，无独立键。）
    """
    providers = {
        DEV_PROVIDER_ID: {
            "base_url": secrets["base_url"],
            "api_key": secrets["api_key"],
            "model": DEV_MODEL,
        }
    }
    fallbacks = [DEV_PROVIDER_ID]
    # 同一网关的备用模型组（如 Magpie 的另一路由组）：主组报错时切过去
    fallback_model = os.environ.get("PROVIDER_FALLBACK_MODEL")
    if fallback_model:
        providers["fallback"] = {**providers[DEV_PROVIDER_ID], "model": fallback_model}
        fallbacks = ["fallback"]
    return {
        "providers": providers,
        "rule_ai_provider": DEV_PROVIDER_ID,
        "rule_ai_provider_fallbacks": fallbacks,
        "rhythm_ai_provider": DEV_PROVIDER_ID,
        "rhythm_ai_provider_fallbacks": fallbacks,
        "narrative_ai_provider": DEV_PROVIDER_ID,
        "narrative_ai_provider_fallbacks": fallbacks,
        "module_name": ENGINE_MODULE_NAME,
        "webui_port": ENGINE_PORT,
    }


def load_engine():
    """把引擎仓库当包 tcoai 加载（引擎内部全是相对导入），返回 tcoai.main 模块。"""
    if PACKAGE_NAME not in sys.modules:
        pkg = types.ModuleType(PACKAGE_NAME)
        pkg.__path__ = [ENGINE_ROOT]
        sys.modules[PACKAGE_NAME] = pkg
    return importlib.import_module(f"{PACKAGE_NAME}.main")


# ─────────────────────────── 引擎线程 ───────────────────────────
def start_engine(plugin) -> threading.Thread:
    def _run():
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        loop.run_until_complete(plugin.initialize())
        loop.run_forever()

    thread = threading.Thread(target=_run, name="tcoai-engine", daemon=True)
    thread.start()
    return thread


def wait_port(host: str, port: int, timeout: float = 60.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection((host, port), timeout=1.0):
                return True
        except OSError:
            time.sleep(0.2)
    return False


# ─────────────────────────── 前台 ───────────────────────────
HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-connection",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
}
TEXTUAL = ("text/", "application/javascript", "application/json", "image/svg+xml")


def _content_type(path: str) -> str:
    ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
    if ctype.startswith(TEXTUAL):
        return f"{ctype}; charset=utf-8"
    return ctype


class FrontendHandler(BaseHTTPRequestHandler):
    server_version = "tcoai-wiring/1.0"
    protocol_version = "HTTP/1.1"

    # 静默默认日志噪声收敛一点，保留一行访问记录
    def log_message(self, fmt, *args):  # noqa: D401
        sys.stderr.write("[front] %s - %s\n" % (self.address_string(), fmt % args))

    # ── HTTP 方法入口 ──
    def do_GET(self):
        self._dispatch()

    def do_HEAD(self):
        self._dispatch()

    def do_POST(self):
        self._dispatch()

    def do_PUT(self):
        self._dispatch()

    def do_PATCH(self):
        self._dispatch()

    def do_DELETE(self):
        self._dispatch()

    def do_OPTIONS(self):
        self._dispatch()

    def _dispatch(self):
        try:
            path = urlsplit(self.path).path
            if path == "/trpg" or path.startswith("/trpg/"):
                self._proxy()
            elif path == "/login":
                self._oauth_login()
            elif path == "/auth/callback":
                self._oauth_callback()
            elif path == "/logout":
                self._oauth_logout()
            elif path == "/oauth/status":
                self._oauth_status()
            elif path == "/oauth/models":
                self._oauth_models()
            elif path == "/oauth/model":
                self._oauth_model_set()
            elif path == "/__echo" and os.environ.get("OAUTH_FAKE_TOKEN_FOR_TEST"):
                self._echo_body()
            else:
                self._static(path)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # 前台永不因单请求异常崩掉
            try:
                self._send_json(500, {"error": f"front error: {exc}"})
            except Exception:
                pass

    # ── cookie 工具 ──
    def _cookie_value(self, name: str) -> str:
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            key, _, value = part.strip().partition("=")
            if key.strip() == name and value.strip():
                return value.strip()
        return ""

    def _has_session_cookie(self) -> bool:
        return bool(self._cookie_value(COOKIE_NAME))

    def _ensure_session_cookie(self) -> str:
        """返回当前会话 key；无 trpg_session cookie 则现种一个并返回新值。"""
        existing = self._cookie_value(COOKIE_NAME)
        if existing:
            return existing
        fresh = uuid.uuid4()
        self.send_header(
            "Set-Cookie",
            f"{COOKIE_NAME}={fresh}; Max-Age={COOKIE_MAX_AGE}; Path=/; SameSite=Lax",
        )
        return str(fresh)

    # ── OAuth 路由 ──
    def _oauth_login(self):
        if not OAUTH_ENABLED:
            body = "OAuth 未启用".encode("utf-8")
            self.send_response(503)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
            return
        try:
            endpoints = _oidc_endpoints()
        except Exception:
            self._send_json(502, {"error": "oauth provider unreachable"})
            return
        redirect_uri = f"https://{STUDIO_HOST or self.headers.get('Host')}/auth/callback"
        query = urlencode(
            {
                "client_id": OAUTH_CLIENT_ID,
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": OAUTH_SCOPES,
                "state": _new_state(),
            }
        )
        self.send_response(302)
        self.send_header("Location", f"{endpoints['authorization_endpoint']}?{query}")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _oauth_callback(self):
        query = dict(parse_qsl(urlsplit(self.path).query, keep_blank_values=True))
        if not _consume_state(query.get("state", "")):
            self._send_json(400, {"error": "invalid state"})
            return
        code = query.get("code", "")
        redirect_uri = f"https://{STUDIO_HOST or self.headers.get('Host')}/auth/callback"
        if not code:
            self.send_response(303)
            self.send_header("Location", "/?oauth_error=1")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        try:
            access_token = _exchange_code(code, redirect_uri)
        except Exception:
            # 不露细节：token / secret / 上游响应体绝不进日志或响应
            self.send_response(303)
            self.send_header("Location", "/?oauth_error=1")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        # 无 cookie 先按现有逻辑种一个，再以 cookie 值为 key 存 token
        session_key = self._ensure_session_cookie()
        _store_token(session_key, access_token)
        self.send_response(303)
        self.send_header("Location", "/")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _oauth_logout(self):
        _drop_token(self._cookie_value(COOKIE_NAME))
        self.send_response(303)
        self.send_header("Location", "/")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _oauth_status(self):
        session_key = self._cookie_value(COOKIE_NAME)
        self._send_json(
            200,
            {"enabled": OAUTH_ENABLED, "logged_in": bool(_token_for(session_key))},
        )

    def _oauth_models(self):
        """设置页「魔搭登录」标签的模型下拉数据：该玩家令牌可调用的模型列表。

        令牌只在服务器端使用，不回浏览器；列表按会话缓存 10 分钟。
        拉取失败时回保底清单（部署默认在内），下拉仍可用。
        """
        session_key = self._cookie_value(COOKIE_NAME)
        access_token = _token_for(session_key)
        if not access_token:
            self._send_json(
                200,
                {
                    "enabled": OAUTH_ENABLED,
                    "logged_in": False,
                    "models": [],
                    "selected": "",
                    "default": OAUTH_INJECT_MODEL,
                },
            )
            return
        now = time.time()
        with _oauth_lock:
            cached = _oauth_model_lists.get(session_key)
        models = cached[1] if cached and now - cached[0] < 600 else None
        if models is None:
            try:
                models = _fetch_modelscope_models(access_token)
            except Exception:
                models = list(_MODELS_PREFERRED)
            with _oauth_lock:
                _oauth_model_lists[session_key] = (now, models)
        self._send_json(
            200,
            {
                "enabled": OAUTH_ENABLED,
                "logged_in": True,
                "models": models,
                "selected": _selected_model(session_key),
                "default": OAUTH_INJECT_MODEL,
            },
        )

    def _oauth_model_set(self):
        """保存该会话选定的魔搭模型（空字符串 = 清除选择，回落默认）。"""
        session_key = self._cookie_value(COOKIE_NAME)
        if not _token_for(session_key):
            self._send_json(401, {"error": "not logged in"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
        except Exception:
            payload = {}
        model = str(payload.get("model") or "").strip()
        if model and (len(model) > 200 or any(c in model for c in " \t\r\n")):
            self._send_json(400, {"error": "bad model"})
            return
        _set_model(session_key, model)
        self._send_json(200, {"ok": True, "selected": model, "effective": _model_for(session_key)})

    def _echo_body(self):
        """仅 OAUTH_FAKE_TOKEN_FOR_TEST 本地测试时存在的回显端点（无 env 即 404）。"""
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else b""
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    # ── 反向代理 ──
    def _proxy(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else None

        # 回合与开局请求：自带接口校验 / 魔搭令牌注入 / 一层模式 / 试玩轮数（见 _prepare_engine_body）
        split = urlsplit(self.path)
        session_key = self._cookie_value(COOKIE_NAME)
        quota_keys = []
        if self.command == "POST" and split.path in ("/trpg/api/start", "/trpg/api/action", "/trpg/api/retry") and body:
            body, limited = _prepare_engine_body(body, session_key, is_action=split.path != "/trpg/api/start")
            if limited and split.path == "/trpg/api/start":
                quota_keys = [f"cookie:{session_key}", f"ip:{self._client_ip()}"]
                reason = _quota_block_reason(quota_keys)
                if reason:
                    self._send_json(429, {"error": reason, "quota_exhausted": True})
                    return

        headers = {}
        for key, value in self.headers.items():
            if key.lower() in HOP_BY_HOP or key.lower() == "host":
                continue
            headers[key] = value
        headers["Host"] = f"{ENGINE_HOST}:{ENGINE_PORT}"
        headers["Content-Length"] = str(len(body or b""))

        conn = http.client.HTTPConnection(ENGINE_HOST, ENGINE_PORT, timeout=600)
        try:
            conn.request(self.command, self.path, body=body, headers=headers)
            resp = conn.getresponse()
            payload = resp.read()
            if quota_keys and resp.status == 200:
                _quota_record(quota_keys)
            self.send_response(resp.status)
            for key, value in resp.getheaders():
                lower = key.lower()
                if lower in HOP_BY_HOP or lower in ("content-length", "date", "server"):
                    continue
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if self.command != "HEAD" and payload:
                self.wfile.write(payload)
        finally:
            conn.close()

    def _client_ip(self) -> str:
        forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        return forwarded or self.headers.get("X-Real-IP") or self.client_address[0]

    # ── 静态 ──
    def _static(self, path: str):
        rel = unquote(path.lstrip("/"))
        if not rel:
            rel = "index.html"
        if rel.endswith("/"):
            rel += "index.html"

        full = os.path.normpath(os.path.join(H5_ROOT, rel))
        if not (full == H5_ROOT or full.startswith(H5_ROOT + os.sep)):
            self._send_json(404, {"error": "not found"})
            return
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full):
            self._send_json(404, {"error": "not found"})
            return

        # 缓存：图片/音视频/字体（assets/）浏览器与 CDN 缓存 10 分钟（换了素材 10 分钟内全网生效），之后带 ETag 后台再校验；
        # 页面与脚本每次用 ETag 校验（没改就 304，不重下）。本地开发设 TCOAI_STATIC_NOSTORE=1 关掉缓存。
        stat = os.stat(full)
        etag = f'W/"{int(stat.st_mtime)}-{stat.st_size}"'
        if STATIC_NOSTORE:
            cache_control = "no-store"
        elif rel.startswith("assets/"):
            cache_control = "public, max-age=600, stale-while-revalidate=86400"
        else:
            # private：不让 CDN 改写成长缓存（Cloudflare 会把 no-cache 的脚本改成浏览器缓存 4 小时）
            cache_control = "private, no-cache"
        if not STATIC_NOSTORE and etag in (self.headers.get("If-None-Match") or ""):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.end_headers()
            return

        with open(full, "rb") as handle:
            data = handle.read()

        start, end, partial = 0, len(data) - 1, False
        range_header = self.headers.get("Range") or ""
        match = re.match(r"bytes=(\d*)-(\d*)$", range_header.strip())
        if match and data:
            if match.group(1):
                start = int(match.group(1))
                if match.group(2):
                    end = min(int(match.group(2)), len(data) - 1)
            elif match.group(2):
                start = max(0, len(data) - int(match.group(2)))
            if start <= end:
                partial = True
            else:
                start, end, partial = 0, len(data) - 1, False
        chunk = data[start:end + 1] if partial else data

        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", _content_type(full))
        self.send_header("Content-Length", str(len(chunk)))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache_control)
        if not STATIC_NOSTORE:
            self.send_header("ETag", etag)
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        if not self._has_session_cookie():
            self._ensure_session_cookie()
        self.end_headers()
        if self.command != "HEAD" and chunk:
            self.wfile.write(chunk)

    def _has_session_cookie(self) -> bool:
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            name, _, value = part.strip().partition("=")
            if name.strip() == COOKIE_NAME and value.strip():
                return True
        return False

    def _send_json(self, status: int, payload: dict):
        import json

        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)


# ─────────────────────────── main ───────────────────────────
def main() -> int:
    import logging

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    secrets = read_secrets()
    config = build_config(secrets)  # 密钥仅存在于内存中的 config 里
    engine_main = load_engine()

    plugin = engine_main.TheCallOfAIPlugin(config=config, provider_registry=None)

    # 引擎事件循环必须跑在主线程：Hypercorn 的 serve() 会往循环上装信号处理器，
    # 非主线程装不了（set_wakeup_fd only works in main thread）——第一版把引擎
    # 放子线程正死于此（2026-11-23 本机验收时抓到并改）。
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    loop.run_until_complete(plugin.initialize())

    # 等端口必须在循环里等：WebUI 是 initialize() 在本循环上 create_task 起的，
    # 主线程若用阻塞 wait_port 睡死，任务永远没机会监听（第二版正死于此）。
    async def _await_engine_port() -> bool:
        deadline = time.time() + 90
        while time.time() < deadline:
            try:
                with socket.create_connection((ENGINE_HOST, ENGINE_PORT), timeout=1.0):
                    return True
            except OSError:
                await asyncio.sleep(0.2)
        return False

    if not loop.run_until_complete(_await_engine_port()):
        print(f"[wiring] 引擎端口 {ENGINE_PORT} 未就绪，退出", file=sys.stderr)
        return 1

    # 仅本地测试注入逻辑：OAUTH_FAKE_TOKEN_FOR_TEST 存在时把假 token 绑到
    # "test-session"（curl -H 'Cookie: trpg_session=test-session' 即可命中注入）。
    # 该变量绝不出现在任何部署配置里，测完即从环境移除。
    if OAUTH_FAKE_TOKEN_FOR_TEST:
        _store_token("test-session", OAUTH_FAKE_TOKEN_FOR_TEST)
        print(
            "[wiring] OAUTH_FAKE_TOKEN_FOR_TEST: 本地测试假 token 已入表（key=test-session）",
            flush=True,
        )

    httpd = ThreadingHTTPServer((os.environ.get("WIRING_HOST") or "0.0.0.0", FRONTEND_PORT), FrontendHandler)
    httpd.daemon_threads = True
    front = threading.Thread(target=httpd.serve_forever, name="tcoai-front", daemon=True)
    front.start()
    print(f"[wiring] 引擎: http://{ENGINE_HOST}:{ENGINE_PORT}/trpg/", flush=True)
    print(f"[wiring] 本地 URL: http://127.0.0.1:{FRONTEND_PORT}/", flush=True)
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.shutdown()
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
