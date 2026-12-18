# Alaav: cold-night rescue dispatch for Delhi's night shelters

**Problem.** On cold-wave nights, outreach teams and helplines find people sleeping rough and must get them into one of
Delhi's roughly 197 night shelters. Dispatch runs on phone calls: two teams send people to the same last bed, beds go first
come first served rather than to whoever is in most danger, and phone "reservations" never expire.

**Who it's for.** The night-shift dispatcher at a shelter control room or NGO helpline, together with the field teams who
report and the shelter caretakers who receive people.

**What it does.**
1. Takes field reports as text or as **voice notes in Hindi or Indian English**: S3 → **Amazon Transcribe** → **Amazon Bedrock** (Claude Haiku 4.5), which reads negation and context that keyword rules miss; a deterministic parser is the fallback and second opinion, and disagreements are shown to the dispatcher.
2. Scores each person's cold-exposure risk from live weather (wind chill, hours to sunrise) and vulnerabilities, and shows *why* line by line.
3. Plans beds for everyone waiting at once with a **min-cost-flow optimiser**. On the demo cold-wave night (60 reports / 74 people, 32 free places, 23:30 IST), first come leaves 4 of the 10 critical people outside; Alaav leaves none, shelters 38 of 45 high-risk people instead of 23, and cuts their van time from 20.1 to 12.4 minutes (estimated).
4. Explains every assignment ("why this bed?") and re-plans instantly if a shelter closes, showing who moves and who loses a bed.
5. Holds beds with **concurrency-safe, expiring holds on DynamoDB**: one conditional write per bed, idempotent retries, saga compensation, and a self-healing EventBridge sweeper that repairs anything a crash leaves half-done. No bed can be given twice.
6. Notifies the shelter's caretaker through **DynamoDB Streams → Lambda → SNS**, one email per hold (a lease absorbs duplicate stream deliveries; after a crash, at worst one duplicate, never a lost alert), with partial-batch retries and a dead-letter queue.

**Built on AWS.** CloudFront + private S3 host the React app, with `/api/*` routed to an API Gateway HTTP API and three
Node.js 22 Lambdas (API, sweeper, stream notifier). DynamoDB (with Streams) holds shelters, requests and the audit log.
Transcribe and Bedrock handle intake; SNS and SQS the notifications; EventBridge the schedule; CloudWatch the logs,
custom metrics, dashboard and alarms; and AWS Budgets the cost guardrail. Everything is one AWS SAM template in ap-south-1.

**Engineering evidence.** 140 automated tests. The optimiser matches brute-force search on hundreds of random instances.
Race tests run against a DynamoDB emulator (100 concurrent holds on 7 beds → exactly 7 winners). The notifier is tested for
redelivery and partial failure, and the sweeper for crashes injected between its steps. Browser tests cover the main flows, including voice. In a 1,000-report benchmark, first come
left 26 critical people unsheltered and the optimiser left none.

**Safe to leave public.** There's no login, so judges can try it; instead, API throttling plus hourly caps on Bedrock,
Transcribe and emails (atomic DynamoDB counters) and 2 MB presigned uploads bound the worst-case cost, and a one-command
kill switch is documented.

**Limitations.** Shelter data is illustrative (an importer for the shelter board's published list is included). The risk
score is a transparent heuristic, not a clinical model. Van times are straight-line estimates, labelled as such. Family
capacity is counted in rooms. Race tests ran on a DynamoDB emulator and are repeated on real DynamoDB by the smoke test.
Caretaker alerts are email because SMS to Indian numbers needs DLT registration.

**Next.** A pilot with an outreach NGO; nightly import of the shelter board's published occupancy; Cognito for staff;
routed travel times; SMS to caretakers; van routing; a calibrated risk model once outcome data exists.

**AI tools disclosure.** Designed and coded with the help of Claude (Anthropic), an AI assistant, for ideation,
architecture, code, tests and documentation. All code was run and tested; see `docs/TESTING.md`.
