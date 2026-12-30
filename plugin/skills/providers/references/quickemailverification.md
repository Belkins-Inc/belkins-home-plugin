# QuickEmailVerification

Real-time address verification: **the verifier once Bouncer's credits are out** (Bouncer verifies
first from 2026-12-16, on 100,000 credits: bouncer.md; QEV decided alone from 2026-12-03 to 12-16),
on QEV's prepaid credits (about four million on 2026-12-03), and at any time the verifier of what the
engine checks inside another call (an Apollo match's guesses, the made-up address at a domain). Base
`https://api.quickemailverification.com`; the engine adds the key as the `apikey` query parameter
(never put one in the path yourself: it is replaced). **A scheduled agent may call it.**

Price: one credit per address, $0.0007 (the list price of the 5M pack, $3,500; read 2026-12-03).
An `unknown` takes no credit and is booked at $0.
Bouncer was $0.0056. The account (Belkins' Premium plan) holds persistent credits bought ahead. The
balance comes back in the `X-QEV-Remaining-Credits` header only, which `bh call` does not show.

`bh address check <contact-id> --address <a> [--reason …]` checks with Bouncer while it has
credits and with QEV after (the engine picks; `--provider quickemailverification` names QEV). Dylan's
customers' checks are always QEV's. In `address_checks`
a `valid` at a domain that accepts all mail is kept `risky`, and the contact gets `catch_all`, as
Bouncer's risky catch-all was.

## Verify one address

```sh
bh call quickemailverification GET "/v1/verify?email=anna.berg%40acme.com" --contact <contact-id>
```

```json
{ "result": "invalid", "reason": "rejected_email", "accept_all": "false", "role": "false",
  "disposable": "false", "free": "false", "email": "anna.berg@acme.com", "domain": "acme.com",
  "mx_record": "aspmx.l.google.com", "mx_domain": "google.com", "safe_to_send": "false",
  "did_you_mean": "", "success": "true", "message": "" }
```

Every value is a string (`"true"`, not `true`).

| `result` | `accept_all` | `email_status` the contact keeps |
| --- | --- | --- |
| `valid` | `"false"` | `valid`, unless a made-up address at the domain is valid too: then `catch_all` (below) |
| `valid` | `"true"` | `catch_all` — QEV answers `valid` for every address at a domain that accepts all mail |
| `invalid` | — | `invalid` (`rejected_email`, `invalid_domain`, `no_mx_record`, `invalid_email`, `exceeded_storage`) |
| `unknown` | — | `unknown` (`temporarily_blocked` = greylisted, `timeout`, `no_connect`, `unavailable_smtp`, `unexpected_error`) |

**QEV does not always flag a domain that accepts all mail** (BH issue 1385: at larue's a made-up
address came back `valid`, `accept_all: "false"`, `safe_to_send: "true"`, where BetterContact said
catch-all). So before a `valid` is kept — `bh address check`, a call with `--contact`, a legacy
address answered in place of Apollo — the engine asks QEV about a made-up address at the same domain
(`zq-<12 hex>-nobody@<domain>`, the same one each time, so one paid call a domain, read again for 30
days). Valid too: the address is catch-all, the check `risky`, and the answer carries `bh_notice`
saying so (also on stderr). QEV's own `result` still reads `valid` there: never take it alone.
Refused: it is valid. Unknown: QEV's word stands. A call without `--contact` is not probed; it
carries the notice only where the domain was asked about before.

A call with `--contact` on the contact's own address sets its `email_status`, and the
organisation's own bounces outweigh the verdict: an address that bounced NoSuchUser stays `bounced`,
and a `valid` at a domain where a verified-valid address (QEV's or Bouncer's) bounced NoSuchUser in
the last 180 days reads `catch_all`.

## What it is good for (measured 2026-12-03)

Against our own sends (addresses Bouncer had called `deliverable`, checked again with QEV):

| Set | Addresses | QEV `invalid` | QEV `valid` at an accept-all domain | QEV `unknown` |
| --- | --- | --- | --- | --- |
| bounced NoSuchUser after Bouncer's deliverable | 127 | 25 (20%) | 26 | 0 |
| replied (a real mailbox) | 397 | 0 | 141 | 12 |
| sent, no bounce, 14+ days | 400 | 0 | 96 | 6 |

- Its **`invalid` is trustworthy**: none of 800 mailboxes that took mail was called invalid, and it
  caught a fifth of the dead mailboxes Bouncer passed.
- Its **accept-all flag is broad**: it marks about a third of mailboxes that replied. Unlike
  Bouncer, it does not tell a confident address on such a domain from a doubtful one (Bouncer said
  `deliverable` or `risky`); QEV calls them all `valid` with `accept_all: "true"`, and the engine
  reads them `catch_all`. So more addresses are catch-all than under Bouncer: about a third of what
  Bouncer called deliverable sat on such domains. The strategy's `catch_all_policy` decides whether
  they are emailed (email-finding, section B).
- Neither tool catches most dead mailboxes on Google Workspace and Microsoft 365: they accept every
  address when asked and refuse the mail itself. The organisation's own bounces catch those.

## Slow answers and its rate limit

- **It does not always answer at once.** Most answers take about a second, but one that has to ask
  a slow mail server takes longer: an address at a domain with no mail server (no MX record) comes
  back `invalid` (`no_mx_record`) after 15 to 16 seconds, one at a slow server `unknown` after 20
  to 40. The engine gives a call up at 45 seconds: `504 provider_timeout`, nothing charged — ask
  that address again some minutes later. QEV also stalls on a few calls in a hundred, in bursts,
  and answers those at once when asked again: `bh address check` waits 20 seconds, then asks once
  more for the whole 45 by itself before it answers 504, so a 504 from it means wait minutes, not
  seconds. A greylisting
  server makes the first answer `unknown` with `reason: temporarily_blocked` (free); asked again 30
  to 60 minutes later (`--again`), about 60% settle to a verdict. Do not ask again sooner: it
  answers the same.
- **It limits the calls in flight, not the calls a second**: fifteen at once go through, the
  sixteenth is refused with `429` and an empty body. The engine sends at most 14 at once for
  everyone together and holds the rest in turn (about eight answers a second), and retries a 429 a
  few times with a pause, so you seldom see one. Run **up to 10 calls in parallel**: more only wait
  in the engine's queue. A 429 that reaches you: wait 10 seconds and send it again; it is not
  charged.
- `402`: no credits left — nothing was checked; tell a person. `401`: the key is wrong or was
  regenerated in the dashboard.

## Test answers (free)

```sh
bh call quickemailverification GET "/v1/verify/sandbox?email=valid%40example.com"
```

The sandbox answers fixed results by the address's local part (`valid@`, `invalid@`,
`accept-all@`, `temporarily-blocked@`, `timeout@` …), for checking a script without spending.

## Lists

QEV's list API (`POST /v1/bulk-verify`) takes a CSV upload, which `bh call` cannot send (JSON only).
For up to a few thousand addresses, call `/v1/verify` one at a time within the rate limit.
