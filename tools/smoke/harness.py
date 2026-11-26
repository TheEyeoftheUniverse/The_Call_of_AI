"""冒烟测试基座：不依赖宿主与真实 LLM，驱动插件完整回合管线。"""
import asyncio
import copy
import importlib
import json
import os
import random
import sys
import types

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PACKAGE_NAME = "tcoai"
DEFAULT_DICE = 50


def load_package():
    if PACKAGE_NAME not in sys.modules:
        pkg = types.ModuleType(PACKAGE_NAME)
        pkg.__path__ = [REPO_ROOT]
        sys.modules[PACKAGE_NAME] = pkg
    return importlib.import_module(f"{PACKAGE_NAME}.main")


class Dice:
    """固定 d100：队列为空时返回 DEFAULT_DICE。"""

    def __init__(self):
        self.queue = []
        self.rolled = []
        self._orig = random.randint

    def install(self):
        def fake_randint(a, b):
            if (a, b) == (1, 100):
                value = self.queue.pop(0) if self.queue else DEFAULT_DICE
                self.rolled.append(value)
                return value
            return self._orig(a, b)
        random.randint = fake_randint

    def push(self, *values):
        self.queue.extend(values)


class _Response:
    def __init__(self, text):
        self.completion_text = text
        self.role = "assistant"


class FakeProvider:
    def __init__(self, layer, game):
        self.layer = layer
        self.game = game
        self.provider_config = {"id": layer, "model": f"fake-{layer}"}
        self.call_count = 0

    async def text_chat(self, prompt, contexts=None):
        self.call_count += 1
        self.game.calls.append(self.layer)
        self.game.prompts[self.layer] = prompt
        payload = self.game.responses.get(self.layer)
        if payload is None:
            payload = DEFAULT_RESPONSES[self.layer]
        if not isinstance(payload, str):
            payload = json.dumps(payload, ensure_ascii=False)
        return _Response(payload)


# ---------------- 一层（merge_mode）适配 ----------------
# 一层模式下 UnifiedAI 走 provider_failover.text_chat_with_fallback 调模型，
# 但当前 provider_failover 的签名与该调用点不一致（详见 BRIDGE_INFO["mismatches"]）。
# 这里只在 harness 侧做转接，不改引擎文件。

BRIDGE_INFO = {
    "installed": False,
    "mismatches": [],
    "last_result": None,
    "shims": [],
}

UNIFIED_JUDGMENT = {
    "input_type": "action",
    "normalized_action": {"verb": "observe", "target": "房间", "location": "master_bedroom"},
    "check": {"required": False, "skill": None, "difficulty": "none", "reason": "普通观察，无需判定"},
    "effects": [],
    "npc_attitude_updates": {},
    "preset_trigger_matches": [],
    "companion_commands": [],
    "direction": {
        "focus_npc": None, "dialogue_act": "none",
        "response_strategy": "描述环境", "must_respond_points": [], "knowledge_boundary": "",
    },
    "threat_entity_judgment": None,
    "cross_wall_judgment": None,
    "ending_dimensions": {},
    "memory_delta": {"player_facts": {}, "topics_discussed": [], "answered_questions": [], "promises": []},
}

UNIFIED_REVIEW_KEYS = (
    "fact_consistency", "judgment_compliance", "repetition", "knowledge_boundary", "finalize",
)


def unified_reply(final_text="【一层冒烟】你环视昏暗的卧房，一切如常。", judgment=None, review=None):
    """产出合规三段式假回复：```json 判定块``` + 正文 + ```json 复查块```（复查块含 final_text）。"""
    judgment = judgment if judgment is not None else UNIFIED_JUDGMENT
    body = final_text
    items = review if review is not None else {
        key: {"result": "pass", "quote": final_text[:8], "note": ""} for key in UNIFIED_REVIEW_KEYS
    }
    review_block = {"items": items, "final_text": final_text}
    return "\n".join([
        "```json",
        json.dumps(judgment, ensure_ascii=False),
        "```",
        body,
        "```json",
        json.dumps(review_block, ensure_ascii=False),
        "```",
    ])


