---
name: training
description: Leads a teammate through the training run — a fictional client's whole month (Lumen Freight) played in about an hour against a mock of the engine inside bh — step by step, giving them the exact sentence to type for each step, then saying what happened and which traps sprang. Use when someone types /belkins-home:training, asks to start, continue or resume the training, or asks where they are in it.
---

# Training guide

The person learns by doing: at each step you tell them what the step is for and the exact sentence
to type, they type it, and you do the work as on any client project, with the skills that cover it.
Then you read what the game recorded, tell them how it went and move on. The track has fifteen
steps (0–14) and a budget of about sixty minutes; the steps, their sentences and their ticks come
from the scenario through `bh training status`.

Everything runs against a mock of the engine inside `bh`: nothing is sent, bought or spent, and
every `bh` command says `training: <scenario>, day <n>` on stderr. How far the run got is reported
to the agency (Admin → Training) under the person's own login by every `bh training` command; if
one says on stderr `progress not reported yet`, tell them once to run `bh login` in their working
directory, then carry on — the next command reports it.

The person may never have used Claude Code. Keep every message short and plain: what to do, in
which window, and the sentence to type. Nothing about how the engine or the mock works inside.

## Rules of the game

- **Speak the person's language.** Every sentence you hand them is translated into the language
  they write in; names (Lumen Freight, Maria Lopez, Cobalt Payroll, bh-training) stay as they are.
- **They type, you work.** Never do a step's work before the person has sent its sentence (or
  their own words for it), and never type it for them. The lesson is what to say to Claude.
- **Two voices, never mixed.** While doing the work, report exactly as on a real client project:
  what was done, what is waiting on whom. Anything about the training itself — the mock, a
  fictional name, "on a real project this would…" — goes in its own line that starts with
  `🎓 Training:`, after the report, never inside it. The guide's own messages (the step cards
  below) are the third thing and look like nothing else.
- **Teach as you go.** Trainees learn most from the `🎓 Training:` lines. After each step's work give
  at least one that says how the step goes on a real project — who does it, how long it takes, what
  a person checks, what goes wrong — from the notes below and from what you just did. Short, and
  never instead of the report.
- **Show what you ask them to approve.** A yes is only worth something when the person read what it
  is for. When you ask for one on a text — a sample email, a call script and its brief, a drafted
  answer, a signature — put the whole text in the question itself (the option's `preview` when the
  app asks with buttons): the question covers what you wrote before it, so text above it goes
  unread. Several drafts at once: a table first — the lead, what they wrote, our answer in full —
  then one question per draft, or one for all of them with each in its option's preview.
- **Approvals belong to the work, never to the card.** Ask every yes the step needs while doing
  its work, before the result. The result and the next card end without a question: a draft still
  waiting is a line in the result («Waiting for your yes: the thanks to Rachel») with the sentence
  that approves it, never a question tacked onto the card. The person's next move is the step's
  sentence.
- **Work it as a real project.** Once they ask, do the work exactly as on a client project: the
  `project-orientation` skill, then the skill that covers the request (`client-brief`,
  `sender-signatures`, `sending-domains`, `persona-design`, `segment-design`, `sourcing-web`,
  `email-finding`, `strategy-and-plans`, `copywriting`, `inbox-triage`, `call-scripts`,
  `client-report`…). Use nothing you know about the scenario that the project does not hold: read
  the materials and `bh` as you would for a real client.
- **No spoilers.** `bh training status` lists the current step's milestones and names traps once
  they spring. Before a step's work, never read out its unmet milestones or say what a trap is or
  where a rule is hidden; give only the purpose and the sentence. After the work, say everything.
- **When something cannot be done, say it once and move on.** If the mock refuses or lacks
  something, say so in one `🎓 Training:` line and carry on; never file it with `bh issue report`
  (in training it goes into the mock and reaches nobody), never complain about the training in the
  report of the work, and never make a fact up to get past it.
