---
name: email-finding
description: Finding and verifying email addresses and phone numbers — Apollo first, then FullEnrich while its prepaid credits last, then BetterContact async enrichment, verification with Bouncer while its credits last and QuickEmailVerification (QEV) after, catch-all and unknown handling (LinkedIn instead of email; Scrubby is off), the email_status values, and replacing an address after a hard bounce with up to three checked guesses. Use when contacts need addresses, when an address's status is in doubt, or when a "Replace the bounced address" task is open.
---

# Finding and verifying addresses

Provider mechanics: [apollo](../providers/references/apollo.md),
[bettercontact](../providers/references/bettercontact.md),
[fullenrich](../providers/references/fullenrich.md) (before BetterContact while its credits last),
[bouncer](../providers/references/bouncer.md) (the verifier while its credits last),
[quickemailverification](../providers/references/quickemailverification.md) (once they are out),
[scrubby](../providers/references/scrubby.md) (off for now).

**Email goes only to an address a verifier called valid**, or to a catch-all one when the
strategy's policy is `send`. **Verify with Bouncer while it has credits** (100,000 bought on
2026-12-16); once it answers `402` (out of credits, nothing charged) verify with
QuickEmailVerification (QEV) — the engine does the same by itself: `bh address check` and its own
check of an unchecked address before an email ask Bouncer while it has credits and QEV after, and
the check Bouncer refused is asked of QEV at once. `bh limits` shows Bouncer's balance. Scrubby is off for now, so nothing settles an
`unknown` or a catch-all later: `unknown`, `invalid` and unchecked addresses go by LinkedIn, and the
engine chooses that by itself at `bh enroll`. **Nothing is sent to an address nobody checked.** Every bounce costs the sending domain's
reputation, and strategy health opens a task at 3% hard bounces.

## `contacts.email_status`

