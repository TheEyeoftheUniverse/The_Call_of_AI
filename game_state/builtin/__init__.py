"""内置能力。与扩展走同一套注册接口，名称不带前缀。"""
from . import conditions, effects, hunter, values


def register_all(api):
    conditions.register(api)
    effects.register(api)
    hunter.register(api)
    values.register(api)
