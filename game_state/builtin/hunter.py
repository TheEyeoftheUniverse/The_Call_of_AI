"""按目标上一回合的位置追踪的内置追猎行为。"""


def _runtime(args, ctx):
    npcs = ctx.raw_state.setdefault("world_state", {}).setdefault("npcs", {})
    entity = npcs.setdefault(args["entity"], {})
    chase = entity.get("chase_state")
    if not isinstance(chase, dict):
        chase = {}
        entity["chase_state"] = chase
    return entity, chase


class Hunter:
    def on_activate(self, args, ctx):
        _, chase = _runtime(args, ctx)
        chase.update({
            "active": True,
            "status": "alerted",
            "target": "player",
            "activation_round": ctx.round,
            "last_target_location": ctx.location,
            "same_location_rounds": 0,
            "blocked_at": None,
        })
        chase.pop("last_contact_round", None)

    def advance(self, args, ctx):
        entity, chase = _runtime(args, ctx)
        if not chase.get("active"):
            chase.update({
                "active": False,
                "status": "idle",
                "target": None,
                "activation_round": None,
                "last_target_location": None,
                "same_location_rounds": 0,
                "blocked_at": None,
            })
            chase.pop("last_contact_round", None)
            return
        if chase.get("status") == "blocked":
            return

        config = args.get("config") or {}
        chase["status"] = "pursuing"
        chase["blocked_at"] = None
        target = chase.get("target") or "player"
        if target == "player":
            target_location = ctx.location
        else:
            npcs = ctx.raw_state.get("world_state", {}).get("npcs", {})
            target_location = (npcs.get(target) or {}).get("location")

        current_round = ctx.round
        activation_round = chase.get("activation_round")
        if activation_round is None:
            activation_round = current_round
            chase["activation_round"] = activation_round
            if not chase.get("last_target_location"):
                chase["last_target_location"] = target_location

        # 激活回合保留移动回调记录的旧位置，但仍参与下方的接触计数。
        if current_round > activation_round:
            delay = int(config.get("first_move_delay", 1))
            if current_round - activation_round >= delay:
                destination = chase.get("last_target_location") or target_location
                previous_location = entity.get("location")
                if destination:
                    locations = ctx.module.get("locations") or {}
                    location_data = locations.get(destination) or {}
                    entity["location"] = destination
                    # 只有目标此刻就在这扇门后（目的地 = 目标当前所在）才被门挡住；
                    # 走进目标刚离开的空房间不算被挡（否则会出现「守着一间空屋」）
                    if (
                        destination != previous_location
                        and destination == target_location
                        and location_data.get("has_door")
                        and config.get("door_blocks", True)
                    ):
                        chase["status"] = "blocked"
                        chase["blocked_at"] = destination
            chase["last_target_location"] = target_location

        # 包括刚到达门外的回合：门阻隔不产生同室接触。
        if chase.get("status") == "blocked":
            return
        if chase.get("last_contact_round") == current_round:
            return
        chase["last_contact_round"] = current_round
        if ctx.location and entity.get("location") == ctx.location:
            chase["same_location_rounds"] = int(chase.get("same_location_rounds") or 0) + 1
            if chase["same_location_rounds"] >= int(config.get("capture_after_rounds", 2)):
                ctx.emit("pursuer_capture", entity=args["entity"], reason="same_location_timeout")
        else:
            chase["same_location_rounds"] = 0

    def on_player_move(self, args, ctx):
        entity, chase = _runtime(args, ctx)
        if chase.get("active") and (chase.get("target") or "player") == "player":
            # 玩家主动走进它所在的房间：它就地盯住玩家，不会倒退去玩家刚离开的地方
            if entity.get("location") == args.get("target_location"):
                chase["last_target_location"] = args["target_location"]
            else:
                chase["last_target_location"] = args["previous_location"]

    def build_context(self, args, ctx):
        npcs = (ctx.state.get("world_state") or {}).get("npcs") or {}
        entity = npcs.get(args["entity"]) or {}
        chase = entity.get("chase_state") or {}
        active = bool(chase.get("active"))
        status = str(chase.get("status") or "idle")
        entity_location = str(entity.get("location") or "").strip()
        player_location = ctx.location.strip()
        guard_room = None
        contact_location = None
        if active:
            if status == "blocked":
                guard_room = str(chase.get("blocked_at") or entity_location).strip() or None
            else:
                contact_location = entity_location or None

        relation = "unknown"
        if entity_location and player_location:
            if contact_location == player_location:
                relation = "same_room"
            elif guard_room == player_location:
                relation = "blocked_outside_current_room"
            else:
                relation = "separate_rooms"

        return {
            "active": active,
            "status": status,
            "target": chase.get("target"),
            "entity_name": args["entity"],
            "entity_location": entity_location or None,
            "contact_location": contact_location,
            "player_location": player_location or None,
            "guard_room": guard_room,
            "blocked_at": guard_room,
            "last_target_location": chase.get("last_target_location"),
            "same_location_rounds": int(chase.get("same_location_rounds") or 0),
            "player_relation": relation,
        }


def register(api):
    api.register_pursuit_behavior(
        "hunter", Hunter, doc="追踪目标上一回合的位置；支持移动延迟、门阻隔与同室超时抓捕",
    )
