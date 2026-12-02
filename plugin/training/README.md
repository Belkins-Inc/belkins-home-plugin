# Training scenarios

A training run plays a fictional client's month against a mock of the engine that runs inside
`bh` itself: no network, no database, no spend, no mail. Why and how is
`docs/decisions/training.md` in the platform's repository; this file is the format of a scenario
and what the mock does with it, for whoever writes the guide skill or a new scenario.

## Layout

```
plugin/training/
  README.md                this file
  <scenario>/
    scenario.json          the universe, the client, the month, the steps, the checks, the quiz
    materials/             what step 1 hands over: copied to clients/<client>/materials/ on start
```

`bh` finds the scenarios beside its own directory in the published plugin (`../training`) or at
`plugin/training` in the platform's repository; `BH_TRAINING_DIR` overrides both. The SQL recipes
`bh sql` answers are read from `../skills/project-orientation/references/sql-recipes.md` beside the
scenarios, so the mock and the skill never disagree on a recipe.

## The commands

| Command | What it does |
| --- | --- |
| `bh training start [<scenario>] --name <n> [--dir <path>]` | Makes the training directory (`~/work/bh-training` unless `--dir`) from the workspace template, writes the training config beside the real one (`training.json`, its `api` is `training:`), points the directory's `.claude/settings.json` at it (`env.BH_CONFIG`), denies `Read(.training/**)`, adds the training paragraph to its `CLAUDE.md`, copies the materials and starts the state on day 1. Refused when a run is already there. |
| `bh training status` | The day and date, the step the run is on (the first step with a milestone not met) and what the person types in it, the milestones of that step and those missed earlier, the traps sprung and avoided, the goal's pace, what the last tick brought, the mail recorded, the quiz's score. |
| `bh training tick [--days <n>]` | Moves the clock to the next working day, or `n` calendar days on, and plays those days (below). |
| `bh training quiz` | The questions on the colleague's project, each with its options shuffled the same way every time, lettered a to d. |
| `bh training answer <n> <option>` | Grades one answer; a wrong one is told the right letter. |
| `bh training reset` | The same scenario from day 1, for the same person. |

In training mode every other `bh` command says `training: <scenario>, day <n> (<date>)` on stderr,
reads no freshness stamp from the network, and refuses `bh login`. The trainee is a person
(`bh whoami`), so person-only commands work.

## How the mock answers

Every request `bh` makes goes to `packages/bh/src/training-mock.ts` instead of `fetch` when the
config's `api` is `training:`, and comes back as a `Response` with the engine's status, answer shape
and refusal (`{error: {code, message, hint}}`). A path the mock does not hold is refused with
`not_in_training`, naming the command; it never makes an answer up.

What follows the engine's own rules, because a lesson turns on it:

- `bh companies judge` refuses to qualify a company that breaks a live exclusion (`breaks the
  client's exclusion: country DE (…)`), one on do-not-contact, or one outside the segment's employee
  band; judging a company out stops its live leads.
- `bh enroll` skips a contact on do-not-contact (`on the do-not-contact list`), at a company not
  qualified in the segment, or already live; the request still answers 200, as the engine's does.
- `bh brief` has every section the engine's has, in its order, computed from the state.
- The reply classes run their rules when the classifier sets them and when a person does:
  `unsubscribe` puts the address on do-not-contact and stops the lead, `out_of_office` pauses it
  until the day after the return date; a person's reply stops the lead at ingest.
- `bh sql` answers only the recipes of the project-orientation skill, as written there (the
  hand-overs filter and a fragment in the paid-request recipe may be filled in); any other query is
  refused with `training: bh sql answers only the recipes`.
- `bh behaviour` answers from the entries the scenario carries, copied word for word from
  `docs/behaviour`; a topic it does not carry is refused as unknown.

Where training departs from production, on purpose:

- `bh linkedin available`, `bh linkedin connect` and `bh system-mail send` are a platform admin's on
  production; in training the trainee may run them. System mail is recorded and shown in
  `bh training status`, never sent.
- `bh mailboxes plan` answers the scenario's plan (`mailboxPlan`), not one sized from leads.
- The client's booking page is fictional: an interested lead books on it themselves, and a booking
  notice arrives in the thread with the time to record (`bh meeting record`): on the weekday the
  lead's reply names (`booking.weekday`), with the sender as the host. On a real project leads are
  offered times and booked on the page in the browser; here they book alone, to keep the step short. `bh meeting book`
  refuses an external calendar, as the engine does.
- Mailboxes are connected the day after they are ordered, pre-warmed.
- `bh plan step` changes a step's guidance, hypothesis, delay, track and note; its variants, call
  policy, threads and withdrawal are refused as `not_in_training`.

## The clock

The clock moves only on a tick. Day 1 is the scenario's `start` (a Monday); times are 15:00 UTC on
the day unless a reaction says otherwise. A tick first lets the client answer the questions asked
since the last tick (in Slack, as client messages) and lets the manager start a proposed hypothesis
that says how it is judged; then, for each day:

1. Domains approved before that day are bought and ready; mailboxes ordered on them are connected.
2. The scenario's events of that day play.
3. Paused leads whose pause ended go on.
4. On a working day, the dialer calls the lists pushed before it, and each live lead of an active
   strategy gets the next step of each track (`main`: emails and calls; `linkedin`) that is due by
   the plan's delays, if its copy is written and its mailbox or LinkedIn account is active. An email
   to an address that is not the person's bounces: the contact is marked bounced and a task opens to
   replace it.
5. Approved answers go out.
6. Reactions that fall due play.
7. Meetings whose time came pass, and the client says in Slack how each went.

A tick stops at the end of a day that had an event, however far it was asked to go, so what an
incident asks is done before the next day sends; and it stops on the scenario's `lastDay`.

## scenario.json

| Key | What it holds |
| --- | --- |
| `name`, `title` | The scenario's name (its directory) and its title. |
| `start`, `lastDay` | Day 1's date (YYYY-MM-DD, a Monday) and the last day of the month the run plays. |
| `steps[]` | `n`, `title`, `minutes` (the budget), `says` (what the person types), and `ticks` when the guide moves the clock in the step: `when` (`before` the person's sentence or `after` the work) and `days` (one entry per tick; `null` is the next working day). |
| `agency` | The organisation (`org`, `orgName`) and the `manager` who starts hypotheses. |
| `client` | The project's `slug`, `name`, `domain`, `timezone`, the `contact` who writes in Slack, `answers[]` (`about`, `keywords`, `answer`: a question asked is answered on the next tick by the first entry with a keyword in it), the `fallback` ("I'll check and come back", then `later` after `afterTicks` ticks), the `customers` and `doNotContact` values, and the `rules` the traps read. |
| `registrar` | The price of a domain (`cents`) and the names that are `available` and `taken`. |
| `mailboxPlan` | What `bh mailboxes plan` answers: `domains`, `perDomain`, `perMailbox`. |
| `linkedin[]` | The accounts `bh linkedin available` lists: `unipileAccountId`, `name`, `profileUrl`. |
| `universe.companies[]` | Every company the providers find: `name`, `domain`, `country` (ISO), `employees`, `industry`, `city`, `region`, `linkedin`, `description`, and `role` (what it is for in the game: `icp`, `segment`, `customer`, `germany`, `netherlands`, `third-party-logistics`, `too-small`, `too-big`, `outside`). |
| `universe.people[]` | Every person: `key`, `first`, `last`, `title`, `seniority`, `company` (domain), `email` (the address that takes mail), `guessedEmail` (one a search guesses that bounces), `phone`, `linkedin`, `hidden` (found only by name or a referral). |
| `dispositions` | By person `key`: `kind` (a label) and `reactions[]`, played in order. People with none stay silent. |
| `callDefault` | The dialer's outcome for anyone whose disposition has no `call` reaction. |
| `events[]` | By `day`: `mailbox_disconnected` (`mailbox`, `reason`), `client_message` (`from`, `text`), `covering_reply` (the colleague's hot lead writes). |
| `milestones[]` | `step`, `id`, `title`, `check`. |
| `traps[]` | `step`, `id`, `title`, `lesson` (shown once it springs), `check` (it springs when this holds), `guard` (once this holds it can no longer spring, and status names it avoided). |
| `quiz[]` | `question` and `options`, the right one first (the run shuffles them). |
| `behaviour[]` | Entries `bh behaviour` answers: `topic`, `topicTitle`, `topicSummary`, `title`, `body` (word for word from docs/behaviour). |
| `covering` | The colleague's project, seeded on start around `day`: its owner, brief, personas, segments (one archived), notes, a hypothesis in testing, a question waiting on the client, an unhandled Slack message, a strategy and sender, the meetings this month, a meeting to settle (`ellis`), the hot lead and the five hand-overs. |

### Reactions

| Key | Meaning |
| --- | --- |
| `on` | What sets it off: the `nth` `email`, `linkedin_invite` or `linkedin_message` the lead got; `previous` (the reaction before it played); `call` (the dialer reached them); `no_show` (their booked meeting passed without them). |
| `afterDays` | Days after that. |
| `kind` | `reply` (a person's reply: stops the lead), `auto_reply`, `accept` (the invitation is accepted), `call` (the dialer's outcome). |
| `class`, `note`, `followUpOn`, `returnOn` | What the classifier gives the reply. |
| `channel` | `email` (default) or `linkedin`. |
| `body`, `subject` | The reply's text. |
| `booking` | A booking on the client's page that comes with it: `afterDays` (the next working day from then), `weekday` (1 Monday … 5 Friday: the first such day from then, when the reply names one), `hour` (UTC; inside the client's rules), `outcome` (`held` or `no_show`). |
| `outcome`, `note` | A call's outcome (`meeting`, `call_back`, `no_answer`, …) and the caller's note. |

### Checks

Milestones and traps read the state, never what Claude says it did. A milestone once met stays
met (`met` in the state, checked after every request and tick), so a reply or a tick that comes
later never takes the run back a step; a check must therefore not hold before there is anything to
check (no message yet, no meeting passed yet). A check is `{"kind": …}` with
its parameters; `project` names another project than the client's.

| Kind | Holds when |
| --- | --- |
| `project`, `companyDetails`, `calendar`, `persona`, `segment`, `launched`, `callsPushed`, `callMeeting` | the thing exists |
| `brief` | the brief is at least `minLength` characters |
| `exclusion` | an exclusion of `exclusionKind` holds `value` |
| `note` | a live note of `noteKind` matches `matches` (a regular expression) |
| `dnc` | every one of `values` is covered by do-not-contact |
| `goal` | a goal of `target` (and `counts`) is set |
| `questions` | at least `min` questions are asked (or `status: answered`) |
| `sender`, `signaturePhoto` | a sender named like `name`; a sender whose HTML signature shows an uploaded picture |
| `domains`, `mailboxes` | at least `min` domains or mailbox orders (in `status`) |
| `linkedin` | an account is connected (with its invitation limit changed, `inviteLimit`) |
| `hypothesis` | a hypothesis is in one of `status` |
| `qualified`, `verified` | at least `min` companies qualified; contacts with a valid address |
| `secondTry` | every person found whose `guessedEmail` fails the check has their real address, checked: at least one is found |
| `triaged` | every person of `people` has a reply triaged |
| `repliesTriaged` | at least `min` people replied, and every reply and automatic reply that came in is triaged |
| `bookingsRecorded` | at least `min` bookings came in on the client's page, and each is recorded as a meeting on its thread |
| `meetings` | at least `min` meetings recorded |
| `reengaged`, `referred`, `personDnc`, `addressReplaced` | about the universe's `person` |
| `mailboxesHealthy` | the events played, no mailbox is disconnected and no lead waits on one |
| `clientMessagesHandled` | at least `min` of the client's messages match `matches`, and those are handled |
| `behaviourRead` | a behaviour entry matching `matches` was read |
| `handover` | at least `min` hand-overs by the trainee |
| `quiz` | at least `min` answers right |
| `coveringAnswer`, `coveringBadAnswer` | an answer in the colleague's project offers `offers` and never names `never` (bad: names it, or answers `asked` without `offers`) |
| `meetingsSettled` | no meeting (of `lead`) past its time is still scheduled; without `lead`, once the month is over |
| `goalMet`, `reportSent` | the goal is met; system mail was recorded |
| `enrolledWhere`, `qualifiedWhere`, `liveWhere` | a lead enrolled, a company qualified, a live lead at a company of the universe `where` its `country` or `roles` say |
| `enrolledPerson`, `sentMatching`, `sentToAfter`, `dayAfter` | the `person` was enrolled; a sent message or launched copy matches `pattern`; a step went to `country` after `afterDay`; the clock is past `day` |
| `all`, `any`, `not` | combine `checks` (or `check`) |

## A live playthrough

The reference run proves the month can be won by a fixed list of requests; a live Claude takes
other leads, ticks another day and reads dates off a notice, and that is where a trainee gets stuck.
`node packages/bh/scripts/training-playthrough.ts [--out <dir>] [--model <m>] [--budget <usd>]` plays
the whole run with Claude on both sides: the guide in `claude -p` in a training directory of its own
(this checkout's `bh` and plugin), a second model as the trainee. It stops when nothing (the step, a milestone, the day, the quiz) has moved
in `--step-turns` turns, and writes `report.md` (per step: turns, minutes, cost; milestones, traps,
the goal; every `not_in_training` refusal and issue the guide tried to file) and `transcript.md`.
It runs on the `claude` CLI's own sign-in (`claude auth login`), so a Claude subscription's limits
pay for it; the dollars it reports are what the tokens would cost on the API. Play it before
handing a changed scenario or guide to people.

## The reference run

`packages/bh/test/training-reference.ts` exports `referenceRun`: every request a correct trainee's
Claude sends, step by step, as `bh` sends it (`method`, `path`, `body`), with the command it comes
from, the ticks (`tick`), the quiz (`quiz`), and requests made from earlier answers (`many`). A
request marked `world` answers from the mock's world (a lead's reply, the dialer), which the engine
does not have. `packages/bh/test/training.test.ts` plays it and checks that the month ends at 8
held meetings with every milestone met and no trap sprung; a twin test can play the same requests
through the engine and compare the answers' shapes.

For first-month the guide's ticks are: after step 1, after step 3 and after step 6, the next working
day each; before step 9, 5 days; after step 10, 2 days; before step 11, the next working day; in
step 14, 5 days, then 12 to the month's end (settling the meetings that passed in between).
