"""HTTP client that talks ONLY to the Kavrail/Tomato gateway (/v1/chat/completions).
Zero direct LLM provider SDK imports allowed in services/refund-agent.
"""
from __future__ import annotations

from typing import Any
import httpx


class GatewayClient:
    def __init__(self, base_url: str, api_key: str, timeout_s: float = 15.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout_s = timeout_s

    async def chat_completion(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str = "auto",
        parent_trace_id: str | None = None,
        response_format: dict[str, Any] | None = None,
        tools: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}",
        }
        if parent_trace_id:
            headers["X-Kavrail-Trace-Parent"] = parent_trace_id
            headers["X-Tomato-Trace-Parent"] = parent_trace_id

        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": False,
        }
        if response_format is not None:
            payload["response_format"] = response_format
        if tools is not None:
            payload["tools"] = tools

        async with httpx.AsyncClient(timeout=self.timeout_s) as client:
            res = await client.post(
                f"{self.base_url}/v1/chat/completions",
                headers=headers,
                json=payload,
            )
            res.raise_for_status()
            return res.json()
