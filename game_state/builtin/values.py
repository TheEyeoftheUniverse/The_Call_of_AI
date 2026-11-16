"""内置数值来源。语义登记于 CATALOG.md，只增不改。"""


def v_stat(args, ctx):
    return ctx.get(args["path"], args.get("default"))


def v_condition(args, ctx):
    return ctx.evaluate(args)


def v_const(args, ctx):
    return args


def v_round(args, ctx):
    return ctx.round


def register(api):
    api.register_value_source("stat", v_stat, {"path": "str", "default": "any?"}, "读取 state 中 path 处的值")
    api.register_value_source("condition", v_condition, "condition", "条件是否成立（bool）")
    api.register_value_source("const", v_const, "any", "常量")
    api.register_value_source("round", v_round, None, "当前回合数")
