import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

// ── Config ─────────────────────────────────────────────────────────────
// Override at runtime:  k6 run -e BASE_URL=http://localhost:8001 notes_load.js
const BASE = __ENV.BASE_URL || 'http://localhost:8001';

// Custom metric so we can see login latency separately from note ops.
const loginTrend = new Trend('login_duration', true);

// ── Load profile ───────────────────────────────────────────────────────
export const options = {
  stages: [
    { duration: '30s', target: 10 },  // ramp up to 10 virtual users
    { duration: '1m',  target: 10 },  // hold at 10
    { duration: '20s', target: 0 },   // ramp down
  ],
  thresholds: {
    http_req_failed:   ['rate<0.01'],   // <1% of requests may fail
    http_req_duration: ['p(95)<500'],   // 95% of requests under 500ms
  },
};

// ── Per-VU setup: each virtual user registers + logs in once ──────────
// setup() runs ONCE before the test and shares its return with all VUs.
export function setup() {
  // Create one shared user for the whole test run.
  const email = `loadtest_${Date.now()}@example.com`;
  const password = 'LoadTest123!';

  http.post(`${BASE}/api/v1/auth/register`, JSON.stringify({ email, password }), {
    headers: { 'Content-Type': 'application/json' },
  });

  // Login is OAuth2 form-encoded (username = email), NOT JSON.
  const res = http.post(`${BASE}/api/v1/auth/login`, { username: email, password });
  const token = res.json('access_token');

  check(res, { 'login succeeded': () => !!token });
  return { token };
}

// ── Main VU loop ───────────────────────────────────────────────────────
export default function (data) {
  const authHeaders = {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data.token}`,
    },
  };

  // Create a note
  const create = http.post(
    `${BASE}/api/v1/notes/`,
    JSON.stringify({ title: `note-${__VU}-${__ITER}`, content: 'load test body' }),
    authHeaders,
  );
  check(create, { 'note created (201)': (r) => r.status === 201 });

  // List notes
  const list = http.get(`${BASE}/api/v1/notes/`, authHeaders);
  check(list, { 'list ok (200)': (r) => r.status === 200 });

  sleep(1); // simulate think-time between user actions
}
