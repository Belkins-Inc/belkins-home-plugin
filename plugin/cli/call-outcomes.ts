// What a call's outcome means, as `bh` reads it: a copy of what it needs of the table in
// packages/contracts/src/call-outcomes.ts. bh is published as this folder alone and may import nothing
// outside it (.github/scripts/build-plugin-repo.sh); test/call-outcomes.test.ts holds the two equal.

/** `positive`: a call that found interest, or booked a meeting. */
export const POSITIVE_CALLS = ['INTERESTED', 'MEETING_BOOKED']
