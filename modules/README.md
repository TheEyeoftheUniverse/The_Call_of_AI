# 模组 JSON：新 schema 与玩法参考

模组存放于 `modules/*.json`，使用 UTF-8 合法 JSON；文件名去掉 `.json` 是加载标识，`module_info.name` 是显示标题。模组只写剧情与规则数据，可复用的 Python 机制放在 `extensions/<ns>/`。修改文件必须符合根 `AGENTS.md` 与用户授权范围，不能为某个模组顺便改内核。

此说明只采用当前的条件 DSL、effects、多实体 pursuit、结局 variants。旧 `mechanics.primary_pursuer`、`escape_conditions`、`pause_advance_when`、`requires` / `requires_any`、`reveal_conditions`、`is_ending_location` / `ending_id`、`visible_when`（旧微场景格式）、`ending_on_*`、`first_enter_*`、结局顶层 `hardcoded_text*`、`equivalent_*` 不再是新模组格式；不要照旧示例混用。注意：**地点**的 `visible_when` 是有效新字段，**微场景**用 `when`。

## 顶层字段

| 字段 | 类型及用途 |
| --- | --- |
| `module_info` | 对象，至少有 `name` 与 `start_location` |
| `requires_extensions` | `{ns: 版本约束}`，使用扩展能力必须声明 |
| `player_defaults` | 玩家初始属性、技能、物品 |
| `initial_flags` | 初始 `world_state.flags` 对象 |
| `rules` | `on_hp_zero`、`on_san_zero` 的 effects 或结局规则 |
| `texts` | 同名通用文案覆盖 |
| `triggers` | 按声明顺序扫描的触发器列表 |
| `locations` | `{地点key: 地点对象}`，至少一个地点 |
| `objects` | `{物品key: 交互对象}` |
| `npcs` | 可互动 NPC 定义 |
| `threat_entities` | 威胁实体定义，每个实体可以有独立 pursuit |
| `micro_scenes` | 当前地点附属的微场景入口 |
| `preset_tasks` | NPC 硬执行预设任务 |
| `cross_wall_pairs` | 隔墙对话/旁听配置 |
| `endings` | `ending_conditions` 与 `influence_dimensions` |

未使用的可选部分可以省略，但不能随意写错类型或照搬旧字段。扩展注册的 `ns:field` 可位于模组顶层，或地点、物品、NPC、威胁、微场景的条目直接字段；不是任意嵌套都自动识别。未知带前缀字段会报错。不要把 `requires_extensions` 与旧物品 `requires` 混淆。

### 最小完整示例

以下不依赖扩展，可作为新模组的结构参考；进入出口即触发声明结局。

```json
{
  "module_info": {
    "name": "两间房",
    "start_location": "room",
    "description": "离开房间，到达出口。",
    "opening": "你站在房间中，门外有光。"
  },
  "player_defaults": {"san": 50, "hp": 10, "hp_max": 10, "skills": {}, "inventory": []},
  "initial_flags": {},
  "locations": {
    "room": {"name": "房间", "description": "门通向出口。", "exits": ["exit"], "objects": []},
    "exit": {
      "name": "出口", "description": "光从这里照进来。", "exits": ["room"], "objects": [],
      "on_enter": {"effects": {"trigger_ending": {"id": "left"}}}
    }
  },
  "endings": {
    "ending_conditions": {
      "left": {"display_name": "离开", "variants": {"default": {"hardcoded_text": "你走出了房间。"}}}
    }
  }
}
```

## module_info、初始状态与 texts

`module_info.start_location` 必须是 `locations` 的 **key**，不能用显示名。`name` 是标题；`module_type`、`target_rounds`、`description`、`stages`、`atmosphere_guide`、`atmosphere_note`、`opening` 是展示或 AI 节奏/文风参考。`target_rounds` 本身不设定硬截止轮数，要限时请写触发器。

初始玩家按顺序构建：**中性 COC7 基线 ← player_defaults ← 角色卡 profile**。后层同名字段覆盖前层；技能对象整体覆盖，不是逐技能混合。角色卡物品优先，并将模组 `player_defaults.inventory` 去重追加，所以角色卡不会丢失剧情必需的初始道具。

