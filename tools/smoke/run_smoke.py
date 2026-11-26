"""冒烟测试：python tools/smoke/run_smoke.py [场景名关键字...]"""
import importlib
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from harness import Game, Report, load_package  # noqa: E402

DOOR = "default_module"
BUTLER = "管家"
SCENARIOS = []


def scenario(name):
    def wrap(fn):
        SCENARIOS.append((name, fn))
        return fn
    return wrap


class SkipScenario(Exception):
    """场景前置条件不满足时跳过，与失败分开统计。"""


def require_module(module_name):
    path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "..", "modules", f"{module_name}.json"
    )
    if not os.path.isfile(path):
        raise SkipScenario(f"模组 {module_name} 不在 modules/ 下（已隔离或未提供）")


def chase(g, entity=BUTLER):
    return g.npc(entity).get("chase_state") or {}


def entity_location(g, entity=BUTLER):
    return g.npc(entity).get("location")


def ending(g):
    return g.sm.get_ending_id(g.sid), g.sm.get_ending_phase(g.sid)


def seed_living_room_warning(g):
    g.grant(flags={"butler_living_room_warning_shown": True})


@scenario("门缝/客厅警告与激活")
def door_warning_and_activation(r: Report):
    g = Game(DOOR)
    r.eq(g.location, "master_bedroom", "起点为主卧")
    g.move("second_floor_hallway")
    g.move("first_floor_hallway")
    result = g.move("living_room")
    r.check(not result.get("narrative_result", {}).get("narrative", "").startswith("你来到了"), "首次进入客厅被警告拦下")
    r.eq(g.location, "first_floor_hallway", "警告后仍停在一楼走廊")
    r.eq(chase(g).get("active"), False, "警告不激活追猎")
    g.move("living_room")
    r.eq(g.location, "living_room", "再次进入客厅成功")
    r.eq(chase(g).get("active"), True, "再次进入激活追猎")
    r.eq(entity_location(g), "living_room", "激活当回合追猎者不移动")
    g.move("first_floor_hallway")
    r.eq(g.dice.rolled, [], "激活后立即离开不需闪避")
    r.eq(entity_location(g), "living_room", "激活后首个回合追猎者仍在原地")
    g.move("second_floor_hallway")
    r.eq(entity_location(g), "first_floor_hallway", "追猎者移到玩家上一回合所在房间")
    g.move("master_bedroom")
    r.eq(entity_location(g), "second_floor_hallway", "追猎者继续跟随")


@scenario("门缝/关门守门与门缝结局")
def door_block_and_peek(r: Report):
    g = Game(DOOR)
    g.teleport("first_floor_hallway")
    seed_living_room_warning(g)
    for loc in ("living_room", "first_floor_hallway", "second_floor_hallway", "master_bedroom"):
        g.move(loc)
    g.act("关上门", verb="close", target_kind="location", target_key="master_bedroom")
    r.eq(chase(g).get("status"), "blocked", "关门后追猎者被挡")
    r.eq(chase(g).get("blocked_at"), "master_bedroom", "守在主卧门口")
    g.turn("从门缝看")
    r.eq(ending(g), (None, None), "第一次窥视只警告")
    g.turn("从门缝看")
    r.eq(ending(g), ("door_peek_gaze", "triggered"), "第二次窥视触发凝视结局")
    g.turn("继续")
    r.eq(g.calls, ["narrative"], "结局阶段只调用文案层")
    r.check(g.sm.is_game_over(g.sid), "结局叙述后游戏结束")


@scenario("门缝/闪避失败被抓")
def door_dodge_fail(r: Report):
    g = Game(DOOR)
    g.teleport("first_floor_hallway")
    seed_living_room_warning(g)
    g.move("living_room")
    g.move("first_floor_hallway")
    result = g.move("living_room", dice=(99,))
    r.eq((result.get("rule_result") or {}).get("skill"), "闪避", "进入追猎者所在房间掷闪避")
    r.eq(g.location, "first_floor_hallway", "闪避失败未能移动")
    r.eq(ending(g)[1], "triggered", "闪避失败触发结局")


@scenario("门缝/同室两回合被抓")
def door_same_room_capture(r: Report):
    g = Game(DOOR)
    g.teleport("first_floor_hallway")
    seed_living_room_warning(g)
    g.move("living_room")
    r.eq(ending(g), (None, None), "同室第一回合未被抓")
    g.act("四处看看")
    r.eq(ending(g)[1], "triggered", "同室第二回合被抓")


@scenario("门缝/仪式与逃脱")
def door_ritual_escape(r: Report):
    g = Game(DOOR)
    g.teleport("basement")
    g.grant(items=["刀具", "打火机和一些易燃物"], clues=["改造蓝图"])
    g.move("ritual_chamber")
    r.eq(g.location, "ritual_chamber", "凭蓝图进入仪式现场")
    g.act("割断粗绳", verb="destroy", target_kind="object", target_key="粗绳")
    g.act("点燃地毯", verb="destroy", target_kind="object", target_key="符咒地毯")
    r.eq(ending(g), (None, None), "破坏仪式不直接结局")
    g.move("black_pit")
    r.eq(ending(g), ("escaped", "triggered"), "进入纯黑地洞逃脱")
    r.eq(g.state["influence_dimensions"].get("escape_success"), True, "结局效果写入逃脱维度")


@scenario("门缝/地点结局")
def door_location_ending(r: Report):
    g = Game(DOOR)
    g.teleport("kitchen")
    g.move("outside")
    r.eq(g.location, "kitchen", "首次推后门只警告")
    g.move("outside")
    r.eq(ending(g), ("getlost", "triggered"), "再次出门迷失")


@scenario("门缝/SAN 归零")
def door_san_zero(r: Report):
    g = Game(DOOR)
    g.act("发呆", rhythm={"world_changes": {"san_delta": -100}})
    r.eq(g.player["san"], 0, "SAN 扣到 0")
    r.eq(ending(g)[1], "triggered", "SAN 归零触发结局")


@scenario("门缝/HP 写回")
def door_hp(r: Report):
    g = Game(DOOR)
    hp = g.player["hp"]
    g.act("撞墙", on_success={"hp_delta": -3})
    r.eq(g.player["hp"], hp - 3, "规则层 hp_delta 写回状态")


@scenario("门缝/存档往返")
def door_save_roundtrip(r: Report):
    g = Game(DOOR)
    g.player["skills"]["侦查"] = 77
    g.player["hp"] = 5
    data = g.sm.export_session(g.sid)
    g.sm.restore_session("restored", data)
    restored = g.sm.get_session("restored")
    r.eq(restored["player"]["hp"], 5, "读档后 HP 保持")
    r.eq(restored["player"]["skills"].get("侦查"), 77, "读档后技能保持")


