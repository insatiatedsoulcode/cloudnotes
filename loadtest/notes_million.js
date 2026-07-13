import http from 'k6/http';
import { check } from 'k6';

// ── Sustained 1,000,000-request stress test ────────────────────────────────
// Each iteration performs 2 HTTP requests (create note + list notes), so
// 500,000 iterations ≈ 1,000,000 requests (+2 from setup: register + login).
//
// Run (streams metrics to Prometheus for the Grafana dashboard):
//   K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
//   K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM=true \
//   k6 run -o experimental-prometheus-rw --summary-export=million_summary.json \
//     notes_million.js

const BASE = __ENV.BASE_URL || 'http://localhost:8001';

// VUS and ITERATIONS are overridable via env; defaults give 1,000,000 requests.
//   k6 run -e VUS=300 -e ITERATIONS=50000 ...   → 100,000 requests
const VUS = parseInt(__ENV.VUS || '300', 10);
const ITERATIONS = parseInt(__ENV.ITERATIONS || '500000', 10);

export const options = {
  scenarios: {
    sustained: {
      executor: 'shared-iterations',
      vus: VUS,
      iterations: ITERATIONS,   // × 2 requests/iteration
      maxDuration: '3h',        // ceiling; run ends when iterations complete
    },
  },
  // Reported, not aborting — we want the run to finish so we can study it.
  thresholds: {
    http_req_failed:   ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

export function setup() {
  const email = `million_${Date.now()}@example.com`;
  const password = 'LoadTest123!';
  http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email, password }), {
    headers: { 'Content-Type': 'application/json' },
  });
  const res = http.post(`${BASE}/api/v1/auth/login`, { username: email, password });
  const token = res.json('access_token');
  check(res, { 'login succeeded': () => !!token });
  return { token };
}

export default function (data) {
  const authHeaders = {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.token}`,
    },
  };

  const create = http.post(
    `${BASE}/api/v1/notes/`,
    JSON.stringify({ title: `n-${__VU}-${__ITER}`, content: 'sustained load body' }),
    authHeaders,
  );
  check(create, { 'note created (201)': (r) => r.status === 201 });

  const list = http.get(`${BASE}/api/v1/notes/`, authHeaders);
  check(list, { 'list ok (200)': (r) => r.status === 200 });
  // No sleep: drive maximum sustained throughput.
}
