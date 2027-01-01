---
name: copywriting
description: How to write the copy of every step of every enrolled lead's plan (email, LinkedIn invite, LinkedIn message), including referral and re-engagement copy, with bh copy queue / bh copy check / bh copy write / bh preview, and a strategy's sample emails for warm-up (bh copy sample). Use whenever a strategy has messages that need copy, after enrolling, when a lead is stuck on "no copy", when a re-engagement or referral enrollment waits for its first message, or when mailboxes must warm on a strategy's text before launch or for outreach sent through another platform.
---

# Copywriting

All copy is written in Claude Code and stored in `messages`; the engine only sends it. Copy is
written for **one named person**, every step up front at enrollment, so a person can review the
whole plan before launch. A step whose copy is missing when it falls due holds the lead (stuck).

Rights: a server agent run writes no copy and no answer (`bh copy write` refuses its token):
re-engagement and referral copy waits in `bh answers` for the own Claude of the person whose lead it
is (`writing-answers` skill); first messages for newly enrolled people are a person's session (the
engine opens a task instead). A referral or re-engagement step that another person's Claude already
wrote is refused with who wrote it and when: read theirs (`bh preview`), and replace it with
`bh copy write --replace` only when you mean to, never on a scheduled pass.

## Read first

1. `bh brief` — rules (`kind = rule` notes) and exclusions are binding on copy too.
2. `bh strategy show <id>` — the `brief` (offer, tone, avoid, proof), each persona's `angle`, and
   each step's `guidance` and `hypothesis`. Write only what these support.
3. `bh note list --kind client_feedback` — what the client liked or banned.
4. Angles already used in the project, to stay consistent:
   `bh sql "select angle, count(*) from messages where angle is not null group by angle order by 2 desc"`.

## Procedure

