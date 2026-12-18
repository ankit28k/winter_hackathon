# Implementation plan and status (16–20 Dec 2026)

## Final 26 hours (from Fri 18 Dec, 22:00 IST): do these in order, no new features
1. **Tonight (1 h):** confirm Builder Center student verification and the fast-track clause on the official rules page.
   Unzip the repo into a fresh folder, `git init`, and push in a few logical commits from your own account.
2. **Tonight (1–2 h):** `ALERT_EMAIL=… CARETAKER_EMAIL=… ./scripts/deploy.sh`. Read the pre-flight lines: which Bedrock
   profile answered (in. or global.), and the Lambda concurrency limit (request 1000 if it's 10). Confirm both SNS emails.
3. **Tonight:** `./scripts/smoke.sh <AppUrl>` must show Bedrock answering, live weather, the notifier publishing (check
   the inbox: exactly one email), the 2.1 MB upload rejected, and exactly 5 winners in the race.
4. **Sat morning (2 h):** `SMOKE_EXPIRY=1 ./scripts/smoke.sh <AppUrl>` (about 12 min: real expiry and sweep), then 3–5 real
   voice clips (Hindi-heavy and English-heavy) and the negation sentence. Note what Transcribe and Bedrock got right and
   wrong, honestly. Fix only what breaks.
5. **Sat midday (optional, 45 min):** real shelter coordinates through the importer, then `npm test`, then redeploy.
6. **Sat afternoon:** live-tile screenshots into `docs/screenshots/`, record the video (DEMO_SCRIPT.md), upload, and check
   the link signed out.
7. **Sat evening:** submit. Keep Sunday as buffer only. Leave the stack running until results.


## Done on 18 Dec (after the fifth review)
- [x] Self-healing sweeper: orphan holds released after 60 s, stuck reports reopened, interrupted check-ins finished
      (`confirmed` records), per-step error handling, `SweepErrors` metric + alarm, 12 new tests
- [x] Reports vs people counted separately in metrics, UI, README and the Builder Center draft
- [x] `smoke.sh`: Streams → SNS check, 2 MB upload limit, optional real expiry; run locally (AWS steps skip)
- [x] Diagrams: notifier → Events edge, ①/② hold steps, check-in and sweeper repairs; docs refreshed; 140 tests passing

## Done on Day 1 (16 Dec)
- [x] Idea selection, scoring, problem statement (`PHASE_A_DECISIONS.md`)
- [x] Core: risk score, min-cost flow, greedy baseline, explanations, what-if, intake parser (English/Hinglish/Devanagari)
- [x] API: 26 routes, validation, idempotency, saga holds, sweeper, Bedrock intake, voice notes (S3 + Transcribe), EMF metrics
- [x] Event-driven caretaker notifications: DynamoDB Streams → Lambda → SNS, claim-once, partial-batch retries, DLQ
- [x] Cold-wave surge demo scenario (default) and ordinary-night preset
- [x] SAM template (cfn-lint clean), deploy / smoke / teardown scripts, shelter CSV importer
- [x] React console: queue, map, risk explanation, voice + text intake, plan hero comparison, why-this-bed, what-if, holds, double-booking check, mobile
- [x] 140 automated tests, benchmark, docs, demo script, write-up, Builder Center draft

## Day 1 evening: your steps (about 1.5 hours)
0. **Rules first.** Finish AWS Builder Center student verification (SheerID) if it isn't done. The third review quotes the
   fast-track section as requiring verified status *before the hackathon you enter*: read that clause on the official page
   now, and if verification is still pending, contact the organisers (WeMakeDevs) today rather than after submission.
   Re-read the timeline rules and the AI-tools disclosure requirement too.
1. AWS account prep (`DEPLOYMENT.md` §0): MFA, admin identity, budget, Bedrock access.
2. Create the **public** GitHub repo and push in several commits (below).

   *About commit dates:* according to the brief you gave me, the event opened **16 Dec at 08:00 IST**, and all of this was
   built after that. Commits made today after 08:00 IST are inside the event window, and there's no reason to wait until
   tomorrow. What matters is that no commit predates the start. If the official rules page says something different,
   follow the page. Keep the honest history: the README's AI-tools section and this plan describe how it was built.
3. `ALERT_EMAIL=… CARETAKER_EMAIL=… ./scripts/deploy.sh`, confirm both SNS emails, open the URL in a private window.
4. Run the two live checks in DEPLOYMENT.md §3 (voice note, caretaker email).

### Suggested commit sequence (from your own account)
Unzip into an empty repo and commit in logical steps rather than one dump. That's both honest about how it was built and easier to review:
```bash
git init && git branch -M main
git add package.json package-lock.json tsconfig.base.json .gitignore .nvmrc LICENSE && git commit -m "Monorepo scaffold"
git add packages/core && git commit -m "Core: risk model, min-cost flow allocator, explanations, intake parser + tests"
git add apps/api/src/store apps/api/test/helpers.ts apps/api/test/store.contract.test.ts apps/api/test/dynalite.d.ts && git commit -m "Stores: DynamoDB conditional-write holds + contract tests"
git add apps/api && git commit -m "API: router, dispatch saga, sweeper, voice, notifier, importer + tests"
git add infra scripts && git commit -m "AWS SAM infrastructure and deploy/smoke/teardown scripts"
git add apps/web && git commit -m "Dispatcher console (React) + Playwright e2e"
git add data docs README.md .github && git commit -m "Docs, demo data, CI"
git remote add origin https://github.com/<you>/alaav.git && git push -u origin main
```
After that, commit every real change you make over the following days as you make it.

## Day 2 (17 Dec): prove the live AWS paths
- [ ] `./scripts/smoke.sh <AppUrl>`: it must say "intake parsed by Bedrock" (not a fallback reason) and a live weather source.
- [ ] Voice: try 5 clips (2 Hindi-heavy, 2 English-heavy Hinglish, 1 noisy street). Hindi-heavy speech usually comes back
      in Devanagari, English-heavy in Roman script with spelling noise; both are handled, but check that each clip's card is
      right and write the honest results in TESTING.md. In the API logs, look for `bedrock intake failed` lines.
- [ ] Caretaker email: one hold → email within seconds; the activity feed shows "Shelter caretaker notified"; `NotifierDLQ` is empty.
- [ ] Weather: the top bar says "live from Open-Meteo, as of HH:MM" rather than "weather offline".
- [ ] **Real shelters (about 45 minutes, high value).** From DUSIB's public pages, collect 15–25 shelters around the demo
      hotspots: Kashmere Gate ISBT, Yamuna Pushta, Jama Masjid/Chandni Chowk, New Delhi station/Paharganj, Nizamuddin,
      AIIMS/Safdarjung, Sarai Kale Khan, plus a few further out (Shahdara, Geeta Colony, Okhla, Kalkaji, Karol Bagh) so the
      optimiser has somewhere to send people. Include women's and family shelters. For each, add the code, name and capacity
      from the DUSIB page and coordinates from Google Maps (right-click → copy coordinates). Put the free beds you want for
      the demo night in `free_*` (keep beds scarce near the hotspots, around 30 in total). Then:
      `npm run import:shelters -w @alaav/api -- ../../data/shelters.csv`, then `npm test`, then deploy.
      Note: the surge preset's hand-tuned free-bed table only applies to the illustrative `DL…` ids. Imported shelters use
      your `free_*` columns, and the README must say that bed counts are simulated. If the surge tests then fail
      ("first come leaves critical people out"), beds near the hotspots aren't scarce enough; lower those `free_*` values.
- [ ] Small load test: `npx artillery quick -c 50 -n 20 <AppUrl>/api/requests`; note p95 from CloudWatch.
- [ ] Feature freeze at the end of the day.

## Day 3 (18 Dec): polish
- [ ] Replace the sandbox screenshots with ones from the live app (real map tiles, live weather).
- [ ] Rough-cut the video using `DEMO_SCRIPT.md`; cut anything over 2:55.
- [ ] Publish the Builder Center article (`BUILDER_CENTER_POST.md`).
- [ ] Have one person who has never seen the app try it; fix whatever confuses them.

## Day 4 (19 Dec): submit
- [ ] Final video on YouTube; put the link in the README.
- [ ] `npm test`, `npm run test:e2e`, `./scripts/smoke.sh <AppUrl>`.
- [ ] Re-read the official rules, then submit: repo, video, write-up. Keep the stack up until results.

## 20 Dec: buffer only.

## Not during the hackathon
Strands agent, SMS/DLT, Cognito, van routing, multi-city, trained risk model. They're future work in the README.