未指定的基线为：`name="调查员"`、`san=50`、`san_max=99`、`hp=10`、`hp_max=10`、`mp=10`、`mp_max=10`、`luck=50`、`skills={}`、`inventory=[]`。模组可指定姓名、时代等 profile 字段；SAN/HP/MP 及其上限、luck 要写整数，skills 为 `{技能名: 整数}`，inventory 为非空字符串列表。建议显式成对设定当前值与上限。

`initial_flags` 独立深拷贝到新会话；初始回合数 `0`，起点已访问，初始线索为空。NPC/威胁运行时状态根据各自定义创建；扩展状态初始为 `world_state.ext={}`，由扩展自行初始化。

`texts` 可覆盖 `opening_user_text`、`aftermath_hint`、`aftermath_stage`、`ending_fallback`、`arrive_location`、`movement_restricted`、`investigation_report_ack`、`investigation_report_strategy`、`investigation_report_goal`。保留占位符，如 `aftermath_stage` 的 `{ending_id}`、`arrive_location` 的 `{location}`、`investigation_report_strategy` 的 `{report}`。`module_info.opening` 是开场文案，不能被 `opening_user_text` 代替。

## 条件 DSL

标准写法是单键对象 `{"能力名": 参数}`，能力来自七类注册器中的 `condition`。

| 写法 | 语义 |
| --- | --- |
| `"灯油"` | `{"token": "灯油"}`：物品、线索或真值 flag 任一满足 |
| `[a, b]` | `{"all": [a, b]}`，全部满足 |
| 多键条件对象 | 按各键拆成 `all` |
| `{"all": [...]}` | 全部成立；空列表恒真 |
| `{"any": [...]}` | 任一成立；空列表恒假 |
| `{"not": 条件}` | 条件取反 |
| `null`、`{}`、`true` | 恒真 |
| `false` | 恒假 |

对象 schema 下的标量包装到第一个参数，例如 `{"flag": "ready"}` 等价于 `{"flag": {"name": "ready"}}`。内置原子有 `flag`、`has_item`、`has_clue`、`token`、`at_location`、`visited`、`round_gte`、`stat`、`npc`、`npc_with_player`、`entity_state`、`entity_active`、`entity_guarding`，完整 schema 与中文语义以 `game_state/builtin/CATALOG.md` 为准。

```json
{
  "all": [
    {"has_item": "灯油"},
    {"flag": {"name": "lens_aligned", "value": true}},
    {"stat": {"path": "player.hp", "op": ">", "value": 0}}
  ]
}
```

`stat` 必须且只能声明 `path` 或 `source` 之一：path 是 state 点路径，source 是单键数值来源对象，例如 `{"stat": {"source": {"tide:water_level": {}}, "op": ">=", "value": 2}}`（需声明 tide 依赖）。`npc` 的 `id` 可是 NPC 或威胁实体 key，`field` 是实体运行时字段路径。比较支持 `==`、`!=`、`>`、`>=`、`<`、`<=`、`in`、`contains`，默认 `==`；没有 value 时取读取值的布尔值。`flag` 的显式 value 是相等判断。名称列表通常表示任一满足，要要求多件物品请用 `all`。`entity_guarding` 指已激活且 `status="blocked"` 的实体，可选指定 `location`。

## effects 与确定性顺序

效果是对象或对象列表，能力来自 `effect` 注册器。对象按 JSON 声明顺序执行；需要重复同名效果时必须用列表，不能在同一 JSON 对象重复键：

```json
[
  {"hp_delta": -1},
  {"hp_delta": -2},
  {"set_flags": {"injured": true}},
  {"note": "你撞伤了肩膀。"}
]
```

内置效果：`set_flags` 合并 flags，`add_clues` / `add_items` 去重追加，`remove_items` 移除物品，`san_delta` / `hp_delta` 增减并夹取到有效上下限，`set_dimensions` 合并影响维度，`pursuit` 激活/解除指定威胁实体，`note` 写叙事事实，`trigger_ending` 请求结局与 variant。

效果执行是顺序写入，不是事务；不要假设某个效果失败会撤销前面的效果。同一 TurnResult 中 `trigger_ending` **先到先得**，效果列表仍按顺序执行，后续 `trigger_ending` 不会覆盖前者。

普通行动的确定性结算链是：

