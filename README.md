# The Call of AI

The Call of AI 是一个独立运行的 COC 风格 TRPG 引擎，面向开放探索、NPC 协作、威胁追逐和动态叙事。

当前版本：`v4.0.0`

## 项目来源

本项目最初基于 Soulter/helloworld 模板脚手架创建，现已完全独立：AstrBot 依赖已全部移除，引擎以独立形态运行。本仓库即本项目的唯一上游与官方仓库；旧的 fork 仓库（The-Call-of-AI）仅作历史存档，不再更新。

## 当前架构

v4 起，项目按“内核 / 模组 / 扩展”三层拆分：

- **内核**：`game_state/`、`ai_layers/`、`main.py` 与 `webui/server.py` 等，只保留 COC7 规则、回合编排、状态机与通用机制，由 `engine.lock` 做哈希锁定。
- **模组**：`modules/*.json`，只声明故事、地点、NPC、威胁、结局与规则数据；条件、效果和触发器使用统一的 JSON DSL，不再为单个故事改内核。
- **扩展**：`extensions/<ns>/`，用 Python 注册可复用机制。内核提供 `condition`、`effect`、`value_source`、`pursuit_behavior`、`ai_context`、`module_field`、`hook` 七类只增不改的注册器；扩展能力一律使用 `<ns>:<local_name>` 命名空间。

扩展是可信代码接口，不是恶意 Python 沙箱。扩展代码在宿主进程执行，哈希锁也不提供操作系统级隔离，使用前必须审阅来源。

## 回合链路：一层主持人

每个玩家回合只调用一次模型（`ai_layers/unified_ai.py`），由它完成判定、叙述与自检，程序负责全部记账：

- **骰子先掷**：程序在调用前掷好技能骰与 SAN 骰，模型按骰点写正文；程序再按 COC7 规则独立裁定成败，模型自报与骰点不符则整轮重写。SAN 只按模组声明的 SAN 检定扣减。
- **按场景组织上下文**：当前地点与可调查物品、在场或隔墙的 NPC（当前信任档的对话指南、记忆、待汇报内容）、威胁状态、玩家角色、近几轮原文，以及只给主持人看的全剧要点，全部从模组 JSON 读取，引擎不写剧本内容。
- **程序记账**：移动（文字移动与点地图走同一路径）、信任加分（只认模组 `trust.map` 的键）、预设任务、物品交互、威胁激活、结局触发都由程序结算。
- **主持守则**：公正服从骰子、忠于剧本不加设定、引导不代替决定、控制篇幅与信息量（见 `DEFAULT_SYSTEM_PROMPT`）。

结局叙述与后日谈仍复用 `narrative_ai.py`。旧的三层链路（Rule → Rhythm → Narrative）代码暂留但已不可达，服务端固定走一层。

会话存档当前为 schema v2，旧版本存档不能继续使用。

## 核心能力

- **数据驱动玩法**：条件 DSL（AND/OR/NOT、数值比较、回合与实体状态）、effects、地点/NPC/物品/触发器/结局均由模组声明。
- **多实体追猎**：每个威胁实体可配置独立 pursuit 行为；内置 `hunter` 支持移动延迟、门阻隔、守门与同室抓捕。
- **地图系统**：地点 key 与显示名分离、锁门、战争迷雾、隐藏与揭示、微场景入口、可达性提示。
- **NPC 与同伴**：位置、记忆、信任 `trust_map`、隔墙对话、follow/wait/bait 同伴模式、预设协作任务。
- **COC7 角色卡**：属性、技能、职业、背景、随机生成、模板导出、JSON 导入与服务端硬校验。
- **存档与恢复**：Web 会话持久化、显式继续存档、过期存档清理。

## 运行

依赖：Python 3.10+。

```bash
python -m pip install -r requirements.txt
PROVIDER_BASE_URL=https://<OpenAI 兼容网关>/v1 \
PROVIDER_API_KEY=<服务端密钥> \
PROVIDER_MODEL=<模型名> \
python h5/launcher.py
```

打开 `http://<host>:8900/` 即为比赛版 H5。启动器会在进程内启动引擎（`127.0.0.1:8901`），对外只暴露前台端口：静态托管 `h5/`、反向代理 `/trpg/*`、魔搭 OAuth 登录。旧版 WebUI 仍可通过引擎端口的 `/trpg/` 访问（仅调试用）。

### 两种游玩模式

| 模式 | 谁出模型费用 | 限制 |
|------|------|------|
| 主办方网关（默认） | 服务端 `PROVIDER_API_KEY` | 每人每天局数、每局轮数、全站每日总局数、网关并发 |
| 魔搭登录 | 玩家自己的魔搭 API-Inference 额度（OAuth，令牌只存服务端内存） | 无 |