@scenario("门缝/初始状态来自模组")
def door_initial_state(r: Report):
    g = Game(DOOR)
    defaults = g.sm.get_module_data(g.sid)["player_defaults"]
    r.eq(g.state["current_location"], "master_bedroom", "起点来自 module_info.start_location")
    r.eq((g.player["san"], g.player["hp"]), (defaults["san"], defaults["hp"]), "SAN/HP 来自 player_defaults")
    r.eq(g.player["inventory"], defaults["inventory"], "初始物品来自 player_defaults")
    r.eq(g.state["world_state"]["flags"].get("door_unlocked"), False, "初始 flag 来自 initial_flags")
    g.sm.create_session("carded", DOOR, custom_profile={"name": "卡", "san": 40, "skills": {"侦查": 10}, "inventory": ["怀表"]})
    carded = g.sm.get_session("carded")["player"]
    r.eq((carded["name"], carded["san"], carded["skills"]), ("卡", 40, {"侦查": 10}), "角色卡覆盖默认值")
    r.eq(carded["inventory"], ["怀表"] + defaults["inventory"], "角色卡仍获得模组初始物品")


@scenario("存档/旧存档不可继续")
def old_save_rejected(r: Report):
    load_package()
    sm_mod = importlib.import_module("tcoai.game_state.session_manager")
    g = Game(DOOR)
    data = g.sm.export_session(g.sid)
    data.pop("save_schema_version")
    try:
        g.sm.restore_session("old", data)
        r.check(False, "无版本号的存档被拒绝")
    except sm_mod.IncompatibleSaveError:
        r.check(not g.sm.has_session("old"), "无版本号的存档被拒绝")
    server = importlib.import_module("tcoai.webui.server")
    snapshot = {"web_session": {"game_started": True, "module_index": 0}, "game_state": data}
    summary = server._build_save_summary(snapshot)
    r.eq(summary["save"]["resumable"], False, "存档摘要标记为不可继续")
    snapshot["game_state"] = g.sm.export_session(g.sid)
    r.eq(server._build_save_summary(snapshot)["save"]["resumable"], True, "当前版本存档可继续")


@scenario("门缝/交互条件与隐藏出口")
def door_interaction_conditions(r: Report):
    g = Game(DOOR)
    g.teleport("basement")
    r.check(not g.sm._is_location_visible(g.sid, "ritual_chamber"), "缺少线索时密室不可见")
    g.grant(clues=["改造蓝图"])
    r.check(g.sm._is_location_visible(g.sid, "ritual_chamber"), "获得蓝图后密室可见")
    g.move("ritual_chamber")
    r.check(not g.sm._is_location_visible(g.sid, "black_pit"), "破坏仪式前出口不可见")
    g.act("观察粗绳", target_kind="object", target_key="粗绳")
    r.check(g.last["rule_plan"]["feasibility"]["ok"], "观察不受破坏交互前提限制")
    g.act("割断粗绳", verb="destroy", target_kind="object", target_key="粗绳", object_context={"name": "粗绳"})
    r.check(not g.last["rule_plan"]["feasibility"]["ok"], "AI 省略物品条件也不能绕过模组限制")
    r.check(not g.flags.get("粗绳已切断"), "没有刀具不能切绳")
    g.grant(items=["刀具", "打火机和一些易燃物"])
    g.act("点燃地毯", verb="destroy", target_kind="object", target_key="符咒地毯")
    r.check(not g.flags.get("ritual_destroyed"), "未切绳不能烧毁地毯")
    g.act("割断粗绳", verb="destroy", target_kind="object", target_key="粗绳")
    r.check(g.flags.get("粗绳已切断"), "刀具允许切绳")
    g.act("点燃地毯", verb="destroy", target_kind="object", target_key="符咒地毯")
    r.check(g.sm._is_location_visible(g.sid, "black_pit"), "交互效果显现出口")
    r.eq(ending(g), (None, None), "出口显现不触发结局")


@scenario("门缝/自伤微场景独立警告")
def door_micro_scene_warning(r: Report):
    g = Game(DOOR)
    g.teleport("kitchen")
    r.check("kitchen_suicide" not in g.sm.get_available_micro_scenes(g.sid), "没有刀具时微场景隐藏")
    g.grant(items=["刀具"], flags={"outside_lost_warning_shown": True})
    first = g.sm.enter_micro_scene(g.sid, "kitchen_suicide")
    r.check(first.get("warning_only"), "后门警告不会跳过自伤警告")
    r.check(g.flags.get("kitchen_suicide_warned"), "使用独立警告 flag")
    r.eq(ending(g), (None, None), "首次进入只警告")
    second = g.sm.enter_micro_scene(g.sid, "kitchen_suicide")
    r.check(second.get("ending_triggered"), "再次进入执行微场景效果")
    r.eq(ending(g), ("amnesia", "triggered"), "微场景按模组声明触发结局")


# ---------------- 引擎层（不依赖具体模组） ----------------


def _generic_game():
    g = Game(DOOR)
    g.state["module_data"] = {
        "module_info": {"name": "引擎测试", "start_location": "a"},
        "locations": {
            "a": {"name": "甲", "exits": ["b"]},
            "b": {"name": "乙", "exits": ["a"]},
        },
        "npcs": {}, "threat_entities": {}, "objects": {},
        "endings": {"ending_conditions": {
            "first": {"variants": {"default": {"hardcoded_text": "第一个结局"}, "special": {"hardcoded_text": "指定变体"}}},
            "second": {"variants": {"default": {"hardcoded_text": "第二个结局"}}},
        }},
    }
    g.state["current_location"] = "a"
    g.state["visited_locations"] = ["a"]
    g.state["world_state"]["npcs"] = {}
    g.state["world_state"]["flags"] = {}
    return g


@scenario("引擎/触发器顺序与单次执行")
def engine_turn_triggers(r: Report):
    g = _generic_game()
    g.state["module_data"]["triggers"] = [
        {"id": "early", "once": True, "when": {"flag": "late"}, "effects": {"set_flags": {"early": True}}},
        {"id": "late", "once": True, "when": True, "effects": {"set_flags": {"late": True}, "hp_delta": -1}},
    ]
    hp = g.player["hp"]
    g.act("观察")
    r.check(g.flags.get("late") and not g.flags.get("early"), "按声明顺序扫描且不迭代")
    r.eq(g.player["hp"], hp - 1, "触发器执行效果")
    g.act("继续观察")
    r.check(g.flags.get("early"), "前序触发器下回合才响应后序 flag")
    r.eq(g.player["hp"], hp - 1, "once 触发器不重复扣血")
    saved = g.sm.export_session(g.sid)
    g.sm.restore_session("trigger-restored", saved)
    r.eq(g.sm.get_session("trigger-restored")["world_state"]["triggers_fired"], ["late", "early"], "单次触发记录随存档保存")