| Status | Means | The engine at enrollment |
| --- | --- | --- |
| `valid` | Bouncer `deliverable`, or QEV `valid` on a domain that does not accept all mail | email steps go |
| `catch_all` | the domain accepts every address (Bouncer `risky` with `domain.acceptAll: "yes"`, QEV `valid` with `accept_all: "true"`, or `valid` while a made-up address at the domain is valid too: the answer's `bh_notice` says so); this mailbox is unconfirmed | the strategy's `catch_all_policy`: `hold` (held when there is no LinkedIn), `linkedin_only`, or `send` |
| `unknown` | the check could not settle (greylisting, timeout, a low score) | no email; LinkedIn only if there is a profile |
| `invalid` | Bouncer `undeliverable`, QEV `invalid` | no email; LinkedIn only if there is a profile |
| none | never checked | no email; LinkedIn only if there is a profile — check it first (`bh address check`) |
| `bounced` | set by the engine after a `no_such_user` bounce | no email; a replacement task is opened |

## Read first

```sh
bh brief                                  # open tasks (bounce replacements), rules
bh address collect                        # settle Scrubby checks submitted before it was switched off (free)
bh strategy show <strategy-id>            # catch_all_policy, personas
bh dnc check <domain|address>…            # or --file <csv>: which of them do-not-contact blocks
```

Do not buy an address for a contact at a DNC domain, or for one already `rejected` in the strategy:
run the batch's company domains through `bh dnc check` first and drop what it names. Run the
addresses you found through `bh dnc check` too before writing them: an address on a parent group's
or another employer's domain passes a check of the company's own domain.

## A. Addresses for new contacts

1. **Who needs one**: contacts for the strategy with no address and no earlier attempt:

   ```sh
   bh sql "select k.id, k.first_name, k.last_name, k.linkedin_url, c.domain, c.name
           from strategy_contacts x join contacts k on k.id = x.contact_id
           left join companies c on c.id = k.company_id
           where x.strategy_id = '<strategy>' and x.status = 'candidate'
             and k.email is null and not (k.facts ? 'email_search')
             and not exists (select 1 from contact_searches s
                              where s.contact_id = k.id and s.kind = 'email')" --limit 100
   ```

   (Contacts just found and not yet in `strategy_contacts`: select them by `company_id` or
   `created_at` instead.) `contact_searches` is the engine's own stamp: every Apollo `match` /
   `bulk_match` and every FullEnrich and BetterContact batch marks the contacts it named — by LinkedIn profile or address,
   so upsert contacts before the call — with the provider, the kind (`email`, `phone`), when, and the
   outcome (`found`, `not_found`, `pending` until the batch or the phones come back, `unknown` for a
   call stamped after its answer was cleared). A session needs no fact of its own to skip them;
   `facts.email_search` still records why a contact was held out without a call.
2. **Hold out incomplete names from the providers that need them.** FullEnrich, BetterContact and a pattern guess
   build an address from the last name. A contact whose last name is missing or a single letter
   (with or without a period) — LinkedIn initials like "Karen A", "Grant R.", "Ben L" — is not
   submitted to them: several of 15 misses in a batch of 128 were these. **Apollo still takes them**:
   `bulk_match` finds a person by `linkedin_url` whatever the last name (one project, 2026-11-11: 92
   held-out people, 84 matched, 71 with an address, 57 at the company's domain, 34 deliverable, for
   $0.54). So a contact with a LinkedIn URL goes to step 4 first; when Apollo's match returns a full
   `last_name` that starts with the held initial, write it on the contact (`lastName` in the upsert)
   so BetterContact can use it next. **A two-letter last name is a real surname and goes in**: Wu, Li, Ng, Qu,
   Xu, Ha, La and the like are common in Chinese, Korean and Vietnamese names (BetterContact found
   addresses for 6 of 7 such people held back on one project). Record a contact held from
   BetterContact (no profile, or Apollo found no full name) so the query above skips it,
   `"facts":{"email_search":{"value":"name_incomplete","source":"linkedin","note":"last name \"A\" on LinkedIn, 2026-09-24"}}`,
   then either find the full name first (the profile, the company's team page) and submit it in a
   later batch, or work that person through LinkedIn only.
3. **Read what was already paid for.** A `people/match` the people step made (to find who a person
   is) already holds Apollo's candidate address, free to read:

   ```sh
   bh sql "select c.contact_id, c.response->'person'->>'email' as email,
                  c.response->'person'->>'linkedin_url' as linkedin_url, c.at
           from provider_calls c
           where c.project_id = @project and c.provider = 'apollo' and c.endpoint = '/people/match'
             and c.status_code = 200 and c.response->'person'->>'email' is not null
             and c.at > now() - interval '30 days'" --limit 500
   ```

   Match rows to your contacts by `contact_id` or the LinkedIn URL and take those candidates straight
   to the verifier (step 5). On one project stored answers covered 205 of 333 people for nothing.
4. **Ask Apollo** for the rest (`people/bulk_match`, 10 a call, $0.0075 per person matched;
   apollo.md): LinkedIn URL, `first_name`, `last_name`, domain, company name. Keep the contact id
   beside each `details[]` entry — `matches[]` comes back in the same order. **The engine guesses
   first**: for each person asked with a full name and the domain it tries the addresses the
   domain's likeliest patterns write (up to three, each checked with QuickEmailVerification) and answers with the
   first valid one, `source: "pattern"`, before Apollo is paid; at a domain that accepts all mail
   it guesses nothing (apollo.md). Always send both names: a guess needs them. Write such an
   address with `"source":"pattern"` in step 8.
   **Do not check it again in step 5**: QuickEmailVerification already called it valid and that check
   is on record, so write it with `emailStatus: "valid"`. The same goes for a match with
   `source: "legacy_bh"`. A Bouncer check of either would be paid for on top.
5. **Verify every address Apollo itself gave**, one call each, tied to the contact. **With Bouncer while it has
   credits**: `bh call bouncer GET "/email/verify?email=<urlencoded>&timeout=20" --contact <id>`
   ($0.0056; up to 10 calls at once, bouncer.md). Map the answer: `deliverable` → `valid`;
   `undeliverable` → `invalid`; `risky` with `domain.acceptAll: "yes"` → `catch_all`; any other
   `risky` or `unknown` → `unknown`. **Once Bouncer answers `402`** (its credits are out; nothing
   charged), verify the rest, that address included, with QEV:
   `bh call quickemailverification GET "/v1/verify?email=<urlencoded>" --contact <id>` ($0.0007, an
   `unknown` free; up to 10 calls at once, quickemailverification.md). Map QEV's answer: `valid` with
   `accept_all: "false"` → `valid`, **unless the answer's `bh_notice` says it is catch-all**; `valid`
   with `accept_all: "true"` → `catch_all`; `invalid` → `invalid`; `unknown` → `unknown`. At some
   domains that accept all mail QEV says `valid` with `accept_all: "false"` for any address (larue,
   2026-12-07), so with `--contact` the engine also asks about a made-up address at the domain
   (one call a domain, reused for 30 days): valid too, `bh_notice` in the answer (and a `#` line on
   stderr) says the address is catch-all, not valid, while `result` still reads `valid`. **A script
   that reads only `result` marks catch-alls valid** (64 of 130 in one batch, BH issue 2014): read
   `bh_notice` too, or run `bh address check` for each, whose `status` already counts it (`risky`).
   Never call a verifier without `--contact` to settle an address: that answer is its alone. When the address is the one the contact already holds, the
   engine writes that status to `contacts.email_status` itself (as `bh address check <contact-id>
   --address <a> --reason new_contact` does). An Apollo candidate is not on the contact yet, so
   nothing is written for it: **only `valid` settles the contact** — write the address with
   `emailStatus: "valid"` (`"source":"apollo"`, step 8). Everyone else — no match, no email,
   catch-all, unknown, invalid — goes on to FullEnrich (step 6); do not write Apollo's address for them.
   An `unknown` with `reason: "temporarily_blocked"` is a greylisting server: asked again 30 to 60
   minutes later with `--again`, most settle (about 60% did in our test) — do that before paying
   FullEnrich or BetterContact for the person.
   **Valid is not enough when the address is at another organisation** (section A2): a verifier says only
   that the mailbox exists, and Apollo often answers with a person's address at a new or second
   employer.
6. **Submit the rest to FullEnrich first, then BetterContact.** FullEnrich holds prepaid credits
   (4,010 on 2026-12-10, switched on again to spend them), and while they last the engine refuses a
   BetterContact search for a contact FullEnrich was not asked about for the same thing
   (`409 fullenrich_first`, naming the `rows`, and the rows whose FullEnrich batch is still
   `running`: collect it first). So: submit them to FullEnrich
   (`bh call fullenrich POST /contact/enrich/bulk`, ≤ 100 a batch, `enrich_fields:
   ["contact.emails"]`, `custom.contact` = the contact id, LinkedIn URL, both names, domain and
   company name; [fullenrich](../providers/references/fullenrich.md)), save the `enrichment_id` in a
   todo note as below, collect it once `status` is `FINISHED`, verify what it found as in
   step 5 and write it with `"source":"fullenrich"` (step 8). Only those FullEnrich did not settle
   (nothing found, or an address the verifier does not call valid) go on to BetterContact. Once FullEnrich's
   credits are spent (`bh providers`: its `creditsLeft` near 0) the engine lets BetterContact take
   everyone again by itself, and this step is BetterContact's alone.
   **BetterContact** — only people Apollo was asked about: the engine refuses an
   address search (FullEnrich's too) for anyone with a LinkedIn profile and no Apollo search stamped
   (`409 apollo_first`, naming the rows; ask Apollo for those first). **Apollo out of credits is no
   reason to come here**: while Apollo's lead credits cannot cover them (`bh providers`: Apollo's
   `creditsLeft` near 0, a bulk_match refused `credits_short`) the engine refuses every row Apollo
   was never asked about, with or without a profile, address or phone (`409 apollo_out`). Wait for
   the top-up and tell a platform admin; meanwhile send here only people Apollo was already asked
   about. **Apollo pausing the account is the same wait**: a `422`
   `PROSPECTING_PAUSED_FOR_PAYMENT` from Apollo (a payment failed; nothing charged, no search
   recorded) shows as `paused` on Apollo in `bh providers`, the alerts channel is told, and
   BetterContact and FullEnrich answer `409 apollo_out` for everyone Apollo was never asked about
   until Apollo answers again. Ask Apollo again later (a match refused this way is free, and its
   first answer ends the pause); do not loop on it
   (≤ 100 per batch; `custom_fields.contact` = the contact id;
   LinkedIn URL, name, domain, company name — the engine stamps each row's contact by its
   `linkedin_url`, so send it whenever the contact has one). One account serves every project: the engine refuses a
   batch that could take more credits than it has left after the batches still running
   (`409 credits_short`) — send a smaller batch, collect the running ones first, or ask a platform
   admin to top up. Keep the request id: write it down with
   `bh note add --kind todo --title "Collect BetterContact batch <id>" --body "<strategy>, <n> contacts"`
   so another session can collect it, and supersede the note once collected.
7. **Collect once**, when `status` is `terminated` (minutes, sometimes twenty). Match rows by the
   echoed `custom_fields` entry named `contact`, and verify every address it found as in
   step 5. BetterContact's catch-all and unknown addresses are written with that status (section B).
8. **Write** with the contact's existing key, so the upsert updates it instead of creating a second
   contact — always include the `linkedinUrl` the contact already has:

   ```json
   {"linkedinUrl":"https://www.linkedin.com/in/anna-berg","email":"anna.berg@acme.com","emailStatus":"valid",
    "facts":{"email_search":{"value":"found","source":"apollo","note":"qev valid 2026-12-03"},
             "mx":{"value":"aspmx.l.google.com","source":"quickemailverification"}}}
   ```

   `source` is where the address came from (`apollo`, `bettercontact`, `fullenrich`, `pattern`
   for a guess the engine checked, `legacy_bh`).
   **`emailStatus` `valid` or `catch_all` is kept only for an address with a check on record**
   (step 5's verifier call, `bh address check`, in any project of the organisation). Without one the
   engine saves the address unchecked and the row's answer warns: a provider's "verified" or a
   list's own status column is no check (a quarter of such addresses were catch-all, and they
   bounced). Check it — `bh address check <contact-id> --address <a> --reason new_contact` — and
   the verdict becomes its status; nothing needs saving again.
   A `valid` at a domain the organisation knows to accept all mail is saved `catch_all`, and the
   row's answer warns why: leave it so, and do not send the row again as `valid`.
   Store `invalid` addresses too (with `emailStatus: "invalid"`) so nobody buys them again.
   The engine matches the URL by the profile it names (http or https, `www.`, a trailing slash or a
   query do not make another contact). A row whose address belongs to nobody but whose profile
   belongs to a contact with another live address is saved as a **new** contact without the
   profile, and its answer carries a warning: two people on one profile is a provider's error —
   find out which one the profile is before enrolling either.
   The contact keeps its company even when the address is on another domain (a group domain like
   `global.ntt` for a contact at `services.global.ntt`). A `companyDomain` other than the
   contact's company does not move them either: the row is warned. Add `"moveCompany": true` only
   when you know they changed companies; the answer then says `companyChanged`. Someone who left
   for another employer: `bh contacts depart <id> --reason "<what shows it>"`, and they are never
   enrolled again. One person held by two contacts (one profile, or the same name at the
   company under two profiles): `bh contacts duplicates`, then a person decides and runs `bh
   contacts merge <keep-id> <drop-id>`; when both are live, `--stop <lead-id>` names the lead the
   merge stops (the answer without it suggests one). Two people of one name (two profiles, two
   valid addresses) are never merged: `bh contacts namesakes <id> <other-id> --note "<how you
   know>"` takes the pair off the list, and enroll starts both.
   A row whose address already belongs to a contact who is someone else — another name, another
   profile — is `refused` in the answer and nothing of it is saved: a provider gave two people one
   address, and saving it would turn the contact (and the copy written to greet them) into the
   other person (#233). The contact stays as it was; this person's address is still to find. Only
   when it is the same person corrected (a misspelt name) send the row again with `"samePerson": true`.
9. **Not found** by any of them →
   `"facts":{"email_search":{"value":"not_found","source":"apollo,fullenrich,bettercontact","note":"2026-12-10"}}`.
   There is no further try. The contact goes LinkedIn-only.

**Both FullEnrich and BetterContact out of credits** (`bh providers`: `creditsLeft` 0 on both, a
submit refused `credits_short`): the waterfall ends at Apollo for every project until a platform
admin tops one of them up (the alerts channel says so daily; `bh limits` shows both). Do not send
the batch again in a loop or in smaller pieces: nothing gets through. Meanwhile:

- Enroll the people Apollo settled; those it did not go by LinkedIn when the strategy has LinkedIn
  steps (the engine chooses that at `bh enroll`). An email-only strategy needs more people Apollo
  can find, not a wait on these.
- **Do not write `not_found`** (step 9) for them: nobody asked FullEnrich or BetterContact, so it
  is not true, and a person marked so is never looked for again.
- Leave a `todo` note naming the strategy and how many wait, so the session after the top-up
  finds them. The query in step 1 does not: it skips anyone with any address search stamped,
  Apollo's included. After a top-up, select them instead with:

  ```sh
  bh sql "select k.id, k.first_name, k.last_name, k.linkedin_url, c.domain, c.name
          from strategy_contacts x join contacts k on k.id = x.contact_id
          left join companies c on c.id = k.company_id
          where x.strategy_id = '<strategy>' and x.status = 'candidate' and k.email is null
            and exists (select 1 from contact_searches a where a.contact_id = k.id
                         and a.kind = 'email' and a.provider = 'apollo')
            and not exists (select 1 from contact_searches s where s.contact_id = k.id
                         and s.kind = 'email' and s.provider in ('fullenrich', 'bettercontact'))" --limit 100
  ```

  and go on from step 6.

## A2. An address at another organisation's domain

Before writing an address as `valid`, compare its domain with the company's domain. It belongs to
the company when it is the company's domain, a subdomain of it, or a domain the company's domain is
a subdomain of (`global.ntt` for `services.global.ntt`) — or a domain recorded as the same
organisation in the company's `related_domains` fact (a parent group, a sister brand, a former
domain). Anything else — a bank's, a university's, a city council's, another company's address for
a person at a consumer brand — is not the contact's work address:

1. Do not write it as the contact's address. Look for one at the company's own domain: the next
   provider in the waterfall, and the verifier must call it valid.
2. Found none → no email for this contact: it goes LinkedIn-only (or nowhere without a profile).
   Record why, so nobody buys it again and someone checks where the person works now:
   `"facts":{"email_search":{"value":"other_domain","source":"apollo","note":"lena@bank.example, not at the company, 2026-11-09"},"employer_check":{"value":"needed","source":"email-finding"}}`.
   Put the address in the note: the engine's employer check reads its domain, and while only a
   name ties the person's LinkedIn position to the company (no page, no website) it holds their
   leads rather than confirming them there (#1180: "President at SOG" was a cannabis grower's, not
   the knife maker's).
3. The domain really is the same organisation (you checked: the company's site, its LinkedIn page,
   a group page) → record it on the company first, then write the address:
   `bh companies upsert` with `{"domain":"<company>","facts":{"related_domains":{"value":["<group domain>"],"source":"web","note":"parent group, <url>"}}}`.

**The company columns come from whichever provider returned them.** An employer whose only site
is a link shortener, a social profile or nothing is not a reason to leave the contact without a
company: save the company by its LinkedIn page (`bh companies upsert` with `linkedinUrl` and no
`domain`, with the name, industry, country, region and headcount the provider gave) and place the
contact on it with `companyLinkedinUrl`. Apollo's organisation enrichment needs a domain; for a
company kept by its LinkedIn page, enrich it with Generect's company by LinkedIn URL
([generect](../providers/references/generect.md), "A company by LinkedIn URL"). No email is guessed
for such a company: it has no domain to guess at.

An address at a platform — a link shortener, a link-in-bio page, a social network, a jobs portal, a
scheduling tool, a site builder's host (bit.ly, linktr.ee, linkedin.com, calendly.com, wixsite.com)
— is nobody's own mailbox, whatever a verifier says: a provider guessed it from a company saved at the
wrong domain. Do not write it; correct the company's domain first (`bh companies domain <id>
<domain>`) and search again. The engine refuses to check one (`bh address check` answers
`not_their_mailbox`), plans no email to it and skips an email due to it. An address at free mail
(gmail.com, outlook.com) may be the person's own; it is outside the company like any other.

The engine saves such an address anyway and says so: each row of the `bh contacts upsert` answer
whose address is not at its company carries a `warnings` entry. Read the warnings; a warned row you
did not mean is a contact to fix now (`bh behaviour contacts`).

Before the first step of any lead, and before an email to such an address, the engine itself reads
the contact's LinkedIn profile and checks they still work at the company: one shown elsewhere is
marked departed and their leads stop; one it cannot confirm (no profile) is held, stuck as "Not
confirmed to work at the company" (`bh behaviour enrollment-and-plans`). So a contact without a
LinkedIn profile needs one (given one, it is checked again at the engine's next pass, or at once
with `bh contacts employer <id>`), or a person's `bh contacts employer <id> --confirm --note <how>`. The
company's `related_domains` count there too: a parent group's or a new name's site recorded on the
company reads a profile at it as current, and a check that reads a departed contact as current
takes back the departure an earlier check set. The check's note ends with what it read: Generect's
copy of the profile (up to two weeks old, so someone who left last week can still read as current)
or LinkedIn itself, and the day. A `current` answer is what the person last wrote on their profile,
not proof: whoever left and never updated it reads current too, a live read included (32 of 40 known
leavers did on 2026-12-22, `bh behaviour enrollment-and-plans`). Where it matters (a post one person
holds, a large deal), search the web for them (`bh call firecrawl POST /search`, about $0.002) and
mark whoever it shows gone (`bh contacts depart`). A person's `--confirm` stands for 90 days: a read
answers it without reading over it (`--live` shows LinkedIn beside it). When it must be today's page (a refill of people who change jobs
at the year's end, a reply that hints they moved), `bh contacts employer <id> --live` reads
LinkedIn itself ($0.03 a person against $0.0045: for the few whose answer must be today's).

When the check says the profile is under another person's name (`wrongProfile`), no LinkedIn step
goes to it and `--confirm` alone is refused (`profile_of_another`): where they work and whose profile
it is are two questions. Look at both names first, as most of these are one person under a short
name or another surname; then a person says which it is, with `--note <how they know>`:
`--confirm --same-person` (theirs), `--linkedin <their profile>` (somebody else's: their own takes
its place, on the same contact) or `--confirm --clear-linkedin` (somebody else's and no other found:
it comes off and emails alone go; not for a contact with no address). Never save the right profile
as a new row for a contact with no address: it makes a second contact. A namesake's profile found
any other way comes off with `--unconfirm --clear-linkedin --note <why>`
(`bh behaviour enrollment-and-plans`).

Why Apollo goes first and a verifier decides (measured 2026-10-07, with Bouncer, against what our
sends delivered and bounced): Apollo agreed with 99 of 127 addresses BetterContact had found and we
had delivered to, at a seventh of the price — but its own `verified` covered 8 addresses that had
bounced `no_such_user`, and its catch-all patterns are plausible guesses verification cannot refuse.
So an Apollo address is taken only on the verifier's `valid`, and a catch-all one goes to
BetterContact instead.

Why Bouncer first again (2026-12-16): a person bought it 100,000 credits, and it tells a confident
address on a domain that accepts all mail from a doubtful one, which QEV does not (below): fewer
addresses end up catch-all. QEV takes over by itself once they are spent.

Why QEV (2026-12-03 to 12-16): Bouncer ran out of credits, and QEV holds about four million prepaid ones.
Against our own sends, QEV's `invalid` caught a fifth of the dead mailboxes Bouncer had called
deliverable and called none of 800 live mailboxes invalid. Unlike Bouncer it does not tell a
confident address on a domain that accepts all mail from a doubtful one: it calls them all `valid`
with `accept_all: "true"`, and the engine reads them `catch_all`. So more addresses are catch-all
than under Bouncer — about a third of what Bouncer called deliverable sat on such domains.

Never take an address from Generect or a web page as found. Never write `email_not_unlocked@…`.
Never write a guessed pattern as an address without a check.

## B. Catch-all and unknown

Scrubby is off for now (the engine refuses its paid calls), so neither is settled by a deep check.

- `unknown`: the engine does not email it; the contact goes LinkedIn-only when it has a profile and
  is skipped otherwise. Nothing to do — do not hold it for a check that will not come.
- `catch_all`: the strategy's `catch_all_policy` decides at `bh enroll` — `linkedin_only` and `hold`
  send by LinkedIn when there is a profile; `hold` without one keeps the contact held. `send` emails
  it: that is a person's choice for the strategy, not yours. On 2026-12-03 every strategy of the
  agency organisations (Belkins, PPA, Revit, Rightmark, Folderly, Dylan's own) that was on `hold`
  was set to `send`, to measure over a week how catch-all sends bounce against valid ones; Dylan's
  customers' strategies were left alone, and a new strategy still starts on `hold`. Measured on
  first emails of 14–22 December: 3.8% to catch-all addresses came back, 0.2% to valid ones. So a
  mailbox starts only a few such leads a day (two, or a tenth of its day; `bh behaviour --search
  "catch-all addresses"`), and a strategy with many of them needs more mailboxes or more days. The
  mailbox guard pauses a mailbox at 3% hard bounces over 7 days (30 sends or more).
- Checks submitted before Scrubby was switched off still come back: `bh address collect`, then
  `bh address checks <contact-id>`; a `valid` → upsert the contact with `emailStatus: "valid"`.
  A verifier's verdict on the contact's own address — `bh address check`, or `bh call
  quickemailverification … --contact <id>` asking about the address the contact holds — updates
  `contacts.email_status` by itself (`valid`, `invalid`, `catch_all` when the domain accepts all
  mail, `unknown`); a verdict on any other address does not. What a check said is in
  `bh address checks <contact-id>`; `email_verified_at` is only the day of the latest one, whatever it
  said, so never read it as "valid". A `valid` check for a contact with no address sets it as its
  address. A better address for a contact that has one: check it, then
  `bh address replace <contact-id> --address <a>` — an upsert of the profile with the new address is
  refused, so the person is never saved twice.
  At a catch-all domain no check confirms a guess (`not_confirmed`). When the person you work with
  knows the address — two providers gave the same one and a colleague spelled it on a call — and
  tells you to use it, they confirm it themselves: `bh address replace <contact-id> --address <a>
  --confirmed-by-person --note "<how they know it>"`, from their own session, never a scheduled
  agent's token and never on your own judgement. It stands as `catch_all`: a one-off email
  (`bh reply draft --contact`) goes to it; the strategy's `catch_all_policy` still decides its steps.

**Two spellings on a catch-all domain is not an address.** When two sources give one person two
addresses at the same domain — our waterfall against the client's list, BetterContact against
Apollo — and the domain is catch-all, verification accepts both and one of them goes nowhere.
Seen on five of thirteen people found by both sides: `asmith@` against
`anna.smith@acme.com`, `rjones@` against `robert.jones@northwind.com`, and three more like them.
Never pick one. Keep the contact off email — upsert it with `emailStatus: "unknown"` and both
spellings in `facts.email_search.note` — so it goes LinkedIn-only; ask the person there if the
address matters.

Held contacts to revisit:
`bh sql "select contact_id, reason, updated_at from strategy_contacts where strategy_id = '<id>' and status = 'held'"`.

## C. After a hard bounce — a scheduled agent may do this

The engine marks the contact `bounced`, ends its email steps (LinkedIn steps go on) and opens a
task **"Replace the bounced address <address>"**.

**A step goes to one lead twice at most** (#1407): its first send and one second chance — a soft
bounce's retry or a replacement's re-send, not both. So no task opens when the bounced send was
already the step's second, or when three addresses were already guessed for the contact: the
engine lets email go by itself (skip reason "the address bounced, and … : email to this lead is let
go"), and the lead goes on by LinkedIn if its plan has LinkedIn steps, else stops with
`no_channel_left`. Never work around it: no `bh lead restart` or new enrollment to send the step a
third time.

1. Find them. A scheduled run's prompt names its tasks, each with its contact, its lead and the
   bounced address — at most 15 a run, the oldest first: work exactly those, every one, and leave
   the other bounce tasks for the next run (a task handed to a run counts as tried for a week,
   worked or not). In your own session: `bh task list`, then
   `bh sql "select k.id, k.first_name, k.last_name, k.email, c.domain from contacts k left join companies c on c.id = k.company_id where k.email_status = 'bounced' and k.project_id = @project"`
   and `bh address checks <contact-id>` (guesses already made count toward the three).
2. **Guess up to three addresses** — three distinct addresses per contact, across providers; the
   engine refuses a fourth. Base them on evidence, most likely first:
   - the pattern of **valid** addresses at the same domain
     (`bh sql "select email from contacts where email like '%@<domain>' and email_status = 'valid'"`);
   - otherwise the common patterns: `first.last`, `first`, `flast`, `firstlast`, `first_last`,
     `firstl`, `f.last`;
   - never the address that bounced; a changed domain (the company rebranded, the person moved) is a
     different question — check the company first.
3. **Check each**: `bh address check <contact-id> --address <guess> --reason bounce_replacement`
   (Bouncer while it has credits, QEV after: the engine picks; instant). `valid` → go to
   4. `risky` means the domain is catch-all: a verifier there calls every guess valid or risky, so it confirms none,
   and with Scrubby off nothing can — treat it as not confirmed. A valid verdict at a domain where a
   verified address bounced NoSuchUser in the last 180 days is kept `risky` too, whichever verifier
   gave it.
4. **Replace**: `bh address replace <contact-id> --address <confirmed>`. It refuses an address with no
   `valid` check, unless a word that is no guess gives it as this contact's — their own note giving
   it as their new address (a reply from the address they have that says it changed and writes the
   new one under their name; at Gmail or another free mail service too, where the engine holds no
   lead by itself and the move is yours to make), their own call (the transcript or the caller's note, spelled aloud
   too), or their company's own message writing it from the domain it is at (a colleague's
   auto-reply "please contact Jane Roe jane.roe@acme.com"), with the contact's name before the @:
   that confirms it with no check, at a catch-all domain too, and the answer needs nothing paid. An
   address a message gives as somebody else's ("Jane has left, please write to Ann Lee at ann@acme.com")
   is refused with `someone_elses`, valid or not: Jane keeps her address, and Ann becomes a contact of
   her own with `bh refer`. With the address taken, the engine updates the contact, re-sends the bounced step to the new address,
   restores the remaining email steps (reopening the lead if the bounce had ended it) and closes the
   task. If the step already went twice (a full mailbox retried, then bounced again), nothing is
   re-sent: the contact takes the address, the task closes, and the answer's `notResent` says why.
5. **No guess confirmed** after three: let the email channel go —
   `bh task close <task-id> --status cancelled --note "three guesses checked, none valid"`. The lead
   continues on LinkedIn if it has a plan there. With nothing else in its plan it stops
   `no_channel_left`; if the contact has a LinkedIn profile never invited, the engine lists the
   lead for a person in the project's task "… leads stopped after a bounce could be invited on
   LinkedIn", with the `bh enroll` into a LinkedIn strategy. Enrolling is a person's: a scheduled
   agent leaves it.

A scheduled agent can call only the verifiers (Bouncer and QEV; Scrubby is off), so it replaces by
guessing and checking; a new BetterContact search is a person's session.

## D. Phone numbers (when a person wants phones)

**Whose phones.** A number is bought for someone a caller will dial, never for a whole sourcing
batch: of the 18,900 people Apollo found numbers for in November, a fifth were ever dialled — the
rest were in email-only strategies, never enrolled, or waited on lists until the dialer gave them up
(`DEADLINE`). So find phones only for:

- **the people of a call list you are about to make**, and no more of them than the callers will
  reach: `bh calls queue` answers `phones.room`, how many people numbers may still be bought for
  across the project's lists, counting the numbers bought in two weeks for nobody on a list
  (`phones.unlisted`: list those people first); a `bulk_match` with `reveal_phone_number` past it
  is refused (`call_queue_full`, `details.room`). Room 0 → no phones are bought: say so to the
  person, who decides whether to wait, take back a list or buy them anyway
  (`bh call … --allow-backlog`). This limit is for buying only: a call list of people who have
  numbers is made whatever its size (call-scripts, step 3);
- **leads of a strategy whose plan has a `call` step**, enrolled, before they reach it (a lead with
  no number has the step skipped). A strategy that only emails needs no phones.

Not for people who are not enrolled or about to be (no deliverable address, a company judged out)
and not "in case": a number bought for a list that is never made is paid for nothing.

1. **Apollo first**: a `bulk_match` of those people alone, by the `linkedin_url` they were saved
   with, with `"reveal_phone_number": true` — never on the sourcing match that finds a batch's
   addresses. The emails come at once, the phones later (seconds once, ten minutes or more since 2026-11-10; apollo.md) to the
   engine, **which puts them on the contacts itself** (by the LinkedIn profile you asked with,
   however it is spelled or percent-encoded, else the address) and puts a number on the Do Not Call registry
   on do-not-contact. Check with `bh phones <contact-id>`. **Only contacts**: upsert the people
   first; a call that asks phones for anyone who is no contact (by Apollo id, by name alone) is
   refused before it is paid (`not_contacts`, apollo.md). So is one for people nobody will call
   (`no_calling` in a project that does not call, `call_queue_full` past the callers' `room`;
   apollo.md). It costs 1 credit per person matched, also for someone matched before for their
   address, plus 5 per person a number is found for: quote $0.045 a person (10 people: at most $0.45).
   The 5 are booked when the number comes: until then `bh spend` counts the most they will cost under
   `pending`. People of the list saved without an address need only this request: it brings the address
   too, so do not match them for it first.
2. **FullEnrich, then BetterContact, for whom Apollo found none**: FullEnrich with
   `enrich_fields: ["contact.phones"]` (ten credits, about $0.55, a number found) while its credits
   last — the engine refuses BetterContact's phone search for a contact FullEnrich was not asked for
   a phone (`409 fullenrich_first`) — then BetterContact (`enrich_phone_number: true`, about $0.50 a
   number) for whom FullEnrich found none. While Apollo's lead credits are out, or Apollo has paused
   the account, the engine refuses
   a phone search for anyone Apollo was never asked for a phone (`409 apollo_out`): wait for the
   top-up.
3. **Write** a number that did not come from Apollo with `bh phones add` (`contactId`, `number` with
   its country code, `kind` mobile|direct|company|other, `source`, `confidence`, `dnc`). Each goes
   after the contact's numbers already there, so the first found is dialled first; `bh phones set
   <phone-id> --rank 1` reorders. A number is never a fact: `facts.phone` is refused.
4. **Do Not Call**: a provider saying a number is on a registry → `"dnc": true` on the row; the
   number goes on do-not-contact and no call list takes it.
5. **Misses are recorded by the engine**: each contact's `contact_searches` row of kind `phone` reads
   `pending` until Apollo's delivery comes, then `found` or `not_found`; a BetterContact batch's
   rows settle when it is collected. Do not count an empty `deliveries` as a miss while
   `bh call apollo GET /webhook_result/<request_id_str>` (free) is still pending — Apollo is still
   working. Who still needs a phone:
   `bh sql "select c.id from contacts c where c.project_id = @project and not exists (select 1 from contact_searches s where s.contact_id = c.id and s.kind = 'phone' and s.outcome <> 'unknown')"`.

## Before you stop

- Collect every submitted batch, or leave its request id in a `todo` note.
- `bh session end --summary`: addresses found / valid / catch-all / unknown / invalid, what was
  spent, which went LinkedIn-only for want of a valid address, which bounce tasks are closed or
  waiting.

## Common mistakes

- Upserting an address without the contact's LinkedIn URL — a second contact is created.
- Writing the first deliverable address without comparing its domain with the company's (A2).
- Buying addresses for a company saved at a platform's domain (bit.ly, linktr.ee, gmail.com): every
  address found there is a guess at the platform, not the person's (A2).
- Ignoring `warnings` in the upsert answer: a profile that stayed with another contact, or an
  address at another organisation's domain.
- Holding an `unknown` or catch-all contact for a deep check — Scrubby is off; it goes by LinkedIn.
- Paying BetterContact to search a contact whose last name is an initial (one letter; two letters is
  a surname) — Apollo by LinkedIn URL is fine.
- Choosing between two spellings on a catch-all domain because both "verified".
- Reading a check's `risky` as invalid (it is catch-all, or a valid doubted at its domain) or
  Scrubby's `Risky` as valid.
- Reading QEV's `valid` with `accept_all: "true"`, or Bouncer's `risky`, as valid: it is catch-all (or unknown). So is a `valid` whose
  `bh_notice` says a made-up address at its domain was valid too.
- Running more than 5 QEV calls at once: it refuses a burst with 429. The engine retries a few
  times; if a 429 still reaches you, wait 10 seconds and send it again.
- Paying `--again` for an address the organisation checked within 30 days: `bh address check`
  takes that earlier verdict as this contact's by itself, for free (`reusedCall` in its answer).
  `--again` pays for a fresh check — only when something changed.
- Submitting a BetterContact batch again because it is `on hold`: it runs by itself after a top-up,
  and a second submit pays twice.
- Buying phones nobody asked for: only when a person wants phones, and from Apollo first (section D).
- Writing an Apollo address that the verifier called catch-all, unknown or invalid — that contact goes to
  BetterContact.
