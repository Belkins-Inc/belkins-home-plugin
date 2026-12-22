# FullEnrich

**On, before BetterContact, while its prepaid credits last** (switched on again 2026-12-10 with
4,010 credits left; off from 2026-10-09). The order for an address or a phone is Apollo, then
FullEnrich, then BetterContact for what FullEnrich did not settle. While FullEnrich has credits the
engine refuses a BetterContact search for a contact FullEnrich was not asked about for the same
thing (`409 fullenrich_first`, naming the `rows`, and the `running` rows whose FullEnrich batch is
not collected yet); once they are spent it lets BetterContact take everyone again by itself. Like
BetterContact, a FullEnrich address search for a profile Apollo was never asked about is refused
`409 apollo_first`.

Waterfall enrichment for emails and phones. Base `https://app.fullenrich.com/api/v1`; the engine
sends the key as `Authorization: Bearer …`. Asynchronous: submit, then poll.

## Submit (free)

```sh
bh call fullenrich POST /contact/enrich/bulk --strategy <strategy-id> --body-file /tmp/<slug>-fe-batch1.json
```

```json
{
  "name": "acme-support-leaders-emails-1",
  "datas": [
    {
      "firstname": "Anna",
      "lastname": "Berg",
      "domain": "acme.com",
      "company_name": "Acme",
      "linkedin_url": "https://www.linkedin.com/in/anna-berg",
      "enrich_fields": ["contact.emails"],
      "custom": { "contact": "<contact-id>" }
    }
  ]
}
```

- 1 to 100 contacts in `datas`; the engine refuses another shape with `400 body_refused`.
- `enrich_fields`: `["contact.emails"]` for addresses, `["contact.phones"]` for numbers (only for
  people a caller will dial, email-finding section D). Do not ask for both by default.
- `custom.contact` = the contact id, always: the engine stamps each contact searched by it (or by
  `linkedin_url`), and that stamp is what lets BetterContact take the contact afterwards.
- Answer: `{ "enrichment_id": "<id>" }`. Save it at once in a todo note
  (`bh note add --kind todo --title "Collect FullEnrich batch <id>" --body "<strategy>, <n> contacts"`);
  a resubmitted batch is billed again (`bh call show <call-id>` prints the answer again if the id
  was lost).
- The engine refuses a batch that could take more credits than the account has left after the
  batches still running (`409 credits_short`, a credit an address, ten a phone): send a smaller one.
- Guarded against repeats (same body within 30 days → 409).

## Collect (charged in credits, $0.055 each; booked from the answer's `cost.credits`)

```sh
bh call fullenrich GET /contact/enrich/bulk/<enrichment_id>
```

- Ready **only when `status` is `"FINISHED"`** (`IN_PROGRESS` before); otherwise wait and poll
  again later. `CREDITS_INSUFFICIENT`: the account ran out; never submit it again.
- Rows at `datas[]`; each has `custom.contact` and `contact`:
  - emails: `contact.most_probable_email` (with `contact.most_probable_email_status`) and
    `contact.emails[]` (each `{email, status}`: `DELIVERABLE`, `HIGH_PROBABILITY`, `CATCH_ALL`,
    `INVALID`);
  - phones: `contact.most_probable_phone` and `contact.phones[].number`.
- A credit per address found (catch-all included), ten per phone; nothing for a miss, and nothing
  for a contact FullEnrich already enriched in the last three months.
- The answer's `cost.credits` is the batch's total so far; the engine books what it adds to the
  earlier polls of the same batch, so `bh call` prints `N credits`. A finished batch polled again
  books 0 credits — still, collect it once. Collected `FINISHED`, each contact it named is stamped
  `found` or `not_found` in `contact_searches`.
- The balance: `bh call fullenrich GET /account/credits` (free) — then `bh providers` shows it.

## After collecting

An address from FullEnrich is unverified like any other, whatever FullEnrich's own status says:
verify with QuickEmailVerification (email-finding, step 5) and write it with
`"source":"fullenrich"`. Whom it found nothing for, or whose address QEV does not call valid, goes
on to BetterContact. A phone number goes in with
`bh phones add <contact-id> --number +1… --source fullenrich` (email-finding, section D) — never
into `facts`.

## Errors

402 (balance), 429, 5xx — wait and retry. Other 4xx — the request is wrong.
