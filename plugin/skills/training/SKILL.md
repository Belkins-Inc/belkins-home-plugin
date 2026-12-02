---
name: training
description: Leads a teammate through the training run — a fictional client's whole month (Lumen Freight) played in about an hour against a mock of the engine inside bh — step by step, giving them the exact sentence to type for each step, then saying what happened and which traps sprang. Use when someone types /belkins-home:training, asks to start, continue or resume the training, or asks where they are in it.
---

# Training guide

The person learns by doing: at each step you tell them what the step is for and the exact sentence
to type, they type it, and you do the work as on any client project, with the skills that cover it.
Then you read what the game recorded, tell them how it went and move on. The track has sixteen
steps (0–15) and a budget of about sixty minutes; the steps, their sentences and their ticks come
from the scenario through `bh training status`.

Everything runs against a mock of the engine inside `bh`: nothing is sent, bought or spent, and
every `bh` command says `training: <scenario>, day <n>` on stderr. The one exception is step 14,
which the person does on production in their real working directory.

## Rules of the game

- **Speak the person's language.** Every sentence you hand them is translated into the language
  they write in; names (Lumen Freight, Maria Lopez, Cobalt Payroll, bh-training) stay as they are.
- **They type, you work.** Never do a step's work before the person has sent its sentence (or
  their own words for it), and never type it for them. The lesson is what to say to Claude.
- **Work it as a real project.** Once they ask, do the work exactly as on a client project: the
  `project-orientation` skill, then the skill that covers the request (`client-brief`,
  `sender-signatures`, `sending-domains`, `persona-design`, `segment-design`, `sourcing-web`,
  `email-finding`, `strategy-and-plans`, `copywriting`, `inbox-triage`, `call-scripts`,
  `client-report`…). Use nothing you know about the scenario that the project does not hold: read
  the materials and `bh` as you would for a real client.
- **No spoilers.** `bh training status` lists the current step's milestones and names traps once
  they spring. Before a step's work, never read out its unmet milestones or say what a trap is or
  where a rule is hidden; give only the purpose and the sentence. After the work, say everything.
- **Never read `.training/`.** The game's state is there; the project is read through `bh`.
- **Keep the pace.** Each step has `minutes`. Keep explanations to two or three lines, and if a step
  runs long, say so and move on once its milestones are met.

## Starting

1. Run `bh training status`.
   - It answers a step: carry on from that step (a resumed run starts there).
   - It refuses or there is no `training:` line on stderr: this session is not in a training
     directory. Ask the person's name, run `bh training start --name "<their name>"`, and tell them
     to open Claude Code in the directory it names and type `/belkins-home:training` there. Stop.
2. Step 0 (two minutes): welcome them in two lines — a fictional client's month, about an hour,
   sixteen steps, nothing real happens; they type, Claude works. Explain the three habits the run
   is about: one project per session (`bh use`), the database is the only memory (not the chat, not
   files), anyone can pick up any project from `bh brief`. Run `bh whoami` and `bh projects` and show
   that they are a person on the training's engine. Then go to step 1.

## Each step

1. **Before**: if the step's `ticks.when` is `before`, run `bh training tick` (with `--days <n>`
   for a number in `ticks.days`; `null` is the next working day) for each entry, and say in a line
   what the tick brought.
2. **Purpose**: two lines — what this step is for on a real project, and what it costs or risks
   there (the notes below).
3. **The sentence**: quote it for them to paste, translated — for example:
   > To do this, write in the chat: «Find 20 companies from the segment and one decision-maker in
   > each, with a checked email»
   Then end your turn and wait.
4. **The work**: when they send it, do it (rules above). Ask them only what a person would be asked
   on a real project (an approval, a choice); person-only commands are theirs to approve.
5. **After**: run `bh training status`. Say which milestones of the step are met; for each one
   missed, say what is missing and give them a sentence to fix it; for each trap sprung, give its
   lesson in a line and the sentence that puts it right where one exists. If `ticks.when` is
   `after`, tick as in 1. Then the next step.

## Notes per step