@scenario("引擎/结局优先级与变体")
def engine_ending_priority(r: Report):
    g = _generic_game()
    module = g.state["module_data"]
    module["rules"] = {"on_hp_zero": {"ending": "first", "variant": "special"}}
    module["triggers"] = [{"id": "later", "when": True, "effects": {"trigger_ending": {"id": "second"}}}]
    g.act("受伤", on_success={"hp_delta": -100})
    r.eq(ending(g), ("first", "triggered"), "HP 归零优先于触发器")
    r.eq(g.narrative, "指定变体", "读取声明的结局变体")
    r.check("later" not in g.state["world_state"].get("triggers_fired", []), "结局后跳过后续来源")
    r.eq(g.sm.trigger_ending(g.sid, "second"), "", "已触发结局不能被覆盖")
    r.eq(ending(g)[0], "first", "先到先得")

    g = _generic_game()
    g.state["module_data"]["rules"] = {"on_san_zero": {"effects": {"trigger_ending": {"id": "second"}}}}
    g.act("失去理智", on_success={"san_delta": -100})
    r.eq(ending(g)[0], "second", "归零规则支持纯 effects 结局")

    g = _generic_game()
    g.state["module_data"]["triggers"] = [
        {"id": "first", "when": True, "effects": {"trigger_ending": {"id": "first"}}},
        {"id": "second", "when": True, "effects": {"trigger_ending": {"id": "second"}}},
    ]
    g.act("观察")
    r.eq(ending(g)[0], "first", "触发器结局按声明顺序取第一个")
    r.eq(g.narrative, "第一个结局", "触发器结局直接输出固定文本")


@scenario("引擎/纯移动回合触发器")
def engine_move_trigger(r: Report):
    g = _generic_game()
    g.state["module_data"]["triggers"] = [{
        "id": "arrival", "when": {"at_location": "b"},
        "effects": {"trigger_ending": {"id": "first"}},
    }]
    g.move("b")
    r.eq(g.location, "b", "纯移动成功")
    r.eq(ending(g)[0], "first", "纯移动也结算触发器")
    r.eq(g.narrative, "第一个结局", "纯移动不以到场文本覆盖结局文本")
    r.eq(g.calls, [], "纯移动触发结局不需要 LLM")


@scenario("引擎/地点与微场景结算顺序")
def engine_entry_priority(r: Report):
    g = _generic_game()
    module = g.state["module_data"]
    module["rules"] = {"on_hp_zero": {"ending": "first"}}
    module["locations"]["b"]["on_enter"] = {"effects": {"trigger_ending": {"id": "second"}}}
    g.player["hp"] = 0
    g.move("b")
    r.eq(ending(g)[0], "first", "归零规则优先于地点结局")

    g = _generic_game()
    module = g.state["module_data"]
    module["triggers"] = [{"id": "win", "when": True, "effects": {"trigger_ending": {"id": "first"}}}]
    module["micro_scenes"] = {"peek": {
        "parent_location": "a", "when": True,
        "effects": {"set_flags": {"peeked": True}, "trigger_ending": {"id": "second"}},
    }}
    g.sm.enter_micro_scene(g.sid, "peek")
    r.eq(ending(g)[0], "first", "触发器优先于微场景结局")
    r.check(not g.flags.get("peeked"), "结局后不再执行微场景效果")

    g = _generic_game()
    module = g.state["module_data"]
    module["locations"]["b"]["on_enter"] = {"effects": {"hp_delta": -1, "note": "到场事实"}}
    hp = g.player["hp"]
    g.move("b")
    r.eq(g.player["hp"], hp - 1, "实际进入地点执行效果")
    g.act("观察")
    r.eq(g.player["hp"], hp - 1, "普通行动不重复执行到场效果")
    g.move("a")
    g.move("b")
    r.eq(g.player["hp"], hp - 2, "再次实际进入会再次执行到场效果")

    g = _generic_game()
    g.state["module_data"]["micro_scenes"] = {"peek": {
        "parent_location": "a", "when": True, "description": "近处观察",
        "first_entry_blocked": {"flag": "warned", "text": "先警告"},
        "effects": {"note": "观察事实", "hp_delta": -1},
    }}
    hp, rounds = g.player["hp"], g.state["round_count"]
    first = g.sm.enter_micro_scene(g.sid, "peek")
    r.check(first.get("warning_only"), "首次微场景警告不执行效果")
    r.eq((g.player["hp"], g.state["round_count"]), (hp, rounds), "警告不扣血也不推进回合")
    second = g.sm.enter_micro_scene(g.sid, "peek")
    r.eq(second["message"], "近处观察 观察事实", "微场景效果事实返回给玩家")
    r.eq((g.player["hp"], g.state["round_count"]), (hp - 1, rounds + 1), "进入微场景执行效果且推进回合")


@scenario("引擎/效果合并与 AI 边界")
def engine_effect_merge(r: Report):
    g = _generic_game()
    changes = g.plugin._merge_world_changes(
        {"effects": {"hp_delta": -1}},
        {"effects": [{"hp_delta": -2}, {"hp_delta": -1}]},
    )
    r.eq(changes["effects"], [{"hp_delta": -1}, {"hp_delta": -2}, {"hp_delta": -1}], "合并保留同名效果及执行顺序")
    hp = g.player["hp"]
    g.sm.update_state(g.sid, {"world_changes": changes})
    r.eq(g.player["hp"], hp - 4, "重复效果各执行一次")
    g.act("观察", rhythm={"world_changes": {"effects": {"trigger_ending": {"id": "first"}}}})
    r.eq(ending(g), (None, None), "AI 软变化不能直接执行模组效果")


@scenario("引擎/AI 结局请求校验")
def engine_ending_requests(r: Report):
    g = _generic_game()
    g.state["module_data"]["endings"]["ending_conditions"]["second"]["validation"] = {
        "require_ai_request": True, "required": {"flag": "ready"},
    }
    request = {"ending_request": {"requested": True, "ending_id": "second"}}
    g.act("观察", rhythm=request)
    r.eq(ending(g), (None, None), "缺少条件拒绝 AI 结局请求")
    r.eq(g.last["rhythm_result"]["ending_request_result"]["validation_errors"], ["required_condition_not_met"], "拒绝原因可检查")
    g.grant(flags={"ready": True})
    g.act("观察", rhythm=request)
    r.eq(ending(g)[0], "second", "条件成立允许 AI 请求")
    r.eq(g.narrative, "第二个结局", "AI 请求输出配置的结局文本")


def _engine_modules():
    load_package()
    import importlib

    return (
        importlib.import_module("tcoai.game_state.registry"),
        importlib.import_module("tcoai.game_state.module_loader"),
    )


