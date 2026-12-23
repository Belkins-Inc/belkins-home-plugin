# `bh sql` recipes for orientation

`bh sql` is not scoped to the project. Every recipe filters with `@project`, which `bh sql` replaces
with the current project's id (quoted); run them as `bh sql "<query>"` — double quotes for the shell,
single quotes for SQL strings inside. One `select` per
call, read-only, 20 s timeout, 200 rows by default (`--limit` up to 1000; `truncated: true` means
there were more). Money columns are `*_usd`.

## Inbox — `inbox_queue`

What waits for triage — replies, automatic replies and reports about our answers, the same
messages `bh inbox` lists and `bh brief` counts — oldest first, with who and what they answered:

```sql
select thread_message_id, thread_id, kind, waiting, first_name, last_name, title, company, domain,
       strategy_id, replied_to_angle, left(body_text, 300) as body
from inbox_queue where project_id = @project order by sent_at
```

`bh inbox` shows the same queue with the engine's classification; use it to work the queue.

## Leads not moving — `stalled_enrollments`

```sql
select se.*, c.email, c.first_name, co.domain
from stalled_enrollments se
join strategies s on s.id = se.strategy_id
join contacts c on c.id = se.contact_id
left join companies co on co.id = c.company_id
where s.project_id = @project order by se.stuck_since nulls last
```

`stuck_code` (set by the engine: `no_copy` with `stuck_step`, `linkedin_not_configured`,
`mailbox_disconnected`, `linkedin_disconnected`, `other`) says why; `stuck_reason` keeps the details. A `paused` row with
`paused_until` in the past or null is a pause nobody resumed (e.g. `company_meeting` waiting for a
meeting outcome).

## Goal — `goal_progress`

```sql
select month, meetings_target, counts, achieved, scheduled
from goal_progress where project_id = @project order by month desc limit 3
```

`counts = 'qualified'` counts only held meetings with outcome qualified / opportunity / won;
`counts = 'held'` every held one; `counts = 'booked'` every meeting booked in the month (the project's
zone, a moved one when first booked) that is to come, held or missed (`scheduled`, `held`, `no_show`),
wherever it falls: never add `scheduled` to it.

## Strategies × segments — `strategy_segment_usage`

What each strategy has taken out of each segment and what it produced:

```sql
select st.name as strategy, sg.name as segment, u.status, u.qualified_companies, u.companies_worked,
       u.companies_left, u.enrolled, u.replied, u.positive, u.meetings, u.good_meetings
from strategy_segment_usage u
join strategies st on st.id = u.strategy_id
join segments sg on sg.id = u.segment_id
where st.project_id = @project
```

`companies_left` near zero → the segment needs more sourcing (or a new segment) before the strategy
runs dry; the engine will only open a task when it does.

## Segments — `segment_usage`

```sql
select name, status, estimated_companies, companies_found, qualified, disqualified, not_yet_judged,
       waiting_on_client, qualified_pct, active_sources, searches, last_search_at
from segment_usage where project_id = @project
```

`not_yet_judged` > 0 → companies found and not decided; `waiting_on_client` of them are held on an
open client question, the rest wait on a fact (the engine opens a judging task for them after two
days). `qualified_pct` is qualified against the
estimated market.

## Sources — `source_usage`

```sql
select sg.name as segment, u.kind, u.name, u.status, u.estimated_companies, u.companies_found,
       u.qualified, u.disqualified, u.searches, u.last_search_at
from source_usage u join segments sg on sg.id = u.segment_id
where sg.project_id = @project order by sg.name, u.name
```

Qualified per search (`qualified / nullif(searches, 0)`) says which source to keep working; its cost
per qualified company (`search_cost_usd / nullif(qualified, 0)`) says which to keep paying for. The
cost is the project's team's to read, not a server run's (Spend below).
`bh sources` shows the same with each source's query and cursor.

## Recent activity

```sql
select at, type, actor_via, summary, data
from events where project_id = @project order by at desc limit 50
```

Hand-overs only: add `and type = 'agent.session'`.

## Spend

A project's money (its spend, a call's or a search's cost) is read by the people on its team and the organisation's admins and owners (docs/decisions/agency-access.md; an admin reads every project's spend rows, those off their teams by project id, and `bh org spend` names them); a server run reads none, and `bh sql` refuses it a cost column. What a call will cost is in `bh providers`. The team reads it so:

```sql
select provider, count(*) as calls, sum(cost_usd) as usd
from provider_calls where project_id = @project and at > now() - interval '30 days'
group by provider order by usd desc nulls last
```

`bh spend` gives this month's totals by provider.

## Earlier searches (before any paid call)

```sql
select s.ran_at, s.provider, s.query, s.cursor, s.results, s.new_records, so.name as source
from searches s left join segment_sources so on so.id = s.source_id
where s.project_id = @project order by s.ran_at desc limit 50
```

Same request already paid for:

```sql
select at, provider, endpoint, params, results
from provider_calls where project_id = @project and endpoint like '%<fragment>%' order by at desc
```

What a batch cost (a person's run; add `cost_usd` to either query above):

```sql
select provider, endpoint, count(*) as calls, sum(results) as results, sum(cost_usd) as usd
from provider_calls where project_id = @project and at > now() - interval '2 hours'
group by provider, endpoint order by usd desc nulls last
```

## Other agencies' projects — `bh sql --agencies`

When the project opens a market its agency never wrote to, another agency may have. If the
platform admin opened your agency to the others (`bh orgs` shows `agencySql: true`),
`bh sql --agencies "<query>"` reads every project of every such agency, yours included: leads,
companies, strategies and their texts, replies, mailboxes, placement. No money, and another
agency's staff, senders and domains are not there. `bh schema --agencies` lists what it reads.

The answer's `organisations` lists the agencies read, `yours: true` on your own. Name a row's
agency by its project's organisation (`projects.organisation_id` → `organisations.slug`), never by
`projects.agency_name`: that is the name the leads see, and one agency's project may carry another's.
When you report a figure, say whose projects it came from.

One read at a time, 10 s, one core: filter to the market first, then group. `busy` means another
read is running; read again in a few seconds.

```sql
select o.slug as organisation, co.industry,
       count(*) filter (where eo.contacted) as contacted,
       count(*) filter (where eo.replied) as replied,
       count(*) filter (where eo.positive) as positive
from enrollment_outcomes eo
join enrollments e on e.id = eo.enrollment_id
join contacts c on c.id = e.contact_id
join companies co on co.id = c.company_id
join strategies s on s.id = eo.strategy_id
join projects p on p.id = s.project_id
join organisations o on o.id = p.organisation_id
where co.industry ilike '%logistics%'
group by 1, 2 order by contacted desc
```
