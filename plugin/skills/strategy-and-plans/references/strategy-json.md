# Strategy JSON (`bh strategy create --file` / `bh strategy update <id> --file`)

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `name` | string | required on create | |
| `brief` | markdown | null | Offer and call to action, tone, avoid, approved proof — the strategy level of Messaging |
| `sendDays` | ISO weekdays 1–7 | `[1,2,3,4,5]` | days a message may go, in the lead's time zone; on a launched strategy a change counts the start dates of leads that sent nothing again |
| `blackoutDates` | `"YYYY-MM-DD"` list | `[]` | dates nothing goes, in the lead's time zone (a client's own days off); days off like a weekend, so delays skip them. The list given replaces the one there |
| `skipHolidays` | bool | true | the public holidays of each lead's country (its contact's, else its company's, else its time zone's) are days off like a weekend; nationwide ones only (US federal, UK bank holidays common to the UK…). A person's to change once launched |
| `windowStart` / `windowEnd` | `"HH:MM"` | `09:00` / `17:00` | the lead's local sending window |
| `dailyLimit` | int or null | null | first touches per day across the strategy; null = mailbox limits only |
| `maxPerCompany` | int ≥ 1 | 2 | enrolled contacts per company, counted over every enrollment in the strategy; across all the project's strategies the project's cap on people live at once also holds (`bh project update --max-live-per-company`, default 3) |
| `companySizeCaps` | `[{minEmployees, maxPerCompany}]` | `[]` | more people at bigger companies: a company takes the band with the largest `minEmployees` at or under its employee count; under every band, or of unknown size, `maxPerCompany`. The list given replaces the one there |
| `targetActive` | int or null | null | leads to keep in flight; below it the engine opens a task |
| `startSpreadDays` | int ≥ 1 | 3 | a batch's first touches spread over this many days |
| `companyStaggerDays` | int ≥ 0 | 2 | the next person at a company starts this many send days after the previous; on a launched strategy a change moves colleagues not yet started, earlier or later |
| `companyStaggerChannels` | `all` / `email` | `all` | which first touches the stagger keeps apart: `all` channels (each colleague's start is placed the stagger after the previous one's, so a LinkedIn-only lead waits its turn at its company too), or `email` alone (starts are the spread's; invitations and LinkedIn messages go at the account's daily limit, many people at one company at once, and only a first email is held the stagger from a colleague's first email). Set `email` when a few target companies need many people each on LinkedIn and one or two on email; a person's to change once launched, and the change moves the starts of leads not yet written to |
| `catchAllPolicy` | `hold` / `linkedin_only` / `send` | `hold` | what to do with catch-all addresses |
| `holdUnserved` | bool | false | a lead whose mail provider its mailbox does not write to (`--recipients` names others) waits, stuck `unserved_provider`, for a mailbox that does, instead of going from any; a person's to change once launched |
| `linkedinAlreadyConnected` | `skip` / `send` | `skip` | a lead the invitation step finds already connected to the account: `skip` the LinkedIn messages (and steps kept for an acceptance) written for a new connection, the rest of the plan going on; `send` them as for an acceptance, when the copy fits people the account already knows; a person's to change once launched |
| `linkedinInviteShare` | int 1–100 | 1 | its share of the daily invitations of a LinkedIn account it shares with other strategies: the account's invitations go to the strategies with one due in turn, in proportion to their shares (equal at 1 each; 7 and 6 split an account's 13 a day 7 and 6; a higher share for a small hand-picked list sends it first). It changes which strategy's invitation goes next, never the account's limit; a person's to change once launched |
| `linkedinInvitePriority` | `high` / `normal` / `low` | `normal` | where its invitations stand on a LinkedIn account it shares with other strategies: every invitation of a `high` strategy goes before any of a `normal` one, and those before any of a `low` one; the shares split the invitations of one priority. Set `high` for a LinkedIn-only or signal strategy whose leads LinkedIn is all there is for, `low` for one whose leads are emailed anyway. To leave out one lead's invitation, `bh lead skip-invite <enrollment-id> --note "<why>"` (its emails go on). A person's to change once launched |
| `segments` | segment ids | | replaces the list |
| `personas` | `[{personaId, maxPerCompany?, angle?}]` in priority order | | replaces the list; position = array order; a persona already on the list keeps the `maxPerCompany` and `angle` its entry leaves out, `null` clears one |
| `senders` | sender ids | | replaces the list; each brings its mailboxes and LinkedIn account. A sender taken off gets no new lead, and keeps writing to the leads they already have until each ends: move the unstarted ones with `bh strategy repick-mailboxes <id> --to-sender <sender>`, and the emailed ones, each onto a new thread, with `--emailed` too (`bh behaviour email-sending`) |
| `mailboxes` | mailbox ids | `[]` | dedicates mailboxes of its senders to it: its new leads go only on these, and no new lead of a strategy that does not name them goes on them (the project's other strategies give them up). Leads that already emailed keep theirs; `bh strategy repick-mailboxes <id>` moves those that have not (the answer's `toRepick` names each strategy holding some). `[]` takes it off; a person's to change once launched |
| `linkedinAccounts` | LinkedIn account ids | `[]` | the LinkedIn accounts its leads use: its new leads' LinkedIn goes only on these, and its leads that sent nothing on LinkedIn from an account it no longer uses move to one of them (the answer's `linkedinMoved`; `linkedinStayed` counts those with none to go to). An account of one of its senders writes for that sender's leads; a colleague's (the project's own account of a sender not on the strategy, such as the client's one LinkedIn) writes for the leads of every sender of it who has none it names, while their emails keep their own sender and mailbox. The project's other strategies keep every account, so one strategy can write only as one person (a visit only she makes) while the rest share both. A lead whose invitation already went keeps its account. `[]` takes it off; a sender whose account it names cannot be put on or taken off the strategy until it is taken out; a person's to change once launched |

