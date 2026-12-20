# macOS Terminal · zsh

Download the public ZIP to Downloads. Use the commands below from a normal macOS zsh window. The commands use a fresh checkout of the same GitHub repository so the original uncommitted work and its key remain untouched. The checkout preserves published history. A changed upstream base stops the overlay to avoid overwriting subsequent work. Install Git, Node 22 with npm, Chrome, AWS CLI v2, SAM CLI, Python 3 and curl first. Authenticate to GitHub with your normal Git credentials. Do not put tokens in the URL.

## Apply, check and push

```zsh
(
  set -e
  ZIP="$HOME/Downloads/WinterHacks2026-Project-Submission.zip"
  test -f "$ZIP"
  cd "$HOME/Downloads"
  git clone https://github.com/ankit28k/winter_hackathon.git Alaav-release
  cd Alaav-release
  test "$(git rev-parse HEAD)" = 572b554ce10ba9ebe5b825f5a24220f5c2f2e08e || { echo "Upstream changed. Compare before overlaying."; exit 1; }
  unzip -oq "$ZIP"
  chmod +x scripts/deploy.sh scripts/smoke.sh scripts/teardown.sh
  npm ci
  npm run typecheck
  npm test
  npm run build -w @alaav/api
  npm run build -w @alaav/web
  npm run test:e2e
  git add -u
  git add scripts/aws-env.sh
  git diff --cached --check
  git diff --cached --stat
  git commit -m "Verify Nova intake, add cold-wave preview and enforce compatible idempotent holds"
  git push origin HEAD:main
)
```

If Alaav-release already exists, use another unused folder name throughout. Check GitHub Actions before filming. The public ZIP is rooted at package.json. Never unzip the private notes into the release folder.

## Diagnose, then deploy

The deployment targets the existing demo stack. It **resets all demo reports and shelters**, syncs the static bucket with deletion and runs smoke automatically. Smoke can send caretaker mail, uses one voice presign and one intake request, and creates a temporary race shelter. Supply the current confirmed addresses. No key is written into Git. Vite includes the browser key in public JavaScript, so use a rotated, origin-restricted browser key only. Do not record this terminal session.

```zsh
(
  set -e
  cd "$HOME/Downloads/Alaav-release"
  export AWS_REGION=ap-southeast-2 AWS_DEFAULT_REGION=ap-southeast-2 STACK_NAME=alaav-prod
  export BEDROCK_REGION=ap-southeast-2 BEDROCK_MODEL_ID="apac.amazon.nova-lite-v1:0"
  aws sts get-caller-identity >/dev/null 2>&1 || aws login
  APP=$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" --query "Stacks[0].Outputs[?OutputKey=='AppUrl'].OutputValue" --output text)
  test "$APP" = https://d3pcplk2fhq08z.cloudfront.net || { echo "Unexpected stack URL"; exit 1; }
  aws logs tail /aws/lambda/alaav-prod-api --since 2h --filter-pattern '"unhandled"' || echo "Check Lambda logs in CloudWatch"
  read -rs 'VITE_CARTO_API_KEY?Rotated CARTO browser key: '
  echo
  read -r 'ALERT_EMAIL?Existing alert address: '
  read -r 'CARETAKER_EMAIL?Existing caretaker address: '
  test -n "$VITE_CARTO_API_KEY" && test -n "$ALERT_EMAIL" && test -n "$CARETAKER_EMAIL" || exit 1
  export VITE_CARTO_API_KEY ALERT_EMAIL CARETAKER_EMAIL
  ./scripts/deploy.sh
)
```

## Optional standalone smoke rerun

Run this only for a separate verification. It repeats those side effects. Expect the exact Nova model, a clearly labeled simulation, five wins and 35 conflicts. Check notification receipt separately.

```zsh
cd "$HOME/Downloads/Alaav-release"
BEDROCK_MODEL_ID="apac.amazon.nova-lite-v1:0" ./scripts/smoke.sh https://d3pcplk2fhq08z.cloudfront.net
```

Try a fictional voice note. If it fails, check the new diagnostic event. Never post raw logs or signed fields publicly.

```zsh
aws logs tail /aws/lambda/alaav-prod-api --region ap-southeast-2 --since 30m --filter-pattern '"Transcribe start failed"'
```

## Publish the final video link after signed-out playback

```zsh
(
  set -e
  cd "$HOME/Downloads/Alaav-release"
  read -r 'VIDEO?Verified YouTube URL: '
  python3 - "$VIDEO" <<'PYTHON'
from pathlib import Path
from urllib.parse import urlsplit
import sys
url = sys.argv[1]
assert urlsplit(url).scheme == "https" and urlsplit(url).hostname in {"youtu.be","youtube.com","www.youtube.com"}
p = Path("README.md")
s = p.read_text()
assert "`<YouTube link>`" in s
p.write_text(s.replace("`<YouTube link>`", "[Watch the demo](" + url + ")"))
PYTHON
  git add README.md
  git commit -m "Link verified Alaav demo"
  git push origin HEAD:main
)
```

