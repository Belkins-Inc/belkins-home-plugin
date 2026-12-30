# External calendars

An external calendar is a client's booking page Home has no integration with: a Calendly link, a
HubSpot meetings page, a Google booking page. The engine keeps only the link, whose it is (the
sender), how long a meeting on it lasts and its time zone. It reads nothing from the page and books
nothing there. **You** read its free times and book it, in a browser, and record each booking in
Home against that calendar so the goal, the reports and the colleague pause count it.

`bh calendars` shows one as `provider: external`, with `bookingUrl`, `name` (Calendly, HubSpot…),
`sender` and `meetingMinutes`. `bh slots` never lists its times: they are on its page.

## Adding one (a person)

`bh calendar add-external --url <booking link> --sender <id> [--minutes <n>] [--name <t>]
[--timezone <iana>]`. The link is the one a lead would open, for the sender who takes the meetings;
`--minutes` is the length the page books (30 when left out). Open it once in the browser first:
it must be a page that books with a name and an email, not a form that waits for someone to
confirm. Fix a setting later with `bh calendar update <id> [--minutes] [--name] [--sender]`; take
it out with `bh calendar archive <id>`.

## Reading free times

Only a session with a browser can: a person's Claude Code with the app's browser or Claude in
Chrome. A server agent cannot (below).

1. Open `bookingUrl`. If the page lets you choose the time zone, choose the lead's
   (`contacts.timezone`, else the company's, else where the company sits); otherwise note the zone
   the page shows and convert.
2. Read the next working days' free times. Choose two or three that suit what the lead asked, in
   their working hours.
3. Offer them as answers.md, Meetings says: the lead's own clock in the body, no zone label, no link.
   `bh slots offer` does not apply (it holds only the slots `bh slots` lists, and a page's never
   are): put the times, in the page's zone and in UTC, and the calendar's name in the draft's
   `--note`. Nothing holds them for this lead, so they are read again before booking.

## Booking

When the lead plainly confirms one of the offered times:

1. Open the page again and find that time. Gone: offer again, never another time on your own.
2. Choose it and fill in the lead as the invitee: the name and the address from `bh thread` (the
   lead's own, never ours). Add a guest only where the project's rules say to. Answer a required
   question only with a fact from the thread or the brief; one you cannot answer goes to a person.
3. The final "Schedule" / "Confirm" is the booking: the page sends the lead the invitation. Say in
   chat what you are about to book (the lead, the time in their zone, the page) and press it only
   when the person said yes, or already asked you to book this lead at this time.
4. A CAPTCHA, a payment or a sign-in on the page: stop, and leave the booking to the person with
   what you found.
5. Record it at once, at the instant the page confirmed:
   `bh meeting record --thread <thread id> --calendar <calendar id> --at <iso, UTC>`. The calendar
   gives the meeting its name, length and sender (`--minutes` / `--sender` only when the page
   differed). Add `--contact <id|address>` for whom you booked it: when a colleague of the lead wrote
   last in the thread, a record without it is refused (`who_attends`) until you say who attends, the
   colleague or the lead they set the time for. The meeting then shows in `bh meetings` with the calendar and its `bookingUrl`, and the
   lead's colleagues pause as for any meeting.
6. Draft the confirmation: one line that the invite was sent and the time, as the lead reads it
   ("Great, I just sent over the invite for 1 pm. See you Monday!").

A meeting the lead booked on the page by themselves (a booking notice arrives in the thread) is
recorded the same way, step 5.

## Moving and cancelling

Home cannot change the booking: it is moved or cancelled on the page (the salesperson's own account,
or the reschedule / cancel link of the booking), usually by a person. Then, and only then, in Home:
`bh meeting move <id> --at <iso> [--join-url <the new time's link>]` (a person; Home tells the lead
nothing) or `bh meeting cancel <id> [--reason <t>]` (the lead hears it from the page, not from us).
A move leaves the old link behind: give the new one with `--join-url`, or later with
`bh meeting update <id> --join-url <url>` once the new invitation or confirmation has it; until
then the reminders say the time alone. The same goes for a meeting the lead invited us to and then
moved.
`bh meeting retry` does not apply: nothing of ours holds the event.

Home cannot see such a booking either: a decline, a move or a cancellation made there never
reaches it. The day before, the person who recorded the meeting gets a task, "Check that … meetings
booked outside Home are still on": look at each on the page's calendar (the invitation, its guests
and their answers), move or cancel the ones that changed, then close the task. Where the invitation
went out from one of our mailboxes' own calendar, or a mailbox of ours is a guest of it, tie it:
`bh meeting update <id> --invite <the invitation's UID>`. Home then follows its answers, moves and
cancellation, and the meeting leaves the task.

## The server agent

A server run writes no answer and has no browser: a reply that needs times or a booking is answered
by the person's own Claude on its pass (`writing-answers` skill, `bh answers`), which runs this file
from "Reading free times" or "Booking". When that Claude has no browser either, it opens an urgent
task for the person who launched the strategy: `bh task open --title "Offer times to <lead> from
<calendar name>" --assignee <email> --priority urgent --done-when "times are offered, or the
meeting is booked" --body "<thread id>, <bookingUrl>, the lead's zone, what they asked"`; once they
confirmed a time, the title is "Book <lead> at <time> on <calendar name>" and the body names the
time in UTC.

The person's session then runs this file from "Reading free times" or "Booking".