Ids must belong to the current project (`bh use <slug>` in this session), or the call is refused.

Every field sits at the top level. `bh strategy show` prints the sending settings under `sending`;
a file that nests them there, or names any field not in this table, is refused with the unknown
fields named. `strategy update` answers with `changed`: each field that moved, from and to (empty
when nothing did).

## Choosing the numbers

- `sendDays`: weekdays unless the client's market works weekends.
- Holidays: the engine skips each lead's country's public holidays by itself (`skipHolidays`).
  When the client wants none on another day or over a break (Christmas Eve, a regional holiday),
  list the dates in `blackoutDates` (each lead's own date).
- Window: 08:00–17:00 local works for most B2B; narrow it for executives only if the client asks.
- `maxPerCompany`: 2 for companies under ~200 people, 3 above — in one strategy with
  `"companySizeCaps": [{"minEmployees": 200, "maxPerCompany": 3}]` (companies need `employeeCount`); one per persona via the persona's
  `maxPerCompany` when two roles would read the same email.
- `dailyLimit`: leave null while mailbox limits bind; set it to pace a small market (so the segment is
  not burned in a week) or to hold a new strategy to a test batch.
- `targetActive`: roughly what the senders can carry — (active mailboxes × daily limit × send days
  in a plan's length) ÷ steps per lead, then round down; a fresh mailbox carries about 20 outreach
  emails in its first two weeks and about 300 in the two after (the ladder). The full arithmetic is the
  skill's "Capacity" section; record it in a decision note.
- `startSpreadDays`: 3–5 so a batch does not land on one morning.

## Example

```json
{
  "name": "Support leaders — low-rated DTC brands (US)",
  "brief": "**Offer and call to action.** Outsourced tier-1 support that answers within an hour; ask whether faster replies are on their list this quarter.\n\n**Tone.** Plain, peer to peer, short. No hype.\n\n**Avoid.** Pricing, naming competitors, anything about layoffs.\n\n**Proof.** Acme Outdoor cut first-reply time from 19 h to 45 min in six weeks (client-approved, may be named).",
  "sendDays": [1, 2, 3, 4, 5],
  "windowStart": "08:30",
  "windowEnd": "16:30",
  "dailyLimit": null,
  "maxPerCompany": 2,
  "targetActive": 60,
  "startSpreadDays": 4,
  "companyStaggerDays": 2,
  "catchAllPolicy": "hold",
  "segments": ["<segment-id>"],
  "personas": [
    {
      "personaId": "<head-of-support-id>",
      "maxPerCompany": 1,
      "angle": "Pain: reviews complain about slow replies and it shows on Trustpilot. Thesis: faster first replies without hiring. Proof: Acme Outdoor, 19 h to 45 min."
    },
    { "personaId": "<coo-id>", "angle": "Pain: support cost per ticket rising with volume. Thesis: flexible capacity for peaks. Proof: Acme Outdoor." }
  ],
  "senders": ["<sender-id>"]
}
```
