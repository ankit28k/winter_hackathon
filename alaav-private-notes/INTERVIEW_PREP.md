# Interview prep: questions an Amazon engineer is likely to ask, answered from the code

Every answer points at the file that implements it. If you can't explain a line, read that file before the interview.

---

### 1. "A family of 3 and a family of 4 are waiting. How does min-cost flow avoid splitting a family across shelters, and what happens to optimality if capacity is in beds?"

**What the code does** (`packages/core/src/matcher.ts`, `isCompatible`):
- Family capacity is counted in **family rooms**, not beds. One family uses one room, whatever its size, as long as the group
  fits the shelter's `familyRoomMaxPeople` (default 6). That's a *compatibility filter* on edges, not a capacity.
- Every request is a node with one unit of supply (`S → request`, cap 1), and every outgoing edge has cap 1. Min-cost flow
  with integer capacities has an **integral optimal solution**, and successive shortest paths only ever push whole units, so a
  request's single unit goes to exactly one shelter. A family can't be split.

**If capacity were individual beds** (a family of 4 needs 4 beds in the same shelter), the request would have demand 4 that
must go to one node. That's an *unsplittable flow* / generalized assignment problem, NP-hard in general (it contains bin
packing). The options would be a MILP solver, a greedy-by-size heuristic with an approximation bound, or what we did:
model the real unit of allocation. Delhi family shelters allocate *rooms/spaces per family*, so rooms are the honest model
and keep the problem polynomial. Tested in `matcher.test.ts` ("families: one room each, never split…").

### 2. "Fifty teams hit a 5-bed shelter at once on real DynamoDB. What do the 45 losers get? How do you tell 'full' from a transient conflict?"

**No transactions are involved.** A hold is one `UpdateItem` on one item (`apps/api/src/store/dynamo.ts`, `placeHold`):
`SET available.men = available.men - 1, holds.H = :hold IF available.men >= 1 AND attribute_not_exists(holds.H)`.
- DynamoDB serialises writes to a single item, so exactly five conditions succeed and the other 45 get
  **`ConditionalCheckFailedException`**. `TransactionConflict` only exists for `TransactWriteItems`, which we deliberately
  don't use: it costs twice the write units and conflicts under contention, which is exactly when we need it least.
- To say *why* it failed, the code then does one strongly consistent `GetItem`: hold `H` present → an idempotent retry
  (200, `replayed`); category capacity 0 → `CATEGORY_NOT_OFFERED`; expired holds present → reclaim them and try once more;
  otherwise → `NO_BEDS` (409).
- Throttling (`ProvisionedThroughputExceeded`/`ThrottlingException`, rare on on-demand at this rate) is a different error,
  retried by SDK v3 standard retry (3 attempts, exponential backoff with jitter). The only optimistic-concurrency path
  (staff bed adjustments, `adjustAvailable`) retries up to 10 times with full jitter, because N writers need up to N rounds.
- **Honest limit:** the race tests run on dynalite, which serialises per item like DynamoDB but isn't DynamoDB.
  `scripts/smoke.sh` repeats the race on real DynamoDB through API Gateway after every deploy.
- **Hot partition:** one shelter is one item. DynamoDB allows about 1,000 writes per second per partition; a shelter gets
  a few holds a minute. If it ever mattered, the counter would be sharded per category.

### 3. "The notifier sends the email, then crashes before writing the dedup marker. What happens?"

`apps/api/src/services/notifier.ts`. Exactly-once delivery to an email inbox is impossible, so the choice is which failure
to accept. We chose **at-least-once with deduplication**:
1. Acquire a **lease** on `notify#<holdId>` with a conditional put (`attribute_not_exists` OR an expired pending lease).
2. Publish to SNS.
3. Mark the lease `done`.

- Crash between 2 and 3 (your question): the lease stays `pending` and expires after 20 s. The stream redelivers the
  record, the retry takes over the lease and sends again, so the caretaker gets a **duplicate**. For "someone is coming
  to your shelter", a duplicate is safe and a lost message is not.
- Crash between 1 and 2: same takeover, so **no lost email**. (The first version only had a claim, which *would* have
  lost it. The lease fixed that.)
