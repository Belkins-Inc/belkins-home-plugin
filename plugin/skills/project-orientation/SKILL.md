---
name: project-orientation
description: Opens and closes every working session on a client project — reads the project's state with `bh brief`, decides what to do first, keeps project memory (notes, client questions, hypotheses, tasks) and hands over with `bh session end`. Use at the start of any session on a project, whenever the current state of a project is in doubt, and before stopping work.
---

# Project orientation

The database is the only memory. Teammates, other sessions and the server agent work the same
project before and after you; nothing in your head, local files or chat survives. Never assume a
previous session did or did not do something — read it.

## Start of session

1. `bh whoami` — confirm the token works and whose it is. A `scheduled_agent` token may classify,
   draft, take notes, open tasks, check and replace addresses; it may not enroll, launch or pause,
   remove dnc, approve replies or set goals. If the work needs one of those, open a task for a person.
2. `bh use <slug>` for the project the person named (`bh projects` lists them). It holds for this
   Claude Code session — the person may run several sessions side by side, one per client, and
   each keeps its own; nothing another session picks reaches this one. If they did not say which
   project, ask rather than guess — a client named in passing, a project from an earlier session or
   the only one you know is not a pick; a session that has not picked is refused, never defaulted.
   Once `bh use` answers, name the project back in one line — its name and slug ("Working on Pepper
   (pepper).") — so a wrong pick is caught before anything is done on it.
   `bh use` with no slug says which project is current; `--project <slug>` reads another for one
   command without switching.
   **Subagents share the session's pick.** Every subagent of a session runs under its id, so one
   that runs `bh use` changes the project for the session and every other subagent. A subagent never
   runs `bh use`: it passes `--project <slug>` (or `BH_PROJECT=<slug>` before `bh`) on every command.
   A command that works no project (`bh whoami`, `bh answers`, `bh projects`) refuses `--project`;
   `BH_PROJECT` it lets be. Under a named project, an id of another project's row is refused
   (`other_project`, naming its project): check the id, do not drop the flag to get past it.
   When you start subagents for different projects, give each its slug and tell it so, and the rule
   about files below: a subagent has not read this. Once a session has picked a second project — a
   subagent's, or the person moving on mid-session — `bh use` holds none: every command not naming
   its project is refused, so name it on each from then on.
   **A file's name carries the project** (`clients/<slug>/…`, `/tmp/<slug>-brief.json`): one you save
   `bh`'s answer to, and one you pass with `--file` or `--body-file`. Parallel agents share the disk,
   and the next one writes over a plain `brief.json` in `/tmp`: half of it then reads as another
   client's, or another client's text is sent as yours. What reads as two clients at once most likely
   came from such a file: run the command again and read its answer straight.
3. `bh brief` — read all of it before doing anything. Then read the parts that matter for today in
   full (see "Where to look next").

## Reading `bh brief`

| Part                                    | What it is                                                                                                                                                                            | What to do with it                                                                                                                                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `project.brief`                         | Markdown: client, product, ICP, what we say                                                                                                                                           | The source for every judgement. Empty or thin → the `client-brief` skill comes first.                                                                                                                                                                                                |
| `goal`                                  | This month's meeting target: `target`, `counts` (qualified, held or booked), `achieved`, `scheduled`                                                                                          | `null` = no goal this month. Behind pace → pipeline work (sourcing, enrolling) outranks polish.                                                                                                                                                                                      |
| `goalsAhead`                            | The goals set for the months after this one, soonest first: `month` (YYYY-MM), `target`, `counts`, `scheduled`                                                                        | Late in a month, read the next month's goal here. No goal this month and none ahead → ask a person to set one (`bh goal set` is person-only).                                                                                                                                        |
| `rules.exclusions`                      | The client's hard rules (`country`, `industry`, `business_model`, `employees_below/above`, `rating_above`, `other`)                                                                   | `bh companies judge` refuses to qualify a company that breaks one — except `other`, which is prose nobody checks but you.                                                                                                                                                            |
| `rules.notes`                           | Notes of kind `rule`                                                                                                                                                                  | Obey them like exclusions: copy rules, channel rules, "never mention X".                                                                                                                                                                                                             |
| `decisions`                             | Notes of kind `decision`                                                                                                                                                              | Settled. Do not re-open without new evidence; if you do, supersede (below).                                                                                                                                                                                                          |
| `todos`                                 | Notes of kind `todo`                                                                                                                                                                  | Loose ends a session left. A todo that needs a person by a date belongs in a task instead.                                                                                                                                                                                           |
| `insights`                              | `insight` and `client_feedback` notes                                                                                                                                                 | What worked, what the client said. Read before copy, segments, triage.                                                                                                                                                                                                               |
| `openQuestions`                         | Client questions `open` (not sent yet) or `asked` (waiting)                                                                                                                           | Anything blocked on the client. An `open` one nobody sent is a gap: make sure a person sends it.                                                                                                                                                                                     |
| `clientMessages`                        | What the client wrote in the project's Slack channel that nobody has handled, oldest first, with a link to it in Slack                                                                | Read before anything else the client might change. Handle each one (below): nothing the client said is left only in Slack.                                                                                                                                                           |
| `openHypotheses`                        | Ideas worth testing, `testing` first, then `proposed`: the claim, what tests it (segment, persona, strategy), how it is judged (`metric`, `threshold`), who started the test and when | A `testing` one: read its results against the threshold before changing what tests it. A `proposed` one is not approved — nothing is bought, sourced or enrolled for it until a person moves it to `testing`.                                                                        |
| `openTasks`                             | Tasks for people, by due date                                                                                                                                                         | Check each: if its `done_when` is now true, close it (`bh task close <id> --note …`). Do not duplicate one.                                                                                                                                                                          |
| `queues.untriaged`, `oldestUntriagedAt` | Replies waiting for triage (what `bh inbox` lists, away notes and other automatic replies included; one that just came in may take a minute to be counted)                                                                                   | Anything older than a few hours goes first: lost replies are the costliest failure seen.                                                                                                                                                                                             |
| `queues.draftsToApprove`                | Reply drafts waiting for a person                                                                                                                                                     | Old drafts → a task to the approver, `--priority urgent` if slots or dates are at stake.                                                                                                                                                                                             |
| `queues.positiveToChase`                | Positive or question threads we answered once that have been quiet at least two working days with no booked meeting or draft (counted once a minute: what you just settled may still be in it)                                                          | Read each in `bh answers` (`chase`) or `bh threads --status waiting`: draft one short follow-up or `bh thread close` with why.                                                                                                                                                       |
| `queues.followUpsDue`                   | Leads whose `not_now` follow-up day has arrived with no `re_engagement` scheduled yet (counted once a minute: what you just settled may still be in it)                                                                                                 | Open a task for a person to run `bh reengage <message-id> --on <yyyy-mm-dd>`, or run it in a person's session.                                                                                                                                                                       |
| `queues.meetingsToSettle`               | Meetings still marked `scheduled` after their end time passed                                                                                                                         | Confirm with the host or thread and settle them, many at once, with `bh meeting settle <id>... held\|no_show\|cancelled\|moved --reason <why>` (person-only, nobody is told; `unsettled` takes a wrong result off); `bh meeting void <id> --reason <t>` when it was recorded by mistake and the lead must hear nothing (person-only). |
| `queues.stalled`                        | Leads that cannot move                                                                                                                                                                | `bh sql` on `stalled_enrollments` for the reasons. `mailbox_room`: a first email has waited over a day for its mailbox's room for new leads — the mailboxes have more leads than they start; more mailboxes, or enroll fewer.                                                        |
| `queues.emailsBehindInvites`            | Leads whose emails wait behind a LinkedIn invitation the account has not sent                                                                                                         | They wait at most two send days, then the emails go on and the invitation stays queued. Many → the account is short of invitations for the leads routed to it (`bh behaviour linkedin`).                                                                                             |
| `queues.needsCopy`                      | Steps with no copy                                                                                                                                                                    | A lead waits while its step has no copy — write it (`copywriting` skill).                                                                                                                                                                                                            |
| `queues.activeLeads`                    | Leads in flight                                                                                                                                                                       | Compare with the strategies' `target_active`.                                                                                                                                                                                                                                        |
| `linkedinQueues` | LinkedIn accounts with more invitations due than they send today: sender, invitations a day, left today, `due`, `sendDays` to clear, `stuckLeads` of this project among them | A lead marked `mailbox_room` whose next step is the invitation waits on this queue too (`linkedinWait` in `bh lead show`). Long queue → another LinkedIn account for the sender, or `bh strategy repick-mailboxes --to-sender` for leads that have sent nothing. |
| `channels`                              | Mailboxes, LinkedIn and Telegram accounts with a `problem`                                                                                                                            | Disconnected or failing reads → a task to a person; sending and reading are stopped for that channel.                                                                                                                                                                                |
| `lastSessions`                          | The last five hand-overs, newest first                                                                                                                                                | What was done, left, to watch. Pick up "left" and check "watch".                                                                                                                                                                                                                     |

Test and noise data — a strategy, reply or task made by the team while testing the engine (internal
addresses, "test" or "M1" in the name) — is not client work: leave it as it is and name it in the
hand-over, so nobody triages or reports it.

Order of work when several things are open: untriaged replies and approvals with a deadline →
broken channels → stalled leads and missing copy → open tasks whose `done_when` you can check →
pipeline below target → everything else.

## Where to look next

`bh sql` reads anything (one `select`, read-only, 20 s, 200 rows unless `--limit`). It is not scoped
to the project: filter with `@project`, which `bh sql` replaces with the current project's id, quoted —
`bh sql "select … from threads where project_id = @project and status = 'open'"`. Double-quote the
query for the shell and single-quote SQL strings inside it. Recipes for
the views — `inbox_queue`, `stalled_enrollments`, `goal_progress`, `strategy_segment_usage`,
`source_usage`, `segment_usage` — and for recent events and spend are in
[references/sql-recipes.md](references/sql-recipes.md). `bh schema` lists every table and view `bh sql`
reads, with its columns, checks (a status's values) and references; `bh schema <table>` one of them.

Many leads' plans or whole conversations: `bh lead show <enrollment-id>…` and `bh thread show <id>…`
take any number of ids, or `--file` with what `bh leads`, `bh inbox` or `bh threads` answered. Never
read them one by one in a loop, nor from a script of your own: `POST /enrollments/read`
(`{"enrollmentIds": […]}`, 200 at most) and `POST /threads/read` (`{"threadIds": […]}`, 50 at most)
answer a page in one request.

What a client ran in Reply.io before it was dropped (2026-12) — its sequences and their copy, who was
emailed and when, how they answered, threads with every message, LinkedIn actions, calls — is in the
Reply.io archive: `bh sql --reply-io "<select …>"` (read-only, 60 s, Belkins' people), and
`bh schema --reply-io` names its views (`contacts`, `sequences`, `steps`, `variants`,
`sequence_contacts`, `emails`, `linkedin`, `threads`, `messages`, `calls`, `meetings`, …). A workspace
is mostly one client: `select team_id, name from workspaces where name ilike '%acme%'`. Addresses,
domains and LinkedIn URLs are lower-cased, and a lookup by one is quick —
`bh sql --reply-io "select workspace, sequence_name, delivered_at, replied from emails where email = 'ann@acme.com'"`.

Do-not-contact: `bh dnc list [--q] [--kind] [--reason]` shows the project's entries and the
every-project ones; `bh dnc check <value>…` answers whether one is blocked, as enroll decides it — a
contact is covered by its address, its company's domain or its LinkedIn profile. `dnc` in `bh sql`
holds a project's entries under its `project_id` and the every-project ones with none.

Other reads: `bh note list [--kind k] [--all]`, `bh questions --status all`,
`bh hypothesis list --status all` (settled and parked too), `bh task list`,
`bh strategies`, `bh strategy show <id>`, `bh segments`, `bh sources`, `bh personas`, `bh inbox`,
`bh spend`.

## Something set differently here

When someone wants the engine to weigh something differently for this client (how long a lead waits
for its better mailbox, how many people of one company may be live, for good or for a week), look at
`bh setting list` first: each with what it does, what it takes, the value that holds and where it
comes from. Then `bh setting set <key> <value> --on project:<slug> --reason "<who asked and why>"
--dry-run`, show the person what would change, and run it without. `--until <day>` puts it back by
itself. One the list does not have is a wish: `bh issue report --kind wish`.

A guard that stops something the person wants all the same (a lead who answered before, a namesake,
outreach held while seed notes go to spam) is lifted by name: `bh waive list` says which may be, and
for what; `bh waive <guard> --for lead:<id>|company:<id>|domain:<name>|project:<slug> --until <day>
--reason "<who asked and why>"`. Lift it for the narrowest thing and the shortest time that does the
job, on the person's word alone. An unsubscribe, a complaint or a lead's own no is never lifted.

## Who hears what, and when

When someone wants fewer pings, other hours, another channel, or a colleague told too, look at
`bh notice list --project <slug>` first: every notice the engine sends by itself, whom it goes to,
what may be changed and what was. Then `bh notice mute|unmute|subscribe|route <notice>… --dry-run`,
show the person what would change, and run it without:

- no reply cards for a project: `bh notice mute reply-card --project <slug> --reason "<who asked>"`
- a colleague mentioned on one strategy's replies, with a copy of its urgent tasks:
  `bh notice subscribe reply-card urgent-task --strategy <id> --person <email>`
- slower reminders: `bh notice route reply-reminder --after 6h,daily --project <slug>`
- a person's own quiet hours: `bh notice route urgent-task task-digest --hours 10-18 --person me`

A stopped mailbox, held sending, money and sign-ins go whatever is muted. Conditions ("only when
interested") are not there: that is a wish (`bh issue report --kind wish`).

## Questions about how the system behaves

Before answering any "what happens when …" question about the system — a teammate's or your own
(a lead already connected on LinkedIn, a reply mid-plan, a mailbox at its limit, a paused
strategy) — read `bh behaviour`: the topics, `bh behaviour <topic>` for one, `bh behaviour --search
"<words>"` across all. Answer from the entry, saying which one. If no entry covers it, say so
plainly — "the behaviour docs do not cover this" — rather than guessing from names or from how
other tools work, and report it so it gets written:

```
bh issue report --kind question --title "<the question, as asked>" \
  --body "<who asked, the situation, what you found in bh behaviour>"
```

Name the issue by its number in your answer and in the hand-over.

## Keeping project memory

Write down, as you go, anything the next session would need. Free text in chat is lost.

**Notes** — `bh note add --kind <k> --title <t> [--body <b>]`:

- `rule` — a constraint that must hold on every future action ("no emails mentioning pricing",
  "LinkedIn only for the DACH segment"). A hard rule a tool can check belongs in `bh exclusion add`
  instead (see `segment-design`), with a rule note only for what an exclusion cannot express.
- `decision` — something chosen, with the why in the body ("dropped segment X: 2 of 40 qualified").
- `insight` — something learned from data ("step 2 angle pain:hiring gets 3x the replies").
- `client_feedback` — what the client said, verbatim where possible, with who and when in the body.
- `todo` — a loose end with no person or date attached. If a person must act, open a task instead.

Titles are the claim itself, not a topic ("Canada is in scope from Oct 1", not "Canada"). Notes are
never edited: to change one, add the new note with `--supersedes <old-id>[,<id>]`; the old one stays
as history and drops out of `bh brief`. Find ids with `bh note list --kind <k>`.

**Client questions** — anything we are waiting to hear from the client (a DNC/customer list, a
yes/no on a market, meeting availability): `bh question add --body "<question>" --note "<what
depends on it>"`, plus `--asked` if it has already gone to the client. Later `bh question asked
<id>`, `bh question answer <id> --body "<their answer, verbatim>"`, or `bh question drop <id>`. An
answer that changes how we work also becomes a `decision`, `rule` or exclusion.

**What the client said in Slack** — the client writes in their project's Slack channel, and each of
their messages waits in `bh brief` (`clientMessages`) and Home until someone says what became of it:
`bh client handle <id> --as note` keeps it as `client_feedback` (add `--title` for a better one than
their first line), `--as answer --ref <question-id>` answers an open client question with their
words, `--as task --ref <task-id>` ties it to the task you opened for it, `--as nothing` closes a
"thanks!". `bh client messages --all` shows the whole channel, the team's messages too. One marked
`unknownAuthor` was written by a guest in our own Slack whom the engine cannot tell from the client:
ask the person you work with who it is, then `bh client message <id> --client` or `--ours` (a
teammate, a partner). The same command corrects a message counted wrongly; it holds for everything
its author wrote on the project and writes next.

**Hypotheses** — an idea worth testing that is not yet how we work: a buyer we think is someone
other than the brief says, a vertical we have not tried, a strategy drafted but not launched.
Anything proposed beside the main line becomes one — not a note, not a sentence in chat:

```
bh hypothesis add --claim "<a sentence that can turn out false>" --evidence "<why: what was seen, with ids and figures>" \
  [--segment <id>] [--persona <id>] [--strategy <id>] [--metric "<what is measured>" --threshold "<what confirms it>"]
```

- The claim is the claim ("At carriers with 5–30 terminals operations buys fuel, not procurement"),
  not a topic ("Carrier buyers"). It starts `proposed`; `--status parked` sets one aside.
- **A test starts only when a person moves it to `testing`** (`bh hypothesis update <id> --status
testing`, or Start test on the project's Hypotheses screen): it spends or changes who we write
  to. A scheduled agent's token is refused, and so is a test without `--metric` and `--threshold`.
  Writing it down is free; building a persona, sourcing or enrolling for it before then is not. If
  it should start, open a task for a person.
- While it runs, add what bears on it: `bh hypothesis update <id> --add-evidence "<what was seen,
with ids>"` (a dated line). Only a person changes how a running test is judged.
- Settle it on the figures: `--status confirmed|rejected --verdict "<what the results showed, with
the figures and their base>"`. What follows — a decision note, a rule, a segment archived — is
  recorded where it belongs.
- Not a hypothesis: a settled choice (a `decision`), a fact only the client can give (a question —
  a hypothesis that turns on the answer names the question's id in its evidence), what one step of
  a plan is expected to prove (the step's `hypothesis`, `strategy-and-plans`).

**Tasks** — when only a person can do something (approve, launch, set a goal, reconnect a mailbox,
send a question to the client, remove dnc): `bh task open --title "<what, concretely>" --assignee
<email> [--due <iso>] [--priority urgent] --done-when "<how an agent can tell it is done>"
[--body <context>]`. The engine posts it to Slack and nudges until it is closed. `--done-when` must
be checkable from the database ("replies 01…, 02… are approved", "question <id> answered"), so a
later session can close it with `bh task close <id> --note "<what you saw>"` — or `--status
cancelled` when it no longer applies. Title with the count and the deadline ("Approve 4 drafts:
offered slots start 14:00 UTC").

**Defects in the tooling** — `bh` or the engine answering wrong, a provider behaving otherwise than
its reference says, a skill that sent you the wrong way. Notes are about the client, so a defect is
never a note, and it is recorded the moment you find it, not at the end: a finding kept in chat is
lost. It goes where the people who fix the tooling read — an issue, filed through `bh`:

```
bh issue report --title "<the defect, as a claim>" --body "<where / what happened / change>" \
  --harm <people|money|customer|work|convenience> --reach <one|several|all> --workaround <yes|no>
```

The three answers draft its priority, so give them as facts, not as how urgent it feels:
**harm** is the worst it does — `people` when someone we write to or call is wronged or our sending
reputation is at risk (written to after a no, a domain burned on bounces), `money` when spend buys
nothing or passes a guard, `customer` when a client or an outside organisation sees wrong figures or
cannot get what it pays for, `work` when a teammate's or an agent's work stops or comes out wrong,
`convenience` when it works, awkwardly; **reach** is how many projects it touches; **workaround**
is yes when you carried on another way. People and money with no way round are fixed the same day;
convenience waits for the plan.

Before filing, look: `bh issues --status open` may already hold it. Then `bh issue vote <number>`
counts your project as asking, and `bh issue comment` adds what you saw. Filing it anyway is
harmless — the engine joins a report that repeats an open one to it and says which — but never
file the same thing on every pass of a scheduled run. A wish is planned once three projects ask for
it, so vote for one that already exists rather than writing it again.

The session's project goes with it, and only your organisation and the platform team see it. Still,
name leads, mailboxes, threads and strategies by their ids rather than pasting addresses or message
text: the ids are enough to find them. `bh issues --mine` shows what became of yours; add what you
find later with `bh issue comment <number> --body "…"`.

or, in a session working in the repository, an entry in `docs/skills-fixes.md` in the same shape.
**Where**: the file, command or endpoint. **What happened**: what you ran and what came back, with
numbers, ids and the date — enough to reproduce it. **Change**: what should be different. Then
carry on with a workaround, and name the issue by its number in the hand-over.

## End of session

`bh session end --summary "<text>"` — mandatory, even after a short session. Three parts, in plain
sentences with ids and numbers:

- **Done** — what changed in the database (segments, sources, companies judged, enrollments, copy,
  triage, notes), with counts.
- **Left** — what the next session should pick up, in order, and what it is waiting on (question or
  task ids).
- **Watch** — what might go wrong or needs a check on a certain day (an address check due, a
  deadline, a strategy near its health threshold, a source near exhaustion), and every tooling
  defect you recorded, with the workaround you used.

Before it: close tasks you saw done, supersede notes you contradicted, record any searches you ran
(`bh search record`), make sure every client question you thought of is in `bh question add` and
every idea worth testing is in `bh hypothesis add`, and add the session's results to the evidence
of the hypotheses they bear on.

## Common mistakes

- Starting work before reading `bh brief` to the end, or trusting the previous summary without
  checking the data it describes.
- Leaving facts that matter on a date (slots, return dates, promised invites) only in note text —
  that is a task with a due date, or a question.
- Editing a decision by writing a contradicting note without `--supersedes` — both then show.
- Opening a second task for something already in `openTasks`.
- Using `todo` notes for things a person must do by a date.
- An idea worth testing kept in a note title ("Hypothesis under test: …"), in chat or only in the
  hand-over — it is a hypothesis, with how it will be judged.
- Sourcing, enrolling or building a strategy for a hypothesis still `proposed`.
- Writing who did something into a note — attribution comes from the token automatically.
- A tooling defect left in chat or in a project note, where nobody who fixes the tooling reads it.
- Answering "what happens when …" from a guess instead of `bh behaviour`, or guessing when it has
  no entry instead of saying so and opening a `behaviour question` issue.
- A session summary like "worked on sourcing" — say what, how many, what is left.