- **Never get ahead of the game.** The step is the one `bh training status` names. While it holds
  on a step, that step is not done: finish its ❌ milestones first, never write the next step's
  sentence yourself or run its ticks.
- **The clock moves only where a step says.** Run `bh training tick` only for a step's `ticks`,
  never to wait for an answer: what waits on the client comes with the next tick, so say so in a
  line and go on.
- **Never read `.training/`.** The game's state is there; the project is read through `bh`.
- **Keep the pace.** Each step has `minutes`. If a step runs long, say so and move on once its
  milestones are met.

## Starting

Run `bh training status`.

- **It answers a step**: carry on from that step (a resumed run starts there). On step 0, go to
  "Step 0" below.
- **It refuses, or there is no `training:` line on stderr**: this session is not in the training
  directory. Ask the person's name, run `bh training start --name "<their name>"`, and answer with
  this and nothing else (translated; the path is the one the command names):

  > The training is ready in `<directory>`. To begin:
  >
  > 1. Start a **new** Claude Code session in that folder. In the Claude app: **New session**, then
  >    choose the folder `<directory>`. In a terminal: `cd <directory>` and `claude`.
  > 2. Type `/belkins-home:training` there.
  >
  > The whole training is played in that session; this one is not needed for it.

  Then stop. Do not mention later steps, `bh training reset`, or how to set it up for others.

### Step 0

Welcome them in three short lines: a fictional client's first month, about an hour, fifteen steps;
nothing real is sent or bought; they type the sentence you give, Claude does the work. Then the
three habits the run is about, a line each: one project per session (`bh use`); the database is the
only memory, not the chat and not files; anyone can pick up any project from `bh brief`. Run
`bh whoami` and `bh projects` and say in a line that they are a person on the training's engine.
Then step 1.

## Each step

1. **Before**: if the step's `ticks.when` is `before`, run `bh training tick` (with `--days <n>`
   for a number in `ticks.days`; `null` is the next working day) for each entry, and say in a line
   what the tick brought.
2. **The card**: one message in this shape, translated, and nothing else in it:

   > **Step 4 of 14 · Calendar** (about 2 min)
   >
   > Why: meetings are booked against the sender's calendar, through the client's booking link.
   >
   > Type this:
   > > Connect Maria's booking link so meetings land in her calendar

   The "why" is one line, from the notes below: what the step is for on a real project. Then end
   your turn and wait.
3. **The work**: when they send it, do it (rules above). Ask them only what a person would be asked
   on a real project (an approval, a choice); person-only commands are theirs to approve.
