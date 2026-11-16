"""冒烟测试基座：不依赖 AstrBot 与真实 LLM，驱动插件完整回合管线。"""
import asyncio
import copy
import importlib
import json
import logging
import os
import random
import sys
import types

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PACKAGE_NAME = "tcoai"
DEFAULT_DICE = 50


def _install_fake_astrbot():
    if "astrbot.api" in sys.modules:
        return
    logger = logging.getLogger("smoke")
    logger.addHandler(logging.NullHandler())
    logger.propagate = False

    astrbot = types.ModuleType("astrbot")
    api = types.ModuleType("astrbot.api")
    api.logger = logger
    star = types.ModuleType("astrbot.api.star")
    event = types.ModuleType("astrbot.api.event")

    class Context:
        pass

    class Star:
        def __init__(self, context):
            self.context = context

    def register(*_args, **_kwargs):
        return lambda cls: cls

    class _Filter:
        class EventMessageType:
            ALL = "all"

        @staticmethod
        def command(*_args, **_kwargs):
            return lambda fn: fn

        @staticmethod
        def event_message_type(*_args, **_kwargs):
            return lambda fn: fn

    star.Context = Context
    star.Star = Star
    star.register = register
    event.filter = _Filter
    event.AstrMessageEvent = object
    api.star = star
    api.event = event
    astrbot.api = api
    sys.modules.update({
        "astrbot": astrbot,
        "astrbot.api": api,
        "astrbot.api.star": star,
        "astrbot.api.event": event,
    })


def load_package():
    _install_fake_astrbot()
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

    async def text_chat(self, prompt, contexts=None):
        self.game.calls.append(self.layer)
        self.game.prompts[self.layer] = prompt
        payload = self.game.responses.get(self.layer)
        if payload is None:
            payload = DEFAULT_RESPONSES[self.layer]
        if not isinstance(payload, str):
            payload = json.dumps(payload, ensure_ascii=False)
        return _Response(payload)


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
    def __init__(self, game):
        self._providers = {layer: FakeProvider(layer, game) for layer in ("rule", "rhythm", "narrative")}

    def get_provider_by_id(self, provider_id):
        return self._providers.get(provider_id)


class Game:
    def __init__(self, module_name, session_id="smoke"):
        self.main = load_package()
        self.dice = Dice()
        self.dice.install()
        self.calls = []
        self.prompts = {}
        self.responses = {}
        self.sid = session_id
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
        plugin = main.TheCallOfAIPlugin(FakeContext(self), config=config)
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
