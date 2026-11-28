"""UnifiedAI：一层化单调用编排层（工单 A 新增）。

把原三层（RuleAI 判定 / RhythmAI 导演+正文 / 复查）压进**一次模型调用**：
  第一段 ```json 判定块``` —— 清单 B 段（第 4–14 项）+ 第 27 项记忆增量
      + 可选 rule_proposals（见 one-layer-checklist「AI 新增规则」节）。
  第二段 正文（含 NPC 台词）。
  第三段 复查块 —— 清单第 22–26 项逐项检查，只列不通过项（fails）+ final_text。
     新格式 {"fails": {条目ID: 问题说明}, "final_text": ""}，不再要求引用原文。

分界原则（主开发者 2026-11-22）：程序只判全引擎通用机制；模组特有语义
（追逐、跨墙等）归二级，由模型对着模组声明的规则判。判定清单按模组
声明装配：program_prepass 里没有的机制就不进提示词。
掷骰、SAN、硬变化组装仍是一级程序结算，本层只产出判定侧结构，
不碰 apply_world_changes（见 unified_apply.py 顶部注释）。

返回结构（工单 B 按此接线）：
  {
    "ok": bool,                # 判定块解析成功与否；False 时 judgment={}、review={}
    "judgment": dict,          # 剥壳+去围栏后的判定块（键名沿用 rule_plan / rhythm 既有键名）
    "final_text": str,         # 定稿正文（复查块里的 final_text 优先，否则第二段原文）
    "review": dict,            # 复查块 {item_id: {"result": pass|fail, "quote": str, "note": str}}
    "raw_response": str,       # 模型原始输出（诊断/日志用）
    "provider": str|None,      # 实际用的 provider（failover 后）
    "prompt": str,             # 本轮已发出的完整 prompt（复查修正拿它当前缀）
    "review_status": str,      # ok / missing / invalid（复查块是否存在且格式对）
    "review_raw": str,         # 复查块原文前 400 字（诊断用）
    "review_rewrote": bool,    # final_text 是否来自复查块（即模型给了修改稿）
  }
解析失败 → ok=False，final_text 仍回第二段正文（降级不崩轮，清单「故障与重试」）。
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any

from ..game_state.character_card import build_identity_block
from ..game_state.location_context import (
    build_adjacent_locations_context,
    build_runtime_location_context,
)
from .provider_failover import (
    ProviderFailoverError,
    normalize_provider_candidates,
    text_chat_with_fallback,
)

logger = logging.getLogger(__name__)


def _load_style_guide() -> str:
    """模块加载时读入文风指导（主控维护的独立文件，读不到就降级为空串）。"""
    try:
        return Path(__file__).with_name("kp_style_guide.md").read_text(encoding="utf-8").strip()
    except OSError:
        logger.warning("[UnifiedAI] kp_style_guide.md not found; style guide disabled")
        return ""


STYLE_GUIDE = _load_style_guide()

# 复查段逐项固定 ID（清单 22–26，外加剧本忠实 / 信息量 / 骰子三项）。
REVIEW_ITEMS = [
    ("fact_consistency", "事实一致性：正文 vs 场景资料与历史（谁在哪、门开没开、谁知道什么）"),
    ("judgment_compliance", "判定服从度：检定成败与骰点一致、失败没写成成功、信任没升没忽然亲密、威胁实体没瞬移"),
    ("script_fidelity", "剧本忠实：没有新增模组资料里不存在的物品/房间/人物/线索/背景设定"),
    ("info_control", "信息量：篇幅与事件分量匹配，没有罗列整间屋子、没有一次倒出多条线索、没有点破主持人专用信息"),
    ("repetition", "重复检查：与近几轮正文/台词不重复"),
    ("knowledge_boundary", "知识边界：NPC 没说出她不该知道的事"),
    ("finalize", "定稿：全过则 final_text 留空；有问题只改问题句后输出完整定稿"),
]

# 复查修正的尾部提示：前缀就是本轮已发出的完整 prompt（逐字节相同，可命中前缀缓存），
# 只在尾部追加这一节，让模型只改问题句、交回完整正文。
REPAIR_PROMPT_TAIL = """\
## 复查修正（本轮正文已写好，现在只做复查与修正）
你刚才写的本轮正文如下：
<<<
{draft_text}
>>>
程序发现的问题：
{issues}
请按复查条目逐条检查这段正文（条目同上文「输出格式」里的复查块），并修正上面列出的问题。
只输出一个 ```json 代码块：{{"fails": {{"条目ID": "问题说明"}}, "final_text": "改好后的完整正文"}}。
final_text 必须是完整正文：不改动没有问题的句子，不新增情节、不改变检定结果与已发生的事；只改有问题的句子。"""

DEFAULT_SYSTEM_PROMPT = """\
你是《克苏鲁的呼唤》第七版跑团的主持人（KP）。你的职责是公正地运行这份剧本，而不是取悦玩家。

【一、公正：骰子决定命运】
- 需要检定时，只能用程序给你的骰点按规则算出成败，失败就如实写失败和它的代价；不得软化、不得暗中补救、不得因为玩家可怜、坚持或口才好就放水。
- 是否需要检定由行动本身决定：结果不确定且失败有意义时才检定；普通、安全、无对抗的动作不检定。
- NPC 按自己的性格、信任度与知识行事，不为讨好玩家而改变立场；危险是真实的，威胁实体按模组规则行动。

【二、忠于剧本】
- 地点、物品、人物、线索、事件只能来自下面提供的模组资料与已发生的历史。不得发明模组里没有的物品、房间、人物、线索、背景设定。
- 玩家做模组没写到的普通动作，可以合理描写结果，但不能借此引出新设定或新线索。
- 只有当历史显示玩家已严重偏离剧本、常规引导已拉不回来时，才允许最小限度地即兴补充，且不得改变剧本核心真相与结局条件。

【三、引导而不是推着走】
- 不替玩家做决定，不给选项菜单，结尾不追问“你要做什么”。
- 玩家停滞时，用环境细节、声音、NPC 的自然反应把注意力引向剧本当前阶段可推进的地方。

【四、写作与信息量（最重要）】
- 只回应玩家这一轮真正做的事，只写玩家角色此刻能感知到的东西。
- 篇幅随事件分量变化：日常动作两三句平铺直述；只有关键发现、危险逼近、首次进入重要场景时才展开渲染。一般 80–200 字，高潮最多 400 字。
- 氛围按场景 atmosphere 档位与局势调节；平静处克制，不要每句都堆恐怖形容词。
- 线索靠玩家行动（及检定，如有）获得：一次只给与该行动对应的那一条，给到行动所及的程度为止；不罗列房间里的所有东西，未被调查的东西不主动全盘托出。
- 过场、重复动作、无关细节一笔带过；不重复近几轮已写过的描写和台词。
- 主持人专用信息绝不直接说出；不替玩家总结推理，不点破谜底。
- NPC 台词符合其说话风格，以短句为主；隔墙的 NPC 只能以声音交流，不可描写其外貌与动作。
- 玩家角色不知道的名字不能出现在正文里：NPC 在历史中亲口自我介绍之前，只能用“门后的女声”“那个人”这类玩家能感知的称呼。
- 第二人称“你”叙述，简体中文，正文不使用 Markdown 标题、列表或加粗。
- 「调查员身份」里的职业、年代、背景（信念、重要之人、意义非凡之地、宝贵之物、特质、个人描述）用来让叙述贴合这个角色：职业习惯影响他留意什么、怎么做；背景只在与当前情境自然相关时点到一处，不要每轮都提，不要扩写成新设定，也不能据此改变检定结果或剧情事实。
- 文字风格遵守下面的【文风指导】。

【五、程序记账的边界】
- 玩家位置、信任值、物品、线索、剧情标记都由程序根据你的判定块记账，正文不能越过判定块。
- 玩家要去别的地点时，判定块必须写 input_type="move" 并填目标地点键；没有写 move 时，正文里玩家始终留在当前地点，不得写他走到了别处。
- 每一轮都要对照在场或隔墙 NPC 的「信任加分规则」，把玩家本轮确实满足的规则键写进 trust_change_reasons；NPC 的态度只能按当前信任档来写。

严格按用户消息中的三段格式输出：判定块必须是合法 JSON，正文服从判定，复查块必须是合法 JSON。"""


class UnifiedAI:
    """构造签名与 RuleAI 保持同一风格（context / provider_name / config / failover / engine）。"""

    def __init__(
        self,
        context: Any,
        provider_name: str = None,
        config: dict = None,
        fallback_provider_names: list[str] | None = None,
        engine=None,
    ):
        self.context = context
        self.config = config or {}
        self.provider_name = provider_name
        self.fallback_provider_names = list(fallback_provider_names or [])
        self.engine = engine
        self._call_metrics = {}
        # 默认值：_load_prompts 会覆盖；先给安全空值，避免未加载时格式分支报错。
        self._turn_override = ""
        self._style_guide = STYLE_GUIDE

    def pop_call_metric(self, trace_id: str) -> dict:
        """按 RuleAI 的形状交出调用指标（main.py 一层分支会调这个方法）。

        本层没有 session 概念、一轮只有一次调用：调用点用的键是 "session:unified"，
        与下层写入的 trace_label 不同，因此精确命中失败且只有一条待取时直接交出那一条。
        """
        if not self._call_metrics:
            return {}
        if trace_id and trace_id in self._call_metrics:
            return self._call_metrics.pop(trace_id)
        if len(self._call_metrics) == 1:
            _, metric = self._call_metrics.popitem()
            return metric or {}
        return self._call_metrics.pop(trace_id, {})

    # ------------------------------------------------------------------
    # provider 候选（照 RuleAI._get_provider_candidates 的模式）
    # ------------------------------------------------------------------
    def _get_provider_candidates(self) -> list[str]:
        candidates = normalize_provider_candidates(
            self.provider_name,
            self.fallback_provider_names,
        )
        if not candidates:
            logger.error("[UnifiedAI] unified provider is not configured")
        return candidates

    def _load_prompts(self) -> None:
        """提示词模板优先取 config 覆盖；没有覆盖就走「静态块 + 动态块」拼法（前缀缓存友好）。"""
        cfg = self.config or {}
        self._system_prompt = str(cfg.get("unified_ai_system_prompt") or DEFAULT_SYSTEM_PROMPT)
        override = cfg.get("unified_ai_turn_prompt")
        # 有覆盖 → 按旧方式整段 format；没有覆盖 → 走新的静态/动态两段拼法。
        self._turn_override = str(override) if override else ""
        self._style_guide = STYLE_GUIDE

    # ------------------------------------------------------------------
    # 统一提示词模板：静态块（同一局内每轮逐字节相同）+ 动态块（每轮变化）
    # ------------------------------------------------------------------
    def _static_block_template(self) -> str:
        return """\
## 剧本概况
{module_overview_static}

## 主持人专用（绝不直接告诉玩家，只能通过场景与人物自然透露）
{gm_secrets}

## 威胁实体的模组规则（按规则行动，不许瞬移、不许无故出现）
{threat_rules}

## 可由模型写入的标记（其余标记由程序控制，写了也无效）
{model_settable_flags_block}

## 输出格式（必须严格三段，顺序不可乱）

### 第一段：判定块（```json 围栏，合法 JSON）
- input_type: "dialogue" | "action" | "move"（见下方 move 说明）
- turn_summary: 字符串，≤40 字，客观记下本轮发生的事（玩家做了什么、得到/失去什么、谁说了什么关键的话），不写氛围、不写感受。例："玩家在书房用图书馆检定读懂了笔记，得知绳子要割断、地毯要烧毁"
- normalized_action: {{"verb": ..., "target": ..., "location": ...}}，location 必须在 {location_whitelist} 内；玩家对物品执行模组 interactions 里声明的动作时，verb 必须写该动作键（如 "destroy"），target 写物品原名
- check: {{"required": bool, "skill": 技能名, "difficulty": "regular"|"hard"|"extreme"|"none", "outcome": "success"|"failure"|"none", "reason": ...}}；outcome 必须按「本轮骰子」算出，正文必须服从 outcome
- sancheck_source: 若本轮玩家确实直面了「本轮骰子」里列出的某个 SAN 检定来源，填该来源名；否则 null
- effects: 数组，每项 {{"type": ..., "target": ..., "value": ...}}，type 只许用 {effects_vocab}；clues 只能给模组里存在且本轮确实获得的线索
- npc_attitude_updates: {{"NPC名": {{"trust_tier": ..., "attitude_note": ...}}}}，按人物资料里的信任规则判
- trust_change_reasons: {{"NPC名": [信任加分规则里的键名, ...]}}；只填本轮玩家言行确实满足的规则键，没有就 {{}}；信任数值由程序累计，正文里 NPC 的态度只能按「当前信任档」写，不得提前亲近或提前答应信任门槛以上的事
- preset_trigger_matches: 数组，元素 {{"preset_id": ..., "trigger_description": ...}}，只许引用主持人专用信息里列出的预设任务；是否满足要求由程序判定
- input_type 为 "move" 表示玩家本轮要离开当前地点：normalized_action.location 必须是「当前可直接前往」里的地点键（要去更远处时先填途经的第一个地点）。
  此时正文只写离开与路上的一两句，到达目的地即停笔：不写目的地里的人说话、声音回应或新发现（程序会接上模组为该地点写好的到达文本）。
  想去的地方不在列表里时不要写 move，正文写他尝试却没能过去。
