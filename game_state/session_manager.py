import json
import os
import copy
from collections import deque
from . import coc_rules
from .effects import apply_world_changes
from .module_loader import ModuleValidationError, errors_of, validate_module
from .registry import get_default_engine
from .pursuit import PursuitEngine, default_chase_state, get_configs
from .texts import get_text
from typing import Dict, Any, List, Set, Tuple
from .location_context import (
    DEFAULT_RUNTIME_MEMORY_TEMPLATE,
    build_runtime_location_context,
    get_cross_wall_npcs,
    get_entity_dialogue_guide,
    get_entity_first_appearance,
    get_module_all_entities,
    get_module_npcs,
    get_present_npcs_for_location,
    get_present_threats_for_location,
    normalize_exit_entry,
    normalize_module_data,
)


SAVE_SCHEMA_VERSION = 2


class IncompatibleSaveError(ValueError):
    """存档格式版本与当前引擎不一致，无法继续。"""


def preset_task_eligibility(state: Dict[str, Any], task_cfg: Dict[str, Any], npc_name: str) -> Tuple[bool, str]:
    """预设任务此刻能否启动（与 start_preset_task 同一套门槛）。返回 (可以, 不可以时的原因)。"""
    npc_states = (state or {}).get("world_state", {}).get("npcs", {})
    npc_state = npc_states.get(npc_name, {}) if isinstance(npc_states, dict) else {}
    if not isinstance(npc_state, dict) or not isinstance(task_cfg, dict):
        return False, "任务或人物不存在"
    actor_name = str(task_cfg.get("actor") or "").strip()
    if actor_name and actor_name != npc_name:
        return False, f"{npc_name} 不能执行该任务"
    current_task = npc_state.get("preset_task", {})
    if isinstance(current_task, dict) and current_task.get("task_id"):
        return False, f"{npc_name} 已在执行其他任务"
    requirements = task_cfg.get("requirements", {}) if isinstance(task_cfg.get("requirements"), dict) else {}
    min_trust = float(requirements.get("min_trust", 0.0) or 0.0)
    if float(npc_state.get("trust_level", 0.0) or 0.0) < min_trust:
        return False, f"{npc_name} 还不够信任玩家"
    actor_location = str(requirements.get("actor_location") or "").strip()
    current_location = str(npc_state.get("location") or "").strip()
    kind = str(task_cfg.get("kind") or "").strip()
    staging_location = str(task_cfg.get("staging_location") or "").strip()
    if actor_location and current_location != actor_location and not (kind == "decoy" and staging_location):
        return False, f"{npc_name} 不在能执行该任务的位置"
    player_location_req = str(requirements.get("player_location") or "").strip()
    if player_location_req and str(state.get("current_location") or "").strip() != player_location_req:
        locations = (state.get("module_data") or {}).get("locations") or {}
        name = (locations.get(player_location_req) or {}).get("name") or player_location_req
        return False, f"玩家需要先待在{name}"
    return True, ""


