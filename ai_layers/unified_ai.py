"""UnifiedAI：一层化单调用编排层（工单 A 新增）。

把原三层（RuleAI 判定 / RhythmAI 导演+正文 / 复查）压进**一次模型调用**：
  第一段 ```json 判定块``` —— 清单 B 段（第 4–14 项）+ 第 27 项记忆增量
      + 可选 rule_proposals（见 one-layer-checklist「AI 新增规则」节）。
  第二段 正文（含 NPC 台词）。
  第三段 复查块 —— 清单第 22–26 项逐项 pass/fail + 引用原文 + final_text。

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
  }
解析失败 → ok=False，final_text 仍回第二段正文（降级不崩轮，清单「故障与重试」）。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from .provider_failover import (
    ProviderFailoverError,
    normalize_provider_candidates,
    text_chat_with_fallback,
)

logger = logging.getLogger(__name__)

# 复查段逐项固定 ID（清单 22–26）。
REVIEW_ITEMS = [
    ("fact_consistency", "事实一致性：正文 vs 状态快照与历史（谁在哪、门开没开、谁知道什么）"),
    ("judgment_compliance", "判定服从度：检定失败没写成成功、信任没升没忽然亲密、威胁实体没瞬移"),
    ("repetition", "重复检查：与近几轮正文/台词不重复"),
    ("knowledge_boundary", "知识边界：NPC 没说出她不该知道的事"),
    ("finalize", "定稿：全过原样输出；有问题只改问题句后输出"),
]

DEFAULT_SYSTEM_PROMPT = (
    "你是克苏鲁的呼唤跑团 AI 主持人。严格按用户消息里的三段格式输出，"
    "判定块必须是合法 JSON 且只含要求的字段，正文服从判定，复查必须引用正文原句。"
)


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
        """提示词模板优先取 config 覆盖，其次取 context 内置默认。"""
        cfg = self.config or {}
        self._system_prompt = str(cfg.get("unified_ai_system_prompt") or DEFAULT_SYSTEM_PROMPT)
        self._turn_template = str(
            cfg.get("unified_ai_turn_prompt") or self._default_turn_template()
        )

    # ------------------------------------------------------------------
    # 统一提示词模板
    # ------------------------------------------------------------------
    def _default_turn_template(self) -> str:
        return """\
## 本轮输入
玩家输入：{player_input}
程序预检结果（一级，已定，不可改）：
{program_prepass}

## 模组上下文
允许地点（地点匹配与移动判定只许用这些）：{location_whitelist}
在场 NPC 与信任档：{npc_roster}
威胁实体规则（追逐/跨墙等模组声明，语义判断不许关键词硬匹配）：{threat_rules}
对话指南（信任档位、态度、知识边界口径）：{module_rules}

## 状态快照与历史
{memory_context}
近几轮历史（用于去重与对齐进度）：
{history_context}

## 输出格式（必须严格三段，顺序不可乱）

### 第一段：判定块（```json 围栏，合法 JSON，只含下列字段，不许多不许少）
- input_type: "dialogue" | "action" | "move"（第 4 项，按动词与上下文）
- normalized_action: {{"verb": ..., "target": ..., "location": ...}}，location 必须在允许地点内（第 5 项）
- check: {{"required": bool, "skill": ..., "difficulty": "regular"|"hard"|"extreme"|"none", "reason": ...}}；只裁定，不掷骰（第 6 项）
- effects: 数组，每项 {{"type": ..., "target": ..., "value": ...}}，type 只许用效果词表 {effects_vocab}（第 7 项，程序会验词表与数值范围）
- npc_attitude_updates: {{"NPC名": {{"trust_tier": ..., "attitude_note": ...}}}}，档位变化按模组对话指南判（第 8 项；落盘由程序做）
- preset_trigger_matches: 数组，玩家表述与 trigger_description 的语义匹配，元素 {{"preset_id": ..., "trigger_description": ...}}，只许引用状态快照里给出的 trigger_description（第 9 项；启动状态机由程序做）
- companion_commands: 数组，元素 {{"npc_name": ..., "command": "follow"|"wait"|"search"|"return"}}（第 10 项）
- direction: {{"focus_npc": ..., "dialogue_act": {dialogue_acts}, "response_strategy": ..., "must_respond_points": [...], "knowledge_boundary": ...}}（第 11 项，本拍导演判定）
- threat_entity_judgment: {{"entity_id": ..., "active": bool, "advance": ..., "presentation": ..., "condition_ref": ...}}，condition_ref 必须引用模组威胁规则里实际存在的条件；威胁未装配时此字段为 null（第 12 项）
- cross_wall_judgment: {{"wall_pair": ..., "heard": ..., "passive_learned": ...}}，wall_pair 必须是模组 cross_wall_pairs 里存在的一对；未装配时为 null（第 13 项）
- ending_dimensions: 对象，仅相关轮置位（escape_success / npc_together 等模组定义的布尔）；非相关轮为 {{}}（第 14 项）
- memory_delta: 第 27 项对话记忆增量，{{"player_facts": {{}}, "topics_discussed": [...], "answered_questions": [...], "promises": [...]}}，只提本轮新增
- rule_proposals: 可选，0–1 条，仅当玩家反复尝试规则未覆盖之事时提；形状 = {{"name": ..., "description": ..., "conditions": [...用 conditions 既有原语...], "effects": [...用效果词表...], "scope": "judgment"|"narrative"|"numeric"}}；scope=numeric 时只许在程序钳值区间内提议（清单「AI 新增规则」节）

