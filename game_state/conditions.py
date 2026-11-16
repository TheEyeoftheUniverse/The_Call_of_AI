"""条件 DSL：规范化与求值入口。具体原子由注册表提供（内置原子见 builtin/conditions.py）。

写法：
- 标准形式：单键对象 {"原子名": 参数}
- 字符串 "x"           等价于 {"token": "x"}（物品、线索或 flag 任一满足）
- 列表 [a, b]          等价于 {"all": [a, b]}
- 多键对象 {a:.., b:..} 等价于 {"all": [{a:..}, {b:..}]}
- null / {} / true     恒真；false 恒假
"""
from typing import Any, Dict, Iterator, Tuple

COMBINATORS = ("all", "any")


def normalize(condition: Any) -> Dict[str, Any]:
    if condition is None or condition is True:
        return {"all": []}
    if condition is False:
        return {"any": []}
    if isinstance(condition, str):
        return {"token": condition}
    if isinstance(condition, (list, tuple)):
        return {"all": [normalize(item) for item in condition]}
    if isinstance(condition, dict):
        if not condition:
            return {"all": []}
        if len(condition) > 1:
            return {"all": [normalize({key: value}) for key, value in condition.items()]}
        (name, args), = condition.items()
        if name in COMBINATORS:
            items = args if isinstance(args, (list, tuple)) else [args]
            return {name: [normalize(item) for item in items]}
        if name == "not":
            return {"not": normalize(args)}
        return {name: args}
    raise ValueError(f"无法解析的条件：{condition!r}")


def walk(condition: Any, path: str = "") -> Iterator[Tuple[str, str, Any]]:
    """遍历规范化后的条件树，产出 (路径, 原子名, 参数)。组合子本身也会产出。"""
    node = normalize(condition)
    (name, args), = node.items()
    yield path, name, args
    if name in COMBINATORS:
        for index, child in enumerate(args):
            yield from walk(child, f"{path}.{name}[{index}]")
    elif name == "not":
        yield from walk(args, f"{path}.not")


def evaluate(condition: Any, state: Dict[str, Any], engine=None, ctx=None, session_id=None) -> bool:
    if engine is None:
        from .registry import get_default_engine

        engine = get_default_engine()
    return engine.evaluate(condition, state, ctx=ctx, session_id=session_id)
