"""内置效果。语义登记于 CATALOG.md，只增不改。"""


def _name(value):
    """AI 偶尔输出 {"name": "..."} 形式的条目，统一取名称；无法识别的返回空串。"""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("name", "clue", "id", "key", "title"):
            if isinstance(value.get(key), str) and value[key].strip():
                return value[key].strip()
    return ""


def _names(value):
    values = value if isinstance(value, (list, tuple)) else [value]
    return [name for name in (_name(v) for v in values) if name]


def _clamp(value, maximum):
    value = max(0, value)
    try:
        maximum = int(maximum)
    except (TypeError, ValueError):
        return value
    return min(value, maximum) if maximum > 0 else value


def _delta(state, stat, max_key, amount):
    player = state.setdefault("player", {})
    try:
        current = int(player.get(stat, 0) or 0)
        amount = int(amount or 0)
    except (TypeError, ValueError):
        return
    player[stat] = _clamp(current + amount, player.get(max_key))


def e_set_flags(args, ctx):
    if not isinstance(args, dict):
        raise ValueError("set_flags 的参数必须是 {flag: 值}")
    ctx.raw_state.setdefault("world_state", {}).setdefault("flags", {}).update(args)


def e_add_clues(args, ctx):
    clues = ctx.raw_state.setdefault("world_state", {}).setdefault("clues_found", [])
    for name in _names(args):
        if name not in clues:
            clues.append(name)


def e_add_items(args, ctx):
    inventory = ctx.raw_state.setdefault("player", {}).setdefault("inventory", [])
    for name in _names(args):
        if name not in inventory:
            inventory.append(name)


def e_remove_items(args, ctx):
    inventory = ctx.raw_state.setdefault("player", {}).setdefault("inventory", [])
    for name in _names(args):
        if name in inventory:
            inventory.remove(name)


def e_san_delta(args, ctx):
    _delta(ctx.raw_state, "san", "san_max", args)


def e_hp_delta(args, ctx):
    _delta(ctx.raw_state, "hp", "hp_max", args)


def e_set_dimensions(args, ctx):
    if not isinstance(args, dict):
        raise ValueError("set_dimensions 的参数必须是 {维度: 值}")
    ctx.raw_state.setdefault("influence_dimensions", {}).update(args)


def e_trigger_ending(args, ctx):
    if ctx.result.ending is None:
        ctx.result.ending = {"id": str(args["id"]), "variant": str(args.get("variant") or "default")}


def e_pursuit(args, ctx):
    action = str(args.get("action") or "")
    if action not in ("activate", "deactivate"):
        raise ValueError(f"pursuit.action 只能是 activate / deactivate，收到 {action!r}")
    ctx.result.pursuit_actions.append({"entity": str(args["entity"]), "action": action})


def e_note(args, ctx):
    ctx.note(str(args or ""))


def register(api):
    api.register_effect("set_flags", e_set_flags, "dict", "合并写入 world_state.flags")
    api.register_effect("add_clues", e_add_clues, "clue", "追加线索（去重）")
    api.register_effect("add_items", e_add_items, "item", "背包追加物品（去重）")
    api.register_effect("remove_items", e_remove_items, "item", "背包移除物品")
    api.register_effect("san_delta", e_san_delta, "int", "SAN 增减，夹在 [0, san_max]")
    api.register_effect("hp_delta", e_hp_delta, "int", "HP 增减，夹在 [0, hp_max]")
    api.register_effect("set_dimensions", e_set_dimensions, "dict", "合并写入 influence_dimensions")
    api.register_effect(
        "trigger_ending", e_trigger_ending, {"id": "ending", "variant": "str?"},
        "请求进入结局；同一次结算中先到先得",
    )
    api.register_effect(
        "pursuit", e_pursuit, {"entity": "threat", "action": "str"},
        "激活 / 解除追猎实体（activate | deactivate）",
    )
    api.register_effect("note", e_note, "str", "给本回合叙事追加一条客观事实")
