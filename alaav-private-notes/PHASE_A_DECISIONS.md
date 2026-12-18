# Phase A — decisions (locked 16 Dec 2026, 14:00 IST)

The hackathon opened at 08:00 IST on 16 Dec 2026, so this planning and the implementation happened on the same day. No code
was written before the start time.

## 1. My reading of the hackathon

* **Theme:** "Make winter easier for someone or give people a new way to celebrate the season." Teams pick their own problem statement.
* **Judged on:** idea and impact, meaningful AWS use, design and usability, implementation quality, and a demo video of at most 3 minutes (no live Q&A).
* **Must submit:** a public GitHub repo, a YouTube video under 3 minutes and a short write-up. Every member needs AWS Builder Center student verification, and AI coding tools must be disclosed.
* **Rules I treat as binding:** build only after the start; one complete feature beats five half-built ones; the video must show the real product and real AWS usage; don't claim anything that isn't demonstrated.
* **Separate goal:** Top-10 Amazon fast-track interview shortlist (2027/2028 graduates). So the project should show ownership, DSA, concurrency, databases, distributed systems, AWS and AI/ML. Neither a win nor an interview is guaranteed.
* **Before submitting,** re-read the official rules page yourself. This plan uses the brief exactly as given and does not re-verify it.

## 2. Ideas considered and the weighted scores

Weights: originality 15%, impact 15%, technical depth 20%, AWS 15%, 4-day feasibility 15%, demo 10%, Amazon SDE value 10%.
The scores are my judgement calls. The weighted column is computed by `scripts/score_ideas.py`, not typed in by hand.

| # | Idea | Orig 15% | Impact 15% | Tech 20% | AWS 15% | 4-day 15% | Demo 10% | SDE 10% | Weighted /10 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Alaav — cold-night rescue dispatch & shelter bed allocation (NEW; evolves SardiSaathi + Blanket Run) | 9 | 9 | 9 | 9 | 8 | 9 | 10 | **8.95** |
| 2 | SardiSaathi — shelter/volunteer coordination (as supplied) | 6 | 8 | 8 | 8 | 8 | 7 | 9 | **7.70** |
| 3 | KohraRoute — highway fog risk forecasting | 7 | 8 | 8 | 7 | 5 | 7 | 7 | **7.05** |
| 4 | Blanket Run — blanket donation pickup/drop routing (VRP) | 6 | 7 | 8 | 7 | 6 | 7 | 8 | **7.00** |
| 5 | Hostel Geyser Slots — hot-water slot scheduling | 7 | 5 | 7 | 7 | 8 | 7 | 7 | **6.85** |
| 6 | Shaadi Seating Solver — constrained seating | 6 | 5 | 8 | 6 | 8 | 8 | 7 | **6.85** |
| 7 | PalaShield — field frost prediction | 7 | 7 | 8 | 7 | 5 | 6 | 7 | **6.80** |
| 8 | Kohra Connections — fog-delayed train missed-connection risk | 8 | 7 | 8 | 7 | 4 | 6 | 7 | **6.80** |
| 9 | Midnight Express — multiplayer winter mystery | 7 | 3 | 8 | 8 | 5 | 8 | 8 | **6.65** |
| 10 | MehfilLedger — wedding/trip expense min-cash-flow | 5 | 5 | 7 | 7 | 8 | 7 | 7 | **6.55** |
| 11 | Shaadi Season Vendor Crunch — wedding-date vendor scheduling | 6 | 5 | 8 | 6 | 7 | 6 | 7 | **6.50** |
| 12 | Clear Air Window — best outdoor hours from AQI forecast | 4 | 7 | 6 | 7 | 8 | 7 | 5 | **6.30** |
| 13 | Angeethi Alert — indoor coal-brazier CO risk nudges | 9 | 8 | 5 | 6 | 6 | 5 | 4 | **6.25** |
| 14 | Fog Mode — low-visibility driving assistant | 6 | 7 | 6 | 6 | 6 | 7 | 5 | **6.15** |
| 15 | Chilla Kalan Power Planner — Kashmir outage + heating fuel planning | 8 | 7 | 6 | 6 | 5 | 5 | 5 | **6.10** |
| 16 | Andaaz Se — (official) estimation assistant, interpreted | 5 | 5 | 5 | 6 | 8 | 6 | 5 | **5.70** |
| 17 | Secret Santa, Sorted — constrained derangement | 3 | 3 | 6 | 5 | 9 | 6 | 6 | **5.40** |

