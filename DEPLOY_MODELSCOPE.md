# 部署到魔搭创空间

给负责把本仓库部署到魔搭创空间（`salmonrun/The_call_of_AI`）的人或 AI 看。按顺序做完即可。

## 1. 启动方式

在仓库根目录运行：

```bash
pip install -r requirements.txt
python h5/launcher.py
```

- `launcher.py` 会在同一进程里拉起引擎，并对外提供 H5 页面。
- 对外端口由 `WIRING_PORT` 决定，默认 `8900`。创空间要求的端口不同时（常见为 `7860`），设置 `WIRING_PORT=7860`。
- 引擎内部端口为 `WIRING_ENGINE_PORT`，默认 `8901`，只在本机使用，不需要对外开放。
- 如果创空间的目录布局不是“仓库根 + `h5/`”，用 `TCOAI_ENGINE_ROOT`（引擎目录）和 `TCOAI_H5_ROOT`（页面目录）指定。

## 2. 环境变量 / Secrets

**以下全部填在创空间的“环境变量 / Secrets”设置里，绝不能写进代码仓库或任何提交的文件。**

### 主办方网关（免费试玩模式）

| 变量 | 填写 |
|---|---|
| `PROVIDER_BASE_URL` | `https://trpg-api.eyeoftheuniverse.top/v1` |
| `PROVIDER_API_KEY` | 比赛专用网关 key，向项目负责人索取（名为 `tcoai-modelscope`） |
| `PROVIDER_MODEL` | `group/auto-relay-ds41flash` |
| `PROVIDER_FALLBACK_MODEL` | `group/auto-prod-ds41flash` |

这个网关地址只开放 `/v1/chat/completions` 一条路径，其余路径一律返回 404。这把 key 只能调用上面两个路由组，网关侧限制为同时最多 5 个请求、每天最多 200 万 token。

### 魔搭登录（玩家用自己的魔搭额度）

| 变量 | 填写 |
|---|---|
| `OAUTH_CLIENT_ID` / `OAUTH_CLIENT_SECRET` | 魔搭 OAuth 应用的凭据 |
| `STUDIO_HOST` | 创空间的访问域名（不带 `https://`），用于拼回调地址 `https://<STUDIO_HOST>/auth/callback`。这个回调地址要在魔搭 OAuth 应用里登记 |
| `MODELSCOPE_MODEL` | 可选。魔搭登录玩家使用的默认魔搭模型 ID，默认 `deepseek-ai/DeepSeek-V4.1-Flash-1017`（2026-11-28 实测改定：V4-Pro-0813 一层调用 40~65 秒且有超时史，Flash 约 10 秒）。玩家可在设置页「魔搭登录」标签自选模型，服务端按会话保存。**不要填网关的路由组名** |

不配 OAuth 时，登录入口返回 503，其余功能照常。

### 免费试玩额度（默认值就是比赛要求，一般不用改）

| 变量 | 默认 | 含义 |
|---|---|---|
| `TCOAI_DAILY_GAME_CAP` | `10` | 全站每天免费试玩总局数 |
| `TCOAI_DAILY_GAMES_PER_PLAYER` | `1` | 每人每天局数 |
| `TCOAI_ROUND_LIMIT` | `10` | 每局轮数，满了弹出“试玩结束” |
| `TCOAI_GATEWAY_CONCURRENCY` | `5` | 同时进行的网关调用数 |
| `TCOAI_QUOTA_FILE` | `data/gateway_quota.json` | 额度计数文件，按北京时间每天清零。容器重启后文件丢失的话，当天计数会重来，但网关侧的每日 token 上限仍然有效 |

### 部署环境绝不能设置

| 变量 | 原因 |
|---|---|
| `TCOAI_GATEWAY_LIMITS=0` | 会关掉全部免费试玩额度限制，只用于本地开发 |
| `TCOAI_BYOK_ALLOW_PRIVATE=1` | 会允许玩家把自带接口指向内网地址（SSRF 风险） |
| `OAUTH_FAKE_TOKEN_FOR_TEST` | 测试用假令牌 |

## 3. 部署后验收

1. 打开创空间首页，主页背景视频能播放，“开始游戏”“继续游戏”“角色卡”都能点。
2. 不登录、不填接口，直接开一局：主持人能正常回复。
3. 玩满 10 轮，弹出“试玩结束”，并给出“明天再来”和“用自己的额度玩”两个选项。
4. 同一浏览器再开一局，提示“今日试玩已结束”。
5. 设置 → 自定义模型接口：填入自己的 OpenAI 兼容接口（必须是 https 公网地址）后可以继续玩，不受局数和轮数限制。
6. 配了 OAuth 的话，点“魔搭登录”能完成授权并回到游戏。
7. 查看创空间日志：出现 `HTTP 401` 说明网关 key 填错；出现 `HTTP 403` 说明模型名不在这把 key 允许的范围内。

## 4. 出问题时

- 网关 key 泄露或需要更换：联系项目负责人在网关后台轮换，然后在创空间里更新 `PROVIDER_API_KEY`，不需要改代码。
- 网关整体不可用：玩家仍可以通过魔搭登录或自带接口继续玩。
