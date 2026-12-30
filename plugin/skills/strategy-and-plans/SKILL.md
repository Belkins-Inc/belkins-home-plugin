---
name: strategy-and-plans
description: How to build a strategy in bh (segments x personas x what we say x how we send) on a proposal a person approved, choose its channels from evidence, set its plan templates and steps, check the senders can carry the goal, enroll leads, get it ready for a person to launch, and keep it full and healthy afterwards. Use when creating or changing a strategy, setting plans, enrolling contacts, preparing a launch, or when a task says a strategy is below its target or unhealthy.
---

# Strategy and plans

A strategy picks segments and personas (in priority order, with an angle per persona), says what we
offer (the brief), holds plan templates (one per data situation), senders and a schedule. Every
enrolled lead gets its own plan: its `messages` rows, copied from the template. The engine executes
plans and protects; it never sources, enrolls or launches.

Rights: a scheduled agent (server agent) may not enroll, launch or pause. If you run under a
scheduled-agent token and a strategy needs any of these, open a task for a person (`bh task open`).

## Read first

1. `bh brief` — goal, rules, exclusions, open questions, tasks, queues.
2. `bh strategies`, then `bh strategy show <id>` for any strategy you touch (settings, personas,
   plans, enrollment counts, `beforeLaunch`).
3. `bh segments`, `bh personas`, `bh senders`, `bh mailboxes` — the ids you will reference.
4. `bh note list --kind decision` and `--kind rule` — client rules that shape the brief and copy,
   and the approval of the segments this strategy draws on.
5. Where the strategy already runs: `bh sql "select segment_id, status, qualified_companies, companies_worked, companies_left, enrolled, replied, positive, meetings from strategy_segment_usage where strategy_id = '<id>'"`.
6. The brief's "Previous outreach" part and this project's replies by channel — what the channel
   choice is made from (section 3).

## Procedure

### 1. Start from an approved proposal

The order is **analyse, propose, get a person's approval, then collect**. A strategy is built on
segments a person approved (`segment-design`, "Propose, then stop"): a `decision` note on the
segment and the approval task closed. No approval, or the task still open → stop; nothing is bought
for this strategy — people, addresses, verification — until it is closed.

The strategy's own choices are part of that proposal, because they change what the client gets:
which personas and in what order, people per company, how segments split across strategies, the
channels (section 3) and whether the senders can carry the goal (section 5). Drafting a strategy is
free; when one of these choices differs from what was approved, put the difference in front of the
person again and stop before paying or enrolling.

**A strategy that tests an idea names its hypothesis.** A second persona against the main one, a
vertical the client has not confirmed, a strategy B beside strategy A: the idea is a hypothesis
(`bh hypothesis add --strategy <id> --claim … --metric … --threshold …`, see `project-orientation`),
and the strategy is built as its test. Drafting it is free; nothing is bought or enrolled for it
until a person has moved the hypothesis to `testing` (`bh hypothesis update <id> --status
testing`). An alternative you considered and did not build is written down the same way, as
`proposed` or `parked`, so it is not lost.

### 2. Create the strategy

Write the settings to a file and run `bh strategy create --file strategy.json`. Only `name` is
required; everything else can follow with `bh strategy update <id> --file …` (same fields, partial).
`segments`, `personas` and `senders`, when passed, **replace** the whole list. Full field list,
defaults and an example: [references/strategy-json.md](references/strategy-json.md).

- `brief` (markdown) is what every message is written from. Structure it as the strategy level of
  Messaging: **Offer and call to action**, **Tone**, **Avoid**, plus **Proof** the client approved.
  One or two sentences per field, at most ~400 characters each. Write only what the client
  approved (client brief, notes); where there is nothing, say so in one sentence instead of
  inventing a claim, number or case study. No placeholders.
- `personas` in priority order; each `angle` is the persona level: the pain or trigger for this
  role in this segment, the one thesis that lands, the proof that convinces. The role's concerns come
  from what is written down (persona description, client brief), never inferred from a job title.
- Pick senders whose mailboxes are active (`bh mailboxes`). A sender with no signature sends
  unsigned email (the engine appends `senders.signature`); fix that before copy is written:
  `bh sender update <id> --signature "<text>"` (a person only; `--name`, `--title` likewise).

### 3. Choose channels from evidence

Channels follow what this client's market has answered, not habit and not only what is connected.
Before choosing templates, read the reply rate per channel from every history there is:

- this project's own sends — "Replies by channel" in [references/queries.md](references/queries.md);
- the client's previous outreach — the brief's "Previous outreach" part (`client-brief`).

Compare like with like: replies per lead reached on each channel, with the base beside each rate.
One meeting is evidence too — the channel it came from is in the plan unless there is a reason
written down. State the choice against the numbers in a note:

```
bh note add --kind decision --strategy <id> --title "Email and LinkedIn: LinkedIn replied at 20% of accepted, email at 0.13% of sends" \
  --body "<the rates, their base and source; why this mix>"
```

