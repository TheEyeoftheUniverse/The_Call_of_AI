"""引擎自有的 provider 注册表，替代宿主 Context 承担 provider 解析职责。"""
from __future__ import annotations

from typing import Any

from .provider_failover import CustomOpenAIProvider


class ProviderRegistry:
    """按 provider_id 管理引擎自己的 OpenAI 兼容 provider。

    providers_config 形如：
        {"<provider_id>": {"base_url": ..., "api_key": ..., "model": ...}}
    """

    def __init__(self, providers_config: dict | None = None):
        self._providers: dict[str, Any] = {}
        for provider_id, provider_config in (providers_config or {}).items():
            raw_id = str(provider_id or "").strip()
            if not raw_id:
                continue
            provider_config = provider_config if isinstance(provider_config, dict) else {}
            provider = CustomOpenAIProvider(
                base_url=str(provider_config.get("base_url") or ""),
                api_key=str(provider_config.get("api_key") or ""),
                model=str(provider_config.get("model") or ""),
            )
            provider.provider_config = {
                "id": raw_id,
                "model": provider_config.get("model"),
            }
            self._providers[raw_id] = provider

    def get_provider(self, provider_id: str | None):
        return self._providers.get(str(provider_id or "").strip())

    def get_provider_by_id(self, provider_id: str | None):
        return self.get_provider(provider_id)

    def get_all_providers(self) -> list:
        return list(self._providers.values())

    def register(self, provider_id: str | None, provider: Any) -> None:
        raw_id = str(provider_id or "").strip()
        if not raw_id:
            return
        self._providers[raw_id] = provider