#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow: check an answer, find the rule behind
# each verdict, review the claim that is left, and delete the check again.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/checks")" = 401 ] || fail "checks were served without a key"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" -d "$2" "${@:3}"; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  id_of() { grep -o '"id":[0-9]*' | head -1 | grep -o '[0-9]*'; }
  get '/v1/rules?q=e-invoice&asOf=2023-01-10' | grep -q '₹10 crore' || fail "the rule of 10 January 2023 was not found"

  # A fixed date, so the result does not change when the law does.
  BODY='{"answer":"Cement attracts 28% GST. Interest on late GST is 18% a year. Exports of software are zero-rated.","asOf":"2026-12-01"}'
  RETRY="smoke-$RANDOM$RANDOM"
  ID=$(post /v1/checks "$BODY" -H "idempotency-key: $RETRY" | id_of) || fail "create a check"
  [ "$(post /v1/checks "$BODY" -H "idempotency-key: $RETRY" | id_of)" = "$ID" ] || fail "a retry made a second check"
  for _ in $(seq 1 60); do CHECK=$(get "/v1/checks/$ID"); echo "$CHECK" | grep -q '"status":"done"' && break; sleep 1; done
  echo "$CHECK" | grep -q '"text":"Cement attracts 28% GST[^}]*"verdict":"contradicted","madeBy":"figures"[^}]*Cement is taxed at 18% GST' || fail "outdated rate not caught: $CHECK"
  echo "$CHECK" | grep -q '"verdict":"supported","madeBy":"figures"' || fail "right interest rate not confirmed: $CHECK"

  CLAIM=$(echo "$CHECK" | grep -o '"id":[0-9]*,"checkId":[0-9]*' | tail -1 | id_of)
  [ "$(status -X POST "$BASE/v1/claims/$CLAIM/reviews" "${AUTH[@]}" -d '{"reviewer":"Smoke test","verdict":"supported"}')" = 400 ] || fail "a decision without a rule was taken"
  post "/v1/claims/$CLAIM/reviews" '{"reviewer":"Smoke test","verdict":"not_supported"}' >/dev/null || fail "record a decision"
  get '/v1/queue?state=reviewed' | grep -q "\"id\":$CLAIM," || fail "the decision is not in the reviewed list"
  [ "$(status -X DELETE "$BASE/v1/checks/$ID" "${AUTH[@]}")" = 204 ] || fail "delete the check"
  [ "$(status "$BASE/v1/checks/$ID" "${AUTH[@]}")" = 404 ] || fail "a deleted check is still there"
fi
echo "smoke ok: $BASE"
