"""效果分发入口。具体效果由注册表提供（内置效果见 builtin/effects.py）。

写法：
- 对象 {"set_flags": {...}, "hp_delta": -2}：按声明顺序依次执行
- 列表 [{"hp_delta": -1}, {"hp_delta": -1}]：需要同名效果重复执行或强调顺序时使用
"""
from typing import Any, Dict, Iterator, Tuple


def iter_effects(effects: Any) -> Iterator[Tuple[str, Any]]:
    if effects is None:
        return
    if isinstance(effects, dict):
        yield from effects.items()
        return
    if isinstance(effects, (list, tuple)):
        for item in effects:
            if not isinstance(item, dict):
                raise ValueError(f"效果列表的元素必须是对象：{item!r}")
            yield from item.items()
        return
    raise ValueError(f"无法解析的效果：{effects!r}")


def apply_effects(state: Dict[str, Any], effects: Any, engine=None, session_id=None):
    if engine is None:
        from .registry import get_default_engine

        engine = get_default_engine()
    return engine.apply_effects(state, effects, session_id=session_id)


# AI 合并结果（world_changes）中可直接映射为内置效果的字段
_WORLD_CHANGE_EFFECTS = (
    ("clues", "add_clues"),
    ("inventory_add", "add_items"),
    ("inventory_remove", "remove_items"),
    ("flags", "set_flags"),
    ("san_delta", "san_delta"),
    ("hp_delta", "hp_delta"),
)


def deep_merge(base: Dict[str, Any], incoming: Dict[str, Any]) -> Dict[str, Any]:
    """原地合并：dict 递归，list 去重追加（pending_questions 整体替换），其余覆盖。"""
    for key, value in incoming.items():
        if isinstance(value, dict):
            existing = base.get(key)
            if not isinstance(existing, dict):
                existing = {}
                base[key] = existing
            deep_merge(existing, value)
        elif isinstance(value, list):
            if key == "pending_questions":
                base[key] = [item for item in value if item]
                continue
            existing = base.get(key)
            if not isinstance(existing, list):
                existing = []
                base[key] = existing
            for item in value:
                if item not in existing:
                    existing.append(item)
        else:
            base[key] = value
    return base


def _apply_entity_updates(state, updates, on_entity_updated):
    if not isinstance(updates, dict):
        return
    entities = state.setdefault("world_state", {}).setdefault("npcs", {})
    for name, update in updates.items():
        entity = entities.setdefault(name, {})
        if isinstance(update, str):
            entity["location"] = update
            continue
        if not isinstance(update, dict):
            continue
        update = dict(update)
        trust_delta = update.pop("trust_delta", None)
        deep_merge(entity, update)
        if isinstance(trust_delta, (int, float)) and not isinstance(trust_delta, bool):
            current = float(entity.get("trust_level", 0.0) or 0.0)
            entity["trust_level"] = round(max(0.0, min(1.0, current + trust_delta)), 2)
        if on_entity_updated:
            on_entity_updated(name, entity)


def apply_world_changes(state: Dict[str, Any], changes: Any, engine=None, on_entity_updated=None):
    """把一回合合并后的 world_changes 写入状态，是状态写入的唯一入口。返回 TurnResult。"""
    if engine is None:
        from .registry import get_default_engine

        engine = get_default_engine()
    from .registry import RuntimeContext

    ctx = RuntimeContext(engine, state)
    if not isinstance(changes, dict):
        return ctx.result
    effects = [{effect: changes[field]} for field, effect in _WORLD_CHANGE_EFFECTS if changes.get(field) not in (None, "", [], {})]
    engine.apply_effects(state, effects, ctx=ctx)

    locations = changes.get("npc_locations")
    if isinstance(locations, dict):
        entities = state.setdefault("world_state", {}).setdefault("npcs", {})
        for name, location in locations.items():
            if name in entities:
                entities[name]["location"] = location
    _apply_entity_updates(state, changes.get("npc_updates"), on_entity_updated)
    _apply_entity_updates(state, changes.get("threat_entity_updates"), on_entity_updated)

    if changes.get("effects"):
        engine.apply_effects(state, changes["effects"], ctx=ctx)
    return ctx.result
