"""COC7 内置规则：d100 检定、难度阈值、SAN 检定表达式。"""
import random
from typing import Any, Dict, Tuple

DIFFICULTY_NONE = "无需判定"
DIFFICULTY_REGULAR = "普通"
DIFFICULTY_HARD = "困难"
DIFFICULTY_EXTREME = "极难"


def roll_d100() -> int:
    return random.randint(1, 100)


def normalize_difficulty(difficulty: Any, empty: str = DIFFICULTY_REGULAR) -> str:
    text = str(difficulty or "").strip()
    if not text:
        return empty
    if any(word in text for word in ("无需判定", "直接成功", "自动成功")):
        return DIFFICULTY_NONE
    if "极难" in text:
        return DIFFICULTY_EXTREME
    if "困难" in text:
        return DIFFICULTY_HARD
    return DIFFICULTY_REGULAR


def get_threshold(skill_value: Any, difficulty: str) -> int:
    try:
        value = int(skill_value or 0)
    except (TypeError, ValueError):
        value = 0
    if value <= 0:
        return 0
    if difficulty == DIFFICULTY_HARD:
        return max(1, value // 2)
    if difficulty == DIFFICULTY_EXTREME:
        return max(1, value // 5)
    return max(1, value)


def describe_result(success: bool, critical_success: bool, critical_failure: bool) -> str:
    if critical_success:
        return "大成功"
    if critical_failure:
        return "大失败"
    return "成功" if success else "失败"


def roll_check(skill_value: Any, difficulty: Any = DIFFICULTY_REGULAR, skill_name: str = None) -> Dict[str, Any]:
    difficulty = normalize_difficulty(difficulty)
    threshold = get_threshold(skill_value, difficulty)
    roll = roll_d100()
    success = roll <= threshold
    critical_success = roll <= 5
    critical_failure = roll >= 96
    try:
        player_skill = int(skill_value or 0)
    except (TypeError, ValueError):
        player_skill = 0
    return {
        "check_type": "skill_check",
        "skill": skill_name,
        "difficulty": difficulty,
        "player_skill": player_skill,
        "threshold": threshold,
        "roll": roll,
        "success": success,
        "critical_success": critical_success,
        "critical_failure": critical_failure,
        "result_description": describe_result(success, critical_success, critical_failure),
    }


def roll_skill(skill_name: str, player_state: Dict[str, Any], difficulty: Any = DIFFICULTY_REGULAR) -> Dict[str, Any]:
    from .character_card import get_check_value

    return roll_check(get_check_value(skill_name, player_state), difficulty, skill_name)


def parse_sancheck_spec(spec: Any) -> Tuple[int, int]:
    """'0/3' -> (0, -3)，返回 (成功损失, 失败损失)，均为非正数。"""
    parts = str(spec or "").split("/")

    def _part(index):
        try:
            return -abs(int(parts[index]))
        except (IndexError, ValueError):
            return 0

    return _part(0), _part(1)


def roll_sancheck(spec: Any, current_san: Any) -> Dict[str, Any]:
    success_loss, fail_loss = parse_sancheck_spec(spec)
    try:
        threshold = int(current_san or 0)
    except (TypeError, ValueError):
        threshold = 0
    roll = roll_d100()
    success = roll <= threshold
    return {
        "check_type": "sancheck",
        "sancheck_spec": spec,
        "threshold": threshold,
        "roll": roll,
        "success": success,
        "san_loss": success_loss if success else fail_loss,
    }


def roll_dice_expr(expr: Any) -> int:
    """'1d10' / '1d100' / '2' -> 实际掷出的点数;非法表达式返回 0。"""
    text = str(expr or "").strip().lower()
    if not text:
        return 0
    if "d" not in text:
        try:
            return max(0, int(text))
        except ValueError:
            return 0
    count_text, _, sides_text = text.partition("d")
    try:
        count = max(1, int(count_text or 1))
    except ValueError:
        count = 1
    try:
        sides = int(sides_text)
    except ValueError:
        return 0
    if sides <= 0:
        return 0
    return sum(random.randint(1, sides) for _ in range(count))


def roll_sancheck_expr(spec: Any, current_san: Any) -> Dict[str, Any]:
    """'1d10/1d100' 式 SAN 检定:成功取 / 前的掷值,失败取 / 后的掷值,损失为非正数。

    兼容 '0/3' 这类整数表达式;不改变 parse_sancheck_spec / roll_sancheck 的既有行为。
    """
    parts = str(spec or "").split("/")
    success_expr = parts[0] if parts else ""
    fail_expr = parts[1] if len(parts) > 1 else ""
    try:
        threshold = int(current_san or 0)
    except (TypeError, ValueError):
        threshold = 0
    roll = roll_d100()
    success = roll <= threshold
    loss = -abs(roll_dice_expr(success_expr if success else fail_expr))
    return {
        "check_type": "sancheck",
        "sancheck_spec": spec,
        "threshold": threshold,
        "roll": roll,
        "success": success,
        "san_loss": loss,
    }


# 模组未声明 player_defaults 时的中性 COC7 调查员基线
BASELINE_PLAYER = {
    "name": "调查员",
    "san": 50,
    "san_max": 99,
    "hp": 10,
    "hp_max": 10,
    "mp": 10,
    "mp_max": 10,
    "luck": 50,
    "skills": {},
    "inventory": [],
}


def build_player_state(player_defaults=None, profile=None):
    """基线 ← 模组 player_defaults ← 角色卡 profile；模组的初始物品总会并入。"""
    import copy

    defaults = copy.deepcopy(player_defaults or {})
    player = copy.deepcopy(BASELINE_PLAYER)
    player.update(defaults)
    if profile:
        player.update(copy.deepcopy(profile))
        inventory = list(player.get("inventory") or [])
        for item in defaults.get("inventory") or []:
            if item not in inventory:
                inventory.append(item)
        player["inventory"] = inventory
    return player
