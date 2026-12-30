---
name: call-scripts
description: How to write a strategy's base calling script (kept on the strategy beside its emails and LinkedIn) and, from it, the script and the brief for every person on a call list (what the caller says to this person, in the language they are called in, and why we call them now), and hand them to the Belkins Dialer (BD) with bh strategy update / bh calls create / bh calls briefs. Use when a strategy gets a call step or starts calling, when a call list is being made, when someone asks to import, upload or put a list (an Apollo export, a CSV or spreadsheet, people just researched) into the dialer or BD, when numbers were found for people a caller will dial, when a caller or a client lead asks for call scripts, when a strategy's call-step list gains people, or when a script needs changing.
---

# Call scripts

A caller in the Belkins Dialer sees two texts of ours on the call:

| Field on the list row | In the dialer | Shown | Limit |
| --- | --- | --- | --- |
| `script` | the lead's **calling script** | first, large, line breaks kept: read aloud mid-call; also on the lead's card | 10,000 characters |
| `reason` | the **brief** of their membership of this list | under the script, only on calls from this list | 2,000 characters |

Both start from the **base** a strategy keeps (`callScript`, beside its emails and LinkedIn): the
script every person of the strategy is called from, its blocks and wording in the call's language,
with slots for what changes per person. The engine sends the base, slots filled, for each lead its
call step lists, so a caller always has a script; a script written for one person replaces it.
A call-step lead gets their own script (`bh calls briefs`) before they are dialled: the base is the
fallback, not the script.

The script is what to say to this person. The reason is one or two lines on why we call them now
(the signal, what they already got from us), for the caller's eyes only. Both are plain text: no
markdown, no links the caller cannot use. Write them for **one named person**, like copy: a script
the caller could read to anyone is the template we were asked not to send.

## Read first

1. `bh brief` — rules (`kind = rule` notes) and exclusions bind scripts as they bind copy; the
   offer, proof, and what the meeting is for.
