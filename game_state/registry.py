"""引擎能力注册表与扩展接口。

规则（详见仓库根目录 AGENTS.md 与 extensions/README.md）：
- 7 个固定类别，新增类别属于内核变更。
- 内置能力不带前缀；扩展能力必须以 "<ns>:" 为前缀。
- 只增不改：重名即报错，无 unregister / override，加载完毕后 freeze。
"""
import importlib.util
import json
import os
import re
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

ENGINE_API_VERSION = 1

CATEGORIES = (
    "condition",
    "effect",
    "pursuit_behavior",
    "hook",
    "value_source",
    "ai_context",
    "module_field",
)

HOOK_EVENTS = (
    "session_created",
    "after_state_update",
    "after_move",
    "before_ending",
    "round_end",
)

PURSUIT_BEHAVIOR_METHODS = ("on_activate", "advance", "on_player_move", "build_context")

# 参数 schema 支持的类型；末尾加 "?" 表示可选。引用类类型会在模组加载时做引用完整性校验。
ARG_TYPES = {
    "any", "str", "int", "number", "bool", "list", "dict",
    "location", "item", "clue", "flag", "token", "ending", "entity", "npc", "threat",
    "condition", "effects",
}

_NS_RE = re.compile(r"^[a-z][a-z0-9_]*$")
_LOCAL_RE = re.compile(r"^[a-z][a-z0-9_]*$")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_EXTENSIONS_DIR = os.path.join(REPO_ROOT, "extensions")


class RegistryError(RuntimeError):
    pass


@dataclass
class Entry:
    category: str
    name: str
    impl: Any
    owner: Optional[str]
    schema: Any = None
    doc: str = ""
    event: Optional[str] = None


def _check_schema(category: str, name: str, schema):
    """schema 两种写法：
    - dict {参数名: 类型}：参数为对象；模组里写标量时自动包装成第一个参数。
    - str 类型：参数整体就是该类型的值（如 "dict"、"int"）。
    """
    if schema is None:
        return None
    if isinstance(schema, str):
        if schema.rstrip("?") not in ARG_TYPES:
            raise RegistryError(f"{category} {name!r} 使用了未知参数类型 {schema!r}")
        return schema
    if not isinstance(schema, dict) or not schema:
        raise RegistryError(f"{category} {name!r} 的 schema 必须是非空 dict 或类型字符串")
    for key, type_name in schema.items():
        base = str(type_name).rstrip("?")
        if base not in ARG_TYPES:
            raise RegistryError(f"{category} {name!r} 的参数 {key!r} 使用了未知类型 {type_name!r}")
    return dict(schema)


def coerce_args(schema, args):
    """dict schema 下，标量参数包装为第一个参数；null 视为空对象。"""
    if isinstance(schema, dict):
        if args is None:
            return {}
        if not isinstance(args, dict):
            return {next(iter(schema)): args}
    return args


def check_name(category: str, name: str, owner: Optional[str]):
    if not isinstance(name, str) or not name:
        raise RegistryError(f"{category} 名称必须是非空字符串")
    if owner is None:
        if ":" in name or not _LOCAL_RE.match(name):
            raise RegistryError(f"内置 {category} 名称 {name!r} 只能由小写字母、数字、下划线组成且不带前缀")
        return
    prefix = f"{owner}:"
    if not name.startswith(prefix) or not _LOCAL_RE.match(name[len(prefix):]):
        raise RegistryError(f"扩展 {owner} 注册的 {category} 名称 {name!r} 必须形如 '{prefix}snake_case'")


class Registry:
    def __init__(self, category: str):
        self.category = category
        self._entries: Dict[str, Entry] = {}
        self._frozen = False

    def add(self, entry: Entry):
        if self._frozen:
            raise RegistryError(f"注册表 {self.category} 已冻结，不能再注册 {entry.name!r}")
        if entry.name in self._entries:
            existing = self._entries[entry.name]
            raise RegistryError(
                f"{self.category} {entry.name!r} 已由 {existing.owner or '内置'} 注册，禁止覆盖"
            )
        self._entries[entry.name] = entry

    def freeze(self):
        self._frozen = True

    @property
    def frozen(self) -> bool:
        return self._frozen

    def has(self, name: str) -> bool:
        return name in self._entries

    def get(self, name: str) -> Entry:
        entry = self._entries.get(name)
        if entry is None:
            raise RegistryError(f"未注册的 {self.category}：{name!r}")
        return entry

    def names(self) -> List[str]:
        return list(self._entries)

    def entries(self) -> List[Entry]:
        return list(self._entries.values())


