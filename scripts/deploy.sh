#!/usr/bin/env bash
# One-command deploy: test → bundle Lambda → sam deploy → build web → upload to S3 → invalidate CloudFront → seed demo → smoke test.
# Usage: ALERT_EMAIL=you@example.com CARETAKER_EMAIL=you+caretaker@example.com ./scripts/deploy.sh   (both optional)
set -euo pipefail
cd "$(dirname "$0")/.."

REGION="${AWS_REGION:-ap-south-1}"
STACK="${STACK_NAME:-alaav-prod}"
BEDROCK_MODEL_ID="${BEDROCK_MODEL_ID:-global.anthropic.claude-haiku-4-5-20251001-v1:0}"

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
if [[ -n "$BEDROCK_MODEL_ID" ]]; then
  if aws bedrock-runtime converse --region "$PROBE_REGION" --model-id "$BEDROCK_MODEL_ID" \
       --messages '[{"role":"user","content":[{"text":"Reply with OK"}]}]' --inference-config '{"maxTokens":5}' >/dev/null 2>/tmp/bedrock-probe.err; then
    echo "  ✓ Bedrock $BEDROCK_MODEL_ID answers in $PROBE_REGION"
  else
    echo "  ! Bedrock probe failed in $PROBE_REGION: $(tail -1 /tmp/bedrock-probe.err)"
    echo "    The app will still work (rules parser), but fix this before recording. See docs/DEPLOYMENT.md §0.6."
  fi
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
