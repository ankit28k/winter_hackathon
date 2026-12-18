# Architecture

```mermaid
flowchart LR
  subgraph Users
    D[Dispatcher<br/>browser]
    F[Field team /<br/>helpline]
  end
  subgraph Edge["Amazon CloudFront (HTTPS, India edges)"]
    CF[Distribution]
  end
  subgraph Region["AWS ap-south-1 (Mumbai)"]
    S3[(S3 bucket<br/>React build, private, OAC)]
    APIGW[API Gateway<br/>HTTP API<br/>throttling + access logs]
    L1[Lambda: api<br/>Node 22 arm64<br/>router + optimiser]
    L2[Lambda: sweeper<br/>every 1 min]
    EB[EventBridge<br/>schedule rate 1 min]
    DDB1[(DynamoDB<br/>Shelters<br/>counters + holds map)]
    DDB2[(DynamoDB<br/>Requests<br/>GSI byStatus)]
    DDB3[(DynamoDB<br/>Events<br/>TTL 30 d)]
    BR[Amazon Bedrock<br/>Claude Haiku 4.5<br/>global inference profile]
    VB[(S3 voice bucket<br/>1-day lifecycle)]
    TR[Amazon Transcribe<br/>hi-IN / en-IN]
    L3[Lambda: notifier<br/>Streams consumer]
    CT[SNS caretaker topic]
    DLQ[(SQS dead-letter queue)]
    CW[CloudWatch<br/>logs, EMF metrics,<br/>dashboard, alarms]
    SNS[SNS alerts +<br/>AWS Budget]
  end
  OM[Open-Meteo<br/>forecast API]

  D --> CF
  F -.reports via dispatcher.-> D
  CF -- "/*" --> S3
  CF -- "/api/*" --> APIGW --> L1
  L1 <--> DDB1
  L1 <--> DDB2
  L1 --> DDB3
  L1 -- "parse field report" --> BR
  D -- "voice note, presigned PUT" --> VB
  L1 -- "start job / poll" --> TR
  TR -- "reads audio, writes transcript" --> VB
  DDB2 -- "Streams: open → held" --> L3
  L3 --> CT
  L3 -. "3 failures" .-> DLQ
  L3 --> DDB3
  L1 -- "weather (15 min cache)" --> OM
  EB --> L2 --> DDB1
  L2 --> DDB2
  L1 --> CW
  L2 --> CW
  CW --> SNS
```

**Why this shape**

* **Same-origin `/api/*` through CloudFront.** The web app calls `/api/...`, so there's no hard-coded backend URL, no CORS preflight on every call and one HTTPS certificate. The HTTP API still has CORS enabled for direct use.
* **One "API" Lambda with an internal router** (`apps/api/src/http.ts`). There's one cold start to keep warm, one deploy unit, and the same router runs locally (`local.ts`) and in tests. Lambda's horizontal scaling gives real parallelism, which the race demo uses.
* **The sweeper is a separate Lambda on an EventBridge schedule.** DynamoDB TTL deletes expired items *eventually* (it can take days), so correctness can't depend on it. Holds are reclaimed by (a) the sweeper every minute and (b) lazily, when a hold attempt finds the shelter "full" but holding expired holds.
* **Notifications are driven by the database change, not by the API call.** The API only writes the request; DynamoDB
  Streams turns `open → held` into an event for the notifier. So a hold committed by the plan, by a single dispatcher or by
  a retry all notify the same way, and an SNS outage can never fail or slow a hold. It's the transactional-outbox pattern,
  with the stream as the outbox.
