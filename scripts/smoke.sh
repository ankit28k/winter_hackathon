#!/usr/bin/env bash
# End-to-end smoke test against a running deployment (or http://localhost:5173 for local dev).
# Usage: ./scripts/smoke.sh https://dxxxx.cloudfront.net
set -euo pipefail
BASE="${1:?usage: smoke.sh <app-url>}"
API="$BASE/api"
pass() { echo "  ✓ $1"; }
fail() { echo "  ✗ $1"; exit 1; }
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

curl -fsS "$BASE/" | grep -q '<div id="root">' && pass "web app served" || fail "web app not served"
[[ "$(curl -fsS "$API/health" | json 'd["ok"]')" == "True" ]] && pass "API health" || fail "API health"
curl -fsS "$API/health" | json '"  ✓ features: voice=%s bedrock=%s demo=%s" % (d["features"]["voice"], d["features"]["bedrock"], d["features"]["demo"])'
N=$(curl -fsS "$API/shelters" | json 'len(d["shelters"])'); [[ "$N" -gt 0 ]] && pass "shelters loaded ($N)" || fail "no shelters"
SRC=$(curl -fsS "$API/weather" | json 'd["source"]')
[[ "$SRC" == "fallback" ]] && echo "  ! weather source is fallback: Open-Meteo unreachable from Lambda (check logs)" || pass "weather source: $SRC"
PARSER=$(curl -fsS -X POST "$API/intake/parse" -H 'content-type: application/json' -d '{"text":"Ek buzurg aadmi Kashmere Gate ke paas, kambal nahi hai"}' \
  | json '"%s%s" % (d["parser"], (" (fallback: " + d["fallbackReason"] + ")") if d.get("fallbackReason") else "")')
[[ "$PARSER" == bedrock* ]] && pass "intake parsed by Bedrock" || echo "  ! intake parsed by: $PARSER (Bedrock not answering; see DEPLOYMENT.md §0.6)"
OPEN=$(curl -fsS "$API/requests?status=open" | json 'len(d["requests"])'); pass "open requests: $OPEN"
PLAN=$(curl -fsS -X POST "$API/allocations/plan" -H 'content-type: application/json' -d '{}')
echo "$PLAN" | json '"  ✓ optimiser served %d (critical %d/%d) vs greedy %d (critical %d/%d) in %.1f ms" % (d["optimal"]["metrics"]["served"], d["optimal"]["metrics"]["servedCritical"], d["optimal"]["metrics"]["criticalTotal"], d["greedy"]["metrics"]["served"], d["greedy"]["metrics"]["servedCritical"], d["greedy"]["metrics"]["criticalTotal"], d["optimal"]["metrics"]["computeMs"])'

echo "  … race: 40 parallel holds on a 5-bed sandbox shelter"
RACE=$(curl -fsS -X POST "$API/demo/race" -H 'content-type: application/json' -d '{"beds":5}' | json 'd["shelterId"]')
codes=$(for i in $(seq 1 40); do curl -s -o /dev/null -w '%{http_code}\n' -X POST "$API/shelters/$RACE/holds" \
  -H 'content-type: application/json' -d "{\"category\":\"men\",\"requestId\":\"smoke-$i\",\"idempotencyKey\":\"smoke-$RACE-$i\"}" & done; wait)
WON=$(echo "$codes" | grep -c '^201$' || true); LOST=$(echo "$codes" | grep -c '^409$' || true)
AVAIL=$(curl -fsS "$API/shelters/$RACE" | json 'd["available"]["men"]')
curl -fsS -X DELETE "$API/demo/race/$RACE" >/dev/null
[[ "$WON" == "5" && "$AVAIL" == "0" ]] && pass "exactly 5 won, $LOST rejected, available=0" || fail "race: won=$WON lost=$LOST available=$AVAIL"
echo "Smoke test passed."
