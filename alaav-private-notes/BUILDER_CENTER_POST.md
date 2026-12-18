# Draft article for AWS Builder Center

**Title:** No bed given twice: building a cold-wave rescue dispatcher on DynamoDB, Lambda and Transcribe

**Summary (2 lines):** Delhi's night shelters have beds, but on cold-wave nights they're handed out by phone, first come
first served. I built Alaav, a serverless dispatch console that gives beds to the people in most danger and makes
double-booking impossible.

---

### The night this is for
At 1 AM on a cold-wave night, an outreach dispatcher in Delhi has 60 reports (74 people) and 32 free places across the city. Today that's
a phone and a notebook. Three problems follow: two teams send people to the same last bed; beds go to whoever was
reported first rather than whoever is in most danger; and a bed "kept" by phone is never released if the van doesn't come.

### 1. Deciding who gets which bed
I model the night as a min-cost-flow problem: each person sends one unit of flow either to a compatible shelter bed or to
an "unserved" edge priced by their cold-risk score. Trip costs are minutes in the van, weighted by risk, so the most
vulnerable ride the least. Successive shortest paths with Dijkstra and Johnson potentials solves the demo night in under
20 ms. I checked it against brute-force search on 200 random instances.

On the demo night at 23:30 both approaches fill all 32 beds, but first come leaves 4 of the 10 critical people outside; the
optimiser leaves none, and high-risk people ride 12.4 minutes on average instead of 20.1. *(If you quote live numbers
instead, make them match your screenshot and video.)*

Every assignment explains itself ("Kashmere Gate is closer, but its last bed went to a man with risk 86"), computed from
the plan rather than generated, so the reason can't be wrong.

### 2. Making double-booking impossible
The trick is data modelling: a shelter's free-bed counters *and* its active holds live on one DynamoDB item. One
conditional `UpdateItem` (`available.men >= 1 AND attribute_not_exists(holds.<id>)`) decrements the count and records the
hold atomically. In the app's double-booking check, 50 browsers race for 5 beds; exactly 5 win, and CloudWatch shows the
45 rejected conditional writes. *(Add the dashboard screenshot.)*

Holds expire after 10 minutes. DynamoDB TTL can take days, so an EventBridge-scheduled Lambda sweeps expired holds every
minute, and a hold attempt reclaims expired holds lazily too.

### 3. Telling the shelter someone is coming
The API never calls SNS. A DynamoDB Stream on the requests table, filtered to `open → held`, triggers a notifier Lambda.
Streams deliver at least once, so the notifier claims each hold with a conditional write before publishing. Failures use
partial-batch responses and end in an SQS dead-letter queue.

### 4. Voice notes from the field
Field workers at 5 °C don't type. The browser uploads a voice note straight to S3 with a presigned URL; Amazon Transcribe
identifies Hindi or Indian English; Bedrock (Claude Haiku 4.5) turns the transcript into a structured triage card, with a
rule-based parser as fallback.

### What I'd do next
Pilot with an outreach NGO, import the shelter board's nightly occupancy data, and add routed travel times.

**Stack:** CloudFront, S3, API Gateway, Lambda (Node.js 22), DynamoDB + Streams, EventBridge, Transcribe, Bedrock, SNS,
SQS, CloudWatch, AWS SAM. **Code:** *(GitHub link)* **Demo:** *(YouTube link)*

*Built with help from Claude (Anthropic) for code and documentation.*
