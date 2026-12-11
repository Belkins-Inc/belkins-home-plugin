import { BhError } from './client.ts'
import { readText } from './input.ts'

/** CSV rows as lists of cells: commas or semicolons, quoted cells with "" for a quote, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split('\n', 1)[0] ?? ''
  const sep =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === sep) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell || row.length) rows.push([...row, cell])
  return rows.filter((r) => r.some((c) => c.trim()))
}

export type DncRow = {
  kind: 'email' | 'domain' | 'phone' | 'linkedin' | 'person'
  value: string
  reason?: string
  note?: string
  /** A domain row's company, from a company column (#1565). */
  company?: string
}

const HEADERS = ['email', 'domain', 'phone', 'linkedin', 'value', 'kind', 'reason', 'note']
const KINDS = new Set(['email', 'domain', 'phone', 'linkedin', 'person'])
/** The columns a person entry is made of (#1094), as a CRM's export names them. */
const FIRST = ['first_name', 'firstname', 'first']
const LAST = ['last_name', 'lastname', 'last']
const COMPANY_DOMAIN = ['company_domain', 'company_domain_name', 'company_website', 'website']
const COMPANY = ['company', 'company_name', 'organization', 'organisation', 'account']

/** Words before an `@`, which no address has: a person at a company (`Ann Lee @ acme.com`). */
const isPerson = (value: string) => {
  const at = value.lastIndexOf('@')
  return at > 0 && /[\s,]/.test(value.slice(0, at).trim())
}

/**
 * The entries in a dnc CSV: a column `email`, `domain`, `phone` or `linkedin` (or several), or
 * `value` with an optional `kind` — a linkedin.com URL is a profile, words before an `@` a person
 * at a company, a value with `@` an address, one of digits and punctuation a phone number, else a
 * domain; columns `first_name`, `last_name` and `company` (or `company_domain`) make a person entry
 * as well (`Last, First @ company`); `reason` and `note` columns are kept. A file with no header
 * row is one value per line.
 */
export async function readDncCsv(path: string): Promise<DncRow[]> {
  const rows = parseCsv(await readText(path))
  const [first, ...rest] = rows
  if (!first) return []
  const header = first.map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_'),
  )
  const at = (name: string) => header.indexOf(name)
  const atAny = (names: string[]) => names.map(at).find((i) => i >= 0) ?? -1
  const inferred = (value: string): DncRow['kind'] =>
    /linkedin\.com\//i.test(value)
      ? 'linkedin'
      : isPerson(value)
        ? 'person'
        : value.includes('@')
          ? 'email'
          : /^\+?[\d\s().\-/]{7,}$/.test(value)
            ? 'phone'
            : 'domain'
  const [firstName, lastName, companyDomain, company] = [
    atAny(FIRST),
    atAny(LAST),
    atAny(COMPANY_DOMAIN),
    atAny(COMPANY),
  ]
  const persons = firstName >= 0 && lastName >= 0 && (companyDomain >= 0 || company >= 0)
  if (!persons && !header.some((h) => HEADERS.includes(h))) {
    if (first.length > 1)
      throw new BhError(
        `${path}: no column named email, domain, phone, linkedin or value`,
        { hint: 'a header row: email | domain | phone | linkedin | value[,kind][,reason][,note]' },
        2,
      )
    return rows.map((r) => {
      const v = (r[0] ?? '').trim()
      return { kind: inferred(v), value: v }
    })
  }
  const [email, domain, phone, linkedin, value, kind, reason, note] = [
    at('email'),
    at('domain'),
    at('phone'),
    at('linkedin'),
    at('value'),
    at('kind'),
    at('reason'),
    at('note'),
  ]
  if (!persons && email < 0 && domain < 0 && phone < 0 && linkedin < 0 && value < 0)
    throw new BhError(
      `${path}: no column named email, domain, phone, linkedin or value`,
      {
        hint: 'a header row: email | domain | phone | linkedin | value[,kind][,reason][,note], or first_name, last_name and company (or company_domain)',
      },
      2,
    )
  return rest.flatMap((r) => {
    const cell = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '')
    const extra = {
      ...(cell(reason) ? { reason: cell(reason) } : {}),
      ...(cell(note) ? { note: cell(note) } : {}),
    }
    const out: DncRow[] = []
    if (cell(email)) out.push({ kind: 'email', value: cell(email), ...extra })
    // The company a domain row stands for: the entry blocks it under another domain too (#1565).
    if (cell(domain))
      out.push({
        kind: 'domain',
        value: cell(domain),
        ...extra,
        ...(cell(company) ? { company: cell(company) } : {}),
      })
    if (cell(phone)) out.push({ kind: 'phone', value: cell(phone), ...extra })
    if (cell(linkedin)) out.push({ kind: 'linkedin', value: cell(linkedin), ...extra })
    // The person by name at their company, whatever address they turn up with (#1094).
    const employer = cell(companyDomain) || cell(company)
    if (persons && cell(firstName) && cell(lastName) && employer)
      out.push({
        kind: 'person',
        value: `${cell(lastName).replace(/[,@]/g, ' ')}, ${cell(firstName).replace(/[,@]/g, ' ')} @ ${employer}`,
        ...extra,
      })
    if (cell(value)) {
      const k = cell(kind).toLowerCase()
      out.push({
        kind: KINDS.has(k) ? (k as DncRow['kind']) : inferred(cell(value)),
        value: cell(value),
        ...extra,
      })
    }
    return out
  })
}