### 第二段：正文
含 NPC 台词；必须服从第一段判定；剧情对齐历史进度；不与近几轮重复。

### 第三段：复查块（合法 JSON）
对下列各项逐项给 pass/fail，并引用正文原句：
{review_items_block}
输出形如 {{"items": {{"fact_consistency": {{"result": "pass", "quote": "…", "note": "…"}}, ...}}, "final_text": "定稿正文"}}。
final_text：全过则原样输出第二段；有问题只改问题句后输出。

现在输出三段："""

    def _render_review_items_block(self) -> str:
        return "\n".join(f"- {key}: {desc}" for key, desc in REVIEW_ITEMS)

    # ------------------------------------------------------------------
    # 上下文渲染（全部短拼，从 program_prepass / module_data 直接取，不查库）
    # ------------------------------------------------------------------
    @staticmethod
    def _compact_json(value: Any) -> str:
        try:
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError):
            return "{}"

    def _build_context_sections(
        self,
        game_state: dict,
        module_data: dict,
        program_prepass: dict,
    ) -> dict:
        # 与 unified_apply._module_locations 同法：locations 允许 dict / list 两种形态
        _locs = (module_data or {}).get("locations")
        if isinstance(_locs, dict):
            locations = [str(x) for x in _locs.keys()]
        elif isinstance(_locs, list):
            locations = [str(x) for x in _locs]
        else:
            locations = []
        locations = locations or [str(x) for x in (program_prepass or {}).get("known_locations", [])]
        locations = [x for x in locations if x and x != "unknown"]

        npcs: list[str] = []
        for name, data in ((module_data or {}).get("npcs") or {}).items():
            trust = ""
            if isinstance(data, dict):
                trust = str(data.get("trust_tier") or data.get("attitude") or "")
            npcs.append(f"{name}:{trust}" if trust else str(name))

        threat_rules = (module_data or {}).get("threat_entities") or (module_data or {}).get(
            "threats"
        ) or {}
        dialogue_acts = (
            "acknowledge/probe/reveal/warn/propose_plan/confirm_help/refuse/listen"
        )
        effects_vocab = str(
            (self.config or {}).get("unified_ai_effects_vocab")
            or "flag_set,flag_clear,inventory_add,inventory_remove,npc_move,clue_add,hp_delta,san_delta"
        )
        return {
            "location_whitelist": self._compact_json(locations),
            "npc_roster": self._compact_json(npcs),
            "threat_rules": self._compact_json(threat_rules),
            "module_rules": self._compact_json(
                (module_data or {}).get("dialogue_guide") or (module_data or {}).get("rules") or {}
            ),
            "memory_context": self._compact_json(program_prepass.get("state_snapshot", {})),
            "history_context": str(program_prepass.get("history_text") or ""),
            "effects_vocab": effects_vocab,
            "dialogue_acts": dialogue_acts,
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
                f"pursuit_activated={bool(pre['pursuit_activated'])}",
                f"preset_progress={self._compact_json(pre['preset_progress'])}",
                f"cross_wall={self._compact_json(pre['cross_wall'])}",
                f"state_snapshot(技能/SAN/HP/NPC位置与信任档/flags/威胁现状)={self._compact_json(pre['state_snapshot'])}",
            ]
        )

    def _build_turn_prompt(self, player_input: str, game_state: dict, module_data: dict, pre: dict) -> str:
        sections = self._build_context_sections(game_state, module_data, pre)
        return self._turn_template.format(
            player_input=player_input,
            program_prepass=self._render_prepass(pre),
            **sections,
        )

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
            logger.warning("[UnifiedAI] review block JSON parse failed")
            return {}
        if not isinstance(obj, dict):
            return {}
        return obj if isinstance(obj, dict) else {}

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
        # 照 RuleAI 的做法把系统提示与任务提示合并进 prompt，系统提示在前、空行分隔。
        system_prompt = str(getattr(self, "_system_prompt", "") or "").strip()
        task_prompt = str(prompt or "").strip()
        merged_prompt = f"{system_prompt}\n\n{task_prompt}" if system_prompt else task_prompt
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
        items = obj.get("items")
        items = items if isinstance(items, dict) else {}
        review: dict = {}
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

        返回结构见模块 docstring（ok / judgment / final_text / review / raw_response / provider）。
        """
        self._load_prompts()
        pre = self._normalize_prepass(program_prepass or {})
        game_state = game_state if isinstance(game_state, dict) else {}
        module_data = module_data if isinstance(module_data, dict) else {}
        history = history if isinstance(history, list) else []
        prompt = self._build_turn_prompt(player_input, game_state, module_data, pre)
        raw, used_provider = await self._call_provider(prompt, custom_api=custom_api)

        judgment_raw, body_text, review_raw = self._split_segments(raw)
        judgment = self._try_parse_json(judgment_raw)
        review_obj = self._parse_review(review_raw)
        review = self._normalize_review(review_obj, body_text)

        final_text = str(review_obj.get("final_text") or "").strip()
        if not final_text:
            final_text = body_text

        ok = bool(judgment)
        return {
            "ok": ok,
            "judgment": judgment if ok else {},
            "final_text": final_text,
            "review": review,
            "raw_response": raw,
            "provider": used_provider,
        }


# 导出 shared helpers，unified_apply / 工单 B 复用
from .unified_apply import strip_json_fence, strip_think_tags  # noqa: E402
