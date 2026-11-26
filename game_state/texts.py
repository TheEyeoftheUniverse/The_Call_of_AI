"""玩家可见 / AI 指令中的通用文案。默认值题材中性，模组可通过顶层 "texts" 覆盖同名键。

新增键只能追加，不得修改已有键的含义（可调整措辞，但不得改占位符）。
"""
from typing import Any, Dict

DEFAULT_TEXTS: Dict[str, str] = {
    "opening_user_text": "缓缓苏醒",
    "aftermath_hint": (
        "这是结局后的后日谈阶段。玩家正在回味故事结束之后的生活。"
        "请根据玩家的输入和对话历史，以温和的叙事口吻继续描写后日谈。"
        "不需要游戏机制，只需要文学性的叙事回应。"
    ),
    "aftermath_stage": "后日谈 - {ending_id}",
    "ending_fallback": "结局已触发。",
    "arrive_location": "你来到了{location}。",
    "movement_restricted": "此刻你只能一步一步移动，无法直接穿过多个房间。",
    "investigation_report_ack": "先向玩家完整交付调查报告",
    "investigation_report_strategy": "本轮必须先完整交付调查报告，再简短说明这是独立调查后确认出的出口信息。 调查报告内容如下：{report}",
    "investigation_report_goal": "完整交付调查报告并指出新的脱离路线",
    "trial_end_title": "试玩结束",
    "trial_end_overlay": (
        "免费试玩的轮数用完了。明天额度刷新后可以再来一局；"
        "也可以在设置里接入你自己的模型接口，或登录魔搭用自己的额度，不限轮数重新开始。"
    ),
}


class _SafeDict(dict):
    def __missing__(self, key):
        return "{" + key + "}"


def get_text(module_data: Any, key: str, **kwargs) -> str:
    texts = module_data.get("texts") if isinstance(module_data, dict) else None
    template = None
    if isinstance(texts, dict) and isinstance(texts.get(key), str):
        template = texts[key]
    if template is None:
        if key not in DEFAULT_TEXTS:
            raise KeyError(f"未定义的文案键 {key!r}")
        template = DEFAULT_TEXTS[key]
    if not kwargs:
        return template
    return template.format_map(_SafeDict(kwargs))
