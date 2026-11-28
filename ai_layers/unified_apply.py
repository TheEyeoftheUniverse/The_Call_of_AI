"""unified_apply：把 UnifiedAI 判定块转成与 RuleAI.build_hard_changes 同构的 hard_changes。

本文件**只产出判定侧结构**：掷骰（清单 15）、SAN 检定与扣减（16）、硬变化组装落盘（17）
是一级程序结算（main.py 侧 build_hard_changes + apply_world_changes，工单 B 接线），
在此**不重写、不调用** apply_world_changes。

规则提案（清单 F-29「AI 新增规则」）：只收数据规则；schema 校验 + 数值钳制后
写入本局存档的规则 overlay，基础模组文件永不改写，冲突时基底优先，overlay 只补空白，
并记台账。落地如需碰收尾链：本文件只提供函数，接线留工单 B。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

# 2026-11-23 抓包实证：部分模型把 <think>…</think> 内联进 content，不剥 JSON 必死。
# 多次、跨行、贪婪度按需（[\s\S]*? 跨行）。
_THINK_RE = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)
_THINK_OPEN_ONLY_RE = re.compile(r"<think>[\s\S]*\Z", re.IGNORECASE)
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)


def strip_think_tags(text: str) -> str:
    """剥掉内联思考段；只剥壳不改语义，解析前必须先过此函数。"""
    text = _THINK_RE.sub("", text)
    # 只有开标签没闭标签（模型忘收口）：从 <think> 起全丢，避免污染 JSON。
    text = _THINK_OPEN_ONLY_RE.sub("", text)
    return text.strip()


def strip_json_fence(text: str) -> str:
    """剥 ```json / ``` 围栏；带围栏内容整体捕获，无围栏原样返回。"""
    m = _JSON_FENCE_RE.search(text)
    if m:
        return m.group(1).strip()
    return text.strip()


# 清单第 7 项：允许的效果词表（与 build_hard_changes 产出的键一一对应）。
EFFECT_VOCAB = {
    "hp_delta": (int, (-100, 100)),
    "san_delta": (int, (-99, 0)),
    "clues": (list, None),
    "inventory_add": (list, None),
    "inventory_remove": (list, None),
    "flags": (dict, None),
    "npc_move": (dict, None),
    "npc_updates": (dict, None),
    "threat_entity_updates": (dict, None),
}

# 清单第 8 项：信任/态度档位枚举（程序落盘前的档位枚举校验）。
TRUST_TIERS = {"hostile", "wary", "neutral", "warm", "trusted"}
ATTITUDE_ENUM = {"friendly", "neutral", "suspicious", "hostile"}

# 清单第 6 项：难度档枚举（只裁定不掷骰）。
DIFFICULTY_ENUM = {"regular", "hard", "extreme", "none"}


# ----------------------------------------------------------------------
# 判定块 → hard_changes（与 build_hard_changes 同构）+ 逐项程序校验
# 单项不过 → 丢该项并记日志；整体解析失败 → 返回空 hard_changes。
# ----------------------------------------------------------------------
def _num_in_range(value: Any, bounds: tuple) -> bool:
    try:
        iv = int(value)
    except (TypeError, ValueError):
        return False
    lo, hi = bounds
    return lo <= iv <= hi


def _module_locations(module_data: dict) -> set[str]:
    """清单第 5/7 项的地点存在性对照：模组 locations 为准。"""
    locs = (module_data or {}).get("locations")
    if isinstance(locs, dict):
        return {str(k) for k, _ in locs.items()}
    if isinstance(locs, list):
        return {str(x) for x in locs}
    return set()


def _module_npcs(module_data: dict) -> set[str]:
    npcs = (module_data or {}).get("npcs")
    if isinstance(npcs, dict):
        return {str(k) for k in npcs.keys()}
    if isinstance(npcs, list):
        return {str((x or {}).get("name") or x) for x in npcs}
    return set()


def parse_judgment(raw_judgment_block: str) -> dict:
    """判定块文本 → dict。剥 think → 剥围栏 → json.loads。
    失败返回 {}（调用方按降级处理：不落二级变化，正文照常）。"""
    text = strip_think_tags(raw_judgment_block)
    text = strip_json_fence(text)
    try:
        data = json.loads(text)
        return data if isinstance(data, dict) else {}
    except (json.JSONDecodeError, ValueError) as e:
        logger.error("[unified_apply] judgment JSON parse failed: %s", e)
        return {}


def validate_and_build_changes(judgment: dict, module_data: dict) -> tuple[dict, list[str]]:
    """逐项校验判定块，产出 hard_changes（build_hard_changes 同构键）。

    返回 (hard_changes, dropped)，dropped 是被丢弃项的日志说明列表。
    """
    dropped: list[str] = []
    if not isinstance(judgment, dict) or not judgment:
        return {}, ["judgment empty or unparseable"]

    changes: dict = {}

    # ---- 效果计划（第 7 项）：词表 + 数值范围校验，逐项可弃 ----
    effects = judgment.get("effects")
    effects = effects if isinstance(effects, list) else []
    for idx, eff in enumerate(effects):
        if not isinstance(eff, dict):
            dropped.append(f"effects[{idx}]: not an object")
            continue
        etype = str(eff.get("type") or "")
        if etype not in EFFECT_VOCAB:
            dropped.append(f"effects[{idx}].type '{etype}': not in vocab")
            continue
        value = eff.get("value")
        kind, bounds = EFFECT_VOCAB[etype]
        if bounds is not None and not _num_in_range(value, bounds):
            dropped.append(f"effects[{idx}].{etype} value {value!r}: out of range {bounds}")
            continue
        if kind is int:
            changes[etype] = int(value)
        elif kind is list:
            items = value if isinstance(value, list) else [value]
            existing = list(changes.get(etype) or [])
            existing.extend(str(x) for x in items if x)
            changes[etype] = existing
        else:  # dict 形（flags / npc_move / npc_updates / threat_entity_updates）
            if not isinstance(value, dict):
                dropped.append(f"effects[{idx}].{etype}: value must be object")
                continue
            merged = dict(changes.get(etype) or {})
            merged.update(value)
            changes[etype] = merged

    # ---- 动作归一化（第 5 项）：地点存在性对照 module_data ----
    normalized = judgment.get("normalized_action")
    if isinstance(normalized, dict):
        loc = str(normalized.get("location") or "")
        known = _module_locations(module_data)
        if loc and known and loc not in known:
            dropped.append(f"normalized_action.location '{loc}': not in module locations")
            normalized["location"] = ""
            normalized["location_verified"] = False

    # ---- 检定裁定（第 6 项）：难度档枚举；只裁定不掷骰 ----
    check = judgment.get("check")
    if isinstance(check, dict):
        diff = str(check.get("difficulty") or "none").lower()
        if diff not in DIFFICULTY_ENUM:
            dropped.append(f"check.difficulty '{diff}': not in enum")
            check["difficulty"] = "none"

    # ---- 信任/态度（第 8 项）：档位枚举；落盘由程序做，这里只验形 ----
    attitudes = judgment.get("npc_attitude_updates")
    if isinstance(attitudes, dict):
        clean: dict = {}
        known_npcs = _module_npcs(module_data)
        for name, upd in attitudes.items():
            if not isinstance(upd, dict):
                dropped.append(f"npc_attitude_updates[{name}]: not an object")
                continue
            tier = str(upd.get("trust_tier") or "").lower()
            if tier and tier not in TRUST_TIERS:
                dropped.append(f"npc_attitude_updates[{name}].trust_tier '{tier}': not in enum")
                continue
            if known_npcs and str(name) not in known_npcs:
                dropped.append(f"npc_attitude_updates[{name}]: unknown npc")
                continue
            clean[str(name)] = {"trust_tier": tier or None, "attitude_note": str(upd.get("attitude_note") or "")}
        for npc_name, npc_update in clean.items():
            changes.setdefault("npc_updates", {}).setdefault(npc_name, {}).update(npc_update)

    # ---- 威胁实体（第 12 项）/跨墙（第 13 项）：程序验条件/墙对确实存在于模组数据 ----
    threat_j = judgment.get("threat_entity_judgment")
    if isinstance(threat_j, dict) and threat_j:
        configs = (module_data or {}).get("threat_entities") or (module_data or {}).get("threats") or {}
        entity_id = str(threat_j.get("entity_id") or "")
        known_entities = set(configs.keys()) if isinstance(configs, dict) else set()
        if entity_id and known_entities and entity_id not in known_entities:
            dropped.append(f"threat_entity_judgment.entity_id '{entity_id}': not in module data")
            threat_j = None
        else:
            cond_ref = str(threat_j.get("condition_ref") or "")
            known_conds: set[str] = set()
            if isinstance(configs, dict):
                for cfg in configs.values():
                    if isinstance(cfg, dict):
                        for trig in cfg.get("triggers") or []:
                            if isinstance(trig, dict) and trig.get("on_enter"):
                                known_conds.add(f"on_enter:{trig['on_enter']}")
                            if isinstance(trig, dict) and trig.get("on_action"):
                                known_conds.add(f"on_action:{trig['on_action']}")
            if cond_ref and known_conds and cond_ref not in known_conds:
                dropped.append(f"threat_entity_judgment.condition_ref '{cond_ref}': not in module triggers")
                threat_j = None
            else:
                changes.setdefault("threat_entity_updates", {})
                changes["threat_entity_updates"] = dict(changes["threat_entity_updates"])
                changes["threat_entity_updates"]["_judgment"] = threat_j

    cross_j = judgment.get("cross_wall_judgment")
    if isinstance(cross_j, dict) and cross_j:
        pairs = (module_data or {}).get("cross_wall_pairs")
        pair = str(cross_j.get("wall_pair") or "")
        if pair:
            known_pairs = set()
            if isinstance(pairs, list):
                for p in pairs:
                    if isinstance(p, list):
                        known_pairs.add("||".join(str(x) for x in p))
                    elif isinstance(p, dict):
                        known_pairs.add("||".join(str(p.get(k) or "") for k in ("a", "b")))
                    else:
                        known_pairs.add(str(p))
            elif isinstance(pairs, dict):
                known_pairs = set(pairs.keys())
            if known_pairs and pair not in known_pairs and f"{pair}" not in known_pairs:
                dropped.append(f"cross_wall_judgment.wall_pair '{pair}': not in module cross_wall_pairs")
                cross_j = None
        else:
            cross_j = None
        if cross_j:
            changes.setdefault("_cross_wall", cross_j)

    # ---- 预置任务触发匹配（第 9 项）：验 trigger_description 确实在模组数据里 ----
    preset_matches = judgment.get("preset_trigger_matches")
    if isinstance(preset_matches, list) and preset_matches:
        valid: list[dict] = []
        presets = (module_data or {}).get("presets") or (module_data or {}).get("preset_tasks") or []
        known_descs = set()
        for p in presets:
            if isinstance(p, dict):
                for trig in p.get("triggers") or []:
                    if isinstance(trig, dict):
                        known_descs.add(str(trig.get("description") or ""))
                    elif isinstance(trig, str):
                        known_descs.add(trig)
        for m in preset_matches:
            if not isinstance(m, dict):
                dropped.append("preset_trigger_matches item: not an object")
                continue
            desc = str(m.get("trigger_description") or "")
            if known_descs and desc not in known_descs:
                dropped.append(f"preset_trigger_matches.trigger_description '{desc[:40]}': not in module presets")
                continue
            valid.append(m)
        if valid:
            changes["_preset_trigger_matches"] = valid

    # ---- 结局维度（第 14 项）：只收布尔，非法键丢弃 ----
    endings = judgment.get("ending_dimensions")
    if isinstance(endings, dict) and endings:
        bools = {str(k): bool(v) for k, v in endings.items() if isinstance(v, bool)}
        if len(bools) != len(endings):
            dropped.append("ending_dimensions: non-bool values dropped")
        if bools:
            changes["_ending_dimensions"] = bools

    return changes, dropped


# ----------------------------------------------------------------------
# 取物强制校验：线索 / 物品增减 / 标记只认模组数据与本轮程序裁定（不信模型自报）
# ----------------------------------------------------------------------
def _needs_skill_check(obj: dict) -> bool:
    return "{检定:" in str((obj or {}).get("description") or "")


def _blocked_by_npc(obj: dict, game_state: dict) -> bool:
    """blocked_when.npc 条件成立 → 该物件此刻拿不到（目前只支持 field=location / op===）。"""
    blocked = (obj or {}).get("blocked_when")
    npc_rule = blocked.get("npc") if isinstance(blocked, dict) else None
    if not isinstance(npc_rule, dict):
        return False
    if str(npc_rule.get("field") or "") != "location" or str(npc_rule.get("op") or "") != "==":
        return False
    npc_id = str(npc_rule.get("id") or "")
    value = str(npc_rule.get("value") or "")
    runtime = (((game_state or {}).get("world_state") or {}).get("npcs") or {}).get(npc_id)
    runtime_loc = runtime.get("location") if isinstance(runtime, dict) else None
    return bool(npc_id) and str(runtime_loc or "") == value


def protected_flags(module_data: dict) -> set[str]:
    """模组里由程序认的标记全集：模型只能写不在此集合里的新标记（纯叙事记账）。"""
    flags: set[str] = set()

    def walk(node) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "initial_flags" and isinstance(value, dict):
                    flags.update(str(k) for k in value.keys())
                if key == "flag" and isinstance(value, str) and value:
                    flags.add(value)
                if key == "set_flags" and isinstance(value, dict):
                    flags.update(str(k) for k in value.keys())
                if isinstance(key, str) and key.endswith("_flag") and isinstance(value, str) and value:
                    flags.add(value)
                walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(module_data or {})
    return flags


def enforce_acquisitions(
    changes: dict,
    game_state: dict,
    module_data: dict,
    rule_result: dict,
    location: str,
) -> list[str]:
    """强制裁剪线索 / 物品增减 / 标记，原地修改 changes，返回被丢弃项说明。

    线索与可拿取物品必须是模组 objects 里、就在本轮行动地点、本轮检定成功（若物件
    要求）且未被在场 NPC 挡住的物件；标记不得覆盖模组里的程序标记（结局、守卫、任务）。
    """
    dropped: list[str] = []
    if not isinstance(changes, dict):
        return dropped

    objects = (module_data or {}).get("objects")
    objects = objects if isinstance(objects, dict) else {}
    world_state = (game_state or {}).get("world_state") or {}
    player = (game_state or {}).get("player") or {}
    found_clues = set(world_state.get("clues_found") or [])
    inventory = list(player.get("inventory") or [])
    here = str(location or "")
    rule_result = rule_result if isinstance(rule_result, dict) else {}
    check_passed = rule_result.get("check_type") == "skill_check" and bool(rule_result.get("success"))

    # ---- 线索：模组线索物件 + 就在原地 + 未拥有 + 检定门槛 + 未被 NPC 挡住 ----
    clues = changes.get("clues")
    if isinstance(clues, list):
        kept_clues: list[str] = []
        for raw in clues:
            name = str(raw)
            obj = objects.get(name)
            if not isinstance(obj, dict) or obj.get("type") != "clue":
                dropped.append(f"clues '{name}': 不是模组线索物件")
                continue
            if name in found_clues:
                continue  # 已经拥有：静默去掉
            if str(obj.get("location") or "") != here:
                dropped.append(f"clues '{name}': 不在本轮行动地点 {here or '(空)'}")
                continue
            if _blocked_by_npc(obj, game_state):
                dropped.append(f"clues '{name}': 被在场 NPC 挡住")
                continue
            if _needs_skill_check(obj) and not check_passed:
                dropped.append(f"clues '{name}': 需要本轮检定成功")
                continue
            kept_clues.append(name)
        if kept_clues:
            changes["clues"] = kept_clues
        else:
            changes.pop("clues", None)

    # ---- 获得物品：可拿取 + 就在原地 + 未拥有 + 检定门槛 + 未被 NPC 挡住 ----
    added = changes.get("inventory_add")
    if isinstance(added, list):
        kept_items: list[str] = []
        for raw in added:
            name = str(raw)
            obj = objects.get(name)
            if not isinstance(obj, dict) or not obj.get("can_take"):
                dropped.append(f"inventory_add '{name}': 不是可拿取物件")
                continue
            if str(obj.get("location") or "") != here:
                dropped.append(f"inventory_add '{name}': 不在本轮行动地点 {here or '(空)'}")
                continue
            if name in inventory:
                dropped.append(f"inventory_add '{name}': 已在玩家背包")
                continue
            if _blocked_by_npc(obj, game_state):
                dropped.append(f"inventory_add '{name}': 被在场 NPC 挡住")
                continue
            if _needs_skill_check(obj) and not check_passed:
                dropped.append(f"inventory_add '{name}': 需要本轮检定成功")
                continue
            kept_items.append(name)
        if kept_items:
            changes["inventory_add"] = kept_items
        else:
            changes.pop("inventory_add", None)

    # ---- 失去物品：只保留背包里确实有的 ----
    removed = changes.get("inventory_remove")
    if isinstance(removed, list):
        kept_removed = [str(x) for x in removed if str(x) in inventory]
        lost = [str(x) for x in removed if str(x) not in inventory]
        if lost:
            dropped.append(f"inventory_remove: 不在玩家背包 {lost}")
        if kept_removed:
            changes["inventory_remove"] = kept_removed
        else:
            changes.pop("inventory_remove", None)

    # ---- 标记：模组程序标记一律不接受模型覆盖;仅有 model_settable_flags 白名单且条件成立时可置 true ----
    flags = changes.get("flags")
    if isinstance(flags, dict):
        from ..game_state.conditions import evaluate

        protected = protected_flags(module_data)
        settable = (module_data or {}).get("model_settable_flags")
        settable = settable if isinstance(settable, dict) else {}
        kept_flags: dict = {}
        for name, value in flags.items():
            key = str(name)
            if key in protected:
                rule = settable.get(key)
                allowed = (
                    isinstance(rule, dict)
                    and value is True
                    and evaluate(rule.get("when"), game_state)
                )
                if not allowed:
                    dropped.append(f"flags '{key}': 受保护的程序标记")
                    continue
            kept_flags[key] = value
        if kept_flags:
            changes["flags"] = kept_flags
        else:
            changes.pop("flags", None)

    return dropped


# ----------------------------------------------------------------------
# 记忆增量（清单 27）与 companion_commands / direction（10/11）：
# 属判定侧结构，程序合并存储；这里只做形状归一，不写存储（接线工单 B）。
# ----------------------------------------------------------------------
def extract_memory_delta(judgment: dict) -> dict:
    delta = judgment.get("memory_delta")
    delta = delta if isinstance(delta, dict) else {}
    out = {
        "player_facts": delta.get("player_facts") if isinstance(delta.get("player_facts"), dict) else {},
        "topics_discussed": [str(x) for x in (delta.get("topics_discussed") or []) if x],
        "answered_questions": [str(x) for x in (delta.get("answered_questions") or []) if x],
        "promises": [str(x) for x in (delta.get("promises") or []) if x],
        "world_facts": [str(x)[:40] for x in (delta.get("world_facts") or []) if x][:3],
    }
    return out


def extract_companion_commands(judgment: dict) -> list[dict]:
    cmds = judgment.get("companion_commands")
    cmds = cmds if isinstance(cmds, list) else []
    allowed = {"follow", "wait", "search", "return"}
    out: list[dict] = []
    for c in cmds:
        if isinstance(c, dict) and str(c.get("command") or "").lower() in allowed:
            out.append({"npc_name": str(c.get("npc_name") or ""), "command": str(c.get("command")).lower()})
    return out


# ----------------------------------------------------------------------
# AI 新增规则（清单 F-29）：数据规则校验 + overlay 落地（基底优先）
# ----------------------------------------------------------------------
RULE_PROPOSAL_SCHEMA = {
    "name": str,
    "description": str,
    "conditions": list,
    "effects": list,
    "scope": str,
}
RULE_SCOPE_ENUM = {"judgment", "narrative", "numeric"}
# scope=numeric 的程序钳值区间（清单：骰制与数值经济只许窄区间提议）。
NUMERIC_CLAMP = {"san_delta": (-3, 0), "hp_delta": (-3, 0), "difficulty_shift": (-1, 1)}


def validate_rule_proposals(judgment: dict) -> tuple[list[dict], list[str]]:
    """校验 rule_proposals：schema + scope 枚举 + 数值钳值。0–1 条/轮，不过即弃。"""
    dropped: list[str] = []
    proposals = judgment.get("rule_proposals")
    if proposals is None:
        return [], dropped
    if isinstance(proposals, dict):
        proposals = [proposals]
    if not isinstance(proposals, list):
        dropped.append("rule_proposals: not a list")
        return [], dropped
    proposals = proposals[:1]  # 清单：0–1 条/轮
    out: list[dict] = []
    for idx, p in enumerate(proposals):
        if not isinstance(p, dict):
            dropped.append(f"rule_proposals[{idx}]: not an object")
            continue
        for field, ftype in RULE_PROPOSAL_SCHEMA.items():
            if field not in p or not isinstance(p[field], ftype):
                dropped.append(f"rule_proposals[{idx}].{field}: missing or wrong type")
                p = None
                break
        if p is None:
            continue
        scope = str(p["scope"]).lower()
        if scope not in RULE_SCOPE_ENUM:
            dropped.append(f"rule_proposals[{idx}].scope '{scope}': not in enum")
            continue
        if scope == "numeric":
            effects = p["effects"] or []
            clamped: list[dict] = []
            for eff in effects:
                if not isinstance(eff, dict):
                    dropped.append(f"rule_proposals[{idx}].numeric effect: not an object")
                    continue
                key = str(eff.get("type") or "")
                if key in NUMERIC_CLAMP:
                    lo, hi = NUMERIC_CLAMP[key]
                    try:
                        val = int(eff.get("value"))
                    except (TypeError, ValueError):
                        dropped.append(f"rule_proposals[{idx}].{key}: non-int value")
                        continue
                    eff = dict(eff, value=max(lo, min(hi, val)))
                clamped.append(eff)
            p = dict(p, effects=clamped)
        out.append(dict(p, scope=scope))
    return out, dropped


def apply_rule_overlay(overlay: dict, proposals: list[dict], module_data: dict) -> tuple[dict, list[dict]]:
    """把过校验的提案合入本局规则 overlay。基底优先：只补空白，不覆盖模组既有键。

    返回 (new_overlay, ledger)。**不写盘、不碰收尾链**——存档落盘与台账写入
    由调用方（main.py 收尾段）执行，接线留工单 B。
    """
    new_overlay = dict(overlay or {})
    ledger: list[dict] = []
    base_effects = {
        str(e.get("type") if isinstance(e, dict) else e)
        for e in ((module_data or {}).get("rules") or {}).get("effects", [])
        if isinstance(e, dict) or True
    }
    base_conditions = set(((module_data or {}).get("rules") or {}).get("condition_primitives", []))
    for p in proposals:
        name = str(p.get("name") or "").strip()
        if not name:
            continue
        if name in new_overlay:
            # 冲突：基底/既有 overlay 规则优先，本提案弃。
            ledger.append({"name": name, "accepted": False, "reason": "conflict: base/overlay rule wins"})
            continue
        if base_effects and not base_effects.issuperset({str(e.get("type") if isinstance(e, dict) else e) for e in p.get("effects", []) if isinstance(e, dict) or True}):
            ledger.append({"name": name, "accepted": False, "reason": "effect outside vocab"})
            continue
        if base_conditions and not base_conditions.issuperset({str(c) for c in p.get("conditions", [])}):
            ledger.append({"name": name, "accepted": False, "reason": "condition outside primitives"})
            continue
        new_overlay[name] = {
            "name": name,
            "description": str(p.get("description") or ""),
            "conditions": list(p.get("conditions") or []),
            "effects": list(p.get("effects") or []),
            "scope": str(p.get("scope") or "judgment"),
            "source": "ai_proposal",
        }
        ledger.append({"name": name, "accepted": True, "scope": p.get("scope")})
    return new_overlay, ledger



# ---------------------------------------------------------------------------
# 一层模式的骰子：程序先掷，模型按骰点写正文，程序再独立裁定成败（不信模型自报）
# ---------------------------------------------------------------------------
def _sancheck_spec_for(name: str, module_data: dict) -> str:
    for section in ("objects", "threat_entities", "locations"):
        entry = ((module_data or {}).get(section) or {}).get(name)
        if isinstance(entry, dict) and entry.get("sancheck"):
            return str(entry["sancheck"])
    return ""


def sancheck_candidates(game_state: dict, module_data: dict) -> list[dict]:
    """当前场景内、尚未触发过的 SAN 检定来源（物品 / 在场威胁 / 地点本身）。"""
    from ..game_state.location_context import get_present_threats_for_location

    loc = str((game_state or {}).get("current_location") or "")
    triggered = set(((game_state or {}).get("world_state") or {}).get("triggered_sanchecks") or [])
    names = [
        name for name, obj in ((module_data or {}).get("objects") or {}).items()
        if isinstance(obj, dict) and obj.get("location") == loc
    ]
    names += list(get_present_threats_for_location(game_state, module_data, loc))
    names.append(loc)
    out = []
    for name in names:
        spec = _sancheck_spec_for(name, module_data)
        if spec and name not in triggered:
            out.append({"source": name, "spec": spec})
    return out


def resolve_unified_dice(judgment: dict, game_state: dict, module_data: dict, dice: dict) -> dict:
    """按预掷骰点裁定本轮技能检定与 SAN 检定。

    返回 {"rule_result": {...}, "sancheck_result": {...}|None, "mismatch": str}；
    mismatch 非空表示模型在判定块里自报的成败与程序裁定不一致（调用方据此整轮重写）。
    """
    from ..game_state import coc_rules
    from ..game_state.character_card import get_check_value

    judgment = judgment if isinstance(judgment, dict) else {}
    player = (game_state or {}).get("player") or {}
    mismatch = []

    check = judgment.get("check") if isinstance(judgment.get("check"), dict) else {}
    skill = str(check.get("skill") or "").strip()
    difficulty = coc_rules.normalize_difficulty(
        {"regular": "普通", "hard": "困难", "extreme": "极难", "none": "无需判定"}.get(
            str(check.get("difficulty") or "").strip().lower(), check.get("difficulty")
        ),
        empty=coc_rules.DIFFICULTY_NONE,
    )
    if check.get("required") and skill and difficulty != coc_rules.DIFFICULTY_NONE:
        value = get_check_value(skill, player)
        threshold = coc_rules.get_threshold(value, difficulty)
        roll = int(dice["d100"])
        success = roll <= threshold
        crit_s, crit_f = roll <= 5, roll >= 96
        rule_result = {
            "check_type": "skill_check",
            "skill": skill,
            "difficulty": difficulty,
            "player_skill": value,
            "threshold": threshold,
            "roll": roll,
            "success": success,
            "critical_success": crit_s,
            "critical_failure": crit_f,
            "result_description": coc_rules.describe_result(success, crit_s, crit_f),
        }
        claimed = str(check.get("outcome") or "").strip().lower()
        if claimed in ("success", "failure") and (claimed == "success") != success:
            mismatch.append(f"{skill}{difficulty}检定 骰{roll}/阈值{threshold} 应为{'成功' if success else '失败'}，判定块写了{claimed}")
    else:
        rule_result = {"check_type": None, "success": True, "result_description": "无需检定"}

    sancheck_result = None
    source = str(judgment.get("sancheck_source") or "").strip()
    if source:
        allowed = {c["source"]: c["spec"] for c in sancheck_candidates(game_state, module_data)}
        if source in allowed:
            roll = int(dice["san_d100"])
            threshold = int(player.get("san") or 0)
            success = roll <= threshold
            ok_loss, fail_loss = coc_rules.parse_sancheck_spec(allowed[source])
            sancheck_result = {
                "check_type": "sancheck",
                "sancheck_spec": allowed[source],
                "entity_name": source,
                "threshold": threshold,
                "roll": roll,
                "success": success,
                "san_loss": ok_loss if success else fail_loss,
            }
    return {"rule_result": rule_result, "sancheck_result": sancheck_result, "mismatch": "；".join(mismatch)}
