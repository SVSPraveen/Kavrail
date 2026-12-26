"""Modular LangGraph subgraphs + thin parent supervisor for Kavrail Refund Agent (M8).
Every cycle has an explicit monotonic counter + recursion_limit=20 (L-008).
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import re
from typing import Any, TypedDict
import uuid

import httpx
from pydantic import BaseModel, Field

from app.gateway_client import GatewayClient
from app.orders import HIGH_VALUE_THRESHOLD_MICRO_INR, OrderRepository, REFUND_WINDOW_DAYS

ORDER_ID_RE = re.compile(r"\bORD-\d{4}\b", re.IGNORECASE)


class RefundDecisionModel(BaseModel):
    decision_id: str
    order_id: str
    refund_eligible: bool
    reason: str = Field(min_length=1)
    amount_micro_inr: int = Field(ge=0)
    created_at: str


REFUND_DECISION_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["decision_id", "order_id", "refund_eligible", "reason", "amount_micro_inr", "created_at"],
    "properties": {
        "decision_id": {"type": "string"},
        "order_id": {"type": "string"},
        "refund_eligible": {"type": "boolean"},
        "reason": {"type": "string", "minLength": 1},
        "amount_micro_inr": {"type": "integer", "minimum": 0},
        "created_at": {"type": "string"},
    },
}


class RefundAgentState(TypedDict, total=False):
    user_message: str
    parent_trace_id: str
    order_id: str | None
    intent: str
    clarify_attempts: int
    needs_clarification: bool
    policy_verdict: str  # approved | escalated | rejected | not_found | clarify
    policy_reason: str
    order_amount_micro_inr: int
    refund_ref: str | None
    repair_attempts: int
    decision: dict[str, Any] | None
    final_reply: str


async def run_intake_subgraph(state: RefundAgentState, gateway: GatewayClient) -> dict[str, Any]:
    """Subgraph 1: extract order_id, classify intent through gateway, cap clarify loop at 2."""
    msg = state.get("user_message", "")
    attempts = int(state.get("clarify_attempts", 0))
    match = ORDER_ID_RE.search(msg)
    order_id = match.group(0).upper() if match else state.get("order_id")

    intent = "refund_request"
    try:
        resp = await gateway.chat_completion(
            [
                {"role": "system", "content": "Classify intent as refund_request, status_check, or other. Reply with one word."},
                {"role": "user", "content": msg},
            ],
            parent_trace_id=state.get("parent_trace_id"),
        )
        raw = str(resp.get("choices", [{}])[0].get("message", {}).get("content", "")).lower()
        if "status" in raw:
            intent = "status_check"
    except httpx.HTTPStatusError as exc:
        return {
            "order_id": order_id,
            "intent": "blocked",
            "clarify_attempts": attempts,
            "needs_clarification": False,
            "policy_verdict": "blocked" if exc.response.status_code in (401, 403, 429) else "escalated",
            "policy_reason": f"Gateway unavailable or denied intake request (HTTP {exc.response.status_code}).",
        }
    except Exception:
        return {
            "order_id": order_id,
            "intent": "blocked",
            "clarify_attempts": attempts,
            "needs_clarification": False,
            "policy_verdict": "escalated",
            "policy_reason": "Gateway unreachable during intake; escalated for human review.",
        }

    if not order_id:
        attempts += 1
        return {
            "order_id": None,
            "intent": intent,
            "clarify_attempts": attempts,
            "needs_clarification": True,
            "policy_verdict": "clarify",
            "policy_reason": "Missing order ID (expected format ORD-1001).",
        }
    return {
        "order_id": order_id,
        "intent": intent,
        "clarify_attempts": attempts,
        "needs_clarification": False,
    }


def run_order_policy_subgraph(
    state: RefundAgentState,
    repo: OrderRepository,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Subgraph 2: deterministic eligibility & >₹2,000 escalation policy check."""
    if state.get("policy_verdict") == "blocked":
        return {"policy_verdict": "blocked", "policy_reason": str(state.get("policy_reason") or "Blocked by gateway policy.")}
    if state.get("policy_verdict") in ("blocked", "escalated"):
        return {
            "policy_verdict": str(state.get("policy_verdict")),
            "policy_reason": str(state.get("policy_reason") or "Blocked or escalated by gateway policy."),
        }
    if state.get("needs_clarification") or not state.get("order_id"):
        return {"policy_verdict": "clarify", "policy_reason": "Please share your order ID (e.g., ORD-1001)."}

    order = repo.get_order(str(state["order_id"]))
    if order is None:
        return {
            "policy_verdict": "not_found",
            "policy_reason": f"Order {state['order_id']} was not found.",
            "order_amount_micro_inr": 0,
        }

    # Never trigger refunds for read-only status inquiries.
    if state.get("intent") == "status_check":
        return {
            "policy_verdict": "status",
            "policy_reason": f"Order {order.order_id} is currently '{order.status}'" + (f" (refund ref: {order.refund_ref})." if order.refund_ref else "."),
            "order_amount_micro_inr": 0,
            "refund_ref": order.refund_ref,
        }

    current = now or datetime.now(timezone.utc)
    if order.status == "refunded":
        return {
            "policy_verdict": "rejected",
            "policy_reason": f"Order {order.order_id} was already refunded ({order.refund_ref or 'processed'}).",
            "order_amount_micro_inr": 0,
            "refund_ref": order.refund_ref,
        }
    if order.status == "undelivered":
        return {
            "policy_verdict": "escalated",
            "policy_reason": f"Order {order.order_id} has not been delivered yet; escalating to delivery ops.",
            "order_amount_micro_inr": order.amount_micro_inr,
        }
    if order.status == "expired" or (
        order.delivered_at is not None and (current - order.delivered_at).total_seconds() > REFUND_WINDOW_DAYS * 86400
    ):
        return {
            "policy_verdict": "rejected",
            "policy_reason": f"Order {order.order_id} is outside the {REFUND_WINDOW_DAYS}-day refund window.",
            "order_amount_micro_inr": 0,
        }
    if order.amount_micro_inr > HIGH_VALUE_THRESHOLD_MICRO_INR:
        return {
            "policy_verdict": "escalated",
            "policy_reason": f"Order {order.order_id} exceeds ₹2,000 auto-refund threshold; escalated for human approval.",
            "order_amount_micro_inr": order.amount_micro_inr,
        }
    return {
        "policy_verdict": "approved",
        "policy_reason": f"Order {order.order_id} is eligible for automatic refund.",
        "order_amount_micro_inr": order.amount_micro_inr,
    }


