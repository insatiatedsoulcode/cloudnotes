import http from 'k6/http';
import { check } from 'k6';

// ── SPIKE TEST ──────────────────────────────────────────────────────────────
// A sudden burst from a calm baseline to a large load, then back down. Tests two
// things a steady stress test can't: (1) does the API survive the shock, and
// (2) does it RECOVER (latency/errors return to baseline) after the spike drops.
//
//   K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
//   K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM=true \
//   k6 run -o experimental-prometheus-rw notes_spike.js
const BASE = __ENV.BASE_URL || 'http://localhost:8001';

export const options = {
  scenarios: {
    spike: {
      executor: 'ramping-vus',
      startVUs: 20,
      stages: [
        { duration: '15s', target: 20 },   // calm baseline
        { duration: '10s', target: 500 },  // ← sudden spike
        { duration: '30s', target: 500 },  // hold at peak
        { duration: '10s', target: 20 },   // ← drop back
        { duration: '40s', target: 20 },   // recovery window (watch it settle)
        { duration: '10s', target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed:   ['rate<0.05'],
    http_req_duration: ['p(95)<1000'],
  },
};

export function setup() {
  const email = `spike_${Date.now()}@example.com`;
  const password = 'LoadTest123!';
  http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email, password }), {
    headers: { 'Content-Type': 'application/json' },
  });
  const res = http.post(`${BASE}/api/v1/auth/login`, { username: email, password });
  return { token: res.json('access_token') };
}

export default function (data) {
  const h = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.token}` } };
  const create = http.post(`${BASE}/api/v1/notes/`, JSON.stringify({ title: `spk-${__VU}-${__ITER}`, content: 'spike' }), h);
  check(create, { 'note created (201)': (r) => r.status === 201 });
  const list = http.get(`${BASE}/api/v1/notes/`, h);
  check(list, { 'list ok (200)': (r) => r.status === 200 });
}
