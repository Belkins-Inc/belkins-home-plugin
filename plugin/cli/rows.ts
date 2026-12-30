import { BhError } from './client.ts'
import { readRows } from './input.ts'

// The rows a write over many leads (or steps of their plans, or leads of the dialer) is given: ids as words, or a `--file`
// of them, read one way for every such command.

/** What a command's ids name: the key a row holds one under, and how the question for them reads. */
const NAMES = {
  enrollmentId: { which: 'Which leads?', one: 'lead' },
  messageId: { which: 'Which steps?', one: 'step' },
  threadId: { which: 'Which conversations?', one: 'conversation' },
  leadId: { which: 'Which leads of the dialer?', one: 'lead' },
  callId: { which: 'Which calls?', one: 'call' },
  domain: { which: 'Which seed organisations, by their domains?', one: 'seed organisation' },
}

/**
 * What bh's own answers put on a lead or a step: `bh leads`, `bh lead show`, a dialer lead of
 * `bh dialer differences`. They describe the row, so a page piped in goes in as it came; any other
 * field a command does not read is an instruction it would drop, and is refused (BH issue 2012).
 */
const DESCRIBES = new Set(
  (
    'id enrollmentId messageId leadId status kind stopReason pauseReason pauseNote pausedUntil channelsOff ' +
    'stuckReason stuckCode stuckStep stuckSince currentStep startsAt enrolledAt endedAt lastTouchAt strategyId ' +
    'strategy project projectId contactId lead name firstName lastName title email phone linkedinUrl timezone esp ' +
    'company companyId domain labels companyLabels segment steps nextChannel nextAt sentAt dueAt position channel ' +
    'track subject body condition anchor delayDays delayHours notBefore acceptedAt variant resendOf skipCode ' +
    'skipReason lastError bounceClass bounceText mailbox sender linkedinAccount'
  ).split(' '),
)

export type NamedRow = { id: string; row: Record<string, unknown> }

/**
 * The rows named: each word an id, or each row of the file one: the id itself, or an object that
 * holds it under `key` or as `id`, so what `bh leads` answers goes in as it came. `hint` says how
 * the command takes them, `reads` the fields of a row it takes beside the id. None, both, a row that
 * names nothing or one with a field the command would drop is a usage error.
 */
export async function namedRows(
  file: string | undefined,
  words: readonly string[],
  key: keyof typeof NAMES,
  hint: string,
  reads: readonly string[] | 'all' = [],
): Promise<NamedRow[]> {
  const { which, one } = NAMES[key]
  if (file && words.length) throw new BhError('Name the ids or a file, not both', { hint }, 2)
  const given = file ? pageOf(await readRows(file)) : words
  if (!given.length) throw new BhError(which, { hint }, 2)
  return given.map((value, i) => {
    const row = (value !== null && typeof value === 'object' ? value : {}) as NamedRow['row']
    const id = typeof value === 'string' ? value : (row[key] ?? row.id)
    if (typeof id !== 'string' || !id.trim())
      throw new BhError(
        `Row ${i + 1} names no ${one}`,
        { hint: `A row is an id, or an object with "${key}" or "id"` },
        2,
      )
    const dropped =
      reads === 'all' ? [] : Object.keys(row).filter((k) => !reads.includes(k) && !DESCRIBES.has(k))
    if (reads !== 'all' && dropped.length)
      throw new BhError(
        `Row ${i + 1} has ${dropped.map((k) => `"${k}"`).join(', ')}, which this command does not read from a row`,
        {
          hint: `${reads.length ? `Beside the id it reads ${reads.map((k) => `"${k}"`).join(', ')}` : 'It reads the id alone'}; say the rest with a flag, for every row, or take it out: ${hint}`,
        },
        2,
      )
    return { id: id.trim(), row }
  })
}

/** The ids alone (namedRows). */
export const namedIds = async (...given: Parameters<typeof namedRows>): Promise<string[]> =>
  (await namedRows(...given)).map((r) => r.id)

/** `bh leads` answers a page, its leads under `leads`: those are the rows. */
function pageOf(rows: unknown[]): unknown[] {
  const page = rows.length === 1 ? (rows[0] as { leads?: unknown } | null) : null
  return Array.isArray(page?.leads) ? (page.leads as unknown[]) : rows
}