1. `bh copy queue <strategy-id> [--limit n] [--offset n]` (default 50, max 200 a page; `--all`
   reads every page, for a batch of more than 200 messages). Each item is one message still
   `needs_copy`, ordered by lead then step: `messageId`, `enrollmentId`, `kind` (`first`,
   `re_engagement`, `referral`), `followsEnrollmentId`, `position`, `channel`, `condition`,
   `guidance`, `hypothesis`, `newThread`, `threadOf`, `earlierThread`, `strategyBrief`, `greeting` (the strategy's own, or null for
   "Hi {first},"), the contact (`firstName`, `lastName`,
   `title`, `email`, `timezone`, `contactFacts`, `referredBy` — the referrer's name or null,
   `referredInThread` — the thread of the reply that named them), the
   company (`company`, `domain`, `companyFacts`, `signal` — why it is in the segment, null when
   there is none), `persona`, `personaAngle`, `segment`, `sender` (who writes the step),
   `signature`, `linkedinFrom` and `emailSender` (see "LinkedIn"), `earlierSteps`
   (subject and body of this lead's steps already written), and `problem` — set when a first-contact
   lead has **no signal**: nothing specific is known, so its copy makes no observation (see "Specific
   or silent"), or on an email the strategy will not send because the lead's address reads as
   catch-all: write nothing for it, and follow what the problem says. Tell the person how many leads in the batch have no signal before writing them.
2. For a `referral` or `re_engagement` item, read the earlier conversation it follows (`bh thread`;
   how to find it: [references/context-queries.md](references/context-queries.md)).
3. **Sample gate, before any bulk copy.** Write every step for **one lead per persona and
   strategy** (pick leads with a typical signal, not the richest), check them (step 6), and show
   them to the person as plain text: subject, then each step's body. Take their edits back into the
   strategy's step `guidance` (`bh plan set`), not only into the samples, and write the samples
   again from the new guidance until they approve. Once they say they approve, record it:
   `bh copy approve <strategy-id>` (see "Approved copy is locked"). Only then write the rest. At a
   few hundred messages, copy written before anyone has seen the style is copy written twice.
4. Write **one lead's whole plan as one story**: step 3 knows what steps 1 and 2 said. Follow each
   step's `guidance` and its place on the ask ladder (interest → value → goal). Where the guidance
   gives a question word for word, use it word for word.
5. Put the batch in a file, one object per message:
   `{"messageId","subject","body","angle"}` (JSON array or JSONL). `subject` is `null` for LinkedIn.
6. `bh copy check --file copy.json` (up to 2 000 messages) writes nothing and reports every problem
   per `messageId`: the engine's checks below plus the house rules it can read (dashes and curly
   quotes, burned phrases and hype, the greeting with the real first name, a first sentence starting
   with I or We, word limits per step, the question rule, the subject rules, one subject across a
   thread, British spelling to a US recipient, a link or markdown, the same text to two colleagues
   at one company at any step, as the strategy's Copy tab flags it). A link is read as one word (its
   `?` is no question), a blank line ends a sentence, a sign-off line a client asks for ("Thanks,")
   under the question is the close, and hype and spelling are not looked for inside the lead's own
   names (their company's name and domain). It exits 1 while any message has a problem; `warnings`
   (a lead with no signal, a name in another alphabet to read) are for the reviewer, not errors. Fix
   and check again until `withProblems` is 0. Never leave a lead out because the check complains:
   where the copy is right and the check wrong, `bh copy write` still writes it (it refuses less than
   the check reports), so keep the lead, tell the person and report it (`bh issue report`). When
   several agents write one strategy, check the whole batch together: colleagues are compared across
   the batch and against copy already written, in every strategy of the project. A draft for a
   candidate the strategy has not enrolled is checked without borrowing another lead's message: a
   row `{"contactId","strategyId","position","subject","body","angle"}` in the file, or `bh copy
   check --strategy <id> --contact <id> --position <n> --body-file <f> --subject <s> --angle <a>`
   for one step. It is read against the plan the strategy enrolled that contact on, else the one
   they would get (`--plan email_only` or `"plan"` names another), with their own greeting, signal
   and colleagues.
7. `bh copy write --file copy.json`, **at most 500 messages a call** (bh refuses a larger file
   before sending it; `bh copy check` takes any size, 2 000 at a time, and says when a file is over
   500). Split a larger batch by strategy, or at 500 keeping each lead's messages together. The
   batch is all or nothing: one refused message and nothing is written; the error lists every
   problem per `messageId`. Fix and send the batch again. No answer (a timeout): it may still be
   being written, so wait a few minutes, read its first message with `bh preview`, and only then
   send the same file again (written over, never doubled). A written batch answers with the house
   rules it breaks (`withProblems`, `messages`): written anyway, so fix them and write again.
   To take written copy back out (the client wants it rewritten from scratch, or it must not go as
   it is), a person runs `bh copy clear <message-id> …`: the message waits for copy again
   (`needs_copy`), and a lead whose step falls due meanwhile is held for it.
8. `bh preview <message-id>` for the first lead of each persona and each template: it shows the
   message as sent (from, to, subject with "Re:", body with signature). Read it as the recipient.
   To see how it lands in a real inbox, a person sends it to their own address: **Send test** on the
   strategy's Copy tab, or `bh copy test <message-id> --to <their address>` (never to a lead; a
   scheduled agent cannot send one).
9. Repeat until the queue is empty; `bh strategy show <id>` → `beforeLaunch` "Copy for every step".

A message is rewritable while it is `needs_copy` or `ready`; once `sending`/`sent` it is refused.
A `ready` message can also be cleared back to `needs_copy` by a person (`bh copy clear`). Neither
while the strategy's copy is approved (below).

## Approved copy is locked

Once the person approves the strategy's copy (the samples, the first leads' messages), run
`bh copy approve <strategy-id>`. From then on the engine refuses, with `copy_locked`: rewriting a
message that already has copy (`bh copy write`), `bh copy clear`, writing or removing its samples,
and changing a step's guidance, hypothesis, variants or note (`bh plan step`, `bh plan set`).
`bh strategy show` says so (`copyApproval`), and `bh copy check` names every message a write would
refuse. Copy for messages still waiting for it (`bh copy queue`: new leads, a step added) is
written as before, in the approved copy's words.

- **Change only what you are asked to change.** When the person asks to change some sentences, a
  step, a word, change exactly those and keep every other line, the openers and the questions
  included, word for word. Never "improve" what nobody asked about, before or after approval.
- **Unlock only on the person's own yes.** Rewriting approved copy needs
  `bh copy unlock <strategy-id> --why "<what changes and who asked>"`, which drops the approval.
  Ask the person first, quoting what will change; a task, a check's warning or your own idea is not
  a yes. After the change, show the person the changed lines and approve again once they agree.
- A task asking to rewrite a step (strangers file it in spam) on an approved strategy says so:
  bring it to the person, who decides whether to unlock.

