"""引擎自有的对话记录存储，替代宿主 conversation_manager。

只做内存存储：引擎不再依赖宿主持久化层，WebUI 的会话历史由
webui/server.py 的 JsonSaveStore 负责落盘，这里保持进程内生命周期。
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field


@dataclass
class Conversation:
    """一次对话，history 为 JSON 字符串（与宿主对象表面一致）。"""

    conversation_id: str
    session_id: str
    history: str = "[]"
    title: str = ""

    def messages(self) -> list:
        try:
            data = json.loads(self.history or "[]")
        except (TypeError, ValueError):
            return []
        return data if isinstance(data, list) else []

    def set_messages(self, messages: list) -> None:
        self.history = json.dumps(list(messages or []), ensure_ascii=False)


class ConversationStore:
    """按 session_id 维护当前对话，实现引擎与 WebUI 用到的同名方法。"""

    def __init__(self):
        self._conversations: dict[str, Conversation] = {}
        self._current: dict[str, str] = {}
        self._session_conversations: dict[str, list[str]] = {}

    async def new_conversation(self, session_id: str) -> str:
        conversation_id = uuid.uuid4().hex
        conversation = Conversation(conversation_id=conversation_id, session_id=session_id)
        self._conversations[conversation_id] = conversation
        self._session_conversations.setdefault(session_id, []).append(conversation_id)
        self._current[session_id] = conversation_id
        return conversation_id

    async def switch_conversation(self, session_id: str, conversation_id: str) -> None:
        if conversation_id in self._conversations:
            self._current[session_id] = conversation_id

    async def get_curr_conversation_id(self, session_id: str):
        conversation_id = self._current.get(session_id)
        if conversation_id and conversation_id in self._conversations:
            return conversation_id
        return None

    async def get_conversation(self, session_id: str, conversation_id: str):
        conversation = self._conversations.get(conversation_id)
        if conversation is None:
            return None
        if conversation.session_id != session_id:
            return None
        return conversation

    async def add_message_pair(self, cid: str, user_message: dict, assistant_message: dict) -> None:
        conversation = self._conversations.get(cid)
        if conversation is None:
            return
        messages = conversation.messages()
        messages.append(user_message)
        messages.append(assistant_message)
        conversation.set_messages(messages)

    async def update_conversation(self, conversation_id: str, conversation) -> None:
        stored = self._conversations.get(conversation_id)
        if stored is None:
            self._conversations[conversation_id] = conversation
            return
        if conversation is not stored:
            stored.history = getattr(conversation, "history", stored.history)
            stored.title = getattr(conversation, "title", stored.title)

    def delete_session(self, session_id: str) -> None:
        for conversation_id in self._session_conversations.pop(session_id, []):
            self._conversations.pop(conversation_id, None)
        self._current.pop(session_id, None)