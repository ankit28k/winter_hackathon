#!/usr/bin/env bash
# Deletes everything the stack created. The web bucket must be emptied first.
set -euo pipefail
REGION="${AWS_REGION:-ap-south-1}"
STACK="${STACK_NAME:-alaav-prod}"
BUCKET=$(aws cloudformation describe-stacks --stack-name "$STACK" --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='WebBucketName'].OutputValue" --output text 2>/dev/null || true)
if [[ -n "$BUCKET" && "$BUCKET" != "None" ]]; then aws s3 rm "s3://$BUCKET" --recursive --region "$REGION"; fi
sam delete --stack-name "$STACK" --region "$REGION" --no-prompts
echo "Stack $STACK deleted. Also delete the SAM artifacts bucket (aws-sam-cli-managed-default) if you no longer use SAM."