2. When the people are on a strategy: `bh strategy show <id>` — its `callScript` (the base every
   script of that strategy is written from), its `brief` (offer, tone, avoid, proof), each
   persona's `angle`, the steps' `guidance` (a call step's is the brief for its list).
3. `bh note list --kind client_feedback` — what the client liked or banned.
4. The people and what is known of them (one select, no trailing semicolon):

   ```sql
   select x.position, x.contact_id, c.first_name, c.last_name, c.title, c.country, c.timezone,
     c.facts as contact_facts, co.name as company, co.domain, co.facts as company_facts,
     (select jsonb_agg(sc.signal) from segment_companies sc
       where sc.company_id = co.id and sc.signal <> '{}'::jsonb) as signals,
     x.reason, x.script, x.briefed_via
   from call_list_contacts x
   join contacts c on c.id = x.contact_id
   left join companies co on co.id = c.company_id
   where x.list_id = '<list-id>'
   order by x.position
   ```

   For people not on a list yet, select the same columns from `contacts` by id.
5. What they already got from us: `bh calls show <list-id>` gives each person's `strategy`,
   `emailsSent` and `lastSubject`. A script for someone who got three emails says so ("I wrote to
   you about …"); one for a cold contact does not pretend otherwise.

## The language

Write in the language the person is called in: their country (`country`, else the company's), not
the client's. Germany, Austria and German-speaking Switzerland are German: `Sie` throughout, never
`du`. Do not guess a gender for `Herr` / `Frau`: open with the full name ("Guten Tag, spreche ich
mit Anna Becker?") and let the caller carry on from how they answer. The section labels (below) stay
in English for the caller; every line they say is in the call's language. When the brief names a
language for calls, that wins.

## The shape of a script

Spoken, not written: short sentences, one idea each, nothing the caller has to parse aloud. From
the opener to the ask it reads in under 40 seconds. Blocks in this order, each under its label on a
line of its own, a blank line between blocks:

```
OPENER
<who is calling and from where, one sentence; ask for 30 seconds>

WHY YOU
<the one specific thing we know about them or their company, from the signal or the facts>

QUESTION
<one open question about that, the one the strategy wants answered>

VALUE
<one line of what the client does for companies like theirs, with the proof the brief gives>

ASK
<the meeting: what it is, how long, two concrete options ("Tuesday or Thursday morning?")>

IF THEY SAY
- <the 3 or 4 objections this persona is likeliest to raise>: <one or two sentences, ending in a question>

VOICEMAIL
<15 seconds: name, the one reason, call-back number or "I'll send you an email">
```

- **Specific or silent.** WHY YOU uses only what the facts, the signal or the brief say. With no
  signal, it names the person's role and the problem the brief says that role has, and makes no
  observation about their company.
- No invented numbers, clients or results; proof comes from the brief word for word.
- The house rules of copy apply where they make sense aloud (no burned phrases, no hype, no "How
  are you?", no dashes as punctuation):
  [../copywriting/references/house-rules.md](../copywriting/references/house-rules.md).
- The reason: one or two lines for the caller ("Hiring 4 drivers in Munich since October; got 2
  emails from Anna, no reply"), never a second script.

## The base on the strategy

A strategy that calls has a base before its first lead reaches the call step, and before the first
list of its people is made by hand. Write it in the shape below, in the call's language, from the
brief and the personas' angles: the blocks every person gets, with these slots where the person
changes it (the engine refuses any other `{…}`):

| Slot | Filled with | When the contact lacks it |
| --- | --- | --- |
| `{first}` | first name | `[first name]` |
| `{last}` | last name | `[last name]` |
| `{full}` | first and last name | `[name]` |
| `{company}` | company name | `[company]` |
| `{title}` | job title | `[title]` |
| `{rating}` | the company's rating (fact `rating`) | `[rating]` |
| `{reviews}` | its review count (fact `review_count`) | `[reviews]` |
| `{read}` | the day the rating was read (the fact's `at`, or the date its note names) | `[date read]` |
| `{fact:<key>}` | any fact of the company by its key (`{fact:trustpilot_category}`) | `[<key>]` |

Keep a fact the opener needs on the company (`bh companies upsert`, `{"rating": {"value": 3.4, "at": "2026-12-18"}}`), its `value` and the day it was
read, so the slot fills it. What the caller fills in aloud stays in brackets (`[your name]`,
`[your number]`, the day and time they offer). Never leave the lead's own signal in brackets
(`[rating]`, `[gap]`, `[the fact from his first email]`): the engine refuses a bracket that names a
slot (`[rating]` is `{rating}`), and every call-step lead whose script still holds another blank is
named in the project's task "call-step lists hand callers scripts with blanks" until a person gives
them their own script. WHY YOU in a base
names the role and the problem the brief says that role has; the specific observation is what a
script written for one person adds. Show the base to the person you work with, take their edits,
then set it: `bh strategy update <strategy-id> --file base.json` with `{"callScript": "..."}`
(`null` takes it off). Leads already on the call list keep what they have; the base reaches those
listed after. Every lead on the list still on the base gets their own script with `bh calls briefs`
before they are dialled, the day they join it.

## A list from outside: an Apollo export, a CSV, people just researched

"Import this list to the dialer / to BD" means a call list made with `bh`. The Belkins Dialer (BD)
is fed only through `bh calls create`: the web app has no import button and no dialer page, and
the dialer's own "Import leads" is not the way, since those leads are not the project's contacts
(no do-not-contact check, and their calls never come back to Home). Never open a browser for it;
read the file from disk wherever it was saved (`~/Downloads` included).

1. `bh dialer people --project <p>`: the project is linked (a `workspaceId` and a `queueId`), and
   whoever will call has `"agent": true`. Nobody with it means the list lands on a queue nobody is
   served: an admin of the organisation sets the callers with `bh dialer agents <email,…> --project
   <p>`. A list for one caller only takes `--caller <email>` in step 4 instead.
2. The people become contacts: `bh contacts upsert --file contacts.json`, one row per person from
   the file's columns (`firstName`, `lastName`, `email`, `title`, `linkedinUrl`, `companyDomain`,
   `country`). The answer gives each row's contact `id`; read its refusals and warnings before
   going on.
3. Their numbers: `bh phones add --file phones.json` with `{"contactId","number","kind","source"}`
   per number (`"source": "apollo"` for an Apollo export; `kind` mobile, direct, company or
   other). A number is never a contact's fact. People with no number stay off the list. A
   company's main line (switchboard, Impressum) goes on each colleague you will call through it,
   each with `"kind": "company"`; a personal number stays one person's.
4. The list: `bh calls create --name <n> --file rows.json` with `{"contactId"}` per person (a
   `reason` and a `script`, written as below, when the person you work with wants them; both can
   follow later with `bh calls briefs`). It goes to the dialer by itself and its answer's `dialer` says who went in and
   who the dialer left out (step 4 of the procedure below).

## Procedure

1. **Sample gate.** Write the script and reason for **one person per persona** first and show them
   to the person you work with as plain text, beside the strategy's base. Take edits that hold for
   everyone into the base (`bh strategy update`), and write the samples again until they approve.
   Then write the rest, each from the base.
2. Put the batch in a file, one object per person (JSON array or JSONL):
   `{"contactId","reason","script"}`, with `"phone"` too when making a list and a number other than
   the first live one should be dialled.
3. A new list: `bh calls create --name <n> --file rows.json [--note <t>]` (a person only). In a
   project linked to a dialer workspace the list goes to the dialer with the scripts and briefs,
   whatever its size: make it as big as the person asks, for callers moving to more calls a day
   above all. When the callers' past pace would not reach everyone before the list closes, the
   answer carries `backlog` (`message`, `waiting`, `perDay`, `uncalled`): tell the person in one
   sentence, and what they can do about it if they want to: keep the list open longer
   (`--open-days 30`) or take back a list nobody needs (`bh calls remove`). The dialer calls a new
   list first, so it is people already waiting who may go unheard. `bh calls add` says the same;
   `bh calls queue` (`--caller <email>` for that caller's own queue) shows the figures beforehand.
   Buying numbers for the list has a limit of its own (email-finding, section D).
   Someone who said not interested, on a call here or in legacy BH, is refused by name: drop them.
   Only when the person you work with asks for that one to be called all the same (they asked to
   reschedule), put `"callAnyway":"<why>"` on that row and run it again; never on your own, and
   never for all the refused at once. Someone who asked not to be called stays off.
   Several callers on one project share every list and its retries on the project's queue; to keep
   a list's people to one caller, add `--caller <their email>` (their own queue, made the first
   time; `bh behaviour dialer`, "A call list given to one caller"); every list given to them goes
   on that one queue, so a list to be dialled apart from their others (its own tries, its own
   pace) takes `--caller <email> --new-queue <name>`, a queue of its own with them its only agent.
   `bh calls push <list-id> --caller <email|none>` moves a list, `--queue <queue-id|name|none>`
   puts it on any queue of the project's workspace (`bh dialer queues --project <p>` lists them),
   `--new-queue <name>` on a new one for it alone, and `--attempts/--spacing/--open-days` change
   its tries in the dialer for people still open (a call-step list's are the strategy's
   `callPolicy`, a call step's own list the step's `callPolicy`, set with `bh plan step`).
   To call again people already given up (their tries spent, never reached), start the list over:
   `bh calls restart <list-id>` (by default those nobody reached; `--outcomes follow_up,…` or
   `all`); a list of call-backs on a queue that already spoke to them rings nobody until started
   over with `--call-anyway` (`bh behaviour dialer`, "Which list a queue dials first").
   A list that exists (a call-step list, one made earlier, scripts to fix):
   `bh calls briefs <list-id> --file rows.json`; `null` clears a field, a field left out stays.
   The number someone is rung on changes the same way, with `"phone"` in their row (one of their
   numbers in Home; a person only): the dialer rings it first from then on, and calls afresh on it
   someone whose tries were spent. `bh phones set --rank 1` and `bh calls push` do not do it.
   A call-back nobody should make is `bh calls call-back <call-id>... --cancel`; a caller who leaves
   hands their whole queue over with `bh dialer agents <new-caller> --queue <id|name> --project <p>`.
   All three take `--dry-run`.
4. Read the answer's `dialer`: `scripts` and `briefs` sent, `held` (the dialer had them already),
   `skipped` (people the dialer left out of the list, so there is no lead to write to; `bh calls
   show` says why per person), `pending` (not sent yet: briefs go one at a time at the dialer's
   pace, and the engine sends the rest within minutes by itself), `error` (why it stopped; sending
   the same file again sends whatever the dialer has not taken).
5. `bh calls show <list-id>` shows each person's `reason` and `script` as they stand, and each
   call's `number` (the one the dialer rang) and whether it was `transcribed` and `recorded`.
   `bh calls call <call-id>` reads one call's transcript (`Rep:` / `Prospect:` lines): write a
   recap or a follow-up from what was said, never from the outcome alone.

**When a project is to call one kind of number** (mobiles only, no switchboards, office lines only),
it is a setting of the project, never a number marked invalid: a live line marked dead is lost to
every project, and the next call step brings the same person back. Read `bh calls numbers` first
and tell the person what the choice drops (how many people it leaves callable, who on the lists now
would move or leave); on their yes, `bh setting set calls.numbers mobile|mobile-or-direct|office`.
Lists, call steps and the dialer follow within a minute, and `any` puts people back. One person
they ask for by name is called on any number of theirs with `bh waive number-kind --for
lead:<contact-id> --until none --reason "<why>"`.

One list alone of one number each is made with `bh calls create --only-list-number`: the dialer
then holds each person's listed number alone and never rings their main line. The dialer keeps a
number on one lead only: of two colleagues listed through the same main line, the second is left
off the dialer's list with `PHONE_TAKEN` until the dialer can share a line; ask reception for them
in the first one's brief meanwhile.

A strategy's call-step list (`<strategy> (call steps)`) gains people as they reach the step, each
with the step's guidance as their reason and the base, filled in, as their script. Find those
still on the base (`x.briefed_via = 'engine'` in the select above, or `x.script is null` when the
strategy had no base) and write theirs with `bh calls briefs` the day they join, before a caller
dials them: the project's task names the lists whose leads would be read a blank.