class _OutcomeShim:
    """把 provider_failover.ProviderCallOutcome 适配成 UnifiedAI 期望的 response 形状。"""

    def __init__(self, outcome):
        self.outcome = outcome
        self.completion_text = getattr(getattr(outcome, "response", None), "completion_text", "")
        metrics = getattr(outcome, "metrics", None) or {}
        self.provider_id = metrics.get("provider_id")
        self.metrics = metrics
        BRIDGE_INFO["shims"].append({"provider_id": self.provider_id, "chars": len(self.completion_text)})


def install_unified_bridge():
    """幂等：让 UnifiedAI 的调用点与本仓 provider_failover 的实际签名对接。仅存在于 harness。"""
    if BRIDGE_INFO["installed"]:
        return BRIDGE_INFO
    load_package()
    failover = importlib.import_module(f"{PACKAGE_NAME}.ai_layers.provider_failover")
    unified_module = importlib.import_module(f"{PACKAGE_NAME}.ai_layers.unified_ai")
    real = failover.text_chat_with_fallback

    async def bridge(*, prompt, system_prompt=None, primary_provider_id=None, fallback_provider_ids=None,
                     engine=None, layer=None, context=None, **_unused):
        outcome = await real(
            context=context,
            primary_provider_id=primary_provider_id,
            fallback_provider_ids=fallback_provider_ids,
            prompt=prompt,
            contexts=[],
            trace_label=layer or "unified_ai",
        )
        return _OutcomeShim(outcome)

    unified_module.text_chat_with_fallback = bridge

    unified_cls = unified_module.UnifiedAI
    if not getattr(unified_cls, "_smoke_wrapped", False):
        original_process_turn = unified_cls.process_turn

        async def process_turn(self, *args, **kwargs):
            result = await original_process_turn(self, *args, **kwargs)
            BRIDGE_INFO["last_result"] = result
            return result

        process_turn._smoke_wrapped = True
        unified_cls.process_turn = process_turn

    BRIDGE_INFO["mismatches"] = [
        "UnifiedAI._call_provider 传 system_prompt/engine/layer/context，"
        "provider_failover.text_chat_with_fallback 要求 contexts/trace_label（无 system_prompt）→ TypeError",
        "UnifiedAI 读 response.completion_text / response.provider_id，"
        "但 text_chat_with_fallback 返回 ProviderCallOutcome(.response/.metrics) → 正文变成对象 repr",
    ]
    BRIDGE_INFO["installed"] = True
    return BRIDGE_INFO


DEFAULT_RESPONSES = {
    "rule": {
        "normalized_action": {"verb": "observe", "target_kind": "location", "target_key": None, "raw_target_text": ""},
        "feasibility": {"ok": True, "reason": None},
        "check": {"required": False, "skill": None, "difficulty": "无需判定"},
        "on_success": {},
        "on_failure": {},
    },
    "rhythm": {"world_changes": {}, "hint": None, "stage_assessment": "smoke"},
    "narrative": {"narrative": "【冒烟叙述】", "summary": "冒烟"},
}


class FakeContext:
    """兼容旧用法：把注入的 FakeProvider 登记到引擎自己的 ProviderRegistry。"""

    def __init__(self, game):
        registry_module = importlib.import_module(f"{PACKAGE_NAME}.ai_layers.provider_registry")
        self.registry = registry_module.ProviderRegistry()
        for layer in ("rule", "rhythm", "narrative"):
            self.registry.register(layer, FakeProvider(layer, game))

    def get_provider(self, provider_id):
        return self.registry.get_provider(provider_id)

    def get_provider_by_id(self, provider_id):
        return self.registry.get_provider_by_id(provider_id)

    def get_all_providers(self):
        return self.registry.get_all_providers()