def _write_extension(root, ns, body, api_version=1, provides=None, version="1.0.0"):
    import json

    ext_dir = os.path.join(root, ns)
    os.makedirs(ext_dir, exist_ok=True)
    manifest = {"ns": ns, "version": version, "api_version": api_version, "description": "smoke"}
    if provides is not None:
        manifest["provides"] = provides
    with open(os.path.join(ext_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f)
    with open(os.path.join(ext_dir, "__init__.py"), "w", encoding="utf-8") as f:
        f.write(body)


def _ext_error(engine, ns):
    for err in engine.extension_errors:
        if err["extension"] == ns:
            return err["error"]
    return ""


@scenario("引擎/注册表防护")
def engine_registry_guards(r: Report):
    import tempfile

    registry, _ = _engine_modules()
    root = tempfile.mkdtemp(prefix="tcoai_ext_")
    _write_extension(root, "good", """
def register(api):
    api.register_condition("good:always", lambda args, ctx: True)
    api.register_effect("good:count", _count, "int")
    api.register_condition("good:peek_raw", lambda args, ctx: bool(ctx.raw_state))
    api.register_value_source("good:double", lambda args, ctx: ctx.round * 2)
    api.on("round_end", "good:tick", lambda payload, ctx: ctx.ext_state.__setitem__("ticks", ctx.ext_state.get("ticks", 0) + 1))

def _count(args, ctx):
    ctx.ext_state["n"] = ctx.ext_state.get("n", 0) + int(args)
    ctx.note("good counted")
""", provides={"condition": ["good:always", "good:peek_raw"], "effect": ["good:count"],
               "value_source": ["good:double"], "hook": ["good:tick"]})
    _write_extension(root, "noprefix", """
def register(api):
    api.register_condition("noprefix:ok", lambda a, c: True)
    api.register_condition("high_tide", lambda a, c: True)
""")
    _write_extension(root, "squat", """
def register(api):
    api.register_condition("good:always", lambda a, c: False)
""")
    _write_extension(root, "dup", """
def register(api):
    api.register_condition("dup:x", lambda a, c: True)
    api.register_condition("dup:x", lambda a, c: False)
""")
    _write_extension(root, "oldapi", "def register(api):\n    pass\n", api_version=0)
    _write_extension(root, "liar", """
def register(api):
    api.register_condition("liar:a", lambda a, c: True)
""", provides={"condition": ["liar:a", "liar:b"]})
    _write_extension(root, "badhook", """
def register(api):
    api.on("whenever", "badhook:x", lambda p, c: None)
""")

    engine = registry.build_engine(root)
    r.check("good" in engine.extensions, "合法扩展加载成功")
    r.check(engine.registry("condition").has("good:always"), "扩展条件已注册")
    r.check("必须形如" in _ext_error(engine, "noprefix"), "不带前缀的名称被拒绝")
    r.check(not engine.registry("condition").has("noprefix:ok"), "失败扩展的其余注册整体回滚")
    r.check("必须形如" in _ext_error(engine, "squat"), "不能占用其他扩展的命名空间")
    r.check("重复注册" in _ext_error(engine, "dup"), "同名重复注册被拒绝")
    r.check("api_version" in _ext_error(engine, "oldapi"), "api_version 不符被拒绝")
    r.check("provides" in _ext_error(engine, "liar"), "provides 与实际注册不一致被拒绝")
    r.check("未知事件" in _ext_error(engine, "badhook"), "订阅未知事件被拒绝")
    r.check(engine.frozen, "加载完成后冻结")

    try:
        engine.registry("condition").add(registry.Entry("condition", "late", lambda a, c: True, None))
        r.check(False, "冻结后注册被拒绝")
    except registry.RegistryError:
        r.check(True, "冻结后注册被拒绝")

    from importlib import import_module

    builtin = import_module("tcoai.game_state.builtin")
    fresh = registry.Engine()
    fresh.register_builtins(builtin.register_all)
    try:
        fresh.register_builtins(builtin.register_all)
        r.check(False, "内置名称不能重复注册")
    except registry.RegistryError:
        r.check(True, "内置名称不能重复注册")
    r.check(not fresh.registry("condition").names().count("flag") > 1, "重复注册失败后内置表未被污染")

    state = {"round_count": 3, "world_state": {"flags": {}}, "player": {"inventory": []}}
    r.check(engine.evaluate({"good:always": {}}, state), "扩展条件可求值")
    try:
        engine.evaluate({"good:peek_raw": {}}, state)
        r.check(False, "扩展无法访问 raw_state")
    except registry.RegistryError:
        r.check(True, "扩展无法访问 raw_state")
    result = engine.apply_effects(state, {"good:count": 2, "set_flags": {"x": True}})
    engine.apply_effects(state, [{"good:count": 1}])
    r.eq(state["world_state"]["ext"]["good"]["n"], 3, "扩展 ext_state 写入 world_state.ext.<ns>")
    r.eq(result.notes, ["good counted"], "ctx.note 汇总到结算结果")
    r.eq(state["world_state"]["flags"].get("x"), True, "内置效果与扩展效果混用")
    r.eq(engine.value({"good:double": {}}, state), 6, "扩展数值来源")
    engine.emit("round_end", state)
    r.eq(state["world_state"]["ext"]["good"].get("ticks"), 1, "生命周期钩子执行")
    try:
        engine.apply_effects(state, {"nope": 1})
        r.check(False, "未注册效果报错")
    except registry.RegistryError:
        r.check(True, "未注册效果报错")


@scenario("引擎/条件 DSL")
def engine_conditions(r: Report):
    registry, _ = _engine_modules()
    engine = registry.get_default_engine()
    state = {
        "round_count": 5,
        "current_location": "hall",
        "visited_locations": ["dock", "hall"],
        "player": {"hp": 7, "inventory": ["灯"]},
        "world_state": {
            "flags": {"door_open": True, "mode": "night"},
            "clues_found": ["日记"],
            "npcs": {
                "甲": {"location": "hall", "trust_level": 0.6},
                "影": {"location": "cellar", "chase_state": {"active": True, "status": "pursuing"}},
            },
        },
    }
    ev = lambda c: engine.evaluate(c, state)  # noqa: E731
    r.check(ev("灯") and ev("日记") and ev("door_open") and not ev("钥匙"), "字符串简写 = token")
    r.check(ev(["灯", "日记"]) and not ev(["灯", "钥匙"]), "列表简写 = all")
    r.check(ev({"any": ["钥匙", "灯"]}) and not ev({"any": []}), "any")
    r.check(ev({"not": "钥匙"}) and ev(None) and not ev(False), "not / 恒真 / 恒假")
    r.check(ev({"flag": {"name": "mode", "value": "night"}}) and not ev({"flag": "missing"}), "flag")
    r.check(ev({"at_location": ["dock", "hall"]}) and not ev({"at_location": "dock"}), "at_location")
    r.check(ev({"visited": "dock"}) and not ev({"visited": "cellar"}), "visited")
    r.check(ev({"round_gte": 5}) and not ev({"round_gte": 6}), "round_gte")
    r.check(ev({"stat": {"path": "player.hp", "op": "<", "value": 8}}), "stat 比较")
    r.check(ev({"stat": {"source": {"tide:water_level": {}}, "op": "==", "value": 2}}), "stat可比较扩展数值来源")
    r.check(ev({"npc": {"id": "甲", "field": "trust_level", "op": ">=", "value": 0.5}}), "npc 字段比较")
    r.check(ev({"npc_with_player": "甲"}) and not ev({"npc_with_player": "影"}), "npc_with_player")
    r.check(ev({"entity_state": {"entity": "影", "status": ["pursuing", "blocked"], "location": "cellar"}}), "entity_state")
    r.check(ev({"entity_active": "影"}) and not ev({"entity_active": "甲"}), "entity_active")
    r.check(ev({"has_item": "灯", "has_clue": "日记"}) and not ev({"has_item": "灯", "has_clue": "钥匙"}), "多键对象 = all")


@scenario("引擎/模组引用校验")
def engine_module_validation(r: Report):
    registry, loader = _engine_modules()
    engine = registry.get_default_engine()
    module = {
        "module_info": {"name": "坏模组", "start_location": "a"},
        "requires_extensions": {"ghost": ">=1.0"},
        "locations": {"a": {"name": "甲", "exits": ["b"]}, "b": {"name": "乙", "exits": ["a"]}},
        "triggers": [
            {"id": "t1", "when": {"mystery": {}}, "effects": {"set_flags": {"x": True}}},
            {"id": "t1", "when": {"at_location": "nowhere"}, "effects": {"trigger_ending": "no_such"}},
            {"id": "t3", "when": {"flag": {"name": "x", "colour": 1}}, "effects": {"hp_delta": "lots"}},
            {"id": "t4", "when": {"ghost:high_tide": {}}, "effects": {}},
        ],
        "tide:schedule": {},
    }
    issues = loader.validate_module(module, engine)
    text = "\n".join(str(i) for i in loader.errors_of(issues))
    expect = [
        ("requires_extensions.ghost", "缺少扩展"),
        ("triggers[0].when.mystery", "未注册的 condition"),
        ("triggers[1].id", "重复"),
        ("triggers[1].when.at_location.location", "不存在的地点"),
        ("triggers[1].effects.trigger_ending.id", "不存在的结局"),
        ("triggers[2].when.flag.colour", "未知参数"),
        ("triggers[2].effects.hp_delta", "类型应为 int"),
        ("triggers[3].when.ghost:high_tide", "未注册的 condition"),
        ("tide:schedule", "没有扩展注册该字段"),
    ]
    for path, message in expect:
        r.check(any(path in line and message in line for line in text.splitlines()), f"报出 {path}：{message}")


@scenario("引擎/旧字段与效果引用校验")
def engine_legacy_validation(r: Report):
    _, loader = _engine_modules()
    g = _generic_game()
    module = g.state["module_data"]
    module["escape_conditions"] = {}
    module["locations"]["a"].update({"hidden": True, "on_enter": {"effects": {"trigger_ending": {"id": "missing"}}}})
    module["objects"] = {"物品": {"location": "a", "requires": [], "interactions": {"use": {"effects": {"mystery": {}}}}}}
    module["micro_scenes"] = {"peek": {"parent_location": "a", "first_enter_text": "旧警告", "effects": {"trigger_ending": {"id": "missing"}}}}
    module["endings"]["ending_conditions"]["first"]["hardcoded_text"] = "旧文本"
    paths = [issue.path for issue in loader.errors_of(loader.validate_module(module, g.sm.engine))]
    for path in [
        "escape_conditions", "locations.a.hidden", "locations.a.on_enter.effects.trigger_ending.id",
        "objects.物品.requires", "objects.物品.interactions.use.effects.mystery",
        "micro_scenes.peek.first_enter_text", "micro_scenes.peek.effects.trigger_ending.id",
        "endings.ending_conditions.first.hardcoded_text",
    ]:
        r.check(path in paths, f"错误精确定位 {path}")


def _dual_game():
    import copy

    g = _generic_game()
    config = {
        "behavior": "hunter", "activation": {}, "first_move_delay": 1,
        "capture_after_rounds": 99, "door_blocks": True,
        "dodge": {"skill": "闪避", "difficulty": "普通"},
        "on_capture": {"effects": {"trigger_ending": {"id": "first"}}},
    }
    second = copy.deepcopy(config)
    second.update({"door_blocks": False, "dodge": {"skill": "潜行", "difficulty": "困难"}})
    second["on_capture"] = {"effects": {"trigger_ending": {"id": "second"}}}
    g.state["module_data"]["threat_entities"] = {
        "alpha": {"position": {"initial_location": "b"}, "pursuit": config},
        "beta": {"position": {"initial_location": "b"}, "pursuit": second},
    }
    g.sm._ensure_runtime_defaults(g.state)
    g.sm.update_state(g.sid, {"world_changes": {"effects": [
        {"pursuit": {"entity": "alpha", "action": "activate"}},
        {"pursuit": {"entity": "beta", "action": "activate"}},
    ]}})
    return g


@scenario("追猎/双实体闪避与抓捕优先级")
def pursuit_multiple_dodges(r: Report):
    g = _dual_game()
    r.check(g.sm.is_pursuit_active(g.sid) and g.sm.is_pursuit_active(g.sid, "beta"), "可查询全部或指定实体激活状态")
    contexts = g.sm.get_pursuit_contexts(g.sid)
    r.eq(set(contexts), {"alpha", "beta"}, "上下文包含两个独立追猎者")
    result = g.move("b", dice=(5, 99))
    r.eq(g.dice.rolled, [5, 99], "接触两个追猎者分别掷骰")
    r.eq(result["rule_result"]["skill"], "潜行", "第二实体使用声明的潜行技能")
    r.eq(result["rule_result"]["difficulty"], "困难", "第二实体使用声明的困难难度")
    r.eq(ending(g)[0], "second", "任一失败由对应实体执行抓捕效果")

    g = _dual_game()
    g.state["module_data"]["rules"] = {"on_hp_zero": {"ending": "second"}}
    g.state["module_data"]["threat_entities"]["alpha"]["pursuit"]["capture_after_rounds"] = 1
    g.npc("alpha")["location"] = "a"
    g.player["hp"] = 0
    g.act("观察")
    r.eq(ending(g)[0], "first", "追猎抓捕优先于HP归零")


@scenario("追猎/门阻隔并集与逐格移动")
def pursuit_multiple_doors(r: Report):
    g = _dual_game()
    module = g.state["module_data"]
    module["locations"]["a"]["has_door"] = True
    g.act("关门", verb="close", target_kind="location", target_key="a")
    r.eq(chase(g, "alpha")["status"], "blocked", "支持门阻隔的实体被拦下")
    r.check(chase(g, "beta")["status"] != "blocked", "不支持门阻隔的实体不被门拦下")
    r.check(("a", "b") in g.sm._get_locked_exits(g.sid), "守门边进入寻路排除集")
    r.eq(g.sm.get_map_data(g.sid)["danger_locations"], ["a"], "同地点危险标记去重")

    g = _dual_game()
    module = g.state["module_data"]
    module["locations"]["c"] = {"name": "丙", "exits": ["b"]}
    module["locations"]["b"]["exits"].append("c")
    g.state["visited_locations"].append("c")
    r.check("c" not in g.sm._get_available_moves(g.sid), "任一实体激活都只能逐格移动")
    g.npc("alpha")["chase_state"].update({"status": "blocked", "blocked_at": "a"})
    g.npc("beta")["chase_state"].update({"status": "blocked", "blocked_at": "c"})
    edges = g.sm._get_locked_exits(g.sid)
    r.check({("a", "b"), ("b", "a"), ("b", "c"), ("c", "b")} <= edges, "寻路排除所有守门边的并集")


@scenario("追猎/非终局抓捕与协作目标")
def pursuit_nonterminal_capture(r: Report):
    g = _dual_game()
    configs = g.state["module_data"]["threat_entities"]
    configs["alpha"]["pursuit"].update({"capture_after_rounds": 1, "on_capture": {"effects": {"hp_delta": -1, "note": "第一实体造成伤害"}}})
    configs["beta"]["pursuit"]["capture_after_rounds"] = 1
    hp = g.player["hp"]
    g.act("停留")
    r.eq(g.player["hp"], hp - 1, "非终局抓捕执行扣血")
    r.eq(ending(g)[0], "second", "非终局抓捕后第二实体仍推进并抓捕")
    r.check("第一实体造成伤害" in g.last["rhythm_result"]["effect_notes"], "抓捕事实只结算一次并送入叙事")

    g = _dual_game()
    r.eq(g.sm._task_target_entities(g.state, {}), ["alpha", "beta"], "协作未指定目标时选择全部激活实体")
    r.eq(g.sm._task_target_entities(g.state, {"target_entity": "beta"}), ["beta"], "协作指定目标不影响其他实体")
    g.state["module_data"]["threat_entities"]["alpha"]["pursuit"]["capture_after_rounds"] = 1
    before = dict(chase(g, "beta"))
    g.act("停留")
    r.eq(ending(g)[0], "first", "首个实体的结局优先")
    r.eq(chase(g, "beta"), before, "进入结局后不再推进后续实体")


@scenario("引擎/真实生命周期效果消费")
def engine_runtime_hooks(r: Report):
    registry, _ = _engine_modules()
    from importlib import import_module
    engine = registry.Engine()
    engine.register_builtins(import_module("tcoai.game_state.builtin").register_all)
    events = []

    def hook(event):
        def run(payload, ctx):
            events.append(event)
            ctx.note(f"生命周期事实:{event}")
            ctx.apply({"set_flags": {event: True}})
        return run

    def register(api):
        for event in registry.HOOK_EVENTS:
            api.on(event, f"smoke_{event}", hook(event))
        api.on("round_end", "smoke_round_damage", lambda payload, ctx: ctx.apply({"hp_delta": -1}))

    engine.register_builtins(register)
    engine.freeze()
    g = _generic_game()
    g.sm.engine = engine
    g.sm.pursuit = import_module("tcoai.game_state.pursuit").PursuitEngine(engine)
    g.sm.create_session("hooks-created")
    created = g.sm.get_session("hooks-created")
    r.check(created["world_state"]["flags"]["session_created"], "创建会话实际触发钩子效果")
    r.eq(created["effect_notes"], ["生命周期事实:session_created"], "创建钩子事实被消费")
    hp = g.player["hp"]
    g.move("b")
    r.eq(events[-3:], ["after_move", "after_state_update", "round_end"], "真实移动按生命周期顺序触发")
    r.eq(g.player["hp"], hp - 1, "回合结束钩子真实扣血且仅一次")
    r.check("生命周期事实:after_move" in g.last["rhythm_result"]["effect_notes"], "移动钩子事实进入回合结果")
    r.check("生命周期事实:after_move" in g.prompts["narrative"], "钩子客观事实进入文案提示")
    g.sm.trigger_ending(g.sid, "first")
    r.eq(events.count("before_ending"), 1, "进入结局前钩子仅执行一次")
    g.sm.trigger_ending(g.sid, "second")
    r.eq(events.count("before_ending"), 1, "已有结局不重复执行钩子")


@scenario("引擎/严格模组加载")
def engine_strict_loading(r: Report):
    import copy
    import json
    from unittest.mock import mock_open, patch
    _, loader = _engine_modules()
    g = _generic_game()
    bad = copy.deepcopy(g.state["module_data"])
    bad["requires_extensions"] = {"ghost": ">=1.0"}
    with patch("builtins.open", mock_open(read_data=json.dumps(bad))):
        try:
            g.sm._load_module("broken")
            r.check(False, "缺失扩展使实际加载失败")
        except loader.ModuleValidationError as exc:
            r.check("requires_extensions.ghost" in str(exc), "缺失扩展使实际加载失败并报路径")
    saved = g.sm.export_session(g.sid)
    saved["module_data"]["locations"]["a"]["exits"] = ["missing"]
    try:
        g.sm.restore_session("broken-save", saved)
        r.check(False, "当前版本存档也不能包含无效模组")
    except loader.ModuleValidationError:
        r.check(True, "当前版本存档也不能包含无效模组")
    bad = copy.deepcopy(g.state["module_data"])
    bad["requires_extensions"] = {"tide": ">=999.0"}
    issues = loader.errors_of(loader.validate_module(bad, g.sm.engine))
    r.check(any(i.path == "requires_extensions.tide" and "不满足" in i.message for i in issues), "扩展版本约束不满足时被拒绝")


@scenario("引擎/错误字段类型的路径诊断")
def malformed_field_types(r: Report):
    import copy
    g = Game(DOOR)
    loader = importlib.import_module("tcoai.game_state.module_loader")
    bad = copy.deepcopy(g.state["module_data"])
    bad["rules"]["on_san_zero"]["ending"] = ["insane"]
    bad["triggers"] = [{"id": ["invalid"]}]
    bad["triggers"].append({"id": "bad_action", "effects": {"pursuit": {"entity": "管家", "action": ["activate"]}}})
    bad["threat_entities"]["管家"]["pursuit"]["dodge"]["difficulty"] = ["困难"]
    bad["preset_tasks"] = {"bad_target": {"target_entity": ["管家"]}}
    paths = {issue.path for issue in loader.errors_of(loader.validate_module(bad, g.sm.engine))}
    for path in (
        "rules.on_san_zero.ending", "triggers[0].id",
        f"triggers[{len(bad['triggers']) - 1}].effects.pursuit.action",
        "threat_entities.管家.pursuit.dodge.difficulty", "preset_tasks.bad_target.target_entity",
    ):
        r.check(path in paths, f"错误类型返回路径 {path}，不抛 TypeError")


@scenario("存档/损坏状态拒绝且不覆盖会话")
def malformed_save_state(r: Report):
    import copy
    g = Game(DOOR)
    sm_module = importlib.import_module("tcoai.game_state.session_manager")
    original = g.state
    for path in ("player", "world_state", "influence_dimensions", "world_state.flags", "world_state.npcs", "world_state.ext"):
        saved = copy.deepcopy(g.sm.export_session(g.sid))
        parent = saved
        keys = path.split(".")
        for key in keys[:-1]:
            parent = parent[key]
        parent[keys[-1]] = []
        try:
            g.sm.restore_session(g.sid, saved)
        except sm_module.IncompatibleSaveError as exc:
            r.check(path in str(exc) and g.state is original, f"拒绝损坏的 {path} 并保留原会话")
        else:
            r.check(False, f"拒绝损坏的 {path} 并保留原会话")


@scenario("WebUI/读档错误返回JSON原因")
def web_restore_errors(r: Report):
    import asyncio
    import copy
    from unittest.mock import Mock, patch
    g = Game(DOOR)
    server = importlib.import_module("tcoai.webui.server")

    async def resume(saved):
        store = Mock()
        store.load.return_value = {"web_session": {"game_started": True, "module_index": 1, "session_id": "restored-web"}, "game_state": saved}
        with patch.object(server, "JsonSaveStore", return_value=store):
            app = server.create_trpg_app(g.plugin)
        client = app.test_client()
        client.set_cookie("localhost", "trpg_session", "restore-test")
        response = await client.post("/trpg/api/resume")
        return response.status_code, await response.get_json()

    for mode, expected in (("state", "world_state"), ("dependency", "requires_extensions.ghost")):
        saved = copy.deepcopy(g.sm.export_session(g.sid))
        if mode == "state":
            saved["world_state"] = []
        else:
            saved["module_data"].setdefault("requires_extensions", {})["ghost"] = ">=1.0"
        status, payload = asyncio.run(resume(saved))
        r.eq(status, 409, f"{mode} 读档错误返回409")
        r.check(expected in payload.get("error", ""), f"{mode} 读档错误返回JSON路径原因")
        r.check(not g.sm.has_session("restored-web"), f"{mode} 读档失败不留下坏会话")
    status, payload = asyncio.run(resume(g.sm.export_session(g.sid)))
    r.eq(status, 200, "有效存档仍可从WebUI恢复")
    r.eq(payload["game_state"]["player"]["hp"], 12, "WebUI恢复保持玩家HP")


@scenario("潮汐灯塔/扩展与初始状态")
def tide_initial_and_effects(r: Report):
    require_module("tide_lighthouse")
    g = Game("tide_lighthouse")
    r.eq((g.location, g.player["san"], g.player["hp"]), ("dock", 50, 11), "灯塔起点与数值独立于默认模组")
    r.eq(g.player["inventory"], [], "没有默认物品")
    r.eq(g.sm.get_ending_context(g.sid)["companions"], [], "无同伴模组可正常构建结局上下文")
    g.move("store")
    g.act("使用破梯子", verb="use", target_kind="object", target_key="破梯子")
    r.eq(g.player["hp"], 7, "声明的hp_delta交互扣血")
    r.check("梯子断裂" in g.prompts["narrative"], "模组效果的客观事实进入文案提示")
    g.act("观察")
    r.check(g.sm.is_pursuit_active(g.sid, "雾影"), "触发器效果激活第二追猎者")
    r.check(g.sm._is_location_visible(g.sid, "maintenance"), "扩展条件按潮汐显现隐藏地点")
    r.eq(g.state["influence_dimensions"]["water_level"], 2, "扩展数值来源写入影响维度")
    r.eq(g.state["world_state"]["ext"]["tide"]["flooded_locations"], ["cellar"], "自定义效果写入独立ext_state")
    saved = g.sm.export_session(g.sid)
    g.sm.restore_session("tide-restored", saved)
    r.eq(g.sm.get_session("tide-restored")["world_state"]["ext"]["tide"], g.state["world_state"]["ext"]["tide"], "扩展状态随存档往返")
    r.eq(set(g.sm.get_map_data(g.sid)["danger_locations"]), {"yard", "cellar"}, "地图支持多个危险地点")
    g.sm.engine.apply_effects(g.state, {"tide:flood": {"location": "store", "damage": -3}})
    r.eq(g.player["hp"], 4, "淹没伤害按绝对值扣血，不因负数回血")
    g.sm.engine.apply_effects(g.state, {"tide:flood": {"location": "cellar", "damage": 3}})
    r.eq(g.player["hp"], 4, "玩家不在淹没地点时不扣血")


@scenario("潮汐灯塔/获救与归零结局")
def tide_endings(r: Report):
    require_module("tide_lighthouse")
    g = Game("tide_lighthouse")
    g.grant(items=["灯油"], clues=["求救频率"], flags={"lens_aligned": True})
    g.teleport("beacon")
    g.act("点亮信号灯", verb="use", target_kind="object", target_key="信号灯")
    r.eq(ending(g)[0], "rescued", "声明的触发器产生灯塔获救结局")
    r.eq(g.sm.get_ending_display(g.sid)["display_name"], "灯火获救", "结局名从模组下发")

    g = Game("tide_lighthouse")
    g.act("受伤", on_success={"hp_delta": -100})
    r.eq(ending(g)[0], "drowned", "灯塔HP归零结局来自规则")
    r.eq(g.flags["ending_variant"], "hp_zero", "HP归零使用指定变体")
    g = Game("tide_lighthouse")
    g.act("惊恐", on_success={"san_delta": -100})
    r.eq(ending(g)[0], "madness", "灯塔SAN归零结局来自规则")


@scenario("潮汐灯塔/完整获救路线与AI扩展上下文")
def tide_full_route(r: Report):
    require_module("tide_lighthouse")
    g = Game("tide_lighthouse")
    g.move("store")
    g.act("阅读值班簿", verb="use", target_kind="object", target_key="值班簿")
    g.act("拿取灯油", verb="take", target_kind="object", target_key="灯油")
    r.check("求救频率" in g.state["world_state"]["clues_found"] and "灯油" in g.player["inventory"], "实际调查取得求救频率和灯油")
    g.move("tower")
    g.act("校准透镜", verb="use", target_kind="object", target_key="旋转透镜")
    for layer in ("rule", "rhythm", "narrative"):
        prompt = g.prompts[layer]
        r.check('extensions' in prompt and '"tide"' in prompt and '"weather"' in prompt, f"{layer}提示包含命名空间扩展上下文")
    compact = g.plugin.narrative_ai._build_compact_retry_prompt("观察", {}, {}, g.last["rhythm_result"], [])
    r.check('"extensions"' in compact and '"tide"' in compact, "文案重试提示保留扩展上下文")
    story_module = __import__("importlib").import_module("tcoai.ai_layers.story_ai")
    story = story_module.StoryAI(g.plugin.provider_registry, config={}, rhythm_ai=g.plugin.rhythm_ai, narrative_ai=g.plugin.narrative_ai)
    prompt = story._build_prompt("观察", {}, {}, g.state, g.state["module_data"], [])
    r.check('"extensions"' in prompt and '"tide"' in prompt, "合并剧情层保留扩展上下文")
    g.move("beacon", dice=(5,))
    g.act("发送求救信号", verb="use", target_kind="object", target_key="信号灯")
    r.eq(ending(g)[0], "rescued", "未跳地点或注入物品即可完整获救")
    r.eq(g.player["inventory"], [], "实际消耗灯油")


@scenario("门缝/影响维度来源")
def door_influence_sources(r: Report):
    g = Game(DOOR)
    g.move("second_floor_hallway")
    dims = g.state["influence_dimensions"]
    r.eq(dims.get("rounds_used"), g.state["round_count"], "rounds_used 来自回合数")
    r.eq(dims.get("san_remaining"), g.player["san"], "san_remaining 来自 player.san")
    r.eq(dims.get("npc_together"), False, "未与同伴同处")
    g.teleport(g.npc("艾米莉").get("location"))
    g.sm._ensure_runtime_defaults(g.state)
    r.eq(g.state["influence_dimensions"].get("npc_together"), True, "与同伴同处时 npc_together 为真")
    g.grant(flags={"butler_gaze": True})
    g.sm._ensure_runtime_defaults(g.state)
    r.eq(g.state["influence_dimensions"].get("butler_gaze"), True, "butler_gaze 由条件来源得出")


# ---------------- 一层化（merge_mode）验收 ----------------


@scenario("一层/单次调用回合")
def one_layer_single_call(r: Report):
    import harness

    info = harness.install_unified_bridge()
    g = Game(DOOR)
    final_text = "【一层冒烟】你环视昏暗的卧房，一切如常。"
    rounds_before = g.state["round_count"]
    g.unified_turn("四处看看", reply=harness.unified_reply(final_text=final_text))
    provider_calls = sum(int(getattr(p, "call_count", 0)) for p in g.plugin.provider_registry.get_all_providers())
    r.eq(g.calls, ["rule"], "一层回合只调用模型 1 次（provider 名）")
    r.eq(provider_calls, 1, "FakeProvider 调用计数恰好 = 1")
    r.eq(rounds_before, 0, "回合前 round_count = 0")
    r.eq(g.state["round_count"], 1, "回合成功推进 round_count")
    r.eq((g.last or {}).get("narrative_result", {}).get("narrative"), final_text, "正文 = 假回复 final_text")
    r.check(bool(g.update_state_calls), "update_state 被调用")
    r.eq(len(g.update_state_calls), 1, "update_state 恰好调用 1 次")
    r.eq((g.last or {}).get("telemetry", {}).get("message"), "统一AI 处理完成", "进度收尾为统一AI处理完成")
    unified = info.get("last_result") or {}
    r.eq(unified.get("ok"), True, "UnifiedAI 判定块解析成功（ok=True）")
    r.eq(unified.get("final_text"), final_text, "UnifiedAI 返回 final_text 与假回复一致")
    r.eq(set(unified.get("review") or {}), set(harness.UNIFIED_REVIEW_KEYS), "复查块五项齐全")
    r.check((unified.get("judgment") or {}).get("input_type") == "action", "判定块被解析为 dict")
    print(f"  [INFO] 模型调用计数 = {provider_calls}（g.calls={g.calls}）")
    print(f"  [INFO] update_state 调用 = {len(g.update_state_calls)} 次，round_count {rounds_before} → {g.state['round_count']}")


@scenario("一层/判定块过校验且状态可变")
def one_layer_judgment_changes(r: Report):
    import harness

    harness.install_unified_bridge()
    g = Game(DOOR)
    judgment = dict(harness.UNIFIED_JUDGMENT)
    judgment["effects"] = [{"type": "san_delta", "target": "player", "value": -2}]
    hard_changes, dropped = g.main.validate_and_build_changes(judgment, g.sm.get_module_data(g.sid))
    r.eq(dropped, [], "最小合法判定块的 effects 全部通过校验，无丢弃项")
    r.eq(hard_changes.get("san_delta"), -2, "判定块能产出 hard_changes")
    san_before = g.player["san"]
    rounds_before = g.state["round_count"]
    flags_before = dict(g.flags)
    g.unified_turn("深呼吸", reply=harness.unified_reply(final_text="【一层冒烟】你深吸一口气。", judgment=judgment))
    provider_calls = sum(int(getattr(p, "call_count", 0)) for p in g.plugin.provider_registry.get_all_providers())
    r.eq(provider_calls, 1, "带效果的判定块同样只调用模型 1 次")
    r.eq(g.state["round_count"], rounds_before + 1, "round_count 有变更")
    changed = g.player["san"] != san_before or dict(g.flags) != flags_before
    r.check(changed or bool(g.update_state_calls), "状态有变更或 update_state 被调用")
    print(f"  [INFO] san {san_before} → {g.player['san']}；round_count {rounds_before} → {g.state['round_count']}；"
          f"update_state {len(g.update_state_calls)} 次；调用计数 {provider_calls}")


@scenario("一层/插件构造与加载路径")
def one_layer_construct(r: Report):
    import harness

    harness.install_unified_bridge()
    r.eq(harness.load_package().__name__, "tcoai.main", "load_package 返回插件模块")
    g = Game(DOOR)
    r.check(g.plugin is not None, "插件构造成功（构造 + initialize()）")
    r.eq(g.state["current_location"], "master_bedroom", "initialize() 后会话可创建且状态可用")
    g.unified_turn("观察", reply=harness.unified_reply())
    r.check(getattr(g.plugin, "unified_ai", None) is not None, "一层模式下 UnifiedAI 已懒构造")
    print("  [INFO] 构造 + initialize() OK")


def main(argv):
    filters = argv[1:]
    report = Report()
    skipped = []
    for name, fn in SCENARIOS:
        if filters and not any(f in name for f in filters):
            continue
        print(f"\n== {name}")
        report.scenario = name
        try:
            fn(report)
        except SkipScenario as exc:
            skipped.append(f"{name} :: {exc}")
            print(f"  [SKIP] {exc}")
        except Exception as exc:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            report.failed.append(f"{name} :: 异常 {type(exc).__name__}: {exc}")
    print(f"\n通过 {report.passed}，已知缺陷 {len(report.xfailed)}，跳过 {len(skipped)}，失败 {len(report.failed)}")
    for item in skipped:
        print(f"  SKIP {item}")
    for item in report.failed:
        print(f"  FAIL {item}")
    return 1 if report.failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
