# API reference

Base URL: `https://<cloudfront-domain>/api` in production (same origin as the app), or `http://localhost:8787` locally
(the Vite dev server also proxies `/api`). JSON in, JSON out. Examples below are real responses from the local server.

**Conventions**

* **Errors** always look like `{ "error": { "code": "NO_BEDS", "message": "…", "details": … } }`.
  Codes: `VALIDATION_FAILED` 400, `INVALID_JSON` 400, `PAYLOAD_TOO_LARGE` 413, `*_NOT_FOUND` 404, `METHOD_NOT_ALLOWED` 405,
  `NO_BEDS` / `REQUEST_NOT_OPEN` / `INCOMPATIBLE` / `HOLD_LOST` / `OUT_OF_BOUNDS` / `CONCURRENT_UPDATE` 409, `INTERNAL` 500.
* **Validation** uses zod strict schemas: unknown fields are rejected, and `details` lists each bad field path.
* **Idempotency:** `POST /requests` and `POST /requests/:id/hold` accept an `Idempotency-Key` header (8–120 chars). A retry with the same key returns the original result (`200`, `Idempotent-Replayed: true` or `"replayed": true`) and never creates a second report or holds a second bed.
* **Rate limiting:** API Gateway stage throttling, 20 req/s steady and 60 burst, plus hourly caps on paid work (Bedrock 120, voice 20, caretaker emails 60). The limits are parameters in `infra/template.yaml`.
* **Provenance:** on AWS every response carries `x-alaav-runtime: aws-lambda`, `x-alaav-region`, `x-alaav-request-id` and `server-timing`.
* **Authentication:** none in demo mode, so judges don't need to sign in. See ARCHITECTURE.md → Security for the production plan.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness and enabled features (`voice`, `bedrock`, `demo`) |
| GET | `/weather` | Current Delhi conditions, overnight minimum and next sunrise (Open-Meteo, cached) |
| GET | `/shelters` | All shelters with free beds and active holds |
| GET | `/shelters/:id` | One shelter (strongly consistent read) |
| POST | `/shelters/:id/adjust` | Shelter staff report walk-ins (−) or check-outs (+) |
| GET | `/requests?status=open,held` | Reports, highest risk first; risk recalculated with current weather |
| POST | `/requests` | Create a field report (idempotent) |
| GET | `/requests/:id` | One report |
| POST | `/requests/:id/hold` | Hold a bed at a shelter for this report (idempotent) |
| POST | `/requests/:id/arrive` | Person checked in: the hold becomes an occupied bed |
| POST | `/requests/:id/release` | Give the bed back; the report goes back to waiting |
| POST | `/requests/:id/decline` | Person refused shelter (releases any hold) |
| POST | `/requests/:id/cancel` | Duplicate or person not found (releases any hold) |
| POST | `/intake/parse` | Free text → structured intake + risk preview (Bedrock, with rules fallback) |
| POST | `/intake/voice` | Get a presigned S3 upload URL for a voice note |
| POST | `/intake/voice/:id/transcribe` | Start the Amazon Transcribe job (idempotent) |
| GET | `/intake/voice/:id` | Poll: `processing`, `failed` (with reason) or `done` (transcript + parsed intake + risk) |
| POST | `/allocations/plan` | Optimal (min-cost flow) and first-come plans for every waiting report; optional what-if with closed shelters |
| POST | `/allocations/commit` | Hold the beds of a plan; per-row outcome |
| GET | `/events?limit=25` | Tonight's audit log, newest first |
| GET | `/stats` | Bed totals and request counts |
| POST | `/sweep` | Run the expiry sweeper now (EventBridge also runs it every minute) |
| POST | `/demo/reset` | Reseed the illustrative demo night: `{"scenario":"surge"}` (default: 60 reports / 74 people, 32 free places) or `"calm"` (DemoMode only) |
| POST | `/demo/race` | Create a `RACE-` sandbox shelter for the concurrency demo |
| POST | `/shelters/:id/holds` | Low-level hold, **sandbox shelters only** |
| DELETE | `/demo/race/:id` | Remove a sandbox shelter |

### POST /requests
```http
POST /requests
Idempotency-Key: team-alpha-report-0042
Content-Type: application/json

{ "category": "men", "location": { "lat": 28.6681, "lng": 77.2291 }, "landmark": "Kashmere Gate ISBT flyover",
  "flags": { "elderly": true, "noBlanket": true, "medical": true }, "reportedBy": "Team Alpha" }
```
Validation: `category` ∈ men|women|family; `groupSize` 1–12; `approxAge` 0–110; lat/lng in range; `landmark` ≤ 120 chars;
`notes` ≤ 1000 chars; `flags` booleans only.

