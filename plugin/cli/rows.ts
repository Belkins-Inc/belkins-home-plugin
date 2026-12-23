import { BhError } from './client.ts'
import { readRows } from './input.ts'

// The rows a write over many leads (or steps of their plans, or leads of the dialer) is given: ids as words, or a `--file`
// of them, read one way for every such command.

/** What a command's ids name: the key a row holds one under, and how the question for them reads. */
const NAMES = {
  enrollmentId: { which: 'Which leads?', one: 'lead' },
  messageId: { which: 'Which steps?', one: 'step' },
  leadId: { which: 'Which leads of the dialer?', one: 'lead' },
}

export type NamedRow = { id: string; row: Record<string, unknown> }

/**
 * The rows named: each word an id, or each row of the file one: the id itself, or an object that
 * holds it under `key` or as `id`, so what `bh leads` answers goes in as it came. `hint` says how
 * the command takes them. None, both, or a row that names nothing is a usage error.
 */
export async function namedRows(
  file: string | undefined,
  words: readonly string[],
  key: keyof typeof NAMES,
  hint: string,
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