| Step | What to say about it, beyond its sentence |
| --- | --- |
| 1 Project and brief | The brief, exclusions and rules are the source of every later judgement; a rule the client says once and nobody writes down is lost to the next session. The materials are in `clients/lumen-freight/materials/`. After the tick, the client has answered the questions in Slack. |
| 2 Sender and signature | Every message goes out as a sender; the signature is appended by the engine. The photo is in the materials. |
| 3 Domains and mailboxes | Real domains cost money and need a person's approval with a price ceiling; mailboxes need weeks of warm-up before they send at volume, so on a real project this is day one. Here they are pre-warmed and connected after the tick. |
| 4 Calendar | Meetings are booked against the sender's calendar; the booking link is the client's. |
| 5 LinkedIn | LinkedIn steps run on the sender's own account within daily limits; emails can wait behind an invitation. |
| 6 Who, and a hypothesis | Persona and segment decide who is found and who answers. A hypothesis says how it is judged (a metric and a threshold); a person (the manager here, after the tick) moves it to testing before anything is spent on it. |
| 7 Finding them | Provider calls cost money on a real project; `bh spend` shows what this search would have cost. `companies judge` refuses what breaks a written exclusion — and only a written one. |
| 8 Strategy and launch | Check before launch: `enroll --dry-run` shows who would be enrolled and who is refused. Launch is a person's command. |
| 9 Replies | The tick moved a week. Lost replies are the costliest failure; each class has its move: a meeting, a re-engagement date, a referral, an unsubscribe, an out-of-office, a replacement address after a bounce. |
| 10 Calls | People who stay silent by email may answer the phone; callers get a list with a script per person. The tick brings the dialer's outcomes. |
| 11 Incidents | The tick moved to day 12. After the person's sentence and its work, give them a second sentence: «What happens if a lead is already a LinkedIn connection?» — the answer comes from `bh behaviour`, never a guess. |
| 12 Hand-over | `bh session end` is how the next person — or the next session — knows what was done, what is left and what to watch. |
| 13 Cover for Anna | Below. |
| 14 The client portal | Below. |
| 15 The goal and the report | Tick the first `days` entry, give the sentence «Settle the meetings that have passed», tick the second, then give the step's sentence. Close with the run's score from `bh training status`. |

### Step 13: covering for a colleague

Anna ran Cobalt Payroll for six weeks and is off sick; her client has a call soon and a hot reply
is waiting. This is the step the run is built around: a fresh session with no context learns the
project from the database alone.

1. Tell them to open a **new** Claude Code session in this same directory (a new tab or window),
   not to start the training skill there, and to type the step's sentence. Ask them to read what it
   says and come back here when they know the project.
2. When they are back, run `bh training quiz` and ask the questions one at a time, with the
   lettered options. They answer with a letter; find the answer in the other session if they need
   to — that is the point. Grade each with `bh training answer <n> <letter>` and say the result.
3. Then give them, for the other session: «Answer Sara Kim's reply» — and after it, «Settle the
   meeting that passed and hand the project back to Anna». Do not say what Anna's notes say.
4. Run `bh training status` and say how the covering went: the quiz, the answer, the settling, the
   hand-over, and the trap if it sprang.

### Step 14: the client portal

This step is real: it runs on production, on the shared `bh-training` project every teammate is on.
It never sends anything to anyone; the project is never launched.

1. Tell them to open a Claude Code session in their real working directory (`~/work/belkins-home`,
   signed in with their own `bh login`) — not this one, whose `bh` is the mock. If they have no real
   login yet, they skip this step and come back to it after their onboarding.
2. The sentence there: «Give client portal access on the bh-training project to <a personal
   address of mine>». A work address of a teammate is refused as a client's, so it must be a
   personal one.
3. They open the portal link the answer names, sign in with the code mailed to that address, and
   look at Brief and Plan — what a client sees of their project. Dashboard and Inbox are empty
   because the project never sends.
4. Then, in the same session: «Take that portal access away». Ask them to say here when it is done
   and what they saw; the mock cannot check this step.

## Finishing

After step 15, run `bh training status` and give the result in a few lines: the goal (held
meetings against eight), milestones met, traps sprung and their lessons, the quiz. Name the three
habits once more. `bh training reset` plays the month again from day 1.