class _Recorder:
    """暂存一次注册过程中的条目，全部校验通过后才提交到注册表。"""

    def __init__(self, engine: "Engine", owner: Optional[str]):
        self.engine = engine
        self.owner = owner
        self.pending: List[Entry] = []

    def add(self, category, name, impl, schema=None, doc="", event=None):
        if category not in CATEGORIES:
            raise RegistryError(f"未知类别 {category!r}")
        check_name(category, name, self.owner)
        if category == "hook":
            if event not in HOOK_EVENTS:
                raise RegistryError(f"hook {name!r} 订阅了未知事件 {event!r}，可用事件：{', '.join(HOOK_EVENTS)}")
        if category == "pursuit_behavior":
            missing = [m for m in PURSUIT_BEHAVIOR_METHODS if not callable(getattr(impl, m, None))]
            if missing:
                raise RegistryError(f"pursuit_behavior {name!r} 缺少方法：{', '.join(missing)}")
        elif not callable(impl):
            raise RegistryError(f"{category} {name!r} 的实现必须可调用")
        schema = _check_schema(category, name, schema)
        registry = self.engine.registry(category)
        if registry.frozen:
            raise RegistryError(f"注册表 {category} 已冻结，不能再注册 {name!r}")
        if registry.has(name) or any(e.category == category and e.name == name for e in self.pending):
            raise RegistryError(f"{category} {name!r} 重复注册，禁止覆盖")
        self.pending.append(Entry(category, name, impl, self.owner, schema, str(doc or ""), event))

    def commit(self):
        for entry in self.pending:
            self.engine.registry(entry.category).add(entry)
        self.pending = []


class ExtensionAPI:
    """扩展在 register(api) 中拿到的唯一入口。只提供“新增”，没有删除或覆盖。"""

    api_version = ENGINE_API_VERSION
    hook_events = HOOK_EVENTS

    def __init__(self, recorder: _Recorder):
        self._recorder = recorder

    @property
    def ns(self) -> Optional[str]:
        return self._recorder.owner

    def register_condition(self, name: str, fn: Callable, schema: Dict[str, str] = None, doc: str = ""):
        """fn(args, ctx) -> bool"""
        self._recorder.add("condition", name, fn, schema, doc)

    def register_effect(self, name: str, fn: Callable, schema: Dict[str, str] = None, doc: str = ""):
        """fn(args, ctx) -> None；写状态只能通过 ctx 提供的方法。"""
        self._recorder.add("effect", name, fn, schema, doc)

    def register_value_source(self, name: str, fn: Callable, schema: Dict[str, str] = None, doc: str = ""):
        """fn(args, ctx) -> Any"""
        self._recorder.add("value_source", name, fn, schema, doc)

    def register_pursuit_behavior(self, name: str, behavior: Any, schema: Dict[str, str] = None, doc: str = ""):
        """behavior 需实现 on_activate / advance / on_player_move / build_context。"""
        self._recorder.add("pursuit_behavior", name, behavior, schema, doc)

    def register_ai_context(self, name: str, fn: Callable, doc: str = ""):
        """fn(ctx) -> dict，结果挂在 AI 上下文的 extensions.<name> 下。"""
        self._recorder.add("ai_context", name, fn, None, doc)

    def register_module_field(self, name: str, fn: Callable, doc: str = ""):
        """fn(value, path) -> list[str]（错误信息）。name 即模组里的字段名，如 "tide:schedule"。"""
        self._recorder.add("module_field", name, fn, None, doc)

    def on(self, event: str, name: str, fn: Callable, doc: str = ""):
        """订阅生命周期事件：fn(payload: dict, ctx) -> None。同一事件可有多个订阅者，按加载顺序执行。"""
        self._recorder.add("hook", name, fn, None, doc, event=event)


class ReadOnlyView(Mapping):
    """state / module 的只读视图。"""

    __slots__ = ("_data",)

    def __init__(self, data):
        self._data = data if isinstance(data, Mapping) else {}

    def __getitem__(self, key):
        return readonly(self._data[key])

    def __iter__(self):
        return iter(self._data)

    def __len__(self):
        return len(self._data)

    def __repr__(self):
        return f"ReadOnlyView({self._data!r})"


