import http from 'k6/http';
import { check } from 'k6';

// ── BREAKPOINT TEST ─────────────────────────────────────────────────────────
// Ramps THROUGHPUT (requests/sec), not VU count, steadily upward until the app
// breaks. `ramping-arrival-rate` holds a target rate regardless of server speed,
// and abortOnFail stops the run the instant thresholds are crossed — so the last
// healthy rate before the abort is the app's real capacity ceiling.
//
//   K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
//   K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM=true \
//   k6 run -o experimental-prometheus-rw notes_breakpoint.js
const BASE = __ENV.BASE_URL || 'http://localhost:8001';

export const options = {
  scenarios: {
    breakpoint: {
      executor: 'ramping-arrival-rate',
      timeUnit: '1s',
      startRate: 50,            // iterations/sec (each = 2 requests)
      preAllocatedVUs: 100,
      maxVUs: 1500,             // enough headroom to keep hitting target rate
      stages: [
        { duration: '4m', target: 800 },   // 50 → 800 iters/s (100 → 1600 req/s)
      ],
    },
  },
  thresholds: {
    // Abort as soon as the app degrades. delayAbortEval avoids aborting on a
    // momentary blip; it must stay bad for 10s.
    http_req_failed:   [{ threshold: 'rate<0.05',      abortOnFail: true, delayAbortEval: '10s' }],
    http_req_duration: [{ threshold: 'p(95)<2000',     abortOnFail: true, delayAbortEval: '10s' }],
  },
};

export function setup() {
  const email = `bp_${Date.now()}@example.com`;
  const password = 'LoadTest123!';
  http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email, password }), {
    headers: { 'Content-Type': 'application/json' },
  });
  const res = http.post(`${BASE}/api/v1/auth/login`, { username: email, password });
  return { token: res.json('access_token') };
}

export default function (data) {
  const h = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.token}` } };
  const create = http.post(`${BASE}/api/v1/notes/`, JSON.stringify({ title: `bp-${__VU}-${__ITER}`, content: 'bp' }), h);
  check(create, { 'note created (201)': (r) => r.status === 201 });
  const list = http.get(`${BASE}/api/v1/notes/`, h);
  check(list, { 'list ok (200)': (r) => r.status === 200 });
}
