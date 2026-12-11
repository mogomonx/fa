# WCA Live research notes

Researched 2026-10-29. **Nothing here is built.** Post this file next to ARCHITECTURE.md at the start of the next session.
Source of the facts below: the `thewca/wca-live` README, plus test queries the owner ran in the browser console on `example.com` (a neutral site, so the results show what an outside website can do).

## What we know

**Access**
- One endpoint: `POST https://live.worldcubeassociation.org/api`, GraphQL, header `content-type: application/json`, body `{"query": "..."}`.
- Reads need no login. Other websites can call it directly (tested from example.com), and the schema can be inspected (introspection is open).
- No usage terms or rate limits are documented anywhere we have found.
- The server also pushes live updates (the README says subscriptions exist). We did not look at that; polling is enough.

**Ids (they differ)**
- Live competition id: numeric, e.g. `11641`. WCA id: `RedCrossPizzatober2026`. Round id: its own number, e.g. `153938`.
- `competition(id:)` and `round(id:)` accept only Live's numeric ids (the WCA id gives a 400 error).
- `competitions(filter: String, from: Date, limit: Int)` returns both ids, so it is the translator. `filter` is a name search (`"Pizzatober"` found it). `from:"2026-10-15", limit:200` returned 143 competitions, including future ones, not sorted by date.
- Rounds of a competition: `competition(id) { competitionEvents { event { id name } rounds { id name label open } } }`.

**Fields we need**
- Competition: `id wcaId name shortName startDate endDate competitors podiums competitionRecords competitionEvents`.
- `competitors` lists people with `wcaId` and `name`, so matching to our lists needs no name matching. Newcomers have `wcaId: null` until results reach the WCA (up to a week); list members always have one, so they are unaffected.
- Round: `id name finished active format{numberOfAttempts sortBy} advancementCondition results`.
- Result: `ranking advancing advancingQuestionable attempts{result} best average singleRecordTag averageRecordTag enteredAt person{wcaId name country{iso2}}`.
- Values are centiseconds, `-1` = DNF, as on the WCA site. Multi-blind and fewest moves use the WCA's usual encodings (not checked yet).
- Record tags come on the results, and **include `"PR"`** (seen: `averageRecordTag: "PR"`), as well as WR/CR/NR. So personal-best flags come ready-made.
- `enteredAt` is a UTC timestamp for when each result was typed in (e.g. `2026-10-28T21:45:30Z`).
- `podiums` returns, per final, the round and its top results. One podium entry showed a rank-1 result with `average: -1` (probably a best-of event). Keep our own valid-result rule in mind rather than trusting it blindly.
- `recentRecords` gives the latest WR/CR/NR across all of Live.
- Size: one round is about 8 kB and took about 220 ms.

**Facts from the owner (delegate side)**
- Results are entered within about an hour of a round finishing, and stand about 95% of the time. Changes are rare and are usually typing mistakes. Everything is double-checked by the end of the competition, and is always correct once the WCA results team uploads it.
- So: poll gently (every 30 to 60 minutes is fine), recompute each time rather than storing, and label live results "unofficial" until the official data arrives.

## Recommended plan (not decided)

A scheduled GitHub Actions job (every 30 to 60 minutes), not browsers calling Live directly:
1. List competitions from about 7 days ago onwards.
2. Fetch each one's competitors and keep those with at least one tracked person.
3. For those only, fetch the rounds, mark PRs and podiums, write one `live-activity.json`.
4. The site reads that file (same idea as `recent-activity.json`) and shows the activity as unofficial.

Why: one job serves every list and state at once, so it scales; WCA Live is asked once per hour instead of once per visitor; no CSP change is needed.

## Open items

1. Contact the `thewca/wca-live` maintainers (a GitHub issue) before shipping, describing one job that reads public round results every 30 to 60 minutes.
2. Test during a competition that is actually running: how an `active` round looks (partial results, null rankings), how often `enteredAt` and results change.
3. Decide where the output lives: one global file (R2 or the repo) or per-list files in Supabase, and how a list picks its members out of it.
4. Decide what Recent activity becomes: ordering by `enteredAt`, the podium rule (fixes the old DNF-podium bug), "PR1" wording, and how live results hand over to official ones.
5. How big a full competition query is (rounds x results); batch if it matters.

## Queries that worked (paste into the console on example.com)

```js
const q = (query) => fetch('https://live.worldcubeassociation.org/api', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({query})}).then(r => r.json());
q('{ competitions(from:"2026-10-15", limit:200) { id wcaId startDate endDate } }');
q('{ competitions(filter:"Pizzatober", limit:5) { id name wcaId } }');
q('{ competition(id:"11641") { competitors { wcaId name } } }');
q('{ competition(id:"11641") { podiums { round { name competitionEvent { event { id } } } results { ranking best average person { wcaId name } } } } }');
q('{ round(id:"153938") { finished active results { enteredAt best average ranking singleRecordTag averageRecordTag person { wcaId } attempts { result } } } }');
q('{ recentRecords { tag type attemptResult result { enteredAt person { wcaId name } } } }');
```