1. 合并并写入本轮 world_changes / 成功交互效果，回合数加一；此时的结局请求可立即生效。
2. 未结局时推进预设任务、同伴及各追猎实体；抓捕可能产生结局。随后发送 `after_state_update`。
3. 若已有结局，保留它；否则先 `rules.on_hp_zero`，再 `rules.on_san_zero`。
4. `triggers` 按声明顺序只扫描一遍；前项看不到后项尚未写入的 flag，不在同一回合反复迭代。
5. 成功实际进入地点才执行 `locations[key].on_enter`；微场景执行自身 effects。
6. 校验并处理 AI 结局请求。
7. 最后发送 `round_end`，同步影响维度；已有结局不会被覆盖。

纯移动和正式进入微场景也推进回合并走结算。首次阻挡警告不会执行入口 effects，微场景首次警告不推进回合。`after_move` 在成功换地点时先发送；这些 hook 来自扩展，详见 `extensions/README.md`。地点/触发器 effects 如果在 HP/SAN 检查之后扣到零，不会倒回前序阶段重新扫描归零规则；需要当场结局就显式请求结局，或等待下次结算。

AI 只能解析动作、提供软状态与叙事；不能把节奏 AI 任意返回的 effects 当作模组授权效果执行。物品交互的条件与 effects 由后端按当前模组再检查，AI 省略条件也不能绕过。

### rules 与 triggers

`rules.on_hp_zero` / `on_san_zero` 是对象，可写 `effects`，也可写 `ending`、可选 `variant`。同一规则先执行 effects；若 effects 未选结局，再用 ending。未声明归零规则不会凭空套用别的模组结局。

触发器形如：

```json
{"id": "ready_to_leave", "once": true, "when": {"flag": "ready"}, "effects": {"trigger_ending": {"id": "left"}}}
```

`id` 必填且唯一，`when` 使用 DSL，`effects` 使用效果 DSL。`once: true` 执行过便跳过，记录在 `world_state.triggers_fired` 并随存档保存；未指定 once 或为 false 时，条件成立的每回合都执行。触发器执行产生结局后，不再扫描后续触发器。

## locations：地点 key 与 display

地点 key 是稳定内部标识。`start_location`、NPC 位置、物品 location / leads_to、条件地点参数、pursuit 的 on_enter / on_action.at、微场景 parent_location 应写 **key**。`name` 是玩家可见真名；`hidden_name` 是未揭露时的表名。显示名变化不应改变内部 key。

`exits` 支持地点 key 或可解析的 `name`，当前两个示例分别使用 key 与中文显示名；推荐新模组统一用 key，避免重名或改显示名导致歧义。还支持富出口对象：`{"to": "room", "style": "dashed"}`，style 为 `solid`、`dashed`、`double`、`single-arrow`；可配 `directed` 与 `direction`（`to` / `from`）。不要仅凭地图箭头外观推断全部移动规则，守门与通道条件仍由后端判断。

| 字段 | 用途 |
| --- | --- |
| `name`, `description` | 显示真名与基础描述 |
| `objects`, `exits` | 物品名称列表与出口列表 |
| `floor`, `map_position` | 地图楼层及 `{col: number, row?: number}` 视觉定位，不改变规则；可用小数 |
| `atmosphere`, `icon` | 氛围与前端图标参考 |
| `has_door` | 是否存在可用于追猎阻隔的门 |
| `sancheck` | 进入时 SAN 损失规格，如 `"1/3"` |
| `visible_when` | 地点显现条件，缺省恒真；访问记录不会覆盖它，条件变假时地图仍可隐藏该地点 |
| `true_name_when`, `hidden_name`, `show_name_when_visible` | 未访问默认显示 `?`，show_name_when_visible 时显示表名或 name；访问后有 hidden_name 时须 true_name_when 成立才显示真名 |
| `first_entry_blocked` | 首次警告及可选阻挡，不是结局字段 |
| `on_enter` | `{when: 条件, effects: 效果}`；when 缺省恒真，实际重入会再次执行 |
| `npc_present_description`, `threat_present_description`, `entity_present_description` | 实体在场补充描写 |
| `npc_reactions` | 按 NPC 名配置 `follow_arrival` 与 knowledge 等软反应 |

`first_entry_blocked` 的核心为 `flag` 与 `text`；默认 `mode="block"`，先写警告标记、返回提示并阻止进入。`mode="warn_only"` 成功进入后显示提示。还可写 `reason_flag` / `reason_value`、`requires_current_location`（key 列表）、`visited_locations_on_block`、`set_flags`。不同入口应使用独立 flag，不要让后门警告意外跳过门缝警告。威胁首次警告写在对应 `pursuit.activation.first_entry_warning`。

