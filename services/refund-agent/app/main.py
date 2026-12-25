"""FastAPI entrypoint for Kavrail Refund-Resolution Agent (M8)."""
from __future__ import annotations

import os
from fastapi import FastAPI
from pydantic import BaseModel, Field

from app.gateway_client import GatewayClient
from app.orders import InMemoryOrderRepository, OrderRepository, PgOrderRepository
from app.subgraphs import build_refund_supervisor

GATEWAY_URL = os.environ.get("KAVRAIL_GATEWAY_URL") or os.environ.get("TOMATO_GATEWAY_URL") or "http://caddy:8000"
AGENT_API_KEY = os.environ.get("AGENT_API_KEY", "")

app = FastAPI(title="Kavrail Refund-Resolution Agent", version="0.1.0")
DATABASE_URL = os.environ.get("DATABASE_URL", "")
_repo: OrderRepository = PgOrderRepository(DATABASE_URL) if DATABASE_URL else InMemoryOrderRepository.with_seed()
_gateway = GatewayClient(base_url=GATEWAY_URL, api_key=AGENT_API_KEY)
_supervisor = build_refund_supervisor(_repo, _gateway)


class ResolveRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    trace_id: str | None = None


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "kavrail-refund-agent"}


@app.get("/orders")
async def list_orders() -> dict[str, list[dict[str, object]]]:
    return {
        "orders": [
            {
                "order_id": o.order_id,
                "customer_name": o.customer_name,
                "phone_masked": o.phone_masked,
                "restaurant": o.restaurant,
                "items": o.items,
                "amount_inr": o.amount_micro_inr / 1_000_000,
                "status": o.status,
                "refund_ref": o.refund_ref,
            }
            for o in _repo.list_orders()
        ]
    }


@app.post("/resolve")
async def resolve_refund(req: ResolveRequest) -> dict[str, object]:
    result = await _supervisor(req.message, parent_trace_id=req.trace_id)
    return {
        "trace_id": result.get("parent_trace_id"),
        "order_id": result.get("order_id"),
        "verdict": result.get("policy_verdict"),
        "reply": result.get("final_reply"),
        "refund_ref": result.get("refund_ref"),
        "decision": result.get("decision"),
    }
