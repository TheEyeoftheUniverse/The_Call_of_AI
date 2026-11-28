"""模组加载与引用完整性校验。"""
import json
from dataclasses import dataclass
from typing import Any, Dict, List


@dataclass
class ModuleIssue:
    path: str
    message: str
    level: str = "error"

    def __str__(self):
        return f"[{self.level}] {self.path}: {self.message}"


class ModuleValidationError(ValueError):
    def __init__(self, module_name: str, issues: List[ModuleIssue]):
        self.module_name = module_name
        self.issues = issues
        lines = "\n".join(f"  {issue}" for issue in issues)
        super().__init__(f"模组 {module_name} 校验失败：\n{lines}")


def read_module_file(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def _dict(value) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    if isinstance(value, list):
        return value
    if value in (None, ""):
        return []
    return [value]


KNOWN_TOP_LEVEL_FIELDS = {
    "module_info", "requires_extensions", "player_defaults", "initial_flags", "model_settable_flags", "rules",
    "texts", "triggers", "locations", "objects", "npcs", "threat_entities", "micro_scenes", "preset_tasks",
    "cross_wall_pairs", "endings",
}

EXTENSIBLE_SECTIONS = ("locations", "objects", "npcs", "threat_entities", "micro_scenes")

_REFERENCE_TYPES = {"location", "ending", "entity", "npc", "threat"}
_NAME_TYPES = {"item", "clue", "flag", "token"}


class _Validator:
    def __init__(self, module_data: Dict[str, Any], engine=None):
        self.m = module_data if isinstance(module_data, dict) else {}
        self.engine = engine
        self.issues: List[ModuleIssue] = []
        self.locations = _dict(self.m.get("locations"))
        self.location_names = {
            str(data.get("name")): key for key, data in self.locations.items() if isinstance(data, dict) and data.get("name")
        }
        self.objects = _dict(self.m.get("objects"))
        self.npcs = _dict(self.m.get("npcs"))
        self.threats = _dict(self.m.get("threat_entities"))
        self.endings = _dict(_dict(self.m.get("endings")).get("ending_conditions"))

    def error(self, path, message):
        self.issues.append(ModuleIssue(path, message, "error"))

    def warn(self, path, message):
        self.issues.append(ModuleIssue(path, message, "warning"))

    def is_location(self, ref) -> bool:
        return isinstance(ref, str) and (ref in self.locations or ref in self.location_names)

    def require_location(self, path, ref):
        if ref in (None, ""):
            return
        if not isinstance(ref, str) or ref not in self.locations:
            self.error(path, f"引用了不存在的地点 key {ref!r}")

    def require_ending(self, path, ref):
        if ref in (None, ""):
            return
        if not isinstance(ref, str) or ref not in self.endings:
            self.error(path, f"引用了不存在的结局 {ref!r}")

    def run(self) -> List[ModuleIssue]:
        info = self.m.get("module_info")
        if not isinstance(info, dict) or not info.get("name"):
            self.error("module_info.name", "缺少模组名称")
        if not self.locations:
            self.error("locations", "模组至少需要一个地点")
        start = _dict(info).get("start_location")
        if not start:
            self.error("module_info.start_location", "必须声明起始地点")
        else:
            self.require_location("module_info.start_location", start)
        for section in ("locations", "objects", "npcs", "threat_entities", "micro_scenes", "preset_tasks", "rules", "texts", "endings", "model_settable_flags"):
            if section in self.m and not isinstance(self.m[section], dict):
                self.error(section, "必须是对象")
        if "triggers" in self.m and not isinstance(self.m["triggers"], list):
            self.error("triggers", "必须是数组")
        self._check_player_defaults()
        if not isinstance(self.m.get("initial_flags", {}), dict):
            self.error("initial_flags", "必须是对象")
        self._check_locations()
        self._check_objects()
        self._check_entities("npcs", self.npcs)
        self._check_entities("threat_entities", self.threats)
        self._check_micro_scenes()
        self._check_preset_tasks()
        for entity in set(self.npcs) & set(self.threats):
            self.error(f"threat_entities.{entity}", "实体名称与 npcs 重复")
        self._check_legacy_fields()
        if self.engine is not None:
            self._check_extensions()
            self._check_fields()
            self._check_dsl()
        return self.issues

    def _check_legacy_fields(self):
        removed = {
            "locations": {"hidden", "reveal_conditions", "is_ending_location", "ending_id", "has_butler"},
            "objects": {"requires", "requires_any", "requires_primary_pursuer_gone", "requires_butler_gone", "requires_npc_absent"},
            "npcs": {"is_primary_pursuer"},
            "threat_entities": {"is_primary_pursuer"},
            "micro_scenes": {"visible_when"},
        }
        for section, fields in removed.items():
            for entry, data in _dict(self.m.get(section)).items():
                for field in _dict(data):
                    if field in fields or (section == "micro_scenes" and field.startswith(("first_enter_", "ending_on_"))):
                        self.error(f"{section}.{entry}.{field}", "旧字段已移除，请使用条件 DSL 与 effects")
        for ending_id, data in self.endings.items():
            base = f"endings.ending_conditions.{ending_id}"
            for field in _dict(data):
                if field in {"trigger", "priority", "hardcoded_text"} or field.startswith("hardcoded_text_"):
                    self.error(f"{base}.{field}", "旧结局字段已移除，请使用 variants 与 effects")
            for field in _dict(_dict(data).get("validation")):
                if field not in {"required", "require_ai_request"}:
                    self.error(f"{base}.validation.{field}", "旧校验字段已移除，请使用 required 条件 DSL")

        def visit(value, path):
            if isinstance(value, dict):
                for key, child in value.items():
                    child_path = f"{path}.{key}" if path else key
                    if key in {"escape_conditions", "pause_advance_when", "primary_pursuer"} or key.startswith("equivalent_"):
                        self.error(child_path, "旧字段已移除")
                    visit(child, child_path)
            elif isinstance(value, list):
                for index, child in enumerate(value):
                    visit(child, f"{path}[{index}]")

        visit(self.m, "")

    def _check_player_defaults(self):
        defaults = self.m.get("player_defaults")
        if defaults is None:
            return
        if not isinstance(defaults, dict):
            self.error("player_defaults", "必须是对象")
            return
        for key in ("san", "san_max", "hp", "hp_max", "mp", "mp_max", "luck"):
            value = defaults.get(key)
            if value is not None and (isinstance(value, bool) or not isinstance(value, int)):
                self.error(f"player_defaults.{key}", "必须是整数")
        skills = defaults.get("skills", {})
        if not isinstance(skills, dict) or any(isinstance(v, bool) or not isinstance(v, int) for v in skills.values()):
            self.error("player_defaults.skills", "必须是 {技能名: 整数} 对象")
        inventory = defaults.get("inventory", [])
        if not isinstance(inventory, list) or not all(isinstance(v, str) and v for v in inventory):
            self.error("player_defaults.inventory", "必须是物品名列表")

    # ---- 扩展依赖与扩展字段 ----

    def _check_extensions(self):
        from .registry import version_satisfies

        required = self.m.get("requires_extensions")
        if required is None:
            return
        if not isinstance(required, dict):
            self.error("requires_extensions", "必须是 {ns: 版本约束} 对象")
            return
        for ns, spec in required.items():
            info = self.engine.extensions.get(ns)
            if info is None:
                broken = [e["error"] for e in self.engine.extension_errors if e.get("extension") == ns]
                detail = f"（加载失败：{broken[0]}）" if broken else ""
                self.error(f"requires_extensions.{ns}", f"缺少扩展 {ns}{detail}")
            elif not version_satisfies(info.version, spec):
                self.error(f"requires_extensions.{ns}", f"扩展 {ns} 版本 {info.version} 不满足 {spec}")

    def _check_field(self, path, key, value):
        registry = self.engine.registry("module_field")
        if not registry.has(key):
            self.error(path, f"字段 {key!r} 带命名空间前缀，但没有扩展注册该字段")
            return
        self._require_ns(path, key)
        try:
            errors = registry.get(key).impl(value, path) or []
        except Exception as exc:
            errors = [f"字段校验器异常：{exc}"]
        for message in errors:
            self.error(path, str(message))

    def _check_fields(self):
        for key, value in self.m.items():
            if ":" in key:
                self._check_field(key, key, value)
            elif key not in KNOWN_TOP_LEVEL_FIELDS:
                self.warn(key, "未知的顶层字段，引擎不会读取")
        for section in EXTENSIBLE_SECTIONS:
            for entry_key, data in _dict(self.m.get(section)).items():
                for key, value in _dict(data).items():
                    if ":" in key:
                        self._check_field(f"{section}.{entry_key}.{key}", key, value)

    def _require_ns(self, path, name):
        """模组用到的带前缀能力，其扩展必须在 requires_extensions 中声明。"""
        if ":" not in str(name):
            return
        ns = str(name).split(":", 1)[0]
        if ns not in _dict(self.m.get("requires_extensions")):
            self.error(path, f"使用了扩展 {ns} 的能力 {name!r}，但 requires_extensions 未声明 {ns}")

    # ---- 条件 / 效果 / 数值来源 ----

    def check_condition(self, path, condition):
        from .conditions import COMBINATORS, normalize

        try:
            node = normalize(condition)
        except ValueError as exc:
            self.error(path, str(exc))
            return
        (name, args), = node.items()
        if name in COMBINATORS:
            for index, child in enumerate(args):
                self.check_condition(f"{path}.{name}[{index}]", child)
            return
        if name == "not":
            self.check_condition(f"{path}.not", args)
            return
        self._check_call(f"{path}.{name}", "condition", name, args)

    def check_effects(self, path, effects):
        from .effects import iter_effects

        try:
            items = list(iter_effects(effects))
        except ValueError as exc:
            self.error(path, str(exc))
            return
        for name, args in items:
            self._check_call(f"{path}.{name}", "effect", name, args)

    def check_value_source(self, path, source):
        if not isinstance(source, dict) or len(source) != 1:
            self.error(path, "数值来源必须是单键对象")
            return
        (name, args), = source.items()
        self._check_call(f"{path}.{name}", "value_source", name, args)

    def _check_call(self, path, category, name, args):
        from .registry import coerce_args

        registry = self.engine.registry(category)
        if not registry.has(name):
            self.error(path, f"未注册的 {category} {name!r}")
            return
        self._require_ns(path, name)
        schema = registry.get(name).schema
        if category == "condition" and name == "stat":
            coerced = coerce_args(schema, args)
            if isinstance(coerced, dict):
                if bool(coerced.get("path")) == ("source" in coerced):
                    self.error(path, "必须且只能声明 path 或 source 之一")
                if "source" in coerced:
                    self.check_value_source(f"{path}.source", coerced["source"])
        if category == "effect" and name == "pursuit":
            coerced = coerce_args(schema, args)
            if isinstance(coerced, dict) and (not isinstance(coerced.get("action"), str) or coerced["action"] not in {"activate", "deactivate"}):
                self.error(f"{path}.action", "只能是 activate 或 deactivate")
        if schema is None:
            return
        args = coerce_args(schema, args)
        if isinstance(schema, str):
            self._check_value(path, schema, args)
            return
        if not isinstance(args, dict):
            self.error(path, "参数必须是对象")
            return
        for key in args:
            if key not in schema:
                self.error(f"{path}.{key}", f"未知参数，可用：{', '.join(schema)}")
        for key, type_name in schema.items():
            if key not in args or args[key] is None:
                if not str(type_name).endswith("?"):
                    self.error(f"{path}.{key}", "缺少必填参数")
                continue
            self._check_value(f"{path}.{key}", type_name, args[key])

    def _check_value(self, path, type_name, value):
        base = str(type_name).rstrip("?")
        if value is None and str(type_name).endswith("?"):
            return
        if base == "any":
            return
        if base == "condition":
            self.check_condition(path, value)
            return
        if base == "effects":
            self.check_effects(path, value)
            return
        if base in _REFERENCE_TYPES or base in _NAME_TYPES:
            values = value if isinstance(value, list) else [value]
            if not values or not all(isinstance(v, str) and v for v in values):
                self.error(path, f"需要 {base} 名称（字符串或字符串列表）")
                return
            for v in values:
                self._require_ref(path, base, v)
            return
        checks = {
            "str": lambda v: isinstance(v, str),
            "int": lambda v: isinstance(v, int) and not isinstance(v, bool),
            "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
            "bool": lambda v: isinstance(v, bool),
            "list": lambda v: isinstance(v, list),
            "dict": lambda v: isinstance(v, dict),
        }
        if not checks[base](value):
            self.error(path, f"类型应为 {base}，实际为 {type(value).__name__}")

    def _require_ref(self, path, kind, ref):
        if not isinstance(ref, str) or not ref:
            self.error(path, f"需要 {kind} 名称字符串")
            return
        if kind == "location":
            self.require_location(path, ref)
        elif kind == "ending":
            self.require_ending(path, ref)
        elif kind == "npc" and ref not in self.npcs:
            self.error(path, f"引用了不存在的 NPC {ref!r}")
        elif kind == "threat" and ref not in self.threats:
            self.error(path, f"引用了不存在的威胁实体 {ref!r}")
        elif kind == "entity" and ref not in self.npcs and ref not in self.threats:
            self.error(path, f"引用了不存在的实体 {ref!r}")

    def _check_dsl(self):
        """新 schema 中所有出现条件 / 效果 / 数值来源的位置。"""
        rules = _dict(self.m.get("rules"))
        for key in ("on_san_zero", "on_hp_zero"):
            rule = rules.get(key)
            if rule is not None:
                rule = _dict(rule)
                self.require_ending(f"rules.{key}.ending", rule.get("ending"))
                if "effects" in rule:
                    self.check_effects(f"rules.{key}.effects", rule["effects"])

        for flag_name, flag_cfg in _dict(self.m.get("model_settable_flags")).items():
            flag_cfg = _dict(flag_cfg)
            if "when" in flag_cfg:
                self.check_condition(f"model_settable_flags.{flag_name}.when", flag_cfg["when"])

        seen_triggers = set()
        for index, trigger in enumerate(_list(self.m.get("triggers"))):
            base = f"triggers[{index}]"
            if not isinstance(trigger, dict):
                self.error(base, "触发器必须是对象")
                continue
            trigger_id = trigger.get("id")
            if not isinstance(trigger_id, str) or not trigger_id:
                self.error(f"{base}.id", "触发器 id 必须是非空字符串")
            else:
                if trigger_id in seen_triggers:
                    self.error(f"{base}.id", f"触发器 id {trigger_id!r} 重复")
                seen_triggers.add(trigger_id)
            self.check_condition(f"{base}.when", trigger.get("when"))
            self.check_effects(f"{base}.effects", trigger.get("effects"))

        for key, data in self.locations.items():
            data = _dict(data)
            for field in ("visible_when", "true_name_when"):
                if field in data:
                    self.check_condition(f"locations.{key}.{field}", data[field])
            if "on_enter" in data:
                on_enter = data["on_enter"]
                if not isinstance(on_enter, dict):
                    self.error(f"locations.{key}.on_enter", "必须是对象")
                else:
                    self.check_condition(f"locations.{key}.on_enter.when", on_enter.get("when"))
                    self.check_effects(f"locations.{key}.on_enter.effects", on_enter.get("effects"))

        for name, data in self.objects.items():
            data = _dict(data)
            if "blocked_when" in data:
                self.check_condition(f"objects.{name}.blocked_when", data["blocked_when"])
            for verb, interaction in _dict(data.get("interactions")).items():
                base = f"objects.{name}.interactions.{verb}"
                interaction = _dict(interaction)
                if "requires_condition" in interaction:
                    self.check_condition(f"{base}.requires_condition", interaction["requires_condition"])
                self.check_effects(f"{base}.effects", interaction.get("effects"))

        for scene_id, data in _dict(self.m.get("micro_scenes")).items():
            data = _dict(data)
            if "when" in data:
                self.check_condition(f"micro_scenes.{scene_id}.when", data["when"])
            self.check_effects(f"micro_scenes.{scene_id}.effects", data.get("effects"))

        for name, data in self.threats.items():
            pursuit = _dict(_dict(data).get("pursuit"))
            if not pursuit:
                continue
            base = f"threat_entities.{name}.pursuit"
            behavior = pursuit.get("behavior")
            if not isinstance(behavior, str):
                self.error(f"{base}.behavior", "必须声明已注册的行为名称")
                continue
            for field, minimum in (("first_move_delay", 0), ("capture_after_rounds", 1)):
                value = pursuit.get(field)
                if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < minimum):
                    self.error(f"{base}.{field}", f"必须是大于等于 {minimum} 的整数")
            if "door_blocks" in pursuit and not isinstance(pursuit["door_blocks"], bool):
                self.error(f"{base}.door_blocks", "必须是布尔值")
            dodge = _dict(pursuit.get("dodge"))
            if "skill" in dodge and (not isinstance(dodge["skill"], str) or not dodge["skill"]):
                self.error(f"{base}.dodge.skill", "必须是非空技能名")
            if "difficulty" in dodge and (not isinstance(dodge["difficulty"], str) or dodge["difficulty"] not in {"普通", "困难", "极难"}):
                self.error(f"{base}.dodge.difficulty", "必须是普通、困难或极难")
            if not self.engine.registry("pursuit_behavior").has(behavior):
                self.error(f"{base}.behavior", f"未注册的 pursuit_behavior {behavior!r}")
            else:
                self._require_ns(f"{base}.behavior", behavior)
            activation = _dict(pursuit.get("activation"))
            for field in ("on_enter",):
                for i, loc in enumerate(_list(activation.get(field))):
                    self.require_location(f"{base}.activation.{field}[{i}]", loc)
            on_action = _dict(activation.get("on_action"))
            for i, loc in enumerate(_list(on_action.get("at"))):
                self.require_location(f"{base}.activation.on_action.at[{i}]", loc)
            if "when" in activation:
                self.check_condition(f"{base}.activation.when", activation["when"])
            if "danger_marker_when" in pursuit:
                self.check_condition(f"{base}.danger_marker_when", pursuit["danger_marker_when"])
            self.check_effects(f"{base}.on_capture.effects", _dict(pursuit.get("on_capture")).get("effects"))

        endings = _dict(self.m.get("endings"))
        for ending_id, data in self.endings.items():
            data = _dict(data)
            base = f"endings.ending_conditions.{ending_id}"
            validation = _dict(data.get("validation"))
            if "required" in validation:
                self.check_condition(f"{base}.validation.required", validation["required"])
            if "effects" in data:
                self.check_effects(f"{base}.effects", data["effects"])
        dimensions = _dict(_dict(endings.get("influence_dimensions")).get("dimensions"))
        for dim, cfg in dimensions.items():
            if "source" in _dict(cfg):
                self.check_value_source(f"endings.influence_dimensions.dimensions.{dim}.source", cfg["source"])

    def _check_locations(self):
        from .location_context import normalize_exit_entry

        for key, data in self.locations.items():
            base = f"locations.{key}"
            if not isinstance(data, dict):
                self.error(base, "地点必须是对象")
                continue
            if not data.get("name"):
                self.error(f"{base}.name", "缺少显示名")
            for index, exit_entry in enumerate(_list(data.get("exits"))):
                target = normalize_exit_entry(exit_entry).get("to")
                if not target:
                    self.error(f"{base}.exits[{index}]", "出口格式无法解析")
                elif not self.is_location(target):
                    self.error(f"{base}.exits[{index}]", f"引用了不存在的地点 {target!r}")

    def _check_objects(self):
        for name, data in self.objects.items():
            base = f"objects.{name}"
            if not isinstance(data, dict):
                self.error(base, "物品必须是对象")
                continue
            self.require_location(f"{base}.location", data.get("location"))
            self.require_location(f"{base}.leads_to", data.get("leads_to"))

    def _check_entities(self, section, entities):
        for name, data in entities.items():
            base = f"{section}.{name}"
            if not isinstance(data, dict):
                self.error(base, "实体必须是对象")
                continue
            self.require_location(f"{base}.location", data.get("location"))
            position = _dict(data.get("position"))
            self.require_location(f"{base}.position.initial_location", position.get("initial_location"))

    def _check_preset_tasks(self):
        for task_id, task in _dict(self.m.get("preset_tasks")).items():
            base = f"preset_tasks.{task_id}"
            if not isinstance(task, dict):
                self.error(base, "预设任务必须是对象")
                continue
            for field in ("target_entity", "target_npc"):
                if task.get(field):
                    self._require_ref(f"{base}.{field}", "threat" if field == "target_entity" else "npc", task[field])
            for field in ("destination", "investigation_location", "bait_location"):
                if task.get(field):
                    self.require_location(f"{base}.{field}", task[field])

    def _check_micro_scenes(self):
        for scene_id, data in _dict(self.m.get("micro_scenes")).items():
            base = f"micro_scenes.{scene_id}"
            if not isinstance(data, dict):
                self.error(base, "微场景必须是对象")
                continue
            self.require_location(f"{base}.parent_location", data.get("parent_location"))


def validate_module(module_data: Dict[str, Any], engine=None) -> List[ModuleIssue]:
    return _Validator(module_data, engine).run()


def errors_of(issues: List[ModuleIssue]) -> List[ModuleIssue]:
    return [issue for issue in issues if issue.level == "error"]