class Game:
    def __init__(self, module_name, session_id="smoke"):
        self.main = load_package()
        self.dice = Dice()
        self.dice.install()
        self.calls = []
        self.prompts = {}
        self.responses = {}
        self.sid = session_id
        self.update_state_calls = []
        self.plugin = self._build_plugin()
        self.sm = self.plugin.session_manager
        self.sm.create_session(self.sid, module_name)
        self.last = None

    def _build_plugin(self):
        main = self.main

        async def _no_webui(*_args, **_kwargs):
            return None

        main.start_webui_server = _no_webui
        main.create_trpg_app = lambda plugin: None
        config = {
            "rule_ai_provider": "rule",
            "rhythm_ai_provider": "rhythm",
            "narrative_ai_provider": "narrative",
        }
        fake_context = FakeContext(self)
        plugin = main.TheCallOfAIPlugin(config=config, provider_registry=fake_context.registry)
        asyncio.run(plugin.initialize())
        return plugin

    @property
    def state(self):
        return self.sm.get_session(self.sid)

    @property
    def flags(self):
        return self.state["world_state"]["flags"]

    @property
    def location(self):
        return self.state["current_location"]

    @property
    def player(self):
        return self.state["player"]

    def npc(self, name):
        return self.state["world_state"]["npcs"].get(name, {})

    def turn(self, text="", move_to=None, rule=None, rhythm=None, narrative=None, dice=()):
        self.calls = []
        self.responses = {"rule": rule, "rhythm": rhythm, "narrative": narrative}
        if dice:
            self.dice.push(*dice)
        self.last = asyncio.run(
            self.plugin._process_action_core(self.sid, text, history=[], move_to=move_to)
        )
        return self.last

    def unified_turn(self, text="四处看看", reply=None, dice=(), move_to=None):
        """跑一轮 merge_mode=True 的完整回合，并记录 provider 调用次数与 update_state 调用。"""
        install_unified_bridge()
        self.calls = []
        self.update_state_calls = []
        self.responses = {"rule": reply if reply is not None else unified_reply()}
        BRIDGE_INFO["last_result"] = None
        if dice:
            self.dice.push(*dice)
        sm = self.sm
        original = sm.update_state

        def counting_update_state(*args, **kwargs):
            self.update_state_calls.append({"args": args[:3], "kwargs": sorted(kwargs)})
            return original(*args, **kwargs)

        sm.update_state = counting_update_state
        try:
            self.last = asyncio.run(
                self.plugin._process_action_core(
                    self.sid, text, history=[], move_to=move_to, merge_mode=True
                )
            )
        finally:
            sm.update_state = original
        return self.last

    def move(self, location_key, dice=(), rhythm=None):
        return self.turn("", move_to=location_key, rhythm=rhythm, dice=dice)

    def act(self, text, verb="observe", target_kind="location", target_key=None,
            on_success=None, check=None, rhythm=None, dice=(), **extra):
        rule = copy.deepcopy(DEFAULT_RESPONSES["rule"])
        rule["normalized_action"] = {
            "verb": verb,
            "target_kind": target_kind,
            "target_key": target_key,
            "raw_target_text": target_key or "",
        }
        if on_success:
            rule["on_success"] = on_success
        if check:
            rule["check"] = check
        rule.update(extra)
        return self.turn(text, rule=rule, rhythm=rhythm, dice=dice)

    def teleport(self, location_key):
        state = self.state
        state["current_location"] = location_key
        visited = state.setdefault("visited_locations", [])
        if location_key not in visited:
            visited.append(location_key)

    def grant(self, items=(), clues=(), flags=None):
        state = self.state
        inventory = state["player"].setdefault("inventory", [])
        for item in items:
            if item not in inventory:
                inventory.append(item)
        found = state["world_state"].setdefault("clues_found", [])
        for clue in clues:
            if clue not in found:
                found.append(clue)
        state["world_state"]["flags"].update(flags or {})

    @property
    def narrative(self):
        return ((self.last or {}).get("narrative_result") or {}).get("narrative", "")

    @property
    def message(self):
        return ((self.last or {}).get("telemetry") or {}).get("message", "")


class Report:
    def __init__(self):
        self.passed = 0
        self.failed = []
        self.xfailed = []
        self.scenario = ""

    def check(self, condition, label, known_bug=False):
        tag = f"{self.scenario} :: {label}"
        if condition:
            if known_bug:
                self.failed.append(f"{tag}（标记为已知缺陷，但已通过，请移除标记）")
                print(f"  [XPASS] {label}")
            else:
                self.passed += 1
                print(f"  [ OK ] {label}")
        elif known_bug:
            self.xfailed.append(tag)
            print(f"  [XFAIL] {label}")
        else:
            self.failed.append(tag)
            print(f"  [FAIL] {label}")

    def eq(self, actual, expected, label, known_bug=False):
        ok = actual == expected
        self.check(ok, label if ok else f"{label}（实际 {actual!r}，期望 {expected!r}）", known_bug=known_bug)
