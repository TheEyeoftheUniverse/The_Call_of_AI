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

默认回合链路是 `Rule AI -> Rhythm AI -> Narrative AI`；WebUI 可切换到合并模式 `Rule AI -> Story AI`。每层支持独立 provider 与 fallback，失败后可从中断的层重试。

会话存档当前为 schema v2，旧版本存档不能继续使用。

## 核心能力

- **规则与叙事分离**：规则层产出硬变化，节奏层产出软变化，合并后交给文案层；`update_state` 是唯一状态写入点。
- **数据驱动玩法**：条件 DSL（AND/OR/NOT、数值比较、回合与实体状态）、effects、地点/NPC/物品/触发器/结局均由模组声明。
- **多实体追猎**：每个威胁实体可配置独立 pursuit 行为；内置 `hunter` 支持移动延迟、门阻隔、守门与同室抓捕。
- **地图系统**：地点 key 与显示名分离、锁门、战争迷雾、隐藏与揭示、微场景入口、可达性提示与 Cytoscape 渲染。
- **NPC 与同伴**：位置、记忆、信任 `trust_map`、称谓三档、隔墙对话、follow/wait/bait 同伴模式。
- **COC7 角色卡**：属性、技能、职业、背景、随机生成、模板导出、JSON 导入与服务端硬校验。
- **存档与恢复**：Web 会话持久化、显式继续存档、过期存档清理、扩展状态随存档往返。
- **自定义 API**：前端可按层填写 OpenAI 兼容 API，保存在浏览器本地。
- **模组编辑器**：WebUI 主页可打开，也可直接访问 `/trpg/module-editor/`；只编辑地图视觉字段，不调 LLM。

## 安装与启动

1. 先部署 AstrBot，并确认插件目录可用。
2. 将本仓库放入 AstrBot 的插件目录。
3. 安装运行依赖（AstrBot 宿主本身由其部署方式提供）：

   ```bash
   python -m pip install -r requirements.txt
   ```

4. 在插件配置里填写真实可用的 provider ID。
5. 启动 AstrBot 后，访问 `http://<host>:<webui_port>/trpg/`。

默认端口是 `9999`。完整配置说明见 [CONFIG.md](./CONFIG.md) 和 [_conf_schema.json](./_conf_schema.json)。

## 主要配置项

| 字段 | 说明 |
|------|------|
| `module_name` | 默认模组文件名，不含 `.json` |
| `rule_ai_provider` | 规则层 provider ID |
| `rule_ai_provider_fallbacks` | 规则层 fallback 列表 |
| `rhythm_ai_provider` | 节奏层 provider ID |
| `rhythm_ai_provider_fallbacks` | 节奏层 fallback 列表 |
| `narrative_ai_provider` | 文案层 provider ID |
| `narrative_ai_provider_fallbacks` | 文案层 fallback 列表 |
| `webui_port` | WebUI 端口 |

## 验证

每次改动后运行：

```bash
python tools/check_engine.py
```

普通模式会依次校验内核文件清单与 SHA-256、内置能力 CATALOG、模组 JSON，以及 `tools/smoke/` 冒烟测试。哈希失败时不得绕过检查继续运行。`--relock` 只供维护者在确认既有契约不变且验证通过后使用；代理不得自行刷新锁。

## 仓库结构

```text
the_call_of_ai/
├── main.py                    插件入口与回合编排
├── metadata.yaml
├── requirements.txt
├── engine.lock                内核哈希锁
├── ai_prompts.json
├── theatrical_parser.py
├── ai_layers/                 规则 / 节奏 / 文案 / 合并层与 provider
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
│   └── tide/                  潮汐灯塔示例扩展
├── modules/
│   ├── README.md              新模组 schema 与玩法参考
│   ├── default_module.json    《门缝》
│   └── tide_lighthouse.json   《潮汐灯塔》
├── webui/                     Quart 后端与前端
├── tools/
│   ├── check_engine.py
│   ├── validate_modules.py
│   ├── smoke/                 冒烟测试
│   └── module-editor/         模组地图视觉编辑器
└── docs/
```

## 文档

- 配置说明：[CONFIG.md](./CONFIG.md)
- 模组字段与条件/效果 DSL：[modules/README.md](./modules/README.md)
- 扩展开发接口：[extensions/README.md](./extensions/README.md)
- 内置能力契约：[game_state/builtin/CATALOG.md](./game_state/builtin/CATALOG.md)
- 引擎与模组分离约定：[AGENTS.md](./AGENTS.md)
- 系统现状梳理（历史快照）：[docs/system-status-2026-11-17.md](./docs/system-status-2026-11-17.md)

## 许可证

AGPL-3.0