- Duplicate stream records after 3: `done`, so skipped.
- SNS error: release the lease, return that record in `batchItemFailures` (partial batch response), and Lambda retries
  only that record; after 3 attempts it goes to the SQS DLQ with an alarm. `BisectBatchOnFunctionError` isolates poison records.
- Tested: "a crash after taking the lease but before sending does not lose the email" (fake clock, both stores).

### 4. "Your unauthenticated endpoint calls Transcribe and Bedrock. A script hits it 10,000 times. The budget alarm only emails you. How do you stop the bleed?"

Layers, from outermost in (`infra/template.yaml`, `apps/api/src/app.ts`):
1. **API Gateway stage throttling:** 20 requests/s steady, burst 60. That bounds Lambda and API Gateway cost
   (worst case about $3/day if saturated nonstop).
2. **Hourly quotas shared by all Lambdas,** as an atomic DynamoDB counter per fixed window (`consumeQuota`): Bedrock 120
   calls/h (over the cap, intake uses the rules parser and says so), voice notes 20/h (429), caretaker emails 60/h
   (skipped and logged). Worst-case paid-AI spend is therefore bounded: Bedrock ≈ 120 × ~$0.0015 ≈ $0.18/h, and Transcribe
   ≈ 20 × 30 s × $0.024/min ≈ $0.24/h, so about **$10/day under a sustained attack**.
3. **S3 presigned POST** with `content-length-range ≤ 2 MB` and a fixed content type, valid 5 minutes for one key, so the
   upload URL can't be reused to store large files. Objects expire after 1 day.
4. **Kill switch (seconds):** `aws lambda put-function-concurrency --function-name <ApiFunction> --reserved-concurrent-executions 0`
   throttles every request immediately; undo it with `delete-function-concurrency`. Or redeploy with `DemoMode=false`,
   lower quotas, or `BedrockModelId=""`.
5. Budget alerts at 50% actual and 100% forecast tell you to use step 4.

Production would put Cognito (staff accounts) in front of all write routes. It's left out on purpose so judges can try the
app without an account, and the rest of this list is what makes that safe enough for a few days.

### 5. "Why batch min-cost flow instead of online matching? What happens to vans already dispatched when a risk-90 report arrives?"

- Reports *do* arrive online, but dispatch decisions come in rounds: a control room sends vans out in waves, and on a surge
  night there are dozens of open reports at once. Batch optimisation over the current queue beats any online greedy rule
  when supply is scarce (benchmark: first come leaves 26 critical people unsheltered at 1,000 reports; the optimiser 0).
- **Held beds are never re-planned.** A hold decrements `available` atomically, so the next plan simply doesn't see that
  bed, and `buildPlan` only takes `open` requests. Already-dispatched people keep their beds, with no preemption and no
  flapping. Preempting a van already en route would cost more than it saves.
- When a report arrives after a plan, the console says "1 new report since this plan, including critical. Plan again",
  and planning again places the new person among the beds still free. Re-planning 60 × 30 takes about 6–20 ms.
- Online alternatives (ranking-style online bipartite matching) have competitive-ratio guarantees, but those assume you
  must decide immediately on each arrival. Here we can wait a few seconds for the next round, so the offline optimum per
  round is the better tool.

---

### 6. "Your hold writes two tables without a transaction. Lambda dies between them, or the sweeper dies halfway. Walk me through recovery."

**Why two writes and not `TransactWriteItems`** (`apps/api/src/services/dispatch.ts`, `holdForRequest`): a transaction
across Shelters and Requests would be atomic, but every hold on a shelter would then conflict with every other hold on
the same item (`TransactionCanceledException`, reason `TransactionConflict`), and it costs twice the write units. Under
the 50-dispatcher race that is the worst behaviour. So the hold is a saga: ① conditional write on the shelter item
(the whole critical section), ② compare-and-set on the request (`open → held IF status = open`), and if ② loses, undo ①.

**What can be left behind, and who repairs it.** The sweeper (`sweepExpiredHolds`, every minute) is a reconciler: it
reads the current state of both tables and fixes whatever is inconsistent. It keeps no memory of earlier runs.
- *Lambda died after ①:* a hold that no request points at. After a 60 s grace (longer than any in-flight ②) it is
  released as an orphan, so the bed is back within about 2 minutes rather than 10.
