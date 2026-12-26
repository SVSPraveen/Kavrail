-- 001_init.sql — Idempotent initial schema for Kavrail / Tomato AI Platform
-- All money is stored as integer micro_inr (1 INR = 1_000_000 micro_inr).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS teams (
    team_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    budget_micro_inr BIGINT NOT NULL DEFAULT 0,
    spent_micro_inr BIGINT NOT NULL DEFAULT 0,
    token_budget BIGINT CHECK (token_budget IS NULL OR token_budget >= 0),
    tokens_used BIGINT NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
    rpm BIGINT NOT NULL DEFAULT 0,
    blocked_topics TEXT[] NOT NULL DEFAULT '{}',
    route_policy TEXT NOT NULL DEFAULT 'cheapest' CHECK (route_policy IN ('cheapest', 'fastest', 'best_quality')),
    config_version INT NOT NULL DEFAULT 1,
    shadow_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    shadow_provider TEXT,
    shadow_sample_rate NUMERIC(4,3) NOT NULL DEFAULT 0,
    pii_mode TEXT NOT NULL DEFAULT 'redact',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_keys (
    kid TEXT PRIMARY KEY,
    key_hmac TEXT NOT NULL,
    team_id TEXT NOT NULL REFERENCES teams(team_id),
    label TEXT,
    rpm_limit INT,
    revoked_at TIMESTAMPTZ,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS spend_ledger (
    request_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(team_id),
    cost_micro_inr BIGINT NOT NULL,
    tokens_used BIGINT NOT NULL DEFAULT 0,
    is_shadow BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS semantic_cache (
    cache_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(team_id),
    cache_scope_hash TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT,
    response_json JSONB NOT NULL,
    embedding vector(384),
    hits BIGINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Btree index on (team_id, cache_scope_hash, expires_at). Intentionally NO
-- HNSW index on embedding per L-014 (exact cosine scan is sufficient at
-- hackathon scale and keeps cold boot fast / memory bounded).
CREATE INDEX IF NOT EXISTS idx_semantic_cache_scope
    ON semantic_cache (team_id, cache_scope_hash, expires_at);

CREATE TABLE IF NOT EXISTS prompts (
    prompt_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(team_id),
    name TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prompt_versions (
    prompt_version_id TEXT PRIMARY KEY,
    prompt_id TEXT NOT NULL REFERENCES prompts(prompt_id),
    version INTEGER NOT NULL,
    template TEXT NOT NULL,
    variables TEXT[] NOT NULL DEFAULT '{}',
    is_live BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (prompt_id, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_versions_live
    ON prompt_versions (prompt_id) WHERE is_live = TRUE;

CREATE TABLE IF NOT EXISTS eval_datasets (
    dataset_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(team_id),
    name TEXT NOT NULL,
    description TEXT,
    cases_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS eval_runs (
    eval_run_id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(team_id),
    dataset_id TEXT NOT NULL REFERENCES eval_datasets(dataset_id),
    prompt_id TEXT REFERENCES prompts(prompt_id),
    prompt_version_id TEXT REFERENCES prompt_versions(prompt_version_id),
    model TEXT NOT NULL,
    v_from INT,
    v_to INT,
    models_json JSONB,
    summary_json JSONB,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_api_keys_team ON api_keys (team_id);
CREATE INDEX IF NOT EXISTS idx_eval_runs_team ON eval_runs (team_id, created_at DESC);

CREATE TABLE IF NOT EXISTS eval_results (
    eval_result_id TEXT PRIMARY KEY,
    eval_run_id TEXT NOT NULL REFERENCES eval_runs(eval_run_id),
    dataset_row_id TEXT NOT NULL,
    model TEXT NOT NULL,
    output_json JSONB,
    latency_ms BIGINT,
    cost_micro_inr BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS traces (
    event_id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL,
    parent_trace_id TEXT,
    request_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    route_policy TEXT NOT NULL,
    requested_model TEXT NOT NULL,
    resolved_model TEXT NOT NULL,
    provider TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    prompt_tokens BIGINT NOT NULL DEFAULT 0,
    completion_tokens BIGINT NOT NULL DEFAULT 0,
    cost_micro_inr BIGINT NOT NULL DEFAULT 0,
    total_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
    gateway_overhead_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
    cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
    fallback_chain TEXT[] NOT NULL DEFAULT '{}',
    chaos_injected BOOLEAN NOT NULL DEFAULT FALSE,
    pii_redacted_count INTEGER NOT NULL DEFAULT 0,
    prompt_version TEXT,
    is_shadow BOOLEAN NOT NULL DEFAULT FALSE,
    error_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_traces_team_created
    ON traces (team_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_traces_trace_id
    ON traces (trace_id);

CREATE TABLE IF NOT EXISTS orders (
    order_id TEXT PRIMARY KEY,
    customer_name TEXT NOT NULL,
    customer_phone TEXT,
    restaurant TEXT NOT NULL,
    items TEXT NOT NULL,
    amount_micro_inr BIGINT NOT NULL,
    status TEXT NOT NULL,
    delivered_at TIMESTAMPTZ,
    refunded_at TIMESTAMPTZ,
    refund_ref TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_ref TEXT UNIQUE;

-- Seed 6 realistic Indian food-delivery orders (idempotent).
-- ORD-1001: eligible refund (delivered, within window)
-- ORD-1002: >₹2,000 escalation (2450000000 micro_inr = ₹2,450)
-- ORD-1003: expired refund window
-- ORD-1004: already refunded
-- ORD-1005: undelivered
-- ORD-1006: normal delivered
INSERT INTO orders (
    order_id, customer_name, customer_phone, restaurant, items,
    amount_micro_inr, status, delivered_at, refunded_at, refund_ref
) VALUES
    ('ORD-1001', 'Asha Rao', '+91-XXXXX-43210', 'Chennai Express', 'Masala Dosa, Filter Coffee',
     280000000, 'delivered', '2026-12-20 19:15:00+05:30', NULL, NULL),
    ('ORD-1002', 'Rahul Mehta', '+91-XXXXX-56789', 'Punjabi Grill', 'Butter Chicken, Naan',
     2450000000, 'delivered', '2026-12-18 20:30:00+05:30', NULL, NULL),
    ('ORD-1003', 'Sneha Iyer', '+91-XXXXX-76655', 'Coastal Curry', 'Fish Curry, Rice',
     195000000, 'expired', '2026-12-10 13:00:00+05:30', NULL, NULL),
    ('ORD-1004', 'Vikram Singh', '+91-XXXXX-22334', 'Biryani Corner', 'Hyderabadi Biryani, Raita',
     320000000, 'refunded', '2026-12-15 18:45:00+05:30', '2026-12-16 10:00:00+05:30', 'RFD-EXISTING'),
    ('ORD-1005', 'Kavya Reddy', '+91-XXXXX-22233', 'Idli House', 'Idli Sambar, Vada',
     140000000, 'undelivered', NULL, NULL, NULL),
    ('ORD-1006', 'Arjun Nair', '+91-XXXXX-55443', 'South Street', 'Dosa, Upma, Tea',
     210000000, 'delivered', '2026-12-21 12:00:00+05:30', NULL, NULL)
ON CONFLICT (order_id) DO NOTHING;

UPDATE orders SET refund_ref = 'RFD-EXISTING' WHERE order_id = 'ORD-1004' AND refund_ref IS NULL;

-- Idempotent upgrade columns for existing Postgres volumes (zero DROP TABLE).
ALTER TABLE teams ADD COLUMN IF NOT EXISTS token_budget BIGINT CHECK (token_budget IS NULL OR token_budget >= 0);
ALTER TABLE teams ADD COLUMN IF NOT EXISTS tokens_used BIGINT NOT NULL DEFAULT 0 CHECK (tokens_used >= 0);
ALTER TABLE spend_ledger ADD COLUMN IF NOT EXISTS tokens_used BIGINT NOT NULL DEFAULT 0;