## What the engine checks (`copyProblems`) — refused exactly for these

- email: body under 20 characters (trimmed) or over 2 500 — "the body is shorter than 20
  characters" / "longer than 2500"; subject missing or under 3 characters — "an email needs a
  subject"; subject over 90 — "the subject is longer than 90 characters".
- `linkedin_invite`: body 1–200 characters on a step set `"withoutNote": false` (1–300 when the lead's LinkedIn account has Premium; over that: "the note is longer than 200 characters, the most LinkedIn takes from an account without Premium"); refused outright
  on any other ("the step sends its invitation without a note"), as invitations go bare by default; `linkedin_message`: body 1–1 900 characters; either with
  a subject — "a LinkedIn message has no subject", save on a step marked `inmail` (`bh copy queue`
  shows `"inmail": true`), which goes as a Sales Navigator InMail and needs a subject of at most 200
  characters — "an InMail needs a subject" (write it like a short email subject; the body may
  open without "Thanks for connecting", as the lead is not connected); `telegram_message`: body 1–4 096 characters, no
  subject — "a Telegram message has no subject"; a LinkedIn or Telegram message with more than one
  question mark — "N questions; ask one".
- any channel: "a placeholder was left in the copy (…)", naming it, for **any words in brackets** in
  body or subject, curly, square or angle: `{when}`, `{{first_name}}`, `[Company]`, `<name>`, and
  `[see below]` too. The brackets the lead's company writes in its own name pass, and so do a link
  in angle brackets and brackets round figures alone. A batch made from a pattern is where one is
  left: read one written message in full before you send the file.
- any channel: "a dash (—, – or a spaced hyphen); write two sentences or use a comma" for an em
  or en dash, or a hyphen standing between words (`word - word`) or opening a line, in the body or
  the subject. Hyphens inside words stay. Copy a client approved with a dash cannot be written as
  it is: tell the person, propose that one change (a comma, a colon or two sentences) and write it
  on their yes, leaving the rest of their copy word for word.
- any channel: "two spaces between words: a value was left out of the copy" for two spaces or
  more between two letters in the body or the subject (a variable the template did not fill). Two
  spaces after a full stop are allowed.
- any channel: "an invisible character (a zero-width space, a soft hyphen or the like); take it
  out" for a zero-width space or joiner, a word joiner, a byte-order mark, a soft hyphen or a
  direction mark. Do not hide a domain from autolinking with one: write it as the client's name.
- any channel: "broken characters, text decoded twice (…); write them as they are" for `Ã`
  followed by a Latin-1 byte (`ClÃ­nica`), `â€` (`â€™`) or `Â` before one: a name from the data
  that was decoded twice. Write the name with its real letters (`La Clínica de La Raza`).
- `angle` is required (non-empty) on every message.

These are the floor. The house rules below are stricter; `bh copy write` does not refuse on them
(its answer lists them), save a follow-up whose subject differs from its thread's first email (it
goes under "Re: " and that subject anyway); `bh copy check` reports the ones a script can read, and the rest
(substance, specificity, one story) you hold. Full rules, lists and examples: [references/house-rules.md](references/house-rules.md),
[references/examples.md](references/examples.md).

## Rules that matter most

- **Specific or silent (never recite "About Us").** Where there is a verifiable operational signal
  or fact (a live job opening, review count/rating, clinic/store footprint, tech stack, filing or
  named expansion), one sentence is about it and could not be sent to any other company. Where
  `signal` is empty **or** merely restates the company's homepage tagline, founding year or generic
  trade ("Acme builds custom software for mid-market teams"), do **not** paraphrase their own
  "About Us" back to them — open directly on the sharp peer benchmark or role pain instead
  (Archetype A below).
- **Only what the brief supports.** No claim, number, customer or result that is not in the
  strategy brief, persona angle, client notes or the lead's facts. A role's concerns come from the
  persona angle, never from the job title.
- **No signal, say so.** A lead whose queue item has `problem` set (no signal) gets copy from the
  brief and the persona angle only, and the person hears how many such leads the batch has.