**Calling in an omni-channel plan.** Where a strategy calls (email, LinkedIn and calling; or email
and calling), calling starts in the lead's first week, never at the end of the sequence: the lead
goes to the callers once it has had two emails and the LinkedIn invite, or two emails where the
plan has no LinkedIn. Put a `call` step in the plan right after those steps (example in
[references/plans.md](references/plans.md)); the engine puts each lead on the strategy's call list
when it gets there, and the dialer's callers see it. A strategy that calls keeps the **base of its
calling script** beside its emails and LinkedIn: `bh strategy update <id> --file` with
`{"callScript": "..."}`, written with the call-scripts skill before the first lead reaches the step.
The engine sends it to the dialer for each lead its call step lists, with `{first}`, `{full}`,
`{company}` and `{title}` filled in; scripts written for one person replace it. How often the
dialer calls each lead is the strategy's too, set before launch: `{"callPolicy": {"attempts": 5,
"spacingMinutes": 30, "openForDays": 14}}` in the same file (3 tries half an hour apart for 14 days for
what is left out; `bh behaviour calls-and-phones`, "A call step in a plan"); a second call step in the
plan adds no tries unless it carries its own. To call in blocks between emails (emails 1 to 3, five
tries, emails 4 to 6, five more), give each block's call step its own `"callPolicy"` (on the step in
`bh plan set`, or `bh plan step <strategy-id> <step-id> --file` with `{"callPolicy": {...}}`, a
person): its leads go on that step's own list with those tries, what it leaves out the strategy's,
and joining it ends the block before; keep `openForDays` short enough that a block ends before the
next emails (`bh behaviour enrollment-and-plans`, "Calling in blocks between emails"). Find the numbers before that point,
for the leads of this strategy only (`bh phones`; email-finding, section D; a paid phone lookup is
quoted to a person before it runs); a strategy with no call step needs none. For leads enrolled before
the plan had a call step, build the list by hand from "Leads with their first steps sent" in
[references/queries.md](references/queries.md) with `bh calls create` (a person only).

**Telegram in a plan.** A sender who has linked their own Telegram (`bh telegram`) can carry a
`telegram_message` step in any plan, beside the email and LinkedIn steps: it goes from that
sender's Telegram, only to a lead it already talks to (a peer matched to the contact, with the
telegram-peers skill). Enrolling gives a lead a sender whose Telegram knows them when one of the
strategy's senders does; a lead nobody's Telegram knows has its Telegram steps skipped
(`no_telegram_peer`) and goes on with the rest. So a Telegram step suits a strategy whose senders
know many of its contacts (a founder's network, past clients, an event's attendees): match the peers
before the leads reach the step, and say in the note how many contacts a sender's Telegram knows.
An account sends at most 20 a day by default, a minute or more apart.

Where email is an order of magnitude behind, an email-only plan needs its reason in that note.
When the evidence favours LinkedIn and no account is connected, that is a task for a person to
connect one (`bh task open`), and the proposal says what the plan loses meanwhile — not a quiet
email-only plan. No history anywhere → say so in the note and give each step a `hypothesis` the
first results can answer. (A step's `hypothesis` is what that step should prove; an idea about the
market, the buyer or the offer is a project hypothesis, `bh hypothesis add`.)

### 4. Set the plan templates — before the first enrollment

`bh plan set <strategy-id> --file plans.json` replaces all templates. With leads enrolled it works
only while the strategy is a **draft that has sent nothing**, and only for a person: the leads' own
plans are copied again from the new templates, copy already written is kept for every step that
keeps its channel and the lead's variant (a lead keeps its variant where the step still has one of
that name; copy whose variant changed needs copy again), and the file must keep every template kind
live leads are on. A template whose leads have all ended (stopped or completed) may be left out:
those leads keep their history and no plan, which is how a draft drops its `linkedin_only` template
to launch email-only once that template's leads are stopped (`bh lead stop`). Once launched, or once anything was sent, it is refused, so settle the steps before
launch; after that `bh plan step` edits a step's guidance (which holds for each of its variants; not
while the strategy's copy is approved, `bh copy approve`: the copywriting skill), a
variant's own (`{"variants": [{"name": "…", "guidance": "…"}]}`, names it has), or gives a step
without variants 2 to 4 that split its unsent messages (copy written under an angle of a variant's
name goes to it; other written copy stays, counted as `writtenBefore`), and `bh plan
add-template <strategy-id> --file template.json` adds a template kind the strategy lacks (an
`email_only` beside an `email_and_linkedin`), leaving the others and every lead's plan as they are.
Accepted values:

- `appliesWhen`: `email_and_linkedin`, `email_only`, `linkedin_only` (one template each at most).
- step `channel`: `email`, `linkedin_invite`, `linkedin_message`, `call`, `telegram_message`. A
  `telegram_message` step is one chat message from the sender's own Telegram to a lead it knows,
  else skipped (`no_telegram_peer`); it takes no `anchor`, `condition` or `track`. A `call` step puts the
  lead on the strategy's call list when the lead reaches it (one list a strategy, handed to the
  dialer when the project is linked); its `guidance` is the caller's brief (why we call now), the
  strategy's `callScript` what they say, its `callPolicy` how many tries the dialer gives them (or
  the step's own `callPolicy`, `{"attempts","spacingMinutes","openForDays"}`, on a list of its own:
  a block of calls), and it has no copy. A lead with no live number off do-not-call has it skipped (`no_phone`). Numbers come before
  the step falls due: `bh phones` (a paid lookup is quoted to a person first).
- `delayDays` (default 3): send days after the anchor; forced to 0 on step 1.
- `delayHours` (0 to 23, default 0): hours on top of `delayDays`, then the next moment the send
  window allows. "8 hours after connecting" is a message with `anchor: invite_accepted`,
  `delayDays: 0`, `delayHours: 8`.
- `anchor`: `previous_step` (default) or `invite_accepted` (a LinkedIn message timed from acceptance).
- `condition`: `null` (always), `invite_accepted`, `invite_not_accepted`.
- `maxWaitDays` (default 10): a step whose condition is still unmet this long after it fell due is
  skipped and the next one is scheduled.
- `newThread` (email, default false): start a new thread with its own subject instead of "Re:".
- `threadOf` (a follow-up email, default null): the position of the earlier email step whose
  thread it continues; null is the thread of the latest earlier email that opened one. That is the
  house rule, every project's: an email with a subject of its own (`newThread`) opens a thread, and
  one without answers the latest thread opened. A two-thread sequence (emails 1 and 2, then 3 and 4)
  is step 3 `"newThread": true` and step 4 with no `threadOf`: email 4 goes as
  "Re: <email 3's subject>" in email 3's thread. Name `threadOf` only to send a follow-up back to an
  older thread, and only when the person asked for it (until 2026-12-08 null meant the first email's
  thread, so a fourth email took the lead back to the first thread). Before a launch, read the
  plan's threads in `bh strategy show` against that rule. `bh plan step <strategy-id> <step-id> --file` with
  `{"newThread": false}` or `{"threadOf": 3}` moves a frozen template's follow-up into another
  thread (a person only); every email of it not yet sent follows, written ones included (their own
  subject is then not used).
- `earlierThread` (an email opening a thread in the plan, default false): it continues a thread
  opened before the plan, on another platform or in an earlier sequence, so its subject is that
  thread's "Re: <the subject sent then>" and `bh copy check` lets it stand. Set it on a plan that
  picks leads up where another platform left them; `bh plan step … --file` with
  `{"earlierThread": true}` sets it on a frozen template (a person only).
- `withoutNote` (`linkedin_invite` only, default **true**): an invitation goes as a bare
  connection request unless its step says `"withoutNote": false`. LinkedIn caps invitations with a
  note far below bare ones (a free account runs out after a handful, and LinkedIn then answers
  "You have reached the limit for custom messages"), so a note is the exception: set `false` only
  when the person asks for notes while the strategy is being made, and say in the proposal that
  the account's cap will stop them. Once LinkedIn refuses a note that way, the engine sends that
  account's invitations without their notes until the next month (`notesOffUntil` in
  `bh linkedin`, a channel problem in `bh brief`); the invitations still go. A bare step needs no copy (its messages are
  ready as soon as a lead is enrolled, copy written for them is refused) and no guidance; what a
  note would have said goes into the first message after acceptance. `bh plan step <strategy-id>
  <step-id> --file` with `{"withoutNote": true}` switches a frozen template's invite step (a person
  only): its unsent invitations drop their notes at once; `false` puts the ones left bare back in
  the copy queue.
- `inmail` (`linkedin_message` only, default false): the step goes as a Sales Navigator InMail to
  a lead the account is not connected to (a connection gets it as an ordinary message). It waits
  for no acceptance, so give it no condition (a first touch, or after a bare invitation) or
  `invite_not_accepted` (the invitation's fallback), never `anchor`/`condition`
  `invite_accepted`. Its copy needs a subject (at most 200 characters). Each InMail spends one of
  the account's monthly credits (an open profile none); an account without Sales Navigator, a
  lead LinkedIn takes no InMail for, or no credits left skips the step as `not_connected`, with
  the reason. Accounts moved from legacy BH send none. Check `bh linkedin` before proposing it:
  the account must run Sales Navigator in Unipile. `bh plan add-step <strategy-id> --after <position> --file` with
  `{"channel": "linkedin_message", "inmail": true, "condition": "invite_not_accepted", …}` adds
  one to a launched strategy (a person only).
- Files on a `linkedin_message` step (a short video, a PDF one-pager or case, a picture): `bh plan
  files <strategy-id> <step-id> --attach <file>…` (a person only; up to three, PDF, PNG, JPEG, MP4
  or .mov, 15 MB together; `--no-attach` takes them off). Every lead's message of the step goes
  with them, those already written included, so the step's guidance should say what the file is
  and the copy should introduce it ("a 40-second video of how it works"). Only a LinkedIn message
  step: an email step never carries a file (docs/decisions/attachments.md), it offers or links to
  it. `bh strategy show` lists each step's files.
- `withdrawAfterDays` (`linkedin_invite` only, 1 to 30; unset, the account's days, else 30): an
  invitation the engine sent and still unaccepted this many days after it went is withdrawn on
  LinkedIn, whatever its lead's state (paused and stopped too), so the account stays under
  LinkedIn's cap on pending invitations (an account at it sends no more). Withdrawal is always on:
  a step or an account may only make it sooner. The steps waiting on
  that invitation then move on as for one never accepted: a message after it is skipped and a
  fallback goes, even inside their `maxWaitDays`. LinkedIn lets the account invite that person
  again only some weeks later. `bh plan step <strategy-id> <step-id> --file` with
  `{"withdrawAfterDays": 21}` (or `null` for the account's days) changes a frozen template's invite
  step (a person only), and reaches the invitations already out.
  A LinkedIn account may set fewer days of its own for the steps that set none (`bh linkedin update
  <id> --withdraw-after <1-30>`, a person only, 30 by default); `bh linkedin withdrawals [<id>]
  [--days <n>]` shows what will be withdrawn and how many days the backlog takes (about 40 an
  account a day). An invitation a person sent by hand is never withdrawn.
- An invitation a person sent by hand from the lead's account (LinkedIn then refuses the step as
  already invited, `invited_earlier`, or it is simply not yet due): `bh lead invited <message-id>
  [--at <time>]` records it (a person only), so the engine watches it for the acceptance and the
  plan's LinkedIn messages follow it, instead of being skipped as never invited.
- One LinkedIn touch for one lead whose plan has none left to send (an email-only lead its emails
  cannot reach): `bh lead linkedin <enrollment-id> invite [--note <text>]`, or `message --text
  <text>` once connected, adds an invitation or a message to that lead's own plan, beside its
  emails, leaving the strategy's plan alone (a person only). It goes from the lead's LinkedIn
  account, else its sender's only one, else `--from <linkedin-account-id>`, within the account's
  limits; a reply stops the lead as usual. `--dry-run` names the account and its room today. For
  several leads give their ids together, or `--file` with a text of each one's own. For someone in no
  plan, or whose plan has ended, it is `bh message send --contact <id> --channel
  linkedin_invite|linkedin`: never a strategy built for one message.
- `guidance`: what this step says and how directly it asks — the copywriter's instruction. It may
  fix the exact question per persona ("Question, word for word: Want the no-show review for three clinics?"; the first email offers
  something free for a yes and the question asks for it); the writer then uses it word for word. Edits the person makes to the
  copywriting sample go back into `guidance`, so the bulk copy inherits them.
  No em or en dash anywhere in it (refused): the writer copies its wording into the copy.
  It is written for this client only: never another client's approved copy as a model or quote
  (`bh copy check` warns when it names another client of the organisation).
- `hypothesis`: what this step is expected to prove (read back when judging results).
- `variants` (2 to 4): an A/B test of the step. Each `{ "name": "…", "withoutNote": …,
  "guidance": "…" }` sets what differs; the step's leads take the variants in turn as they are
  enrolled, half and half for two. **Default on every new or unproven email strategy:** put 2
  `variants` on Step 1 email (`poke`: 35–55w sharp benchmark/pain poke + free deliverable vs
  `signal_asset`: 55–80w verifiable external signal + free deliverable) so `bh strategy show`
  measures reply rate per variant head-to-head on the first 300-lead sprint. An invitation with a
  note against a bare one is
  `"variants": [{ "name": "note", "withoutNote": false, "guidance": "Connection note …" },
  { "name": "bare", "withoutNote": true }]`; only an invitation's variants may set `withoutNote`.
  `bh copy queue` shows each message's `variant` and the variant's guidance; `bh strategy show`
  lists per variant its leads, sent, accepted and replied, which is how the test is read.
- `track` (`linkedin_invite` and `linkedin_message` only, default `main`): `"linkedin"` runs the
  step beside the emails instead of in line with them. A step on the LinkedIn track is timed from
  the step before it on that track (the first from the lead's start) and never holds an email; the
  emails are timed from the email before them. **Always set `"track": "linkedin"` on every LinkedIn
  step of an `email_and_linkedin` plan** (`beforeLaunch` flags `linkedin_track` when any LinkedIn
  step is left on `main` alongside email).

Steps get positions in array order. Examples per template: [references/plans.md](references/plans.md).

**Which templates.** The engine picks per lead from its data: email usable and LinkedIn URL →
`email_and_linkedin`; email only → `email_only`; LinkedIn only → `linkedin_only`. A lead that
would get `email_and_linkedin` falls back to `email_only`, then `linkedin_only`, if that template is
missing; the other two have no fallback. Set the templates the channel choice (section 3) calls for,
and only those the project can execute: no connected LinkedIn account (`bh sql "select id, status
from linkedin_accounts"`) → `email_only` alone, with the reason in the channel decision note.

