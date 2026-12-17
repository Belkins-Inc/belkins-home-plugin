---
name: sender-signatures
description: Build a sender's email signature — the plain-text one and an HTML one with links, a layout and a photo — and put it on the sender, on one project or on one strategy (a client's other brand) through `bh`. Use when a signature should have clickable links or a photo, when someone hands over a signature (a screenshot, an HTML file, a description) to reproduce, when a signature shows raw URLs, or when one person writes for two brands of a client that must sign differently.
---

# Sender signatures

Every email carries its sender's signature after the body. A sender has two:

- **`signature`**: plain text. Always set. Every sequence step goes out as plain text: the body,
  then this signature after a blank line, never HTML and never a picture (`bh behaviour
  email-sending`). A sender with only the HTML one has that sent as its text.
- **`signatureHtml`**: optional. Only an answer in a thread uses it: the engine sends the answer as
  text **and** HTML (multipart/alternative), the text part exactly the body plus `signature`, the
  HTML part the body laid out as a mail client lays out what a person types, with `signatureHtml`
  after it. A mail client shows the HTML one.

An agency sender put on a project signs there with the project's own signature (it names the
client); each of the two falls back to the sender's own when the project leaves it empty.

A strategy can carry its own signature for each of its senders, which wins over both: a client
with two brands that must never be combined (83bar and Antidote) has one person write for both,
each strategy is one brand, and each strategy's mail signs with its brand. The order is the
strategy's, then the project's, then the sender's own, the text and the HTML each on its own.
Use it for a brand, not for a mailbox: a mailbox sends for every strategy of its sender.

Setting either is a person's decision: `bh` refuses it on a scheduled agent's token. Work in a
person's session, show them the result, set it when they agree.

## 1. Gather what goes in

From the screenshot, file or description: name, title, company, the link(s) with their text
("Book a meeting with me." → the calendar URL), phone numbers, email, a tagline, a photo. Ask for
what is missing rather than inventing it — a wrong phone number goes to every lead.

A postal address and an opt-out line are not required: put them in only when the client asks.
Do not ask for them, and do not hold a signature or a strategy back for them — which laws apply
(CAN-SPAM, GDPR, PECR) is the client's call, not ours.

Keep it short: one or two links (a calendar, a site), no link shorteners, no tracking parameters,
no social icon rows. Every link and picture is weighed by spam filters on a cold first touch; the
calendar link goes in the HTML signature only (section 3).

## 2. The photo (only when asked for)

A picture goes only in the HTML signature, so only on answers in a thread, never on a step. It is
sent inside the message (never from a server: Outlook blocks remote pictures, and one host in every
client's mail is a fingerprint). It must be small.

```sh
# 2× the size it shows at: a photo shown 100 px wide is saved 200 px wide, JPEG.
sips -Z 200 -s format jpeg -s formatOptions 80 photo.png --out photo-200.jpg   # macOS
magick photo.png -resize 200x200 -quality 80 photo-200.jpg                    # ImageMagick
bh sender image <sender-id> photo-200.jpg        # PNG, JPEG or GIF, 100 KB at most
```

It answers `{"id", "src": "cid:<id>"}` — the `src` goes into the HTML as it is. `bh sender images
<id>` lists what a sender has; `bh sender image-remove <id> <image-id>` removes one no signature
shows.

The same headshot is the sender's **profile photo**, the face a mail client shows beside their name
on every email, steps included. Set it whenever a sender has a headshot; the engine puts it on each
of their mailboxes in our tenants within minutes:

```sh
bh sender photo <sender-id> --image <image-id>   # a picture they already have (JPEG or PNG)
bh sender photo <sender-id> headshot-400.jpg     # or a square headshot, 400 px, 100 KB at most
bh sender photo <sender-id>                      # where each mailbox stands: shown, waiting, refused, outside
```

`outside` is a mailbox connected from the client's own account: the client sets its photo there.

## 3. Write the HTML

What every mail client renders the same way — as a person's own signature would be:

- **Tables** for layout (`cellpadding="0" cellspacing="0" border="0"`), no divs positioned by CSS.
- **Inline styles only** (`style="…"`), no `<style>` block. Web-safe fonts: Arial, Helvetica,
  Verdana, Georgia. 13–14 px text.
- A picture: `<img src="cid:<id>" width="100" alt="<name>" style="display:block;border:0">` — the
  `width` attribute, because Outlook ignores CSS sizes.
- Links: `<a href="https://…" style="color:#1a0dab">text</a>`; phone as `tel:`, email as `mailto:`.
- The engine refuses scripts, event handlers, forms, iframes, web fonts, and any picture or
  background loaded from an address — it says what and where.

A photo on the left, the details on the right:

```html
<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,sans-serif;font-size:13px;color:#222">
  <tr>
    <td style="padding-right:12px;vertical-align:top">
      <img src="cid:<image-id>" width="100" alt="<Name>" style="display:block;border:0">
    </td>
    <td style="vertical-align:top;line-height:18px">
      <b style="color:#1f3c88;font-size:14px"><Name></b><br>
      <Title><br>
      <a href="<calendar-url>" style="color:#1a0dab">Book a meeting with me.</a><br><br>
      <Tagline><br><br>
      <b>P:</b> <a href="tel:<+phone>" style="color:#1a0dab"><phone></a><br>
      <b>E:</b> <a href="mailto:<email>" style="color:#1a0dab"><email></a>
    </td>
  </tr>
</table>
```

And its plain text, the same details in order, without the booking link:

```text
<Name>
<Title>
<website> · <phone>
```

The plain text goes on every sequence step, so it never carries a booking link: we do not hand a
cold lead a link to book themselves (inbox-triage offers two or three times and books the one the
lead picks), and a bare URL on a first touch is weighed by spam filters. The booking link lives in
the HTML one, which only answers in a thread carry. The website and phone stay as plain text.

Three lines at most, and the website as a bare domain (`acme.com`), never `https://` or `www.`:
Microsoft counts the signature in a message's length and junks four messages in five that carry
a link (copywriting skill, "Written for Outlook"). An address block or a tagline costs the body
the lines it takes.

## 4. Set it

```sh
# the sender's own (a project's sender, or an agency sender's fallback)
bh sender update <sender-id> --signature "$(cat signature.txt)" --signature-html-file signature.html
# an agency sender's, on this project only
bh sender share <sender-id> --signature "$(cat signature.txt)" --signature-html-file signature.html
# how they sign on one strategy only (a client's other brand); empty clears it again
bh sender update <sender-id> --strategy <strategy-id> --signature "$(cat signature.txt)" --signature-html-file signature.html
# a new sender: the HTML may show a photo only once it is uploaded, so add, upload, then update
```

The sender must already be one of the strategy's (`bh strategy show` lists each with the
signature it has there). Naming the strategy's senders again keeps it; taking the sender off the
strategy loses it.

An empty `--signature-html-file` clears the HTML one: the sender goes back to plain text.

## 5. Check it as the lead will see it

```sh
bh sender signature <sender-id> --out signature-preview.html && open signature-preview.html
bh sender signature <sender-id> --strategy <strategy-id>   # how they sign on that strategy
bh preview <message-id>        # a written step as it goes out: plain text, the signature as text
```

Show the person the preview before any strategy sends with it. The web app shows it on the
project's Senders screen too.
