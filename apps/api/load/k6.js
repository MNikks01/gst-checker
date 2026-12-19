// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=gst_... apps/api/load/k6.js   (after load/seed.sql, on a scratch database)
// Raise RATE_LIMIT_PER_MINUTE and CHECK_RATE_LIMIT_PER_MINUTE first: every request comes from one address and one key.
// Reviewers reading the queue, checks and rules, while new answers come in and the worker checks them without a model.
import http from "k6/http";
import { check, sleep } from "k6";
import { Trend } from "k6/metrics";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const tagged = (name) => ({
  headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" },
  tags: { name },
});
const finished = new Trend("check_finished", true);
const QUERIES = ["e-invoice turnover", "input tax credit on cars", "GSTR-3B due date", "cement", "composition scheme limit"];
const ANSWER = [
  "Cement attracts 28% GST.",
  "E-invoicing is mandatory for businesses with turnover above ₹10 crore.",
  "Interest on late GST is 18% a year.",
  "GSTR-3B must be filed by the 20th of the next month.",
  "ITC is available on a car bought for a director.",
].join(" ");

export const options = {
  scenarios: {
    reviewers: {
      executor: "ramping-vus",
      exec: "reviewer",
      stages: [
        { duration: "10s", target: 20 },
        { duration: "30s", target: 20 },
        { duration: "5s", target: 0 },
      ],
    },
    answers: { executor: "constant-arrival-rate", exec: "answer", rate: 5, timeUnit: "1s", duration: "40s", preAllocatedVUs: 20 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:queue}": ["p(95)<300"],
    "http_req_duration{name:checks}": ["p(95)<300"],
    "http_req_duration{name:check}": ["p(95)<200"],
    "http_req_duration{name:rules}": ["p(95)<200"],
    "http_req_duration{name:create}": ["p(95)<200"],
    check_finished: ["p(95)<3000"],
    checks: ["rate>0.99"],
  },
};

const ok = (name) => ({ [`${name} 200`]: (r) => r.status === 200 });
export function reviewer() {
  const page = Math.floor(Math.random() * 100) * 10;
  const queue = http.get(`${BASE}/v1/queue?limit=10&offset=${page}`, tagged("queue"));
  check(queue, ok("queue"));
  check(http.get(`${BASE}/v1/checks/${queue.json("claims.0.checkId")}`, tagged("check")), ok("check"));
  check(http.get(`${BASE}/v1/checks?limit=10&offset=${page}`, tagged("checks")), ok("checks"));
  check(http.get(`${BASE}/v1/rules?q=${encodeURIComponent(QUERIES[page % QUERIES.length])}`, tagged("rules")), ok("rules"));
  sleep(1);
}

export function answer() {
  const start = Date.now();
  const res = http.post(`${BASE}/v1/checks`, JSON.stringify({ answer: ANSWER, asOf: "2026-12-01" }), tagged("create"));
  check(res, { "create 202": (r) => r.status === 202 });
  for (let i = 0; i < 50; i++) {
    sleep(0.2);
    if (http.get(`${BASE}/v1/checks/${res.json("id")}`, tagged("check")).json("status") === "done") break;
  }
  finished.add(Date.now() - start);
}
