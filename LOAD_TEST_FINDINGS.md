# CloudNotes — Load Test Findings

Load testing with **k6 → Prometheus (remote-write) → Grafana**.
Target: FastAPI backend behind Postgres, run locally via Docker Compose.
Host: 10 logical CPUs. Test script: register → login → loop(create note + list notes).

> **Note:** the tuning numbers below were gathered against an earlier snapshot of
> the app. The k6 scripts in `loadtest/` target the current API — **`/api/v1/`** on
> **host port 8001** (the backend's compose mapping). Override with `-e BASE_URL=...`.

---

## 1. Tuning journey — 300-VU stress test

The same ramping profile (`0→50→150→300 VUs`, ~2m10s) was run after each change.

| # | Change | Throughput | Total reqs | Failed | p95 | Max latency |
|---|--------|-----------|-----------|--------|-----|-------------|
| 1 | Baseline (pool 5+10, 1 worker, `echo=True`) | 39 req/s | 6,291 | **3.89%** | 584 ms | 60 s (timeouts) |
| 2 | Pool → 20+40 (60 conns) | 62 req/s | 9,936 | 2.61% | 974 ms | 60 s (timeouts) |
| 3 | **4 uvicorn workers + pool 12+8/worker + `echo=False`** | **198 req/s** | **26,090** | **0.00%** | 667 ms | **2.24 s** |

### Root cause found in run #1/#2
```
sqlalchemy.exc.TimeoutError: QueuePool limit of size 5 overflow 10 reached,
connection timed out, timeout 30.00
```
Default SQLAlchemy pool = **15 connections**. Under 300 VUs, requests queued for a
DB connection, waited the full timeout, then failed → the 60-second maxes.

### What each fix did
- **Bigger pool** → +58% throughput, but a single Python process (GIL) became the ceiling; latency actually rose because more requests now competed inside one worker.
- **4 workers** → broke the single-process ceiling: throughput 5×'d (39 → 198 req/s), **zero failures**, worst-case latency dropped from 60s to 2.2s.
- **`echo=False`** → removed per-statement SQL logging overhead (significant under load).
- **Per-worker pool sizing**: pool is per process. 4 workers × 20 = 80 total conns, kept under Postgres' default `max_connections = 100`.

**Comfortable ceiling on this hardware: ~250 VUs** keeps p95 < 500ms. At 300 VUs the
app is stable and error-free but runs hot (p95 ~667ms).

---

## 2. Sustained load test (partial 1,000,000-request run)

Config: tuned build (4 workers, pool 20/worker), 300 VUs, `shared-iterations`.
Stopped early at ~17% for time. Metrics from Prometheus:

| Metric | Value |
|--------|-------|
| Requests completed | **172,050** (~84k iterations) |
| Failed requests | **0** |
| Peak throughput | **290 req/s** |
| Backend memory | steady ~375 MB (no leak) |
| Notes in table at stop | 83,996 |
| **p95 latency (whole run)** | **~10.1 s** ⚠️ |
| **p99 latency (whole run)** | **~13.5 s** ⚠️ |

### ⚠️ Key finding — latency degrades badly as the table grows
The 2-minute stress test showed p95 = 667ms. The *sustained* run degraded to
**p95 ~10s** as the notes table grew from 0 → 84k rows. Not a memory leak (RAM flat),
not connection starvation (0 failures) — it's the **list query**:

```sql
SELECT * FROM notes ORDER BY created_at DESC LIMIT 100;   -- no index on created_at
```

`EXPLAIN ANALYZE` at 84k rows:
```
Limit → Gather Merge → Sort (Sort Key: created_at DESC)   -- full sort, every call
```
Only index on the table is `notes_pkey`. Every list call sorts the entire (growing)
table; under 300 concurrent VUs each call holds its connection longer, so latency
compounds. **This is the classic "fast in a 2-min demo, dies under sustained
production load" trap.**

**Recommended fix:** add an index to support the list query, e.g.
```sql
CREATE INDEX ix_notes_created_at ON notes (created_at DESC);
```
(and consider keyset/cursor pagination instead of `OFFSET` for deep pages).

---

## 3. Incidental findings

- **Undocumented schema.** The DB has `note_shares`, `share_links`, and `attachments`
  tables (a sharing + attachments feature) not mentioned in the README's structure
  section. Docs are behind the code.
- **`/api/auth/login` is form-encoded** (OAuth2 password flow), not JSON — easy to get
  wrong in load scripts. The k6 scripts handle it.
- Sporadic `EOF` / connection-reset warnings appeared at sustained 300 VUs — worth
  watching if pushing higher.

---

## 4. Failure-injection scenario (chaos test)

To exercise the dashboards/alerts against a realistic error rate, a deliberate
**chaos switch** was added to `get_current_user` (`backend/app/dependencies.py`):
when `CHAOS_FAILURE_RATE` is set, that fraction of authenticated requests returns
**503**. It defaults to `0` (disabled); `docker-compose.yml` sets it to `0.4`.

Result — smoke (20 VUs, 30s):

| Metric | Value |
|--------|-------|
| Target failure rate | 40% |
| **Measured `http_req_failed`** | **39.4%** (458 / 1,162) |
| Checks succeeded | 60.6% |
| `login` | ✓ (auth path bypasses chaos) |
| `note created` / `list` | ✗ ~40% (both go through `get_current_user`) |

Result — fuller run (300 VUs, 100,002 requests, ~7.5 min):

| Metric | Value |
|--------|-------|
| **Measured `http_req_failed`** | **40.53%** (40,532 / 100,002) |
| Throughput | 220 req/s |
| `note created` | 59% pass / 20,313 failed |
| `list ok` | 59% pass / 20,219 failed |
| p95 latency | 3.07 s |

Failures are uniform (~40%) across both create and list, confirming the chaos gate
fires evenly. Note p95 was elevated (3.07s) because the notes table had grown to
~114k rows — the unindexed-list-query degradation from §2 compounding again, even on
the *successful* requests (avg 1.78s).

**To disable:** set `CHAOS_FAILURE_RATE: "0"` in `docker-compose.yml` (or remove the
env var) and rebuild the backend. The code is a no-op when the rate is 0.

---

## 5. Dashboard bug caught by the failure test

The failure run exposed a bug in the Grafana dashboard itself: the **"Failed
Requests" panel showed "No data"** despite k6 reporting 40% failures.

**Cause:** the panel queried `k6_http_req_failed_total`, which does not exist.
k6's `http_req_failed` is a **Rate** metric, exported by the Prometheus
remote-write output as `k6_http_req_failed_rate` (per-request 0/1 series split by
`status`, `expected_response`, `url`, …) — not a counter with a `_total` suffix.

**Fix:** the panel now derives the true, volume-weighted failure rate from the
request counter (renamed to "Failed Request Rate", unit %):
```promql
sum(k6_http_reqs_total{expected_response="false"}) / sum(k6_http_reqs_total) * 100
```
This matched k6's own number exactly (40.5%). Lesson: **validate dashboard panels
against a known non-zero signal** — a panel that reads "0 / No data" during a clean
run can be hiding a broken query, not a healthy system.

---

## 6. Spike & breakpoint tests

Run on the tuned build (4 workers, pool 20/worker), chaos off, notes table reset
to 0 rows first so results reflect concurrency capacity, not table-growth.

### Spike test (`loadtest/notes_spike.js`)
Sudden burst 20 → **500 VUs** in 10s, hold 30s, drop back to 20, watch recovery.

| Metric | Value | Verdict |
|--------|-------|---------|
| Total requests | 27,006 | |
| Failure rate | **2.08%** | ✅ survived (< 5%) |
| Peak throughput | 329 req/s | |
| p95 during the shock | ~30 s | ⚠️ severe momentary latency |

**Takeaway:** the app *survives* a 25× burst without crashing, but latency spikes
hard at the instant of the shock before settling. In production this argues for
autoscaling / a warm buffer of capacity, or rate limiting to smooth bursts.

### Breakpoint test (`loadtest/notes_breakpoint.js`)
`ramping-arrival-rate` drives offered load from 50 → 800 iters/s; `abortOnFail`
stops the moment p95 > 2s or failures > 5% (sustained 10s).

| Metric | Value |
|--------|-------|
| **Break point** | **~330 iters/s target (~650 req/s offered), aborted at 1m30s** |
| Trigger | `p(95)<2000` crossed (hit 9.68s) |
| Failure rate at break | 3.71% (still low) |
| p95 of *successful* requests | 1.07s |
| Dropped iterations | 9,513 (app couldn't accept the offered rate) |

**Takeaway — the app breaks by getting SLOW, not by erroring.** Under overload it
queues requests (worst case 45s) instead of rejecting them fast. Only ~3.7% errored
even at the breaking point. This is a load-shedding gap: add **request timeouts and
rate limiting / a concurrency cap** so the service fails fast under overload rather
than accumulating requests users have already abandoned.

---

## 7. Fix applied — index on `notes.created_at`

The list-query degradation from §2 is now fixed. Added `index=True` to
`created_at` in the `Note` model and an **Alembic migration**
(`b7d3e9f1a2c4_index_notes_created_at`) that creates `ix_notes_created_at`. The
migration runs at startup, so existing environments get the index automatically.

Verified with `EXPLAIN ANALYZE` on 100k rows:

| | Plan | Exec time |
|--|------|-----------|
| Before | Parallel Seq Scan + top-N Sort | **32.97 ms** |
| After  | Index Scan Backward using `ix_notes_created_at` | **0.62 ms** |

~53× faster, and the plan cost is now **bounded by `LIMIT`** — it no longer scales
with table size, so the sustained-load p95 creep is eliminated at the source.

> Applied via Alembic (`alembic upgrade head`, run automatically at startup).
> Still open (from §6): request timeouts / load shedding for overload behaviour.

---

## 8. ⚠️ Rate limiting vs. load generation

Smoke-testing the scripts against the current app surfaced an important
interaction: the app enforces **rate limits** (F-02) that block synthetic load
from a single host:

| Limit | Effect on load tests |
|-------|----------------------|
| writes 30/min **per user** | shared-user script → 30× 201 then 429 (~40% failures) |
| register ~3/min **per IP** | can't register a fresh user per VU (429 after ~3) |
| login 5/min **per IP** | even pre-seeded users can't all log in from one host |

Confirmed: 40 rapid single-user creates → **30× 201, 10× 429**; 8 rapid registers
→ **2× 201, 6× 429**.

**This is the rate limiter working as designed — not a bug.** But it means the k6
scripts here cannot generate meaningful load unmodified. Standard practice for
capacity testing is to **bypass rate limits in a dedicated load-test
configuration** (you're measuring the app, not the limiter).

**Implemented:** a `RATE_LIMIT_ENABLED` setting (default `True`) wired into the
slowapi `Limiter(enabled=...)`. Compose reads it from the environment, so:

```bash
# Rate limiting ON (normal dev)   → default
docker compose up -d
# Rate limiting OFF (load testing) → override
RATE_LIMIT_ENABLED=false docker compose up -d --build backend
```

Smoke test with the bypass (10 VUs, 20s, `/api/v1`, port 8001):

| Metric | Value |
|--------|-------|
| Checks succeeded | **100%** (371/371) |
| `http_req_failed` | **0.00%** |
| p95 latency | 127 ms |

Confirmed end-to-end: auth flow, `/api/v1` routing, the `created_at` index, and
real load generation all work against the current app.

---

## 9. Environment / how to reproduce

```bash
docker compose up -d
cd loadtest
K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM=true \
k6 run -o experimental-prometheus-rw <script>.js
# Dashboards: http://localhost:3002 (admin/admin) → k6 → "k6 Load Test — CloudNotes"
```
Scripts: `loadtest/notes_load.js` (ramping), `loadtest/notes_million.js` (sustained),
`loadtest/notes_spike.js` (spike), `loadtest/notes_breakpoint.js` (breakpoint).