地点结局必须写 `on_enter.effects.trigger_ending`；仅设置显示文案或 `is_final_location` 不会触发结局。

## objects：按动词交互

每个物品配置 `location`（key）、`type`、`description` / `examine_text`、`can_take`，可选 `sancheck`、`npc_reactions` 与氛围文案。描述中的 `{自动:侦查>=1}`、`{检定:图书馆}` 是现有检定提示占位符，不是新的条件 DSL。

- `blocked_when` 成立时不能靠近/交互，不要与“满足后才能交互”的条件写反。
- `interactions` 按规范化动词（如 `take`、`use`、`destroy`）分组；每组写 `requires_condition` 与 `effects`。仅该动词受对应前提限制，不应把破坏前提误用于观察。
- 后端要求成功检定、动作可行、目标在当前位置，且 blocked_when 不成立、requires_condition 成立，才发出配置的 effects。
- `leads_to` 指向地点 key，将物品作为通道；blocked_when 成立时对应边被锁。它不等同于“拿起物品后自动传送”。

例如潮汐信号灯的 `use` 必须同时有灯油、校准透镜 flag 与求救频率线索；成功依次消耗灯油、写 beacon_lit、追加事实提示，然后由触发器产生获救结局。硬机制必须落到 conditions/effects，而不是只写在 description 里。

## NPC、威胁与追猎

`npcs` 是可对话、记忆、信任与同伴实体；`threat_entities` 独立存放危险实体。共有 `name`、`location` 或 `position.initial_location`、appearance、description 等叙事字段；初始位置优先读取 `location`，否则 position.initial_location。实体运行时都位于 `world_state.npcs[实体key]`。

NPC 可配置 `dialogue.guide` / `first_appearance`、`trust.initial` / map / threshold / gates、`memory.long_term` / runtime_defaults、`soft_state.initial_tag` / initial_summary、`companion.enabled_modes` / default_mode / unlock_trust / require_explicit_exit。`dialogue: null` 表示不可正常对话；没有 NPC 时用空对象，不要人为创建“默认同伴”。这些是叙事与通用 NPC 系统数据，不代表新注册类别。

### 每实体 pursuit

```json
{
  "behavior": "hunter",
  "activation": {"on_enter": ["yard"]},
  "first_move_delay": 1,
  "capture_after_rounds": 2,
  "door_blocks": true,
  "dodge": {"skill": "闪避", "difficulty": "普通"},
  "danger_marker_when": true,
  "on_capture": {"effects": {"trigger_ending": {"id": "drowned", "variant": "capture"}}}
}
```

此为 `threat_entities[实体].pursuit` 片段，引用的地点/结局必须在完整模组中存在。

- `behavior` 是已注册行为名，内置为 `hunter`，扩展行为使用 `ns:name`。
- `activation.on_enter` 是进入地点 key 列表；`on_action` 可写 `at` 与输入匹配 `keywords`；`activation.when` 是附加 DSL 条件。两类触发满足任一且 when 成立才激活；空 activation 不会自行激活，可以由 `pursuit` effect 激活。
- `activation.first_entry_warning` 为首次尝试进入的警告，使用 flag/text 与前述警告字段。
- hunter 默认 `first_move_delay=1`（非负整数）、`capture_after_rounds=2`（至少 1）、`door_blocks=true`，默认 dodge 为闪避/普通。它追踪目标上一回合位置，激活回合不移动；同室接触计数包含激活回合，同一回合不重复计数。
- 支持门阻隔且来到有门地点时可成为 `blocked`；守门不算同室接触。关门并非保证逃脱：从被守房间开门离开会执行抓捕，外面进入被守房间会被挡住。
- `door_blocks=false` 的追猎者不被门拦下。`dodge` 可为另一技能与困难/极难难度；多个实体接触时依声明顺序分别检定，任一失败执行该实体 on_capture.effects。
- 任一追猎者激活便限制逐格移动；寻路排除所有实体守门边的并集，地图危险地点去重。`danger_marker_when` 控制标记，不是激活条件。
- `messages` 可配 `not_pursuing`、`door_blocked`、`movement_restricted`、`dodge_fail`、`dodge_success`、`guarded_room_blocked`、`opened_guarded_door`、`guarded_object_blocked`。文案保留 `{entity_name}`、需要时的 `{object_name}`。
- `{"pursuit": {"entity": "雾影", "action": "activate"}}` 显式激活；`deactivate` 重置 chase_state，不会凭空改变实体物理位置。

