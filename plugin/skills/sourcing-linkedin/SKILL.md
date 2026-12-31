---
name: sourcing-linkedin
description: Finding companies and the people inside them from LinkedIn data (Generect, with Apollo for name lookups) — count free, page with cursors, record every search, upsert, judge against the segment. Use when a segment has (or needs) a linkedin source, or a strategy needs more contacts at qualified companies.
---

# Sourcing from LinkedIn data

Provider details (fields, filters, prices, traps) are in the `providers` skill:
[generect](../providers/references/generect.md), [apollo](../providers/references/apollo.md).
Read the `providers` SKILL.md first if you have not this session.

## Read first

```sh
bh brief                         # notes, rules, exclusions, open questions, what the last session left
bh segments; bh sources          # criteria, each source's query, cursor, found/qualified, spend
bh exclusions; bh personas
bh strategy show <strategy-id>   # its segments, persona ladder (priority order), max_per_company
bh sql "select segment_id, status, qualified_companies, companies_worked, companies_left, enrolled,
               replied, positive, meetings from strategy_segment_usage where strategy_id = '<id>'"
bh sql "select ran_at, query, cursor, results, new_records, duplicates, note
        from searches where source_id = '<source-id>' order by ran_at desc"
```

## Where the next contacts come from — cheapest first

Decide before spending, and write the reason in one sentence (a note or the session summary):

1. **Qualified companies nobody has looked inside yet** (`companies_left` in
   `strategy_segment_usage`) — no market is bought, only people.