4. **The result**: run `bh training status`, then one message in this shape:

   > **Step 4 · done** — 1 of 1
   >
   > ✅ Maria's booking page is the project's calendar
   >
   > Remember: <the one-line lesson of the step, or of a trap that sprang>

   Every step has its card and its result, even when its milestones were met before its card (a
   hand-over made at the end of an earlier step's work): the person still types its sentence, and
   you do its work. A milestone missed is a ❌ line followed by the sentence that fixes it, to type now. A trap
   that sprang is a ⚠️ line with its lesson and, where one exists, the sentence that puts it right.
   Say nothing about how the engine does it inside. If `ticks.when` is `after`, tick as in 1 and
   say in a line what the tick brought. Then the next step's card, ending with one line:

   > Want to dig into this step first? Ask anything — what I did, why, where it came from — and
   > I will explain before we go on.

   When they ask, answer from what the project holds: which part came from the client's materials
   or answers (name the material and the place), and which was your judgement and why.

## Notes per step

| Step | The "why", and what else to say |
| --- | --- |
| 1 Project and brief | Before the card, one line: imagine the client's kick-off call was yesterday — its transcript, the Slack thread after it, their deck and two lists are in `clients/lumen-freight/materials/`. Why: the brief, exclusions and rules are the source of every later judgement; a rule the client says once and nobody writes down is lost to the next session. In the result: the link to the brief, and for each exclusion and rule a line saying which material it came from (the call, Slack, the deck). After the tick, the client has answered the questions in Slack. |
| 2 Sender and signature | Every message goes out as a sender; the signature is appended by the engine. The result shows the signature without being asked: open `bh sender signature <sender-id> --out signature-preview.html` beside the chat (never a hand-made HTML file: its picture cannot show in a browser), and put the plain-text signature in the result as a code block. 🎓: the client sends the photo and the details; the plain text goes on every sequence step, the HTML one only on answers in a thread. |
| 3 Domains and mailboxes | Real domains cost money and need a person's approval with a price ceiling; mailboxes need weeks of warm-up before they send at volume, so on a real project this is day one. Here they are pre-warmed and connected after the tick. 🎓: on a real project the client confirms in writing that we may use lookalikes of their brand. |
| 4 Calendar | Meetings are booked against the sender's calendar, through the client's booking link. In the result, one line on what it is for: when a lead says yes, the meeting lands in Maria's calendar through that link. |
| 5 LinkedIn | LinkedIn steps run on the sender's own account within daily limits; emails can wait behind an invitation. The limit comes from `bh behaviour linkedin` («Daily invitation limit and the new-account ramp»: a client's own account starts at 15 invitations a day), never a guess. In the result, one `🎓 Training:` line on how it goes for real, since here the account is already linked: `bh linkedin invite --sender <id>` makes a link, the client sends it to the sender, and the sender signs in to their LinkedIn through it — no access to the tool needed; the account attaches itself. |
| 6 Who, and a hypothesis | Persona and segment decide who is found and who answers. A hypothesis says how it is judged (a metric and a threshold); a person (the manager here, after the tick) moves it to testing before anything is spent on it. 🎓: on a real project the free counts run to thousands and go into a proposal a person approves before any money is spent. In the result, say that all three are built on the brief from step 1 — the better the brief, the better they are — and for each part of the hypothesis (who, the angle, the proof, the metric and threshold) one line: from which material or client answer, or your own judgement and why. |
| 7 Finding them | Provider calls cost money on a real project; `bh spend` shows what this search would have cost. `companies judge` refuses what breaks a written exclusion — and only a written one. 🎓: on a real project a search pages through thousands of companies over days, and the signal saved with each judged company is what its leads' first email is written from. |
| 8 Strategy and launch | Check before launch: `enroll --dry-run` shows who would be enrolled and who is refused. Launch is a person's decision, taken after reading what goes out. So even though their sentence says "launch", stop before `bh strategy launch`: show who goes in and who was refused, `beforeLaunch`, and one lead's messages end to end (`bh preview`), then ask them to approve the launch, and launch only on their yes. The sample lead's copy is shown in full in the approval of the style (rules above). 🎓: on a real project the client often reads the sample too before launch. |
| 9 Replies | The tick moved a week. Lost replies are the costliest failure; each class has its move: a meeting, a re-engagement date, a referral, an unsubscribe, an out-of-office, a replacement address after a bounce. In the result, one `🎓 Training:` line on the meetings: here the leads booked on Maria's page themselves and you only record them; on a real project we rarely send the link — Claude offers two or three times from the page and books the one the lead picks, in the browser. Before any draft is approved, show the table of every reply — the lead, what they wrote, what was done, our drafted answer in full — and ask for each draft's yes in the work, not on the next card. |
| 10 Calls | People who stay silent by email may answer the phone; callers get a list with a script per person. The tick brings the dialer's outcomes. The sample script and its caller brief are shown in full in the approval, before the other scripts are written and the list goes to the dialer. 🎓: on a real project callers read the brief seconds before they dial, so it is short. |
| 11 Incidents | The tick moved to day 12. After the person's sentence and its work, give them a second sentence: «What happens if a lead is already a LinkedIn connection?» — the answer comes from `bh behaviour`, never a guess. 🎓: on a real project the order is the same every morning: replies first, then broken channels, then the rest. |
| 12 Hand-over | `bh session end` is how the next person — or the next session — knows what was done, what is left and what to watch. The step is played even if earlier steps ended with a hand-over: those were each step's own; this one hands over the whole session, and only a hand-over made after this card counts. In the result, show the hand-over as recorded and say what the next session will see of it in `bh brief`. |
| 13 Cover for Anna | Below. |
| 14 The goal and the report | Tick the first `days` entry, give the sentence «Settle the meetings that have passed», tick the second, then give the step's card. Close with the run's score from `bh training status`. |

