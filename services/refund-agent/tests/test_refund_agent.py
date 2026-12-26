"""Tests for Kavrail Refund-Resolution Agent (M8).
Covers: eligible refund + idempotency, >₹2,000 escalation, expired window,
bounded malformed-JSON repair termination (L-008), zero direct provider SDK
imports, and cross-language JSON Schema sync with packages/contracts!
"""
from __future__ import annotations

import ast
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import unittest

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from app.orders import InMemoryOrderRepository
from app.subgraphs import (
    RefundDecisionModel,
    build_refund_supervisor,
    run_order_policy_subgraph,
)


class FakeGateway:
    def __init__(self, responses: list[str]) -> None:
        self.responses = list(responses)
        self.calls: list[dict[str, object]] = []

    async def chat_completion(self, messages, **kwargs):
        self.calls.append({"messages": messages, **kwargs})
        text = self.responses.pop(0) if self.responses else "{}"
        return {"choices": [{"message": {"content": text}}]}


class RefundAgentTests(unittest.IsolatedAsyncioTestCase):
    async def test_happy_refund_and_idempotency(self) -> None:
        repo = InMemoryOrderRepository.with_seed()
        gw = FakeGateway(["refund_request", json.dumps({
            "decision_id": "d1", "order_id": "ORD-1001", "refund_eligible": True,
            "reason": "Eligible", "amount_micro_inr": 280_000_000, "created_at": "2026-12-25T12:00:00Z",
        })])
        sup = build_refund_supervisor(repo, gw)
        res = await sup("Please refund my order ORD-1001", parent_trace_id="trace-happy-1")
        self.assertEqual(res["policy_verdict"], "approved")
        self.assertIsNotNone(res["refund_ref"])
        self.assertEqual(gw.calls[0]["parent_trace_id"], "trace-happy-1")
        # Idempotent refund check
        ref1 = res["refund_ref"]
        ref2 = repo.issue_refund("ORD-1001")
        self.assertEqual(ref1, ref2)

    async def test_high_value_over_2000_escalates(self) -> None:
        repo = InMemoryOrderRepository.with_seed()
        out = run_order_policy_subgraph(
            {"order_id": "ORD-1002"},
            repo,
            now=datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(out["policy_verdict"], "escalated")

    async def test_expired_window_rejected(self) -> None:
        repo = InMemoryOrderRepository.with_seed()
        out = run_order_policy_subgraph(
            {"order_id": "ORD-1003"},
            repo,
            now=datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(out["policy_verdict"], "rejected")

    async def test_persistent_malformed_json_terminates_cleanly_and_blocks_policy_tamper(self) -> None:
        repo = InMemoryOrderRepository.with_seed()
        # Return garbage on both initial and repair retry -> must terminate cleanly!
        gw = FakeGateway(["refund_request", "{bad", "{still bad"])
        sup = build_refund_supervisor(repo, gw)
        res = await sup("Refund ORD-1002 please")
        self.assertEqual(res["policy_verdict"], "escalated")
        self.assertEqual(res["decision"]["refund_eligible"], False)
        self.assertEqual(res["decision"]["amount_micro_inr"], 0)
        self.assertLessEqual(len(gw.calls), 3)

    def test_zero_direct_provider_sdk_imports(self) -> None:
        banned = {"openai", "anthropic", "groq", "google", "cohere", "mistralai"}
        for py in (AGENT_ROOT / "app").glob("*.py"):
            tree = ast.parse(py.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        top = alias.name.split(".")[0]
                        self.assertNotIn(top, banned, f"Banned import {top} in {py}")
                elif isinstance(node, ast.ImportFrom) and node.module:
                    top = node.module.split(".")[0]
                    self.assertNotIn(top, banned, f"Banned import {top} in {py}")

    def test_contracts_json_schema_alignment(self) -> None:
        schema_path = AGENT_ROOT.parent.parent / "packages" / "contracts" / "dist" / "schemas" / "refund-decision.schema.json"
        if schema_path.exists():
            schema = json.loads(schema_path.read_text(encoding="utf-8"))
            required = set(schema.get("required", []))
            pydantic_fields = set(RefundDecisionModel.model_fields.keys())
            self.assertTrue(required.issubset(pydantic_fields), f"Missing fields: {required - pydantic_fields}")

    async def test_status_check_does_not_refund_order(self) -> None:
        repo = InMemoryOrderRepository.with_seed()
        gw = FakeGateway(["status_check"])
        sup = build_refund_supervisor(repo, gw)
        res = await sup("What is the status of ORD-1001?")
        self.assertIsNone(res.get("refund_ref"))
        self.assertEqual(repo.get_order("ORD-1001").status, "delivered")

    async def test_seven_days_23_hours_order_rejected_as_expired(self) -> None:
        from datetime import timedelta
        repo = InMemoryOrderRepository.with_seed()
        order = repo.get_order("ORD-1001")
        out = run_order_policy_subgraph(
            {"order_id": "ORD-1001"},
            repo,
            now=order.delivered_at + timedelta(days=7, hours=23),
        )
        self.assertEqual(out["policy_verdict"], "rejected")

    async def test_gateway_503_fails_closed_without_issuing_refund(self) -> None:
        import httpx
        class DownGateway:
            async def chat_completion(self, messages, **kwargs):
                req = httpx.Request("POST", "http://gateway/v1/chat/completions")
                raise httpx.HTTPStatusError("down", request=req, response=httpx.Response(503, request=req))
        repo = InMemoryOrderRepository.with_seed()
        sup = build_refund_supervisor(repo, DownGateway())
        res = await sup("Please refund my order ORD-1001")
        self.assertIsNone(res.get("refund_ref"))
        self.assertIn(res["policy_verdict"], ("blocked", "escalated"))
        self.assertEqual(repo.get_order("ORD-1001").status, "delivered")


if __name__ == "__main__":
    unittest.main()