- *Sweeper returned an expired bed, then died before reopening the request:* the request says `held`, but its hold is
  gone. The next sweep reopens it. The bed is not returned twice, because the return was conditional on the hold existing.
- *Van arrived; check-in removed the hold, but the request write failed:* without more information this looks exactly
  like the previous case, and reopening would put a sheltered person back in the queue. So check-in records
  `confirmed[holdId]` **in the same conditional write** that removes the hold. The sweeper sees it and finishes the
  check-in (`sheltered`). Records are pruned after 48 h.
- *Two sweepers, or a retried sweep:* every write is conditional on the state it repairs, so the second run changes nothing.
- *One step throttled:* each step has its own `try/catch`; failures are counted (`SweepErrors` metric, alarm at ≥ 5 for
  10 min) and retried on the next tick, and the rest of the sweep still runs.

Tested in `apps/api/test/sweeper.test.ts` on both stores, with a store proxy that throws `ThrottlingException` at the
exact step: "sweep returned the bed but crashed before reopening…", "check-in recorded but the request write failed…",
"API died between the two writes…".

### Other likely questions (short answers)

| Question | Answer |
|---|---|
| Complexity of your min-cost flow? | Successive shortest paths with Dijkstra and Johnson potentials: R augmentations × O(E log V), where E = O(R·S). Early exit when the sink is settled, with potentials capped at dist(t). 1,000 × 200 in about 1.5 s; the demo night in about 6–20 ms. (`mcf.ts`) |
| Why Dijkstra on a residual graph with negative edges? | Reduced costs c + π(u) − π(v) stay ≥ 0 after each augmentation if π += min(dist, dist(t)). All forward costs start ≥ 0, so π = 0 is a valid start. |
| How did you know it's optimal? | Objective equals exhaustive search on 200 random small instances, and the flow equals brute-force assignment on 300 (`matcher.test.ts`, `mcf.test.ts`). |
| The hold expires just as the person arrives? | Expiry makes a hold *reclaimable*, not gone. Confirm (`REMOVE holds.H IF attribute_exists`) and reclaim (`… AND expiresAtMs < now`) are conditional writes on the same item, so exactly one wins. Tested ("confirm vs sweeper race"). |
| Why not DynamoDB TTL for hold expiry? | TTL deletes are "typically within a few days", which is fine for housekeeping and wrong for correctness. The sweeper runs every minute, and a hold attempt also reclaims lazily. |
| Pagination? | Every Scan and Query loops on `LastEvaluatedKey` (`dynamo.ts`). Shelters are about 200 items; requests are queried by status through the GSI. |
| GSI eventual consistency during planning? | The plan may miss a request created milliseconds ago or include one just held. That's harmless: plans are advisory, holds are authoritative, and commit returns `REQUEST_NOT_OPEN`/`NO_BEDS` per row. |
| Why Bedrock if rules already parse Hinglish? | Rules can't read negation or context: "nashe mein nahi hai" (not drunk) still matches "nashe". Bedrock is the primary reader, the rules are the fallback and a second opinion, and disagreements are shown for a human to check. Tested with exactly that sentence. |
| Van times are straight lines? | Yes: haversine × 1.35 road factor at 22 km/h plus 4 min handover. The UI labels them "~N min (est.)". The Yamuna bridges make east–west trips worse than estimated. Next step: Amazon Location route matrices for the top-k shelters per request. |
| Why one CloudFormation stack? | One-command deploy and teardown for a hackathon, and rollback is atomic. In production, data (tables, buckets) would go in a separate stack with `DeletionPolicy: Retain`, so a bad web deploy can never touch the tables. |
| What did the emulator not prove? | Real DynamoDB latency and throttling, Streams wiring, IAM and S3 CORS. `smoke.sh` covers them on AWS: the 40-way race on the real table, one hold that must reach SNS through the stream, a 2.1 MB upload S3 must reject, and (with `SMOKE_EXPIRY=1`) a real expiry swept by the scheduled Lambda. |
| A family is one place but five people. Which do you report? | Both. "Reports given a place" is what capacity limits; "people sheltered" is what matters. The plan screen and README show people counts (critical people left outside: 4 of 10 first come vs 0 of 10). |
| The weather cache? | 15 minutes, per warm Lambda container, not shared. A cold container fetches again. At a few calls an hour that is fine; a shared cache would live in DynamoDB. |