密钥只存在服务端环境变量中，不会下发到浏览器、不写日志。玩家的魔搭令牌同样只在服务端内存里，按 `trpg_session` cookie 注入。

### 环境变量

部署到魔搭创空间的完整填法与验收步骤见 [DEPLOY_MODELSCOPE.md](DEPLOY_MODELSCOPE.md)。

| 变量 | 默认 | 说明 |
|------|------|------|
| `PROVIDER_BASE_URL` / `PROVIDER_API_KEY` / `PROVIDER_MODEL` | — | 主办方网关（OpenAI 兼容） |
| `PROVIDER_FALLBACK_MODEL` | 空 | 同一网关上的备用模型/路由组，主组报错时切换 |
| `TCOAI_GATEWAY_CONCURRENCY` | `5` | 网关模式同时进行的模型调用上限（超出排队）；魔搭登录玩家不占名额 |
| `TCOAI_GATEWAY_LIMITS` | `1` | `0` 关闭网关模式的全部额度限制（仅本地开发） |
| `TCOAI_DAILY_GAMES_PER_PLAYER` | `1` | 每人每天局数（cookie 与 IP 各记一份，任一用完即拦） |
| `TCOAI_DAILY_GAME_CAP` | `10` | **全站每日免费试玩总局数**。cookie/IP 都可被刻意绕过，这才是真正的费用上限；显式设 `0` 为不限 |
| `TCOAI_ROUND_LIMIT` | `10` | 网关模式每局轮数上限；最后一轮由主持人收束成结尾并进入结局 |
| `TCOAI_QUOTA_FILE` | `data/gateway_quota.json` | 额度计数文件（按北京时间每日重置） |
| `OAUTH_CLIENT_ID` / `OAUTH_CLIENT_SECRET` / `STUDIO_HOST` | — | 魔搭创空间 OAuth；未配置时登录入口返回 503 |
| `MODELSCOPE_MODEL` | `deepseek-ai/DeepSeek-V4.1-Flash-1017` | 魔搭登录玩家使用的魔搭模型 ID（与网关的 `PROVIDER_MODEL` 无关） |
| `WIRING_PORT` / `WIRING_ENGINE_PORT` | `8900` / `8901` | 前台端口 / 引擎内部端口 |
| `TCOAI_ENGINE_ROOT` / `TCOAI_H5_ROOT` | 仓库根 / `h5/` | 非标准目录布局时覆盖 |

## 验证

每次改动后运行：

```bash
python tools/check_engine.py
```

普通模式会依次校验内核文件清单与 SHA-256、内置能力 CATALOG、模组 JSON，以及 `tools/smoke/` 冒烟测试。哈希失败时不得绕过检查继续运行。`--relock` 只供维护者在确认既有契约不变且验证通过后使用；代理不得自行刷新锁。

## 仓库结构

```text
the_call_of_ai/
├── main.py                    回合编排
├── metadata.yaml
├── requirements.txt
├── engine.lock                内核哈希锁
├── ai_prompts.json
├── theatrical_parser.py
├── ai_layers/                 一层主持人 unified_ai、结局文案层与 provider
├── game_state/
│   ├── registry.py            七类注册器与 RuntimeContext
│   ├── module_loader.py       模组加载与校验
│   ├── conditions.py          conditions DSL
│   ├── effects.py             effects 执行
│   ├── pursuit.py             多实体追猎调度
│   ├── coc_rules.py           COC7 规则
│   ├── session_manager.py     核心状态机
│   ├── character_card.py      COC7 角色卡
│   ├── placeholder_resolver.py
│   ├── location_context.py
│   ├── save_store.py
│   └── builtin/               内置能力与 CATALOG.md
├── extensions/
│   ├── README.md              扩展开发接口
│   └── tide/                  示例扩展（配套模组已隔离到 attic/）
├── modules/
│   ├── README.md              新模组 schema 与玩法参考
│   └── default_module.json    《门缝》
├── h5/                        比赛版 H5 前端与启动器 launcher.py
├── webui/                     Quart 后端（API）与旧版调试前端
└── tools/
    ├── check_engine.py
    ├── validate_modules.py
    ├── smoke/                 冒烟测试
    └── module-editor/         模组地图视觉编辑器
```

## 文档

- 配置说明：[CONFIG.md](./CONFIG.md)
- 模组字段与条件/效果 DSL：[modules/README.md](./modules/README.md)
- 扩展开发接口：[extensions/README.md](./extensions/README.md)
- 内置能力契约：[game_state/builtin/CATALOG.md](./game_state/builtin/CATALOG.md)
- 引擎与模组分离约定：[AGENTS.md](./AGENTS.md)

## 许可证

AGPL-3.0