async def run_resolution_subgraph(
    state: RefundAgentState,
    repo: OrderRepository,
    gateway: GatewayClient,
) -> dict[str, Any]:
    """Subgraph 3: idempotent DB refund + schema-validated JSON decision (max 1 repair)."""
    verdict = state.get("policy_verdict", "clarify")
    order_id = str(state.get("order_id") or "UNKNOWN")
    refund_ref = state.get("refund_ref")
    eligible = verdict == "approved"
    amount = int(state.get("order_amount_micro_inr", 0)) if eligible else 0

    fallback_decision = RefundDecisionModel(
        decision_id=f"dec_{uuid.uuid4().hex[:8]}",
        order_id=order_id,
        refund_eligible=eligible,
        reason=str(state.get("policy_reason") or "Processed by Kavrail refund agent."),
        amount_micro_inr=amount,
        created_at=datetime.now(timezone.utc).isoformat(),
    )

    repair_attempts = int(state.get("repair_attempts", 0))
    parsed_decision: dict[str, Any] | None = None
    blocked_by_gateway = verdict in ("blocked", "escalated")
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": "Emit ONLY valid JSON matching the RefundDecision schema."},
        {"role": "user", "content": json.dumps(fallback_decision.model_dump())},
    ]

    # Bounded repair loop: max 1 retry (L-008). Skip LLM call if blocked, escalated, or read-only status.
    if verdict == "status":
        return {
            "policy_verdict": "status",
            "refund_ref": refund_ref,
            "repair_attempts": repair_attempts,
            "decision": fallback_decision.model_dump(),
            "final_reply": str(fallback_decision.reason),
        }
    while not blocked_by_gateway and repair_attempts <= 1:
        try:
            resp = await gateway.chat_completion(
                messages,
                parent_trace_id=state.get("parent_trace_id"),
                response_format={
                    "type": "json_schema",
                    "json_schema": {"name": "refund_decision", "schema": REFUND_DECISION_JSON_SCHEMA},
                },
            )
            content = str(resp.get("choices", [{}])[0].get("message", {}).get("content", ""))
            candidate = RefundDecisionModel.model_validate_json(content)
            parsed_decision = candidate.model_dump()
            # Never allow LLM output to override deterministic eligibility/amount policy.
            parsed_decision["order_id"] = order_id
            parsed_decision["refund_eligible"] = eligible
            parsed_decision["amount_micro_inr"] = amount
            break
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in (401, 403, 429):
                blocked_by_gateway = True
                eligible = False
                amount = 0
                fallback_decision = RefundDecisionModel(
                    decision_id=fallback_decision.decision_id,
                    order_id=order_id,
                    refund_eligible=False,
                    reason=f"Refund halted: gateway returned HTTP {exc.response.status_code}.",
                    amount_micro_inr=0,
                    created_at=fallback_decision.created_at,
                )
                break
            repair_attempts += 1
            if repair_attempts > 1:
                blocked_by_gateway = True
                verdict = "escalated"
                eligible = False
                amount = 0
                break
            messages.append({"role": "user", "content": f"Repair invalid JSON ({exc}). Return valid RefundDecision JSON."})
        except Exception as exc:
            repair_attempts += 1
            if repair_attempts > 1:
                blocked_by_gateway = True
                verdict = "escalated"
                eligible = False
                amount = 0
                break
            messages.append({"role": "user", "content": f"Repair invalid JSON ({exc}). Return valid RefundDecision JSON."})

    # Fail closed: issue refund ONLY after policy + gateway check both succeed cleanly.
    if eligible and not blocked_by_gateway and state.get("order_id"):
        refund_ref = repo.issue_refund(order_id)

    decision = parsed_decision or fallback_decision.model_dump()
    if eligible and not blocked_by_gateway:
        reply = f"Refund approved for {order_id} (ref: {refund_ref}, amount: ₹{amount / 1_000_000:.2f})."
    elif blocked_by_gateway and verdict != "escalated":
        verdict = "blocked"
        reply = str(decision["reason"])
    elif verdict == "escalated":
        reply = f"Escalated {order_id} for human review: {decision['reason']}"
    else:
        reply = str(decision["reason"])

    return {
        "policy_verdict": verdict,
        "refund_ref": refund_ref,
        "repair_attempts": repair_attempts,
        "decision": decision,
        "final_reply": reply,
    }


