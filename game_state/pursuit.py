from .registry import RuntimeContext, TurnResult, readonly


def get_configs(module):
    return {
        entity: data["pursuit"]
        for entity, data in module.get("threat_entities", {}).items()
        if isinstance(data.get("pursuit"), dict)
    }


def default_chase_state():
    return {
        "active": False, "status": "idle", "target": None,
        "activation_round": None, "last_target_location": None,
        "same_location_rounds": 0, "blocked_at": None,
    }


class PursuitEngine:
    def __init__(self, engine):
        self.engine = engine

    def ensure_state(self, state):
        entities = state.setdefault("world_state", {}).setdefault("npcs", {})
        for entity in get_configs(state.get("module_data", {})):
            chase = entities.setdefault(entity, {}).setdefault("chase_state", {})
            for key, value in default_chase_state().items():
                chase.setdefault(key, value)

    def contexts(self, state):
        self.ensure_state(state)
        return {
            entity: self._call(state, entity, "build_context")
            for entity in get_configs(state.get("module_data", {}))
        }

    def active(self, state, entity=None):
        entities = state.get("world_state", {}).get("npcs", {})
        return any(
            entities.get(eid, {}).get("chase_state", {}).get("active")
            for eid in get_configs(state.get("module_data", {}))
            if entity is None or eid == entity
        )

    def _call(self, state, entity, method, result=None, **data):
        config = get_configs(state.get("module_data", {}))[entity]
        entry = self.engine.registry("pursuit_behavior").get(config["behavior"])
        ctx = RuntimeContext(self.engine, state, owner=entry.owner, result=result)
        args = readonly({"entity": entity, "config": config, **data})
        return getattr(entry.impl(), method)(args, ctx)

    def apply_actions(self, state, actions):
        result = TurnResult()
        self.ensure_state(state)
        for action in actions:
            entity = action["entity"]
            if action["action"] == "activate":
                if not self.active(state, entity):
                    self._call(state, entity, "on_activate", result)
            else:
                state["world_state"]["npcs"][entity]["chase_state"] = default_chase_state()
        return result

    def advance(self, state, consume=None):
        self.ensure_state(state)
        result = TurnResult()
        for entity in get_configs(state.get("module_data", {})):
            step = TurnResult()
            self._call(state, entity, "advance", step)
            result.notes.extend(step.notes)
            result.pursuit_actions.extend(step.pursuit_actions)
            result.events.extend(step.events)
            result.ending = result.ending or step.ending
            if consume is not None:
                if consume(step):
                    break
            elif step.ending:
                break
        return result

    def on_player_move(self, state, previous_location, target_location):
        result = TurnResult()
        for entity in get_configs(state.get("module_data", {})):
            self._call(state, entity, "on_player_move", result,
                       previous_location=previous_location, target_location=target_location)
        return result

    def activation_changes(self, state, target_location=None, player_input=""):
        effects = []
        for entity, config in get_configs(state.get("module_data", {})).items():
            if self.active(state, entity):
                continue
            activation = config.get("activation", {})
            if not self.engine.evaluate(activation.get("when"), state):
                continue
            on_action = activation.get("on_action", {})
            entered = bool(target_location) and target_location in activation.get("on_enter", [])
            acted = (
                state.get("current_location") in on_action.get("at", [])
                and any(keyword.lower() in player_input.lower() for keyword in on_action.get("keywords", []))
            )
            if entered or acted:
                effects.append({"pursuit": {"entity": entity, "action": "activate"}})
        return {"effects": effects} if effects else {}

    def door_transition(self, state, current, target):
        for entity, context in self.contexts(state).items():
            guard = context.get("guard_room")
            if guard and current != target:
                if current == guard:
                    return entity, "exit_guarded_room"
                if target == guard:
                    return entity, "enter_guarded_room"
        return None, None

    def blocked_edges(self, state, graph):
        guards = {context["guard_room"] for context in self.contexts(state).values() if context.get("guard_room")}
        return {(source, target) for source, exits in graph.items() for target in exits if source in guards or target in guards}

    def dodge_entities(self, state, current, target):
        contexts = self.contexts(state)
        entities = state.get("world_state", {}).get("npcs", {})
        return [
            entity for entity, context in contexts.items()
            if context.get("contact_location") in (current, target)
            and not (
                context.get("contact_location") == current
                and entities[entity]["chase_state"].get("activation_round") == state.get("round_count")
                and context.get("target") == "player"
            )
        ]

    def block_at_door(self, state):
        location = state.get("current_location")
        if not state.get("module_data", {}).get("locations", {}).get(location, {}).get("has_door"):
            return []
        blocked = []
        for entity, config in get_configs(state.get("module_data", {})).items():
            if not self.active(state, entity) or not config.get("door_blocks", True):
                continue
            runtime = state["world_state"]["npcs"][entity]
            runtime["location"] = location
            runtime["chase_state"].update({
                "status": "blocked", "target": "player", "blocked_at": location,
                "last_target_location": location, "same_location_rounds": 0,
            })
            blocked.append(entity)
        return blocked

    def message(self, state, entity, key, default, **data):
        config = get_configs(state.get("module_data", {}))[entity]
        text = config.get("messages", {}).get(key) or default
        for name, value in {"entity_name": entity, **data}.items():
            text = text.replace("{" + name + "}", str(value))
        return text