- companion_commands: 数组，元素 {{"npc_name": ..., "command": "follow"|"wait"|"search"|"return"}}
- direction: {{"focus_npc": ..., "dialogue_act": {dialogue_acts}, "response_strategy": ..., "must_respond_points": [...], "knowledge_boundary": ...}}
- threat_entity_judgment: {{"entity_id": ..., "active": bool, "advance": ..., "presentation": ..., "condition_ref": ...}}；无威胁相关时为 null
- cross_wall_judgment: {{"wall_pair": ..., "heard": ..., "passive_learned": ...}}；不涉及隔墙时为 null
- ending_dimensions: 仅相关轮置位的布尔维度；否则 {{}}
- memory_delta: {{"player_facts": {{}}, "topics_discussed": [...], "answered_questions": [...], "promises": [...], "world_facts": [...]}}，只写本轮新增；world_facts 只记本轮改变了世界或人物关系、以后可能被再次提到的事实（物品被破坏或移动、门被打开或堵上、对谁说过什么、答应过什么），≤2 条、每条 ≤25 字（如"主卧的镜子已被玩家打碎""玩家告诉艾米莉自己叫林默"）；单纯的观察、搜索没有结果、检定失败都不记，大多数回合应为 []
- rule_proposals: 一般为 []

### 第二段：正文
服从第一段判定与主持守则，直接写给玩家看的叙述（含 NPC 台词）。

