---
name: linkedin-profile
description: Write the headline, industry, About, skills and current job's description of a managed LinkedIn account BH made, best before its ID check — you write them yourself in the account's person's own voice (references/writing.md), show them to the person you work with and keep them only on their yes (`bh linkedin profile`). Use when someone asks to write, fill, fix or check a managed account's LinkedIn profile, or when an account's next step is "Fill the profile".
---

# LinkedIn profile

A LinkedIn account BH makes for a person in the sending network gets its profile best before
LinkedIn's ID check: after the check that person is locked out of BH, so the words go in first. The
step is optional, though, and never holds the ID check back: an account verified without it goes on
to its next steps, and its profile can still be written and typed at any time after. BH can suggest
them itself (the account's page, `bh linkedin profile <id> suggest`), but when you are asked, **you
write them yourself** and the person you work with decides. Nothing is kept, and nothing reaches
LinkedIn, before they say yes.

## The steps

1. **Read what BH knows**: `bh linkedin profile <id>`. It gives the person's name, job title,
   company, its site and city (`from`), the `facts` an admin wrote about them, the words it has now
   (`headline`, `industry`, `about`, `skills`, `jobDescription`), any words in them that read as AI
   (`stiff`), and
   whether the step is `done`. The account's id comes from `bh linkedin accounts <org>`.
2. **Get the facts right.** A true profile needs a few true things about the person: how long they
   have done this work, where they live, something they like. If `facts` is empty or thin, ask the
   person you work with for two or three. Never make a fact up: a shorter profile is better than an
   invented one. LinkedIn bans invented identities, and a profile that does not match its person is
   a risk to the account. Read the company's own site too (`from.site`): what the company does is a
   fact you may use, and without it the words guess how the company works. BH's own suggestion
   reads it the same way.
3. **Write them all yourself**, by [references/writing.md](references/writing.md): the headline,
   the industry (one of LinkedIn's, the company's), the About, five skills and the description of
   their current job (the one at `from.company`, its title `from.title`), in the account's person's
   own voice, like the guide's examples of a person rather than a model. Read the About back as
   the person: any sentence that could sit unchanged in a stranger's profile at another company
   gets made specific or cut. Check it against the guide's list of what reads as AI, and that none
   of the words it lists is in it.
4. **Show them and ask.** Put the five in your message exactly as LinkedIn will show them, and ask
   one question: keep these for the account? Change what the person asks, then show the whole
   thing again and ask again. Their yes is for these exact words; any change needs a new yes.
5. **Keep them, only after the yes**, in one call (the About keeps its paragraphs in the JSON):

   ```sh
   bh linkedin profile <id> --file - <<'EOF'
   {"headline": "…", "industry": "…", "about": "…\n\n…", "skills": ["…", "…"], "jobDescription": "…", "facts": "…"}
   EOF
   ```

6. **Type them into LinkedIn, on a second yes.** BH types them in the account's own remote
   browser, as a person types, each part on its own form, and marks the step done once all went in.
   It needs that browser open and signed in to LinkedIn, past LinkedIn's welcome steps: the person
   opens it on the account's page (Fill profile in browser). Ask whether BH should type them now;
   on their yes, `bh linkedin profile <id> fill`. It answers as the typing starts; an About takes a
   few minutes. The industry is picked on LinkedIn's Edit intro only where it has none yet. With a
   job description kept, the job at the person's company gets it on its Edit role, with the job
   title, Full-time, Remote and the profile's city where it has none, Notify network off; its
   company and dates are never changed, and a job of the past never touched. Read how
   it went in `bh linkedin history <id>` ("Profile headline typed and saved", or where LinkedIn's
   form was not found), and say it in a line. A part it could not type is the person's to type in
   the browser, then step 7.
7. **When the person wrote the profile themself** in BH's browser and says so:
   `bh linkedin profile <id> done` (with their yes). `done --undo` opens the step again.

## Never

- Never keep, suggest over, type, or mark done a profile without the yes of the person you work with.
- Never change the name: the ID check compares it with the ID, and it was set at sign-up.
- Never use Unipile, or any way but BH's own browser, to change a profile: Unipile's writes on young
  accounts lined up with their blocks.