class SessionManager:
    """游戏会话管理器"""

    def __init__(self, default_module_name: str = "default_module", engine=None):
        self.sessions: Dict[str, Dict[str, Any]] = {}
        self.engine = engine or get_default_engine()
        self.pursuit = PursuitEngine(self.engine)
        self._ending_in_progress = set()
        self.module_issues: Dict[str, list] = {}
        self.default_module_name = default_module_name

    def list_modules(self) -> list:
        """列出所有可用模组"""
        modules_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "modules")
        modules = []
        for filename in sorted(os.listdir(modules_dir)):
            if filename.endswith(".json"):
                module_path = os.path.join(modules_dir, filename)
                try:
                    with open(module_path, "r", encoding="utf-8-sig") as f:
                        data = json.load(f)
                    info = data.get("module_info", {})
                    modules.append({
                        "filename": filename[:-5],
                        "name": info.get("name", filename[:-5]),
                        "module_type": info.get("module_type", ""),
                        "description": info.get("description", ""),
                        "opening": info.get("opening", "")
                    })
                except Exception:
                    pass
        return modules

    def _load_module(self, module_name: str = "default_module"):
        """加载模组数据"""
        # 从JSON文件加载模组
        module_path = os.path.join(
            os.path.dirname(os.path.dirname(__file__)),
            "modules",
            f"{module_name}.json"
        )

        try:
            with open(module_path, "r", encoding="utf-8-sig") as f:
                module_data = json.load(f)
            issues = validate_module(module_data, self.engine)
            self.module_issues[module_name] = issues
            errors = errors_of(issues)
            if errors:
                raise ModuleValidationError(module_name, errors)
            return normalize_module_data(module_data)
        except json.JSONDecodeError as e:
            raise ValueError(f"模组JSON格式错误: {e}")

    def create_session(self, session_id: str, module_filename: str = None, custom_profile: Dict[str, Any] = None, character_card: Dict[str, Any] = None):
        """创建新游戏会话。

        custom_profile 若给出（角色卡导出的 profile），取代模组的 player_defaults 作为玩家状态。
        character_card 若给出，将作为完整 COC7 卡存到 sessions[session_id]['character_card']，
        供 AI prompt 拼装层读取背景等扩展字段。两者都需调用方先经 character_card.validate_card 校验。
        """
        module_filename = module_filename or self.default_module_name
        module_data = self._load_module(module_filename)
        initial_location = self._get_initial_location(module_data)

        self.sessions[session_id] = {
            "session_id": session_id,
            "module_filename": module_filename,
            "module_data": module_data,
            "current_location": initial_location,
            "round_count": 0,
            "model_turn_count": 0,
            "save_schema_version": SAVE_SCHEMA_VERSION,
            "player": self._build_default_player_state(module_data, custom_profile),
            "world_state": {
                "clues_found": [],
                "npcs": self._build_initial_npc_state(module_data),
                "triggered_sanchecks": [],
                "follow_arrival_seen": {},
                "flags": copy.deepcopy(module_data.get("initial_flags") or {}),
                "ext": {},
            },

            "influence_dimensions": self._build_default_influence_dimensions(module_data),

            # 三层AI的上下文
            "rhythm_context": [],  # 节奏AI保存游戏状态变化
            "narrative_history": deque(),  # 文案AI保存每轮历史总结，长期保留供摘要回放
            "visited_locations": [initial_location],  # 已访问过的location key列表
        }
        if character_card:
            self.sessions[session_id]["character_card"] = copy.deepcopy(character_card)
        state = self.sessions[session_id]
        self._ensure_runtime_defaults(state, module_data)
        self._consume_turn_result(state, self.engine.emit("session_created", state, {"session_id": session_id}))

    def _get_initial_location(self, module_data: Dict[str, Any]) -> str:
        configured = (module_data.get("module_info") or {}).get("start_location")
        if configured not in (module_data.get("locations") or {}):
            raise ValueError(f"模组 module_info.start_location 无效: {configured!r}")
        return configured

    def _build_initial_npc_state(self, module_data: Dict[str, Any]) -> Dict[str, Any]:
        """根据模组NPC定义生成初始世界状态"""
        npc_states = {}
        module_npcs = get_module_npcs(module_data)
        pursuit_configs = get_configs(module_data)
        for npc_name, npc_data in get_module_all_entities(module_data).items():
            trust_module = npc_data.get("trust") if isinstance(npc_data.get("trust"), dict) else {}
            initial_trust = float(trust_module.get("initial", 0.0) or 0.0)
            memory_module = npc_data.get("memory") if isinstance(npc_data.get("memory"), dict) else None
            companion_module = npc_data.get("companion") if isinstance(npc_data.get("companion"), dict) else None
            soft_state_module = npc_data.get("soft_state") if isinstance(npc_data.get("soft_state"), dict) else None
            npc_states[npc_name] = {
                "attitude": npc_data.get("initial_attitude", "中立"),
                "relationship": {
                    "trust": round(initial_trust, 2),
                },
                "trust_level": round(initial_trust, 2),
                "memory": self._build_initial_npc_memory(memory_module),
                "memory_long_term": self._build_initial_npc_long_term_memory(memory_module),
                "preset_task": {},
                "preset_task_history": [],
            }
            initial_location = str(
                npc_data.get("location")
                or ((npc_data.get("position") or {}).get("initial_location") if isinstance(npc_data.get("position"), dict) else "")
                or ""
            ).strip()
            if initial_location:
                npc_states[npc_name]["location"] = initial_location
            if soft_state_module:
                npc_states[npc_name]["soft_state"] = self._build_initial_soft_state(soft_state_module)
            if npc_name in pursuit_configs:
                npc_states[npc_name]["chase_state"] = default_chase_state()
            if companion_module and npc_name in module_npcs:
                default_mode = str(companion_module.get("default_mode") or "wait").strip() or "wait"
                npc_states[npc_name]["companion_mode"] = default_mode
                npc_states[npc_name]["companion_state"] = default_mode
                npc_states[npc_name]["companion_task"] = {}
        return npc_states

    def _build_initial_npc_memory(self, memory_module: Dict[str, Any] = None) -> Dict[str, Any]:
        runtime_memory = copy.deepcopy(DEFAULT_RUNTIME_MEMORY_TEMPLATE)
        if isinstance(memory_module, dict):
            runtime_defaults = memory_module.get("runtime_defaults", {})
            if isinstance(runtime_defaults, dict):
                for key, value in runtime_defaults.items():
                    runtime_memory[key] = copy.deepcopy(value)
        return runtime_memory

    def _build_initial_npc_long_term_memory(self, memory_module: Dict[str, Any] = None) -> Dict[str, Any]:
        if not isinstance(memory_module, dict):
            return {}
        long_term = memory_module.get("long_term", {})
        return copy.deepcopy(long_term) if isinstance(long_term, dict) else {}

    def _build_initial_soft_state(self, soft_state_module: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "tag": str(soft_state_module.get("initial_tag") or "neutral").strip() or "neutral",
            "summary": str(soft_state_module.get("initial_summary") or "").strip(),
            "updated_round": 0,
        }

    def _sync_single_npc_runtime_state(self, npc_state: Dict[str, Any], npc_data: Dict[str, Any] = None):
        if not isinstance(npc_state, dict):
            return

        npc_data = npc_data if isinstance(npc_data, dict) else {}
        trust_cfg = npc_data.get("trust") if isinstance(npc_data.get("trust"), dict) else {}
        relationship = npc_state.get("relationship")
        if not isinstance(relationship, dict):
            relationship = {}
            npc_state["relationship"] = relationship
        trust_value = npc_state.get("trust_level", relationship.get("trust", trust_cfg.get("initial", 0.0)))
        trust_value = round(float(trust_value or 0.0), 2)
        relationship["trust"] = trust_value
        npc_state["trust_level"] = trust_value

        memory_cfg = npc_data.get("memory") if isinstance(npc_data.get("memory"), dict) else None
        if not isinstance(npc_state.get("memory"), dict):
            npc_state["memory"] = self._build_initial_npc_memory(memory_cfg)
        if "memory_long_term" not in npc_state or not isinstance(npc_state.get("memory_long_term"), dict):
            npc_state["memory_long_term"] = self._build_initial_npc_long_term_memory(memory_cfg)

        soft_state_cfg = npc_data.get("soft_state") if isinstance(npc_data.get("soft_state"), dict) else None
        if soft_state_cfg:
            soft_state = npc_state.get("soft_state")
            if not isinstance(soft_state, dict):
                soft_state = self._build_initial_soft_state(soft_state_cfg)
                npc_state["soft_state"] = soft_state
            soft_state.setdefault("tag", str(soft_state_cfg.get("initial_tag") or "neutral").strip() or "neutral")
            soft_state.setdefault("summary", str(soft_state_cfg.get("initial_summary") or "").strip())
            soft_state.setdefault("updated_round", 0)

        companion_cfg = npc_data.get("companion") if isinstance(npc_data.get("companion"), dict) else None
        if companion_cfg:
            default_mode = str(companion_cfg.get("default_mode") or "wait").strip() or "wait"
            companion_mode = str(npc_state.get("companion_mode") or npc_state.get("companion_state") or default_mode).strip() or default_mode
            npc_state["companion_mode"] = companion_mode
            npc_state["companion_state"] = companion_mode
            companion_task = npc_state.get("companion_task")
            if not isinstance(companion_task, dict):
                npc_state["companion_task"] = {}

        if not isinstance(npc_state.get("preset_task"), dict):
            npc_state["preset_task"] = {}
        if not isinstance(npc_state.get("preset_task_history"), list):
            npc_state["preset_task_history"] = []

    def _get_module_preset_tasks(self, module_data: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(module_data, dict):
            return {}
        preset_tasks = module_data.get("preset_tasks", {})
        return preset_tasks if isinstance(preset_tasks, dict) else {}

    def _get_module_micro_scenes(self, module_data: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(module_data, dict):
            return {}
        micro_scenes = module_data.get("micro_scenes", {})
        return micro_scenes if isinstance(micro_scenes, dict) else {}

    def _append_preset_task_history(self, npc_state: Dict[str, Any], entry: Dict[str, Any]):
        if not isinstance(npc_state, dict) or not isinstance(entry, dict):
            return
        history = npc_state.setdefault("preset_task_history", [])
        if not isinstance(history, list):
            history = []
            npc_state["preset_task_history"] = history
        history.append(copy.deepcopy(entry))

    def _is_player_movement_restricted_by_pursuer_state(self, state: Dict[str, Any]) -> bool:
        return isinstance(state, dict) and self.pursuit.active(state)

    def _is_micro_scene_visible(self, state: Dict[str, Any], micro_scene_cfg: Dict[str, Any]) -> bool:
        if not isinstance(state, dict) or not isinstance(micro_scene_cfg, dict):
            return False
        parent_location = str(micro_scene_cfg.get("parent_location") or "").strip()
        current_location = str(state.get("current_location") or "").strip()
        if not parent_location or current_location != parent_location:
            return False
        return self.engine.evaluate(micro_scene_cfg.get("when"), state)

    def _build_first_entry_block_config(self, entry_cfg: Dict[str, Any], entity: str = None) -> Dict[str, Any]:
        entry_cfg = entry_cfg if isinstance(entry_cfg, dict) else {}
        first_entry = entry_cfg.get("first_entry_blocked", {})
        if not isinstance(first_entry, dict):
            return {}
        flag = str(first_entry.get("flag") or "").strip()
        text = str(first_entry.get("text") or "").strip()
        if not text or (not flag and not entity):
            return {}

        mode = str(first_entry.get("mode") or "block").strip().lower()
        if mode != "warn_only":
            mode = "block"

        def _str_list(value):
            values = [value] if isinstance(value, str) else (value if isinstance(value, list) else [])
            return [str(v or "").strip() for v in values if str(v or "").strip()]

        set_flags = first_entry.get("set_flags", {})
        return {
            "flag": flag,
            "entity": entity,
            "text": text,
            "mode": mode,
            "reason_flag": str(first_entry.get("reason_flag") or "").strip(),
            "reason_value": str(first_entry.get("reason_value") or "").strip(),
            "requires_current_location": _str_list(first_entry.get("requires_current_location")),
            "visited_locations_on_block": _str_list(first_entry.get("visited_locations_on_block")),
            "set_flags": copy.deepcopy(set_flags) if isinstance(set_flags, dict) else {},
        }

    def _consume_first_entry_block(
        self,
        state: Dict[str, Any],
        block_cfg: Dict[str, Any],
        *,
        current_location: str = "",
    ) -> str:
        if not isinstance(state, dict) or not isinstance(block_cfg, dict):
            return ""
        if not block_cfg.get("flag") and not block_cfg.get("entity"):
            return ""

        active_location = str(current_location or state.get("current_location") or "").strip()
        required_locations = block_cfg.get("requires_current_location", [])
        if isinstance(required_locations, list) and required_locations and active_location not in required_locations:
            return ""

        world_state = state.setdefault("world_state", {})
        flags = world_state.setdefault("flags", {})
        flag = str(block_cfg.get("flag") or "").strip()
        entity = block_cfg.get("entity")
        warnings = world_state.setdefault("pursuit_warnings_shown", []) if entity and not flag else []
        if (flag and flags.get(flag)) or (entity and not flag and entity in warnings):
            return ""

        if flag:
            flags[flag] = True
        elif entity:
            warnings.append(entity)
        reason_flag = str(block_cfg.get("reason_flag") or "").strip()
        reason_value = str(block_cfg.get("reason_value") or "").strip()
        if reason_flag and reason_value:
            flags[reason_flag] = reason_value

        set_flags = block_cfg.get("set_flags", {})
        if isinstance(set_flags, dict) and set_flags:
            flags.update(copy.deepcopy(set_flags))

        visited = state.setdefault("visited_locations", [])
        for location_key in block_cfg.get("visited_locations_on_block", []):
            if location_key not in visited:
                visited.append(location_key)

        text = str(block_cfg.get("text") or "").strip()
        return self._render_text_template(text, entity_name=entity).strip() if entity else text

    def _get_location_first_entry_block_config(self, state: Dict[str, Any], target_key: str) -> Dict[str, Any]:
        if not isinstance(state, dict):
            return {}
        module_data = state.get("module_data", {}) if isinstance(state.get("module_data"), dict) else {}
        locations = module_data.get("locations", {}) if isinstance(module_data.get("locations"), dict) else {}
        location_cfg = locations.get(target_key, {}) if isinstance(locations.get(target_key), dict) else {}
        entries = []
        for eid, config in get_configs(module_data).items():
            activation = config.get("activation", {})
            if self.pursuit.active(state, eid) or target_key not in activation.get("on_enter", []):
                continue
            if not self.engine.evaluate(activation.get("when"), state):
                continue
            warning = self._build_first_entry_block_config(
                {"first_entry_blocked": activation.get("first_entry_warning", {})}, entity=eid,
            )
            if warning:
                entries.append(warning)
        location_block = self._build_first_entry_block_config(location_cfg)
        if location_block:
            entries.append(location_block)
        if len(entries) == 1:
            return entries[0]
        return {"entries": entries} if entries else {}

    def get_available_micro_scenes(self, session_id: str) -> Dict[str, Dict[str, Any]]:
        state = self.sessions.get(session_id)
        if not state:
            return {}
        self._ensure_runtime_defaults(state)
        module_data = self.get_module_data(session_id)
        available = {}
        for micro_scene_id, cfg in self._get_module_micro_scenes(module_data).items():
            if not isinstance(cfg, dict):
                continue
            if self._is_micro_scene_visible(state, cfg):
                available[micro_scene_id] = copy.deepcopy(cfg)
        return available

    def enter_micro_scene(self, session_id: str, micro_scene_id: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {"success": False, "message": "会话不存在"}

        self._ensure_runtime_defaults(state)
        module_data = self.get_module_data(session_id)
        micro_scenes = self._get_module_micro_scenes(module_data)
        micro_scene = micro_scenes.get(micro_scene_id, {}) if isinstance(micro_scenes.get(micro_scene_id), dict) else {}
        if not micro_scene:
            return {"success": False, "message": "微场景不存在"}
        if not self._is_micro_scene_visible(state, micro_scene):
            return {"success": False, "message": "当前无法进入该微场景"}

        warning_text = self._consume_first_entry_block(
            state,
            self._build_first_entry_block_config(micro_scene),
        )
        if warning_text:
            return {
                "success": True,
                "warning_only": True,
                "micro_scene_id": micro_scene_id,
                "message": warning_text,
            }

        rhythm_result = {"world_changes": {}}
        self.update_state(session_id, rhythm_result)
        ending = self.resolve_turn_ending(session_id, rhythm_result, micro_scene_id=micro_scene_id)
        if ending:
            return {
                "success": True,
                "ending_triggered": True,
                "micro_scene_id": micro_scene_id,
                "ending_id": ending["ending_id"],
                "message": ending["text"],
            }

        message = str(micro_scene.get("description") or "").strip()
        notes = " ".join(rhythm_result.get("effect_notes", []))
        return {
            "success": True,
            "micro_scene_id": micro_scene_id,
            "message": " ".join(part for part in (message, notes) if part),
        }

    def _find_awaiting_cooperative_handoff(self, state: Dict[str, Any]) -> tuple[str, Dict[str, Any]]:
        if not isinstance(state, dict):
            return "", {}
        npc_states = state.get("world_state", {}).get("npcs", {})
        if not isinstance(npc_states, dict):
            return "", {}
        for npc_name, npc_state in npc_states.items():
            if not isinstance(npc_state, dict):
                continue
            preset_task = npc_state.get("preset_task", {})
            if not isinstance(preset_task, dict):
                continue
            if (
                str(preset_task.get("kind") or "").strip() == "cooperative_escape"
                and str(preset_task.get("phase") or "").strip() == "await_handoff"
            ):
                return npc_name, npc_state
        return "", {}

    def _render_text_template(self, template: str, **kwargs) -> str:
        rendered = str(template or "")
        for key, value in kwargs.items():
            rendered = rendered.replace("{" + key + "}", str(value or ""))
        return rendered

    def _build_default_influence_dimensions(self, module_data: Dict[str, Any]) -> Dict[str, Any]:
        dims_cfg = ((module_data or {}).get("endings") or {}).get("influence_dimensions", {}).get("dimensions", {})
        if not isinstance(dims_cfg, dict):
            return {}
        return {
            name: copy.deepcopy(cfg.get("default")) if isinstance(cfg, dict) else None
            for name, cfg in dims_cfg.items()
        }

    def _ensure_runtime_defaults(self, state: Dict[str, Any], module_data: Dict[str, Any] = None):
        if not isinstance(state, dict):
            return

        module_data = module_data or state.get("module_data") or {}
        state.setdefault("model_turn_count", 0)
        world_state = state.setdefault("world_state", {})
        if not isinstance(world_state.get("ext"), dict):
            world_state["ext"] = {}
        npc_states = world_state.setdefault("npcs", {})
        follow_arrival_seen = world_state.setdefault("follow_arrival_seen", {})
        if not isinstance(follow_arrival_seen, dict):
            follow_arrival_seen = {}
            world_state["follow_arrival_seen"] = follow_arrival_seen
        valid_locations = set((module_data.get("locations") or {}).keys()) if isinstance(module_data, dict) else set()
        normalized_follow_seen = {}
        for npc_name, seen_locations in follow_arrival_seen.items():
            if not npc_name:
                continue
            values = seen_locations if isinstance(seen_locations, list) else [seen_locations]
            cleaned = []
            for location_key in values:
                key = str(location_key or "").strip()
                if not key:
                    continue
                if valid_locations and key not in valid_locations:
                    continue
                if key not in cleaned:
                    cleaned.append(key)
            normalized_follow_seen[str(npc_name)] = cleaned
        world_state["follow_arrival_seen"] = normalized_follow_seen
        module_npcs_map = get_module_all_entities(module_data) if isinstance(module_data, dict) else {}
        pursuit_configs = get_configs(module_data)

        for npc_name, npc_data in module_npcs_map.items():
            runtime_state = npc_states.setdefault(npc_name, {})
            if not isinstance(runtime_state, dict):
                runtime_state = {}
                npc_states[npc_name] = runtime_state
            runtime_state.setdefault("attitude", npc_data.get("initial_attitude", "中立"))
            initial_location = str(
                npc_data.get("location")
                or ((npc_data.get("position") or {}).get("initial_location") if isinstance(npc_data.get("position"), dict) else "")
                or ""
            ).strip()
            if initial_location:
                runtime_state.setdefault("location", initial_location)
            self._sync_single_npc_runtime_state(runtime_state, npc_data)
            if npc_name in pursuit_configs and not isinstance(runtime_state.get("chase_state"), dict):
                runtime_state["chase_state"] = default_chase_state()

        self.pursuit.ensure_state(state)
        self._sync_influence_dimensions(state)

    def _sync_influence_dimensions(self, state: Dict[str, Any]):
        if not isinstance(state, dict):
            return

        _mod = state.get("module_data") or {}
        influence = state.setdefault("influence_dimensions", self._build_default_influence_dimensions(_mod))
        for key, value in self._build_default_influence_dimensions(_mod).items():
            influence.setdefault(key, value)

        dim_configs = _mod.get("endings", {}).get("influence_dimensions", {}).get("dimensions", {})
        if not isinstance(dim_configs, dict):
            return

        for dim_name, dim_cfg in dim_configs.items():
            if not isinstance(dim_cfg, dict) or "source" not in dim_cfg:
                continue
            default = dim_cfg.get("default")
            value = self.engine.value(dim_cfg["source"], state)
            if isinstance(default, bool):
                influence[dim_name] = bool(value)
            elif isinstance(default, (int, float)) and not (isinstance(value, (int, float)) and not isinstance(value, bool)):
                influence[dim_name] = default
            else:
                influence[dim_name] = default if value is None else value

    def is_pursuit_active(self, session_id: str, eid: str = None) -> bool:
        state = self.sessions.get(session_id)
        return bool(state) and self.pursuit.active(state, eid)

    def get_pursuit_contexts(self, session_id: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        return copy.deepcopy(self.pursuit.contexts(state)) if state else {}

    def evaluate_pursuit_activation(self, session_id: str, target_location: str = None, player_input: str = "") -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {}
        return self.pursuit.activation_changes(state, target_location, player_input)

    def _task_target_entities(self, state: Dict[str, Any], task: Dict[str, Any]) -> List[str]:
        target = str(task.get("target_entity") or "").strip()
        if target:
            return [target]
        if "target_entities" in task:
            return list(dict.fromkeys(task["target_entities"]))
        return [eid for eid in get_configs(state.get("module_data", {})) if self.pursuit.active(state, eid)]

    def _retarget_pursuers(self, state: Dict[str, Any], entities: List[str], target: str, *,
                           status: str = "alerted", activation_round=None,
                           target_location: str = None, location: str = None) -> Dict[str, Any]:
        self.pursuit.ensure_state(state)
        configs = get_configs(state.get("module_data", {}))
        changes = {}
        for eid in entities:
            if self._current_ending(state):
                break
            if eid not in configs:
                continue
            if not self.pursuit.active(state, eid):
                ending = self._consume_turn_result(state, self.pursuit.apply_actions(state, [
                    {"entity": eid, "action": "activate"}
                ]))
                if ending:
                    break
            runtime = state["world_state"]["npcs"][eid]
            chase = runtime["chase_state"]
            chase.update({
                "active": True, "status": status, "target": target,
                "activation_round": activation_round, "same_location_rounds": 0,
                "blocked_at": None,
                "last_target_location": target_location or self._resolve_entity_location_from_state(state, target),
            })
            if location:
                runtime["location"] = location
            changes = self._merge_runtime_changes(changes, {
                "npc_updates": {eid: {"location": runtime.get("location", ""), "chase_state": copy.deepcopy(chase)}}
            })
        return changes

    def _resolve_entity_location_from_state(self, state: Dict[str, Any], entity_name: str) -> str:
        if not isinstance(state, dict):
            return ""
        entity_name = str(entity_name or "").strip()
        if not entity_name:
            return ""
        if entity_name == "player":
            return str(state.get("current_location") or "").strip()
        world_npcs = state.get("world_state", {}).get("npcs", {})
        npc_state = world_npcs.get(entity_name, {}) if isinstance(world_npcs, dict) else {}
        return str(npc_state.get("location") or "").strip()

    def _merge_runtime_changes(self, base: Dict[str, Any], incoming: Dict[str, Any]) -> Dict[str, Any]:
        base = copy.deepcopy(base) if isinstance(base, dict) else {}
        incoming = incoming if isinstance(incoming, dict) else {}
        for key, value in incoming.items():
            if isinstance(value, dict) and isinstance(base.get(key), dict):
                base[key] = self._merge_runtime_changes(base[key], value)
            elif isinstance(value, list) and isinstance(base.get(key), list):
                merged = list(base[key])
                for item in value:
                    if item not in merged:
                        merged.append(item)
                base[key] = merged
            else:
                base[key] = copy.deepcopy(value)
        return base

    def _find_shortest_path(
        self,
        module_data: Dict[str, Any],
        start: str,
        destination: str,
        blocked_edges: Set[tuple] = None,
    ) -> List[str]:
        if not start or not destination or start == destination:
            return [start] if start else []
        graph = self._get_adjacency_graph(module_data)
        if start not in graph or destination not in graph:
            return []
        blocked_edges = blocked_edges if isinstance(blocked_edges, set) else set()
        queue = deque([[start]])
        visited = {start}
        while queue:
            path = queue.popleft()
            node = path[-1]
            for neighbor in graph.get(node, []):
                if (node, neighbor) in blocked_edges:
                    continue
                if neighbor in visited:
                    continue
                next_path = path + [neighbor]
                if neighbor == destination:
                    return next_path
                visited.add(neighbor)
                queue.append(next_path)
        return []

    def _advance_companion_tasks(self, state: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(state, dict):
            return {}

        module_data = state.get("module_data", {})
        session_id = str(state.get("session_id") or "").strip()
        locked_exits = self._get_locked_exits(session_id) if session_id else set()
        npc_states = state.get("world_state", {}).get("npcs", {})
        module_npcs = get_module_npcs(module_data)
        changes: Dict[str, Any] = {}

        for npc_name, npc_cfg in module_npcs.items():
            if self._current_ending(state):
                break
            npc_runtime = npc_states.get(npc_name, {})
            if not isinstance(npc_runtime, dict):
                continue
            mode = str(npc_runtime.get("companion_mode") or npc_runtime.get("companion_state") or "").strip()
            task = npc_runtime.get("companion_task", {})
            if not isinstance(task, dict):
                task = {}
                npc_runtime["companion_task"] = task

            if mode == "follow":
                target_entity = str(task.get("target_entity") or "player").strip() or "player"
                lag = max(0, int(task.get("lag", 0) or 0))
                target_location = self._resolve_entity_location_from_state(state, target_entity)
                if self._coerce_companion_flag(task.get("awaiting_exit_release")):
                    if target_location and target_location == str(npc_runtime.get("location") or "").strip():
                        task["awaiting_exit_release"] = False
                    else:
                        continue
                desired_location = target_location
                if lag > 0:
                    desired_location = str(task.get("last_target_location") or "").strip()
                    task["last_target_location"] = target_location
                if desired_location and desired_location != npc_runtime.get("location"):
                    npc_runtime["location"] = desired_location
                    changes = self._merge_runtime_changes(changes, {"npc_locations": {npc_name: desired_location}})
                continue

            if mode != "bait":
                continue

            destination = str(task.get("destination") or "").strip()
            target_entities = self._task_target_entities(state, task)
            task["target_entities"] = target_entities
            current_location = str(npc_runtime.get("location") or "").strip()
            if not destination or destination not in module_data.get("locations", {}):
                continue

            if current_location and current_location != destination:
                path = self._find_shortest_path(module_data, current_location, destination, blocked_edges=locked_exits)
                if len(path) >= 2:
                    next_location = path[1]
                    npc_runtime["location"] = next_location
                    changes = self._merge_runtime_changes(changes, {"npc_locations": {npc_name: next_location}})

            pursuit_configs = get_configs(module_data)
            for target_entity in target_entities:
                if self._current_ending(state):
                    break
                if target_entity in pursuit_configs:
                    chase = npc_states[target_entity]["chase_state"]
                    if not chase.get("active") or chase.get("status") == "blocked" or chase.get("target") != npc_name:
                        changes = self._merge_runtime_changes(changes, self._retarget_pursuers(
                            state, [target_entity], npc_name,
                            status="pursuing" if chase.get("status") == "blocked" else "alerted",
                        ))
                else:
                    target_runtime = npc_states.get(target_entity)
                    if isinstance(target_runtime, dict):
                        follow_task = target_runtime.get("companion_task", {})
                        if target_runtime.get("companion_mode") == "follow" and follow_task.get("target_entity") == npc_name:
                            continue
                        target_runtime["companion_mode"] = "follow"
                        target_runtime["companion_state"] = "follow"
                        target_runtime["companion_task"] = {
                            "type": "follow",
                            "target_entity": npc_name,
                            "lag": max(0, int(task.get("target_follow_lag", 1) or 1)),
                            "last_target_location": None,
                        }
                        changes = self._merge_runtime_changes(changes, {
                            "npc_updates": {target_entity: {
                                "companion_mode": "follow", "companion_state": "follow",
                                "companion_task": copy.deepcopy(target_runtime["companion_task"]),
                            }}
                        })

        return changes

    def _finalize_companion_tasks(self, state: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(state, dict):
            return {}
        module_data = state.get("module_data", {})
        configs = get_configs(module_data)
        npc_states = state.get("world_state", {}).get("npcs", {})
        changes: Dict[str, Any] = {}
        for npc_name, npc_runtime in npc_states.items():
            if not isinstance(npc_runtime, dict) or npc_runtime.get("companion_mode") != "bait":
                continue
            task = npc_runtime.get("companion_task", {})
            if not isinstance(task, dict):
                continue
            destination = str(task.get("destination") or "").strip()
            targets = self._task_target_entities(state, task)
            if not destination or not targets or npc_runtime.get("location") != destination:
                continue
            if not all(
                self._resolve_entity_location_from_state(state, eid) == destination
                or (eid in configs and npc_states[eid]["chase_state"].get("blocked_at") == destination)
                for eid in targets
            ):
                continue
            npc_runtime["companion_mode"] = str(task.get("on_complete_self") or "wait").strip() or "wait"
            npc_runtime["companion_state"] = npc_runtime["companion_mode"]
            npc_runtime["companion_task"] = {}
            changes = self._merge_runtime_changes(changes, {"npc_updates": {npc_name: {
                "companion_mode": npc_runtime["companion_mode"],
                "companion_state": npc_runtime["companion_state"], "companion_task": {},
            }}})
            for eid in targets:
                runtime = npc_states.get(eid)
                if not isinstance(runtime, dict):
                    continue
                if eid in configs:
                    has_door = module_data.get("locations", {}).get(destination, {}).get("has_door")
                    if has_door and configs[eid].get("door_blocks", True):
                        runtime["location"] = destination
                        runtime["chase_state"].update({
                            "active": True, "status": "blocked", "target": None,
                            "activation_round": None, "last_target_location": destination,
                            "same_location_rounds": 0, "blocked_at": destination,
                        })
                    else:
                        self._consume_turn_result(state, self.pursuit.apply_actions(state, [
                            {"entity": eid, "action": "deactivate"}
                        ]))
                    update = {"location": runtime.get("location", ""), "chase_state": copy.deepcopy(runtime["chase_state"])}
                else:
                    runtime["companion_mode"] = str(task.get("on_complete_target") or "wait").strip() or "wait"
                    runtime["companion_state"] = runtime["companion_mode"]
                    runtime["companion_task"] = {}
                    update = {
                        "companion_mode": runtime["companion_mode"],
                        "companion_state": runtime["companion_state"], "companion_task": {},
                    }
                changes = self._merge_runtime_changes(changes, {"npc_updates": {eid: update}})
        return changes

    def _apply_opens_flag_on_leave(self, state: Dict[str, Any]):
        """同伴离开自己的房间(出门或转为 follow)后,由程序补上模组声明的开门标记。"""
        if not isinstance(state, dict):
            return
        module_data = state.get("module_data", {})
        module_npcs = get_module_npcs(module_data)
        npc_states = state.get("world_state", {}).get("npcs", {})
        flags = state.setdefault("world_state", {}).setdefault("flags", {})
        for npc_name, npc_cfg in module_npcs.items():
            companion = npc_cfg.get("companion") if isinstance(npc_cfg, dict) else None
            if not isinstance(companion, dict):
                continue
            flag_name = companion.get("opens_flag_on_leave")
            if not flag_name or flags.get(flag_name):
                continue
            runtime = npc_states.get(npc_name) if isinstance(npc_states.get(npc_name), dict) else {}
            home = str(npc_cfg.get("location") or "")
            current = str(runtime.get("location") or home)
            mode = str(runtime.get("companion_mode") or runtime.get("companion_state") or "").strip()
            if (home and current != home) or mode == "follow":
                flags[flag_name] = True

    def start_preset_task(self, session_id: str, npc_name: str, task_id: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {"success": False, "message": "会话不存在"}

        self._ensure_runtime_defaults(state)
        module_data = self.get_module_data(session_id)
        preset_tasks = self._get_module_preset_tasks(module_data)
        task_cfg = preset_tasks.get(task_id, {})
        if not isinstance(task_cfg, dict):
            return {"success": False, "message": "预设任务不存在"}

        npc_states = state.get("world_state", {}).get("npcs", {})
        npc_state = npc_states.get(npc_name, {}) if isinstance(npc_states, dict) else {}
        if not isinstance(npc_state, dict):
            return {"success": False, "message": f"NPC {npc_name} 不存在"}

        eligible, reason = preset_task_eligibility(state, task_cfg, npc_name)
        if not eligible:
            return {"success": False, "message": reason}

        current_location = str(npc_state.get("location") or "").strip()
        kind = str(task_cfg.get("kind") or "").strip()
        started_round = int(state.get("round_count", 0) or 0)
        preset_task: Dict[str, Any]
        if kind == "solo_search":
            staging_location = str(task_cfg.get("staging_location") or "").strip()
            if staging_location:
                npc_state["location"] = staging_location
            preset_task = {
                "task_id": task_id,
                "kind": kind,
                "status": "running",
                "phase": "scheduled",
                "rounds_left": max(1, int(task_cfg.get("duration_rounds", 1) or 1)),
                "return_to": str(task_cfg.get("return_to") or current_location).strip() or current_location,
                "started_round": started_round,
            }
        elif kind == "cooperative_escape":
            failure_cfg = task_cfg.get("failure", {}) if isinstance(task_cfg.get("failure"), dict) else {}
            preset_task = {
                "task_id": task_id,
                "kind": kind,
                "status": "running",
                "phase": "scheduled",
                "staging_location": str(task_cfg.get("staging_location") or "").strip(),
                "target_entities": self._task_target_entities(state, task_cfg),
                "return_to": str(failure_cfg.get("return_to") or current_location).strip() or current_location,
                "started_round": started_round,
            }
        elif kind == "decoy":
            staging_location = str(task_cfg.get("staging_location") or "").strip()
            # NPC 瞬移到 staging_location
            if staging_location:
                npc_state["location"] = staging_location
            npc_state["companion_mode"] = "wait"
            npc_state["companion_state"] = "wait"
            npc_state["companion_task"] = {}
            npc_state["preset_task"] = {}
            target_entities = self._task_target_entities(state, task_cfg)
            decoy_changes = self._retarget_pursuers(
                state, target_entities, npc_name, target_location=staging_location,
                location=staging_location,
            )
            # 诱饵躲回有门的房间：追猎者停在门外守着她（与玩家躲进主卧同一种「门外守候」状态），
            # 而不是和她待在同一个房间里
            staging_cfg = (module_data.get("locations") or {}).get(staging_location) or {}
            if staging_cfg.get("has_door"):
                for eid in target_entities:
                    chase = (npc_states.get(eid) or {}).get("chase_state")
                    if isinstance(chase, dict) and chase.get("active"):
                        chase.update({"status": "blocked", "blocked_at": staging_location})
                        decoy_changes = self._merge_runtime_changes(decoy_changes, {
                            "npc_updates": {eid: {"chase_state": copy.deepcopy(chase)}}
                        })
            if self._current_ending(state):
                return {"success": True, "task_id": task_id, "preset_task": {}, "changes": decoy_changes, "ending_triggered": True}
            # set_flags
            on_complete_cfg = task_cfg.get("on_complete", {}) if isinstance(task_cfg.get("on_complete"), dict) else {}
            set_flags = on_complete_cfg.get("set_flags", {}) if isinstance(on_complete_cfg.get("set_flags"), dict) else {}
            if set_flags:
                state.setdefault("world_state", {}).setdefault("flags", {}).update(copy.deepcopy(set_flags))
                decoy_changes = self._merge_runtime_changes(decoy_changes, {"flags": copy.deepcopy(set_flags)})
            _note = str(task_cfg.get("on_start_note") or "").strip()
            if _note:
                decoy_changes["movement_note"] = _note
            decoy_changes = self._merge_runtime_changes(decoy_changes, {
                "npc_updates": {
                    npc_name: {
                        "location": npc_state.get("location", ""),
                        "companion_mode": "wait",
                        "companion_state": "wait",
                        "companion_task": {},
                        "preset_task": {},
                    }
                }
            })
            self._append_preset_task_history(
                npc_state,
                {"round": started_round, "task_id": task_id, "event": "started_and_completed"},
            )
            return {
                "success": True,
                "task_id": task_id,
                "preset_task": {},
                "changes": decoy_changes,
            }
        else:
            return {"success": False, "message": "当前预设任务类型尚未实现"}

        npc_state["preset_task"] = preset_task
        self._append_preset_task_history(
            npc_state,
            {
                "round": started_round,
                "task_id": task_id,
                "event": "started",
            },
        )
        return {
            "success": True,
            "task_id": task_id,
            "preset_task": copy.deepcopy(preset_task),
            "changes": {
                "npc_updates": {
                    npc_name: {
                        "location": npc_state.get("location", ""),
                        "preset_task": copy.deepcopy(preset_task),
                    }
                }
            },
        }

    def _advance_preset_tasks(self, state: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(state, dict):
            return {}

        module_data = state.get("module_data", {}) if isinstance(state.get("module_data"), dict) else {}
        preset_tasks = self._get_module_preset_tasks(module_data)
        npc_states = state.get("world_state", {}).get("npcs", {})
        flags = state.setdefault("world_state", {}).setdefault("flags", {})
        changes: Dict[str, Any] = {}

        for npc_name, npc_runtime in npc_states.items():
            if self._current_ending(state):
                break
            if not isinstance(npc_runtime, dict):
                continue
            preset_task = npc_runtime.get("preset_task", {})
            if not isinstance(preset_task, dict):
                continue
            task_id = str(preset_task.get("task_id") or "").strip()
            if not task_id:
                continue

            task_cfg = preset_tasks.get(task_id, {}) if isinstance(preset_tasks.get(task_id), dict) else {}
            kind = str(preset_task.get("kind") or task_cfg.get("kind") or "").strip()
            phase = str(preset_task.get("phase") or "").strip()

            if kind == "solo_search":
                if phase not in {"scheduled", "offstage"}:
                    continue

                if phase == "scheduled":
                    preset_task["phase"] = "offstage"
                    npc_runtime["location"] = ""
                    _note = str(task_cfg.get("on_start_note") or "").strip()
                    if _note:
                        changes["movement_note"] = _note

                rounds_left = max(0, int(preset_task.get("rounds_left", 0) or 0) - 1)
                preset_task["rounds_left"] = rounds_left

                if rounds_left > 0:
                    _note = str(task_cfg.get("in_progress_note") or "").strip()
                    if _note and "movement_note" not in changes:
                        changes["movement_note"] = _note
                    changes = self._merge_runtime_changes(
                        changes,
                        {
                            "npc_updates": {
                                npc_name: {
                                    "location": npc_runtime.get("location", ""),
                                    "preset_task": copy.deepcopy(preset_task),
                                }
                            }
                        },
                    )
                    continue

                return_to = str(preset_task.get("return_to") or task_cfg.get("return_to") or "").strip()
                if return_to:
                    npc_runtime["location"] = return_to

                on_complete = task_cfg.get("on_complete", {}) if isinstance(task_cfg.get("on_complete"), dict) else {}
                set_flags = on_complete.get("set_flags", {}) if isinstance(on_complete.get("set_flags"), dict) else {}
                flags.update(copy.deepcopy(set_flags))
                npc_clues = on_complete.get("npc_clues", [])
                if isinstance(npc_clues, list) and npc_clues:
                    existing = npc_runtime.setdefault("memory", {}).setdefault("known_clues", [])
                    for clue in npc_clues:
                        if clue and clue not in existing:
                            existing.append(clue)
                _note = str(task_cfg.get("on_complete_note") or "").strip()
                if _note:
                    changes["movement_note"] = _note
                npc_runtime["preset_task"] = {}
                self._append_preset_task_history(
                    npc_runtime,
                    {
                        "round": int(state.get("round_count", 0) or 0),
                        "task_id": task_id,
                        "event": "completed",
                    },
                )
                changes = self._merge_runtime_changes(
                    changes,
                    {
                        "npc_updates": {
                            npc_name: {
                                "location": npc_runtime.get("location", ""),
                                "preset_task": {},
                            }
                        },
                        "flags": copy.deepcopy(set_flags),
                    },
                )
                continue

            if kind == "cooperative_escape":
                if phase != "scheduled":
                    continue

                staging_location = str(preset_task.get("staging_location") or task_cfg.get("staging_location") or "").strip()
                if staging_location:
                    npc_runtime["location"] = staging_location
                preset_task["phase"] = "await_handoff"
                _note = str(task_cfg.get("on_start_note") or "").strip()
                if _note:
                    changes["movement_note"] = _note
                changes = self._merge_runtime_changes(
                    changes,
                    {
                        "npc_updates": {
                            npc_name: {
                                "location": npc_runtime.get("location", ""),
                                "preset_task": copy.deepcopy(preset_task),
                            }
                        }
                    },
                )

                target_entities = self._task_target_entities(state, preset_task)
                preset_task["target_entities"] = target_entities
                changes = self._merge_runtime_changes(changes, self._retarget_pursuers(
                    state, target_entities, npc_name, target_location=staging_location,
                ))

        return changes

    def _resolve_preset_task_branch_state(self, state: Dict[str, Any], npc_name: str, branch: str) -> Dict[str, Any]:
        if not isinstance(state, dict):
            return {}

        module_data = state.get("module_data", {}) if isinstance(state.get("module_data"), dict) else {}
        module_entities = get_module_all_entities(module_data)
        preset_tasks = self._get_module_preset_tasks(module_data)
        npc_states = state.get("world_state", {}).get("npcs", {})
        npc_runtime = npc_states.get(npc_name, {}) if isinstance(npc_states, dict) else {}
        if not isinstance(npc_runtime, dict):
            return {}

        preset_task = npc_runtime.get("preset_task", {})
        if not isinstance(preset_task, dict):
            return {}
        task_id = str(preset_task.get("task_id") or "").strip()
        task_cfg = preset_tasks.get(task_id, {}) if isinstance(preset_tasks.get(task_id), dict) else {}
        if str(preset_task.get("kind") or task_cfg.get("kind") or "").strip() != "cooperative_escape":
            return {}

        changes: Dict[str, Any] = {}
        current_round = int(state.get("round_count", 0) or 0)
        if branch == "player_handoff_success":
            success_cfg = task_cfg.get("success", {}) if isinstance(task_cfg.get("success"), dict) else {}
            npc_runtime["location"] = str(state.get("current_location") or npc_runtime.get("location") or "").strip()
            npc_runtime["companion_mode"] = str(success_cfg.get("npc_mode") or "follow").strip() or "follow"
            npc_runtime["companion_state"] = npc_runtime["companion_mode"]
            npc_runtime["companion_task"] = {
                "type": "follow",
                "target_entity": str(success_cfg.get("handoff_target") or "player").strip() or "player",
                "lag": 0,
                "last_target_location": None,
                "awaiting_exit_release": False,
            }
            npc_runtime["preset_task"] = {}
            self._append_preset_task_history(
                npc_runtime,
                {
                    "round": current_round,
                    "task_id": task_id,
                    "event": "branch_player_handoff_success",
                },
            )

            target_entities = self._task_target_entities(state, preset_task)
            changes = self._merge_runtime_changes(changes, self._retarget_pursuers(
                state, target_entities, str(success_cfg.get("handoff_target") or "player").strip() or "player",
                status="pursuing", activation_round=current_round,
                target_location=str(state.get("current_location") or "").strip(),
            ))
            if self._current_ending(state):
                return changes

            self._sync_single_npc_runtime_state(npc_runtime, module_entities.get(npc_name, {}))
            _note = str(success_cfg.get("movement_note") or "").strip()
            if _note:
                changes["movement_note"] = _note
            changes = self._merge_runtime_changes(
                changes,
                {
                    "npc_updates": {
                        npc_name: {
                            "location": npc_runtime.get("location", ""),
                            "companion_mode": npc_runtime["companion_mode"],
                            "companion_state": npc_runtime["companion_state"],
                            "companion_task": copy.deepcopy(npc_runtime["companion_task"]),
                            "preset_task": {},
                        }
                    }
                },
            )
            return changes

        if branch == "player_abandoned":
            failure_cfg = task_cfg.get("failure", {}) if isinstance(task_cfg.get("failure"), dict) else {}
            return_to = str(failure_cfg.get("return_to") or preset_task.get("return_to") or "").strip()
            if return_to:
                npc_runtime["location"] = return_to
            npc_runtime["companion_mode"] = "wait"
            npc_runtime["companion_state"] = "wait"
            npc_runtime["companion_task"] = {}
            if "trust_set" in failure_cfg:
                npc_runtime["trust_level"] = round(float(failure_cfg.get("trust_set", 0.0) or 0.0), 2)
            npc_runtime["preset_task"] = {}
            set_flags = failure_cfg.get("set_flags", {}) if isinstance(failure_cfg.get("set_flags"), dict) else {}
            state.setdefault("world_state", {}).setdefault("flags", {}).update(copy.deepcopy(set_flags))
            _note = str(failure_cfg.get("movement_note") or "").strip()
            if _note:
                changes["movement_note"] = _note
            self._append_preset_task_history(
                npc_runtime,
                {
                    "round": current_round,
                    "task_id": task_id,
                    "event": "branch_player_abandoned",
                },
            )
            self._sync_single_npc_runtime_state(npc_runtime, module_entities.get(npc_name, {}))
            changes = self._merge_runtime_changes(
                changes,
                {
                    "npc_updates": {
                        npc_name: {
                            "location": npc_runtime.get("location", ""),
                            "trust_level": npc_runtime.get("trust_level", 0.0),
                            "companion_mode": "wait",
                            "companion_state": "wait",
                            "companion_task": {},
                            "preset_task": {},
                        }
                    },
                    "flags": copy.deepcopy(set_flags),
                },
            )
            return changes

        return {}

    def resolve_preset_task_branch(self, session_id: str, npc_name: str, branch: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {"success": False, "message": "会话不存在"}
        changes = self._resolve_preset_task_branch_state(state, npc_name, branch)
        return {
            "success": bool(changes),
            "branch": branch,
            "changes": changes,
        }

    def deliver_pending_npc_reports(self, session_id: str, npc_name: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {"delivered": False}

        self._ensure_runtime_defaults(state)
        module_data = self.get_module_data(session_id)
        preset_tasks = self._get_module_preset_tasks(module_data)
        world_state = state.setdefault("world_state", {})
        flags = world_state.setdefault("flags", {})
        clues_found = world_state.setdefault("clues_found", [])
        npc_states = world_state.setdefault("npcs", {})

        for task_id, task_cfg in preset_tasks.items():
            if not isinstance(task_cfg, dict):
                continue
            if str(task_cfg.get("actor") or "").strip() != str(npc_name or "").strip():
                continue
            report_cfg = task_cfg.get("report", {}) if isinstance(task_cfg.get("report"), dict) else {}
            pending_flag = str(report_cfg.get("pending_flag") or "").strip()
            delivered_flag = str(report_cfg.get("delivered_flag") or "").strip()
            if not pending_flag or not flags.get(pending_flag):
                continue

            clue_raw = report_cfg.get("clue") or ""
            clues = clue_raw if isinstance(clue_raw, list) else [str(clue_raw).strip()] if clue_raw else []
            text = str(report_cfg.get("text") or "").strip()
            for clue in clues:
                if clue and clue not in clues_found:
                    clues_found.append(clue)
            flags[pending_flag] = False
            if delivered_flag:
                flags[delivered_flag] = True
            npc_clues = report_cfg.get("npc_clues_on_deliver", [])
            if isinstance(npc_clues, list) and npc_clues:
                npc_rt = npc_states.get(npc_name, {})
                existing = npc_rt.setdefault("memory", {}).setdefault("known_clues", [])
                for c in npc_clues:
                    if c and c not in existing:
                        existing.append(c)
            return {
                "delivered": True,
                "task_id": task_id,
                "npc_name": npc_name,
                "clue": clues[0] if len(clues) == 1 else None,
                "clues": copy.deepcopy(clues),
                "text": text,
            }

        return {"delivered": False}

    # ── 同伴状态管理 ──

    def _coerce_companion_flag(self, value: Any) -> bool:
        if isinstance(value, bool):
            return value
        return str(value or "").strip().lower() in {"1", "true", "yes"}

    def _should_hold_remote_follow(
        self,
        module_data: Dict[str, Any],
        npc_module: Dict[str, Any],
        companion_cfg: Dict[str, Any],
        npc_state: Dict[str, Any],
        target_location: str,
        explicit_exit: bool,
    ) -> bool:
        if explicit_exit or not target_location:
            return False
        npc_location = str(npc_state.get("location") or npc_module.get("location") or "").strip()
        if not npc_location or npc_location == target_location:
            return False
        location_data = module_data.get("locations", {}).get(npc_location, {})
        if not isinstance(location_data, dict) or not location_data.get("has_door"):
            return False
        if self._coerce_companion_flag(companion_cfg.get("require_explicit_exit")):
            return True
        return bool(
            isinstance(npc_module.get("dialogue"), dict)
            or bool(get_entity_dialogue_guide(npc_module))
            or bool(get_entity_first_appearance(npc_module))
        )

    def set_companion_state(self, session_id: str, npc_name: str, target_state: str, command_payload: Dict[str, Any] = None) -> Dict[str, Any]:
        """设置 NPC 的硬行为模式，并在需要时写入任务参数。"""
        state = self.sessions.get(session_id)
        if not state:
            return {"success": False, "message": "会话不存在"}

        npc_state = state["world_state"].get("npcs", {}).get(npc_name)
        if not npc_state or not isinstance(npc_state, dict):
            return {"success": False, "message": f"NPC {npc_name} 不存在"}

        module_data = self.get_module_data(session_id)
        npc_module = get_module_npcs(module_data).get(npc_name) or {}
        companion_cfg = npc_module.get("companion") if isinstance(npc_module.get("companion"), dict) else None
        if not companion_cfg:
            return {"success": False, "message": f"{npc_name} 不是可同伴化的NPC"}

        allowed_modes = companion_cfg.get("enabled_modes", [])
        if target_state not in allowed_modes:
            return {"success": False, "message": f"{npc_name} 不支持{target_state}模式"}

        unlock_trust = float(companion_cfg.get("unlock_trust", 0.5) or 0.5)
        trust_level = float(npc_state.get("trust_level", 0.0))
        if trust_level < unlock_trust:
            return {"success": False, "message": f"{npc_name}的信任不足，拒绝了你的请求"}

        payload = command_payload if isinstance(command_payload, dict) else {}
        task = {}
        if target_state == "follow":
            follow_target = str(
                payload.get("follow_target")
                or payload.get("target_entity")
                or "player"
            ).strip() or "player"
            lag = max(0, int(payload.get("lag", 0) or 0))
            explicit_exit = self._coerce_companion_flag(payload.get("explicit_exit"))
            current_target_location = self._resolve_entity_location_from_state(state, follow_target)
            awaiting_exit_release = self._should_hold_remote_follow(
                module_data,
                npc_module,
                companion_cfg,
                npc_state,
                str(current_target_location or "").strip(),
                explicit_exit,
            )
            task = {
                "type": "follow",
                "target_entity": follow_target,
                "lag": lag,
                "last_target_location": None,
                "awaiting_exit_release": awaiting_exit_release,
            }
            if current_target_location and lag == 0 and not awaiting_exit_release:
                npc_state["location"] = current_target_location
        elif target_state == "bait":
            target_entities = self._task_target_entities(state, payload)
            destination = str(
                payload.get("destination")
                or payload.get("target_room")
                or self._resolve_entity_location_from_state(state, npc_name)
                or ""
            ).strip()
            if not target_entities:
                return {"success": False, "message": "诱饵任务没有可用目标"}
            if any(eid not in get_module_all_entities(module_data) for eid in target_entities):
                return {"success": False, "message": "诱饵任务目标实体无效"}
            if not destination:
                return {"success": False, "message": "诱饵任务缺少 destination"}
            if destination not in module_data.get("locations", {}):
                return {"success": False, "message": "诱饵任务目标地点无效"}
            task = {
                "type": "bait",
                "target_entities": target_entities,
                "destination": destination,
                "target_follow_lag": max(0, int(payload.get("target_follow_lag", 1) or 1)),
                "complete_when": "target_reaches_destination",
                "on_complete_self": str(payload.get("on_complete_self") or "wait").strip() or "wait",
                "on_complete_target": str(payload.get("on_complete_target") or "wait").strip() or "wait",
            }

        npc_state["companion_mode"] = target_state
        npc_state["companion_state"] = target_state
        npc_state["companion_task"] = task

        return {
            "success": True,
            "message": f"{npc_name}状态变更为{target_state}",
            "new_state": target_state,
            "task": copy.deepcopy(task),
        }

    def get_companion_state(self, session_id: str, npc_name: str) -> str:
        """获取NPC同伴状态。"""
        state = self.sessions.get(session_id)
        if not state:
            return "wait"
        npc_state = state["world_state"].get("npcs", {}).get(npc_name, {})
        return str(npc_state.get("companion_mode") or npc_state.get("companion_state") or "wait")

    def get_following_companions(self, session_id: str) -> list:
        """获取所有处于follow状态的NPC名列表。"""
        state = self.sessions.get(session_id)
        if not state:
            return []
        companions = []
        for npc_name, npc_data in state["world_state"].get("npcs", {}).items():
            task = npc_data.get("companion_task", {}) if isinstance(npc_data, dict) else {}
            if (
                isinstance(npc_data, dict)
                and str(npc_data.get("companion_mode") or npc_data.get("companion_state") or "") == "follow"
                and str(task.get("target_entity") or "player").strip() == "player"
                and not self._coerce_companion_flag(task.get("awaiting_exit_release"))
            ):
                companions.append(npc_name)
        return companions

    def _is_player_follow_companion(self, npc_state: Dict[str, Any]) -> bool:
        if not isinstance(npc_state, dict):
            return False
        task = npc_state.get("companion_task", {}) if isinstance(npc_state.get("companion_task"), dict) else {}
        return (
            str(npc_state.get("companion_mode") or npc_state.get("companion_state") or "").strip() == "follow"
            and str(task.get("target_entity") or "player").strip() == "player"
            and not self._coerce_companion_flag(task.get("awaiting_exit_release"))
        )

    def _is_chase_underway(self, state: Dict[str, Any], module_data: Dict[str, Any]) -> bool:
        """任一追猎实体的 chase_state 已激活且未被卡住。"""
        npcs = (state.get("world_state") or {}).get("npcs") or {}
        for entity in get_configs(module_data or {}):
            runtime = npcs.get(entity) if isinstance(npcs.get(entity), dict) else {}
            chase = runtime.get("chase_state") if isinstance(runtime.get("chase_state"), dict) else {}
            if chase.get("active") and chase.get("status") != "blocked":
                return True
        return False

    def _get_split_under_chase_config(self, module_data: Dict[str, Any], npc_name: str) -> Dict[str, Any]:
        npc = get_module_npcs(module_data or {}).get(npc_name) or {}
        companion = npc.get("companion") if isinstance(npc, dict) else None
        cfg = companion.get("split_under_chase") if isinstance(companion, dict) else None
        return cfg if isinstance(cfg, dict) else {}

    def get_follow_companions_at_location(self, session_id: str, location_key: str) -> List[str]:
        state = self.sessions.get(session_id)
        if not state:
            return []
        target_location = str(location_key or "").strip()
        if not target_location:
            return []

        npc_states = state.get("world_state", {}).get("npcs", {})
        companions = []
        for npc_name in get_module_npcs(self.get_module_data(session_id)).keys():
            npc_state = npc_states.get(npc_name, {})
            npc_location = str((npc_state or {}).get("location") or "").strip()
            if npc_location != target_location:
                continue
            if self._is_player_follow_companion(npc_state):
                companions.append(npc_name)
        return companions

    def has_non_follow_present_npc(self, session_id: str, location_key: str) -> bool:
        state = self.sessions.get(session_id)
        if not state:
            return False
        target_location = str(location_key or "").strip()
        if not target_location:
            return False

        module_npcs = get_module_npcs(self.get_module_data(session_id))
        npc_states = state.get("world_state", {}).get("npcs", {})
        for npc_name, npc_module in module_npcs.items():
            npc_state = npc_states.get(npc_name, {})
            npc_location = str(
                (npc_state or {}).get("location")
                or (npc_module.get("location") if isinstance(npc_module, dict) else "")
                or ""
            ).strip()
            if npc_location != target_location:
                continue
            if not self._is_player_follow_companion(npc_state):
                return True
        return False

    def _normalize_npc_reaction_entry(self, entry: Any, default_field: str) -> Dict[str, Any]:
        if isinstance(entry, dict):
            return copy.deepcopy(entry)
        text = str(entry or "").strip()
        if not text:
            return {}
        return {default_field: text}

    def get_follow_arrival_reaction_context(self, session_id: str, location_key: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {}

        module_data = self.get_module_data(session_id)
        locations = module_data.get("locations", {}) if isinstance(module_data, dict) else {}
        objects = module_data.get("objects", {}) if isinstance(module_data, dict) else {}
        target_location = str(location_key or "").strip()
        location_data = locations.get(target_location, {})
        if not isinstance(location_data, dict):
            return {}

        self._ensure_runtime_defaults(state, module_data)
        follow_arrival_seen = state.get("world_state", {}).get("follow_arrival_seen", {})
        if not isinstance(follow_arrival_seen, dict):
            follow_arrival_seen = {}

        payload = {
            "location_key": target_location,
            "location_name": str(location_data.get("name") or target_location).strip() or target_location,
            "triggered_npcs": [],
            "npcs": {},
        }

        location_reactions = location_data.get("npc_reactions", {})
        if not isinstance(location_reactions, dict):
            location_reactions = {}

        for npc_name in self.get_follow_companions_at_location(session_id, target_location):
            seen_locations = follow_arrival_seen.get(npc_name, [])
            if isinstance(seen_locations, list) and target_location in seen_locations:
                continue

            npc_payload = {}
            location_entry = self._normalize_npc_reaction_entry(location_reactions.get(npc_name), "follow_arrival")
            if location_entry:
                npc_payload["location"] = location_entry

            object_payload = {}
            for object_name in location_data.get("objects", []):
                object_data = objects.get(object_name, {})
                if not isinstance(object_data, dict):
                    continue
                object_reactions = object_data.get("npc_reactions", {})
                if not isinstance(object_reactions, dict):
                    continue
                object_entry = self._normalize_npc_reaction_entry(object_reactions.get(npc_name), "comment")
                if object_entry:
                    object_payload[object_name] = object_entry

            if not location_entry and not object_payload:
                continue

            payload["triggered_npcs"].append(npc_name)
            if object_payload:
                npc_payload["objects"] = object_payload
            payload["npcs"][npc_name] = npc_payload

        return payload if payload["triggered_npcs"] else {}

    def mark_follow_arrival_reactions_seen(self, session_id: str, reaction_context: Dict[str, Any]):
        state = self.sessions.get(session_id)
        if not state or not isinstance(reaction_context, dict):
            return

        target_location = str(reaction_context.get("location_key") or "").strip()
        triggered_npcs = reaction_context.get("triggered_npcs", [])
        if not target_location or not isinstance(triggered_npcs, list):
            return

        self._ensure_runtime_defaults(state)
        follow_arrival_seen = state.get("world_state", {}).setdefault("follow_arrival_seen", {})
        for npc_name in triggered_npcs:
            name = str(npc_name or "").strip()
            if not name:
                continue
            seen_locations = follow_arrival_seen.setdefault(name, [])
            if not isinstance(seen_locations, list):
                seen_locations = []
                follow_arrival_seen[name] = seen_locations
            if target_location not in seen_locations:
                seen_locations.append(target_location)

    def block_pursuers_at_door(self, session_id: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {"success": False, "message": "会话不存在", "entities": []}
        self._ensure_runtime_defaults(state)
        blocked = self.pursuit.block_at_door(state)
        self._sync_influence_dimensions(state)
        messages = [self.pursuit.message(state, eid, "door_blocked", "") for eid in blocked]
        return {
            "success": bool(blocked),
            "entities": blocked,
            "blocked_at": state.get("current_location") if blocked else None,
            "message": " ".join(text for text in messages if text),
        }

    def capture_player(self, session_id: str, eid: str, reason: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state or state.get("world_state", {}).get("flags", {}).get("ending_phase"):
            return {}
        config = get_configs(state.get("module_data", {})).get(eid)
        if config is None:
            return {}
        result = self.engine.apply_effects(state, config.get("on_capture", {}).get("effects"))
        self._consume_turn_result(state, result)
        self._sync_influence_dimensions(state)
        return copy.deepcopy(state)

    def is_game_over(self, session_id: str) -> bool:
        state = self.sessions.get(session_id)
        if not state:
            return False
        flags = state.get("world_state", {}).get("flags", {})
        return bool(flags.get("game_over"))

    def get_game_over_message(self, session_id: str) -> str:
        state = self.sessions.get(session_id) or {}
        flags = state.get("world_state", {}).get("flags", {})
        text = str(flags.get("ending_hardcoded_text") or "").strip()
        return text or get_text(state.get("module_data"), "ending_fallback")

    # ─── 两阶段结局：triggered（展示固定文本，下一回合生成结局叙述）→ concluded ───

    def _get_ending_config(self, state: Dict[str, Any], ending_id: str) -> Dict[str, Any]:
        module_data = (state or {}).get("module_data") or {}
        ending_conditions = (module_data.get("endings") or {}).get("ending_conditions") or {}
        ending = ending_conditions.get(ending_id) if isinstance(ending_conditions, dict) else None
        return ending if isinstance(ending, dict) else {}

    def _get_ending_text(self, state: Dict[str, Any], ending_id: str, variant: str) -> str:
        ending = self._get_ending_config(state, ending_id)
        variants = ending.get("variants") if isinstance(ending.get("variants"), dict) else {}
        for key in (variant, "default"):
            text = str((variants.get(key) or {}).get("hardcoded_text") or "").strip()
            if text:
                return text
        return str(ending.get("description") or "").strip() or get_text(state.get("module_data"), "ending_fallback")

    def _get_ending_sancheck(self, state: Dict[str, Any], ending_id: str, variant: str) -> Dict[str, Any]:
        """结局变体(或结局本身)声明的 SAN 检定配置;没有则返回空对象。"""
        ending = self._get_ending_config(state, ending_id)
        variants = ending.get("variants") if isinstance(ending.get("variants"), dict) else {}
        for key in (variant, "default"):
            cfg = (variants.get(key) or {}).get("sancheck")
            if isinstance(cfg, dict):
                return cfg
        cfg = ending.get("sancheck")
        return cfg if isinstance(cfg, dict) else {}

    def _current_ending(self, state: Dict[str, Any]) -> Dict[str, Any]:
        flags = state.get("world_state", {}).get("flags", {})
        if not flags.get("ending_phase"):
            return None
        return {
            "ending_id": flags.get("ending_id"),
            "variant": flags.get("ending_variant") or "default",
            "text": flags.get("ending_hardcoded_text") or get_text(state.get("module_data"), "ending_fallback"),
        }

    def _consume_turn_result(self, state: Dict[str, Any], result, notes: List[str] = None) -> Dict[str, Any]:
        """统一处理效果、行为和 hook 的返回值；结局先到先得，不重复发出 hook。"""
        note_sink = notes if notes is not None else state.setdefault("effect_notes", [])
        if result is not None:
            note_sink.extend(getattr(result, "notes", []) or [])
            self._start_requested_ending(state, result)
            if not self._current_ending(state):
                actions = getattr(result, "pursuit_actions", []) or []
                if actions:
                    self._consume_turn_result(state, self.pursuit.apply_actions(state, actions), note_sink)
            if not self._current_ending(state):
                for event in getattr(result, "events", []) or []:
                    if event.get("event") == "pursuer_capture":
                        data = event.get("data", event)
                        self.capture_player(state["session_id"], data["entity"], data.get("reason", ""))
                    if self._current_ending(state):
                        break
        pending_notes = state.get("effect_notes", [])
        if pending_notes is not note_sink:
            note_sink.extend(pending_notes)
            pending_notes.clear()
        return self._current_ending(state)

    def _start_ending(self, state: Dict[str, Any], ending_id: str, variant: str = "default") -> Dict[str, Any]:
        """进入结局阶段一；已有请求（包括 before_ending 期间）不可被后续来源覆盖。"""
        if not isinstance(state, dict) or not ending_id:
            return None
        world_flags = state.setdefault("world_state", {}).setdefault("flags", {})
        state_key = id(state)
        if world_flags.get("ending_phase") or state_key in self._ending_in_progress:
            return None
        variant = str(variant or "default")
        self._ending_in_progress.add(state_key)
        try:
            self._consume_turn_result(state, self.engine.emit(
                "before_ending", state, {"ending_id": ending_id, "variant": variant},
            ))
            effects = self._get_ending_config(state, ending_id).get("effects")
            if effects:
                self._consume_turn_result(state, self.engine.apply_effects(state, effects))
            text = self._get_ending_text(state, ending_id, variant)
            sancheck_cfg = self._get_ending_sancheck(state, ending_id, variant)
            if sancheck_cfg and "pending_ending_sancheck" not in state:
                player = state.setdefault("player", {})
                current_san = player.get("san", 0)
                result = coc_rules.roll_sancheck_expr(sancheck_cfg.get("spec"), current_san)
                player["san"] = max(0, int(current_san or 0) + int(result["san_loss"] or 0))
                state["pending_ending_sancheck"] = {
                    "entity_name": sancheck_cfg.get("source") or "结局",
                    "roll": result["roll"],
                    "threshold": result["threshold"],
                    "success": result["success"],
                    "san_loss": result["san_loss"],
                }
            # 永久疯狂类结局：检定之后理智直接归零（模组在结局配置里声明 san_to_zero）
            if self._get_ending_config(state, ending_id).get("san_to_zero"):
                state.setdefault("player", {})["san"] = 0
            world_flags["ending_phase"] = "triggered"
            world_flags["ending_id"] = ending_id
            world_flags["ending_variant"] = variant
            world_flags["ending_hardcoded_text"] = text
        finally:
            self._ending_in_progress.discard(state_key)
        self._sync_influence_dimensions(state)
        return {"ending_id": ending_id, "variant": variant, "text": text}

    def _start_requested_ending(self, state: Dict[str, Any], turn_result) -> Dict[str, Any]:
        request = getattr(turn_result, "ending", None)
        if not request:
            return None
        return self._start_ending(state, request["id"], request.get("variant") or "default")

    def trigger_ending(self, session_id: str, ending_id: str, variant: str = "default") -> str:
        state = self.sessions.get(session_id)
        ending = self._start_ending(state, ending_id, variant) if state else None
        return ending["text"] if ending else ""

    def conclude_ending(self, session_id: str):
        state = self.sessions.get(session_id)
        if not state:
            return
        world_flags = state.setdefault("world_state", {}).setdefault("flags", {})
        world_flags["ending_phase"] = "concluded"
        world_flags["game_over"] = True

    def allows_epilogue(self, session_id: str) -> bool:
        state = self.sessions.get(session_id)
        if not state:
            return False
        flags = state.get("world_state", {}).get("flags", {})
        ending_id = flags.get("ending_id", "")
        if not ending_id or flags.get("ending_phase") != "concluded":
            return False
        return bool(self._get_ending_config(state, ending_id).get("allow_epilogue"))

    def is_ending_triggered(self, session_id: str) -> bool:
        state = self.sessions.get(session_id)
        if not state:
            return False
        flags = state.get("world_state", {}).get("flags", {})
        return flags.get("ending_phase") == "triggered"

    def get_ending_phase(self, session_id: str) -> str:
        state = self.sessions.get(session_id)
        if not state:
            return None
        flags = state.get("world_state", {}).get("flags", {})
        return flags.get("ending_phase") or None

    def get_ending_id(self, session_id: str) -> str:
        state = self.sessions.get(session_id)
        if not state:
            return None
        flags = state.get("world_state", {}).get("flags", {})
        return flags.get("ending_id") or None

    def get_ending_display(self, session_id: str) -> dict:
        state = self.sessions.get(session_id)
        if not state:
            return {}
        ending_id = (state.get("world_state", {}).get("flags", {}) or {}).get("ending_id", "")
        if not ending_id:
            return {}
        ending_data = self._get_ending_config(state, ending_id)
        if ending_id == "round_limit" and not ending_data:
            # 主办方额度的试玩轮数用尽：引擎内置结局，文案可由模组 texts 覆盖
            return {
                "display_name": get_text(state.get("module_data"), "trial_end_title"),
                "overlay_text": get_text(state.get("module_data"), "trial_end_overlay"),
                "allow_epilogue": False,
                "trial_end": True,
            }
        return {
            "display_name": ending_data.get("display_name", "结局"),
            "overlay_text": ending_data.get("overlay_text", "你的冒险到此结束了。"),
            "allow_epilogue": bool(ending_data.get("allow_epilogue")),
        }

    def _build_companion_summaries(self, state: Dict[str, Any]) -> List[Dict[str, Any]]:
        current_location = str(state.get("current_location") or "")
        npc_states = state.get("world_state", {}).get("npcs", {})
        npc_states = npc_states if isinstance(npc_states, dict) else {}
        companions = []
        for name, cfg in get_module_npcs(state.get("module_data", {})).items():
            if not isinstance(cfg, dict) or not isinstance(cfg.get("companion"), dict):
                continue
            runtime = npc_states.get(name) if isinstance(npc_states.get(name), dict) else {}
            location = str(runtime.get("location") or cfg.get("location") or "")
            companions.append({
                "name": name,
                "trust_level": float(runtime.get("trust_level", 0) or 0),
                "companion_mode": str(runtime.get("companion_mode") or ""),
                "location": location,
                "together": bool(current_location) and location == current_location,
            })
        return companions

    def get_ending_context(self, session_id: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {}
        module_data = state.get("module_data", {})
        flags = state.get("world_state", {}).get("flags", {})
        ending_id = flags.get("ending_id", "")
        ending_data = self._get_ending_config(state, ending_id)
        influence_dims = (module_data.get("endings") or {}).get("influence_dimensions", {}).get("dimensions", {})
        return {
            "ending_id": ending_id,
            "variant": flags.get("ending_variant") or "default",
            "display_name": ending_data.get("display_name", ""),
            "ending_description": ending_data.get("description", ""),
            "hardcoded_text": flags.get("ending_hardcoded_text", ""),
            "influence_dimensions": state.get("influence_dimensions", {}),
            "influence_descriptions": influence_dims,
            "player_state": {
                "san": state.get("player", {}).get("san", 0),
                "hp": state.get("player", {}).get("hp", 0),
                "inventory": state.get("player", {}).get("inventory", []),
            },
            "companions": self._build_companion_summaries(state),
            "clues_found": state.get("world_state", {}).get("clues_found", []),
            "round_count": state.get("round_count", 0),
        }

    def validate_ending_request(self, session_id: str, ending_id: str) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {"valid": False, "errors": ["session_missing"], "ending_id": ending_id}
        ending = self._get_ending_config(state, ending_id)
        if not ending:
            return {"valid": False, "errors": ["unknown_ending"], "ending_id": ending_id}
        validation = ending.get("validation") if isinstance(ending.get("validation"), dict) else {}
        if not validation.get("require_ai_request"):
            return {"valid": False, "errors": ["ending_not_ai_driven"], "ending_id": ending_id}
        if "required" in validation and not self.engine.evaluate(validation["required"], state):
            return {"valid": False, "errors": ["required_condition_not_met"], "ending_id": ending_id}
        return {"valid": True, "errors": [], "ending_id": ending_id}

    def _process_ending_request(self, state: Dict[str, Any], rhythm_result: Dict[str, Any]) -> Dict[str, Any]:
        result = {"requested": False, "triggered": False, "ending_id": None, "reason": None, "validation_errors": []}
        ending_request = (rhythm_result or {}).get("ending_request", {}) if isinstance(rhythm_result, dict) else {}
        if not isinstance(ending_request, dict) or not ending_request.get("requested"):
            return result
        ending_id = str(ending_request.get("ending_id") or "").strip()
        result["requested"] = True
        result["ending_id"] = ending_id or None
        result["reason"] = str(ending_request.get("reason") or "").strip() or None
        if not ending_id:
            result["validation_errors"] = ["missing_ending_id"]
            return result
        validation = self.validate_ending_request(state.get("session_id"), ending_id)
        if not validation.get("valid"):
            result["validation_errors"] = validation.get("errors", [])
            return result
        result["ending"] = self._start_ending(state, ending_id, ending_request.get("variant") or "default")
        result["triggered"] = bool(result["ending"])
        return result

    def _apply_zero_rules(self, state: Dict[str, Any], notes: List[str] = None) -> Dict[str, Any]:
        rules = (state.get("module_data") or {}).get("rules") or {}
        player = state.get("player") or {}
        for stat, key in (("hp", "on_hp_zero"), ("san", "on_san_zero")):
            rule = rules.get(key)
            if not isinstance(rule, dict) or stat not in player:
                continue
            try:
                value = int(player.get(stat) or 0)
            except (TypeError, ValueError):
                continue
            if value > 0:
                continue
            if rule.get("effects"):
                ending = self._consume_turn_result(state, self.engine.apply_effects(state, rule["effects"]), notes)
                if ending:
                    return ending
            if rule.get("ending"):
                return self._start_ending(state, rule["ending"], rule.get("variant") or "default")
        return None

    def _evaluate_triggers(self, state: Dict[str, Any], notes: List[str] = None) -> Dict[str, Any]:
        triggers = (state.get("module_data") or {}).get("triggers") or []
        fired = state.setdefault("world_state", {}).setdefault("triggers_fired", [])
        for trigger in triggers:
            if not isinstance(trigger, dict):
                continue
            trigger_id = str(trigger.get("id") or "")
            if trigger.get("once") and trigger_id in fired:
                continue
            if not self.engine.evaluate(trigger.get("when"), state):
                continue
            if trigger_id and trigger_id not in fired:
                fired.append(trigger_id)
            ending = self._consume_turn_result(state, self.engine.apply_effects(state, trigger.get("effects")), notes)
            if ending:
                return ending
        return None

    def resolve_turn_ending(self, session_id: str, rhythm_result: Dict[str, Any] = None, location_entered: bool = False, micro_scene_id: str = None) -> Dict[str, Any]:
        """严格顺序：已有状态/抓捕结局、HP/SAN、triggers、地点/微场景、AI 请求，最后 round_end。"""
        state = self.sessions.get(session_id)
        if not state:
            return None
        notes = rhythm_result.setdefault("effect_notes", []) if isinstance(rhythm_result, dict) else None
        ending = self._consume_turn_result(state, None, notes)
        if not ending:
            ending = self._apply_zero_rules(state, notes)
        if not ending:
            ending = self._evaluate_triggers(state, notes)
        if not ending and location_entered:
            entry = self.resolve_location_entry(session_id)
            ending = entry.get("ending")
            entry_notes = notes if notes is not None else state.setdefault("effect_notes", [])
            entry_notes.extend(entry.get("notes", []))
        if not ending and micro_scene_id:
            scene = self._get_module_micro_scenes(state.get("module_data", {}))[micro_scene_id]
            ending = self._consume_turn_result(state, self.engine.apply_effects(state, scene.get("effects")), notes)
        if not ending:
            request_result = self._process_ending_request(state, rhythm_result)
            ending = request_result.pop("ending", None)
            if isinstance(rhythm_result, dict):
                rhythm_result["ending_request_result"] = request_result
        hook_ending = self._consume_turn_result(state, self.engine.emit(
            "round_end", state, {
                "round": state.get("round_count", 0), "location_entered": location_entered,
                "micro_scene_id": micro_scene_id,
            },
        ), notes)
        self._sync_influence_dimensions(state)
        return ending or hook_ending

    def build_interaction_changes(self, session_id: str, rule_plan: Dict[str, Any], rule_result: Dict[str, Any]) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state or not rule_result.get("success") or not rule_plan.get("feasibility", {}).get("ok"):
            return {}
        action = rule_plan.get("normalized_action", {})
        if action.get("target_kind") != "object":
            return {}
        obj = self.get_module_data(session_id).get("objects", {}).get(action.get("target_key"), {})
        if obj.get("location") != state.get("current_location"):
            return {}
        if "blocked_when" in obj and self.engine.evaluate(obj["blocked_when"], state):
            return {}
        interaction = obj.get("interactions", {}).get(action.get("verb"), {})
        if not self.engine.evaluate(interaction.get("requires_condition"), state):
            return {}
        return {"effects": copy.deepcopy(interaction["effects"])} if interaction.get("effects") else {}

    def resolve_location_entry(self, session_id: str) -> Dict[str, Any]:
        """玩家主动进入地点后执行该地点的 on_enter；若其效果请求结局则立即进入结局。"""
        state = self.sessions.get(session_id)
        if not state or self.get_ending_phase(session_id):
            return {}
        location = (state.get("module_data") or {}).get("locations", {}).get(state.get("current_location"), {})
        on_enter = location.get("on_enter") if isinstance(location, dict) else None
        if not isinstance(on_enter, dict) or not self.engine.evaluate(on_enter.get("when"), state):
            return {}
        notes = []
        result = self.engine.apply_effects(state, on_enter.get("effects"))
        ending = self._consume_turn_result(state, result, notes)
        self._sync_influence_dimensions(state)
        return {"ending": ending, "notes": notes}

    def is_sancheck_triggered(self, session_id: str, entity_name: str) -> bool:
        """检查某实体的 sancheck 是否已触发过。"""
        state = self.sessions.get(session_id, {})
        return entity_name in state.get("world_state", {}).get("triggered_sanchecks", [])

    def record_sancheck(self, session_id: str, entity_name: str):
        """记录某实体的 sancheck 已触发，防止重复触发。"""
        state = self.sessions.get(session_id)
        if not state:
            return
        triggered = state.get("world_state", {}).setdefault("triggered_sanchecks", [])
        if entity_name not in triggered:
            triggered.append(entity_name)

    def _build_default_player_state(self, module_data: Dict[str, Any], custom_profile: Dict[str, Any] = None) -> Dict[str, Any]:
        return coc_rules.build_player_state((module_data or {}).get("player_defaults"), custom_profile)

    def has_session(self, session_id: str) -> bool:
        """检查会话是否存在"""
        return session_id in self.sessions

    def get_active_preset_task_note(self, session_id: str) -> str:
        """若有进行中的 preset_task，返回其当前阶段对应的 movement_note，否则返回空串。"""
        state = self.sessions.get(session_id) or {}
        npc_states = state.get("world_state", {}).get("npcs", {})
        module_data = state.get("module_data") or {}
        preset_tasks_cfg = module_data.get("preset_tasks", {})
        for npc_state in npc_states.values():
            if not isinstance(npc_state, dict):
                continue
            pt = npc_state.get("preset_task", {})
            if not isinstance(pt, dict) or not pt.get("task_id"):
                continue
            if str(pt.get("status") or "").strip() != "running":
                continue
            task_id = str(pt.get("task_id") or "").strip()
            phase = str(pt.get("phase") or "").strip()
            task_cfg = preset_tasks_cfg.get(task_id, {}) if isinstance(preset_tasks_cfg.get(task_id), dict) else {}
            if phase == "offstage":
                return str(task_cfg.get("in_progress_note") or "").strip()
            if phase == "await_handoff":
                return str(task_cfg.get("await_handoff_note") or task_cfg.get("on_start_note") or "").strip()
        return ""

    def get_session(self, session_id: str) -> Dict[str, Any]:
        """获取会话状态"""
        return self.sessions.get(session_id)

    def export_session(self, session_id: str) -> Dict[str, Any]:
        """导出会话状态，便于持久化"""
        state = self.sessions.get(session_id)
        if not state:
            return None

        return self._serialize_value(state)

    def restore_session(self, session_id: str, saved_state: Dict[str, Any]):
        """从持久化数据恢复会话状态"""
        if not saved_state:
            return
        if not isinstance(saved_state, dict):
            raise IncompatibleSaveError("存档必须是对象")

        version = saved_state.get("save_schema_version")
        if version != SAVE_SCHEMA_VERSION:
            raise IncompatibleSaveError(f"存档格式版本 {version!r} 与当前引擎（{SAVE_SCHEMA_VERSION}）不兼容")

        for field in ("player", "world_state", "influence_dimensions"):
            if field in saved_state and not isinstance(saved_state[field], dict):
                raise IncompatibleSaveError(f"存档 {field} 必须是对象")
        for field in ("flags", "npcs", "ext"):
            world = saved_state.get("world_state", {})
            if field in world and not isinstance(world[field], dict):
                raise IncompatibleSaveError(f"存档 world_state.{field} 必须是对象")

        restored_state = copy.deepcopy(dict(saved_state))
        restored_state["session_id"] = session_id
        module_data = restored_state.get("module_data") or self._load_module(restored_state["module_filename"])
        errors = errors_of(validate_module(module_data, self.engine))
        if errors:
            raise ModuleValidationError(restored_state.get("module_filename", "存档模组"), errors)
        module_data = normalize_module_data(module_data)
        restored_state["module_data"] = module_data
        restored_state["narrative_history"] = deque(restored_state.get("narrative_history") or [])
        restored_state["rhythm_context"] = list(restored_state.get("rhythm_context") or [])

        self._ensure_runtime_defaults(restored_state, module_data)
        self.sessions[session_id] = restored_state

    def delete_session(self, session_id: str):
        """删除会话"""
        if session_id in self.sessions:
            del self.sessions[session_id]

    def update_state(self, session_id: str, rhythm_result: Dict[str, Any]):
        """根据节奏AI的结果更新游戏状态"""
        if session_id not in self.sessions:
            return

        state = self.sessions[session_id]
        self._ensure_runtime_defaults(state)

        # 状态效果先于追猎；追猎先于 resolve_turn_ending 中的 HP/SAN 等来源。
        state["round_count"] += 1
        notes = rhythm_result.setdefault("effect_notes", [])
        self._consume_turn_result(state, None, notes)
        previous_npc_locations = {eid: runtime.get("location") for eid, runtime in state["world_state"]["npcs"].items()}

        changes = rhythm_result.get("world_changes")
        if isinstance(changes, dict):
            module_entities = get_module_all_entities(state.get("module_data", {}))

            def _on_entity_updated(name, entity_state):
                module_entity = module_entities.get(name) or {}
                entity_state.setdefault("memory", self._build_initial_npc_memory(module_entity.get("memory")))
                self._sync_single_npc_runtime_state(entity_state, module_entity)

            turn_result = apply_world_changes(state, changes, engine=self.engine, on_entity_updated=_on_entity_updated)
            self._consume_turn_result(state, turn_result, notes)
            for npc_data in state["world_state"].get("npcs", {}).values():
                memory = npc_data.get("memory") if isinstance(npc_data, dict) else None
                if isinstance(memory, dict) and memory.get("answered_questions"):
                    answered = set(memory["answered_questions"])
                    memory["pending_questions"] = [q for q in memory.get("pending_questions", []) if q not in answered]

        # 保存节奏AI上下文（阶段判断+世界变化）
        state["rhythm_context"].append({
            "round": state["round_count"],
            "stage_assessment": rhythm_result.get("stage_assessment", ""),
            "world_changes": rhythm_result.get("world_changes", {})
        })
        runtime_changes = {}
        if not self._current_ending(state):
            runtime_changes = self._merge_runtime_changes(runtime_changes, self._advance_preset_tasks(state))
        if not self._current_ending(state):
            runtime_changes = self._merge_runtime_changes(runtime_changes, self._advance_companion_tasks(state))
        if not self._current_ending(state):
            self.pursuit.advance(state, consume=lambda result: self._consume_turn_result(state, result, notes))
        if not self._current_ending(state):
            runtime_changes = self._merge_runtime_changes(runtime_changes, self._finalize_companion_tasks(state))
        self._apply_opens_flag_on_leave(state)
        self._consume_turn_result(state, self.engine.emit(
            "after_state_update", state, {"round": state["round_count"], "world_changes": changes or {}},
        ), notes)
        moved_entities = {
            eid: runtime.get("location") for eid, runtime in state["world_state"]["npcs"].items()
            if runtime.get("location") != previous_npc_locations.get(eid)
        }
        if moved_entities:
            runtime_changes = self._merge_runtime_changes(runtime_changes, {"npc_locations": moved_entities})
        self._sync_influence_dimensions(state)
        return runtime_changes

    def add_narrative_summary(self, session_id: str, player_input: str, narrative: str, summary: str):
        """添加文案记录到历史"""
        if session_id not in self.sessions:
            return

        state = self.sessions[session_id]
        state["narrative_history"].append({
            "round": state["round_count"],
            "player_input": player_input,
            "narrative": narrative,
            "summary": summary
        })

    def _build_name_to_key_map(self, module_data: Dict[str, Any]) -> Dict[str, str]:
        locations = module_data.get("locations", {})
        name_map = {data["name"]: key for key, data in locations.items() if data.get("name")}
        name_map.update({key: key for key in locations})
        return name_map

    def _get_adjacency_graph(self, module_data: Dict[str, Any]) -> Dict[str, List[str]]:
        """构建邻接表，将exits中的显示名转为key，并加入passage objects的leads_to连接"""
        locations = module_data.get("locations", {})
        name_to_key = self._build_name_to_key_map(module_data)
        graph = {}
        for key, loc_data in locations.items():
            exits = loc_data.get("exits", [])
            neighbors = []
            for raw_exit in exits:
                normalized = normalize_exit_entry(raw_exit)
                neighbor_key = name_to_key.get(normalized["to"])
                if neighbor_key:
                    neighbors.append(neighbor_key)
            graph[key] = neighbors

        # 加入passage objects的leads_to连接（如"地下室入口"从kitchen通向basement）
        objects = module_data.get("objects", {})
        for obj_name, obj_data in objects.items():
            leads_to = obj_data.get("leads_to")
            if leads_to and leads_to in locations:
                from_loc = obj_data.get("location", "")
                if from_loc in graph and leads_to not in graph[from_loc]:
                    graph[from_loc].append(leads_to)

        return graph

    def _get_locked_exits(self, session_id: str) -> Set[tuple]:
        """通道类物品（有 leads_to）在 blocked_when 成立时锁住对应的边。"""
        state = self.sessions.get(session_id)
        if not state:
            return set()
        locked = set()
        for obj_data in self.get_module_data(session_id).get("objects", {}).values():
            if not isinstance(obj_data, dict) or not obj_data.get("leads_to") or "blocked_when" not in obj_data:
                continue
            if self.engine.evaluate(obj_data["blocked_when"], state):
                locked.add((obj_data.get("location", ""), obj_data["leads_to"]))
        locked.update(self.pursuit.blocked_edges(state, self._get_adjacency_graph(self.get_module_data(session_id))))
        return locked

    def _is_location_visible_in_state(self, state: Dict[str, Any], loc_data: Dict[str, Any]) -> bool:
        if not isinstance(loc_data, dict) or not loc_data:
            return False
        return "visible_when" not in loc_data or self.engine.evaluate(loc_data["visible_when"], state)

    def _is_location_visible(self, session_id: str, location_key: str) -> bool:
        state = self.sessions.get(session_id)
        loc_data = self.get_module_data(session_id).get("locations", {}).get(location_key, {})
        return bool(state) and self._is_location_visible_in_state(state, loc_data)

    def _location_display_name_in_state(self, state: Dict[str, Any], location_key: str, loc_data: Dict[str, Any], is_visited: bool) -> str:
        """未到访：show_name_when_visible 时显示表名，否则 "?"。到访后：有 hidden_name 时，true_name_when 成立才显示真名。"""
        hidden_name = str(loc_data.get("hidden_name") or "")
        name = str(loc_data.get("name") or location_key)
        if not is_visited:
            return (hidden_name or name) if loc_data.get("show_name_when_visible") else "?"
        if hidden_name and not ("true_name_when" in loc_data and self.engine.evaluate(loc_data["true_name_when"], state)):
            return hidden_name
        return name

    def _get_map_frontier(self, session_id: str) -> Set[str]:
        """返回所有已访问地点向外一层可见的未探索地点。"""
        state = self.sessions.get(session_id)
        if not state:
            return set()

        graph = self._get_adjacency_graph(self.get_module_data(session_id))
        visited_locations = set(state.get("visited_locations", []))
        frontier = set()

        for location_key in visited_locations:
            for neighbor_key in graph.get(location_key, []):
                if neighbor_key in visited_locations:
                    continue
                if not self._is_location_visible(session_id, neighbor_key):
                    continue
                frontier.add(neighbor_key)

        return frontier

    def _get_adjacent_moves(self, session_id: str) -> Set[str]:
        state = self.sessions.get(session_id)
        if not state:
            return set()

        current = state["current_location"]
        graph = self._get_adjacency_graph(self.get_module_data(session_id))
        locked_exits = self._get_locked_exits(session_id)
        available_moves = set()

        for neighbor_key in graph.get(current, []):
            if (current, neighbor_key) in locked_exits:
                continue
            if not self._is_location_visible(session_id, neighbor_key):
                continue
            if self.pursuit.door_transition(state, current, neighbor_key)[1]:
                continue
            available_moves.add(neighbor_key)

        return available_moves

    def _get_available_moves(self, session_id: str) -> Set[str]:
        """返回当前地点可以直接前往的相邻地点。"""
        state = self.sessions.get(session_id)
        if not state:
            return set()

        available_moves = set(self._get_adjacent_moves(session_id))
        if self._is_player_movement_restricted_by_pursuer_state(state):
            return available_moves

        current = state["current_location"]
        graph = self._get_adjacency_graph(self.get_module_data(session_id))
        locked_exits = self._get_locked_exits(session_id)
        visited_locations = set(state.get("visited_locations", []))

        for neighbor_key in graph.get(current, []):
            if (current, neighbor_key) in locked_exits:
                continue
            if not self._is_location_visible(session_id, neighbor_key):
                continue
            available_moves.add(neighbor_key)

        queue = [current]
        seen = {current}
        while queue:
            node = queue.pop(0)
            for neighbor_key in graph.get(node, []):
                if neighbor_key in seen:
                    continue
                if (node, neighbor_key) in locked_exits:
                    continue
                if neighbor_key not in visited_locations:
                    continue
                if not self._is_location_visible(session_id, neighbor_key):
                    continue
                seen.add(neighbor_key)
                queue.append(neighbor_key)
                available_moves.add(neighbor_key)

        return available_moves

    def _get_location_display_name(self, session_id: str, location_key: str, is_visited: bool) -> str:
        state = self.sessions.get(session_id) or {}
        loc_data = self.get_module_data(session_id).get("locations", {}).get(location_key, {})
        if not loc_data:
            return location_key
        return self._location_display_name_in_state(state, location_key, loc_data, is_visited)

    def move_player(self, session_id: str, target_key: str) -> Dict[str, Any]:
        """按所有追猎实体的守门、逐格移动和闪避规则执行移动。"""
        state = self.sessions.get(session_id)
        if not state:
            return {"success": False, "message": "会话不存在"}
        self._ensure_runtime_defaults(state)
        if self._current_ending(state):
            return {"success": False, "ending_triggered": True, "message": self.get_game_over_message(session_id)}
        module_data = self.get_module_data(session_id)
        locations = module_data.get("locations", {})
        if target_key not in locations:
            return {"success": False, "message": "无效的目标位置"}
        current = state["current_location"]
        if target_key == current:
            return {"success": True, "message": "已在该位置"}

        eid, transition = self.pursuit.door_transition(state, current, target_key)
        if transition == "exit_guarded_room":
            self.capture_player(session_id, eid, "opened_guarded_door")
            return {
                "success": False, "caught": True, "entity": eid,
                "message": self.pursuit.message(state, eid, "opened_guarded_door", ""),
                "check_result": None, "check_results": [],
            }
        if transition == "enter_guarded_room":
            return {
                "success": False, "warning_blocked": True, "entity": eid,
                "message": self.pursuit.message(state, eid, "guarded_room_blocked", ""),
            }

        if target_key not in self._get_available_moves(session_id):
            if self.pursuit.active(state) and target_key not in self._get_adjacency_graph(module_data).get(current, []):
                messages = [
                    self.pursuit.message(state, entity, "movement_restricted", "{entity_name}已被激活。现在只能逐格移动。")
                    for entity in get_configs(module_data) if self.pursuit.active(state, entity)
                ]
                return {"success": False, "message": " ".join(messages)}
            return {"success": False, "message": "目标位置不可达（路径被锁定）"}

        first_entry_cfg = self._get_location_first_entry_block_config(state, target_key)
        first_entry_configs = first_entry_cfg.get("entries", [first_entry_cfg])
        blocked_warnings = [
            self._consume_first_entry_block(state, config, current_location=current)
            for config in first_entry_configs if config.get("mode", "block") == "block"
        ]
        warning_text = " ".join(text for text in blocked_warnings if text)
        if warning_text:
            return {"success": False, "warning_blocked": True, "message": warning_text}

        check_results = []
        movement_notes = []
        configs = get_configs(module_data)
        for entity in self.pursuit.dodge_entities(state, current, target_key):
            dodge = configs[entity].get("dodge", {})
            check = coc_rules.roll_skill(dodge.get("skill", "闪避"), state.get("player", {}), dodge.get("difficulty", "普通"))
            check["entity"] = entity
            check_results.append(check)
            if not check.get("success"):
                self.capture_player(session_id, entity, "dodge_failed")
                return {
                    "success": False, "caught": True, "entity": entity,
                    "message": self.pursuit.message(state, entity, "dodge_fail", ""),
                    "check_result": check, "check_results": check_results,
                }
            text = self.pursuit.message(state, entity, "dodge_success", "")
            if text:
                movement_notes.append(text)

        state["current_location"] = target_key
        if target_key not in state["visited_locations"]:
            state["visited_locations"].append(target_key)
        cooperative_npc_name, cooperative_npc_state = self._find_awaiting_cooperative_handoff(state)
        if cooperative_npc_name:
            cooperative_location = str(cooperative_npc_state.get("location") or "").strip()
            branch = "player_handoff_success" if target_key == cooperative_location else "player_abandoned"
            branch_changes = self._resolve_preset_task_branch_state(state, cooperative_npc_name, branch)
            task_note = str(branch_changes.get("movement_note") or "").strip()
            if task_note:
                movement_notes.insert(0, task_note)

        effect_notes = []
        ending = self._current_ending(state)
        if not ending:
            ending = self._consume_turn_result(state, self.pursuit.on_player_move(state, current, target_key), effect_notes)
        first_entry_narrative = None
        if not ending:
            chase_underway = self._is_chase_underway(state, module_data)
            for npc_name, npc_data in state["world_state"].get("npcs", {}).items():
                if not isinstance(npc_data, dict) or not self._is_player_follow_companion(npc_data):
                    continue
                split_cfg = self._get_split_under_chase_config(module_data, npc_name)
                # unless：模组声明的例外（例如已经约好一起逃往出口时不再分头）
                if split_cfg and split_cfg.get("unless") and self.engine.evaluate(split_cfg["unless"], state):
                    split_cfg = {}
                if split_cfg and chase_underway:
                    at = str(split_cfg.get("at") or "")
                    rooms = [k for k in (split_cfg.get("rooms") or []) if k in locations]
                    if at and target_key == at and current != at and current not in rooms:
                        note = str(split_cfg.get("proposal_note") or "").strip()
                        if note:
                            movement_notes.append(note)
                    elif at and current == at and target_key in rooms:
                        other = next((k for k in rooms if k != target_key), None)
                        if other:
                            npc_data["companion_mode"] = "wait"
                            npc_data["companion_state"] = "wait"
                            npc_data["companion_task"] = {}
                            npc_data["location"] = other
                            note = str(split_cfg.get("split_note") or "").strip()
                            if note:
                                movement_notes.append(
                                    note.replace("{player_room}", locations[target_key].get("name", target_key))
                                    .replace("{npc_room}", locations[other].get("name", other))
                                )
                            continue
                task = npc_data.get("companion_task", {})
                if not isinstance(task, dict):
                    task = {}
                if max(0, int(task.get("lag", 0) or 0)) == 0:
                    npc_data["location"] = target_key
            warnings = [
                self._consume_first_entry_block(state, config, current_location=current)
                for config in first_entry_configs if config.get("mode") == "warn_only"
            ]
            first_entry_narrative = " ".join(text for text in warnings if text) or None
        hook_ending = self._consume_turn_result(state, self.engine.emit(
            "after_move", state, {"previous_location": current, "target_location": target_key},
        ), effect_notes)
        self._sync_influence_dimensions(state)
        return {
            "success": True,
            "message": f"moved to {locations[target_key].get('name', target_key)}",
            "previous_location": current,
            "check_result": check_results[-1] if check_results else None,
            "check_results": check_results,
            "movement_note": " ".join(movement_notes + effect_notes) or None,
            "effect_notes": effect_notes,
            "first_entry_narrative": first_entry_narrative,
            "ending_triggered": bool(ending or hook_ending),
        }

    def get_reachable_locations(self, session_id: str) -> Set[str]:
        """BFS遍历exits图，跳过锁定出口，返回所有从当前位置可达的location key集合"""
        state = self.sessions.get(session_id)
        if not state:
            return set()

        module_data = self.get_module_data(session_id)
        current = state["current_location"]
        graph = self._get_adjacency_graph(module_data)
        locked_exits = self._get_locked_exits(session_id)

        # 将locked_exits中的location key对应回来（locked中from是location key of the object）
        # 需要将object.location转为location key
        # 注意：locked_exits中的from_loc是object的location字段（这是一个location key）
        # 所以 (from_loc, to_loc) 就是 (location_key, location_key)

        visited = set()
        queue = [current]
        visited.add(current)

        while queue:
            node = queue.pop(0)
            for neighbor in graph.get(node, []):
                if neighbor in visited:
                    continue
                # 检查这条边是否被锁定
                if (node, neighbor) in locked_exits:
                    continue
                visited.add(neighbor)
                queue.append(neighbor)

        return visited

    def get_map_data(self, session_id: str) -> Dict[str, Any]:
        """返回完整地图数据给前端（含战争迷雾计算）"""
        state = self.sessions.get(session_id)
        if not state:
            return {}

        module_data = self.get_module_data(session_id)
        locations = module_data.get("locations", {})
        visited_locations = set(state.get("visited_locations", []))
        visible_keys = visited_locations | self._get_map_frontier(session_id)
        reachable = self._get_available_moves(session_id)
        locked_exits = self._get_locked_exits(session_id)
        name_to_key = self._build_name_to_key_map(module_data)
        available_micro_scenes = self.get_available_micro_scenes(session_id)
        contexts = self.pursuit.contexts(state)
        guard_rooms = {context["guard_room"] for context in contexts.values() if context.get("guard_room")}
        danger_locations = set()
        for eid, config in get_configs(module_data).items():
            marked = self.engine.evaluate(config["danger_marker_when"], state) if "danger_marker_when" in config else self.pursuit.active(state, eid)
            location = self._resolve_entity_location_from_state(state, eid)
            if marked and location:
                danger_locations.add(location)

        # 构建可见节点
        visible_locations = {}
        for key in visible_keys:
            loc_data = locations.get(key, {})
            if not loc_data:
                continue
            if not self._is_location_visible_in_state(state, loc_data):
                continue
            is_visited = key in visited_locations
            display_name = self._location_display_name_in_state(state, key, loc_data, is_visited)

            visible_locations[key] = {
                "display_name": display_name,
                "floor": loc_data.get("floor", 1),
                "visited": is_visited,
            }

            # 可选：模组作者手画的地图坐标 (map_position). 编辑器现在允许浮点 (作者完全自由拖拽,
            # 不再强制吸附到整数网格), 所以这里用 float 透传, 别再 int() 截断了.
            raw_map_pos = loc_data.get("map_position")
            if isinstance(raw_map_pos, dict):
                col_val = raw_map_pos.get("col")
                if isinstance(col_val, (int, float)) and not isinstance(col_val, bool):
                    row_val = raw_map_pos.get("row", 0)
                    if not isinstance(row_val, (int, float)) or isinstance(row_val, bool):
                        row_val = 0
                    visible_locations[key]["map_position"] = {
                        "col": float(col_val),
                        "row": float(row_val),
                    }

            # 可选：模组作者声明的节点地图视觉属性 (2026-05-04 map-node-visual-style).
            # 这四个字段都是可选的, 缺省时由前端 renderer 决定回退 (visited 节点 → mdi-door,
            # 未 visited 节点 → "?"; displayAlpha 默认 0 即透明圆形; displayColor 默认空, 由 state class
            # 决定; badges 默认空数组, 引擎仍会在前端注入 NPC/danger 自动徽章).
            # 校验策略: 类型不对就忽略并跳过 (不写键), 不抛异常以免老模组打不开.
            raw_icon = loc_data.get("icon")
            if isinstance(raw_icon, str) and raw_icon.strip():
                visible_locations[key]["icon"] = raw_icon.strip()
            raw_display_color = loc_data.get("displayColor")
            if isinstance(raw_display_color, str) and raw_display_color.strip():
                visible_locations[key]["displayColor"] = raw_display_color.strip()
            raw_display_alpha = loc_data.get("displayAlpha")
            if isinstance(raw_display_alpha, (int, float)) and not isinstance(raw_display_alpha, bool):
                clamped_alpha = max(0.0, min(1.0, float(raw_display_alpha)))
                visible_locations[key]["displayAlpha"] = clamped_alpha
            raw_badges = loc_data.get("badges")
            if isinstance(raw_badges, list):
                clean_badges: List[Dict[str, Any]] = []
                for badge in raw_badges:
                    if not isinstance(badge, dict):
                        continue
                    badge_icon = badge.get("icon")
                    if not (isinstance(badge_icon, str) and badge_icon.strip()):
                        continue
                    cleaned: Dict[str, Any] = {"icon": badge_icon.strip()}
                    badge_color = badge.get("color")
                    if isinstance(badge_color, str) and badge_color.strip():
                        cleaned["color"] = badge_color.strip()
                    badge_pos = badge.get("position")
                    if isinstance(badge_pos, str) and badge_pos.strip() in {"tr", "tl", "br", "bl"}:
                        cleaned["position"] = badge_pos.strip()
                    clean_badges.append(cleaned)
                if clean_badges:
                    visible_locations[key]["badges"] = clean_badges

            # 可选：作者自定义的地图组名 (map_group, 字符串, 比如 "1F" / "中央大街"). 不填的话
            # 前端会按 floor 数字自动派生 ("1F" / "B1" / "GF" / 等), 跟编辑器派生规则一致.
            raw_map_group = loc_data.get("map_group")
            if isinstance(raw_map_group, str) and raw_map_group.strip():
                visible_locations[key]["map_group"] = raw_map_group.strip()

        # 将当前房间下可用的微场景挂入地图数据，供前端显式展示为特殊入口。
        for micro_scene_id, micro_scene_cfg in available_micro_scenes.items():
            parent_location = str(micro_scene_cfg.get("parent_location") or "").strip()
            if not parent_location:
                continue
            parent_loc = locations.get(parent_location, {})
            visible_locations[micro_scene_id] = {
                "display_name": str(micro_scene_cfg.get("display_name") or micro_scene_cfg.get("name") or micro_scene_id),
                "floor": parent_loc.get("floor", 1),
                "visited": True,
                "is_micro_scene": True,
                "parent_location": parent_location,
            }
            # 微场景跟着 parent 的地图组走
            parent_map_group = parent_loc.get("map_group")
            if isinstance(parent_map_group, str) and parent_map_group.strip():
                visible_locations[micro_scene_id]["map_group"] = parent_map_group.strip()
            reachable.add(micro_scene_id)

        # 应用持久化的地图腐蚀
        corrupt_map = state.get("world_state", {}).get("corrupt_map", {})
        for key, corrupted_name in corrupt_map.items():
            if key in visible_locations:
                visible_locations[key]["display_name"] = corrupted_name

        # 构建可见边
        # 2026-05-04 (map-node-visual-style): 单条 exit 现在可能是字符串 (旧格式)
        # 或 dict {to, style, directed, direction} (新格式). normalize_exit_entry 统一形状.
        # 双向边样式合并规则:
        #   - 若 A->B 与 B->A 都给, 且都是 directed=False 且 style 一致 → dedupe 成一条无向边.
        #   - 若两端 style 不一致, 或任一端 directed=True → 不 dedupe, 各保留一条 directed edge,
        #     让前端按方向独立渲染。
        edges: List[Dict[str, Any]] = []
        visible_keys = set(visible_locations.keys())
        # 先把所有方向性 exit 收齐, 再决定 dedupe.
        directional_exits: Dict[tuple, Dict[str, Any]] = {}
        for key in visible_keys:
            loc_data = locations.get(key, {})
            for raw_exit in loc_data.get("exits", []):
                normalized = normalize_exit_entry(raw_exit)
                neighbor_key = name_to_key.get(normalized["to"])
                if not neighbor_key or neighbor_key not in visible_keys:
                    continue
                # `direction == "from"` 表示这条 exit 实际是反向: 可达性是从 neighbor 到 key.
                # 把它转成 (source, target) tuple.
                if normalized["directed"] and normalized["direction"] == "from":
                    src, dst = neighbor_key, key
                else:
                    src, dst = key, neighbor_key
                directional_exits[(src, dst)] = normalized

        seen_edges: Set[tuple] = set()
        for (src, dst), forward in directional_exits.items():
            unordered = tuple(sorted([src, dst]))
            reverse = directional_exits.get((dst, src))
            forward_directed = forward["directed"]
            forward_style = forward["style"]
            if reverse is not None:
                rev_directed = reverse["directed"]
                rev_style = reverse["style"]
                same_style_both_undirected = (
                    not forward_directed and not rev_directed and forward_style == rev_style
                )
                if same_style_both_undirected:
                    # dedupe to single undirected edge
                    if unordered in seen_edges:
                        continue
                    seen_edges.add(unordered)
                    is_locked = (src, dst) in locked_exits or (dst, src) in locked_exits
                    edge: Dict[str, Any] = {"from": src, "to": dst, "locked": is_locked}
                    if forward_style != "solid":
                        edge["style"] = forward_style
                    edges.append(edge)
                    continue
                # mismatch -> keep both as directed edges
            # emit forward-direction edge
            edge_key = ("dir", src, dst)
            if edge_key in seen_edges:
                continue
            seen_edges.add(edge_key)
            is_locked = (src, dst) in locked_exits or (dst, src) in locked_exits
            edge = {"from": src, "to": dst, "locked": is_locked}
            if forward_style != "solid":
                edge["style"] = forward_style
            if forward_directed:
                edge["directed"] = True
            edges.append(edge)

        # micro-scenes: virtual undirected edges parent <-> micro_scene
        for micro_scene_id, micro_scene_cfg in available_micro_scenes.items():
            parent_location = str(micro_scene_cfg.get("parent_location") or "").strip()
            if not parent_location or parent_location not in visible_keys:
                continue
            unordered = tuple(sorted([parent_location, micro_scene_id]))
            if unordered in seen_edges:
                continue
            seen_edges.add(unordered)
            edges.append({
                "from": parent_location,
                "to": micro_scene_id,
                "locked": False,
            })

        # 收集NPC位置（非威胁实体，仅玩家已访问过的位置）
        npc_marker_locations = set()
        npc_states = state.get("world_state", {}).get("npcs", {})
        module_npcs = get_module_npcs(module_data)
        for npc_name in module_npcs:
            npc_runtime = npc_states.get(npc_name, {})
            npc_loc = npc_runtime.get("location", module_npcs[npc_name].get("location"))
            if npc_loc and npc_loc in visible_locations and npc_loc in visited_locations:
                npc_marker_locations.add(npc_loc)

        current_scene_npcs = self._build_current_scene_npc_list(
            state,
            module_data,
            npc_states,
            current_location=state["current_location"],
        )

        # v3.1.0 (W4): 给可见但不可达的节点附 unreachable_reason, 让前端 tooltip 能解释
        # 给 locked edge 附 lock_reason (目前只有粗分类, 模组没显式给细节就用 generic)
        current_loc = state["current_location"]
        graph = self._get_adjacency_graph(module_data)
        adjacent = set(graph.get(current_loc, []))
        pursuer_restricted = self._is_player_movement_restricted_by_pursuer_state(state)
        reach_set = set(reachable)
        for key, loc_meta in visible_locations.items():
            if key == current_loc or key in reach_set:
                continue
            if key in adjacent:
                # 所有追猎实体的守门边统一标记为 pursuer_lock。
                if current_loc in guard_rooms or key in guard_rooms or pursuer_restricted:
                    loc_meta["unreachable_reason"] = "pursuer_lock"
                elif (current_loc, key) in locked_exits or (key, current_loc) in locked_exits:
                    loc_meta["unreachable_reason"] = "locked_door"
                else:
                    loc_meta["unreachable_reason"] = "blocked"
            else:
                # 非邻接: 中间路径有断点 (锁/未访问/被守)
                if pursuer_restricted:
                    loc_meta["unreachable_reason"] = "pursuer_lock"
                else:
                    loc_meta["unreachable_reason"] = "needs_path"

        # 给 locked edges 加 lock_reason (粗分类)
        for edge in edges:
            if edge["from"] in locations and edge["to"] in locations and (edge["from"] in guard_rooms or edge["to"] in guard_rooms):
                edge["locked"] = True
                edge["lock_reason"] = "pursuer_lock"
            elif edge.get("locked"):
                edge["lock_reason"] = "locked_door"

        return {
            "locations": visible_locations,
            "edges": edges,
            "current_location": state["current_location"],
            "reachable": list(reachable),
            "danger_locations": [
                location_key for location_key in danger_locations
                if location_key in visible_locations
            ],
            "npc_locations": [
                location_key for location_key in npc_marker_locations
                if location_key in visible_locations
            ],
            "current_scene_npcs": current_scene_npcs,
        }

    def _is_npc_revealed_to_player(self, runtime_state: Dict[str, Any]) -> bool:
        """判定 NPC 名字与详细状态是否已被剧情揭露给玩家。

        仅基于运行时积累的交互痕迹判断；模组初始 trust 不视为已揭露，
        以满足"刚见面不应直接知道 NPC 名字"的需求。
        """
        if not isinstance(runtime_state, dict):
            return False
        memory = runtime_state.get("memory", {})
        memory = memory if isinstance(memory, dict) else {}
        contact_keys = (
            "player_facts",
            "topics_discussed",
            "answered_questions",
            "promises",
            "evidence_seen",
            "overheard_remote_dialogue",
            "interaction_history",
        )
        for key in contact_keys:
            value = memory.get(key)
            if value:
                return True
        return False

    def _resolve_player_descriptor(self, runtime_state: Dict[str, Any]) -> Dict[str, Any]:
        """读取由 Rhythm 写回的 player_descriptor，未生成则返回空 dict。"""
        if not isinstance(runtime_state, dict):
            return {}
        descriptor = runtime_state.get("player_descriptor")
        if not isinstance(descriptor, dict):
            return {}
        text = str(descriptor.get("text") or "").strip()
        channel = str(descriptor.get("channel") or "").strip().lower()
        if not text or channel not in {"voice_only", "visual", "name_known"}:
            return {}
        return {"text": text, "channel": channel}

    def _build_current_scene_npc_list(
        self,
        state: Dict[str, Any],
        module_data: Dict[str, Any],
        npc_states: Dict[str, Any],
        current_location: str,
    ) -> List[Dict[str, Any]]:
        """构造当前场景的 NPC/威胁实体信息卡列表。

        显示规则：UI 文本完全由 Rhythm 生成的 player_descriptor 决定。
        - 没有 player_descriptor → 不下发卡片（玩家此刻没感知到，UI 不该提前曝光）
        - 有 player_descriptor → 文本 = descriptor.text，并附带 channel 让前端区分通道
        - 同场景 / 隔墙 / 威胁实体的拓扑分类继续保留，仅决定卡片样式标签
        - 不再下发 status 字段：soft_state.summary 是给文案层的内部指令性文本
          （response_strategy / next_line_goal 派生），不能直接给玩家看
        """
        if not current_location:
            return []

        result: List[Dict[str, Any]] = []
        npc_states = npc_states if isinstance(npc_states, dict) else {}
        seen_ids: Set[str] = set()

        # 1) 同场景普通 NPC
        for npc_name in get_present_npcs_for_location(state, module_data, current_location):
            if npc_name in seen_ids:
                continue
            runtime_state = npc_states.get(npc_name, {}) if isinstance(npc_states.get(npc_name), dict) else {}
            descriptor = self._resolve_player_descriptor(runtime_state)
            if not descriptor:
                continue
            result.append({
                "id": npc_name,
                "display_name": descriptor["text"],
                "channel": descriptor["channel"],
                "name_revealed": descriptor["channel"] == "name_known",
                "presence": "same_room",
                "is_threat": False,
                "from_room": None,
            })
            seen_ids.add(npc_name)

        # 2) 同场景威胁实体
        for threat_name in get_present_threats_for_location(state, module_data, current_location):
            if threat_name in seen_ids:
                continue
            runtime_state = npc_states.get(threat_name, {}) if isinstance(npc_states.get(threat_name), dict) else {}
            descriptor = self._resolve_player_descriptor(runtime_state)
            if not descriptor:
                continue
            result.append({
                "id": threat_name,
                "display_name": descriptor["text"],
                "channel": descriptor["channel"],
                "name_revealed": descriptor["channel"] == "name_known",
                "presence": "same_room",
                "is_threat": True,
                "from_room": None,
            })
            seen_ids.add(threat_name)

        # 3) 隔墙 NPC
        cross_wall = get_cross_wall_npcs(state, module_data, current_location)
        for npc_name, cross_info in cross_wall.items():
            if npc_name in seen_ids:
                continue
            runtime_state = npc_states.get(npc_name, {}) if isinstance(npc_states.get(npc_name), dict) else {}
            descriptor = self._resolve_player_descriptor(runtime_state)
            if not descriptor:
                continue
            from_room_display = ""
            if isinstance(cross_info, dict):
                from_room_display = str(cross_info.get("from_room_display_name") or "").strip()
            result.append({
                "id": npc_name,
                "display_name": descriptor["text"],
                "channel": descriptor["channel"],
                "name_revealed": descriptor["channel"] == "name_known",
                "presence": "cross_wall",
                "is_threat": False,
                "from_room": from_room_display or None,
            })
            seen_ids.add(npc_name)

        return result

    def get_module_data(self, session_id: str = None):
        """获取模组数据"""
        if session_id and session_id in self.sessions:
            module_data = self.sessions[session_id].get("module_data")
            if module_data:
                return module_data

        return {}

    def get_location_context(self, session_id: str, location_key: str = None) -> Dict[str, Any]:
        state = self.sessions.get(session_id)
        if not state:
            return {}
        module_data = self.get_module_data(session_id)
        return build_runtime_location_context(state, module_data, location_key, engine=self.engine)

    def _serialize_value(self, value):
        """递归序列化会话状态中的 deque 等对象"""
        if isinstance(value, deque):
            return list(value)
        if isinstance(value, dict):
            return {
                key: self._serialize_value(item)
                for key, item in value.items()
            }
        if isinstance(value, list):
            return [self._serialize_value(item) for item in value]
        return value