* **Voice goes browser → S3 directly** with a 5-minute presigned PUT, so audio never passes through Lambda or API Gateway
  (payload limits, cost). The API only starts the Transcribe job and polls it.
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
  "version": 17,
  "updatedAt": "2026-12-16T18:00:00Z"
}
```
**Invariant, per shelter and category:** `0 ≤ available[c]` and `available[c] + |holds in c| ≤ capacity[c]`.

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
| Sweeper | `Scan` Shelters, then conditional updates for expired holds only | O(shelters) per minute |
| Notify a caretaker | Stream record (filtered server-side to `open → held`) → `PutItem` claim → `GetItem` shelter → SNS publish | 3 calls per hold |

## Concurrency and failure handling

| Scenario | What happens | Where it's tested |
|---|---|---|
| 100 dispatchers race for 7 beds | Exactly 7 conditional writes succeed; the rest get `NO_BEDS` | `store.contract.test.ts` (memory + dynalite), Playwright, `smoke.sh` on AWS |
| Client retries a hold (timeout, double-click) | Same `Idempotency-Key` → same `holdId` → `attribute_not_exists(holds.#h)` fails → existing hold returned (`replayed: true`) | contract + API tests |
| Same request held at two shelters at once | Both shelter writes may succeed; only one request CAS `open→held` wins; the loser **compensates** by releasing its hold | API test "compensation frees the losing bed" |
| Lambda dies between the shelter write and the request write | The hold has no owner; it expires in 10 min and the sweeper returns the bed (self-healing, no 2PC) | sweeper tests |
| Sweeper and a late "arrived" click race | Both are conditional on `attribute_exists(holds.#h)` on one item, so exactly one wins | "confirm vs sweeper race" test |
| Several sweepers overlap | Reclaim is conditional on the hold still existing and being expired, so each bed is returned once | "reclaimed exactly once" test |
| Shelter staff report walk-ins while holds are being placed | Optimistic concurrency on `version` with bounded retries and jittered backoff | "adjustAvailable … concurrent" test |
| Stale plan committed | Holds are authoritative and plans are advisory: commit returns `REQUEST_NOT_OPEN`/`NO_BEDS` per row, and the UI offers to plan again | "stale plans conflict" test |
| Stream record delivered twice (normal for Streams; also on batch retry) | Notifier leases `notify#holdId` with a conditional put and marks it done after publishing; the second delivery finds it done and skips | `notifier.test.ts` (memory + dynalite) |
| Notifier crashes after taking the lease, before or after publishing | The lease expires after 20 s and the redelivered record takes it over and sends: no lost email, at worst one duplicate (at-least-once by design: exactly-once delivery to an inbox is impossible, and a duplicate "someone is coming" email is the safe failure) | "crash after taking the lease" test |
| Someone scripts the paid endpoints | Throttling, plus hourly quotas → rules fallback / 429 / skipped email; kill switch in DEPLOYMENT.md §4b | quota tests |
| SNS publish fails for one record in a batch | The claim is released, only that record is returned in `batchItemFailures`, Lambda retries it; after 3 tries → SQS DLQ + alarm | `notifier.test.ts` |
| Voice transcription retried, slow or failed | Job name = voice-note id, so a retried start is a no-op (`ConflictException` ignored); the UI polls for up to 2 min, then asks the team to type; a FAILED job's reason is shown | `voice.test.ts`, Playwright voice test |
| Open-Meteo down | 2.5 s timeout → 1 retry → stale cache → labelled fallback; the UI shows "weather offline" | weather tests |
| Bedrock throttled, unavailable or returns bad output | zod validation fails → rules parser; `BedrockIntakeFallback` metric | intake code path |
| DynamoDB throttling or 5xx | SDK v3 standard retry (3 attempts, exponential backoff + jitter) | SDK config |

## Correctness notes (where each guarantee lives in the code)

| Question | Answer | Code | Test |
|---|---|---|---|
| Can a family be split across shelters? | No. A family is one request with one unit of flow; every edge has capacity 1, and min-cost flow with integer capacities has an integral optimum, so the unit goes to exactly one shelter. Family capacity is counted in rooms, and a room must fit the group (`familyRoomMaxPeople`). | `packages/core/src/matcher.ts` (`isCompatible`), `mcf.ts` | `matcher.test.ts` "families: one room each, never split…" |
| Is a family's hold atomic? | Yes. A family takes one room, so its hold is **one** conditional `UpdateItem` on the shelter's item. There is never a multi-write hold to partially fail. | `apps/api/src/store/dynamo.ts` (`placeHold`) | `store.contract.test.ts` |
| Transactions and `TransactionConflict`? | None used. Holds are single-item conditional writes; losers get `ConditionalCheckFailedException`, followed by one consistent read to classify it (replay, full, category missing, or expired holds to reclaim). Throttling is a different error and is retried by the SDK (3 attempts, backoff with jitter). | `dynamo.ts` | 100-way race on both stores; `smoke.sh` on real DynamoDB |
| Does the sweeper update both tables? | Yes. (1) Shelter: `REMOVE holds.H, available += 1 IF holds.H.expiresAtMs < now`; (2) request: `status = open IF status = held AND holdId = H`. A check-in at the same instant is `REMOVE holds.H IF attribute_exists(holds.H)` on the same item, so exactly one of the two wins. | `services/dispatch.ts` (`sweepExpiredHolds`), `dynamo.ts` | "confirm vs sweeper race", "hold expiry: sweeper reopens the request…" |
| One bad record in a stream batch? | `FunctionResponseTypes: [ReportBatchItemFailures]`: only failed records are returned and retried; `BisectBatchOnFunctionError` isolates poison records; after 3 tries → SQS DLQ. Already-sent records are leased `done`, so they never re-send. | `infra/template.yaml` (`NotifierFunction`), `services/notifier.ts` | `notifier.test.ts` |
| Lambda dies between two writes? | Shelter write then request CAS is a saga: if the CAS fails, the hold is released; if the process dies in between, the ownerless hold expires and the sweeper returns the bed. | `services/dispatch.ts` (`holdForRequest`) | "compensation frees the losing bed" |
| Quota checked before paid calls? | Yes. `consumeQuota` (an atomic conditional counter) runs before Bedrock is invoked and before an upload URL is issued; over the cap, no paid call is made. | `app.ts`, `services/intake.ts` | `voice.test.ts` "budget is used up", "caps voice notes" |

## Security

* **IAM:** each Lambda gets CRUD only on its three tables, and Bedrock `InvokeModel` only for Claude Haiku 4.5 ARNs. There are no wildcard admin policies.
* **S3:** fully private with Block Public Access, read only by CloudFront through Origin Access Control, and SSE enabled.
* **Input:** zod strict schemas (unknown fields rejected), a 64 KB body cap, length limits on every string, and enum-validated status filters.
* **Abuse:** API Gateway throttling (50 rps, burst 100). Direct holds are only allowed on `RACE-` sandbox shelters, and demo endpoints can be switched off with `DemoMode=false`.
* **Secrets:** none. Weather needs no key; Bedrock uses the Lambda role. `.env` files are git-ignored and only `.env.example` ships.
* **Privacy:** no names or phone numbers are collected, only an approximate location and a landmark. Events expire after 30 days. Voice notes and transcripts are deleted by an S3 lifecycle rule after 1 day; the presigned upload URL is valid for 5 minutes and only for one object key. The caretaker topic is encrypted with the AWS-managed SNS key.
* **Known gap:** there is no authentication on dispatcher actions, so judges can try the product without signing in. For production, put Cognito (or IAM Identity Center for staff) in front of every non-GET route. See README → Known limitations.
