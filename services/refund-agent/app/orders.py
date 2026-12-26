"""Mock & Postgres order repository for Kavrail's Refund-Resolution Agent.
Privacy-by-default: only masked phones (+91-XXXXX-43210) are stored.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Protocol
import uuid


HIGH_VALUE_THRESHOLD_MICRO_INR = 2_000_000_000  # ₹2,000
REFUND_WINDOW_DAYS = 7


@dataclass
class OrderRecord:
    order_id: str
    customer_name: str
    phone_masked: str
    restaurant: str
    items: str
    amount_micro_inr: int
    status: str  # delivered | expired | refunded | undelivered
    delivered_at: datetime | None = None
    refunded_at: datetime | None = None
    refund_ref: str | None = None


class OrderRepository(Protocol):
    def get_order(self, order_id: str) -> OrderRecord | None: ...
    def issue_refund(self, order_id: str) -> str: ...
    def list_orders(self) -> list[OrderRecord]: ...


@dataclass
class InMemoryOrderRepository:
    orders: dict[str, OrderRecord] = field(default_factory=dict)

    @classmethod
    def with_seed(cls) -> "InMemoryOrderRepository":
        now = datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc)
        rows = [
            OrderRecord("ORD-1001", "Asha Rao", "+91-XXXXX-43210", "Chennai Express", "Masala Dosa, Filter Coffee", 280_000_000, "delivered", datetime(2026, 12, 23, 13, 45, tzinfo=timezone.utc)),
            OrderRecord("ORD-1002", "Rahul Mehta", "+91-XXXXX-56789", "Punjabi Grill", "Butter Chicken, Naan", 2_450_000_000, "delivered", datetime(2026, 12, 23, 15, 0, tzinfo=timezone.utc)),
            OrderRecord("ORD-1003", "Sneha Iyer", "+91-XXXXX-76655", "Coastal Curry", "Fish Curry, Rice", 195_000_000, "delivered", datetime(2026, 12, 10, 7, 30, tzinfo=timezone.utc)),
            OrderRecord("ORD-1004", "Vikram Singh", "+91-XXXXX-22334", "Biryani Corner", "Hyderabadi Biryani, Raita", 320_000_000, "refunded", datetime(2026, 12, 20, 13, 15, tzinfo=timezone.utc), now, "RFD-EXISTING"),
            OrderRecord("ORD-1005", "Kavya Reddy", "+91-XXXXX-22233", "Idli House", "Idli Sambar, Vada", 140_000_000, "undelivered", None),
            OrderRecord("ORD-1006", "Arjun Nair", "+91-XXXXX-55443", "South Street", "Dosa, Upma, Tea", 210_000_000, "delivered", datetime(2026, 12, 24, 6, 30, tzinfo=timezone.utc)),
        ]
        return cls(orders={r.order_id: r for r in rows})

    def get_order(self, order_id: str) -> OrderRecord | None:
        return self.orders.get(order_id.upper())

    def list_orders(self) -> list[OrderRecord]:
        return list(self.orders.values())

    def issue_refund(self, order_id: str) -> str:
        key = order_id.upper()
        order = self.orders[key]
        if order.refund_ref:
            return order.refund_ref
        ref = f"RFD-{uuid.uuid4().hex[:8].upper()}"
        order.status = "refunded"
        order.refunded_at = datetime.now(timezone.utc)
        order.refund_ref = ref
        return ref


class PgOrderRepository:
    """Durable Postgres order repository using atomic idempotent refund updates."""

    def __init__(self, database_url: str) -> None:
        import psycopg  # imported lazily so unit tests never require libpq

        self._psycopg = psycopg
        self._database_url = database_url

    def _row_to_record(self, row: tuple) -> OrderRecord:
        return OrderRecord(
            order_id=str(row[0]),
            customer_name=str(row[1]),
            phone_masked=str(row[2] or ""),
            restaurant=str(row[3]),
            items=str(row[4]),
            amount_micro_inr=int(row[5]),
            status=str(row[6]),
            delivered_at=row[7],
            refunded_at=row[8],
            refund_ref=row[9],
        )

    def get_order(self, order_id: str) -> OrderRecord | None:
        with self._psycopg.connect(self._database_url) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT order_id, customer_name, customer_phone, restaurant, items,
                              amount_micro_inr, status, delivered_at, refunded_at, refund_ref
                       FROM orders WHERE order_id = %s LIMIT 1""",
                    (order_id.upper(),),
                )
                row = cur.fetchone()
                return self._row_to_record(row) if row else None

    def list_orders(self) -> list[OrderRecord]:
        with self._psycopg.connect(self._database_url) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT order_id, customer_name, customer_phone, restaurant, items,
                              amount_micro_inr, status, delivered_at, refunded_at, refund_ref
                       FROM orders ORDER BY order_id ASC"""
                )
                return [self._row_to_record(r) for r in cur.fetchall()]

    def issue_refund(self, order_id: str) -> str | None:
        candidate = f"RFD-{uuid.uuid4().hex[:8].upper()}"
        with self._psycopg.connect(self._database_url) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """UPDATE orders
                       SET status = 'refunded', refunded_at = NOW(), refund_ref = %s
                       WHERE order_id = %s
                         AND refund_ref IS NULL
                         AND status = 'delivered'
                         AND amount_micro_inr <= %s
                       RETURNING refund_ref""",
                    (candidate, order_id.upper(), HIGH_VALUE_THRESHOLD_MICRO_INR),
                )
                updated = cur.fetchone()
                if updated:
                    conn.commit()
                    return str(updated[0])
                cur.execute("SELECT refund_ref FROM orders WHERE order_id = %s LIMIT 1", (order_id.upper(),))
                existing = cur.fetchone()
                conn.commit()
                return str(existing[0]) if existing and existing[0] else None
