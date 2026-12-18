# Testing

Everything below was run on 16 Dec 2026 on the build machine. These are real results, not targets.

| Suite | Command | What it covers | Result |
|---|---|---|---|
| Core algorithms | `npm test -w @alaav/core` | min-cost flow vs brute force (300 random), allocation vs exhaustive search (200 random), optimal ≥ greedy (100), surge behaviour, category/wheelchair constraints, **families: one room each, never split, only where the group fits**, risk monotonicity, wind-chill reference values, "why this bed", what-if closure, English/Hinglish/Devanagari parsing, hostile input | **33 / 33 passed** |
| Store contract | `npm test -w @alaav/api` (store.contract) | 11 tests × **MemoryStore and DynamoStore on dynalite**: 100-way race on 7 beds, concurrent idempotent retries, expiry reclaimed exactly once, lazy reclamation, confirm vs sweeper race, double release, optimistic-concurrency adjust, request CAS, GSI by status, audit order, **audit night doesn't split at midnight** | **22 / 22 passed** |
| HTTP API | `npm test -w @alaav/api` (api.test) | 15 scenarios × both stores + weather + Lambda adapter (**incl. "served by Lambda" headers**) + pinned demo clock | **34 / 34 passed** |
| Notifier, leases, quotas | `npm test -w @alaav/api` (notifier.test) | On both stores: one email per hold on redelivery, other transitions ignored, failed publish retried alone, **crash after taking the lease but before sending still sends**, **hourly email cap**, **atomic quota under 25-way concurrency**, **one lease among 10 concurrent workers**; message wording | **15 / 15 passed** |
| Voice + Bedrock intake | `npm test -w @alaav/api` (voice.test) | 501 when disabled; presigned **POST** (2 MB cap) → transcribe (idempotent) → done; failed and empty transcripts; **voice hourly cap → 429**; bad ids/types; **the negation sentence keyword rules misread is read correctly by Bedrock (stubbed) and the disagreement is reported**; junk model output and an exhausted Bedrock budget fall back with a reason | **9 / 9 passed** |
| Shelter import | `npm test -w @alaav/api` (shelterCsv.test) | RFC 4180 quoting, valid rows, line-level errors, missing columns, shipped template | **5 / 5 passed** |
| End to end (browser) | `npm run test:e2e` | Real Chrome against the local API: risk-sorted queue, report → parse → pin → hold → arrive, surge plan hero → why this bed → what-if → hold after closure, **"new report since this plan" banner → plan again**, ordinary night, 50-request double-booking check, mobile, API failure banner, voice note with Chrome's fake microphone (AWS stubbed) | **9 / 9 passed** |
| Types | `npm run typecheck` | `strict`, `noUncheckedIndexedAccess`, across core, api and web | clean |
| Infrastructure | `cfn-lint infra/template.yaml` | SAM template incl. transform | clean |
| Live AWS smoke | `./scripts/smoke.sh <AppUrl>` | Health + features, **Bedrock really answering**, live weather, plan, **40 parallel HTTPS holds on a 5-bed DynamoDB item** | **run after you deploy** (no AWS credentials here) |

**Total automated tests: 127 (33 core + 85 API + 9 end to end), all passing.**

## Failure and recovery cases covered
* Weather API down → retry → cache → labelled fallback; UI shows "weather offline".
* API unreachable from the browser → non-blocking alert banner; polling keeps retrying.
* Duplicate requests → idempotency keys on reports, holds, plan commits and Transcribe jobs.
* Duplicate stream records → notification claims; partial-batch failure → only the failed record retried, then DLQ.
* Race conditions → 100-way race, two-dispatcher race, same request at two shelters, confirm vs sweeper, concurrent sweepers.
* Partial failure between two writes → saga compensation plus expiry backstop.
* Voice failures → microphone blocked, recording too short, upload error, Transcribe FAILED, no speech, 2-minute timeout: each has its own message.
* Empty states → queue tabs, activity feed, plans with no requests.
* Invariant `available + holds ≤ capacity` asserted after every concurrent scenario.

## Not tested (honest gaps)
* **Real DynamoDB.** dynalite serialises writes per item like DynamoDB and runs the same conditional expressions, but it is an emulator: it doesn't model latency, throttling or Streams. That's why `smoke.sh` repeats the race against the deployed table. (The race uses single-item conditional `UpdateItem`, not `TransactWriteItems`, so `TransactionConflict` can't occur.)
* The deployed AWS stack, including real Transcribe, SNS delivery and DynamoDB Streams wiring. `smoke.sh` plus the two manual checks in DEPLOYMENT.md §3 cover these after deploying.
* Bedrock and Transcribe accuracy on real field audio and messages. After deploying, try 10 real-style notes and record the results honestly.
* Load beyond the 100-way race (suggested: `npx artillery quick -c 50 -n 20 <AppUrl>/api/requests`).
