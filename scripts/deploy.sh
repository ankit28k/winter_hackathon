#!/usr/bin/env bash
# One-command deploy: test → bundle Lambda → sam deploy → build web → upload to S3 → invalidate CloudFront → seed demo → smoke test.
# Usage: ALERT_EMAIL=you@example.com CARETAKER_EMAIL=you+caretaker@example.com ./scripts/deploy.sh   (both optional)
set -euo pipefail
cd "$(dirname "$0")/.."

REGION="${AWS_REGION:-ap-south-1}"
STACK="${STACK_NAME:-alaav-prod}"
# BEDROCK_MODEL_ID: unset = auto-pick (in. then global.); "" = Bedrock off (rules parser only).

command -v aws >/dev/null || { echo "aws CLI v2 is required"; exit 1; }
command -v sam >/dev/null || { echo "AWS SAM CLI is required"; exit 1; }
aws sts get-caller-identity --query Account --output text >/dev/null || { echo "AWS credentials not configured (aws configure / aws sso login)"; exit 1; }

echo "==> Pre-flight checks"
LIMIT=$(aws lambda get-account-settings --region "$REGION" --query 'AccountLimit.ConcurrentExecutions' --output text)
if [[ "$LIMIT" -lt 100 ]]; then
  echo "  ! Lambda concurrency limit in $REGION is $LIMIT. The 50-request double-booking check needs more:"
  echo "    request an increase in Service Quotas > AWS Lambda > Concurrent executions (ask for 1000) and continue."
fi
PROBE_REGION="${BEDROCK_REGION:-$REGION}"
# Pick the first Claude Haiku 4.5 inference profile that answers. The India profile (in.) keeps inference inside
# ap-south-1/ap-south-2, which matters for reports about vulnerable people; global. is the fallback.
# This probe runs with YOUR credentials, which also completes the one-time model subscription for the account,
# so the Lambda role's first call doesn't fail on it.
probe() {
  aws bedrock-runtime converse --region "$PROBE_REGION" --model-id "$1" \
    --messages '[{"role":"user","content":[{"text":"Reply with OK"}]}]' --inference-config '{"maxTokens":5}' \
    >/dev/null 2>/tmp/bedrock-probe.err
}
if [[ -z "${BEDROCK_MODEL_ID+x}" ]]; then
  BEDROCK_MODEL_ID=""
  for candidate in in.anthropic.claude-haiku-4-5-20251001-v1:0 global.anthropic.claude-haiku-4-5-20251001-v1:0; do
    if probe "$candidate"; then BEDROCK_MODEL_ID="$candidate"; echo "  ✓ Bedrock $candidate answers in $PROBE_REGION"; break; fi
    echo "  ! $candidate failed in $PROBE_REGION: $(tail -1 /tmp/bedrock-probe.err)"
  done
  if [[ -z "$BEDROCK_MODEL_ID" ]]; then
    BEDROCK_MODEL_ID="in.anthropic.claude-haiku-4-5-20251001-v1:0"
    echo "    No profile answered. Deploying with $BEDROCK_MODEL_ID anyway: intake will use the rules parser and"
    echo "    show the reason until access works (see docs/DEPLOYMENT.md §0.6). Re-run deploy.sh after fixing it."
  fi
elif [[ -n "$BEDROCK_MODEL_ID" ]]; then
  probe "$BEDROCK_MODEL_ID" && echo "  ✓ Bedrock $BEDROCK_MODEL_ID answers in $PROBE_REGION" \
    || echo "  ! Bedrock probe failed in $PROBE_REGION: $(tail -1 /tmp/bedrock-probe.err)"
fi

echo "==> Installing and testing"
npm ci
npm test

echo "==> Bundling Lambda"
npm run build -w @alaav/api

echo "==> Deploying stack $STACK to $REGION"
OVERRIDES="StageName=prod DemoMode=true HoldTtlSeconds=600 BedrockModelId=${BEDROCK_MODEL_ID}"
if [[ -n "${ALERT_EMAIL:-}" ]]; then OVERRIDES="$OVERRIDES AlertEmail=${ALERT_EMAIL}"; fi
if [[ -n "${CARETAKER_EMAIL:-}" ]]; then OVERRIDES="$OVERRIDES CaretakerEmail=${CARETAKER_EMAIL}"; fi
if [[ -n "${BEDROCK_REGION:-}" ]]; then OVERRIDES="$OVERRIDES BedrockRegion=${BEDROCK_REGION}"; fi
sam deploy --template-file infra/template.yaml --stack-name "$STACK" --region "$REGION" \
  --resolve-s3 --s3-prefix alaav --capabilities CAPABILITY_IAM \
  --no-confirm-changeset --no-fail-on-empty-changeset \
  --parameter-overrides $OVERRIDES

out() { aws cloudformation describe-stacks --stack-name "$STACK" --region "$REGION" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
APP_URL=$(out AppUrl)
BUCKET=$(out WebBucketName)
DIST=$(out DistributionId)

echo "==> Building and uploading web app"
npm run build -w @alaav/web
aws s3 sync apps/web/dist "s3://$BUCKET" --delete --region "$REGION" \
  --cache-control "public,max-age=31536000,immutable" --exclude index.html
aws s3 cp apps/web/dist/index.html "s3://$BUCKET/index.html" --region "$REGION" --cache-control "no-cache"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/index.html" "/" >/dev/null

echo "==> Seeding demo data"
curl -fsS -X POST "$APP_URL/api/demo/reset" -H 'content-type: application/json' -d '{"scenario":"surge"}' && echo

echo "==> Smoke test"
./scripts/smoke.sh "$APP_URL"

echo ""
echo "Done. Open: $APP_URL"
echo "Dashboard: $(out DashboardUrl)"
if [[ -n "${CARETAKER_EMAIL:-}" ]]; then echo "Confirm the SNS subscription email sent to $CARETAKER_EMAIL to receive caretaker notifications."; fi