**How many steps.** Default four email steps over about two to three weeks (delays 0, 3, 4, 5
send days). Fewer than three wastes a researched lead; more than five reads as a machine and
burns the domain. The ask escalates, it does not repeat: step 1 asks at low friction whether this
is of interest; middle steps give a reason or proof and ask softly; the last asks for the goal
directly or closes politely; a one-step plan asks for the goal directly. Write that into each
step's `guidance`.

**Conditional steps.** Plans are conditions on steps, not a branching graph. A LinkedIn message is
`anchor: invite_accepted, condition: invite_accepted`; its copy is written up front and simply
unused if the invite is never accepted. A fallback (e.g. a short email) carries
`condition: invite_not_accepted`. In line with the emails, a waiting step holds the steps after it
for up to `maxWaitDays`, so a short wait skips the message for anyone who accepts later. Put the
invite and the messages on the LinkedIn track (`"track": "linkedin"`) instead: the emails keep
their own delays, a message waits for the acceptance up to its `maxWaitDays` (30 to 45; the engine
stops watching an invitation after 45 days) and goes however late the lead accepts, the lead staying
open after its last email for it, and the email goes first when both are due. Every step must read
on its own and reference only steps sure to have gone out: a LinkedIn message on the track cannot
count on any particular email having gone before it.