`201 Created` (a replay returns `200` with `Idempotent-Replayed: true`):
```json
{
  "requestId": "R-687708595392df8e", "status": "open", "category": "men", "groupSize": 1,
  "location": { "lat": 28.6681, "lng": 77.2291 }, "landmark": "Kashmere Gate ISBT flyover",
  "flags": { "elderly": true, "medical": true, "noBlanket": true, "child": false, "wetClothing": false,
             "intoxicated": false, "pregnant": false, "wheelchair": false },
  "risk": {
    "score": 84, "band": "CRITICAL", "effectiveTempC": 3.1, "exposureHours": 14,
    "factors": [
      { "label": "Cold stress (feels like 3.1°C)", "points": 37.2 },
      { "label": "14 h until sunrise", "points": 15 },
      { "label": "Illness / injury / breathing trouble", "points": 12.5 },
      { "label": "Elderly (60+)", "points": 10.7 },
      { "label": "No blanket / inadequate cover", "points": 9 }
    ],
    "weather": { "temperatureC": 5, "windKmh": 8, "source": "fallback", "observedAt": "…" }
  },
  "reportedBy": "Team Alpha", "createdAt": "…", "updatedAt": "…"
}
```

### POST /requests/:id/hold
```http
POST /requests/R-687708595392df8e/hold
Idempotency-Key: hold-0042-dl008

{ "shelterId": "DL008", "dispatcher": "Console" }
```
`201`:
```json
{ "status": "HELD", "requestId": "R-687708595392df8e", "shelterId": "DL008",
  "holdId": "H-dc3b95377e38db173411", "expiresAt": "2026-12-16T09:04:23.467Z", "replayed": false }
```
`409` when the shelter has no free bed of that category:
```json
{ "error": { "code": "NO_BEDS", "message": "Hold failed: NO_BEDS" } }
```
Other 409s: `REQUEST_NOT_OPEN` (another dispatcher already acted), `INCOMPATIBLE` (wheelchair user and shelter without access),
`CATEGORY_NOT_OFFERED`.

### POST /requests/:id/arrive
`200` with the request (`status: "sheltered"`). It's idempotent: arriving twice returns the same result.
`409 HOLD_LOST` means the hold expired *and* the sweeper already returned the bed; the request goes back to `open`.
An expired hold that hasn't been swept yet can still be confirmed, because nobody else can have that bed until it's reclaimed.

### POST /intake/parse
```json
{ "text": "Ek aurat aur 2 bacche, Nizamuddin dargah ke paas, kambal nahi" }
```
`200`:
```json
{ "category": "family", "groupSize": 3, "landmark": "Nizamuddin dargah", "parser": "rules",
  "flags": { "child": true, "noBlanket": true, "elderly": false, "medical": false, "wetClothing": false,
             "intoxicated": false, "pregnant": false, "wheelchair": false },
  "evidence": ["child ← \"bacche\"", "noBlanket ← \"kambal nahi\"", "group of 3",
               "category family ← child/group/family mention", "landmark ← \"Nizamuddin dargah\""],
  "risk": { "score": 72, "band": "CRITICAL", "…": "…" } }
```
`parser` is `"bedrock"` when `BEDROCK_MODEL_ID` is set and the call succeeds; then the response also has `modelId` and
`disagreements`, e.g. `[{ "field": "intoxicated", "rules": "yes", "bedrock": "no" }]` for "nashe mein nahi hai".
When Bedrock is configured but not used, `fallbackReason` says why (`AccessDeniedException`, `HourlyQuotaReached`,
`InvalidModelOutput`, …).

### Voice notes
```http
POST /intake/voice
{ "contentType": "audio/webm;codecs=opus" }
```
`201` → `{ "id": "3f2a…-webm", "upload": { "url": "https://<voice-bucket>.s3…", "fields": { "key": "…", "Content-Type": "audio/webm", "Policy": "…", "X-Amz-Signature": "…" } }, "contentType": "audio/webm", "maxBytes": 2000000, "expiresIn": 300 }`.
The browser then `POST`s a multipart form with every field plus `file` to `upload.url`. S3 rejects files over 2 MB or of a
different type. Accepted types: webm, ogg, mp4, mpeg, wav. Without a voice bucket (local dev) the voice routes return
`501 VOICE_DISABLED`; over the hourly cap they return `429 VOICE_QUOTA`.

