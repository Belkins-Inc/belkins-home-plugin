---
name: linkedin-comments
description: Your own Claude writes the warm-up words of the managed LinkedIn accounts — one short, fitting comment under a post in each account's feed, as many a day as the account is set to (`bh linkedin warmup`), and a neutral answer to people who wrote to the account and are not its leads (`bh linkedin chats`, three a day) — on a schedule in the Claude desktop app. The engine likes posts and accepts invitations by itself but never writes a comment or an answer. Use when the scheduled task fires, when asked to comment or answer messages for an account, and to set the schedule up on a new computer.
---

# LinkedIn comments

A managed LinkedIn account warms by itself: the engine likes a few posts a day and accepts the
invitations people send it. A comment is words in a person's name, so the engine never writes one;
you do, from the account's own feed, and the engine posts it on the account's own IP and keeps it in
the account's history.

## Set up the schedule (once per computer)

An organisation admin's computer (the feed and the comment are an admin's acts). In the Claude
desktop app, a scheduled task runs this skill every hour while the app is open; a run outside an
account's working hours (9:00 to 18:00 where its IP stands) leaves it for the next. Create it with
the scheduled-tasks tool (`create_scheduled_task`), or in the app's Scheduled tab:

- `taskId`: `belkins-linkedin-comments`; title: `Belkins LinkedIn comments`;
- `cronExpression`: `17 * * * 1-5` (a minute past the hour nobody else picks, working days);
- the working directory: the person's Belkins Home workspace (`~/work/belkins-home`, whose
  `.claude/settings.json` allows `Bash(bh *)`), so the run asks for no permission;
- `prompt`: `Use the belkins-home:linkedin-comments skill: comment for every account that has
  comments left today, and answer the people waiting for an answer. End with one line: who
  commented on what and who answered whom.`

## A pass

1. `bh linkedin accounts <org>` (`belkins` for the agency's network): the accounts whose `warmup`
   has `commentsADay` above 0 and whose `status` is `active`. None → end with "Nothing to comment".
2. For each, `bh linkedin feed <id>`. `commentsLeft` 0 or `open` false → next account (`quietUntil` set: a
   profile in its first two weeks, which comments on nothing until then). It spends two
   of the account's LinkedIn requests, so look once a pass, not again to compare.
3. Pick one post from `posts`, the one this person could answer best — something in their line of
   work (`bh linkedin show <id>` names them; their title is on `bh agency senders <org>`) that you
   understood and have a real thought on. Pass over: politics, religion, health, tragedy, layoffs
   and job hunting, celebrations of someone's personal news, anything you would need to guess at,
   posts in a language you would write badly, and a post by one of the agency's clients or by a
   company you know it writes to. Nothing fits → write nothing today for that account.
4. Write the comment in the post's language, as that person would under it:
   - one or two sentences, 15 to 300 characters, one paragraph;
   - about this post: pick up one point it makes and add a fact, an angle or a short question of
     your own — never "Great post", "Thanks for sharing", "So true" or a summary of the post;
   - plain words, no emoji or one at most, no hashtags, mentions, links or domains;
   - never what the account's company sells, a call to talk, or a pitch of any kind.
5. `bh linkedin comment <id> --post <postId> --text "<comment>" --url "<url>" --author "<author>"`.
   A refusal says why; fix the text when it is the text, else leave the account for the next pass.
   Never comment twice in one pass, and never retry a comment LinkedIn refused for its limit (the
   account rests by itself).

End with one line per account: the author and the first words of what was said, or why nothing was.

## Answering people who wrote to the account

The engine answers only leads, through the inbox. Anyone else who writes to a managed account (a
networker asking what it works on, a new connection saying hello) waits for you: a profile that
never answers reads as a script. Only managed accounts (on an IP of ours: the ones `bh linkedin
accounts <org>` lists as `managed`); an account its owner connected is never answered for.

1. For each active managed account, `bh linkedin chats <id>`. `answersLeft` 0, `open` false or
   `quietUntil` set → next account. One look a pass: it spends a few of the account's requests.
2. For each chat in `chats`, read the whole conversation (`messages`, oldest first; `them` is the
   other person) and who they are (`with`, `headline`). Answer what they actually asked or said:
   their question gets a short, true-enough answer in the account person's line of work, said
   plainly; a greeting gets a greeting and, at most, one light question back.
3. Keep it neutral: one to three short sentences in their language, friendly and unhurried, no
   emoji or one at most. Never a pitch, a price, what the account's company sells, a call or
   meeting, a link, an email address or a phone number; never agree to a deal, a job, an investment
   or anything that commits the person; never share personal details beyond what the profile shows.
   When they pitch something, thank them and say it is not a fit right now. A message that is plain
   spam, a scam, crypto or a request for money, or anything you would need to guess at → write
   nothing; leave the chat.
4. `bh linkedin answer <id> --chat <chatId> --text "<answer>"`. A refusal says why; fix the text
   when it is the text, else leave the chat for the next pass. One answer a chat a pass, never two
   in a row in the same chat.

End with one line per account: whom it answered and the first words, or why nobody.
