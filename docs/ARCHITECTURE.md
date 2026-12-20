# Architecture

![Alaav architecture](diagrams/architecture.png)

Source: [`diagrams/architecture.mmd`](diagrams/architecture.mmd) (SVG: [`architecture.svg`](diagrams/architecture.svg)).
The hold, check-in and sweeper steps are drawn in [`diagrams/hold-sequence.png`](diagrams/hold-sequence.png), and the
allocation graph in [`diagrams/mcf-graph.png`](diagrams/mcf-graph.png).

[Live console](https://d3pcplk2fhq08z.cloudfront.net) · SAM stack `alaav-prod` in Sydney (`ap-southeast-2`). The sandbox organization SCP blocked Anthropic onboarding (bedrock:PutUseCaseForModelAccess), so the deployment uses Amazon Nova Lite via Bedrock Converse. The profile `apac.amazon.nova-lite-v1:0` can route requests within APAC.

Global CloudFront serves private S3 web assets and forwards /api/* to HTTP API. The regional stack includes three Lambdas (`api`,
`sweeper` on an EventBridge minute schedule, `notifier` on the Requests stream), three DynamoDB tables, an S3 bucket for
voice notes, Transcribe, Bedrock, SNS, SQS (dead letters) and CloudWatch. There is no EC2, VPC or RDS.

**Why this shape**

* **Same-origin `/api/*` through CloudFront.** The web app calls `/api/...`, so there's no hard-coded backend URL, no CORS preflight on every call and one HTTPS certificate. The HTTP API still has CORS enabled for direct use.
* **One "API" Lambda with an internal router** (`apps/api/src/http.ts`). There's one cold start to keep warm, one deploy unit, and the same router runs locally (`local.ts`) and in tests. Lambda's horizontal scaling gives real parallelism, which the race demo uses.
* **The sweeper is a separate Lambda on an EventBridge schedule.** DynamoDB TTL deletes expired items *eventually* (it can take days), so correctness can't depend on it. Holds are reclaimed by (a) the sweeper every minute and (b) lazily, when a hold attempt finds the shelter "full" but holding expired holds. The sweeper is a reconciler, not a one-shot job: each minute it looks at the current state of both tables and repairs whatever is inconsistent (expired holds, holds no report points to, reports stuck in `held`), so a sweep that crashes halfway is finished by the next one.
* **Notifications are driven by the database change, not by the API call.** The API only writes the request; DynamoDB
  Streams turns `open → held` into an event for the notifier. So a hold committed by the plan, by a single dispatcher or by
  a retry all notify the same way, and an SNS outage can never fail or slow a hold. It's the transactional-outbox pattern,
  with the stream as the outbox.
* **Voice goes browser → S3 directly** with a 5-minute presigned POST, so audio never passes through Lambda or API Gateway
  (payload limits, cost). The POST policy pins the object key and content type and caps the size at 2 MB, and S3 enforces
  it (`smoke.sh` checks that a 2.1 MB upload is rejected). The API only starts the Transcribe job and polls it.
* **The browser uses server time.** On load it measures the offset between its clock and the API's, so hold countdowns
  stay correct on phones with a wrong clock (common on cheap Android devices).
* **Guards instead of login for the public demo:** stage throttling, plus hourly quotas implemented as atomic DynamoDB
  counters in the Events table (`consumeQuota`), shared by every Lambda instance. Over the cap, Bedrock intake degrades to
  the rules parser (with the reason shown), voice returns 429 and caretaker emails are skipped and logged. Voice uploads
  are presigned POSTs that S3 limits to 2 MB.
* **No VPC, no RDS, no always-on compute.** Idle cost is about zero; see DEPLOYMENT.md for the estimate.

## Data model (DynamoDB, on-demand)

### `Shelters` (PK `shelterId`)
```json
{
  "shelterId": "DL001",
  "name": "Rain Basera – Kashmere Gate ISBT",
  "area": "North Delhi",
  "location": { "lat": 28.6676, "lng": 77.228 },
  "capacity":  { "men": 80, "women": 0, "family": 0 },
  "available": { "men": 1,  "women": 0, "family": 0 },
  "wheelchairAccessible": true,
  "medicalDesk": false,
  "holds": {
    "H-3f1c…": { "holdId": "H-3f1c…", "requestId": "DEMO-002", "category": "men",
                 "createdAt": "2026-12-16T18:00:00Z", "expiresAt": "2026-12-16T18:10:00Z",
                 "expiresAtMs": 1797444600000, "dispatcher": "Console" }
  },
  "confirmed": { "H-77ab…": { "atMs": 1797443400000 } },
  "version": 17,
  "updatedAt": "2026-12-16T18:00:00Z"
}
```
**Invariant, per shelter and category:** `0 ≤ available[c]` and `available[c] + |holds in c| ≤ capacity[c]`.

**Units.** `men` and `women` count beds. `family` counts rooms: one family report takes one room whatever its size, as long
as the group fits (`familyRoomMaxPeople`, default 6). The plan reports both "reports given a place" and "people
sheltered", so a family of five is one place but five people.

**Check-in records.** When the van arrives, `POST /requests/{id}/arrive` removes the hold and records `confirmed[holdId]` in
the same conditional write; the bed stays taken. The record lets the sweeper tell "arrived, but the request write was
lost" apart from "never arrived", and is pruned after 48 hours.

Holds live *on the shelter item* on purpose. DynamoDB guarantees atomicity per item, so one conditional `UpdateItem` checks
the free count, decrements it and records the hold. That needs no transaction, no lock and no read-modify-write window.
Item size stays far below 400 KB: a hold is about 250 bytes and holds only exist for 10 minutes.

### `Requests` (PK `requestId`; GSI `byStatus`: PK `status`, SK `createdAt`)
```json
{
  "requestId": "R-9a0c2e51f3b4d7a1", "status": "held", "category": "men", "groupSize": 1, "approxAge": 75,
  "location": { "lat": 28.6681, "lng": 77.2291 }, "landmark": "Kashmere Gate ISBT flyover",
  "notes": "Old man around 75 years under Kashmere Gate ISBT flyover, coughing badly, no blanket",
  "flags": { "elderly": true, "medical": true, "noBlanket": true, "child": false, "wetClothing": false,
             "intoxicated": false, "pregnant": false, "wheelchair": false },
  "risk": { "score": 84, "band": "CRITICAL", "effectiveTempC": 3.1, "exposureHours": 7.6, "factors": [ … ] },
  "shelterId": "DL008", "holdId": "H-3f1c…", "holdExpiresAt": "2026-12-16T18:10:00Z",
  "createdAt": "…", "updatedAt": "…", "reportedBy": "Team Alpha"
}
```
State machine: `open → held → sheltered`, `held → open` (release or expiry), `open|held → declined|cancelled`.
Every transition is a compare-and-set: `ConditionExpression: #status IN (:expected) [AND holdId = :h]`.

### `Events` (PK `day` = IST date, SK `<iso-ts>#<rand>`; TTL `expiresAt`)
An append-only audit log for the activity feed. It's partitioned per night, so "tonight's activity" is a single `Query`.
The same table holds two other small record types, each under a fixed partition and expired by TTL:
notification leases (`day = "LEASE"`, `sk = notify#<holdId>`, `status` pending|done, `leaseUntilMs`) and hourly quota
counters (`day = "QUOTA"`, `sk = <name>#<window>`, `used`). The audit partition key is the IST *night* (noon to noon), so
"tonight's activity" doesn't split at midnight.

### Access patterns

| Pattern | Operation | Cost |
|---|---|---|
| Hold a bed | `UpdateItem` on Shelters with condition | 1 WCU-equivalent |
| Waiting queue | `Query` GSI byStatus `status = open` | O(open) |
| Plan | `Scan` Shelters (about 200 items) + `Query` open requests | about 30 RCU |
| Tonight's feed | `Query` Events `day = today` desc, limit 25 | 1 query |
| Sweeper | `Scan` Shelters + `Query` held requests, then conditional updates only where something is inconsistent | O(shelters + held) per minute |
| Notify a caretaker | Stream filter → lease → quota → read shelter → publish → mark done → audit | Variable on retry |

## Concurrency and failure handling

| Scenario | What happens | Where it's tested |
|---|---|---|
| 100 dispatchers race for 7 beds | Exactly 7 conditional writes succeed; the rest get `NO_BEDS` | `store.contract.test.ts` (memory + dynalite), Playwright, `smoke.sh` on AWS |
| Client retries a hold (timeout, double-click) | Same report, shelter and `Idempotency-Key` → same `holdId` → `attribute_not_exists(holds.#h)` fails → existing hold returned (`replayed: true`) | contract + API tests |
| Same request held at two shelters at once | Both shelter writes may succeed; only one request CAS `open→held` wins; the loser **compensates** by releasing its hold | API test "compensation frees the losing bed" |
| Lambda dies between the shelter write and the request write | No report points at the hold. After a 60 s grace the sweeper releases it as an orphan (it doesn't wait the full 10 min) | `sweeper.test.ts` "API died between the two writes…" |
| Sweeper returns a bed, then crashes (or is throttled) before reopening the report | The report is left `held` with no hold behind it. The next sweep finds it and reopens it; the bed is not returned twice, because the hold is already gone | `sweeper.test.ts` "sweep returned the bed but crashed…" |
| Van arrives, the hold is removed, but the request write is lost | `confirmed[holdId]` is on the shelter item, so the next sweep marks the report `sheltered` instead of reopening it | `sweeper.test.ts` "check-in recorded but the request write failed…" |
| Sweeper and a late "arrived" click race | Both are conditional on `attribute_exists(holds.#h)` on one item, so exactly one wins | "confirm vs sweeper race" test |
| Several sweepers overlap | Reclaim is conditional on the hold still existing and being expired, so each bed is returned once | "reclaimed exactly once" test |
| Shelter staff report walk-ins while holds are being placed | Optimistic concurrency on `version` with bounded retries and jittered backoff | "adjustAvailable … concurrent" test |
| Stale plan committed | Holds are authoritative and plans are advisory: commit returns `REQUEST_NOT_OPEN`/`NO_BEDS` per row, and the UI offers to plan again | "stale plans conflict" test |
| Stream record delivered twice (normal for Streams; also on batch retry) | Notifier leases `notify#holdId` with a conditional put and marks it done after publishing; the second delivery finds it done and skips | `notifier.test.ts` (memory + dynalite) |
| Crash around publish | A 20-second pending lease can be taken over. A crash after publish can duplicate a notification. Retry exhaustion or quota can prevent delivery. | notifier tests |
| Someone scripts the paid endpoints | Throttling, plus hourly quotas → rules fallback / 429 / skipped email; kill switch in DEPLOYMENT.md §4b | quota tests |
| SNS publish fails | Release lease and return failed sequence number. Three configured retries, SQS failure destination and alarm. | notifier tests |
| Voice transcription retried, slow or failed | Job name = voice-note id, so a retried start is a no-op (`ConflictException` ignored); the UI polls for up to 2 min, then asks the team to type; a FAILED job's reason is shown | `voice.test.ts`, Playwright voice test |
| Open-Meteo down | 2.5 s timeout → 1 retry → stale cache → labelled fallback; the UI shows "weather offline". The 15-minute cache lives in each warm Lambda container, so it is not shared: a cold container fetches again. Fine at this volume (a few calls an hour) | weather tests |
| Bedrock throttled, unavailable or returns bad output | zod validation fails → rules parser; `BedrockIntakeFallback` metric | intake code path |
| DynamoDB throttling or 5xx | SDK v3 standard retry (3 attempts, exponential backoff + jitter) | SDK config |

## Correctness notes (where each guarantee lives in the code)

| Question | Answer | Code | Test |
|---|---|---|---|
| Can a family be split across shelters? | No. A family is one request with one unit of flow; every edge has capacity 1, and min-cost flow with integer capacities has an integral optimum, so the unit goes to exactly one shelter. Family capacity is counted in rooms, and a room must fit the group (`familyRoomMaxPeople`). | `packages/core/src/matcher.ts` (`isCompatible`), `mcf.ts` | `matcher.test.ts` "families: one room each, never split…" |
| Is a family's hold atomic? | Yes. A family takes one room, so its hold is **one** conditional `UpdateItem` on the shelter's item. There is never a multi-write hold to partially fail. | `apps/api/src/store/dynamo.ts` (`placeHold`) | `store.contract.test.ts` |
| Transactions and `TransactionConflict`? | None used. Holds are single-item conditional writes; losers get `ConditionalCheckFailedException`, followed by one consistent read to classify it (replay, full, category missing, or expired holds to reclaim). Throttling is a different error and is retried by the SDK (3 attempts, backoff with jitter). | `dynamo.ts` | 100-way race on both stores; `smoke.sh` on real DynamoDB |
| Does the sweeper update both tables? | Yes, in three conditional passes. (1) Expired hold: `REMOVE holds.H, available += 1 IF holds.H.expiresAtMs < now`, then `status = open IF status = held AND holdId = H`. (2) Orphan hold (older than 60 s, no report points at it): release. (3) Report `held` past its expiry with no hold behind it: `sheltered` if `confirmed.H` exists, else `open`. A check-in at the same instant is `REMOVE holds.H IF attribute_exists(holds.H)` on the same item, so exactly one of check-in and reclaim wins. | `services/dispatch.ts` (`sweepExpiredHolds`), `dynamo.ts` | `sweeper.test.ts` (12 tests, memory + dynalite), "confirm vs sweeper race" |
| Is the sweeper idempotent? Can it fail halfway? | Every write is conditional on the state it repairs, so running it twice, or two sweepers at once, changes nothing the second time. Each step has its own `try/catch`: a throttled step is counted in `SweepErrors` and retried on the next tick, and the other steps still run. An alarm fires if `SweepErrors` stays at 5 or more for 10 minutes. | `dispatch.ts`, `infra/template.yaml` (`SweepErrorsAlarm`) | "a throttled shelter does not stop the sweep of the others" |
| Why not one `TransactWriteItems` across both tables? | A transaction would make the two writes atomic, but every hold would then conflict with every other hold on the same shelter item (`TransactionCanceledException` with `TransactionConflict`), which is exactly the 50-dispatcher race. The single-item conditional write keeps the race exact and cheap; the saga (compensate on failure) plus the reconciling sweeper covers the gap between the two writes. | `dispatch.ts` (`holdForRequest`) | race tests, sweeper tests |
| One bad record in a stream batch? | ReportBatchItemFailures checkpoints at the earliest failure. Later records can replay. Done leases suppress repeat publishes. | infra/template.yaml and services/notifier.ts | notifier.test.ts |
| Lambda dies between two writes? | Shelter write then request CAS is a saga: if the CAS fails, the hold is released; if the process dies in between, the sweeper releases the ownerless hold after 60 s. | `services/dispatch.ts` (`holdForRequest`) | "compensation frees the losing bed" |
| Quota checked before paid calls? | Yes. `consumeQuota` (an atomic conditional counter) runs before Bedrock is invoked and before an upload URL is issued; over the cap, no paid call is made. | `app.ts`, `services/intake.ts` | `voice.test.ts` "budget is used up", "caps voice notes" |

## Security

* **IAM** scopes DynamoDB access to stack tables. The API role allows Nova and Claude Haiku 4.5 profiles and foundation models, plus Transcribe start/get on wildcard resources. Further narrow permissions for production.
* **S3:** fully private with Block Public Access, read only by CloudFront through Origin Access Control, and SSE enabled.
* **Input:** zod strict schemas (unknown fields rejected), a 64 KB body cap, length limits on every string, and enum-validated status filters.
* **Abuse:** API Gateway throttling (20 rps, burst 60). Direct holds are only allowed on `RACE-` sandbox shelters, and demo endpoints can be switched off with `DemoMode=false`.
* **CORS:** the console is served from the same CloudFront origin as `/api/*`, so the browser needs no CORS for the API. The
  API and the voice bucket still allow `*` for direct use and local development. On the bucket that is safe because the
  control is the presigned POST policy (one key, one content type, ≤ 2 MB, 5 minutes), not the origin; pinning the origin to
  the CloudFront domain would create a circular reference in the template (the distribution depends on the bucket). For
  production, set the allowed origin after the first deploy.
* **Keys** use the Lambda role for AWS and a public, domain-restricted CARTO browser key for map tiles. Keep values out of Git.
* **Privacy** requires illustrative data only. Text, pins, recordings and transcripts may identify people. S3 lifecycle expiration starts after one day. Configure access control and retention before operational use.
* **Known gap:** there is no authentication on dispatcher actions, so judges can try the product without signing in. For production, put Cognito (or IAM Identity Center for staff) in front of every non-GET route. See README → Known limitations.
