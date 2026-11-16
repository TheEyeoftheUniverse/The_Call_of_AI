# 扩展开发接口

扩展把可复用机制放在 `extensions/<ns>/`，模组 JSON 只声明故事与规则数据。内核提供七类固定注册器；普通开发只能新增命名空间，不修改内核、已有扩展、锁或防护配置。具体约束见根 `AGENTS.md`，内置契约见 `game_state/builtin/CATALOG.md`。

这是可信扩展的工程接口，不是恶意 Python 沙箱。扩展代码在宿主进程执行；只读视图、命名空间、冻结注册表和哈希锁都不提供操作系统权限隔离。使用前必须审阅 Python 来源，不能把未审阅代码当作安全的配置文件。

## 目录、入口与 manifest

每个命名空间至少包含 `manifest.json` 与 `__init__.py`，后者提供 `register(api)`。命名空间和本地名称都必须匹配小写 snake_case：首字符为小写字母，后续为小写字母、数字或下划线。目录名必须与 `manifest.ns` 相同；所有能力名必须形如 `ns:local_name`。

当前完整示例位于 `extensions/tide/`。它的 manifest 为：

```json
{
  "ns": "tide",
  "version": "1.0.0",
  "api_version": 1,
  "provides": {
    "condition": ["tide:high_tide"],
    "effect": ["tide:flood"],
    "value_source": ["tide:water_level"],
    "ai_context": ["tide:weather"]
  },
  "description": "潮汐灯塔示例：六回合循环潮汐、地点淹没和叙事上下文。"
}
```

- `ns`、非空 `version`、与引擎相同的 `api_version` 是加载要求；当前 API 版本为 `1`。
- `provides` 是 `{类别: [完整能力名]}`。提供该对象时，每个类别及全部实际注册名称必须严格一致，不得漏报、多报或写未知类别；推荐始终声明。
- `description` 是说明文案。当前扩展加载器没有 manifest `requires` 的依赖解析或拓扑排序 API，不要凭空写依赖语法。
- 引擎按扩展目录名排序加载；一次 `register(api)` 的条目先暂存，校验成功才整体提交。失败不提交部分能力，错误记录在 `engine.extension_errors`。Python 导入期间的副作用不在这个“回滚”范围内。
- 内置能力先注册，扩展后注册，最后所有注册表冻结。无 override、unregister；重复注册、占用别人前缀、无前缀扩展名称、未知 hook 事件均报错。

### 模组 requires_extensions

依赖声明放在模组顶层，不是 manifest：

```json
{"requires_extensions": {"tide": ">=1.0,<2.0"}}
```

支持 `>=`、`<=`、`>`、`<`、`==`、`=`，逗号分隔的多个约束必须全部成立；裸版本 `"1.0"` 等价于 `">=1.0"`。这是简单的三段数字比较，不是完整的 PEP 440 / SemVer 求解器，建议使用清晰的数字版本。缺少扩展、加载失败或版本不满足均会形成模组校验错误。使用带前缀的条件、效果、数值来源、追猎行为或模组字段时，必须声明对应命名空间。

## 七类注册器

以下是 `register(api)` 中可调用的实际方法。`doc` 为中文语义说明，默认空字符串；schema 默认 `None`。

| 类别 | 注册调用 | 实现签名及结果 | schema |
| --- | --- | --- | --- |
| `condition` | `api.register_condition(name, fn, schema=None, doc="")` | `fn(args, ctx) -> bool`，引擎取布尔值 | 可声明 |
| `effect` | `api.register_effect(name, fn, schema=None, doc="")` | `fn(args, ctx) -> None`，用 ctx 写状态/记录结果 | 可声明 |
| `value_source` | `api.register_value_source(name, fn, schema=None, doc="")` | `fn(args, ctx) -> Any` | 可声明 |
| `pursuit_behavior` | `api.register_pursuit_behavior(name, behavior, schema=None, doc="")` | 无参可实例化的行为类，四个方法见下 | 可登记；不要把它当作整个 pursuit 配置的自动校验器 |
| `ai_context` | `api.register_ai_context(name, fn, doc="")` | `fn(ctx) -> dict` | 固定 `None` |
| `module_field` | `api.register_module_field(name, fn, doc="")` | `fn(value, path) -> list[str]`，返回错误信息，空列表表示通过 | 固定 `None`，自行校验 value |
| `hook` | `api.on(event, name, fn, doc="")` | `fn(payload, ctx) -> None` | 固定 `None`，订阅已知 event |

`api.ns` 是当前命名空间；`api.api_version` 和 `api.hook_events` 可读取。注册阶段只有 `api`，不要依赖某个会话已经存在。

### 参数 schema

支持整体类型字符串，例如 `"dict"`、`"int"`，或非空对象，例如 `{"location": "location", "damage": "int?"}`。对象中无 `?` 的参数必填，未知参数报错。标量自动包装到第一个参数，所以 `{"at_location": "dock"}` 等价于 `{"at_location": {"location": "dock"}}`；`null` 在对象 schema 下包装成空对象。`None` schema 不进行参数类型声明校验，实现仍须处理参数。