Replace the placeholder in the private form copy too. If voice is repaired, update dated status wording only after verifying the full flow.


# Alaav release changelog

Public files compared with GitHub main 572b554, including retained local edits from the upload. The CI workflow and dependency lockfile are unchanged.

| File | Change |
|---|---|
| `README.md` | Live URL, measured and simulated comparisons, voice limitation, AI disclosure and current test totals |
| `apps/api/.env.example` | Sydney and Nova example configuration |
| `apps/api/src/app.ts` | Demo-only cold-wave planning, preview commit guard, separate Transcribe start quota and failure reporting |
| `apps/api/src/config.ts` | Use Sydney as the fallback inference region |
| `apps/api/src/services/dispatch.ts` | Scope retry hashes to report and shelter, enforce room eligibility, match orphan ownership by shelter |
| `apps/api/src/services/intake.ts` | Validate a single named tool, simplify optional age, normalize groups, redact error contents |
| `apps/api/src/services/notifier.ts` | Distinguish SNS acceptance from receipt and document finite retries |
| `apps/api/src/services/voice.ts` | Correct upload terminology to presigned POST |
| `apps/api/src/store/dynamo.ts` | Deny the first operation when quota is zero |
| `apps/api/src/validation.ts` | Validate preview flag and prevent group allocation to one single bed |
| `apps/api/test/api.test.ts` | Regression tests for simulation, room size and key reuse on both stores |
| `apps/api/test/notifier.test.ts` | Assert the zero-quota case |
| `apps/api/test/voice.test.ts` | Inject a deterministic Bedrock failure and test voice start errors and quota |
| `apps/web/.env.example` | Document public CARTO browser key variable |
| `apps/web/e2e/console.spec.ts` | Exercise preview, unchanged forecast, closure and return to current weather |
| `apps/web/src/App.tsx` | Recompute map and explanation risk for the preview, distinguish cached weather |
| `apps/web/src/api.ts` | Carry the optional preview flag in plan calls and responses |
| `apps/web/src/components/MapView.tsx` | Remove embedded CARTO key and encode runtime build configuration |
| `apps/web/src/components/NewReport.tsx` | Reset group size on category changes and remove Claude default label |
| `apps/web/src/components/PlanPanel.tsx` | Label simulated assumptions, preserve them through closure and hide preview commits |
| `apps/web/src/components/RequestPanel.tsx` | Filter manual choices by the planner’s eligibility rules |
| `apps/web/src/components/VoiceNote.tsx` | Stop recording tracks and prevent closed forms from continuing the intake flow |
| `apps/web/src/styles.css` | Style scenario controls |
| `docs/API.md` | Document simulation, capacity, retries, quotas and failure responses |
| `docs/ARCHITECTURE.md` | Explain Sydney deployment, APAC inference and notification semantics |
| `docs/DEPLOYMENT.md` | Provide profile selection, key setup, smoke expectations and voice log diagnostics |
| `docs/DESIGN_DECISIONS.md` | Correct inference and location assumptions |
| `docs/TESTING.md` | Record local results, browser environment and AWS gaps |
| `docs/diagrams/architecture.mmd` | Correct region, inference, global edge and deduplicated publish labels |
| `docs/diagrams/architecture.png` | Regenerate architecture diagram for README |
| `docs/diagrams/architecture.svg` | Regenerate scalable architecture diagram |
| `docs/screenshots/3-plan-vs-first-come.png` | Capture local cold-wave comparison with simulation visible |
| `infra/samconfig.toml` | Set manual SAM defaults to Sydney and Nova |
| `infra/template.yaml` | Allow Nova and Haiku profile and foundation model invocation, default to Nova |
| `scripts/deploy.sh` | Probe one selected model with forced tool use and verify it during smoke |
| `scripts/smoke.sh` | Verify parser model, preview and exact race result, replace shell eval with argument arrays |
| `scripts/teardown.sh` | Retain uploaded two-bucket teardown and shared region handling |
| `scripts/aws-env.sh` | Include uploaded AWS CLI login bridge used by deploy and teardown |

## Private files

| File | Change |
|---|---|
| README.md | Organize private release materials |
| AUDIT.md | Evidence, verdict, scoring, risks, priorities and competitive assessment |
| MACOS.md | Safe checkout, apply, push, redeploy and smoke commands |
| CHANGELOG.md | Inventory changes against main |
| DEMO_SCRIPT.md | 160-second walkthrough with footage checks |
| SUBMISSION_WRITEUP.md | Short submission with verified scope and AI disclosure |
| BUILDER_CENTER_POST.md | Revise draft around the measured simulation and failure modes |
| INTERVIEW_PREP.md | Add Nova, Sydney, recovery, idempotency and voice incident questions |
| IMPLEMENTATION_PLAN.md | Replace outdated schedule with current release checklist |
| Alaav-code-for-review.md | Refresh nine source excerpts from the release |

The original historical decision record and scoring script are unchanged. No push, stack update, live reset, teardown or email test was performed during this review.
