"""大段重复检测（一层复查硬闸）：找出本轮正文里与前几轮雷同的句子。

只做程序可判的部分：按字符 n-gram 比较，不做语义判断。纯标准库实现，
供 main.py 的一层复查闸门调用（见 review-gate 工单）。
"""

from __future__ import annotations

import re

# 句末标点与换行切句；引号里的句子照常切（引号本身留在原文里，归一化时再去掉）。
_SENTENCE_RE = re.compile(r"[^。！？!?…\n]+[。！？!?…]*")
# 归一化只留文字：汉字、字母、数字。
_KEEP_RE = re.compile(r"[^0-9A-Za-z\u4e00-\u9fff]")


def _normalize(text: str) -> str:
    """去掉空白与中英文标点，只保留汉字、字母、数字。"""
    return _KEEP_RE.sub("", str(text or ""))


def _ngrams(text: str, n: int) -> set[str]:
    """取字符串所有连续 n 字片段。"""
    return {text[i:i + n] for i in range(max(0, len(text) - n + 1))}


def find_repeated_sentences(
    text: str,
    history_texts: list[str],
    exempt_texts: list[str],
    n: int = 8,
    ratio: float = 0.6,
    run: int = 20,
) -> list[str]:
    """返回 text 中与前几轮正文雷同的句子（原文，按出现顺序去重）。

    判定规则（归一化后比较）：
    - 短于 12 字的句子不判；
    - 句子的 n-gram 落在豁免集合（模组固定文字、玩家自己的输入）里的先剔除；
    - 剩下的 n-gram 有 ≥ ratio 比例出现在历史正文片段集里 → 重复；
    - 或与某段历史正文有 ≥ run 字连续相同的子串（用连续命中 n-gram 的长度近似）→ 重复。
    """
    history_grams: set[str] = set()
    for item in history_texts or []:
        history_grams.update(_ngrams(_normalize(item), n))
    exempt_grams: set[str] = set()
    for item in exempt_texts or []:
        exempt_grams.update(_ngrams(_normalize(item), n))

    repeated: list[str] = []
    seen: set[str] = set()
    for sentence in _SENTENCE_RE.findall(str(text or "")):
        sentence = sentence.strip()
        normalized = _normalize(sentence)
        if len(normalized) < 12:
            continue
        grams = [normalized[i:i + n] for i in range(len(normalized) - n + 1)]
        considered = [gram for gram in grams if gram not in exempt_grams]
        if not considered:
            continue
        hits = sum(1 for gram in considered if gram in history_grams)
        is_repeated = hits / len(considered) >= ratio
        if not is_repeated:
            # 连续命中长度近似：连续 n-gram 命中时每多命中一个只多 1 个字。
            longest = current = 0
            for gram in grams:
                if gram in exempt_grams:
                    current = 0
                elif gram in history_grams:
                    current = current + 1 if current else n
                    longest = max(longest, current)
                else:
                    current = 0
            is_repeated = longest >= run
        if is_repeated and sentence not in seen:
            seen.add(sentence)
            repeated.append(sentence)
    return repeated
