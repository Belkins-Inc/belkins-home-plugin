import type { Company, Contact, Dnc, Exclusion, State } from './training-state.ts'

// The engine's rules the lessons turn on (docs/decisions/training.md, section 6): an exclusion a
// company breaks (apps/engine/src/modules/research, breaks), and the do-not-contact entry a value
// or a contact falls under (a domain entry covers its subdomains and every address at them).

/** Whether a company breaks a client's exclusion; a fact the company does not have breaks nothing. */
export function breaks(company: Company, x: Exclusion): boolean {
  const value = x.value.trim().toLowerCase()
  switch (x.kind) {
    case 'country':
      return !!company.country && value.split(',').includes(company.country.toLowerCase())
    case 'country_outside':
      return !!company.country && !value.split(',').includes(company.country.toLowerCase())
    case 'industry':
      return !!company.industry && fold(company.industry).includes(fold(value))
    case 'employees_below':
      return company.employees !== null && company.employees < Number(value)
    case 'employees_above':
      return company.employees !== null && company.employees > Number(value)
    case 'business_model':
      return String(company.facts.business_model ?? '').toLowerCase() === value
    default:
      return false
  }
}

/** Spellings folded the way LinkedIn's industries are: "&" and "and", case and spaces. */
const fold = (text: string) =>
  text
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** "country DE (note)", as judge's refusal names an exclusion. */
export const describeExclusion = (x: Exclusion) =>
  `${x.kind === 'country_outside' ? 'only' : x.kind.replace('_', ' ')} ${x.value}${x.note ? ` (${x.note})` : ''}`

/** The live exclusions of a project a company breaks. */
export const brokenBy = (state: State, projectId: string, company: Company) =>
  state.exclusions.filter((x) => x.projectId === projectId && breaks(company, x))

/** The do-not-contact entry a value (an address, a domain or a profile) falls under. */
export function dncEntryFor(state: State, projectId: string, raw: string): Dnc | undefined {
  const value = raw.trim().toLowerCase()
  const domain = value.includes('@') ? value.split('@')[1]! : value
  return state.dnc.find(
    (d) =>
      d.projectId === projectId &&
      (d.value === value ||
        (d.kind === 'domain' && (domain === d.value || domain.endsWith(`.${d.value}`)))),
  )
}

/** The entry a contact falls under: by its address, its company's domain or its profile. */
export function dncForContact(state: State, projectId: string, c: Contact): Dnc | undefined {
  const company = state.companies.find((x) => x.id === c.companyId)
  for (const value of [c.email, company?.domain, c.linkedin])
    if (value) {
      const found = dncEntryFor(state, projectId, value)
      if (found) return found
    }
  return undefined
}

/** A value's kind as dnc import reads a CSV column: an address, a profile or a domain. */
export function dncKindOf(value: string): 'email' | 'domain' | 'linkedin' {
  if (value.includes('@')) return 'email'
  if (/linkedin\.com\//i.test(value)) return 'linkedin'
  return 'domain'
}