## micro_scenes、预设任务与隔墙

微场景不参与普通地图寻路，也不更改 current_location；用 `parent_location` 确定父地点，`display_name` 为入口名，`when` 决定是否可进入，`trigger_keywords` 用于文本入口识别，`description` 为无结局时的返回文案，`effects` 为正式进入效果。`first_entry_blocked` 首次只警告、不执行 effects；再次进入推进一回合，先处理追猎/归零/触发器，再处理微场景自身效果。

`preset_tasks` 的 actor 是 NPC key，kind 当前为 `solo_search`、`decoy`、`cooperative_escape`。AI 只请求 task_id，不编排硬步骤。通用 requirements 可写 `min_trust`、`actor_location`、`player_location`；位置都是 key。任务可指定 `target_entity` 或 `target_entities` 选择追猎目标，缺省选择当前所有已激活的追猎实体。

- `solo_search`：`duration_rounds`、`staging_location`、`return_to`，完成时 `on_complete.set_flags` / `npc_clues`，报告 `pending_flag` / `delivered_flag` / `clue` / `text` / `npc_clues_on_deliver`。报告交付才将配置线索加入玩家线索。
- `decoy`：指定目标追猎者与 staging_location、完成 flags，以任务逻辑处理引诱，不是靠自由文案“保证引开”。
- `cooperative_escape`：staging_location 与 success / failure 分支；success 可设 npc_mode / handoff_target / movement_note，failure 可设 return_to / trust_set / set_flags / movement_note。

`cross_wall_pairs` 以 `rooms`（两个地点 key）声明相邻隔墙关系，可配 `type="voice_only"`、`quoted_dialogue_only`、`passive_overhear`、`expose_npc_context_only_on_trigger`、`trigger_keywords`、description。隔墙交流不等于玩家进入被锁房间。

## endings、variants 与影响维度

`endings.ending_conditions[结局id]` 定义 display_name、overlay_text、description、allow_epilogue、variants，可选 effects 与 validation。触发路径来自 rules、triggers、on_enter、micro_scenes.effects、on_capture.effects 或经校验的 AI 请求，而不是按全部结局列表自动推断。

固定文案写在 `variants[变体名].hardcoded_text`，请求使用 `{"trigger_ending": {"id": "drowned", "variant": "capture"}}`；未写 variant 为 `default`。文案先取指定变体，再回退 default，仍无文案则使用 description 或通用 ending_fallback。结局配置 effects 在首次结局进入时执行一次，不能覆盖既有请求。结局先处于 `triggered`，后续完成叙述转为 `concluded`；只有 `allow_epilogue: true` 才进入允许的后日谈。

AI 主动结局必须声明：

```json
{"validation": {"require_ai_request": true, "required": {"flag": "ready"}}}
```

这只是结局字段片段。不存在的结局、没有 require_ai_request 或 required 条件不满足都会拒绝 AI 请求。该 validation 不代替触发器自身条件，也不会自动约束所有显式后端 trigger_ending 路径。

`endings.influence_dimensions.dimensions[维度名]` 可配 default、description、affects、applicable_endings；source 必须是单键 **value_source DSL 对象**，不是旧字符串路径：

```json
{
  "san_remaining": {"default": 50, "source": {"stat": "player.san"}},
  "rounds_used": {"default": 0, "source": {"round": {}}},
  "signal_sent": {"default": false, "source": {"condition": {"flag": "beacon_lit"}}},
  "water_level": {"default": 0, "source": {"tide:water_level": {}}}
}
```

此为 dimensions 片段，tide 维度需要 requires_extensions。内置 source 为 `stat`、`condition`、`const`、`round`。无 source 的维度保留默认或 effects 写入值；有 source 的维度会在同步时重新求值，不要期待 set_dimensions 永久覆盖 source。布尔 default 取来源真值，数值来源类型不匹配时回退 default。

## 存档 schema v2

当前导出的 game_state 包含 `save_schema_version: 2`、module_filename、module_data 快照、player、current_location、round_count、visited_locations、world_state、influence_dimensions、节奏上下文与叙事历史，角色卡存在时也保存。world_state 中包括 flags、clues_found、实体运行时状态/追猎状态、`triggers_fired`、`ext[ns]` 等。

