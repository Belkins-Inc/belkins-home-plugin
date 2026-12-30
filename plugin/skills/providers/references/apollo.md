# Apollo

Base `https://api.apollo.io/api/v1`; the engine sends the key as `x-api-key` (the only form Apollo
reads — anything else answers `422 Api key required`).

Apollo answers these questions here: **which LinkedIn profile is this named person**, **the first
try for a work email**, **the first try for a phone number**, **how many people with a title a
company or a market holds** (the free people search), and **which companies are hiring for a role
now** (company search with job titles). For a segment defined only by industry, country and size, the
free people search followed by `bulk_match` by id is also a sourcing path, the cheapest measured
(below). A segment defined by a company-level fact the people index cannot see is still sourced
company first, with Generect (generect.md).

Priced in credits: **$0.00746 a credit** (`usdPerCredit` in `bh providers` is what holds now). The
engine books each call by the credits it used (`bh call` prints them); an admin sets a new price, from
the day it holds, with `bh providers price apollo --usd <n> --from <date>`.

## Emails and phones — `people/bulk_match` (the first step of the waterfall)

Up to 10 people a call. Match by `linkedin_url` whenever the contact has one; add the name and
employer either way.

**A bulk match leaves out the company's funding, owner and description.** Its `organization` has the
industry, keywords, size, country and domain, and no `total_funding`, `latest_funding_stage`,
`owned_by_organization_id` or `short_description`: the fields are absent, which says nothing about
the company, never "no funding" or "independent". A match of one person (`people/match`, below)
brings them for the same credit. Read on 2026-12-30: none of 874 people matched in bulk had them,
everyone matched alone did (BH issue 2031). One exception, the same in an enrichment: a company
listed on a stock exchange (`publicly_traded_symbol`) has no funding fields.

