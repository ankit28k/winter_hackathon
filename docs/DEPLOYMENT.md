# Deployment guide (AWS; this deployment: ap-southeast-2 Sydney)

You should be able to follow this top to bottom without guessing. Everything is created by one SAM stack and removed by one
command. Allow about 25 minutes the first time; CloudFront takes 5–10 minutes to create.

**Where things run.** Your laptop only *deploys*: it runs the tests, bundles the code and calls the AWS CLI and SAM CLI.
The app itself runs entirely on AWS-managed services (Lambda, API Gateway, DynamoDB, S3, CloudFront, Bedrock, Transcribe,
SNS, SQS, EventBridge); nothing is hosted on the laptop and there is no EC2. AWS CloudShell is not needed.

**Current deployment** · [https://d3pcplk2fhq08z.cloudfront.net](https://d3pcplk2fhq08z.cloudfront.net) · `alaav-prod` in Sydney (`ap-southeast-2`).
The sandbox organization SCP blocked Anthropic onboarding (bedrock:PutUseCaseForModelAccess), so the deployment uses Amazon Nova Lite via Bedrock Converse.
CloudFront serves global edges. The regional API calls an APAC inference profile. Avoid real personal data.

**Before building** set `VITE_CARTO_API_KEY` in your shell or ignored apps/web/.env.local. Use a rotated public map key restricted to your site. Vite embeds this value. Never use an administrative key. Pass the existing alert and caretaker addresses to preserve the intended subscriptions. Deploy resets all demo requests and shelters. Smoke creates and cancels a test hold, can send mail and consumes quota.

**Voice incident on 20 December.** Both browser WebM and a separate WAV upload returned 204 from S3. Starting Transcribe returned 500. Health reports configuration only. Check the original Lambda error before changing permissions.

```bash
aws logs tail /aws/lambda/alaav-prod-api --region ap-southeast-2 --since 2h --filter-pattern '"unhandled"'
aws logs tail /aws/lambda/alaav-prod-api --region ap-southeast-2 --since 30m --filter-pattern '"Transcribe start failed"'
```

The updated API maps start failures to 502 and logs the AWS exception name and request ID. For access denials check the execution role, SCP and bucket access. For bad requests check media and language settings. For throttling inspect regional quotas. Test again with fictional speech and check the detected language, transcript, model and flags. Keep logs and account IDs private.

## 0. Account preparation (do this first, today)

1. **Sign in as root once,** turn on **MFA** for root (IAM → Security credentials → Assign MFA, using an authenticator app), then stop using root.
2. Use a short-lived deploy identity with the necessary stack permissions. Keep AWS configuration outside the repository.
3. **Check your credits:** Billing → Credits. The event page mentions up to $200 for new accounts; confirm what *your* account actually has.
4. **Set a budget alert before deploying anything:**
   ```bash
   aws budgets create-budget --account-id $(aws sts get-caller-identity --query Account --output text) \
     --budget '{"BudgetName":"alaav-guardrail","BudgetLimit":{"Amount":"10","Unit":"USD"},"TimeUnit":"MONTHLY","BudgetType":"COST"}' \
     --notifications-with-subscribers '[{"Notification":{"NotificationType":"ACTUAL","ComparisonOperator":"GREATER_THAN","Threshold":50,"ThresholdType":"PERCENTAGE"},"Subscribers":[{"SubscriptionType":"EMAIL","Address":"you@example.com"}]}]'
   ```
   The stack also creates its own budget if you pass `ALERT_EMAIL`.
5. Select Sydney with `export AWS_REGION=ap-southeast-2`.
6. Set `export BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0`. The default is the same. deploy.sh tests a named tool using your CLI identity and stops on failure. The smoke test verifies the Lambda parser and returned model ID. Only an explicitly empty value selects rules. For another region verify profile support, IAM and organizational restrictions first.
   Check Lambda concurrency with `aws lambda get-account-settings`. Low concurrency can throttle the race.
7. Use Chrome or Edge for voice. Confirm a real transcript before demonstrating it.
8. **Tools:** Node.js 22, npm, AWS CLI v2 (`aws --version`), AWS SAM CLI (`sam --version`), git, curl and python3
   (`smoke.sh` uses it; macOS has it once the Xcode command-line tools are installed).
9. **AWS Builder Center:** finish student verification for every team member. Builder Center and your AWS account are separate things.

## 1. Deploy everything

### From a Mac (Apple Silicon) with `aws login`
This is how this project is deployed. Run it in Terminal from the repository root (the folder with `package.json`):
```bash
aws login                                # browser sign-in; skip if `aws sts get-caller-identity` already works
aws sts get-caller-identity              # shows the account and role you will deploy with
export AWS_REGION=ap-southeast-2         # Sydney; also set AWS_PROFILE=<name> if you logged in to a named profile
ALERT_EMAIL=you@example.com CARETAKER_EMAIL=you+caretaker@example.com ./scripts/deploy.sh
```
What to expect, and why it works on a Mac:
- The first lines print the identity, Region and stack the script will use. Stop with Ctrl-C if any of them is wrong.
- **`aws login` credentials last 15 minutes and are refreshed by the AWS CLI.** AWS notes that some tools may not read
  them yet, and creating CloudFront takes longer than 15 minutes' worth of one credential. So when your profile is an
  `aws login` profile, the scripts hand SAM a temporary profile that asks the AWS CLI for fresh credentials whenever
  it needs them (`credential_process = aws configure export-credentials …`, the bridge AWS documents for this). Your
  `~/.aws/config` is never modified; the temporary copy is deleted when the script ends. If a deploy still stops with
  `ExpiredToken`, the stack keeps deploying on AWS. Wait until
  `aws cloudformation describe-stacks --stack-name alaav-prod --query "Stacks[0].StackStatus"` says `…_COMPLETE`, run
  `aws login` again, then re-run `deploy.sh` to finish the upload and the smoke test.
- The scripts use only features of macOS's built-in bash 3.2 and BSD tools, and pass ShellCheck. The Lambda bundle is
  plain JavaScript and the functions run on `arm64` (Graviton), so building on Apple Silicon needs no Docker or
  cross-compilation. `package-lock.json` includes the macOS arm64 builds of esbuild and Rollup.
- Without Bedrock access yet: `BEDROCK_MODEL_ID="" ./scripts/deploy.sh` deploys with the rules parser only.

### On Linux, CI, or with static keys or SSO
```bash
git clone https://github.com/ankit28k/winter_hackathon.git && cd winter_hackathon
export AWS_REGION=ap-southeast-2 BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0
ALERT_EMAIL=you@example.com CARETAKER_EMAIL=you+caretaker@example.com ./scripts/deploy.sh
```
`CARETAKER_EMAIL` stands in for the shelter caretakers in the demo: it receives every "bed held" email. Gmail-style
`+caretaker` addresses arrive in your normal inbox. **Confirm the SNS subscription email** or nothing will be delivered.
`scripts/deploy.sh` does the following, in order:
1. `npm ci` and `npm test` (it stops if any test fails).
2. Bundles the Lambda (`apps/api/build.mjs` → `apps/api/dist/lambda.mjs`, ESM, about 1 MB).
3. `sam deploy` of `infra/template.yaml` (stack `alaav-prod`, `--resolve-s3` creates the artifacts bucket).
4. Builds the web app and syncs it to the private S3 bucket. Hashed assets are cached for a year; `index.html` is `no-cache`.
5. Invalidates CloudFront `/index.html`.
6. Seeds the demo night with `POST /api/demo/reset`.
7. Runs `scripts/smoke.sh` against the live URL: a real 40-request race on DynamoDB, one real hold that must reach the
   notifier to SNS (check the inbox separately), and a 2.1 MB
   upload that S3 must reject. Add `SMOKE_EXPIRY=1` to also wait out a hold (about 12 minutes) and check the sweeper.

The URL is printed at the end (`AppUrl`, `https://dxxxxxxxx.cloudfront.net`). **Open it in a private window** to check that
it needs no login.

If you passed `ALERT_EMAIL`, confirm the SNS subscription email.

### Manual equivalent (if you prefer to see each step)
```bash
npm ci && npm test
npm run build -w @alaav/api
sam deploy --template-file infra/template.yaml --stack-name alaav-prod --region ap-southeast-2 \
  --resolve-s3 --capabilities CAPABILITY_IAM \
  --parameter-overrides StageName=prod DemoMode=true BedrockModelId=apac.amazon.nova-lite-v1:0
aws cloudformation describe-stacks --stack-name alaav-prod --query "Stacks[0].Outputs" --output table
npm run build -w @alaav/web
aws s3 sync apps/web/dist s3://<WebBucketName> --delete
aws cloudfront create-invalidation --distribution-id <DistributionId> --paths "/*"
curl -X POST https://d3pcplk2fhq08z.cloudfront.net/api/demo/reset
./scripts/smoke.sh https://d3pcplk2fhq08z.cloudfront.net
```

## 2. What gets created

| Resource | Purpose | Configuration |
|---|---|---|
| `ApiFunction` (Lambda) | All HTTP routes | Node 22, arm64, 512 MB, 15 s, X-Ray tracing, 14-day logs |
| `SweeperFunction` (Lambda) | Reconciler: returns expired beds, releases orphan holds, reopens or finishes stuck reports | EventBridge `rate(1 minute)`, 50 s timeout |
| `HttpApi` (API Gateway v2) | Public API | `/{proxy+}`, throttle 20 rps / burst 60, CORS, JSON access logs |
| `SheltersTable`, `RequestsTable` (+GSI `byStatus`), `EventsTable` (TTL) | Data | On-demand, SSE |
| `WebBucket` + `WebOAC` + `WebDistribution` | Hosting | Private S3, OAC, HTTPS redirect, SPA fallback, `/api/*` → HTTP API with caching disabled |
| `VoiceBucket` | Voice notes + transcripts | Private, SSE, CORS for browser POST (the presigned POST policy caps size at 2 MB), lifecycle delete after 1 day |
| `NotifierFunction` (Lambda) | DynamoDB Streams consumer → SNS | Filter `open → held` server-side, batch 10, partial-batch retries, bisect on error, 3 retries → `NotifierDLQ` |
| `CaretakerTopic` (SNS) + `CaretakerDemoSubscription` | Caretaker notifications | Encrypted (aws/sns key); `shelterId` message attribute for per-caretaker filter policies |
| `NotifierDLQ` (SQS) + `NotifierDLQAlarm` | Failed notifications | 14-day retention, alarm when ≥ 1 message |
| `Dashboard` | CloudWatch dashboard `alaav-prod` | holds, rejects, optimiser time, Lambda, DynamoDB conditional-check failures, Bedrock |
| `ApiErrorsAlarm`, `SweeperErrorsAlarm`, `SweepErrorsAlarm` (+ SNS) | Alerts: API 5xx, sweeper crashes, and repairs that keep failing inside a sweep | Email if `AlertEmail` is set |
| `MonthlyBudget` | Cost guardrail | $10/month, emails at 50% actual and 100% forecast |

**IAM (least privilege):** each function gets DynamoDB access scoped to the tables it uses. The API function also gets
`bedrock:InvokeModel` scoped to Nova and Haiku 4.5, S3 CRUD on the voice bucket, and `transcribe:StartTranscriptionJob` /
`GetTranscriptionJob` (Transcribe has no resource-level permissions for these, so `Resource: *`). The notifier can publish
to the caretaker topic only and send to its own DLQ. No `*:*` anywhere.

**Environment variables** (set by the template; see `apps/api/.env.example` for local use):

| Variable | Meaning |
|---|---|
| `SHELTERS_TABLE`, `REQUESTS_TABLE`, `EVENTS_TABLE` | Table names (if absent → in-memory store) |
| `HOLD_TTL_SECONDS` | Hold lifetime, default 600 |
| `BEDROCK_MODEL_ID` | Inference profile id; empty = rules parser only |
| `BEDROCK_REGION` | Defaults to the stack region |
| `DEMO_MODE` | `true` enables `/demo/*` endpoints |
| `VOICE_BUCKET` | Voice-note bucket; unset = voice routes answer 501 |
| `CARETAKER_TOPIC_ARN` | SNS topic for the notifier |
| `BEDROCK_HOURLY_LIMIT` / `VOICE_HOURLY_LIMIT` / `NOTIFY_HOURLY_LIMIT` | Cost guards: 120 / 20 / 60 per hour across all users (template parameters) |
| `ALAAV_NOW` | **Local only.** Pins the clock (e.g. `2026-12-16T23:30:00+05:30`) for reproducible screenshots and numbers. Never set on AWS. |
| `WEATHER_LAT`, `WEATHER_LNG` | Defaults to New Delhi |

**CORS:** the browser app is same-origin (CloudFront `/api/*`), so no CORS is needed. The HTTP API also allows `*` for direct
calls such as Postman or curl; restrict `AllowOrigins` to your CloudFront domain for production. The voice bucket allows
`*` too: what protects it is the presigned POST policy (one key, one content type, ≤ 2 MB, 5 minutes). Naming the
CloudFront domain there would make the template circular, so for production set it after the first deploy.

**Custom domain (optional):** request an ACM certificate in **us-east-1** for `alaav.example.in`, add it as an alias on
the distribution, and point a Route 53 or registrar CNAME at the CloudFront domain. You don't need this for the hackathon.

## 3. Verify, observe and debug

```bash
./scripts/smoke.sh https://d3pcplk2fhq08z.cloudfront.net                                # health, plan, Streams→SNS, upload limit, live race
SMOKE_EXPIRY=1 ./scripts/smoke.sh https://d3pcplk2fhq08z.cloudfront.net                 # + hold expiry and sweeper (~12 min)
sam logs --stack-name alaav-prod --name ApiFunction --tail         # live logs
aws logs tail /aws/lambda/alaav-prod-sweeper --since 10m           # sweeper runs every minute
aws dynamodb get-item --table-name <SheltersTableName> --key '{"shelterId":{"S":"DL001"}}'   # see holds on the item
```
CloudWatch → Dashboards → `alaav-prod` shows custom metrics written as Embedded Metric Format log lines (no extra API calls):
`HoldPlaced`, `HoldRejected{Reason}`, `HoldCompensated`, `HoldsReclaimed`, `OrphanHoldsReleased`, `RequestsReopened`,
`CheckinsCompleted`, `SweepErrors`, `AllocationComputeMs`, `BedrockIntakeLatency`, `BedrockIntakeFallback`. After running the race demo, the *DynamoDB conditional check failures* widget shows the rejected
writes; that's the concurrency control working, on camera.

Health check: `GET /api/health` → `{"ok":true,"features":{"voice":true,"bedrock":true,"demo":true}}`.

**Check the two features that can't be tested offline:**
1. *Voice:* open the app → New report → Record voice note → say *"Ek buzurg aadmi Kashmere Gate ke paas, kambal nahi hai"* →
   Stop and send. The transcript and "Transcribed by Amazon Transcribe (Hindi) in N s" should appear within about 10–30 s.
   Debug with `aws transcribe list-transcription-jobs --max-results 5` and `aws logs tail /aws/lambda/alaav-prod-api`.
2. *Caretaker email.* Check the incoming hold reference and compare with the activity feed. Duplicates are possible.
   SNS acceptance does not prove delivery. Look for
   “SNS accepted the caretaker notification”. Inspect notifier logs and the failure queue if missing.

**SMS instead of email:** SNS can send SMS, but delivery to Indian numbers needs a DLT-registered entity and template with
an Indian telecom operator, and new accounts start in the SMS sandbox (verified numbers only). For the hackathon, email
shows the same pipeline.

## 4. Cost estimate (hackathon usage)

These are approximate list prices. Check them in the AWS Pricing Calculator for your Region (prices in Sydney and Mumbai differ) before relying on them.

| Item | Usage for 4 days of dev + judging | Approximate cost |
|---|---|---|
| Lambda (API) | ~50k invocations × ~100 ms × 512 MB | within free tier (400k GB-s/month) |
| Lambda (sweeper) | 1,440 runs/day × ~150 ms | within free tier |
| HTTP API | ~50k requests | ~$0.05 |
| DynamoDB on-demand | ~200k writes and reads | < $0.50 |
| CloudFront + S3 | < 5 GB transfer | free tier (1 TB/month CloudFront) |
| CloudWatch logs and dashboard | < 1 GB logs, 1 dashboard | ~$0–3 (3 dashboards free) |
| Nova Lite | Input and output tokens vary | Check APAC profile pricing |
| Transcribe (batch) | ~100 voice notes × 20 s | ≈ $1 (about $0.024 per minute, 15 s minimum per job) |
| SNS email + SQS + Streams | a few hundred messages | ≈ $0 (free tier) |
| **Total** | | **≈ $1–5**, well inside the credits |

Nothing runs all the time. The only scheduled item is the sweeper (about 43k tiny invocations a month); the stream
consumer only runs when holds happen. To stop even that
after judging, set the rule to disabled or tear the stack down.

## 4b. If something is being abused: kill switch
```bash
FN=$(aws cloudformation describe-stack-resources --stack-name alaav-prod --logical-resource-id ApiFunction --query 'StackResources[0].PhysicalResourceId' --output text)
aws lambda put-function-concurrency --function-name "$FN" --reserved-concurrent-executions 0   # every API call now gets throttled
aws lambda delete-function-concurrency --function-name "$FN"                                   # undo
```
The budget sends alerts only. It cannot stop charges. Monitor usage and tear down after judging when permitted.

## 5. Teardown

```bash
AWS_REGION=ap-southeast-2 ./scripts/teardown.sh   # empties the web and voice buckets, then sam delete
```
It deletes only the Alaav stack. It leaves the `aws-sam-cli-managed-default` artifacts stack alone, because other projects
in the same account and Region (for example one already deployed with SAM) may use it. Delete the guardrail budget if you
created one and no longer need it.

## 6. Practice before you touch the real stack (optional, 30 min)

Deploy an unrelated hello-world app to learn the workflow:
`sam init --runtime nodejs22.x --name practice-hello --app-template hello-world`, then `cd practice-hello && sam build && sam deploy --guided`,
call the URL, then `sam logs --tail`, then `sam delete`. This exercises credentials, the artifacts bucket and IAM capabilities.