`POST /intake/voice/:id/transcribe` → `202 { "id": "…", "status": "processing" }`. Retries use the same job name and consume start-attempt quota.

`GET /intake/voice/:id`:
```json
{ "id": "3f2a…-webm", "status": "done", "languageCode": "hi-IN", "seconds": 14.2,
  "transcript": "एक बुजुर्ग आदमी कश्मीरी गेट के पास, कपड़े भीग गए हैं, कंबल नहीं है",
  "intake": { "category": "men", "landmark": "कश्मीरी गेट", "parser": "bedrock",
              "flags": { "elderly": true, "wetClothing": true, "noBlanket": true, "…": false },
              "risk": { "score": 81, "band": "CRITICAL", "…": "…" } } }
```
Other states: `{ "status": "processing" }` and `{ "status": "failed", "reason": "…" }` (including "No speech was recognised").

### POST /allocations/plan
Body (optional): `{ "maxTravelMinutes": 60, "requestIds": ["…"], "closedShelterIds": ["DL008"] }`.
With `closedShelterIds` the response also has
`"whatIf": { "closedShelterIds": ["DL008"], "bedsLost": 2, "plan": { …same shape as optimal… }, "bumped": ["DEMO-031"], "moved": [{ "requestId": "DEMO-004", "from": "DL008", "to": "DL016", "extraMinutes": 6.4 }] }`.
```json
{
  "planId": "P-45c69ca8-…", "computedAt": "…", "weather": { "…": "…" },
  "optimal": {
    "algorithm": "min-cost-flow",
    "assignments": [ { "requestId": "DEMO-001", "shelterId": "DL002", "category": "men",
                       "travelMinutes": 5.3, "weightedCost": 14.6 } ],
    "unassigned": [ { "requestId": "DEMO-017", "reason": "Beds in range went to higher-risk people" } ],
    "metrics": { "requests": 34, "served": 33, "servedCritical": 14, "criticalTotal": 14, "riskServed": 2229,
                 "riskTotal": 2290, "totalTravelMinutes": 427.1, "meanTravelHighRisk": 12.9, "maxTravelMinutes": 52.8,
                 "weightedTravel": 993, "medicalAtDesk": 7, "medicalServed": 10, "computeMs": 6.56 }
  },
  "greedy": { "algorithm": "greedy-fcfs", "…": "same shape" }
}
```
Plans are advisory and are not stored. Holds are what count.

### POST /allocations/commit
```json
{ "planId": "P-45c69ca8-…", "dispatcher": "Console",
  "assignments": [ { "requestId": "DEMO-001", "shelterId": "DL002" } ] }
```
`200`:
```json
{ "planId": "P-45c69ca8-…", "held": 32, "conflicts": 1,
  "outcomes": [ { "status": "HELD", "requestId": "DEMO-001", "shelterId": "DL002", "holdId": "H-…",
                  "expiresAt": "…", "replayed": false },
                { "status": "NO_BEDS", "requestId": "DEMO-009", "shelterId": "DL004" } ] }
```
Each row is held with the idempotency key `planId:requestId`, so recommitting the same plan is safe. A request listed twice
gets `400 DUPLICATE_REQUEST`. Parallelism is capped at 8 concurrent holds.

### POST /shelters/:id/adjust
`{ "category": "men", "delta": -2 }` → the updated shelter. It returns `409 OUT_OF_BOUNDS` if the result would go below 0
free, or above capacity once current holds are counted. It uses optimistic concurrency on `version`.

### GET /stats
```json
{ "shelters": 30,
  "beds": { "men": { "capacity": 1750, "free": 29, "held": 1 }, "women": { "capacity": 255, "free": 7, "held": 0 },
            "family": { "capacity": 118, "free": 6, "held": 0 } },
  "requests": { "open": 34, "held": 1, "sheltered": 0, "declined": 0, "cancelled": 0 } }
```

## Simulation and capacity

POST /allocations/plan accepts `{"coldWave":true}` in demo mode, optionally with closedShelterIds. The response uses manual weather (3°C, 9 km/h, 8 h until sunrise), coldWave=true and a SIM- plan ID. Commits reject this prefix. This is a UI safety guard, not proof of plan origin. The API accepts caller-provided assignments and validates holds individually. Group sizes above one require family rooms. Manual holds enforce the same size and accessibility constraints as the planner. Hold IDs include the report and shelter as well as the retry key. Start attempts and voice presigns have independent hourly counters. A failed transcription start returns 502 TRANSCRIBE_START_FAILED.