### 5. Capacity: can the senders carry it

Before enrolling, turn the leads into messages and the messages into sender days, with the engine's
real limits. They change often; `bh behaviour limits-and-pacing` says where they stand today and
wins over the figures below:

- **Messages needed** = leads × steps on each channel. Every step spends capacity, not only the
  first touch; count a conditional step at the share expected to fire.
- **Email** — each mailbox sends at most its `dailyLimit` a day (`bh mailboxes`; 100 by default,
  which is also the most the engine allows unless an owner set the project's own), on the
  strategy's `sendDays` only (weekdays by default). Warm-up notes draw on the same day: warm-up is
  always on, and a warmed mailbox keeps 8 notes a day going, so it carries 92 outreach emails of its
  100. What a mailbox may send as outreach today is its `outreachBudget` (with `ladderDay` while not
  warmed): count capacity from that, not from `dailyLimit`, which an unwarmed mailbox is far below.
- **Outreach grows, it does not jump** — whatever its limit, a mailbox writes at most a quarter more
  outreach than on its busiest day of the last fourteen, and never less than 15. So a warmed mailbox
  that has only warmed up, or comes back from a long pause, writes 15, 19, 24, 30, 38, 48, 60, 75,
  92: nine sending days to its full day, about 400 emails in them. Plan a launch on idle mailboxes
  with that in mind; launch readiness weighs the queue against the coming week, not the limit.
- **The ladder** — a mailbox not yet `warmed` climbs for thirty sending days: three days of
  warm-up alone, then a trickle of 1–3 outreach emails a day to the end of its second week (about
  20), then about a quarter more each day from 4 on day 15 to 60 on day 28, 75 and 92 on the last
  two: about 60 emails by day 20 and 490 over the thirty. It climbs whatever its domain's seed
  notes say and is warmed at the end of it. Its days are the UTC days it sent warm-up or outreach,
  weekends included (before 2026-12-16 a day its domain's notes were slipping did not count, so
  older mailboxes can read fewer), and a day set by hand cannot pass the days its domain has
  existed. So plan on a new mailbox carrying a test batch in its
  first three weeks and its full share from its fifth. Buy domains about four weeks before a client
  needs volume (`sending-domains`).
- **Warming ahead, or for another platform** — a mailbox climbs whether or not anything is
  launched, and its warm-up notes carry the strategy's text once steps are written for leads or the
  strategy has sample emails (`bh copy sample`, `copywriting` skill). So prepare the strategy and its
  samples while the mailboxes warm, and launch when they are ready; when outreach will go out through
  another platform, keep the strategy a draft with samples and never launch it.
- **The providers' budgets** — whatever its limit, a mailbox writes at most 50 outreach emails a
  day to Google-hosted leads and 40 to Microsoft-hosted ones; a domain's mailboxes together at most
  300 to Google-hosted leads, 100 to Microsoft-hosted, 100 behind Proofpoint, 50 behind Mimecast, 40
  behind Barracuda, 200 to everyone else's and 700 in all. A lead whose budget is spent waits for the
  next UTC day and holds up no one behind it.
- **A young domain** — under 60 days old, a mailbox sends Microsoft-hosted leads at most 20 outreach
  emails a day and the domain at most 50 across all its mailboxes (40 and 100 from an older domain, climbed to over the week from its 60th day); every other lead goes by the mailbox's limit and its provider's budget, as from an older domain. A mailbox
  marked warmed on a domain under 14 days old sends only a trickle, 1–3 a day. More volume to Microsoft-hosted leads early is more domains, not more mailboxes on one.
- **The engine's protection** — the seeds measure every domain and say what they see
  (`bh placement domain`, `bh mail-health`: `slipping` and `watch` stop nothing). The engine holds a
  domain's outreach to one side's leads only when its seed notes are lost there — at Google
  everything in spam, under a tenth in the inbox; at Microsoft under three in ten, where the seeds
  agree with leads (Google-hosted; Microsoft-hosted; leads behind a gateway and other providers wait
  only once both sides are) — lists it in the held-outreach task for the project's owner and lets
  outreach to that side go again once five days of its notes are back at 30% at Google, 50% at
  Microsoft. A side below that, not held, is in the project's slipping-domains task (not on a
  project whose seed hold is off): whether to slow it is a person's call. Where each one stands,
  held ones with `outreachHeldSides`, `outreachHeldAt` and why: `bh mailboxes`, or for a set of
  senders `bh sql "select address, daily_limit, warmed, sending_days, placement_state,
  outreach_held_google_at, outreach_held_microsoft_at, recipient_esps from mailboxes where sender_id
  in (...)"`. The seed network
  (`bh warmup seeds`) is an admin's to read. New leads
  go to mailboxes that send outreach; `bh strategy repick-mailboxes <id>` moves leads that sent
  nothing off a mailbox held since they were enrolled.
