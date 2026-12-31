---
name: providers
description: How to call the paid data providers (Apollo, Generect, BetterContact, FullEnrich, QuickEmailVerification, Bouncer, Scrubby, Firecrawl, Bright Data, TheirStack) through `bh call`, what each costs and which one answers which question. Use before any provider call, when choosing a provider, or when reading what a call cost.
---

# Providers through `bh call`

Every paid provider is reached through the engine: `bh call <provider> <METHOD> <path?query>`.
The keys live on the server only — never curl a provider, never ask for a key. The engine adds the
key, forwards the request as written, records the call in `provider_calls` and its cost in `spend`.
The examples below work as written in Git Bash on Windows too: `bh` undoes the rewrite Git Bash
makes of a leading `/`, and a path may also be written without it.

## Before the first call of a session

1. `bh use <project>` (once per session; a subagent passes `--project <project>` instead) —
   `bh call` refuses a call with no project, so spend always lands on one.
2. `bh providers` — which providers this engine has a key for (`configured`), the priced endpoints,
   `perCallUsd` / `perResultUsd`, which ones guard repeats, and for a provider priced by credits
   (BetterContact, Apollo) `usdPerCredit` and `creditsLeft`: what the account has left now — the
   balance last stated (`creditsHeard`, an answer's or a read's), less the credits calls booked
   since (`creditsSpentSince`) and what batches still running may take (`creditsInFlight`);
   `creditPool` names the kind of credit (Apollo's lead credits), and `creditsPerDay` what a day of
   work takes from the account. A call's `bh_notice` says when what is left is under a day: send what
   matters first and tell a platform admin.
3. Look for earlier work before paying for it again:

   ```sh
   bh call list --provider generect --limit 50          # what each call asked, and whether its answer is kept
   bh call list --source <source-id>                    # the calls one source was bought with
   bh sql "select ran_at, provider, query, cursor, results, new_records
           from searches where source_id = '<source-id>' order by ran_at desc"
   ```

   `bh sql` is not scoped to a project: filter by `@project` (replaced with the current project's id)
   or by an id. What a call or a search cost (`cost_usd`) and the project's spend (`bh spend`) are read by the people on the project's team and the organisation's admins and owners (docs/decisions/agency-access.md; an admin reads every project's spend with `bh spend --project <slug>` and the organisation's with `bh org spend`): `bh call list` shows them each call's `costUsd`, and `cost_usd` added to the query above a search's. A server run reads no money, and `bh sql` refuses it a cost column; that is why the query above names none. What a call will cost is in `bh providers`.

   LinkedIn people and companies bought by **any** project are kept and free to read:
   `bh cache person <linkedin-url>`, `bh cache company <linkedin-url>` (or `--domain <d>`),
   `bh cache people <company-url>` (the people bought so far who work there — not all of them).
   A Generect enrichment by URL of a page already kept is answered from the cache by itself
   (`# from the cache` on stderr, `meta.cached` in the answer, nothing charged); `--again` buys it
   anew when the data itself must be fresh. So are, from the data cache (any project's purchase):
   an Apollo `POST /people/match` by `linkedin_url` or `id` that asks for no personal email or phone
   (a person matched in the last 30 days; one matched in bulk only when their company's record is kept
   too), an Apollo `GET /organizations/enrich?domain=…` (a company enriched in the last 180 days, by
   `bulk_enrich` too, or one with no owner off a `people/match`), and a Firecrawl `POST /scrape` with exactly
   `{"url", "formats": ["markdown"], "onlyMainContent": true}` (a page read in the last 14 days).

## The call

```sh
bh call generect POST /search/database/companies/count/ --body '{"locations":["United Kingdom"]}'
bh call quickemailverification GET "/v1/verify?email=anna%40acme.com" --contact <contact-id>
bh call bettercontact POST / --body-file /tmp/<slug>-batch1.json
```

- **Path** is relative to the provider's base URL (see `bh providers` or the reference file); the
  query goes in the path. URL-encode values (`%20`, `%40`): a path with a space is refused.
- **Body**: `--body '<json>'` or `--body-file <path|->`. JSON only — multipart uploads are not
  possible through `bh call`.
- **stdout** is the provider's answer. Pipe it to a scratch file and read it with `jq`. When the
  engine has something to say of it, it is there too, first, as **`bh_notice`**; nothing of the
  provider's is changed. **A script reads `bh_notice` before it trusts the answer**: "catch-all, not
  valid" beside QEV's `valid`, "bounced" beside any verdict, credits nearly out. An answer that is a
  list, or no JSON, has no place for it: it is on stderr alone. An older `bh` prints it on stderr only.
- **stderr** starts with `# <provider> <status> · $<cost> · <n> results · call <call-id>`; more lines
  that start with `#` may follow (the notice, from the cache, the rest arrives later). Keep the
  call id — `bh search record` needs it. Capture both:
  `bh call … > /tmp/<slug>-page1.json 2> /tmp/<slug>-page1.meta`.
- **Every file's name carries the project's slug**, and what it is for when several agents work one
  project: agents working in parallel share `/tmp`, and a plain `batch1.json` one of them wrote over
  is sent, and paid for, as another client's.
- A provider answer ≥ 400 still prints the body and exits 1. A 4xx/5xx is recorded at $0 (these
  providers do not charge refusals). `provider_unreachable` means nothing was charged; try again.

### Tie the call to what it was for

Pass the refs you know, so spend lands on the right segment, company or contact:
`--strategy <id> --segment <id> --source <id> --search <id> --company <id> --contact <id>`.

- A company search: `--segment` and `--source`; then `bh search record` with the call ids (it sets
  `search_id` on the calls and their spend afterwards, so `--search` is rarely needed).
- A contact search: `--strategy` (and `--company` when searching inside one company). A people
  search with `--company` and no `--search` is recorded as a search of that company by the engine
  itself (a day's pages as one); `bh search record` with the call ids still replaces it with yours.
- Enrichment, email finding, verification of one record: `--company` or `--contact`.

Before enriching or finding anyone, `bh dnc check <domain|address>…` (or `--file <csv>`): nobody
pays a provider for a company or a person the do-not-contact list already blocks.

### The daily cap

Every paid provider but the TPS screen has a **daily cap per project** and a **daily ceiling per
organisation** across its projects, in dollars per UTC day (Apollo $500 / $1,000, Generect $300 /
$1,000, BetterContact $300 / $500, TheirStack $150 / $300, Firecrawl $100 / $200, Bouncer $150 / $300,
Bright Data $50 / $100, QuickEmailVerification $30 / $60). Normal work never meets them; a loop over a whole database does. Past one, the call
is refused before the provider is asked: `409 daily_cap_reached`, `error.details` with `scope`
(`project` or `organisation`), `capUsd`, `usedUsd` and `resetsAt` (00:00 UTC). Nothing was paid.
A free answer (a repeat answered from an earlier call, a kept record) never counts.

When you meet it, **stop the loop** — do not retry, split the work across projects or switch to
another provider to get round it. Say to the person what the run was for and what it has cost
today (`bh providers caps` shows each cap and today's use). Only an admin or an owner of the
organisation may give the project a cap of its own for a run they decided (`bh providers cap <provider> --usd <n>
--reason "<why>"`; `default` takes it back): ask them, never set it on your own judgement.

### The repeat guard

Paid endpoints marked `guardRepeats` refuse the **same request** (method, path, query, body) that
already succeeded in the last 30 days, in any project of the organisation: `409 repeated_request`.
Like every refusal it is printed on **stderr** (stdout stays empty, a non-zero exit code), as JSON whose
`error.details.callId` names the earlier call — a script that reads only stdout sees an empty
answer, so read stderr too. Use what the earlier call produced — it should already be in
`companies` / `contacts` / `searches`, and `bh call show <callId>` prints the provider's answer
again for free. Add `--again` (and pay again) only when the data itself must be fresh.

The guard knows only the same request, so before asking the same thing another way, look for what the
project bought already: `bh call list --provider apollo --path /mixed_companies/search` (`--source`,
`--from`, `--to`, `--limit`; free). `bh call show <call-id>` reads each whose `answer` is `kept`.

`bh address check` needs none of this: a repeated check takes the earlier verdict as this
contact's by itself (`reusedCall` in its answer).

The ledger keeps answers up to 1 MB (`provider_calls.response`); a larger answer is not kept. A
Firecrawl page or map keeps only its first 16 KB. After 30 days every answer is cleared
(`{"cleared": "kept for 30 days"}`) and only the call's row stays. Upsert what you need from an
answer in the same session anyway — a lost large answer costs a second call.

### Unknown prices

A few endpoints have no known rate (Scrubby submission). Their calls print `cost unknown` and write no `spend` row; the `results` count is still
kept. Never invent a cost. If an invoice for such a provider arrives, a person records it with
`bh spend add --provider <p> --operation data_purchase --usd <n> --note <what>`.

BetterContact, FullEnrich and Apollo state the credits a call used, and the engine books those at
the plan's price per credit (BetterContact $0.05, FullEnrich $0.055, Apollo $0.00746;
`usdPerCredit` in `bh providers` is what holds now). When a plan changes, an admin sets
the new price with `bh providers price <provider> --usd <n>`, and `--from <date>` when it holds since
a day already past; the calls before it keep theirs.

### Spend

`bh spend` (this month by provider and operation) or `bh spend --from 2026-09-01 --to 2026-10-01`.
**Apollo's phones are paid for when you ask and booked when they come**, an hour later at times:
`pending` in `bh spend` is the most they will still add, and it is not in `totalUsd`. To hold a run to
an amount, count both, or have an admin set the project's daily cap (`bh providers cap apollo --usd
<n>`), which counts them by itself; never read `provider_calls.cost_usd` alone for it.
Its `balances` are the credits left on each provider account that reports them, figured as in
`bh providers` — the account's, not the project's.
Check it before a large order and mention it in `bh session end`.

## Which provider for which question

| Question | Provider | Reference |
| --- | --- | --- |
| How many companies / people match (free) | Generect database `…/count/` | [generect](references/generect.md) |
| Companies in a market (LinkedIn data) | Generect database companies, $0.0045/row | [generect](references/generect.md) |
| People inside a company, or off a segment | Generect database leads, $0.0045/row | [generect](references/generect.md) |
| People inside a company the database has too few of (fewer than `max_per_company` who fit) | Generect realtime leads with the same `company_link` and titles, $0.007/row and at least $0.007 a call (an empty answer is charged); can take minutes | [generect](references/generect.md) |
| People who used to work at a given company | Generect realtime leads with `past_company_names`, $0.007/row; count with `limit_by: 1` | [generect](references/generect.md) |
| A person's current title and employer from their LinkedIn URL | Generect lead by link (`/leads/by_link/`), $0.0045, at most two weeks old (`"up_to_the_second_fresh": true` reads LinkedIn now, for $0.03); free from the cache when a lead by link of the last 30 days is kept (never from a search row). It is what the person last wrote: a leaver who never updated reads as still there | [generect](references/generect.md) |
| Which LinkedIn profile is this named person | Apollo `people/match` first, Generect realtime leads only when Apollo is silent | [apollo](references/apollo.md) |
| A person's email address — first try | Apollo `people/bulk_match` (10 a call), $0.0075 per person matched; the verifier decides | [apollo](references/apollo.md) |
| A company's LinkedIn page from its domain or name | `bh cache company --domain` (free), then the company's own site (Firecrawl, $0.0009), then Generect realtime companies with `keywords` and `limit_by` 1–3, $0.007/row. Never for the employer of an Apollo people-search row: its `bulk_match` ($0.0075) carries the organisation's `linkedin_url` | [generect](references/generect.md) |
| A person's email address — second try, for whom Apollo gave nothing the verifier calls valid | FullEnrich (async, up to 100 per batch), $0.055 per address found from prepaid credits, while they last (the engine refuses BetterContact for a contact FullEnrich was not asked about: `fullenrich_first`) | [fullenrich](references/fullenrich.md) |
| A person's email address — third try, for whom FullEnrich gave nothing the verifier calls valid, or every second try once FullEnrich's credits are spent | BetterContact (async, up to 100 per batch), $0.05 per address found | [bettercontact](references/bettercontact.md) |
| A phone number, for the people of a call list the dialer will reach (`bh calls queue`) or leads of a plan with a call step — never a whole sourcing batch | Apollo `bulk_match` with `reveal_phone_number`: 1 credit per person matched, also when matched before, plus 5 per person a number is found for, so quote $0.045 a person (10 people: at most $0.45); FullEnrich for whom Apollo has none while its credits last, ~$0.55 per number; then BetterContact, ~$0.50 per number | [apollo](references/apollo.md) |
| Is this address deliverable, is the domain catch-all | Bouncer while its credits last (100,000 bought 2026-12-16), $0.0056/address; up to 10 calls at once | [bouncer](references/bouncer.md) |
| The same, once Bouncer answers 402 (out of credits) | QuickEmailVerification, $0.0007/address (an unknown free); up to 10 calls at once. `bh address check` and the engine's own checks switch by themselves | [quickemailverification](references/quickemailverification.md) |
| Does this phone number exist, is it a mobile, whose name is it registered to | **off** — Twilio Lookup was removed 2026-12-04: about 18,000 checks found two dead numbers and did not change who answered; a wrong number is marked by the call itself (`wrong_number`) | — |
| Settle a catch-all / unknown address, confirm a guess | **off for now** — such an address goes by LinkedIn. Legacy BH's email validator (the "deep" check that sends from its own Google Workspace mailboxes) is not reachable through `bh`, and its verdicts do not reach `address_checks` | [scrubby](references/scrubby.md) |
| A web page as text, a site's page list, a web search | Firecrawl scrape / map, $0.0009 each; search $0.0018 per 10 results | [firecrawl](references/firecrawl.md) |
| Companies with bad (or good) Trustpilot reviews | Bright Data Trustpilot dataset, $2.50 / 1,000 rows | [brightdata](references/brightdata.md) |
| Who reacted to, commented on or follows a company's LinkedIn page or posts | **not available** — no provider we hold returns the people, only counts; do not promise it to a client | [brightdata](references/brightdata.md#linkedin-post-engagement-not-available) |
| Companies hiring for given roles now (a hiring signal), with the job posts | `bh hiring companies` first (free, our copy of Greenhouse, Lever, Ashby and Workable boards); then TheirStack company search with `job_filters`, $0.06/company, for Workday and job-site postings; or Apollo company search with job titles, one credit ($0.0075) a page | [segment-design hiring](../segment-design/references/hiring.md), [theirstack](references/theirstack.md), [apollo](references/apollo.md) |
| People with given titles in a segment defined by industry, country and size | Apollo company search (a credit a page of 100), rows screened free, then the people search (free) inside the rest and one match each with its domain ($0.0075 a match), the company judged on the match: one at a time (`people/match`) where funding, the owner or a description decides, for `bulk_match` leaves those out | [apollo](references/apollo.md) |

Rules that cut across providers:

- **Count before you page.** Generect counts are free; a count tells you whether the filter means
  what you think before a single row is bought.
- **Page small first.** Ask for 10–25 rows, read them, check they are the market you meant, then
  go wider.
- **Buy only what you will use.** Every person a match pays for is added as a contact or their
  company judged on the record, within 30 minutes; a company is enriched once it is decided on, not
  to decide it. The engine refuses new people while half of the project's latest paid-for people are
  neither (`matches_unused`) and enrichment of more than 500 undecided companies a day
  (`enrich_undecided`); `bh brief` → `apolloPaid` shows what went unused yesterday and today (counted anew every few minutes: people you just added may still be in it).
- **An address is a candidate until a verifier (Bouncer, then QEV) calls it valid.** Apollo's `bulk_match` and
  BetterContact/FullEnrich give candidates; Generect's addresses and Apollo's search placeholders are
  ignored.
- **Nothing sends to an unverified address.** See the `email-finding` skill.
- **A scheduled agent may call only QuickEmailVerification, Bouncer and Scrubby** (Scrubby is off
  for now: its paid calls are refused with `provider_off`, collecting old Scrubby checks still works) for address checks after a bounce; every
  other provider refuses its token with 403. Sourcing is a person's session.
- A 402 / 429 / 5xx is the provider saying "not now" (balance, rate, outage) — wait and retry; it
  is not a verdict on the data. A 401/403 from the provider is the engine's key — tell a person.

## What to record

- Every company or contact search: `bh search record` with `callIds` (see `sourcing-linkedin`).
- Anything learned about a provider that the next session needs (a filter that did not narrow, a
  price seen in `meta.amount_charged`): `bh note add --kind insight --title "<provider>: …"`.
- In `bh session end --summary`, say what was spent and on what.

## Common mistakes

- Paying again with `--again` for an answer `bh call show <call-id>` still has (`bh call list` finds
  its id).
- Re-running page 1 of a query in a new session instead of reading `searches.cursor`.
- Sending Apollo search filters as a JSON body — it has been ignored before (the search became
  "everybody"); send them in the query string (apollo.md).
- Ordering a Bright Data snapshot without `records_limit`.
- Taking `email_not_unlocked@…`, a Generect address, or an Apollo address a verifier
  has not called valid as a contact's address.
- Passing a `webhook_url` to Apollo — the engine adds its own and puts the phones on the contacts
  (`bh phones <contact-id>`).
- Writing a phone number into `facts` — it is refused; numbers go in with `bh phones add`.
- Using `--again` to "retry" a call that failed: a failed call is not guarded, so `--again` is only
  needed to repeat a call that succeeded.