**Send everyone; the engine pays only for whom we do not know.** Each person a match names (by
`linkedin_url` or `id`) who was matched in the last 30 days, or in the last 180 with an address at
the `domain` you name, is answered from what was bought before, free, and only the rest go to
Apollo; the answer comes back whole and in order, and stderr says how many were answered free. So
always pass `domain` (the employer's), never filter people out yourself, and use `--again` only when
a kept address failed verification (docs/decisions/reveal.md). **Not so when you ask for phones**: then
only people whose number we hold are answered free, and Apollo charges the match again for the rest,
matched before or not ("What a phone costs", below).

**Legacy BH's people answer too.** A person named by `linkedin_url`, or by an Apollo `id` legacy
saw (about 200,000 people it revealed phones for), whom nothing bought stands in for, and whom
legacy BH knew with an address it bought at the `domain` you name, is answered from legacy once the
engine has checked that address with QuickEmailVerification and it came back valid (booked on the
project's ledger, so it needs no check of yours: write it as valid): `id` the one you asked by (else null),
`source: "legacy_bh"`, `email_status: "verified"`, `legacy.verified_by: "quickemailverification"`.
Addresses a client imported into legacy never answer. **Without `domain` legacy answers nobody**:
put the employer's domain on every `details[]` entry you know it for — the contact's company, or
the domain a people search was narrowed to (`q_organization_domains_list[]`) — and the
`linkedin_url` too when you have it. Company enrichment (`organizations/enrich`, `organizations/bulk_enrich`) is answered from
Apollo's record kept 180 days, never from legacy's companies (they carry no description, keywords,
funding or parent); `--again` asks Apollo. An organization with `source: "legacy_bh"` in an answer
from before 2026-12-05 is legacy's: enrich that domain again before judging on it (a request the
same as one legacy answered whole is refused as a repeat: send those domains in a new batch, or with
`--again`).

**By name too.** Someone legacy knows by neither profile nor id is looked for by name at the
`domain`: send `first_name` with every entry, and the surname whole (`last_name`) or as the people
search's row masks it (`last_name_obfuscated`, copied as it is). When exactly one person legacy knew
there fits, their address is checked and answers as above. For a search row's `id` this happens only
where you have decided on the company or its Apollo record is kept: at a company still to be judged
Apollo is asked, for the record its match brings. The engine keeps the masked name to itself, so it
never changes whom Apollo matches. Such an answer says no title (take the row's) and no
organisation, and its address is checked already (`legacy.verified_by`): write it with
`"emailStatus":"valid","source":"legacy_bh"`, without a second check.

**A pattern guess answers the rest.** A person nothing bought or legacy answers, asked with
`first_name`, a full `last_name` and `domain`, has their address guessed before Apollo is paid: the
name written in the domain's likeliest patterns (the organisation's valid addresses there, legacy's
patterns for the company, then the company's size), up to three, each checked with
QuickEmailVerification until one is valid (~$0.002 at most, against ~$0.04 a match). At a domain that
accepts all mail nothing is guessed: Apollo is asked. Such a person comes back with
`source: "pattern"`, `email_status: "verified"` and `pattern.pattern` (`flast`, `first.last`…), and
nothing else Apollo would say (no title or employment history): write them with
`"source":"pattern"` and `emailStatus: "valid"`, with no check of your own (this one is on record).
So send `first_name` and `last_name` with every entry you have them for.

```sh
bh call apollo POST /people/bulk_match --strategy <id> --body '{
  "details": [
    {"linkedin_url": "https://www.linkedin.com/in/anna-berg", "first_name": "Anna", "last_name": "Berg",
     "domain": "acme.com", "organization_name": "Acme"}
  ],
  "reveal_personal_emails": false
}' > /tmp/<slug>-apollo1.json 2> /tmp/<slug>-apollo1.meta
```

- `matches[]` follows `details[]` in order; `null` is a person Apollo does not know. **One credit
  ($0.0075) per person matched**, nothing for a miss (`credits_consumed`: 401 for 401 matched of 406).
- **Email**: `matches[i].email` with `email_status` (`verified`, `extrapolated`, `unavailable`).
  An Apollo address is a candidate, not an address: it counts only once
  **QuickEmailVerification** says `valid` (email-finding). Apollo's `verified` is not a verdict — on 2026-10-07 it called
  `verified` 8 of 38 addresses that had hard-bounced `no_such_user` for us.
- Measured 2026-10-07 on 150 contacts whose BetterContact address had been delivered: Apollo gave
  an address for 127, the same one for 99; of the different ones Bouncer checked, 8 of 9 were
  deliverable. Of 120 people BetterContact could not find, Apollo had an address for 41 (9 valid at
  Bouncer and QuickEmailVerification, most of the rest catch-all).

### Phones: add `"reveal_phone_number": true`

Only for people a caller will dial — a call list's, no more than `bh calls queue` gives `phones.room` for,
or leads of a plan with a call step (email-finding, section D) — never on a batch's sourcing match.

```sh
bh call apollo POST /people/bulk_match --strategy <id> --body '{"details":[…], "reveal_personal_emails": false, "reveal_phone_number": true}'
# apollo 200 · $0.0746 · 10 credits · 10 results · call <call-id>
# the rest arrives later, to the engine: bh call show <call-id> lists it under deliveries
# up to 50 credits more with it ($0.3730), not in the cost above: bh spend counts them under pending
```

- **A number we already hold is not bought again.** A person for whom Apollo or BetterContact
  delivered a number to a contact of any of the organisation's projects (the same profile or
  address; any project of the agency's own organisations — PPA, Belkins, Revit and the rest), or
  legacy BH knew one, is not sent to Apollo when it stands in: a mobile whatever the
  employer, a direct line only at the `domain` you name (so pass it). The number goes on the
  contact at once, the person's match carries it in `phone_numbers` with `phones_held`, and stderr
  says how many; only the rest are paid for and delivered later. `--again` sends everyone.
- Apollo reveals phones **only to a webhook**: the engine adds its own `webhook_url` (never pass one)
  and books the delivery as a call of its own. The answer itself carries the emails at once; the
  phones come later.
- **The engine puts them on the contacts** (`bh phones <contact-id>`): each person Apollo matched
  is found among the project's contacts by the LinkedIn profile you asked with (or Apollo's) —
  scheme, `www`, case, a trailing slash and percent-encoding (`j%C3%B6rg` and `jörg`) do not matter —
  else by the address you asked with (or Apollo's), else it is the `--contact` of a one-person call.
- **Only for contacts.** The engine refuses a phone search, before Apollo is paid, when anyone in
  it is no contact of the project — asked by Apollo `id` or by name alone, or by a profile or
  address no contact has: `409 not_contacts`, naming the rows (`details.rows`). Upsert them first
  (`bh contacts upsert`) and ask by the `linkedin_url` or `email` they were saved with, or one
  person at a time with `--contact <id>`. (2026-11: ~9,000 people's numbers were bought by Apollo id
  for people nobody had saved, and landed on nobody.)
- **Only for people who will be called.** For contacts on no open call list and before no call
  step, the engine refuses before Apollo is paid: in a project with no dialer and no strategy with
  a call step, `409 no_calling` — match without `reveal_phone_number`; in one that calls, more of
  them than its callers reach in a list's window beyond those waiting and the numbers already
  bought for no list, `409 call_queue_full` with `details.room` (the `phones.room` that
  `bh calls queue` answers beforehand) — ask for at most `room`, for the list you are about to
  make, or `bh call … --allow-backlog` when a person wants them anyway. (2026-11:
  13,500 of 50,000 people's numbers were bought in projects that never called, 16,900 more never
  reached a list.)
- The raw delivery stays readable with `bh call show <call-id>`: `deliveries[].response.people[]` is
  `{id, phone_numbers: [{sanitized_number, type_cd, confidence_cd, status_cd, dnc_status_cd}]}`,
  `people[].id` joined to `matches[].id` of the answer; a person with empty `phone_numbers` has none.
- **A delivery can take ten minutes or more.** It came in 2–38 s until 2026-11-09; on 2026-11-10 it
  took about 8 minutes. The answer now carries `phone_enrichment: {status: "pending", …}` and a
  top-level `request_id_str`; `bh call apollo GET /webhook_result/<request_id_str>` (free) shows
  Apollo's progress — `404 result_pending` while it works, then `in_progress`, then `success` once
  it has sent the delivery. Use `request_id_str` as it is: the numeric `request_id` answers
  `400 invalid_request_id`. A pending result is Apollo still working, not a failure.
- **When Apollo finds no number for anyone in the call, it may send nothing** — `deliveries` stays
  empty and no phone credits are charged. Since deliveries got slower, an empty `deliveries` is not
  a verdict by itself: wait until `webhook_result` says `success` (or a day has passed) before you
  record the miss (email-finding, section D). Each contact's stamp says the same (below).
- **A delivery that never reaches the engine is not lost.** Three minutes after the call the engine
  reads `webhook_result` itself, every few minutes at first, and books what it holds as the
  delivery: do not add those numbers by hand with `bh phones add`. `webhook_status: "failed"` there
  means only that the delivery did not get through; the numbers follow within minutes.
- `phone_enrichment.status` `not_attempted` in the answer: Apollo looked for nobody's phone, charged
  nothing for phones and will send nothing; the contacts' phone stamps read `not_found` at once.
- **What a phone costs: 1 credit per person matched, plus 5 per person a number is found for** — 6
  credits ($0.045) with a number, 1 ($0.0075) without. The 1 is charged on every request, also for
  someone matched minutes earlier for their address: Apollo takes it itself. Quote both: 78 people are at
  most 78 × 6 = 468 credits ($3.49), not 390 ($2.91). (2026-12-22: 78 people matched for their
  addresses and again 14 minutes later for phones cost 76 credits for the second match and 375 for 75
  numbers, $3.36 against a quote of $2.50.) There is no need to check first whether a phone exists.
  Apollo's public price list says eight a number; our plan is charged five (its balance falls by five).
- **One request instead of two, when nearly all of them will be called.** Contacts already saved, with
  no address yet, who are going on a call list: ask for phones at once, the answer carries the addresses
  too and the match is paid once. Only then: a number costs five times a match, so it pays when more than
  8 in 10 of them would be asked for a phone anyway. Never for people just found, who may yet be judged out.
- **They are paid for when you ask, and booked when they come.** Until then `bh call` prints the most
  they will add and `bh spend` lists it under `pending`; add it before you decide to ask for more.
- `type_cd`: `mobile`, `work_direct`, `home`, `other`. The engine ranks a mobile first, then
  `work_direct` (kind `direct`), then the rest.
- `dnc_status_cd: "found"` — the number is on a national do-not-call registry Apollo screens in its
  country: the US Do Not Call registry, and for a UK (+44) number the TPS or Corporate TPS (Apollo
  does not say which). The engine puts it on do-not-contact (reason `registry`) and no call list
  takes it. Only `found` blocks: many numbers come back with no `dnc_status_cd` or with `pending`,
  which means nobody screened them, not that they are clear. No provider we call screens TPS/CTPS
  on its own; a number found on it elsewhere goes on the list with `bh dnc add --kind phone`.
- Only the deployed engine can take a delivery (it needs an https `PUBLIC_URL`); a local one refuses
  the call with `no_callback_url` before anything is paid.
- Measured 2026-10-07 on Fuel Me's 280 contacts that BetterContact and FullEnrich had searched for
  phones: Apollo found 255 (91%) against their 207 (74%), for about $10 against $103.40. Where both
  had one, the number was the same for 100 of 198; nobody knows yet which is right in the other 98.

A number is a row of its own, never a fact (`facts.phone` is refused). One the engine could not
place — the person was not a contact yet — goes in by hand once the contact exists:

```sh
bh phones add <contact-id> --number +12015550100 --kind mobile --source apollo --confidence high
```

A contact keeps every number it was given, in the order found; the same number twice is counted,
not added again.

### Who was already searched — `contact_searches`

Every `people/match` and `people/bulk_match` stamps the contacts it named (found by LinkedIn profile
or address, as above): one row per contact, provider and kind (`email`, and `phone` when
`reveal_phone_number` asked), with when and what it found — `found`, `not_found`, `pending` (the
phones are still to come) or `unknown` (stamped from a call whose answer was no longer kept).
BetterContact batches stamp the same way (bettercontact.md). Before paying for a contact, skip the
ones already searched:

```sh
bh sql "select c.id, c.linkedin_url from contacts c
         where c.project_id = (select id from projects where slug = '<slug>')
           and c.email is null and c.linkedin_url is not null
           and not exists (select 1 from contact_searches s
                            where s.contact_id = c.id and s.kind = 'email')"
```

## Which LinkedIn profile is this named person — `people/match`

```sh
bh call apollo POST /people/match --contact <contact-id> --body '{
  "first_name": "Anna", "last_name": "Berg",
  "organization_name": "Acme Logistics", "domain": "acme-logistics.com",
  "reveal_personal_emails": false
}'
```

- Answer: `{ "person": { "name", "title", "linkedin_url", "email", "organization": { "name", "primary_domain" }, … } }`
  or `person: null`. One credit when a person comes back.
- Measured on 40 conference speakers: 34 profiles with a link, **0 wrong people**, 6 right person
  with no link; median 0.3 s. Apollo is silent where it cannot answer — that is why it goes first.
- A `person` with no `linkedin_url` is not a profile found (you have the person, not the key).
  Then, and only then, try Generect realtime leads (generect.md) and check the employer yourself.
- Its `email` is a candidate like bulk_match's: verify it first. For many people, use bulk_match,
  unless a segment is judged on the company's funding, owner or description: only a match of one
  person brings those. It takes ten times the calls (one after another, not in threads), and nobody
  is answered from what legacy BH knew or by a pattern guess, as a bulk match would.
- You can also match by `linkedin_url`. Vanity `/in/<slug>` and Sales Navigator `/sales/lead/<URN>`
  match; a URN in the `/in/` form (`/in/ACwAAA…`, starts with `AC` and 25+ more characters)
  answers empty — rewrite it to `/sales/lead/<URN>` first.
- Both match calls are guarded against repeats (same body within 30 days → 409). A `people/match`
  by `linkedin_url` or `id` that asks for no personal email or phone is answered free from the data
  cache when anyone matched that person in the last 30 days (`# from the cache`); the person is
  kept without personal emails or phones. A person matched in bulk answers it only when their
  company's own record is kept too (180 days), so the answer is never short of funding, owner or
  description; otherwise Apollo is asked, for a credit.

## People search — free

`POST /mixed_people/api_search` costs nothing (ten searches left the balance where it was,
2026-10-07; Apollo's reference lists it at 0 credits) but the account has only so many a day, and a
project has a share of them ("Limits and failures", below). Send its filters **as query parameters with
`[]`** (`person_titles[]=…&q_organization_domains_list[]=acme.com&q_keywords=anna%20berg&per_page=25`):
that is how Apollo documents them, and the engine keeps the query with the call so it can be traced.
A JSON body was ignored on 2026-10-07 (the search became "anyone, anywhere") but was read on
2026-10-28 (the same CFO filters counted 31,568 with a body, 31,567 as a query), so a body may work
today and may not tomorrow — use the query string, and if you must use a body, check that
`pagination.total_entries` is not the whole database. Its rows carry an `id`,
`first_name`, `last_name_obfuscated`, `has_email` and `has_direct_phone` — **no full name, no
LinkedIn URL** — and an address placeholder `email_not_unlocked@<domain>` that must never become a
contact's email.

- `has_direct_phone: "Yes"` was right 203 times of 203 on Fuel Me; `"Maybe: …"` 1 of 7. It is never
  "No", and 51 of 70 people the search did not find by name and domain still had a number. Use it to
  size a batch before ordering, not to skip people.
- **`has_email` says before you pay whether Apollo holds a work address; read it on every row.** Of
  people matched after a search, 97 of 114 with `has_email: false` came back with no address, and 2
  of 567 with `true` (9–21 December 2026). A match costs the same credit either way, and of the
  people paid for with no address 9 in 100 were ever enrolled. So a person with an address goes
  first, and one without is matched only to be reached by LinkedIn or by phone (step 4 of the recipe
  below).
- Whether a company has anyone with a title at all:

```sh
bh call apollo POST "/mixed_people/api_search?q_organization_domains_list[]=acme.com&person_titles[]=head%20of%20support&per_page=10" --strategy <id>
```

- **Keep `q_organization_domains_list[]` to about 25 domains a call.** 100 domains with 23 titles
  answered 422; 82 calls of 25 domains each completed (with retries, below).
- **A domain can match the wrong organisation**: `stg.com` answered for STG Labs, a university's
  domain for one department's record. A size or country answer from this search is a hint about the
  company, not a verdict — check the employer before judging the company on it.
- Tag every call with `--segment` or `--strategy`: a free call carries no cost, so the tag (and the
  query the engine keeps) is all that says which segment it served.

### Sourcing a firmographic segment: companies first, screened on their row, then one match each

A segment defined by industry, country and size. A match is a credit for one person, and it brings
the company with them: matched one at a time, the record an enrichment sells for the same credit;
matched ten a call, that record without funding, owner and description. So the cheapest order is:
find the companies almost free, drop what their search row shows plainly, read what we already hold,
and spend the one credit only on the rest, as a match, judging the company on what the match brings.

Replayed on 507 companies of one strategy whose people were matched blind on 2026-12-09 (one
person a company, 23% of the companies qualified): matching all of them took 507 credits for 119
qualified companies; this recipe takes about 270 credits for 111 of them (2.4 credits a qualified
company against 4.3). That run itself matched 50,489 people in 100 minutes with no company looked at
first; 70% of one strategy's companies were disqualified afterwards.

1. **Find the companies**: `POST /mixed_companies/search` with the segment's firmographic filters
   (`organization_locations[]`, `organization_num_employees_ranges[]`, `q_organization_keyword_tags[]`,
   `per_page=100`; "Company search" below), one credit a page of 100, `--segment <id>`. Record it
   with `bh search record`. Exclude in the query what the segment never takes, where a filter says
   it (`organization_not_locations[]` and the like).
2. **Screen each row** — free, before anything is paid. A row carries `name`, `primary_domain`,
   `naics_codes`, `linkedin_url`, `founded_year`, `owned_by_organization_id` and
   `publicly_traded_symbol`, and no industry or description. Disqualify (`bh companies judge`) only
   on what the row shows plainly: an agency, consultancy, recruiter or staffing firm (NAICS
   5416xx, 5418xx, 5613xx), a non-profit, academic or public body, a listed company (a symbol), a unit
   of a group (an owner), a bank, insurer or fund — whatever the segment's own definition rules out.
   Leave everything else to the match: in the replay, rejecting on an industry guessed from the name
   and NAICS lost a third of the companies that qualified.
3. **Read what we hold** — free. A company Apollo enriched for anyone in the last 180 days is in the
   data cache (`bh sql "select key, data from data_cache where provider = 'apollo' and kind = 'company'
   and key = any(array['acme.com', …])"`): judge it on that record now. A third of the replayed
   companies were there. A company already judged in the segment is not judged again.
4. **People inside the rest**: `POST /mixed_people/api_search` (free) with the persona ladder in
   `person_titles[]` and `q_organization_domains_list[]` (about 25 domains a call), `--strategy <id>`.
   Tell each row's company by its `organization.name` against the domains asked. Take the top rung's
   person at each company, up to the strategy's cap, **among the rows with `has_email: true`**: the
   next rung with an address comes before the top one without. Take a row with `has_email: false`
   only when the strategy's plan has LinkedIn or call steps and that company shows nobody on the
   ladder with an address, one person a company (the match brings the profile both need). A plan of
   emails alone never pays for one: leave that company.
5. **Match them with the domain beside the id**: `POST /people/bulk_match` with
   `{"details":[{"id":"<row id>","domain":"acme.com","first_name":"Cynthia","last_name_obfuscated":"Wo***g"}, …]}`
   (the names as the row has them: whom legacy BH knew is answered free), 10 a call, one credit
   ($0.0075) a match:
   full name, `linkedin_url`, `email`, `email_status`, `email_domain_catchall`, and the organisation
   (`primary_domain`, `estimated_num_employees`, `industry`, `keywords`, `country`,
   `linkedin_url`). Never match a person with no domain: nobody looked at their company.
   **Where the segment decides on funding, the owner or what the company does, match one at a time
   instead**: `POST /people/match` with the same fields as its body
   (`{"id":"<row id>","domain":"acme.com"}`), the same credit, and `person.organization` carries
   `total_funding`, `latest_funding_stage`, `funding_events`, `owned_by_organization_id` and
   `short_description` too. Never match in bulk and enrich the same companies after: that pays
   twice ($73.60 in one project on 2026-12-14, 9,867 companies).
6. **Judge each company on the match** (`bh companies judge` with the search as its source) before its
   person stands, and add every person you matched at a company that qualifies (`bh contacts
   upsert`) in the same page, not at the end of the run: a person paid for and neither added nor
   judged on is waste the engine counts (`matches_unused`, below). Work in pages: a page of companies screened, matched and judged before the next
   page is fetched. Read the share qualified on each page: under a third, the filters are finding the
   wrong companies — narrow them (a closer keyword tag or industry, the size band) before the next.
7. Before a matched person stands, read their profile as LinkedIn shows it now and check employer,
   role and territory yourself (sourcing-linkedin, "Look at each person yourself before they
   stand"): a match is Apollo's record, not proof they are there today. Then QuickEmailVerification
   on each address (email-finding).
8. Phones, when a person wants them, only for the people who will be called (a call list's,
   within `bh calls queue`'s `phones.room`, or leads of a plan with a call step; email-finding, section D),
   once they are contacts: a second `bulk_match` by their `linkedin_url` with
   `reveal_phone_number` (above), not one for everyone this search found. Never add
   `reveal_phone_number` to a match by id — the engine refuses it, for the numbers would
   reach nobody.

The engine holds the recipe: a match by a search row's id is refused with `company_disqualified` for
a person at a company the strategy's segments disqualified, and with `judge_first` for a person with
no domain while 60% of the last 200 companies those segments judged (at least 100, within 7 days)
were disqualified. `details.refused` lists the places refused; send the rest again.

It also holds what comes after: every person a match pays for is used — added as a contact
(archived with a note when they do not fit) or the company judged on their record — within 30
minutes. When half or more of the project's latest 300 people paid for (last 24 hours) are neither,
a match that would pay for new people is refused with `matches_unused` until they are; matching the
ones already paid for again is free (the cache answers them), so add them from that. And a project
enriches at most 500 companies a UTC day it has not decided on (no segment qualified them, no
contact works there): past that, `enrich_undecided`. That limit is on enrichment alone. Matches are
held by the project's daily cap on Apollo ($500 a UTC day unless an owner set another; `bh providers
caps`), about 67,000 of them, so agree the price with the person you work with before a run over more
than a few hundred companies. `bh brief` and `bh spend` show both per day
(`apolloPaid`). On 2026-12-10, 33% of the 48,000 people matched were never used (82% in one
project), and one project enriched 10,491 companies it never kept.

Its traps:

- **The size filter leaks**: 10–15 of every 30 matches were outside the segment's band on
  `estimated_num_employees` (2026-10-16). Re-check the size on the match and judge by it.
- **Catch-all shows before verification**: 3–17 of each segment's matches had
  `email_domain_catchall: true` — do not pay a verifier for those; they go by LinkedIn (email-finding, section B).
- **Keyword tags and industries leak**: a search for "embedded" or "healthcare" companies with an
  engineering title found logistics firms and mediators (2026-12-09). The share qualified on the
  first page shows it; a run of thousands shows it too late.
- **A person with no address, paid for like any other**: 12 of every 100 people matched off a search
  on 14–20 December 2026 came back without one, and `has_email: false` had said so for nearly all.
- **Enrich only what a match cannot settle.** An enrichment costs the credit a match costs and brings
  no person: enriching a company that then qualifies and matching its person pays twice. What only an
  enrichment says: the group's top parent (`ultimate_parent_organization`; a match names the direct
  owner alone) and the head count by department.
- **Do not resolve a people search row's employer elsewhere.** Its row names the organisation and
  nothing else: no domain, no LinkedIn page. A Generect name lookup is $0.007 a row, dearer than the
  match it was meant to save: on 2026-12-03 one project looked up 21,359 employers of search rows by
  name on Generect realtime ($163). Find the companies with the company search instead (step 1).

## Company enrichment — one credit a company

`POST /organizations/bulk_enrich` with `{"domains": [...]}` (up to 10) returns one organization per
domain, `null` for a domain Apollo does not know. `GET /organizations/enrich?domain=<domain>`
answers one as `organization`. **One credit ($0.0075) per company enriched**, nothing for a miss;
the engine books it by `unique_enriched_records` (the companies that came back). Both are guarded
against repeats, and every company either brings back is kept: `GET /organizations/enrich?domain=`
of a company anyone enriched in the last 180 days is answered free from the data cache
(`# from the cache`; `--again` buys it anew). So is a company with no owner whose person anyone
matched alone (`"source": "people_match"`): the same record but for the head count by department.

```sh
bh call apollo POST /organizations/bulk_enrich --segment <seg> --body '{"domains":["acme.com","globex.com"]}'
# apollo 200 · $0.0149 · 2 credits · 2 results
```

Each organization carries what the company search rows do not: `short_description`,
`estimated_num_employees`, `retail_location_count`, `num_suborganizations`, `keywords`,
`industry` and `ultimate_parent_organization`. That is what tells a multi-site company from a
single-site one, and catches a sponsor's portfolio company by its parent, before the company is
judged. For 1,000 domains it costs about $6.50; for the 23,500 rows of one company search, about
$153 — what one segment spent on 2026-12-09, enriching every row before judging it, to keep a few
hundred companies.

**Enrich what is decided, judge the rest on its row.** Enrichment is for a company the project has
decided on (qualified in a segment, or the employer of a contact) whose record a step needs (sizes
for copy, a parent for a group's exclusion). A company still in doubt is screened on its search row
and settled by matching one person with its domain (matched one at a time, the match brings the
same record with a person; "Sourcing a firmographic segment" above). The engine pays for at most
500 undecided companies a project a UTC day (`409 enrich_undecided`, the places in
`details.refused`; decided companies always go). Before a run over a source's companies, count the
undecided ones: past a few hundred, the recipe above is the way, not enrichment.

## Company search — one credit a page

`POST /mixed_companies/search` finds companies by firmographics and by what they hire for now. Its
filters go in the query string, like the people search: `q_organization_job_titles[]`,
`organization_job_posted_at_range[min]=<yyyy-mm-dd>`, `organization_locations[]`,
`organization_not_locations[]`, `organization_num_employees_ranges[]=51,200`,
`q_organization_domains_list[]`, `page`, `per_page` (up to 100).

```sh
bh call apollo POST "/mixed_companies/search?q_organization_job_titles[]=controller&organization_job_posted_at_range[min]=2026-10-01&organization_locations[]=United%20States&per_page=100&page=1" --segment <seg> --source <src>
# rows at organizations[] (and accounts[] for companies already saved in Apollo); pagination.total_entries
```

**A row's `id` is the company's in both lists**, the one `organization_ids[]` of the people search
takes. Apollo's own `id` on an `accounts[]` row is our account's record; the engine gives the company's
(`organization_id`) as `id` and keeps the account's as `account_id`. Never pass an `account_id`, or an
`id` saved from an `accounts[]` answer before 2026-12-31, as `organization_ids[]`: a people search by
it answers **0 people with no error**, which reads as nobody there.

**Where a company is: `organization_country`, `organization_state`, `organization_city` on an
`accounts[]` row, and `organization.country` (never `account.country`) on a match.** An account is
our own Apollo account's record of the company, and its `country`, `state` and `city` are a look-up
of whatever was typed there: `raw_address` "venice" made Osea Malibu, of Venice, California, Italian
(BH issue 1898). An `organizations[]` row has only its own `country`, which is right to take.

`GET /organizations/<organization id>/job_postings?page=1&per_page=25` lists one company's open
posts (`organization_job_postings[]`: `title`, `url`, `city`, `state`, `country`, `posted_at`,
`last_seen_at`) — the dated evidence for a hiring signal.

- **Price**: Apollo's API reference says each consumes **one credit per page** ($0.0075), whatever
  the page holds; the answers do not state it, so the engine books one credit per answered call
  under `company_search`. This was taken from Apollo's documentation, not measured on our account.
- Pages go up to 500 (50,000 records) on the company search; both are guarded against repeats.
- Use it when TheirStack (theirstack.md) has run out or for a quick hiring check; TheirStack's job
  filters are richer and its rows carry the posts.
## Limits and failures

- Treat 429 / 5xx as "try later"; bulk_match allows about 200 calls a minute.
- **The people search has three windows, per Apollo account — shared by every project**: 200 calls a
  minute, 6,000 an hour and **50,000 a day** (the first two seen in 429 answers on 2026-11-03, the
  hourly one soft — 7,611 calls went through in one hour; the day's on 2026-12-23, when it ran out at
  05:51 UTC and stayed shut until 19:18). A window opens with its first call and ends a fixed time
  after. The refusal says how long to wait (`wait <n>s`, and past 15 minutes the UTC time it opens
  again): wait that long, not seconds; on the day's window **stop the run**, a loop that retries for
  hours gets nothing. Seven projects together ran 170 a minute once, so one session's pacing cannot
  keep the account under it: pace batch checks well below (one call every 1.2 s at most), back off on
  the first 429, and do not run several threads.
- **A project's share of the day is 10,000 people searches in 24 hours**; past it the engine refuses
  with `409 apollo_search_share`, saying when the next one goes, so one project's run cannot close
  the search for the others. Before a long run, work out the calls: about 25 domains a call, and a
  company count or `q_organization_domains_list[]` beats one search per person or per company.
- **A 422 can be Apollo's own failure**, not a wrong request: "Couldn't connect to server" or
  "[401] … unable to authenticate user … for REST request [/people/_search]" came back for a request
  that answered 200 a minute later. Treat a 422 whose message is about connecting or
  authenticating inside Apollo like a 5xx: retry up to three times, 5–15 s apart. A 422 naming a
  parameter is the request's fault.
- The credits are the account's **lead credits** — one pool that matches, phone reveals and company
  enrichment all draw on — shared with whoever else uses the key (the legacy platform spends it too,
  unseen by the ledger). `bh providers` shows `creditsLeft` for it now: the last read less what
  calls booked since, and `creditsPerDay` what a day of work takes from it (the legacy platform's
  use included); an answer says when what is left is under a day. A match or bulk match that could take more than that (a credit a person, six
  with `reveal_phone_number`) is refused with `409 credits_short` before Apollo is asked. A `422`
  "You have insufficient credits! … lead credits" is Apollo's own refusal, nothing charged: do not
  retry it in a loop — the engine refuses the next one itself until a fresh read finds a top-up;
  tell a platform admin, and source meanwhile from what does not spend lead credits (finding
  companies and people). Not BetterContact: while the pool is out it refuses everyone Apollo was
  never asked about (`409 apollo_out`); their addresses and phones wait for the top-up.
- **A paused account.** A `422` whose `error_details.code` is
  `BILLING.AUTHORIZATION.PROSPECTING_PAUSED_FOR_PAYMENT` means a payment failed and Apollo answers
  nobody: nothing is charged and no search is recorded. The call's `bh_notice` says so, `bh providers`
  shows `paused` on Apollo (since when, and why), and the alerts channel is told once. BetterContact
  and FullEnrich wait as they do while the credits are out (`409 apollo_out`). Do not retry in a
  loop; ask again later: a request refused this way is free, and the first one Apollo answers ends
  the pause.
- Apollo's matching behaviour can change without notice — if a match suddenly answers nothing for
  obvious people, note it (`bh note add --kind insight`) and tell a person.