没有版本号或非 v2 的旧存档不能继续，会抛 `IncompatibleSaveError`；WebUI 摘要标记 resumable=false，不应自行填版本号伪装升级。恢复前仍会校验存档里的模组快照及所需扩展，不兼容数据会被拒绝；通过后保留玩家 HP/技能、触发记录与扩展状态，补齐运行时缺省值，不重放新会话 hook。存档格式版本、扩展 version、ENGINE_API_VERSION 不同；v2 也不表示自动包含或沙箱化扩展 Python。

## 两个现有模组玩法参考（含剧透）

### 门缝：modules/default_module.json

起点主卧（master_bedroom），默认 SAN 65、HP 12、手电筒。书房笔记提示先割绳再烧地毯；厨房提供刀具和打火机/易燃物。客厅蓝图被管家位置条件看守，需引开它，或通过艾米莉的调查报告获得线索。

- 首次进入客厅被固定警告挡下，再次进入激活管家；激活后及时离开，沿走廊移动避免同室两回合被抓。
- 艾米莉在次卧，可先隔墙交流建立信任。引诱任务需信任至少 0.4；独立调查/合作逃脱需至少 0.5。独立调查持续五回合，返回后交付报告显现她标出的出口；合作逃脱把管家目标转向她以制造汇合窗口，背弃则走失败分支。
- 仪式路线：获得改造蓝图或报告后由地下室进入仪式现场，携刀具用 `destroy` 割断粗绳，再携打火机和易燃物用 `destroy` 烧符咒地毯。黑洞显现后必须实际进入 `black_pit` 才触发 escaped；破坏仪式本身不直接结局。
- 报告路线可进入 `emily_exit` 触发 emily_escaped；两个逃脱结局允许后日谈。
- 关门挡住管家只是暂避；守门时首次窥视门缝警告，再次窥视触发凝视结局。厨房后门首次警告、再次走到灰色平原触发迷失。SAN 归零按 rules 进入疯狂变体，不能把这些危险入口当作安全捷径。

### 潮汐灯塔：modules/tide_lighthouse.json

依赖 tide >=1.0，起点码头（dock），默认 SAN 50、HP 11、无初始物品，无 NPC 同伴。六回合循环中第 3–5 回合涨潮，地窖重复灌水，雾影从第 3 回合触发器激活；庭院的溺者首次有警告，再次进入才激活。溺者同室一回合即可抓捕，受门阻隔；雾影同室两回合抓捕，不受门阻隔，接触时用潜行/困难检定。

完整获救路径：

1. 码头 → 仓房（store）；`use` 值班簿获得求救频率，`take` 灯油。
2. 仓房 → 塔身（tower），走正常石阶；**不要 use 破梯子**，它会固定扣 4 HP，也不是必须通道。
3. 在塔身 `use` 旋转透镜，写入 lens_aligned。
4. 塔身 → 灯室（beacon），`use` 信号灯。后端同时检查灯油、lens_aligned 与求救频率，成功消耗灯油并写 beacon_lit。
5. rescue_signal 触发器看到条件齐全，产生 rescued（“灯火获救”），允许后日谈。

这条路径需要处理追猎，不是无检定保胜路线。仓房连续取线索/灯油时雾影可能已启动，留意相邻房间位置，必要时在仓房与塔身之间移动并通过潜行检定再完成透镜操作，避免在雾影同室处继续停留。检修平台（maintenance）涨潮显现，但不是出口；地窖没有必需资源，涨潮每回合身在其中扣 2 HP；庭院也不在获救必经路径。HP 归零为 drowned/hp_zero，溺者抓捕为 drowned/capture；SAN 归零为 madness/san_zero，雾影抓捕为 madness/fog。

## 验证

每次变更执行：

```bash
python tools/check_engine.py
```

它先检查锁及文件清单/哈希，失败不加载内核；通过后比较 CATALOG 与内置 impl 签名/schema/doc，再以子进程校验全部模组并运行 smoke。校验使用 `harness.load_package()` 的 AstrBot stub，不调用真实 LLM。缺少依赖扩展、错误引用、未注册能力、参数类型/字段错误均应修复，而不是忽略错误继续加载。

锁缺失时普通检查必须失败，由维护者在最终定版、用户确认后执行 `python tools/check_engine.py --relock`。本轮开发不应自动生成锁，也不能以普通模组需求为理由改变旧 catalog 约定。
