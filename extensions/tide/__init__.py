def _water_level(ctx):
    return 2 if ctx.round % 6 >= 3 else 0


def high_tide(args, ctx):
    return _water_level(ctx) == 2


def flood(args, ctx):
    location = args["location"]
    flooded = ctx.ext_state.setdefault("flooded_locations", [])
    if location not in flooded:
        flooded.append(location)
    ctx.note(f"海水涌入了{ctx.module['locations'][location].get('name', location)}。")
    if ctx.location == location:
        ctx.apply({"hp_delta": -abs(args.get("damage", 2))})
        ctx.note("你被涌入的海水撞伤。")


def water_level(args, ctx):
    return _water_level(ctx)


def weather(ctx):
    return {
        "water_level": _water_level(ctx),
        "phase": "涨潮" if high_tide({}, ctx) else "退潮",
        "flooded_locations": list(ctx.ext_state.get("flooded_locations", [])),
        "note": "潮汐每六回合循环，第三至第五回合为涨潮；只描述已淹没的地点，不自行扣血。",
    }


def register(api):
    api.register_condition("tide:high_tide", high_tide, "dict", "六回合循环中第三至第五回合涨潮")
    api.register_effect("tide:flood", flood, {"location": "location", "damage": "int?"}, "记录淹没地点；玩家在场时扣除指定HP（默认2）")
    api.register_value_source("tide:water_level", water_level, "dict", "退潮为0，涨潮为2")
    api.register_ai_context("tide:weather", weather, "当前潮汐阶段和已淹没地点")