def readonly(value):
    if isinstance(value, ReadOnlyView):
        return value
    if isinstance(value, Mapping):
        return ReadOnlyView(value)
    if isinstance(value, (str, bytes)):
        return value
    if isinstance(value, Sequence) or isinstance(value, (set, frozenset)):
        return tuple(readonly(v) for v in value)
    return value


def get_path(data, path: str, default=None):
    current = data
    for part in str(path or "").split("."):
        if not part:
            continue
        if isinstance(current, Mapping):
            if part not in current:
                return default
            current = current[part]
        elif isinstance(current, (list, tuple)) and part.lstrip("-").isdigit():
            index = int(part)
            if not -len(current) <= index < len(current):
                return default
            current = current[index]
        else:
            return default
    return current


class TurnResult:
    """一次效果结算的累积结果：给叙事层的提示、结局请求、追猎指令等。"""

    def __init__(self):
        self.notes: List[str] = []
        self.ending: Optional[Dict[str, Any]] = None
        self.pursuit_actions: List[Dict[str, Any]] = []
        self.events: List[Dict[str, Any]] = []

    def to_dict(self) -> Dict[str, Any]:
        return {
            "notes": list(self.notes),
            "ending": dict(self.ending) if self.ending else None,
            "pursuit_actions": [dict(a) for a in self.pursuit_actions],
            "events": [dict(e) for e in self.events],
        }


class RuntimeContext:
    """传给条件/效果/数值来源/钩子/AI 上下文实现的 ctx。

    - 读：ctx.state / ctx.module 为只读视图；常用快捷读法见下方属性。
    - 写：ctx.apply(effects) 复用已注册效果；ctx.ext_state 是本扩展独立的持久存储。
    - ctx.raw_state 仅内置实现可用。
    """

    def __init__(self, engine: "Engine", state: Dict[str, Any], owner: Optional[str] = None,
                 session_id: Optional[str] = None, result: Optional[TurnResult] = None):
        self._engine = engine
        self._state = state if isinstance(state, dict) else {}
        self._owner = owner
        self.session_id = session_id if session_id is not None else self._state.get("session_id")
        self.result = result if result is not None else TurnResult()

    def _for(self, owner: Optional[str]) -> "RuntimeContext":
        if owner == self._owner:
            return self
        return RuntimeContext(self._engine, self._state, owner, self.session_id, self.result)

    @property
    def engine(self) -> "Engine":
        return self._engine

    @property
    def state(self) -> ReadOnlyView:
        return ReadOnlyView(self._state)

    @property
    def module(self) -> ReadOnlyView:
        return ReadOnlyView(self._state.get("module_data") or {})

    @property
    def raw_state(self) -> Dict[str, Any]:
        if self._owner is not None:
            raise RegistryError(f"扩展 {self._owner} 不能直接访问 raw_state，请使用 ctx.apply / ctx.ext_state")
        return self._state

    @property
    def round(self) -> int:
        try:
            return int(self._state.get("round_count") or 0)
        except (TypeError, ValueError):
            return 0

    @property
    def location(self) -> str:
        return str(self._state.get("current_location") or "")

    def get(self, path: str, default=None):
        return readonly(get_path(self._state, path, default))

    def flag(self, name: str) -> bool:
        flags = (self._state.get("world_state") or {}).get("flags") or {}
        return bool(flags.get(name))

    def has_item(self, name: str) -> bool:
        return name in ((self._state.get("player") or {}).get("inventory") or [])

    def has_clue(self, name: str) -> bool:
        return name in ((self._state.get("world_state") or {}).get("clues_found") or [])

    @property
    def ext_state(self) -> Dict[str, Any]:
        if self._owner is None:
            raise RegistryError("内置实现没有 ext_state")
        world_state = self._state.setdefault("world_state", {})
        ext = world_state.setdefault("ext", {})
        return ext.setdefault(self._owner, {})

    def evaluate(self, condition) -> bool:
        return self._engine.evaluate(condition, self._state, ctx=self)

    def value(self, source):
        return self._engine.value(source, self._state, ctx=self)

    def apply(self, effects) -> TurnResult:
        return self._engine.apply_effects(self._state, effects, ctx=self)

    def update_entity(self, entity: str, updates: Dict[str, Any]):
        from .effects import deep_merge

        module = self._state.get("module_data", {})
        if entity not in module.get("npcs", {}) and entity not in module.get("threat_entities", {}):
            raise RegistryError(f"实体不存在：{entity!r}")
        if not isinstance(updates, dict):
            raise RegistryError("实体更新必须是对象")
        runtime = self._state.setdefault("world_state", {}).setdefault("npcs", {}).setdefault(entity, {})
        deep_merge(runtime, updates)

    def note(self, text: str):
        """给本回合叙事追加一条客观事实提示。"""
        if text:
            self.result.notes.append(str(text))

    def emit(self, event: str, **data):
        self.result.events.append({"event": str(event), "source": self._owner, **data})


