"""内置条件原子。语义登记于 CATALOG.md，只增不改。"""
from ..registry import get_path

_OPS = {
    "==": lambda a, b: a == b,
    "!=": lambda a, b: a != b,
    ">": lambda a, b: a is not None and b is not None and a > b,
    ">=": lambda a, b: a is not None and b is not None and a >= b,
    "<": lambda a, b: a is not None and b is not None and a < b,
    "<=": lambda a, b: a is not None and b is not None and a <= b,
    "in": lambda a, b: isinstance(b, (list, tuple)) and a in b,
    "contains": lambda a, b: isinstance(a, (list, tuple, str)) and b in a,
}

OPERATORS = tuple(_OPS)


def compare(actual, args) -> bool:
    if "value" not in args:
        return bool(actual)
    op = str(args.get("op") or "==")
    if op not in _OPS:
        raise ValueError(f"未知比较运算符 {op!r}，可用：{', '.join(OPERATORS)}")
    expected = args.get("value")
    if isinstance(expected, (list, tuple)) and op not in ("in", "==", "!="):
        expected = list(expected)
    if isinstance(actual, tuple):
        actual = list(actual)
    try:
        return bool(_OPS[op](actual, expected))
    except TypeError:
        return False


def _names(value):
    if isinstance(value, (list, tuple)):
        return [str(v) for v in value]
    return [str(value)] if value not in (None, "") else []


def _npc_state(ctx, entity_id):
    npcs = ctx.get("world_state.npcs") or {}
    return npcs.get(entity_id) if entity_id in npcs else None


def c_all(args, ctx):
    return all(ctx.evaluate(child) for child in args)


def c_any(args, ctx):
    return any(ctx.evaluate(child) for child in args)


def c_not(args, ctx):
    return not ctx.evaluate(args)


def c_flag(args, ctx):
    flags = ctx.get("world_state.flags") or {}
    if "value" in args:
        return flags.get(args["name"]) == args["value"]
    return bool(flags.get(args["name"]))


def c_has_item(args, ctx):
    return any(ctx.has_item(name) for name in _names(args["name"]))


def c_has_clue(args, ctx):
    return any(ctx.has_clue(name) for name in _names(args["name"]))


def c_token(args, ctx):
    return any(ctx.has_item(n) or ctx.has_clue(n) or ctx.flag(n) for n in _names(args["name"]))


def c_at_location(args, ctx):
    return ctx.location in _names(args["location"])


def c_visited(args, ctx):
    visited = ctx.get("visited_locations") or ()
    return any(name in visited for name in _names(args["location"]))


def c_round_gte(args, ctx):
    return ctx.round >= int(args["value"])


def c_stat(args, ctx):
    actual = ctx.value(args["source"]) if "source" in args else ctx.get(args["path"])
    return compare(actual, args)


def c_npc(args, ctx):
    npc = _npc_state(ctx, args["id"])
    if npc is None:
        return False
    return compare(get_path(npc, args["field"]), args)


def c_npc_with_player(args, ctx):
    npc = _npc_state(ctx, args["id"])
    return bool(npc) and bool(ctx.location) and npc.get("location") == ctx.location


def c_entity_state(args, ctx):
    npc = _npc_state(ctx, args["entity"])
    if npc is None:
        return False
    chase = npc.get("chase_state") or {}
    if args.get("status") is not None and chase.get("status") not in _names(args["status"]):
        return False
    if args.get("location") is not None and npc.get("location") not in _names(args["location"]):
        return False
    return True


def c_entity_active(args, ctx):
    npc = _npc_state(ctx, args["entity"])
    return bool(npc) and bool((npc.get("chase_state") or {}).get("active"))


def c_entity_guarding(args, ctx):
    npc = _npc_state(ctx, args["entity"])
    if npc is None:
        return False
    chase = npc.get("chase_state") or {}
    if not chase.get("active") or chase.get("status") != "blocked":
        return False
    blocked_at = chase.get("blocked_at") or npc.get("location")
    return args.get("location") is None or blocked_at in _names(args["location"])


def register(api):
    api.register_condition("all", c_all, "list", "全部子条件成立；空列表恒真")
    api.register_condition("any", c_any, "list", "任一子条件成立；空列表恒假")
    api.register_condition("not", c_not, "condition", "子条件取反")
    api.register_condition("flag", c_flag, {"name": "flag", "value": "any?"}, "flag 为真；给出 value 时要求相等")
    api.register_condition("has_item", c_has_item, {"name": "item"}, "背包中有该物品（列表为任一）")
    api.register_condition("has_clue", c_has_clue, {"name": "clue"}, "已获得该线索（列表为任一）")
    api.register_condition("token", c_token, {"name": "token"}, "物品、线索、flag 任一满足（列表为任一）")
    api.register_condition("at_location", c_at_location, {"location": "location"}, "玩家位于该地点（列表为任一）")
    api.register_condition("visited", c_visited, {"location": "location"}, "玩家到过该地点（列表为任一）")
    api.register_condition("round_gte", c_round_gte, {"value": "int"}, "当前回合数 >= value")
    api.register_condition(
        "stat", c_stat, {"path": "str?", "source": "dict?", "op": "str?", "value": "any?"},
        "state 中 path 处的值或 source 数值来源与 value 比较；无 value 时取真值",
    )
    api.register_condition(
        "npc", c_npc, {"id": "entity", "field": "str", "op": "str?", "value": "any?"},
        "实体运行时状态 world_state.npcs[id] 中 field 处的值比较",
    )
    api.register_condition("npc_with_player", c_npc_with_player, {"id": "entity"}, "实体与玩家位于同一地点")
    api.register_condition(
        "entity_state", c_entity_state, {"entity": "threat", "status": "any?", "location": "location?"},
        "追猎实体状态（chase_state.status）与所在地点匹配",
    )
    api.register_condition("entity_active", c_entity_active, {"entity": "threat"}, "追猎实体已激活")
    api.register_condition(
        "entity_guarding", c_entity_guarding, {"entity": "threat", "location": "location?"},
        "追猎实体被门挡住、正守在 location（未给出时任意地点）门外",
    )
