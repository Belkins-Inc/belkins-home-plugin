// What a reply's class means, as `bh` reads it: a copy of what it needs of the table in
// packages/contracts/src/reply-classes.ts. bh is published as this folder alone and may import nothing
// outside it (.github/scripts/build-plugin-repo.sh); test/reply-classes.test.ts holds the two equal.

export const CLASSES = [
  'interested',
  'meeting',
  'question',
  'not_now',
  'referral',
  'not_interested',
  'unsubscribe',
  'wrong_person',
  'acknowledgement',
  'out_of_office',
  'other',
]

/** `positive`: what `enrollment_outcomes` counts. */
export const POSITIVE = ['interested', 'meeting', 'question', 'referral']

/** `wantsToTalk`: urgent in `bh answers`. */
export const WANTS_TO_TALK = ['interested', 'meeting', 'question']

/** `saysYes`: the engine opens an urgent task. */
export const SAYS_YES = ['interested', 'meeting']

/** `answer: 'none'`: the engine answers nothing. */
export const NO_ANSWER = ['not_interested', 'unsubscribe', 'acknowledgement', 'out_of_office']