基础类型：`any`、`str`、`int`、`number`、`bool`、`list`、`dict`；其中 `int` / `number` 不接受布尔值。特殊类型：

- `location`、`ending`、`entity`、`npc`、`threat`：模组引用，验证目标是否存在；运行时的地点判断应使用地点 key。
- `item`、`clue`、`flag`、`token`：非空名称或名称列表，**不要求预先建完整物品/线索/flag 目录**。例如 `求救频率` 是获得的线索，不一定是 `objects` 的 key。
- `condition`、`effects`：递归验证对应 DSL。
- 类型末尾 `?` 表示可选。对象中的键顺序决定标量包装，不应随意调整。

### 追猎行为四方法

| 未绑定方法 | 用途 |
| --- | --- |
| `on_activate(self, args, ctx)` | 初始化激活状态 |
| `advance(self, args, ctx)` | 推进实体位置、接触计数及抓捕事件 |
| `on_player_move(self, args, ctx)` | 记录玩家移动前后位置 |
| `build_context(self, args, ctx)` | 返回追猎上下文 dict |

未绑定方法签名是 `(self, args, ctx)`；调用时为 `(args, ctx)`。调度器每次回调都创建 `behavior()`，不要把持久状态存在实例上。

`args` 为只读视图，含 `entity`（威胁实体 key）和 `config`（该实体的 `pursuit` 配置）；移动回调另含 `previous_location`、`target_location`。前三个方法通过 `ctx.update_entity`、`ctx.apply`、`ctx.note`、`ctx.emit` 写入状态或结果，不依赖返回值。`build_context` 必须返回 dict，供守门、接触判定及 AI 使用，不得返回 RuntimeContext 或内部对象。

内置 `hunter` 上下文包括 `active`、`status`、`target`、`entity_name`、`entity_location`、`contact_location`、`player_location`、`guard_room`、`blocked_at`、`last_target_location`、`same_location_rounds`、`player_relation`。守门时 `contact_location` 为 `None`，`guard_room` 指守门地点；普通追踪时相反。需要参与通用门/闪避规则的自定义行为应提供相应字段。抓捕结果通过 `ctx.emit("pursuer_capture", entity=args["entity"], reason="...")` 请求，由会话层执行该实体 `on_capture.effects`。

### module_field

扩展字段名就是注册名称，例如某个新扩展注册 `newns:schedule` 后，模组可以在顶层或 `locations`、`objects`、`npcs`、`threat_entities`、`micro_scenes` 的条目直接放该字段。校验器收到字段 value 与定位路径 path，返回错误字符串列表。未注册的带前缀字段会报错；任意深层嵌套并不是自动扩展字段入口。当前 tide 示例**没有**注册 `tide:schedule`，不能在模组里使用它。

## 生命周期

同一事件的 hook 按注册/加载顺序执行。事件与当前会话层 payload 为：

| event | 时机 | payload |
| --- | --- | --- |
| `session_created` | 创建会话、补齐默认状态后；读档不重新发送 | `session_id` |
| `after_move` | 玩家成功实际换地点后，追猎移动回调与同伴跟随已经处理 | `previous_location`, `target_location` |
| `after_state_update` | 回合数已加一，world_changes、预设任务、同伴与追猎处理之后 | `round`, `world_changes` |
| `before_ending` | 首个结局请求写入 ending flags 之前、结局 effects 之前 | `ending_id`, `variant` |
| `round_end` | HP/SAN、触发器、地点/微场景及 AI 结局请求结算之后 | `round`, `location_entered`, `micro_scene_id` |

`round_end` 在结局结算后仍会发送，但不能覆盖已经选定的结局。hook 抛异常会被记录为 `hook_error` 结果事件，不等于事务回滚；此前已写入的变化不会撤销。`ctx.emit` 追加的是 TurnResult 事件，不会自动调用 `api.on` 注册的生命周期 hook。

## RuntimeContext：读写边界

| 接口 | 行为 |
| --- | --- |
| `ctx.state`, `ctx.module` | state 与 module_data 的递归只读 Mapping 视图；序列转为 tuple，不要按 dict/list 直接修改 |
| `ctx.session_id`, `ctx.round`, `ctx.location` | 会话 ID、回合数、当前地点 key |
| `ctx.get(path, default=None)` | 按点路径读取 state，返回只读值，支持序列下标 |
| `ctx.flag(name)` | world_state.flags 中标记的布尔值 |
| `ctx.has_item(name)`, `ctx.has_clue(name)` | 查询背包与已发现线索 |
| `ctx.evaluate(condition)` | 调用条件 DSL |
| `ctx.value(source)` | 调用单键数值来源 DSL |
| `ctx.apply(effects)` | 按声明顺序执行已注册效果，返回共享的 TurnResult |
| `ctx.ext_state` | 当前扩展独有的可写字典 `world_state.ext[ns]`，随存档持久化 |
| `ctx.update_entity(entity, updates)` | 更新已声明 NPC/威胁实体的运行时状态；dict 递归合并，list 去重追加，`pending_questions` 整体替换，其余覆盖 |
| `ctx.note(text)` | 给本回合叙事记录客观事实 |
| `ctx.emit(event, **data)` | 追加带 event、source 与数据的结果事件 |