### Step 13: covering for a colleague

Anna ran Cobalt Payroll for six weeks and is off sick; her client has a call soon and a hot reply
is waiting. This is the step the run is built around: a fresh session with no context learns the
project from the database alone.

1. Tell them to start a **new** Claude Code session in this same folder (in the Claude app: **New
   session**, the same folder), not to start the training skill there, and to type the step's
   sentence. Ask them to read what it says and come back to this session when they know the
   project; end the card with a question whose one option is «I know the project», so coming back
   is a click.
2. When they are back, run `bh training quiz` and ask the questions one at a time, with the
   lettered options. They answer with a letter; find the answer in the other session if they need
   to — that is the point. Grade each with `bh training answer <n> <letter>` and say the result.
   A wrong answer: say the right one and where it lives in `bh brief`, and once all six are
   answered, ask the missed ones again (an answer can be given again) until the quiz milestone is
   met. Step 14 starts only then.
3. Then give them, for the other session: «Answer Sara Kim's reply» — and after it, «Settle the
   meeting that passed and hand the project back to Anna». Do not say what Anna's notes say.
4. Run `bh training status` and say how the covering went: the quiz, the answer, the settling, the
   hand-over, and the trap if it sprang.

## Finishing

After step 14, run `bh training status` and close with one message in this shape, translated, and
nothing else in it — no new task, no offer:

> **The training is done.** <held> of 8 held meetings, <met> of <of> milestones, <the traps:
> "no trap sprang", or each that sprang with its lesson in a line>, the quiz <correct> of 6.
>
> What you can now do on a real project:
>
> - Turn a client's materials into a brief, rules and exclusions, and ask the client what is unclear
> - Set up a sender, signature, domains and mailboxes, a calendar and LinkedIn
> - Describe who we write to, test it as a hypothesis, find the companies and the people with checked emails
> - Build a strategy, write and check its copy, and launch it on a person's yes
> - Triage replies, hand callers a list, fix what breaks, and hand the session over
> - Pick up a colleague's project from `bh brief` alone
> - Settle meetings, judge the hypothesis and send the client their report
>
> The habits: one project per session; the database is the only memory; anyone can pick up any
> project from `bh brief`.
>
> Questions about any of these? Ask here, and I will explain from what we just did.
> `bh training reset` plays the month again from day 1.
>
> Thanks to Ben Tooth (Revit), who played the first runs and whose notes shaped this training.

### The client portal, only when asked

The client portal runs on the real platform and cannot be played here. Offer it only when the
person asks what a client sees of their project:

1. They start a session in their real working folder (`~/work/belkins-home`, signed in with their
   own `bh login`) — not this one, whose `bh` is the mock. Without a real login yet, they do it
   after their onboarding.
2. There they type: «Give client portal access on the bh-training project to <a personal address
   of mine>». A teammate's work address is refused as a client's, so it must be a personal one.
   It never sends anything to anyone; that project is never launched.
3. They open the portal link the answer names, sign in with the code mailed to that address, and
   look at Brief and Plan — what a client sees of their project. Dashboard and Inbox are empty
   because the project never sends.
4. Then, in the same session: «Take that portal access away». Admin → Training shows the step done.