2. **People off the segment** (lead walk, no company named) — only when the segment is defined by
   industry, country and size alone; the employer comes on the row but must still pass the segment.
   Cheapest measured: Apollo's company search, each row screened free, then one person matched at
   each company left, with its domain, and the company judged on the match (apollo.md, "Sourcing a
   firmographic segment") — about 2.4 credits a qualified company against 4.3 matching blind.
   Match the people whose row says `has_email: true` first; one without an address is a credit for
   LinkedIn or a call alone (apollo.md, step 4 of that recipe).
   Its size filter leaks, so re-check the size on each match. Phones never ride on the match by id:
   upsert the people who stand, then ask their phones by profile. Generect's lead walk is the other way.
3. **More companies** from the source, from its cursor.
4. Nothing left: the source is `exhausted`. Do not widen the segment yourself — propose a looser
   definition to a person (`bh question add` if the client decides, else `bh task open`), and say what
   was exhausted and what it produced.

## A. Companies

1. **Source.** One per query. Create it with the Generect body (without paging) as its query:

   ```sh
   bh source add <segment-id> --kind linkedin --provider generect \
     --name "LinkedIn: US retail, 51–500" \
     --query '{"industries":["Retail"],"locations":["United States"],"headcounts":["51-200","201-500"]}' \
     --body "Generect database index. Qualify on: sells online, own support team. Signal: what they sell, headcount."
   ```

   Translate the client's exclusions into the query (`exclude_locations`, `exclude_industries`,
   headcount bands) so you do not pay for rows the engine will refuse to qualify.

   **Default filters for every new source**, unless the segment is about one of them: a project
   aims at no more than $0.05 a verified enrolled lead (`bh spend` → `perLead`; a task opens above
   the project's limit), and most of that is company rows bought and then disqualified. So:
   - exclude what the project already holds from other sources (`exclude_domains`, generect.md);
     what this source bought the engine leaves out by itself (step 3);
   - exclude the recurring disqualifiers by industry and company type: banks and credit unions,
     investment managers and VC, government and non-profits, games studios, staffing, resellers;
   - check the employee floor on `headcount_exact` as well as the band: a company in the 11–50 band
     that lists 1–10 people is under it, and is dropped before it is judged or paid for further;
   - a band that straddles the segment's floor (51–200 against 70) is not refused when the stored
     `employeeCount` is the band's lower bound and the band is in `facts` (`linkedin_size`,
     `headcount_range`…); a headcount you checked (LinkedIn members, Apollo's estimate) goes on the
     verdict as `"signal": {"headcount": 88}`, and the engine judges the size on it;
   - two people a company (`max_per_company`, 2 by default), at different personas.
2. **Count (free)** with the same body. Adjust until the number is the market you meant (a count of
   2 million is a missing filter; 0 is a misspelled value). `bh source update <id> --estimate <n>`.
3. **Page from offset 0, always with `--source`.** The engine adds to `exclude_ids` every company
   this source has bought (on any day, by any session), so each page at `offset_by` 0 is the next
   companies nobody bought for it; stderr says how many it left out. Never page by offset: Generect
   inserts rows inside its order from one day to the next, and a saved offset re-bought some rows and
   skipped others (#1324). The engine refuses a source's page at any other offset. Start with
   `limit_by` 25, read the rows, then go wider (100–500). A count with `--source` is what is left.

   ```sh
   bh call generect POST /search/database/companies/ --segment <seg> --source <src> \
     --body '{…query…, "limit_by": 100, "offset_by": 0}' > /tmp/<slug>-li-p3.json 2> /tmp/<slug>-li-p3.meta
   ```

   Every company a page bought is kept with the source and in the cache, even rows you did not
   upsert and an answer too long for `bh call show` to give whole: read them back free with
   `bh sql "select lc.domain, lc.data from source_rows_bought b join linkedin_companies lc
   on lc.linkedin_id = b.row_id where b.source_id = '<src>'"`.
4. **Record the search** — before anything else, so the cursor moves even if the session dies:

   ```sh
   bh search record --file - <<'EOF'
   {"kind":"companies","sourceId":"<src>","provider":"generect",
    "query":{…the body you sent…},"cursor":"300","results":100,"newRecords":87,"duplicates":13,
    "callIds":["<call id from stderr>"],"note":"page 3; 13 already held from the Trustpilot source"}
   EOF
   ```

   Leave `cursor` out for a Generect company source (the engine walks it by what it bought; an
   old offset there means nothing). Duplicates: domains already in `companies` (check with
   `bh sql` before recording).
5. **Upsert** (`bh companies upsert --file rows.jsonl`): `domain` (the company's own site: a
   provider's `website` is often a bit.ly, linktr.ee, a jobs portal or a LinkedIn page, which the
   engine refuses with `not_a_company_domain` — take the site from the company's page or a search;
   a company with no site of its own is still saved by its `linkedinUrl` alone, `domain` left out:
   the answer says `keptBy: "linkedin"` and every other field is kept), `name`, `country` as
   ISO-2 from the last part of `location`, else `hq_country_code` (a `location` of only "Turkey"
   comes with the code US: `providers`, generect.md), `employeeCount` from `headcount_exact`, `industry`, `linkedinUrl`
   (`https://www.linkedin.com/company/<linkedin_urn>` — the lead search needs it), `timezone` when
   the HQ city makes it plain, `source: "generect"`, and `facts` as `{key: {value, source, note}}`
   (description, tagline, specialities, founded year, company type). A company the project already
   has keeps the employee count its first source gave: another source's is kept beside it in the
   `employee_counts` fact, and the answer's row says `employeeCountKept` (`uncertain` when the two
   are more than ten times apart: check the headcount and judge with `signal.headcount`). A row
   that differs from the company in two of LinkedIn page, country and a tenfold headcount is
   another entity on the same domain (a subsidiary, a namesake): the answer says `otherEntity` and
   nothing of it is written. Only when the row is the company itself and the stored record is the
   wrong one, send it again with `"overwrite": true`. `countryKept` on a row says its country was
   not saved, what the company has instead and why: its state or its LinkedIn page says another.
   Check it on the company's site before you send that row with `"overwrite": true`.
6. **Judge** (`bh companies judge <segment-id> --file verdicts.jsonl`), every row with `sourceId`
   and `searchId`:
   - `qualified` — passes every criterion you can check; a `reason` says why in a sentence ("DTC
     apparel brand, 120 people, US"), `evidence` the facts it rests on, and `signal` what copy can
     use (what they sell, how big).
   - `disqualified` — with a `reason` a teammate would accept: "agency, not a retailer",
     "competitor", "existing customer", "under 50 people".
   - `new` — cannot tell from the row; research it (`sourcing-web`) before qualifying.
   The engine refuses to qualify a company that breaks a client exclusion and says which; that is
   not an error to work around. The index's industry is loose (a garage labelled Software
   Development) — judge what the company does, from its description.
7. **Repeat** until the page is empty → `bh source update <id> --status exhausted`. There is no
   10,000-row wall: each page starts at 0. A source refused for leaving out more than 50,000 is
   exhausted too: split what is left of its query into new sources.

## B. People for a strategy

1. **The ladder**: the strategy's personas in priority order, their `titles` and `excluded_titles`.
   Send the whole ladder as one `job_titles` list; include abbreviations and long forms.
2. **Which companies**: qualified companies in the strategy's segments with a LinkedIn page and no
   contacts for this strategy yet:

   ```sh
   bh sql "select c.id, c.domain, c.linkedin_url from segment_companies sc
           join companies c on c.id = sc.company_id
           join strategy_segments ss on ss.segment_id = sc.segment_id and ss.strategy_id = '<strategy>'
           where sc.status = 'qualified' and c.linkedin_url is not null
             and not exists (select 1 from strategy_companies stc
                             where stc.strategy_id = ss.strategy_id and stc.company_id = c.id
                               and (stc.status <> 'pending' or stc.excluded))" --limit 50
   ```

   `strategy_companies` is what the strategy has already worked: the engine raises a company to
   `contacts_found` and `enrolled` as its people stand, and step 7 below writes the two words only
   a search can say. `excluded` marks a company a person kept out of this strategy (`bh strategy
   exclude`). `strategy_segment_usage.companies_left` counts the same rows, so the screen and this
   query agree on what is still to do.

   A company with no LinkedIn page cannot be searched inside: find its page first — the cache by
   domain, the company's own site, then Generect realtime by name (generect.md, cheapest first) —
   or leave it. A company known only as the employer named on an Apollo people-search row is not
   one of these: its people come by Apollo's match, which carries the page (apollo.md, "Sourcing a
   firmographic segment"), not by a name lookup here and a Generect search inside it.

   Another project may have bought people there already: `bh cache people <company_link>` lists
   them free (only those bought, so it never proves nobody else fits). Enough who fit the ladder →
   take them from there and skip the paid search.
3. **Search inside each company, rung by rung**, with `company_link`, `--strategy <id> --company
   <id>` (a lead count while sizing, before any strategy exists, takes `--segment <id>` instead):
   - the top rung's titles first, `limit_by` = `max_per_company`; the next rung only for the places
     still empty. One list of the whole ladder with a wide `limit_by` buys rows the cap throws away:
     one project paid for 12,700 people in October and kept 21%.
   - **Too few kept → realtime** with the same body (generect.md, "Inside one company, live"): the
     database index misses people, most at small companies. Every realtime call costs at least
     $0.007, an empty answer too, and can take minutes: skip it where the free database count
     shows many people held and none fit (the ladder is the gap, not the index).
     Check each realtime row's employer, duplicates and title before keeping it.
   - Record each search (the database one and the realtime one apart) as a contact search, with
     what was dropped and why:
     `{"kind":"contacts","strategyId":…,"companyId":…,"provider":"generect","query":…,"results":…,"newRecords":…,"callIds":[…],"dropped":{"title":5,"over_cap":2}}`.
     The reasons: `former`, `title` (outside the ladder or an excluded title), `over_cap` (past
     `max_per_company`), `other_company` (realtime answered someone else's people), `duplicate`
     (already held, or the same person twice), `location` (outside the strategy's region, or in a
     part of it a rule holds out), `invalid` (a fake or placeholder record). They are what answers
     "why was this lead not found".
4. **Keep only people who fit**: `is_current` not false; the title fits a rung of the ladder; within
   `max_per_company`, highest rung first. Ask the engine rather than matching words yourself:
   `bh strategy titles <strategy-id> --file titles.json` (`["<title>", …]`, free) answers each title
   with the first rung it fits (`rung`, `personaId`, `matched`) or why it fits none. A ladder title
   fits only as the role itself — not in front of another role ("Principal Accountant", "Marketing
   Director Assistant", "Principal Trumpet"), not inside what a role is over ("Assistant to the
   CEO"), not behind Vice, Assistant, Associate, Deputy, Regional, Junior or Former ("Vice
   President", "Deputy Managing Partner"); a director alone on the ladder (Directeur, Direktør) is
   the head of the company and fits no director of a function ("Directeur Marketing", "Commercieel
   Directeur"); a ladder title naming a function fits in any order ("Manager of Supplier
   Diversity", "Supplier Diversity Compliance Manager" fit "Supplier Diversity Manager") — and a
   rung's excluded titles, as whole words, keep the title off that rung (#1166). Do not match
   titles by keyword yourself: what the engine refuses, it says why.
   People who do not fit are not stored — the search's counts and `dropped` keep the record.
5. **Upsert contacts**: `linkedinUrl` (the vanity `/in/<slug>` form, no query, no trailing slash),
   `firstName` / `lastName` from `full_name` (or pass it as `fullName`: the engine splits it when
   the parts are empty), `title`, `companyDomain` (or, for an employer with no
   site of its own, `companyLinkedinUrl`: its LinkedIn company page), `country` / `timezone` from
   `location` when plain, `source: "generect"`, `facts` (e.g. how long in role, which persona rung
   the title matched). No email yet — leave `email` and `emailStatus` out. Nobody stands yet.
6. **Look at each person yourself, then stand them** ("Look at each person yourself before they stand", below). Only the people you looked at
   and who passed stand: `bh stand <strategy-id> --contact <id> --status candidate` (one call per
   contact); several at once with `bh stand <strategy-id> --file people.jsonl`, one
   `{"contactId","status","personaId"}` per line. The ones who failed stand `rejected` with what
   you saw as the reason.

7. **Say what the search came to** — `bh worked <strategy-id> --file companies.jsonl`, one
   `{"domain","status"}` per line: `no_match` when the company was searched (realtime too) and nobody fits,
   `exhausted` when there is nobody left to find there. Both are refused for a company whose people
   already stand in this strategy, because the counts would then grow back over work being done.
   Companies with people found need no row — standing them wrote it.
8. **Addresses** next: the `email-finding` skill. A contact with a LinkedIn URL and no address can
   still go on a LinkedIn-only plan.
9. A stored contact that turns out wrong for the strategy:
   `bh stand <strategy-id> --contact <id> --status rejected --reason "<why>"` — never looked at again.

## Look at each person yourself before they stand

A provider's row is a claim, not a lead. Apollo's and Generect's index rows can be months old, name
a namesake, carry a title the person left, or sit at a company the filter let through. **By
default, nobody stands as a candidate, and nobody is enrolled, until you have looked at them
yourself** — in a person's session, in auto mode and in a scheduled run alike. Only a person saying
so in this session ("enroll them without checking, I have looked") lifts it, for that batch, and
the session summary says so. A filter, a count, `bh strategy titles` or the engine's own check
before the first step is not your look: the engine's check comes days later, after the copy is
written and the lead is counted as in hand.

For each person you mean to stand (the batch you will enroll, not every row a page bought):

1. **Read their profile as LinkedIn shows it now**:
   `bh call generect POST /leads/by_link/ --contact <id> --body '{"url":"<their linkedinUrl>"}'`
   ($0.0045, from the cache when bought in the last 30 days: `bh cache person <url>` first). The
   engine's check before the first step reads the same profile and takes it from the cache, so
   reading it now costs nothing over what the lead would cost anyway. A row a database search bought
   never stands in for it (#1139). An Apollo match carries no fresh profile either: read it the same way.
2. **Check, on that profile**:
   - **The employer**: a current position at this company — its LinkedIn page or its site, not a
     name that only looks alike; no newer full-time job elsewhere in the headline.
   - **The role**: the title today, not the index's, fits a rung of the ladder
     (`bh strategy titles`), at the level the persona means; read the headline and the position's
     own words, not only the title.
   - **The territory**: where they sit and what the title covers is inside the strategy's region
     (persona-design, "Judge the role's territory").
   - **The person**: a real profile (a name, a photo or a history, not a placeholder or a
     recruiter's shell), and not someone already held under another profile (`bh sql` by name at
     the company).
3. **Check the company once per company**, not per person: what it does fits the segment, from its
   description or its site rather than the index's industry label, and its size on the match, not
   the search's band (Apollo's size filter leaks: apollo.md).
4. **Decide and record**: passed → stand `candidate`, with what you checked on the contact's
   `facts` (`{"checked": {"value": "current at <company> as <title>", "source": "generect lead by
   link", "note": "<date>"}}` through `bh contacts upsert`); failed → `bh stand … --status rejected
   --reason "<what the profile showed>"` ("LinkedIn shows them at Acme since 2026-03", "Project
   Engineer, not COO"); left the company → `bh contacts move <id> --company none --note "<what the
   profile showed>"` (a person's session) or `rejected` with that reason.

When you hand over (`bh session end`, a summary, a message to a person), say how many you looked at,
how many passed, and why the others were dropped. Never say a list is ready, fine or good to send
without that.

## Why a lead was not found

Someone has a person (another tool's list, a teammate's search) we did not find. Answer from data,
in this order, before buying anything:

1. **Held?** `bh sql "select … from contacts where linkedin_url …"` or by name and company — maybe
   found, then rejected (`bh stand … rejected` keeps the reason).
2. **Searched?** `bh sql "select ran_at, query, results, new_records, dropped, note from searches
   where company_id = '<id>' order by ran_at"` — never searched (no LinkedIn page, the strategy did
   not reach it), or searched and dropped: `dropped` says why (`title` → the ladder lacks the
   person's title, `over_cap` → others came first).
3. **In the index?** Free counts: `{"company_link": …}` alone, then with the ladder, then with the
   person's own title. Held and not matched → the ladder; not held → the database index lacks them,
   and realtime is the way (generect.md).

Say which of these it was; a missing title is a persona change for a person to approve
(`persona-design`), not a quiet widening of the ladder.

## Rules

- Nobody stands as a candidate on a provider's row alone: read their profile first ("Look at each
  person yourself before they stand").
- Count before paging; page small before paging wide; a company page names its `--source` and
  starts at `offset_by` 0.
- One source = one query. A different query is a new source (or `bh source add` with the same name
  to update its query); what the source bought under the old query is still left out.
- Every paid search is recorded with its call ids. A search not recorded is money nobody can see.
- A page paid for but lost from the scratch file: `bh call show <call-id>`, not the same call again;
  `bh call list --source <id>` finds the id.
- Never invent a company, a person, a domain or a title. A row without a domain is dropped.
- Company `country` is ISO-2 and drives send windows and the holidays skipped; a US or Canadian company's
  timezone comes from its state or city, not from the project's: write the state as
  `facts.hq_state` (code or name, plain or `{value, source}`) and the engine sets the timezone for
  the US, Canada and Australia.

## Before you stop

- `bh source update` any source whose status changed; the cursor is already moved by `search record`.
- `bh note add --kind insight` for anything the next session needs (a filter that did not narrow,
  a sub-industry that produced only agencies, a better title list).
- `bh session end --summary "…"`: companies found / qualified / disqualified per source, contacts
  added per strategy, what was spent, what is left in each source, what to do next.

## Common mistakes

- Company filters without the `company_` prefix on the lead search (`locations` = where the person
  lives).
- Filtering people by `company_headcounts` on the lead index (almost empty there).
- A parent industry on leads without its children (disjoint on leads, nested on companies).
- Writing `hq_country` ("United Kingdom") as the company's country — it must be `GB`.
- Working out a country from the city's name: Venice is in California and Italy, Newtown in
  Pennsylvania and Wales. With no country and no state, leave `country` out.
- Qualifying from the provider's industry label alone.
- Enrolling former employees (`is_current: false`).
- Standing people as candidates, or telling a person the leads are fine, from the index rows and a
  title match without having read each one's profile.
- Calling a company with no row "nobody fits" before asking realtime: the database index may simply
  not hold its people.
- Keeping a realtime row without checking its employer (`linkedin_company_id`).
- Looking up the employers of Apollo people-search rows by name on Generect realtime: $0.007 a
  name for a page Apollo's $0.0075 match carries with the person
  (21,359 lookups, $163, in one project on 2026-12-03).