@dataclass
class ExtensionInfo:
    ns: str
    version: str
    path: str
    manifest: Dict[str, Any] = field(default_factory=dict)


def parse_version(text) -> tuple:
    parts = []
    for piece in str(text or "0").strip().split("."):
        digits = re.match(r"\d+", piece)
        parts.append(int(digits.group(0)) if digits else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:3])


def version_satisfies(version, spec) -> bool:
    """spec 形如 ">=1.0"、"==1.2.0"、"1.0"（等价于 >=），多个约束用逗号分隔。"""
    current = parse_version(version)
    for clause in str(spec or "").split(","):
        clause = clause.strip()
        if not clause:
            continue
        match = re.match(r"^(>=|<=|==|>|<|=)?\s*(.+)$", clause)
        op, target = (match.group(1) or ">="), parse_version(match.group(2))
        ok = {
            ">=": current >= target, "<=": current <= target, ">": current > target,
            "<": current < target, "==": current == target, "=": current == target,
        }[op]
        if not ok:
            return False
    return True


class Engine:
    """内置能力 + 已加载扩展的集合。加载完成后冻结。"""

    def __init__(self):
        self._registries = {category: Registry(category) for category in CATEGORIES}
        self.extensions: Dict[str, ExtensionInfo] = {}
        self.extension_errors: List[Dict[str, str]] = []
        self._frozen = False

    def registry(self, category: str) -> Registry:
        if category not in self._registries:
            raise RegistryError(f"未知类别 {category!r}")
        return self._registries[category]

    @property
    def frozen(self) -> bool:
        return self._frozen

    def freeze(self):
        for registry in self._registries.values():
            registry.freeze()
        self._frozen = True

    def register_builtins(self, register_fn: Callable[[ExtensionAPI], None]):
        recorder = _Recorder(self, None)
        register_fn(ExtensionAPI(recorder))
        recorder.commit()

    def load_extension(self, ext_dir: str) -> ExtensionInfo:
        manifest_path = os.path.join(ext_dir, "manifest.json")
        with open(manifest_path, "r", encoding="utf-8-sig") as f:
            manifest = json.load(f)
        ns = str(manifest.get("ns") or "")
        if not _NS_RE.match(ns):
            raise RegistryError(f"manifest.ns {ns!r} 必须是小写 snake_case")
        if ns != os.path.basename(os.path.normpath(ext_dir)):
            raise RegistryError(f"扩展目录名必须与 ns 一致：{ext_dir} vs {ns}")
        if ns in self.extensions:
            raise RegistryError(f"扩展 ns {ns!r} 已加载")
        api_version = manifest.get("api_version")
        if api_version != ENGINE_API_VERSION:
            raise RegistryError(f"扩展 {ns} 声明 api_version={api_version!r}，引擎为 {ENGINE_API_VERSION}")
        version = str(manifest.get("version") or "")
        if not version:
            raise RegistryError(f"扩展 {ns} 缺少 version")

        module_name = f"tcoai_extensions.{ns}"
        init_path = os.path.join(ext_dir, "__init__.py")
        spec = importlib.util.spec_from_file_location(module_name, init_path, submodule_search_locations=[ext_dir])
        if spec is None or spec.loader is None:
            raise RegistryError(f"扩展 {ns} 缺少 __init__.py")
        package = sys.modules.setdefault("tcoai_extensions", _namespace_package("tcoai_extensions"))
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        try:
            spec.loader.exec_module(module)
            register = getattr(module, "register", None)
            if not callable(register):
                raise RegistryError(f"扩展 {ns} 的 __init__.py 必须提供 register(api)")
            recorder = _Recorder(self, ns)
            register(ExtensionAPI(recorder))
            declared = manifest.get("provides")
            if isinstance(declared, dict):
                self._check_provides(ns, declared, recorder.pending)
            recorder.commit()
        except Exception:
            sys.modules.pop(module_name, None)
            raise
        setattr(package, ns, module)
        info = ExtensionInfo(ns=ns, version=version, path=ext_dir, manifest=manifest)
        self.extensions[ns] = info
        return info

    def _check_provides(self, ns, declared, pending):
        actual: Dict[str, set] = {}
        for entry in pending:
            actual.setdefault(entry.category, set()).add(entry.name)
        for category, names in declared.items():
            if category not in CATEGORIES:
                raise RegistryError(f"扩展 {ns} 的 provides 中有未知类别 {category!r}")
            declared_names = set(names or [])
            if declared_names != actual.get(category, set()):
                raise RegistryError(
                    f"扩展 {ns} 的 provides.{category} 与实际注册不一致："
                    f"声明 {sorted(declared_names)}，实际 {sorted(actual.get(category, set()))}"
                )
        undeclared = set(actual) - set(declared)
        if undeclared:
            raise RegistryError(f"扩展 {ns} 注册了 provides 未声明的类别：{sorted(undeclared)}")

    def load_extensions(self, root: str = DEFAULT_EXTENSIONS_DIR):
        if not os.path.isdir(root):
            return
        for name in sorted(os.listdir(root)):
            ext_dir = os.path.join(root, name)
            if not os.path.isfile(os.path.join(ext_dir, "manifest.json")):
                continue
            try:
                self.load_extension(ext_dir)
            except Exception as exc:
                self.extension_errors.append({"extension": name, "error": f"{type(exc).__name__}: {exc}"})

    # ---- 分发 ----

    def _ctx(self, state, ctx: Optional[RuntimeContext], owner, session_id=None) -> RuntimeContext:
        if ctx is None:
            return RuntimeContext(self, state, owner, session_id)
        return ctx._for(owner)

    def evaluate(self, condition, state, ctx: RuntimeContext = None, session_id=None) -> bool:
        from .conditions import normalize

        node = normalize(condition)
        (name, args), = node.items()
        entry = self.registry("condition").get(name)
        return bool(entry.impl(coerce_args(entry.schema, args), self._ctx(state, ctx, entry.owner, session_id)))

    def value(self, source, state, ctx: RuntimeContext = None, session_id=None):
        if not isinstance(source, dict) or len(source) != 1:
            raise RegistryError(f"数值来源必须是单键对象：{source!r}")
        (name, args), = source.items()
        entry = self.registry("value_source").get(name)
        return entry.impl(coerce_args(entry.schema, args), self._ctx(state, ctx, entry.owner, session_id))

    def apply_effects(self, state, effects, ctx: RuntimeContext = None, session_id=None) -> TurnResult:
        from .effects import iter_effects

        base = self._ctx(state, ctx, None, session_id)
        for name, args in iter_effects(effects):
            entry = self.registry("effect").get(name)
            entry.impl(coerce_args(entry.schema, args), base._for(entry.owner))
        return base.result

    def emit(self, event: str, state, payload: Dict[str, Any] = None, session_id=None) -> TurnResult:
        if event not in HOOK_EVENTS:
            raise RegistryError(f"未知事件 {event!r}")
        base = RuntimeContext(self, state, None, session_id)
        for entry in self.registry("hook").entries():
            if entry.event != event:
                continue
            try:
                entry.impl(dict(payload or {}), base._for(entry.owner))
            except Exception as exc:
                base.result.events.append({"event": "hook_error", "source": entry.name, "error": str(exc)})
        return base.result

    def build_ai_context(self, state, session_id=None) -> Dict[str, Any]:
        sections: Dict[str, Any] = {}
        for entry in self.registry("ai_context").entries():
            try:
                data = entry.impl(RuntimeContext(self, state, entry.owner, session_id))
            except Exception as exc:
                data = {"error": str(exc)}
            if data:
                namespace, _, local_name = entry.name.partition(":")
                sections.setdefault(namespace, {})[local_name or entry.name] = data
        return sections


def _namespace_package(name):
    import types

    module = types.ModuleType(name)
    module.__path__ = []
    return module


_default_engine: Optional[Engine] = None


def build_engine(extensions_dir: Optional[str] = DEFAULT_EXTENSIONS_DIR) -> Engine:
    from .builtin import register_all

    engine = Engine()
    engine.register_builtins(register_all)
    if extensions_dir:
        engine.load_extensions(extensions_dir)
    engine.freeze()
    return engine


def get_default_engine() -> Engine:
    global _default_engine
    if _default_engine is None:
        _default_engine = build_engine()
    return _default_engine