- **Two Step-1 archetypes (A/B test them on new strategies via step `variants`)**:
  1. **Archetype A — Sharp Benchmark / Pain Poke (target 35–55 words):** one crisp peer benchmark
     or operational bottleneck from the brief/persona angle + one concrete free deliverable the
     reader gets for a yes + one `<10`-word question asking for it. Use whenever `signal` is absent
     or generic, or as Variant A against Archetype B.
  2. **Archetype B — Verifiable External Signal + Free Asset (target 45–60 words):** three tight
     beats, then the question — why we write to this company (a specific operational fact from
     `signal` or `facts`; may open reason-first, "I'm writing to you because <company> <fact>"),
     what that footprint usually means for this reader (hedged: "usually", "often"), what the
     reader gets free for a yes (a concrete diagnostic or deliverable matched to that pain), then
     the question. Going straight from an observation to a bare question with no bridge or value
     was refused in onboarding.
- **Simple beats clever.** The reader gets the email in one read on a phone screen and answers
  without thinking: plain words, one idea, nothing to work out.
- **Every email ends on one short question**: under ten words, with one obvious answer (a yes, a
  date or a name). Never either/or, never two questions. **The first email offers value for a yes**:
  something concrete and free the reader gets by answering (a review of last month's no-shows, a
  list of carriers for their lanes: shapes, never another client's offer), and the question asks
  for it, e.g. "Want the no-show review for three clinics?". A question that only asks about them
  gives nothing for the reply and is refused in the first email: "Who handles scheduling across
  your clinics today?", "Does anyone compare carrier rates across your lanes?". Refused: "Is hiring
  run centrally, or does each site handle its own?". The last email makes one offer and asks "Want
  me to set it up?"; it may close with one sentence after the question ("If this is not a priority
  right now, I will stop here.").
- **Each client's copy is its own.** Step guidance is written for this client only and never
  quotes another client's approved copy or uses it as a model; neither does the copy. `bh copy
  check` flags copy that names another client of the organisation, and step guidance that does.
- **Email greets by first name on its own line** ("Hi Ada,"), the real name written in, or with
  the strategy's own greeting when it sets one (`greeting` on the strategy and on each copy queue
  item: "Hey {first},", "Hi Dr. {last},", "Guten Tag {full},", "Добрий день, {name}!" where
  `{name}` is the name as the language writes it). A person sets it with `bh strategy update <id>
  --file` and `{"greeting": "Hey {first},"}` (`null` goes back to "Hi {first},"). Copy in the lead's
  language greets in that language, whichever it is ("Dobrý deň Peter,"). People addressed by title
  (doctors, professors) are greeted by it and their surname on record: "Hi Dr. Smith,". Use a title
  only when you know it is theirs: nothing on record says so. No first name → no greeting at all
  ("Hi there" is worse). The first sentence does not start with "I" or
  "We", except the reason-first opener "I'm writing to you because ...", which is about them.
- **Short.** Aim for **40–60 words** on a first email (35–55 for Archetype A, 45–60 for Archetype
  B) and **30–55 words** on follow-ups: the shape in "Written for Outlook" below, which every email
  follows. `bh copy check` enforces hard ceilings of 120 words on the first email, 100 on a
  follow-up, and 70 on the last (after the greeting), but anything past 60 already costs inbox at
  Microsoft. Two short paragraphs and the question, one idea, one ask. Plain text, blank lines
  between paragraphs; no markdown, lists, HTML; no link.
- **American spelling for US recipients** (center, fueled, program, organize).
- **No sign-off, no signature.** The engine appends the sender's `signature` to every email; the
  body ends on its last sentence. No "Best regards". Where a client rule asks for a short sign-off
  line ("Thanks,"), it goes on the body's last line; the check reads it as the close, not as a
  sentence after the question. If `signature` is null, stop: a person sets it
  with `bh sender update <sender-id> --signature "<text>"` (ids: `bh senders`); a scheduled agent
  opens a task for one.
- **Subject**: what a colleague would type, ≤ 6 words, sentence case or lower, no "!", emoji, dash
  or "quick question". Proper names keep their capitals ("clinics across Acme Dental"). Write
  it last, from the email.
- **No dash as punctuation** (—, –, or a spaced hyphen); hyphens inside words are fine. Straight
  quotes and "..." rather than typographic ones.

## Written for Outlook

Microsoft (Outlook and Microsoft 365) is the receiving side that junks our sales copy: on its
seeds the same mailbox's neutral mail lands in the inbox while its sales copy goes to Junk.
Microsoft hosts more of our leads' domains than Google does, and a queue item does not say which
side a lead is on, so **every email is written for Outlook**; Google takes the same shape without
loss.

What Microsoft weighs is the whole message as it arrives: the body, the sender's plain-text
signature the engine appends, and the opt-out line where the engine adds one. On 2,772 sales-copy
placement notes at Microsoft 365 (30 days to 2026-12-07), Junk by shape:

| Whole message | Junk |
| --- | --- |
| a link (`http…` or `www.`) anywhere | 79–97% at every length |
| no link, body under 50 words | 22% |
| no link, body 50–80 words | 31% |
| no link, body 80+ words | 69% |
| 250–350 characters, 9–10 line breaks | 18–24% |
| 450+ characters, 11+ line breaks | 76% |

Microsoft marks a long message itself (rule `704161211799003` in `X-Forefront-Antispam-Report`
fires on nine or more line breaks, or about 350 characters), and its spam score (SCL) climbs with
length on neutral notes too. Under about 40 words gains nothing more.

**The shape** (where the copy that places best sits):

```text
Hi Kim,

One or two sentences about them: the signal, or a peer's result in numbers.

One sentence on what they get for a yes.

The question, under ten words?
```

- **Body 40–55 words**: the greeting, two short paragraphs, the question. Never a third paragraph.
- **The whole message at most 10 line breaks and about 350 characters**, signature included; past
  450 characters or 11 line breaks it is Junk three times in four. The body above is 6 line
  breaks, which leaves the blank line and a signature of three lines. A longer signature, or the
  engine's opt-out line, takes from the body: cut a sentence, not the question.
- **No link on any step**, in the body or the signature: a link alone puts four Outlook notes in
  five in Junk.
- **Follow-ups the same**, shorter: one paragraph and the question.

To check a message before it goes out, `bh preview <message-id>` shows it as sent (signature
included); count its lines. A "Rewrite step <n> of <strategy>: strangers file it in spam" task that
names Microsoft is rewritten to this shape first. One that says "held from Microsoft leads" has first
emails waiting: rewrite the waiting leads' first emails (another text, not the same with words
swapped) and each goes by itself within ten minutes.

### A short version to try

When half of a first email's notes land in spam, the engine asks for one short version and tries it on
our own seeds before the step is rewritten. No lead gets it. `bh copy versions` lists what was asked
for (`state` asked) with the text in spam; write yours with `bh copy version --file <json>`
(`[{"id","subject","body"}]`, `--dry-run` first):

- the same offer and the same reader, in 40 to 55 words: one observation, one question;
- no link, no web address, no list, no figures in a row, no "free", "guarantee" or discount;
- written as to one made-up reader (a first name, no placeholder), since no lead reads it;
- another text, not the long one with sentences cut out.

The task then says how it landed. When it passed and the person approves it, rewrite the waiting
leads' first emails from it, each for its own lead. When it failed too, change the offer or the
words, not the length.

## Follow-ups and threads

- An email step after the first goes in the latest thread opened before it (the first email's, or
  a later `newThread` step's) unless `newThread` (its own thread) or `threadOf` (the thread of that
  earlier email step, e.g. 1): the engine sends it with
  subject `Re: <that thread's first email's subject>` and threading headers. Still give every email
  a valid subject (the check requires it); use that thread's first subject so the record reads
  cleanly (`bh copy check` compares them).
- `earlierThread`: the step continues a thread opened before the plan (another platform, an
  earlier sequence). Its subject is that thread's, "Re: <the subject sent then>", exactly as sent;
  its follow-ups repeat it. Anywhere else a "Re:" on an email opening its thread is a reply to
  nothing, and `bh copy check` says so.
- A follow-up does not repeat the opening, reuse the earlier observation or restate the same point
  in other words; it moves to a different side of the brief. No "just following up", "bumping this".
- **Every step must read on its own and reference only steps sure to have gone out.** A
  conditional LinkedIn message may never go; an email may bounce and then LinkedIn continues. So an
  email never mentions LinkedIn, a LinkedIn message never relies on an email having arrived, and a
  step after a conditional one references neither. (Not checked by the engine yet, so check it
  yourself.)

## Sample emails for warm-up (no lead needed)

Every other warm-up note, and the placement tests, carry the project's copy so the seeds rescue and
answer the text we actually send. Steps written for leads count, launched or not. When there are
none — the strategy is prepared ahead and its leads are not found yet, or we only warm the mailboxes
and outreach goes out through another platform, so nobody is ever enrolled here — write the
strategy's **sample emails** instead. Nothing is launched and no lead is touched.

1. One sample per email step at least (more variants rotate better, up to 50 a strategy):
   `[{"position": 1, "subject": "…", "body": "…"}, {"position": 2, "subject": "…", "body": "…"}]`.
   `position` is the step; a later one goes out as `Re:` the first sample's subject unless
   `"newThread": true`. Write for one plausible made-up lead of the segment (a first name, their
   company's situation), exactly as a real step: same rules, same checks, no placeholders. When the
   copy lives in the other platform, take its sequence as it is sent there, a lead's tokens filled in.
2. `bh copy sample <strategy-id> --file samples.json` (all or nothing, checked as `bh copy write`);
   `--replace` swaps the strategy's earlier samples for the new set.
3. `bh copy samples <strategy-id>` lists them with how many warm-up and placement notes carried each;
   `bh copy sample-remove <strategy-id> <sample-id>` takes one out. Rewrite them when the sequence
   changes: they are not tied to the plan templates. While the strategy's copy is approved they
   are locked like the rest of it.

Samples go only to our seeds and do not count toward launch: launch still waits on every lead's own
copy. A mailbox carries its projects' copy from its fourth sending day; a network mailbox no
project has taken carries none.

## LinkedIn

- `linkedin_invite`: only on a step that asks for a note (they go bare by default). At most 300
  characters including spaces and line breaks; two short sentences; asks for nothing beyond
  connecting; no pitch; no greeting needed.
- `linkedin_message`: two to four sentences (well under the 1 900 limit); no subject, no greeting
  line unless the strategy's guidance asks for one (`bh copy check` warns on it), no signature; one ask.
- A LinkedIn step with `linkedinFrom` set goes from a colleague's profile the strategy names, not
  from the lead's sender (`emailSender`), who writes its emails: `sender` is then that colleague.
  Write it as the colleague, in their own voice, and never as if they had written the emails: no
  "following up on my email", no "as I wrote", no sender's name of the emails. It may stand alone
  (Pepper's approved LinkedIn copy never mentions the emails).

## Telegram

- `telegram_message`: goes from the sender's own Telegram to someone they already talk to. One to
  three short sentences, as the sender writes to an acquaintance: first name, no greeting block, no
  subject, no signature, no link in a first message. One question. It may point to the email in a
  few words; it never pastes the email.

## Angles

Every message carries the idea it leads with, as `<kind>:<slug>`: `pain:slow-replies`,
`proof:acme-outdoor`, `trigger:new-funding`, `signal:trustpilot-rating`, `question:priority`,
`close:last-touch`, `referral:<referrer>`, `reengage:<topic>`. Reuse existing slugs for the same
idea; reply rates are read by angle.

## Referrals and re-engagement

- **Referral** (`kind = referral`): the first message names the person who referred (`referredBy`:
  "Anna Smith suggested I write to you") and says only what that person actually said — read their
  reply with `bh thread <thread-id>`. Angle `referral:<slug>`.
- **Re-engagement** (`kind = re_engagement`, starts on the agreed day; copy due two days before):
  read the earlier conversation with `bh thread`. Open on what they said ("You asked me to come back
  after the holidays"), do not replay the old sequence, one fresh reason, one ask. It is a new thread:
  give it a subject of its own. Angle `reengage:<slug>`.
- The query to find the earlier thread: [references/context-queries.md](references/context-queries.md).

## Record

- `bh note add --kind insight` when an angle or step clearly works or fails; `--kind rule` for a new
  client copy rule (e.g. "never mention pricing"), so every writer follows it.
- `bh question add` when the brief lacks something only the client can give (a usable proof).
- `bh session end --summary "…"` — strategies and leads written, what is still `needs_copy`.

## Common mistakes

- Writing step 2 without step 1 in view; four openings instead of one story.
- A bracket like `[link]` or `[Company]`, or a `{{first_name}}` token — refused, or worse, sent.
- Signing the email with the sender's name on top of the engine's signature.
- A LinkedIn invite over 200 characters (300 from an account with Premium), or with a subject.
- An observation invented because the lead's facts were empty.
- Bulk copy before the person approved a sample; the edits then land on hundreds of messages.
- A question with "or" in it, or a second question "to be safe".
- Writing `bh copy write` straight away: run `bh copy check` on the whole batch first.
- Leaving a batch half-written at session end: stuck leads the next morning.