- **LinkedIn**: each account sends up to 15 invites and 40 messages a day by default
  (`daily_invite_limit`, `daily_message_limit`, changed with `bh linkedin update`), on send days.
  An account with the ramp on (the default for one attached to a sender of an agency's company)
  starts at 5 invites a day and adds 5 a week up to its limit. One invite per lead, so an account at
  15 a day opens at most about 75 leads a week.
- **Other caps** — `projects.daily_domain_cap` (3 by default) is sends per recipient company domain
  per day across the whole project, and binds when several people at one company are enrolled; a
  mailbox shared across projects gives this one only its `daily_share` of the sender; `dailyLimit` on the strategy
  caps first touches; `{"dailyLimit": 0}` (a person only) starts no new lead while the leads already
  written to go on with their follow-ups, where pausing the strategy would stop them too.
- **The engine's own brake** — a mailbox starts each day only as many new leads as their whole
  sequences fit its daily limit (a four-email plan on 100 a day: 25 new leads), and sends follow-ups
  before first emails. Enrolling more than the mailboxes carry does not break sequences; it starts
  the extra leads days or weeks later. So the plan above still decides when the goal is met.
  A strategy whose leads must all be started before a date (an event's attendees) can turn this
  round: `{"firstEmailsFirst": true}` in `bh strategy update` (a person only) sends its first emails
  before its follow-ups and holds none of them, and its follow-ups run late instead.
- **Start dates after a calendar change** — a `sendDays` or `companyStaggerDays` update on a
  launched strategy counts again the start dates of leads that have sent nothing (earlier as well
  as later; colleagues held apart by the old stagger move up behind each other). `bh strategy
  respread <id> [--dry-run]` does it again by hand (a person only). A `startSpreadDays` update
  spreads those leads again as one batch from today over that many send days (1: all start today);
  `bh strategy respread <id> --spread` does the same on the spread as it stands.
- **Holidays** — the engine skips the public holidays of each lead's country by itself
  (`skipHolidays`, on by default; `{"skipHolidays": false}` in `bh strategy update` sends on them,
  a person only once launched). For a client's own days off, or a regional holiday the calendar
  leaves out, `{"blackoutDates": ["2026-12-24", "2026-12-31"]}` keeps those dates free of sends in
  each lead's own zone (the list replaces the one there).
- **A step missing from a running plan** — `bh plan add-step <strategy-id> --after <position> --file
  step.json [--dry-run]` (a person only): later steps move one place on; leads enrolled later get it,
  and each live lead that has sent nothing past that point gets it, needing copy (`bh copy queue`).
  Leads already past it, or ended, keep their plans. A LinkedIn step reaches only leads with a
  profile whose sender has an account. With `--leads <file>` (`[{"enrollmentId"}]`) a LinkedIn
  step on `"track": "linkedin"` goes to those leads alone (a LinkedIn track for a strategy's best
  leads beside their emails), never to a lead enrolled later; `skipped` in the answer says who did
  not get it and why (`no_linkedin_account`: their sender has no LinkedIn account).
- **One lead's plan, not everyone's** — a lead who asked to hear after a date, or whose next step no
  longer fits: `bh step move <message-id>... --to <day>` (later steps follow it, `--only` leaves
  them), `bh step skip <message-id>... --note "<why>"` (its plan goes on), `bh step reopen` to put
  a skipped one back, `bh step add <enrollment-id>... --file <step.json>` for one more step after
  the last. A `message-id` is the step's `id` in `bh lead show`; try `--dry-run` first; a person only.
  For every lead of the strategy it is `bh plan step`, `plan add-step` and `plan remove`; to hold
  all of a lead's steps, `bh lead pause`.
- **A step too many in a frozen plan** — `bh plan remove <strategy-id> <step-id>` takes a step out
  (a person only, never the first): leads enrolled later do not get it and its unsent messages are
  cancelled. The last step's leads end there; a step in the middle moves the later steps back a
  place and the next counts its delay from the one before, refused once it sent anything or while
  a later email continues its thread.
- **Gaps too long or too short in a running strategy** — `bh plan step <strategy-id> <step-id>
  --file` with `{"delayDays": 2}` (a person only): leads enrolled later get the new delay, and every
  lead's message of that step not yet sent is timed again from the step before it. Sent history
  does not change.

Worked with the engine's defaults: 250 leads on a four-step email plan are 1,000 messages. Four fresh
mailboxes on one new domain send about 80 in their first two weeks on the ladder; from day 15 each
climbs about a quarter a day (4 on day 15, 26 on day 24, 49 on day 27), so the four have sent the
1,000 around their 27th sending day. The other way round: a goal needing 1,000 leads a month on four
steps is 4,000 messages in about 21 sending days, about 190 a day. A warmed mailbox at the default
limit gives 92 a day, so three carry it by their limits; what binds first is the providers' budgets
(`bh behaviour limits-and-pacing`): one mailbox writes at most 50 a day to Google-hosted leads and 40
to Microsoft-hosted ones (20 from a domain under 60 days old), one domain at most 300 to Google-hosted
leads, 100 to Microsoft-hosted ones (50 when young), 200 to everyone else's and 700 in all. Where 40%
of the leads are Microsoft-hosted, that is 76 a day to them, which takes two mailboxes on an old
domain (40 each, 100 a domain) or four on two domains under 60 days old (20 each, 50 a domain); the
other 114 a day, mostly Google-hosted, take at least three mailboxes at 50 each. And 67 LinkedIn
account days if every lead gets an invite.

Record the arithmetic in a `decision` note with `--strategy`, and set `targetActive` from it.
**Sprint batch cap (house rule):** cap initial enrollment on any new or unproven strategy at **≤ 300
leads** (or **≤ 7 send days** of currently clear, sending mailbox capacity, whichever is smaller).
Scale past 300 leads only after the first sprint clears **≥ 1.5% reply rate** (or **≥ 0.4% positive
reply rate**); never preload 600–1,000+ leads into a draft or fresh-mailbox strategy where they sit
behind warm-up ladders for weeks. Where the senders fall short of the goal, that goes in front of a
person before enrolling (section 1): more mailboxes (bought and ordered through the
`sending-domains` skill; aged closeouts are paused since 2026-11-15, so new registrations only), a
smaller sprint batch, or a later goal.

### 6. Enroll

Input: `[{"contactId","segmentId","personaId"}]` (JSON or JSONL, ≤ 500 per call).

Enroll only people you looked at yourself: each one's profile read as LinkedIn shows it now, with
the employer, the role and the territory checked against it (sourcing-linkedin, "Look at each person
yourself before they stand"). A provider's row, a title match or the engine's check before the
first step is not that look. People stood as candidates by another session without a recorded
check (`facts.checked`) are checked before they go in. Only a person saying so in this session
skips it, for that batch. Always:

1. `bh enroll <id> --file leads.json --dry-run` — per lead the template it would get and its start,
   or why it is skipped.
2. Read the skips, fix what is fixable, then run without `--dry-run`.

**A list the client gave** (an event's attendees, the people who asked for a demo): the client
vouches for each person, so they need no qualified company and no employer check — someone who
registered with a gmail address has no company at all. A person who has the client's word, and
says so in this session, enrolls the batch with `--client-list "<whose list, of what, and when>"`
(`"IGS webinar registrants, HOT-TEK 2 Dec, sent by the client 2026-12-17"`), dry run first. Every
other rule still holds (do-not-contact, a disqualified company, the address check, catch-all, the
caps), the note is kept on each lead, and `bh copy queue` shows it as `clientList`: write from it,
not from a company signal. Never use it to get past a segment for people we sourced ourselves.

What the engine enforces (skip reasons you will see): contact not in the project; segment or
persona not in the strategy; on the do-not-contact list; they put our address on their own block
list (no plan of the project takes them again); the company is excluded from this
strategy; `rejected` for this strategy; catch-all
held back; no usable email and no LinkedIn; no template fits; the company cap
(`maxPerCompany`, counted over every enrollment in this strategy); the persona cap at the company;
**the project's cap on people live at one company across all its strategies** (`the company
already has N people live across the project's strategies`: 3 by default, `bh setting set
enroll.max-live-per-company <n>|none`; a strategy whose own cap at the company is larger still fills its
own) — so several strategies on one segment no longer need `bh strategy exclude` per company to
hold a company to a few people; **likely the same person as contact X, live already** (the same
first and last name at the company under another profile: look, then `bh contacts merge`, or
`bh waive namesakes --for lead:<id>` when they are two people); a lead skipped by a guard a
person may lift carries `guard` and `waive`, the whole line: show the person why, and run it with
their reason only on their word (`--allow-…` goes past it for the whole batch once); no active mailbox among the senders; **already in a
live strategy** (one contact, one live strategy: the skip names that strategy, the lead and the
channels its plan runs — `on email and LinkedIn at once` means both already go side by side in that
one lead, so do not try a LinkedIn strategy beside it or read it as "the channels cannot run in
parallel"). Senders and mailboxes are assigned by load, a
lead first going to a sender with a mailbox for its mail provider (`bh mailbox update <id>
--recipients`); `unserved` in the enroll answer counts leads no sender's mailboxes serve.
**`--recipients` alone never holds a lead back**: a lead whose provider no mailbox serves goes from
any of its sender's mailboxes (Google mailboxes set to `--recipients '!microsoft'`, every provider
but Microsoft, still email M365 leads when the sender has no Microsoft mailbox). To keep such leads until a mailbox for their provider ramps, set `"holdUnserved":
true` on the strategy (`bh strategy update <id> --file`, a person): their emails wait, stuck
`unserved_provider` in `bh leads --state stuck`; a Microsoft mailbox pointed at them then `bh
strategy repick-mailboxes <id>` starts them, or `holdUnserved: false` sends them from what they
have. No need to pause them one by one. Starts are spread over `startSpreadDays`; a second
person at a company starts `companyStaggerDays` after the first. When a few companies need many
people each on LinkedIn (enterprise accounts) and one or two each on email, set
`"companyStaggerChannels": "email"` (a person): the stagger then holds only first emails, and the
invitations go at the account's daily limit, not one person per company per stagger.

Moving leads you name, emailed ones too (a person runs it; `--dry-run` first): `bh lead move <ids>
--mailbox <id|address>`, `--sender <id>` or `--account <linkedin-account-id>`; an emailed lead goes on
in a new thread, and each row's `needsCopy` says what to write again.

Moving leads that have sent nothing (a person runs it; `--dry-run` first): `bh strategy
repick-mailboxes <id>` moves them off mailboxes that would not send; `--even` also spreads them onto
mailboxes connected after enrollment; `--to-provider google|microsoft`, `--only <ids>` and `--skip
<ids>` say where they may go; `--change-sender` moves a lead whose sender has no mailbox for its
provider (or left the strategy) to another sender, and its copy that names the old sender then
has to be written again (`needsCopy`, then `bh copy queue`); copy that names nobody and call steps
stay as they were. `--to-sender <id>` moves leads of the strategy's other senders
to that one (add them to the strategy's senders first) while it evens their mailboxes' load,
stuck-on-room leads first (`--limit <n>`, `--stuck`, `--only <their mailbox ids>`); a sender with
no LinkedIn account takes a lead onto the email-only template, or with its LinkedIn steps skipped
when its emails do not wait on them, otherwise the lead stays (`refused`). It moves LinkedIn-only
leads too, onto the sender's least-loaded LinkedIn account while that evens the accounts' load: to
spread a LinkedIn strategy run it once per idle sender (`--dry-run` first). Copy that named the
old sender is written again as the new one. No need to stop and re-enroll leads to rebalance them.

Catch-all addresses follow `catchAllPolicy`: `hold` (default) holds the lead (`strategy_contacts =
held`) unless it has LinkedIn, in which case it goes LinkedIn-only; `linkedin_only` never emails a
catch-all; `send` treats it as valid. Change the policy only with a reason in a note.

Record selection decisions that are not enrollments: `bh stand <id> --contact <cid> --status
candidate|held|rejected --reason "…"` (reason required for held and rejected; rejected means never
look again).

A whole company that belongs in the segment but not in this strategy — a client's decision pending,
a site that redirects to a do-not-contact domain, a company that has already built what we sell:
`bh strategy exclude <id> --company <domain> --reason "…"` (a person only; several with `--file`).
It stays qualified for every other strategy; enroll skips its people, including those found later;
`bh strategy show` counts it under `excludedCompanies` and per segment. The answer's `live` is how
many of its people are already in a plan here — they keep going until someone pauses them.
`bh strategy include <id> --company <domain>` lets it back in.

After enrolling, every step of every lead needs copy — hand over to the `copywriting` skill
(`bh copy queue <id>`).

### 7. Readiness and launch (a person launches)

`bh strategy show <id>` → `beforeLaunch` lists four blocking checks, all must be `ok`:
plan templates with steps; senders with what the templates send through (an active mailbox when
a template has an email step, a connected LinkedIn account when a template has LinkedIn steps and
no email step, both when the templates need both); leads enrolled (active, paused or scheduled);
copy for every step of those leads. `bh strategy launch <id>` is refused with the
missing items otherwise, and only a person's token may launch or pause. Also read and resolve the
advisory (`blocks: false`) warnings in `beforeLaunch` before asking a person to launch:
`linkedin_track` (move LinkedIn steps onto `"track": "linkedin"` so they never hold emails),
`held_mailboxes` (0 active mailboxes clear to send outreach today — attach a clear sender or wait
for the hold to lift), `young_gateway_domains` (>30% Microsoft/gateway leads with 0 clear aged
>= 90d mailboxes), `mailbox_mix` (the senders' mailboxes sit on the wrong hosts for the leads: a
fifth of the first emails would go from the host the pairing table puts second — `bh mailboxes plan
--strategy <id>` says what to buy; a client who rules how long a lead may wait for its better
mailboxes before the next ones take it sets that with `bh setting set enroll.pairing-wait-days <days>`,
`bh behaviour email-sending`), `queue_depth` (first-email queue exceeds 7 send days of clear mailbox capacity),
`unverified_emails`, `copy_quality`, `promised_file` (a LinkedIn message says "here's the video"
and its step carries no file and the text no link: attach it with `bh plan files`, or change the
text), `linkedin` (no LinkedIn account for LinkedIn steps that sit
beside email in a template), and `zones` (missing
contact/company time zones). Also check: client's DNC list received (`bh questions`), exclusions set
(`bh exclusions`), and a few `bh preview <message-id>` read end to end.

### 8. Keep the pipeline full

`targetActive` is the number of leads to keep in flight. The engine only signals (a task) when
fewer are live or candidates run out; finding and enrolling more is a person's session. Check:
queries in [references/queries.md](references/queries.md) (live count vs target,
`strategy_segment_usage.companies_left`, candidates waiting). When short: enroll `candidate`
contacts first (looked at first, section 6), then source more (segment and sourcing skills; a new market goes through the
approval first), then enroll and write copy. New
leads on an active strategy start sending as soon as their copy is ready, so write it the same session.

### 9. Health

Signals (the engine opens a task; in an organisation with autopause on it also pauses the strategy
for bounces or opt-outs, `bh behaviour pauses-and-unsubscribes`): hard bounces ≥ 3% of sends,
unsubscribes and complaints ≥ 2%, no replies after 200 sends. Read them only over enough volume.
Queries: [references/queries.md](references/queries.md). Bounces mean sourcing was wrong (verify
addresses; check the email-finding path); unsubscribes mean the segment or copy offends; silence
means the segment or offer is wrong. Recommend pause to a person with the figures; a scheduled
agent may not pause.

Read the results against the hypotheses the strategy tests (`bh hypothesis list`): each names its
`metric` and `threshold`. Short of the threshold's volume, add the figures to its evidence
(`--add-evidence`); at it, settle it — `--status confirmed|rejected --verdict "<the figures, with
their base>"` — and put what follows (a persona dropped, a segment widened) in front of a person.

Before calling a sender stuck, check two things. A mailbox sends only inside the strategy's window
in the lead's time zone (the project's when the lead has none), so a US project's mailboxes are
quiet until the window opens. A LinkedIn account that `bh linkedin` shows with `limitedUntil` is
resting on Unipile's rate limit (`limitedReason` has Unipile's words); it goes on by itself then,
and pausing and resuming it changes nothing.

A person pauses with `bh strategy pause <id> --reason "<the figures>"` (only a running strategy) and
resumes with `bh strategy launch <id>`. A strategy that is finished or replaced:
`bh strategy archive <id>` — refused while it runs (pause first); for good: its live leads are
stopped (`strategy_archived`) and their unsent messages cancelled, so they leave the pipeline and
their contacts are free for another strategy; the history stays.

## Record

- `bh note add --kind decision --strategy <id>` for every strategy choice a teammate would question
  (why these personas, these channels against the evidence, this catch-all policy, this target and
  the capacity arithmetic behind it); `--kind insight` for what results taught. `--strategy` scopes the note to the strategy.
- `bh question add` for anything only the client can answer (proof they allow, DNC list).
- `bh hypothesis add` for an alternative not built now, and `--add-evidence` when results bear on
  an open one.
- `bh task open` for launch, pause or enrollment a person must do.
- `bh session end --summary "…"` — what was built, what is left (copy, launch), what to watch.

## Common mistakes

- Enrolling people straight off an Apollo or Generect row, or telling a person the leads are fine,
  without having read each one's profile and checked where they work and what they do.
- Buying people or addresses for a strategy on a market no person approved, or on choices that
  changed since the approval.
- An email-only plan by default while the client's history says LinkedIn answers and email does not.
- Enrolling several hundred leads against one or two fresh mailboxes without the capacity
  arithmetic — messages queue for weeks and the month's goal slips.
- Launching before plans are final — the templates are then frozen for this strategy.
- `strategy update` with a partial `personas` list — it replaces the list and drops the rest (an
  entry's own fields it leaves out, `angle` or `maxPerCompany`, keep their value; `null` clears one).
- An `email_and_linkedin` template in a project with no LinkedIn account.
- `guidance` that references a conditional step ("as I said on LinkedIn").
- Skipping `--dry-run`; enrolling people already live elsewhere and reading the skips as failures.
- Launching with the client's DNC list still outstanding.