### The top four, in more detail

**Alaav (selected).** A night-time dispatch console for night-shelter outreach. It decides *which waiting person gets which free bed*, and holds that bed safely while several teams act at once.
* *Why it's unique:* other teams will build dashboards or chatbots about cold weather. This one is an operations system with real invariants: a bed can't be given twice, and critical people get beds first.
* *What other teams might build:* fog maps, AQI windows, blanket-donation forms, LLM wrappers. Ours combines an optimisation algorithm with concurrency guarantees.
* *Technical centerpiece:* (1) min-cost-flow allocation weighted by risk; (2) bed holds on DynamoDB that can't be double-booked, using single-item conditional writes, idempotency keys and TTL holds with a sweeper; (3) an explainable risk model. All three are achievable in four days because each piece is small and testable. **All are now built and tested.**
* *Biggest risks:* (a) demo data has to be realistic without pretending to be official, so it's labelled illustrative; (b) the impact is hard to prove without a real NGO pilot, so the write-up says so; (c) Bedrock model access, mitigated by a deterministic fallback parser.
* *Data:* Open-Meteo forecast (free, no key), shelter locations and capacities (illustrative demo set modelled on Delhi's "Rain Basera" network), field reports (scripted for the demo).
* *AWS:* API Gateway HTTP API, Lambda, DynamoDB, EventBridge, S3 + CloudFront, Bedrock, CloudWatch, SNS, Budgets, IAM, SAM.
* *Showing the depth:* a live comparison against first-come-first-served, a live "50 requests, 5 beds" race, a CloudWatch dashboard of conditional-check failures, and test counts.

**SardiSaathi (as supplied).** Same domain, but it's framed around volunteer coordination and bed booking. It lacks the allocation optimiser and the risk model, so it scores lower on depth and originality. Alaav absorbs its best part (concurrency-safe reservations).

**KohraRoute.** A fog forecast for highway segments. The impact is high, but the ML has to be credible: there's no good open labelled dataset of segment visibility, and four days isn't enough to validate a forecast honestly. It's the highest *execution* risk.

**Blanket Run.** Routing vehicles to pick up and drop blankets (a VRP). It's a nice algorithm, but a weaker story than saving lives on cold-wave nights. Its vehicle routing is a natural future extension of Alaav.

## 3. Problem statement

On cold-wave nights in Delhi, rescue teams and helplines find people sleeping rough and must get them into one of the city's
197 permanent night shelters fast. Dispatch is manual: someone phones shelter caretakers to ask about free beds. Two
teams can send people to the same last bed, beds are handed out first come first served instead of by how dangerous the
night is for each person, and a hold made by phone never expires, so beds stay "reserved" for people who never arrive.
Outreach workers also report that people refuse shelters, so the next best option should come quickly.

**Primary user:** the night-shift dispatcher at a shelter-management control room or NGO helpline.
**Secondary users:** field outreach teams (they file reports) and shelter caretakers (they report walk-ins and check-outs).

**Pain points the product addresses directly:**
1. "Which of these 40 reports do I act on first?" → a risk score with an explanation, recalculated as the night gets colder.
2. "Where do I send them?" → one plan for everyone at once that gives the closest beds to the highest-risk people.
3. "Is the bed still free when the van arrives?" → atomic holds that expire, with no double-booking.
4. "Did the person arrive, refuse, or vanish?" → arrive, decline and release actions, with an audit trail.

## 4. ML and AI strategy (decision: no custom training)

* **The risk model is deterministic** (wind chill + exposure hours + vulnerability weights). It's explainable, monotonic (tested) and needs no labels. There's no public labelled dataset of cold-exposure outcomes for rough sleepers in India, so a trained model would be curve-fitting to invented labels. Saying that openly is stronger than faking a SageMaker job.
* **Bedrock (Claude Haiku 4.5) is used for inference only.** It turns messy Hinglish field messages into structured intake through Converse with forced tool use, and the output is validated with zod. The rules parser runs alongside it: its flags are merged in so the LLM can add facts but not erase them, and it takes over entirely if Bedrock fails. *This is inference, not training,* and the docs say so.
* **No fine-tuning.** The extraction task is small and well-specified; prompting plus schema validation is enough.
* **Future, with real data:** once an NGO shares de-identified outcome data (who was found in distress, at what temperature), a calibrated logistic or GBM model could replace the weights. A SageMaker training job (ml.m5.large, scikit-learn container, data in S3) would fit that, and the training plan is in `docs/ALGORITHMS.md`.

## 5. Stack (from your existing skills)

| Layer | Choice | Why |
|---|---|---|
| Frontend | React 18 + Vite + TypeScript, react-leaflet | You know React; Vite builds a static bundle for S3/CloudFront. Next.js adds SSR you don't need. |
| Backend | Node.js 22 + TypeScript on Lambda (one router, no Express) | Same language end to end; the core algorithms are shared by the API, web and tests. |
| Database | DynamoDB (on-demand) | Atomic conditional writes on one item are exactly the primitive bed holds need. It's serverless, with no idle cost (RDS would bill ~24/7). |
| AI | Amazon Bedrock (Claude Haiku 4.5, global inference profile from ap-south-1) | Cheap, fast extraction; no training required. |
| IaC | AWS SAM | It's the shortest path for a Lambda + HTTP API stack. |
| Tests | Vitest, dynalite (in-process DynamoDB), Playwright | Real conditional-write semantics run in CI without an AWS account. |

Not used, on purpose: Java/Spring (your preference), Cognito (judges must not need to log in), RDS (idle cost and a VPC for a
key-value access pattern), SageMaker (no labelled data, see above), and Step Functions (the hold saga is two steps plus a
self-healing timeout, so a state machine would be ceremony).

## Sources for the problem context

* The Tribune: DUSIB runs 197 permanent night shelters (153 for men, 17 for women, 19 for families and children, 8 for special categories). https://www.tribuneindia.com/news/delhi/govt-sets-up-250-winter-shelters-for-homeless
* DUSIB publishes per-shelter pages with code, name, capacity, type and purpose, e.g. https://www.delhishelterboard.in/occupancy-report/ns-detail.php?nsid=50 (the importer's template uses three such rows).
* Outlook India: Delhi runs about 195 permanent night shelters, including some only for women and some for families. https://outlookindia.com/national/homelessness-and-winter-blues-how-cold-wave-spells-disaster-for-delhi-s-homeless-news-251944
* The Quint: rescue teams reported roughly 1,167 people refusing to move to night shelters (fear of theft, lack of space, brawls). https://www.thequint.com/news/india/delhi-homeless-shelter-prefer-roadside-cold
* IDR Online: roughly eight homeless people died per day in Delhi in January 2024. https://idronline.org/article/urban/the-toll-of-coldwaves-on-urban-homeless-populations/
* AWS: Claude models are reachable from ap-south-1 through cross-Region inference profiles. https://aws.amazon.com/blogs/machine-learning/amazon-bedrock-expands-claude-model-availability-to-india-cross-region-inference/

## 6. Decisions after the external review (16 Dec, afternoon)

A review of the first build raised five points. What changed:

| Review point | Decision | Why |
|---|---|---|
| The default demo had more beds than people, so the optimiser's best win was invisible | **Adopted.** The default is now a cold-wave surge (60 people, 32 beds); the plan screen leads with "critical people left outside: first come vs Alaav" | The algorithm's value is *who* gets scarce beds; the demo must show scarcity |
| Bedrock use looked thin | **Adopted, as voice intake.** S3 → Amazon Transcribe (hi-IN/en-IN) → Bedrock → triage card | Field workers in the cold speak rather than type; this deepens AWS AI use where it helps the user |
| Option B: a Strands agent for "why" and "what if" | **Not adopted; replaced with deterministic features.** "Why this bed?" and "what if a shelter closes?" are computed from the optimiser | Both questions have exact answers. An agent adds a runtime, latency and the risk of a fluent but wrong explanation, which is the "LLM wrapper" impression to avoid |
| Option C: SNS caretaker dispatch | **Adopted, as an event-driven pipeline.** DynamoDB Streams → notifier Lambda → SNS (email), claim-once, partial-batch retries, SQS DLQ | Closes the loop with the shelter, and is a stronger distributed-systems story than a direct publish call. Email rather than SMS because Indian SMS needs DLT registration |
| Use real DUSIB shelter data | **Partly.** DUSIB's pages have codes, names, capacities and purpose but no coordinates, and the site blocks automated access. A validated CSV importer plus a template with three verified rows is included; filling in coordinates is a manual step | Credibility matters, but invented coordinates presented as real would be worse than labelled illustrative data |
| Probability estimates for a Top-10 placement | Not used for planning | They can't be verified |

## 7. Decisions after the third review (16 Dec, night)

| Review point | Decision |
|---|---|
| "Pre-start build: disqualification risk" | Based on the brief, the event opened 16 Dec 08:00 IST and all work happened after that. The user should confirm against the official page, and also check the fast-track clause on when student verification must be complete. |
| "Real DynamoDB will return `TransactionConflict`, so the race may produce fewer than 5 winners" | **Doesn't apply:** holds are single-item conditional `UpdateItem`s, not `TransactWriteItems`; losers get `ConditionalCheckFailed`. Kept as an honest note that dynalite isn't DynamoDB, and `smoke.sh` repeats the race on the real table. |
| Families of 3 and 4 in unit-flow min-cost flow | Clarified and strengthened: capacity is in family rooms (one per family, never split, by integrality), plus a new `familyRoomMaxPeople` compatibility constraint. A bed-headcount model would be NP-hard. |
| Unauthenticated paid endpoints | **Adopted:** tighter throttling, hourly quotas (atomic DynamoDB counters) for Bedrock, voice and email, presigned POST with a 2 MB cap, an optional reserved-concurrency parameter and a documented kill switch. Still no login, so judges can try it. |
| Notifier crash between send and marker | **Adopted, as a lease:** at-least-once with dedupe; a crash before sending no longer loses the email. |
| Bedrock adds little over regex | **Adopted:** Bedrock is now the primary reader. The old union merge kept keyword false positives (negation), so the rules are now the fallback and second opinion, and disagreements are shown. |
| Haversine "van minutes" | Labelled "~N min (est.)" in the UI and docs; no routing API added. |
| Empty folders, no diagram files | Removed the empty folder; added architecture, hold-sequence and min-cost-flow diagrams (SVG + PNG + Mermaid source). |
| New accounts: Bedrock quota 0, Lambda concurrency 10 | `deploy.sh` now probes Bedrock and checks the concurrency limit; a `BedrockRegion` parameter allows calling Bedrock from another Region. |
| Batch plan vs new arrivals | A "new reports since this plan" banner; held beds are never re-planned. |
| Scores and odds | Not used for planning; they can't be verified. |

## 8. Decisions after the fourth and fifth reviews (18 Dec)

| Review point | Decision |
|---|---|
| "Runs on EC2" (fourth review) | Not the case: the stack is fully serverless (Lambda, API Gateway, DynamoDB, CloudFront). You chose to keep SAM. The diagrams and README now say "no EC2, VPC or RDS" explicitly. |
| Diagram: notifier → Events edge missing; two-table write unclear | **Adopted.** The architecture diagram shows the notifier's lease writes and labels the hold as ① shelter write, ② request CAS with undo. The sequence diagram shows check-in and the three sweeper repairs. The stale inline diagram in ARCHITECTURE.md was replaced by the rendered one, so there is one source. |
| Sweeper idempotency across two tables | **Adopted, and it found a real gap:** a sweep that returned a bed and then crashed left the report stuck in `held`. The sweeper is now a reconciler (expired holds, orphan holds after 60 s, stuck reports), with `confirmed` check-in records so it can tell "arrived" from "expired". 12 new tests with injected throttling; `SweepErrors` metric and alarm. |
| "Should be one transaction" | **Countered:** `TransactWriteItems` would conflict under exactly the race the product is built for; the saga plus reconciler is the standard answer and is now documented that way. |
| Rooms vs beds wording | **Adopted:** metrics and UI count reports and people separately ("60 reports (74 people), places for 32"). |
| Smoke tests for the live-only paths | **Adopted:** `smoke.sh` now checks Streams → notifier → SNS, the 2 MB S3 upload limit, and optionally a real expiry. Not run on AWS yet (no credentials here); run after deploying. |
| CORS `*` on the voice bucket and API | **Kept, documented:** the browser is same-origin; on the bucket the presigned POST policy is the control. Pinning the bucket's origin to CloudFront would make the template circular. |
| Weather cache honesty | **Adopted:** docs say the cache is per warm container. |
| Real shelter data | Unchanged: importer and a three-row verified template; filling in coordinates is the manual step on Saturday. |

