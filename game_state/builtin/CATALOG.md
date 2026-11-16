# 内置能力契约目录

本目录登记引擎内置能力，不登记 `extensions/<ns>` 的带前缀能力。名称、实现签名、参数 schema 与语义说明（`doc`）必须与实际注册表一致；新增能力可以追加，既有约定不得悄悄改名、删除或改变。

`tools/check_engine.py` 读取下方唯一的 `json` fenced code 列表，使用 `inspect.signature(entry.impl)` 核对普通实现；追猎行为则分别检查类上的四个未绑定方法，因此准确保留 `self`，而不是把类构造签名误当作行为签名。列表条目由 `category` 与 `name` 唯一标识。七类固定类别为 `condition`、`effect`、`pursuit_behavior`、`hook`、`value_source`、`ai_context`、`module_field`；其中 `hook`、`ai_context`、`module_field` 当前没有内置条目，不需虚构占位能力。

`schema` 为 `null` 表示不声明参数校验；类型字符串校验整体参数；对象声明参数名与类型，标量按对象的第一个键包装。`?` 表示可选，键顺序会影响标量包装，属于约定。引用类型与 DSL 详情见 `extensions/README.md`、`modules/README.md`。

锁保存此列表的 baseline。普通检查要求锁定文件哈希一致；维护者 `--relock` 虽可显式刷新文件哈希，仍拒绝删除既有名称或改变既有 signature/schema/doc，允许追加名称。确需改变旧约定时必须先取得用户确认并由维护者单独安排契约升级，不能以自动重建锁绕过检查。这里的 `doc` 是注册器登记的语义文案，不是 Python 函数的 `__doc__`。

```json
[
  {"category": "condition", "name": "all", "signature": "(args, ctx)", "schema": "list", "doc": "全部子条件成立；空列表恒真"},
  {"category": "condition", "name": "any", "signature": "(args, ctx)", "schema": "list", "doc": "任一子条件成立；空列表恒假"},
  {"category": "condition", "name": "not", "signature": "(args, ctx)", "schema": "condition", "doc": "子条件取反"},
  {"category": "condition", "name": "flag", "signature": "(args, ctx)", "schema": {"name": "flag", "value": "any?"}, "doc": "flag 为真；给出 value 时要求相等"},
  {"category": "condition", "name": "has_item", "signature": "(args, ctx)", "schema": {"name": "item"}, "doc": "背包中有该物品（列表为任一）"},
  {"category": "condition", "name": "has_clue", "signature": "(args, ctx)", "schema": {"name": "clue"}, "doc": "已获得该线索（列表为任一）"},
  {"category": "condition", "name": "token", "signature": "(args, ctx)", "schema": {"name": "token"}, "doc": "物品、线索、flag 任一满足（列表为任一）"},
  {"category": "condition", "name": "at_location", "signature": "(args, ctx)", "schema": {"location": "location"}, "doc": "玩家位于该地点（列表为任一）"},
  {"category": "condition", "name": "visited", "signature": "(args, ctx)", "schema": {"location": "location"}, "doc": "玩家到过该地点（列表为任一）"},
  {"category": "condition", "name": "round_gte", "signature": "(args, ctx)", "schema": {"value": "int"}, "doc": "当前回合数 >= value"},
  {"category": "condition", "name": "stat", "signature": "(args, ctx)", "schema": {"path": "str?", "source": "dict?", "op": "str?", "value": "any?"}, "doc": "state 中 path 处的值或 source 数值来源与 value 比较；无 value 时取真值"},
  {"category": "condition", "name": "npc", "signature": "(args, ctx)", "schema": {"id": "entity", "field": "str", "op": "str?", "value": "any?"}, "doc": "实体运行时状态 world_state.npcs[id] 中 field 处的值比较"},
  {"category": "condition", "name": "npc_with_player", "signature": "(args, ctx)", "schema": {"id": "entity"}, "doc": "实体与玩家位于同一地点"},
  {"category": "condition", "name": "entity_state", "signature": "(args, ctx)", "schema": {"entity": "threat", "status": "any?", "location": "location?"}, "doc": "追猎实体状态（chase_state.status）与所在地点匹配"},
  {"category": "condition", "name": "entity_active", "signature": "(args, ctx)", "schema": {"entity": "threat"}, "doc": "追猎实体已激活"},
  {"category": "condition", "name": "entity_guarding", "signature": "(args, ctx)", "schema": {"entity": "threat", "location": "location?"}, "doc": "追猎实体被门挡住、正守在 location（未给出时任意地点）门外"},
  {"category": "effect", "name": "set_flags", "signature": "(args, ctx)", "schema": "dict", "doc": "合并写入 world_state.flags"},
  {"category": "effect", "name": "add_clues", "signature": "(args, ctx)", "schema": "clue", "doc": "追加线索（去重）"},
  {"category": "effect", "name": "add_items", "signature": "(args, ctx)", "schema": "item", "doc": "背包追加物品（去重）"},
  {"category": "effect", "name": "remove_items", "signature": "(args, ctx)", "schema": "item", "doc": "背包移除物品"},
  {"category": "effect", "name": "san_delta", "signature": "(args, ctx)", "schema": "int", "doc": "SAN 增减，夹在 [0, san_max]"},
  {"category": "effect", "name": "hp_delta", "signature": "(args, ctx)", "schema": "int", "doc": "HP 增减，夹在 [0, hp_max]"},
  {"category": "effect", "name": "set_dimensions", "signature": "(args, ctx)", "schema": "dict", "doc": "合并写入 influence_dimensions"},
  {"category": "effect", "name": "trigger_ending", "signature": "(args, ctx)", "schema": {"id": "ending", "variant": "str?"}, "doc": "请求进入结局；同一次结算中先到先得"},
  {"category": "effect", "name": "pursuit", "signature": "(args, ctx)", "schema": {"entity": "threat", "action": "str"}, "doc": "激活 / 解除追猎实体（activate | deactivate）"},
  {"category": "effect", "name": "note", "signature": "(args, ctx)", "schema": "str", "doc": "给本回合叙事追加一条客观事实"},
  {"category": "pursuit_behavior", "name": "hunter", "signature": {"on_activate": "(self, args, ctx)", "advance": "(self, args, ctx)", "on_player_move": "(self, args, ctx)", "build_context": "(self, args, ctx)"}, "schema": null, "doc": "追踪目标上一回合的位置；支持移动延迟、门阻隔与同室超时抓捕"},
  {"category": "value_source", "name": "stat", "signature": "(args, ctx)", "schema": {"path": "str", "default": "any?"}, "doc": "读取 state 中 path 处的值"},
  {"category": "value_source", "name": "condition", "signature": "(args, ctx)", "schema": "condition", "doc": "条件是否成立（bool）"},
  {"category": "value_source", "name": "const", "signature": "(args, ctx)", "schema": "any", "doc": "常量"},
  {"category": "value_source", "name": "round", "signature": "(args, ctx)", "schema": null, "doc": "当前回合数"}
]
```