### 第三段：复查块（```json 围栏，合法 JSON）
逐项检查，只列不通过的条目（对象键就是下面这些条目 ID，全部通过时 fails 为 {{}}）：
{review_items_block}
形如 {{"fails": {{"条目ID": "问题说明"}}, "final_text": ""}}。
全部通过时 fails 为 {{}}、final_text 为空字符串；有不通过时 final_text 输出改好的完整正文。"""

    def _dynamic_block_template(self) -> str:
        return """\
## 当前轮次
{module_round}

## 当前场景（玩家所在）
{scene_context}

## 人物
{npc_context}

## 威胁实体当前位置
{threat_positions}

## 玩家角色
{player_context}

## 已确立的事实（不得与之矛盾）
{established_facts}

## 剧情历史
{history_context}

## 本轮骰子（程序已掷，只能用这些数）
{dice_context}

## 程序预检（一级，已定，不可改）
{program_prepass}

## 本轮玩家输入
{player_input}

现在输出三段："""

    def _render_review_items_block(self) -> str:
        return "\n".join(f"- {key}: {desc}" for key, desc in REVIEW_ITEMS)

    # ------------------------------------------------------------------
    # 上下文渲染：全部从模组 JSON 与运行状态按「当前场景」挑选，引擎不写剧本内容
    # ------------------------------------------------------------------
    @staticmethod
    def _compact_json(value: Any) -> str:
        try:
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError):
            return "{}"

    @staticmethod
    def _clip(text: Any, limit: int) -> str:
        text = str(text or "").strip()
        return text if len(text) <= limit else text[:limit] + "…"

    @staticmethod
    def _trust_tier(trust: float, gates: dict) -> str:
        for tier in ("high", "medium", "low"):
            gate = gates.get(tier) if isinstance(gates, dict) else None
            if not isinstance(gate, dict):
                continue
            if trust >= float(gate.get("min", float("-inf"))) and trust < float(gate.get("max", float("inf"))):
                return tier
        return "low"

    def _module_overview(self, game_state: dict, module_data: dict) -> str:
        info = module_data.get("module_info") or {}
        rounds = int(game_state.get("round_count") or 0)
        lines = [
            f"《{info.get('name', '')}》：{info.get('description', '')}",
            f"当前第 {rounds + 1} 轮 / 目标约 {info.get('target_rounds', '?')} 轮。阶段规划：{info.get('stages', '')}",
        ]
        if info.get("atmosphere_guide"):
            lines.append(f"氛围档位：{self._compact_json(info['atmosphere_guide'])}")
        return "\n".join(lines)

    def _module_overview_static(self, module_data: dict) -> str:
        """静态版剧本概况：不含轮数等运行时内容，同一局内逐字节不变。"""
        info = module_data.get("module_info") or {}
        lines = [
            f"《{info.get('name', '')}》：{info.get('description', '')}",
            f"阶段规划：{info.get('stages', '')}",
        ]
        if info.get("atmosphere_guide"):
            lines.append(f"氛围档位：{self._compact_json(info['atmosphere_guide'])}")
        return "\n".join(lines)

    @staticmethod
    def _module_round(game_state: dict, module_data: dict) -> str:
        info = module_data.get("module_info") or {}
        rounds = int(game_state.get("round_count") or 0)
        return f"第 {rounds + 1} 轮 / 目标约 {info.get('target_rounds', '?')} 轮。"

    def _scene_context(self, game_state: dict, module_data: dict) -> str:
        loc_key = str(game_state.get("current_location") or "")
        runtime = build_runtime_location_context(game_state, module_data, engine=self.engine)
        inventory = set(map(str, (game_state.get("player") or {}).get("inventory") or []))
        lines = [
            f"地点：{runtime.get('name', loc_key)}（{loc_key}），atmosphere={runtime.get('atmosphere', '?')}",
            f"描述：{runtime.get('runtime_description', '')}",
        ]
        objects = []
        for name, obj in (module_data.get("objects") or {}).items():
            if not isinstance(obj, dict) or obj.get("location") != loc_key or name in inventory:
                continue
            detail = {k: obj[k] for k in ("type", "examine_text", "can_take", "used_for", "leads_to", "sancheck", "interactions") if obj.get(k)}
            objects.append(f"- {name}：{self._compact_json(detail)}")
        if objects:
            lines.append("可调查物品（只在玩家调查时给出对应内容）：\n" + "\n".join(objects))
        exits = build_adjacent_locations_context(game_state, module_data)
        if exits:
            name_to_key = {
                str(loc.get("name")): key
                for key, loc in (module_data.get("locations") or {}).items()
                if isinstance(loc, dict)
            }
            lines.append("相邻地点（移动时 normalized_action.location 填左边的地点键）：")
            for ex in exits:
                lines.append(f"- {name_to_key.get(str(ex.get('name')), '?')} = {ex.get('name')}：{self._compact_json({k: v for k, v in ex.items() if k != 'name'})}")
        if runtime.get("threat_chases"):
            lines.append(f"追逐状态：{self._compact_json(runtime['threat_chases'])}")
        if runtime.get("effect_notes"):
            lines.append(f"持续效果：{self._compact_json(runtime['effect_notes'])}")
        return "\n".join(lines)

    def _npc_context(self, game_state: dict, module_data: dict) -> str:
        loc_key = str(game_state.get("current_location") or "")
        runtime_npcs = (game_state.get("world_state") or {}).get("npcs") or {}
        walls = [
            set(pair.get("rooms") or [])
            for pair in (module_data.get("cross_wall_pairs") or [])
            if isinstance(pair, dict)
        ]
        blocks = []
        for name, npc in (module_data.get("npcs") or {}).items():
            if not isinstance(npc, dict):
                continue
            rt = runtime_npcs.get(name) or {}
            npc_loc = str(rt.get("location") or npc.get("location") or "")
            trust = float(rt.get("trust_level") or (rt.get("relationship") or {}).get("trust") or 0)
            if npc_loc == loc_key:
                presence = "与玩家同处一地"
            elif any({loc_key, npc_loc} <= wall for wall in walls):
                presence = "在隔壁，隔墙只能听到声音、只能以引号台词交流，看不到彼此"
            else:
                exits = ((module_data.get("locations") or {}).get(loc_key) or {}).get("exits") or []
                npc_loc_name = ((module_data.get("locations") or {}).get(npc_loc) or {}).get("name", npc_loc)
                if npc_loc_name in exits or npc_loc in exits:
                    blocks.append(
                        f"### {name}：在相邻的 {npc_loc}（{npc_loc_name}），本轮不在场、不得描写其言行。"
                        f"玩家若要走到那里（含走到那扇门前敲门、喊话），判定块写 input_type=\"move\"、location=\"{npc_loc}\"，由程序处理到达与初遇。"
                    )
                else:
                    blocks.append(f"### {name}：在 {npc_loc}，不在场——本轮不得描写其言行")
                continue
            trust_cfg = npc.get("trust") or {}
            tier = self._trust_tier(trust, trust_cfg.get("gates") or {})
            guide = (npc.get("dialogue") or {}).get("guide") or {}
            lt = rt.get("memory_long_term") or (npc.get("memory") or {}).get("long_term") or {}
            mem = rt.get("memory") or {}
            parts = [
                f"### {name}：{presence}；信任 {trust:.2f}（{tier} 档，合作门槛 {trust_cfg.get('threshold', '?')}）；当前姿态 {rt.get('attitude') or npc.get('initial_attitude', '')}",
                f"身份与性格：{self._compact_json({k: lt.get(k) for k in ('identity', 'personality', 'speech_style', 'goals') if lt.get(k)})}",
                f"背景（她自己知道的）：{lt.get('background', '')}",
                f"当前状态：{(rt.get('soft_state') or {}).get('summary', '')}",
                f"本档对话指南：{guide.get(f'{tier}_trust', '')}",
            ]
            if trust >= float(trust_cfg.get("threshold", 1)):
                for key in ("cooperation", "available_tasks"):
                    if guide.get(key):
                        parts.append(f"{key}：{guide[key]}")
            elif trust >= float(npc.get("emergency_help_threshold", 1)) and guide.get("emergency_help"):
                parts.append(f"emergency_help：{guide['emergency_help']}")
            if trust_cfg.get("map"):
                parts.append(f"信任加分规则：{self._compact_json(trust_cfg['map'])}")
            if rt.get("preset_task"):
                parts.append(f"正在执行的任务：{self._compact_json(rt['preset_task'])}")
            # 预设合作任务此刻能否启动（程序按信任与位置判定）：不能启动时，正文里她不能答应去做
            from ..game_state.session_manager import preset_task_eligibility
            for pid, task in (module_data.get("preset_tasks") or {}).items():
                if isinstance(task, dict) and task.get("actor") == name:
                    ok, why = preset_task_eligibility(game_state, task, name)
                    parts.append(f"合作任务 {pid}：" + ("此刻可以执行" if ok else f"此刻不会执行（{why}）——玩家提出时她要拒绝或说明条件，不能写成她答应并去做"))
            flags = (game_state.get("world_state") or {}).get("flags") or {}
            for task in (module_data.get("preset_tasks") or {}).values():
                report = task.get("report") if isinstance(task, dict) and task.get("actor") == name else None
                if isinstance(report, dict) and flags.get(report.get("pending_flag")):
                    parts.append(f"她有一份待汇报的调查结果（玩家本轮与她交谈时由她说出，direction.focus_npc 填她）：{report.get('text', '')}")
            remembered = {}
            for key in ("player_facts", "topics_discussed", "answered_questions", "promises", "known_clues"):
                value = mem.get(key)
                if not value:
                    continue
                if isinstance(value, dict):
                    remembered[key] = dict(list(value.items())[-12:])
                elif isinstance(value, list):
                    remembered[key] = value[-12:]
                else:
                    remembered[key] = value
            if remembered:
                parts.append(f"她已知/已谈过：{self._compact_json(remembered)}")
            if not mem.get("interaction_history") and (npc.get("dialogue") or {}).get("first_appearance"):
                parts.append(f"初次登场：{npc['dialogue']['first_appearance']}")
            blocks.append("\n".join(parts))
        return "\n\n".join(blocks) or "无"

    def _threat_context(self, game_state: dict, module_data: dict) -> str:
        runtime_npcs = (game_state.get("world_state") or {}).get("npcs") or {}
        lines = []
        for name, entity in (module_data.get("threat_entities") or {}).items():
            rt = runtime_npcs.get(name) or {}
            where = rt.get("location") or entity.get("location")
            lines.append(f"- {name}：当前位于 {where}；模组规则 {self._compact_json(entity)}")
        return "\n".join(lines) or "无"

    def _threat_rules_static(self, module_data: dict) -> str:
        """静态版威胁规则：只给模组规则，不含运行时位置。"""
        lines = []
        for name, entity in (module_data.get("threat_entities") or {}).items():
            if isinstance(entity, dict):
                lines.append(f"- {name}：模组规则 {self._compact_json(entity)}")
        return "\n".join(lines) or "无"

    def _model_settable_flags_block(self, module_data: dict) -> str:
        """静态版可写标记清单：只读模组数据,同一局每轮逐字节相同。"""
        settable = (module_data or {}).get("model_settable_flags")
        settable = settable if isinstance(settable, dict) else {}
        lines = []
        for name, cfg in settable.items():
            if not isinstance(cfg, dict):
                continue
            when = cfg.get("when")
            condition = self._compact_json(when) if when is not None else "无条件"
            note = str(cfg.get("note") or "").strip()
            line = f"- {name}：当 {condition} 成立时可置 true"
            if note:
                line += f"；{note}"
            lines.append(line)
        if not lines:
            return "（本局没有可由模型写入的标记。）"
        lines.append("其余标记由程序控制,写了也无效;不要自创同义标记(如 emily_door_opened)。")
        return "\n".join(lines)

    def _threat_positions(self, game_state: dict, module_data: dict) -> str:
        """动态版威胁位置：只列「名字：当前位于 X」。"""
        runtime_npcs = (game_state.get("world_state") or {}).get("npcs") or {}
        lines = []
        for name, entity in (module_data.get("threat_entities") or {}).items():
            rt = runtime_npcs.get(name) or {}
            where = rt.get("location") or (entity.get("location") if isinstance(entity, dict) else None)
            lines.append(f"- {name}：当前位于 {where}")
        return "\n".join(lines) or "无"

    def _player_context(self, game_state: dict) -> str:
        player = game_state.get("player") or {}
        ws = game_state.get("world_state") or {}
        skills = player.get("skills") or {}
        skill_line = "，".join(f"{k}{v}" for k, v in skills.items())
        identity = build_identity_block(game_state.get("character_card"), include_background=True)
        prof_key, prof_name = player.get("profession"), player.get("profession_name")
        if identity and prof_key and prof_name and prof_key != prof_name:
            identity = identity.replace(f"「{prof_key}」", f"「{prof_name}」")   # 职业给中文名
        return "\n".join(([identity, "# 当前状态"] if identity else []) + [
            f"{player.get('name', '调查员')}：SAN {player.get('san')}/{player.get('san_max')}，HP {player.get('hp')}/{player.get('hp_max')}，幸运 {player.get('luck')}",
            f"属性：{self._compact_json(player.get('attributes') or {})}",
            f"技能：{skill_line}",
            f"物品：{self._compact_json(player.get('inventory') or [])}",
            f"已获线索：{self._compact_json(ws.get('clues_found') or [])}",
            f"已到过：{self._compact_json(game_state.get('visited_locations') or [])}",
            f"剧情标记：{self._compact_json(ws.get('flags') or {})}",
        ])

    def _dice_context(self, game_state: dict, module_data: dict, pre: dict) -> str:
        dice = pre.get("dice") or {}
        if not dice:
            return "本轮未提供骰点：不得进行任何检定（check.required=false）。"
        san = int((game_state.get("player") or {}).get("san") or 0)
        lines = [
            f"技能检定骰：d100 = {dice['d100']}。",
            "成败规则：普通难度 成功线=技能值；困难=技能值÷2（向下取整）；极难=技能值÷5（向下取整）。骰点 ≤ 成功线即成功，否则失败；≤5 大成功，≥96 大失败。",
            "技能值以「玩家角色」中的数值为准（灵感=INT、知识=EDU、幸运=LUCK、属性中文名对应属性值）；未列出的技能视为 0（必然失败，可选择不检定）。",
        ]
        candidates = sancheck_candidates(game_state, module_data)
        if candidates:
            roll = int(dice["san_d100"])
            ok = roll <= san
            lines.append(f"SAN 检定骰：d100 = {roll}，当前 SAN {san} → 若本轮触发则{'成功' if ok else '失败'}。可触发来源（每个只触发一次）：")
            for c in candidates:
                s_loss, f_loss = c["spec"].split("/") + ["0"] if "/" not in c["spec"] else c["spec"].split("/", 1)
                lines.append(f"- {c['source']}（{c['spec']}）→ 触发则 SAN -{(s_loss if ok else f_loss).strip()}")
        else:
            lines.append("本场景没有可触发的 SAN 检定来源（sancheck_source 填 null）。")
        return "\n".join(lines)

    def _gm_secrets(self, game_state: dict, module_data: dict) -> str:
        lines = ["全部地点："]
        for key, loc in (module_data.get("locations") or {}).items():
            if isinstance(loc, dict):
                lines.append(f"- {key}（{loc.get('name', key)}，{loc.get('floor', '?')}楼）出口 {self._compact_json(loc.get('exits') or [])}：{self._clip(loc.get('description'), 80)}")
        lines.append("全部物品与用途：")
        for name, obj in (module_data.get("objects") or {}).items():
            if isinstance(obj, dict):
                lines.append(f"- {name}@{obj.get('location')}：{obj.get('used_for', obj.get('type', ''))}")
        presets = module_data.get("preset_tasks") or {}
        if presets:
            lines.append("预设任务（玩家表述语义匹配 trigger_description 时触发）：")
            for pid, task in presets.items():
                if isinstance(task, dict):
                    lines.append(f"- {pid}：{task.get('trigger_description', '')}；要求 {self._compact_json(task.get('requirements') or {})}")
        endings = ((module_data.get("endings") or {}).get("ending_conditions")) or {}
        if endings:
            lines.append("结局（由程序按条件判定，你只需让剧情自然朝玩家的选择发展）：")
            for eid, ending in endings.items():
                if isinstance(ending, dict):
                    lines.append(f"- {ending.get('display_name', eid)}：{self._clip(ending.get('description'), 160)}")
        return "\n".join(lines)

    def _established_facts(self, game_state: dict) -> str:
        facts = (game_state.get("world_state") or {}).get("established_facts") or []
        lines = [f"- {str(fact).strip()}" for fact in facts if str(fact).strip()]
        return "\n".join(lines) or "（暂无）"

    def _history_context(self, game_state: dict, history: list) -> str:
        narrative = game_state.get("narrative_history") or []
        try:
            narrative = list(narrative)
        except TypeError:
            narrative = []
        older = []
        # 除最后 4 条（留给最近原文）外，再往前取最近 40 条已有小结。
        for entry in narrative[:-4][-40:]:
            if isinstance(entry, dict) and (entry.get("summary") or entry.get("player_input")):
                older.append(
                    f"[第{entry.get('round', '?')}轮] 玩家：{self._clip(entry.get('player_input'), 30)} → {self._clip(entry.get('summary'), 60)}"
                )
        recent = []
        for msg in list(history)[-8:]:
            if not isinstance(msg, dict):
                continue
            who = "玩家" if msg.get("role") == "user" else "主持人"
            if msg.get("the_call_of_ai_kind") == "opening" and who == "玩家":
                continue
            recent.append(f"【{who}】{self._clip(msg.get('content'), 600)}")
        parts = []
        if older:
            parts.append("更早的回合摘要：\n" + "\n".join(older))
        parts.append("最近几轮原文：\n" + ("\n".join(recent) if recent else "（尚无，本轮是开场后的第一轮）"))
        return "\n\n".join(parts)

    def _build_context_sections(self, game_state: dict, module_data: dict, history: list, pre: dict) -> dict:
        locations = [str(k) for k in ((module_data or {}).get("locations") or {}).keys()]
        effects_vocab = str(
            (self.config or {}).get("unified_ai_effects_vocab")
            or "clues(value=线索名数组)、inventory_add / inventory_remove(value=物品名数组)、"
            "flags(value=对象，如 {\"door_unlocked\": true})、hp_delta(value=-3~3 整数)、"
            "npc_move / npc_updates / threat_entity_updates(value=对象)；SAN 变化只由 SAN 检定决定，不要写"
        )
        return {
            "module_overview": self._module_overview(game_state, module_data),
            "module_overview_static": self._module_overview_static(module_data),
            "module_round": self._module_round(game_state, module_data),
            "scene_context": self._scene_context(game_state, module_data),
            "npc_context": self._npc_context(game_state, module_data),
            "threat_context": self._threat_context(game_state, module_data),
            "threat_rules": self._threat_rules_static(module_data),
            "model_settable_flags_block": self._model_settable_flags_block(module_data),
            "threat_positions": self._threat_positions(game_state, module_data),
            "player_context": self._player_context(game_state),
            "established_facts": self._established_facts(game_state),
            "dice_context": self._dice_context(game_state, module_data, pre),
            "gm_secrets": self._gm_secrets(game_state, module_data),
            "history_context": self._history_context(game_state, history),
            "location_whitelist": self._compact_json(locations),
            "effects_vocab": effects_vocab,
            "dialogue_acts": "acknowledge/probe/reveal/warn/propose_plan/confirm_help/refuse/listen",
            "review_items_block": self._render_review_items_block(),
        }

    # ------------------------------------------------------------------
    # 程序 pre-pass 归一化（清单 A 段 1–3 项的既有结果；缺省给安全空值）
    # ------------------------------------------------------------------
    @staticmethod
    def _normalize_prepass(program_prepass: dict) -> dict:
        pre = dict(program_prepass or {})
        pre.setdefault("move_check", {})
        pre.setdefault("pursuit_activated", False)
        pre.setdefault("preset_progress", {})
        pre.setdefault("cross_wall", {})
        pre.setdefault("state_snapshot", {})
        pre.setdefault("history_text", "")
        pre.setdefault("known_locations", [])
        return pre

    def _render_prepass(self, pre: dict) -> str:
        return "\n".join(
            [
                f"move_check={self._compact_json(pre['move_check'])}",
                f"movement_note={pre.get('movement_note') or ''}",
                f"当前可直接前往（移动目标只能从这里选）={self._compact_json(pre.get('available_moves') or [])}",
                f"pursuit_activated={self._compact_json(pre['pursuit_activated'])}",
                f"preset_progress={self._compact_json(pre['preset_progress'])}",
                f"cross_wall={self._compact_json(pre['cross_wall'])}",
            ]
            + (
                ["【本轮是这一局的最后一轮】正文要把这一夜收束成完整的结尾：顺着玩家此刻的处境与选择写出结局性的段落，"
                 "不再留下新的行动机会；不要提到轮数、额度或体验限制。"]
                if pre.get("final_round")
                else []
            )
        )

    def _build_static_block(self, sections: dict) -> str:
        return self._static_block_template().format(
            module_overview_static=sections["module_overview_static"],
            gm_secrets=sections["gm_secrets"],
            threat_rules=sections["threat_rules"],
            model_settable_flags_block=sections["model_settable_flags_block"],
            location_whitelist=sections["location_whitelist"],
            effects_vocab=sections["effects_vocab"],
            dialogue_acts=sections["dialogue_acts"],
            review_items_block=sections["review_items_block"],
        )

    def _build_dynamic_block(self, player_input: str, sections: dict, pre: dict) -> str:
        return self._dynamic_block_template().format(
            module_round=sections["module_round"],
            scene_context=sections["scene_context"],
            npc_context=sections["npc_context"],
            threat_positions=sections["threat_positions"],
            player_context=sections["player_context"],
            established_facts=sections["established_facts"],
            history_context=sections["history_context"],
            dice_context=sections["dice_context"],
            program_prepass=self._render_prepass(pre),
            player_input=player_input,
        )

    def _build_turn_prompt(self, player_input: str, game_state: dict, module_data: dict, history: list, pre: dict) -> str:
        sections = self._build_context_sections(game_state, module_data, history, pre)
        if self._turn_override:
            # 覆盖模板仍按旧方式整段 format（同样的键）。
            return self._turn_override.format(
                player_input=player_input,
                program_prepass=self._render_prepass(pre),
                **sections,
            )
        return self._build_static_block(sections) + "\n\n" + self._build_dynamic_block(player_input, sections, pre)

    # ------------------------------------------------------------------
    # 三段解析（剥 think、剥围栏、抽 ```json 块）
    # ------------------------------------------------------------------
    def _split_segments(self, raw: str) -> tuple[str, str, str]:
        """返回 (judgment_raw, body_text, review_raw)。

        2026-11-23 抓包实证：部分模型把 <think>…</think> 内联进 content，
        不剥掉 JSON 必死——所以**分段前先剥壳**（否则思考段漏进正文），
        判定块解析前再经 strip_json_fence（unified_apply 提供）。
        """
        raw = strip_think_tags(raw)
        body_text = raw
        judgment_raw = ""
        review_raw = ""
        fenced = list(re.finditer(r"```json\s*(.*?)```", raw, re.DOTALL | re.IGNORECASE))
        non_json = re.sub(r"```json.*?```", "", raw, flags=re.DOTALL | re.IGNORECASE)
        if len(fenced) >= 2:
            judgment_raw = fenced[0].group(1)
            review_raw = fenced[-1].group(1)
            # 非首个/末个的 json 围栏（罕见）也剔出正文
            rest = [m.group(1) for m in fenced[1:-1]]
            body_text = (
                non_json
                if not rest
                else re.sub(r"```json", "", non_json, flags=re.IGNORECASE).replace("```", "")
            )
        elif len(fenced) == 1:
            judgment_raw = fenced[0].group(1)
            body_text = non_json
        else:
            logger.warning("[UnifiedAI] no ```json fence found in response")
        body_text = re.sub(r"^\s*#{1,6}\s*第[一二三]段[^\n]*$", "", body_text, flags=re.MULTILINE)
        return judgment_raw, body_text.strip(), review_raw

    def _try_parse_json(self, text: str) -> dict:
        text = strip_think_tags(text)
        text = strip_json_fence(text)
        try:
            data = json.loads(text)
            return data if isinstance(data, dict) else {}
        except (json.JSONDecodeError, ValueError) as e:
            logger.error("[UnifiedAI] judgment block JSON parse failed: %s", e)
            return {}

    def _parse_review(self, review_raw: str) -> dict:
        data = strip_json_fence(strip_think_tags(review_raw))
        try:
            obj = json.loads(data)
        except (json.JSONDecodeError, ValueError):
            logger.warning("[UnifiedAI] review block JSON parse failed; raw=%s", data[:200])
            return {}
        if not isinstance(obj, dict):
            return {}
        return obj if isinstance(obj, dict) else {}

    def _review_status(self, review_raw: str, review_obj: dict) -> str:
        """复查块状态：ok（解析成功且结构对）/ missing（没有复查块）/ invalid（解析失败或结构不对）。"""
        if not str(review_raw or "").strip():
            return "missing"
        if not review_obj:
            return "invalid"
        if isinstance(review_obj.get("fails"), dict) or isinstance(review_obj.get("items"), dict):
            return "ok"
        return "invalid"

    # ------------------------------------------------------------------
    # provider 调用（照 RuleAI 的 failover 模式）
    # ------------------------------------------------------------------
    @staticmethod
    def _resolve_custom_api(custom_api: dict | None) -> dict | None:
        """归一 custom_api 形态。

        main.py 一层分支把 webui 传下来的整包 {rule/story/rhythm/narrative: {...}}
        直接交进来，而 provider_failover 只认单份 {base_url, api_key, model}。
        与三层路径取用同一口径：一层是「一次调用」，优先 story，其次 narrative/rule。
        """
        if not isinstance(custom_api, dict) or not custom_api:
            return None
        if custom_api.get("base_url") and custom_api.get("api_key") and custom_api.get("model"):
            return custom_api
        for key in ("unified", "story", "narrative", "rule", "rhythm"):
            candidate = custom_api.get(key)
            if isinstance(candidate, dict) and candidate.get("base_url") and candidate.get("api_key") and candidate.get("model"):
                return candidate
        return None

    async def _call_provider(self, prompt: str, custom_api: dict | None = None) -> tuple[str, str | None]:
        # 有玩家自定义 API（BYOK/OAuth 注入）时由 provider_failover 优先走自定义通道，
        # 此时不再要求预置 provider 候选；否则按原逻辑要求候选非空。
        custom_api = self._resolve_custom_api(custom_api)
        _has_custom = bool(custom_api)
        if not _has_custom:
            candidates = self._get_provider_candidates()
            if not candidates:
                raise RuntimeError("统一AI调用失败：未找到可用 LLM provider，请使用重试按钮。")
        # provider_failover.text_chat_with_fallback 只有单一 prompt 通道（无 system_prompt 参数），
        # 这里按「系统提示 → 文风指导 → 静态块 → 动态块」顺序合并进一条 prompt，
        # 让同一局内的静态前缀逐字节一致，命中服务端前缀缓存。
        system_prompt = str(getattr(self, "_system_prompt", "") or "").strip()
        style_guide = str(getattr(self, "_style_guide", "") or "").strip()
        task_prompt = str(prompt or "").strip()
        merged_prompt = "\n\n".join(part for part in (system_prompt, style_guide, task_prompt) if part)
        trace_label = "UnifiedAI.process_turn"
        try:
            outcome = await text_chat_with_fallback(
                context=self.context,
                primary_provider_id=self.provider_name,
                fallback_provider_ids=self.fallback_provider_names,
                prompt=merged_prompt,
                contexts=[],
                trace_label=trace_label,
                custom_api=custom_api,
            )
            llm_response = outcome.response
            text = (
                llm_response.completion_text
                if hasattr(llm_response, "completion_text")
                else str(llm_response)
            )
            metrics = getattr(outcome, "metrics", None) or {}
            self._call_metrics[trace_label] = metrics
            used = metrics.get("provider_id") or self.provider_name
            return text, used
        except ProviderFailoverError as e:
            self._call_metrics[trace_label] = getattr(e, "metrics", None) or {}
            logger.error("[UnifiedAI] provider chain failed: %s", e)
            raise
        except Exception as e:  # noqa: BLE001 —— failover 链整体失败，交调用方处理
            logger.error("[UnifiedAI] provider chain failed: %s", e)
            raise

    def _normalize_review(self, obj: dict, body_text: str) -> dict:
        """把复查块归一成 {条目ID: {result, quote, note}}。

        新格式 {"fails": {"条目ID": "问题说明"}} 只列不通过项：命中 → fail，其余 → pass。
        旧格式 {"items": {...}} 仍兼容，按 result 字段逐项解析。
        """
        fails = obj.get("fails")
        if isinstance(fails, dict):
            review: dict = {}
            for key, _desc in REVIEW_ITEMS:
                if key in fails:
                    review[key] = {"result": "fail", "quote": "", "note": str(fails.get(key) or "")}
                else:
                    review[key] = {"result": "pass", "quote": "", "note": ""}
            return review
        items = obj.get("items")
        items = items if isinstance(items, dict) else {}
        review = {}
        for key, _desc in REVIEW_ITEMS:
            entry = items.get(key)
            entry = entry if isinstance(entry, dict) else {}
            result = str(entry.get("result") or "").strip().lower()
            review[key] = {
                "result": "pass" if result == "pass" else ("fail" if result == "fail" else "unknown"),
                "quote": str(entry.get("quote") or ""),
                "note": str(entry.get("note") or ""),
            }
        return review

    async def repair_text(
        self,
        base_prompt: str,
        draft_text: str,
        issues: list[str],
        custom_api: dict | None = None,
    ) -> dict:
        """复查修正：在已发出的 prompt 尾部追加一节，让模型只改问题句并交完整正文。

        返回 {"ok", "fails", "final_text"}；final_text 非空且解析成功才算 ok。
        """
        issue_lines = "\n".join(f"- {str(item).strip()}" for item in (issues or []) if str(item).strip())
        prompt = str(base_prompt or "").rstrip() + "\n\n" + REPAIR_PROMPT_TAIL.format(
            draft_text=str(draft_text or "").strip(),
            issues=issue_lines or "- （无）",
        )
        raw, _provider = await self._call_provider(prompt, custom_api=custom_api)
        obj = self._parse_review(raw)
        fails = obj.get("fails")
        final_text = re.sub(
            r"^\s*#{1,6}\s*第[一二三]段[^\n]*$", "", str(obj.get("final_text") or ""), flags=re.MULTILINE
        ).strip()
        return {
            "ok": bool(obj) and bool(final_text),
            "fails": fails if isinstance(fails, dict) else {},
            "final_text": final_text,
        }

    # ------------------------------------------------------------------
    # 主入口
    # ------------------------------------------------------------------
    async def process_turn(
        self,
        player_input: str,
        game_state: dict,
        module_data: dict,
        history: list[dict] | None,
        program_prepass: dict | None,
        custom_api: dict | None = None,
    ) -> dict:
        """一轮 = 一次模型调用：判定块（清单 B+27+rule_proposals）+ 正文 + 复查块。

        返回结构见模块 docstring（ok / judgment / final_text / review / raw_response / provider
        / prompt / review_status / review_raw / review_rewrote）。
        """
        self._load_prompts()
        pre = self._normalize_prepass(program_prepass or {})
        game_state = game_state if isinstance(game_state, dict) else {}
        module_data = module_data if isinstance(module_data, dict) else {}
        history = history if isinstance(history, list) else []
        prompt = self._build_turn_prompt(player_input, game_state, module_data, history, pre)
        raw, used_provider = await self._call_provider(prompt, custom_api=custom_api)

        judgment_raw, body_text, review_raw = self._split_segments(raw)
        judgment = self._try_parse_json(judgment_raw)
        review_obj = self._parse_review(review_raw) if str(review_raw or "").strip() else {}
        review = self._normalize_review(review_obj, body_text)
        review_status = self._review_status(review_raw, review_obj)
        if review_status == "missing":
            logger.warning("[UnifiedAI] review block missing")

        review_final_text = re.sub(
            r"^\s*#{1,6}\s*第[一二三]段[^\n]*$", "", str(review_obj.get("final_text") or ""), flags=re.MULTILINE
        ).strip()
        review_rewrote = bool(review_final_text)
        final_text = review_final_text or body_text

        ok = bool(judgment)
        return {
            "ok": ok,
            "judgment": judgment if ok else {},
            "final_text": final_text,
            "review": review,
            "raw_response": raw,
            "provider": used_provider,
            "prompt": prompt,
            "review_status": review_status,
            "review_raw": str(review_raw or "")[:400],
            "review_rewrote": review_rewrote,
        }


# 导出 shared helpers，unified_apply / 工单 B 复用
from .unified_apply import sancheck_candidates, strip_json_fence, strip_think_tags  # noqa: E402