def build_refund_supervisor(repo: OrderRepository, gateway: GatewayClient):
    """Build LangGraph parent supervisor if langgraph is installed; otherwise return pure async runner."""
    async def _intake(state: RefundAgentState) -> dict[str, Any]:
        return await run_intake_subgraph(state, gateway)

    def _policy(state: RefundAgentState) -> dict[str, Any]:
        return run_order_policy_subgraph(state, repo)

    async def _resolve(state: RefundAgentState) -> dict[str, Any]:
        return await run_resolution_subgraph(state, repo, gateway)

    try:
        from langgraph.graph import StateGraph, START, END  # type: ignore[import-not-found]

        g = StateGraph(RefundAgentState)
        g.add_node("intake_subgraph", _intake)
        g.add_node("order_policy_subgraph", _policy)
        g.add_node("resolution_subgraph", _resolve)
        g.add_edge(START, "intake_subgraph")
        g.add_edge("intake_subgraph", "order_policy_subgraph")
        g.add_edge("order_policy_subgraph", "resolution_subgraph")
        g.add_edge("resolution_subgraph", END)
        compiled = g.compile()

        async def run_graph(user_message: str, parent_trace_id: str | None = None) -> RefundAgentState:
            trace_id = parent_trace_id or f"agent_{uuid.uuid4().hex[:12]}"
            init: RefundAgentState = {
                "user_message": user_message,
                "parent_trace_id": trace_id,
                "clarify_attempts": 0,
                "repair_attempts": 0,
            }
            return await compiled.ainvoke(init, config={"recursion_limit": 20})

        return run_graph
    except ImportError:
        async def run_fallback(user_message: str, parent_trace_id: str | None = None) -> RefundAgentState:
            trace_id = parent_trace_id or f"agent_{uuid.uuid4().hex[:12]}"
            state: RefundAgentState = {
                "user_message": user_message,
                "parent_trace_id": trace_id,
                "clarify_attempts": 0,
                "repair_attempts": 0,
            }
            state.update(await _intake(state))
            state.update(_policy(state))
            state.update(await _resolve(state))
            return state

        return run_fallback