`ctx.raw_state` 只供内置实现使用，扩展访问会报错。复用通用状态效果应调用 `ctx.apply`，自有计数/缓存应放 `ctx.ext_state`，且内容必须可 JSON 序列化。`ctx.update_entity` 是普通合并，不等同于 world_changes 中的特殊 `trust_delta` 处理；不要假设它会夹取信任值。条件、数值来源与 AI 上下文应尽量保持无副作用；需要扣血或改变世界时由效果/hook 明确结算。

AI 上下文按命名空间分节，结构为 `extensions[ns][local_name]`，例如 `extensions["tide"]["weather"]`，不是 `extensions["tide:weather"]` 扁平键，也不将扩展上下文混入内核字段。扩展本身只返回 weather dict，不自行重塑全局 AI 上下文。

## 当前 tide 的完整 Python 示例

以下与 `extensions/tide/__init__.py` 一致。不要在锁定后的 tide 目录修改它；编写新机制应使用新的命名空间。

```python
def _water_level(ctx):
    return 2 if ctx.round % 6 >= 3 else 0


def high_tide(args, ctx):
    return _water_level(ctx) == 2


def flood(args, ctx):
    location = args["location"]
    flooded = ctx.ext_state.setdefault("flooded_locations", [])
    if location not in flooded:
        flooded.append(location)
    ctx.note(f"海水涌入了{ctx.module['locations'][location].get('name', location)}。")
    if ctx.location == location:
        ctx.apply({"hp_delta": -abs(args.get("damage", 2))})
        ctx.note("你被涌入的海水撞伤。")


def water_level(args, ctx):
    return _water_level(ctx)


def weather(ctx):
    return {
        "water_level": _water_level(ctx),
        "phase": "涨潮" if high_tide({}, ctx) else "退潮",
        "flooded_locations": list(ctx.ext_state.get("flooded_locations", [])),
        "note": "潮汐每六回合循环，第三至第五回合为涨潮；只描述已淹没的地点，不自行扣血。",
    }


def register(api):
    api.register_condition("tide:high_tide", high_tide, "dict", "六回合循环中第三至第五回合涨潮")
    api.register_effect("tide:flood", flood, {"location": "location", "damage": "int?"}, "记录淹没地点；玩家在场时扣除指定HP（默认2）")
    api.register_value_source("tide:water_level", water_level, "dict", "退潮为0，涨潮为2")
    api.register_ai_context("tide:weather", weather, "当前潮汐阶段和已淹没地点")
```

模组 `modules/tide_lighthouse.json` 将这些能力连接起来：

```json
{
  "requires_extensions": {"tide": ">=1.0"},
  "triggers": [
    {"id": "flood_cellar", "once": false, "when": {"tide:high_tide": {}}, "effects": {"tide:flood": {"location": "cellar", "damage": 2}}}
  ]
}
```

这是模组字段片段，不是可独立加载的完整模组。涨潮回合为 `round % 6` 等于 `3`、`4`、`5`，退潮为 `0`、`1`、`2`；记录淹没地点会去重，但涨潮时每次 flood 执行且玩家仍在地窖，都会扣血，不是“首次淹没才扣血”。`damage` 按绝对值扣血，负数也不会变成治疗。退潮不会自动清空淹没历史。检修平台以 `visible_when` 使用 `tide:high_tide`；影响维度用 `{"tide:water_level": {}}` 读取潮位。

## 存档 v2 与验证

会话存档当前要求 `save_schema_version: 2`，没有版本号或旧版本不能继续。扩展状态保存在 `world_state.ext[ns]`，读档恢复现有内容，不重放 `session_created`。API 版本、扩展 version、save_schema_version 是三种不同版本号，不要混用。存档中包含模组数据快照，但不包含可独立执行的扩展代码，恢复时仍需要相应已审阅扩展。

每次变更必须执行：

```bash
python tools/check_engine.py
```

普通检查先验证哈希与文件清单，再核对内置 CATALOG，最后启动 `tools/validate_modules.py` 与 `tools/smoke/run_smoke.py` 两个子进程。范围包括内核、CATALOG、检查脚本、AGENTS 与校验 harness，以及定版时已存在的扩展普通文件。新命名空间可以新增文件；旧命名空间不能增、改、删。缓存不纳入锁，符号链接拒绝。

锁缺失或哈希失败必须停止，不能把跳过哈希的模块测试当作完整性检查通过。维护者在获授权定版时才使用 `python tools/check_engine.py --relock`；它验证旧 catalog baseline，全部测试成功且受保护文件未在验证期间变化后才写锁。普通模式永不写锁。
