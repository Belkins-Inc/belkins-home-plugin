import type { Scenario, ScenarioCompany, ScenarioPerson } from './training-scenario.ts'
import type { Contact, State } from './training-state.ts'

// The paid providers behind `bh call`, answered from the scenario's universe in each provider's own
// answer shape and at its real price (apps/engine/src/modules/providers/catalog.ts): Generect for
// companies and people, Apollo for matching people to addresses and phones, Bouncer for checking
// an address (QuickEmailVerification, the engine's once Bouncer's credits are out, answers too),
// BetterContact for finding one. Nothing is paid; the spend is the mock's.

export const APOLLO_CREDIT_USD = 0.00746
export const BETTERCONTACT_CREDIT_USD = 0.05

/** The providers `bh providers` lists, with the endpoints training answers. */
export const CATALOG = [
  {
    name: 'generect',
    usd: null,
    endpoints: [
      [
        'POST',
        '^\\/search\\/database\\/(companies|leads)\\/count\\/?$',
        'company_search',
        0,
        0,
        false,
        'Counts companies or leads for filters (free)',
      ],
      [
        'POST',
        '^\\/search\\/database\\/companies\\/?$',
        'company_search',
        0,
        0.0045,
        true,
        'Companies by industry, location and headcount',
      ],
      [
        'POST',
        '^\\/search\\/database\\/leads\\/?$',
        'contact_search',
        0,
        0.0045,
        true,
        'People at a company by job title',
      ],
    ],
  },
  {
    name: 'apollo',
    usd: APOLLO_CREDIT_USD,
    endpoints: [
      [
        'POST',
        '^\\/people\\/bulk_match$',
        'enrichment',
        0,
        0,
        true,
        'Up to 10 people matched: address, phone on request',
      ],
      ['POST', '^\\/people\\/match$', 'enrichment', 0, 0, true, 'One person matched'],
      [
        'POST',
        '^\\/mixed_people\\/api_search$',
        'contact_search',
        0,
        0,
        false,
        'People by title and location (free; no addresses)',
      ],
    ],
  },
  {
    name: 'bouncer',
    usd: null,
    endpoints: [
      [
        'GET',
        '^\\/email\\/verify$',
        'verification',
        0.0056,
        0,
        true,
        'Whether an address takes mail',
      ],
      ['GET', '^\\/credits$', 'other', 0, 0, false, 'Credits left'],
    ],
  },
  {
    name: 'quickemailverification',
    usd: null,
    endpoints: [
      ['GET', '^\\/v1\\/verify$', 'verification', 0.0007, 0, true, 'verify one address (?email=…)'],
      [
        'GET',
        '^\\/v1\\/verify\\/sandbox$',
        'other',
        0,
        0,
        false,
        'a mock answer for a test address (?email=valid@example.com); no credit',
      ],
    ],
  },
  {
    name: 'bettercontact',
    usd: BETTERCONTACT_CREDIT_USD,
    endpoints: [
      ['POST', '^\\/?$', 'email_find', 0, 0, true, 'Submit people to find addresses for'],
      ['GET', '^\\/[^/]+$', 'email_find', 0, 0, false, 'Collect a submitted batch'],
    ],
  },
] as const

export type ProviderAnswer = {
  status: number
  body: unknown
  results: number | null
  costUsd: number
  credits: number | null
  operation: string
  deliveredLater?: boolean
  /** The most the phones asked for may add to the cost. */
  pending?: { credits: number; costUsd: number }
}

const fold = (t: string) =>
  t
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States',
  GB: 'United Kingdom',
  CA: 'Canada',
  NL: 'Netherlands',
  DE: 'Germany',
}

/** Regions a location filter may name, as Generect takes them. */
const REGIONS: Record<string, string[]> = {
  europe: ['GB', 'NL', 'DE'],
  'north america': ['US', 'CA'],
  emea: ['GB', 'NL', 'DE'],
}

/** A company search's location filter, by region, code or name ("UK" counts as GB). */
function inLocations(c: ScenarioCompany, locations: unknown): boolean {
  if (!Array.isArray(locations) || !locations.length) return true
  return locations.some((l) => {
    const v = fold(String(l))
    const code = c.country.toLowerCase()
    if (REGIONS[v]) return REGIONS[v]!.includes(c.country)
    return (
      v === code ||
      (v === 'uk' && code === 'gb') ||
      v.includes(fold(COUNTRY_NAMES[c.country] ?? c.country)) ||
      fold(COUNTRY_NAMES[c.country] ?? '').includes(v)
    )
  })
}

const BANDS: [string, number, number][] = [
  ['1-10', 1, 10],
  ['11-50', 11, 50],
  ['51-200', 51, 200],
  ['201-500', 201, 500],
  ['501-1000', 501, 1000],
  ['1001-5000', 1001, 5000],
  ['5001-10000', 5001, 10000],
]
const bandOf = (n: number) => BANDS.find(([, lo, hi]) => n >= lo && n <= hi)?.[0] ?? '10 000+'

function inHeadcounts(c: ScenarioCompany, headcounts: unknown): boolean {
  if (!Array.isArray(headcounts) || !headcounts.length) return true
  return headcounts.map(String).includes(bandOf(c.employees))
}

function inIndustries(c: ScenarioCompany, industries: unknown): boolean {
  if (!Array.isArray(industries) || !industries.length) return true
  return industries.some((i) => {
    const words = fold(String(i))
      .split(' ')
      .filter((w) => w.length > 3)
    return words.some((w) => fold(c.industry).includes(w))
  })
}

const companyRow = (c: ScenarioCompany) => ({
  domain: c.domain,
  name: c.name,
  hq_country_code: c.country,
  hq_country: COUNTRY_NAMES[c.country] ?? c.country,
  headcount_exact: c.employees,
  headcount_range: bandOf(c.employees),
  industry: c.industry,
  linkedin_urn: null,
  linkedin_link: c.linkedin,
  hq_city: c.city,
  hq_state: c.region ?? null,
  description: c.description ?? `${c.name}: ${c.industry.toLowerCase()} in ${c.city}.`,
  tagline: null,
  specialities: [],
  founded_year: 1990,
  company_type: 'Privately Held',
  location: `${c.city}, ${COUNTRY_NAMES[c.country] ?? c.country}`,
})

/** Whether a person's title answers one of the titles a search asked for. */
export function titleMatches(title: string, asked: unknown): boolean {
  if (!Array.isArray(asked) || !asked.length) return true
  const t = fold(title)
  return asked.some((a) => {
    const words = fold(String(a))
      .split(' ')
      .filter((w) => !['of', 'the', 'and', 'head', 'vp', 'director', 'manager'].includes(w))
    return words.length > 0 && words.every((w) => t.includes(w))
  })
}

const leadRow = (p: ScenarioPerson, c: ScenarioCompany) => ({
  full_name: `${p.first} ${p.last}`,
  job_title: p.title,
  raw_job_title: p.title,
  linkedin_url: p.linkedin,
  sales_id: null,
  linkedin_sales_link: null,
  company_url: `${c.linkedin}/`,
  company_website: `https://${c.domain}`,
  company_name: c.name,
  linkedin_company_id: null,
  company_industry: c.industry,
  location: `${c.city}, ${COUNTRY_NAMES[c.country] ?? c.country}`,
  is_current: true,
  company_still_working: true,
  email_candidates: 3,
  contact_info: {},
})

function apolloPerson(p: ScenarioPerson, c: ScenarioCompany) {
  return {
    id: `apollo-${p.key}`,
    first_name: p.first,
    last_name: p.last,
    name: `${p.first} ${p.last}`,
    title: p.title,
    linkedin_url: p.linkedin,
    email: p.guessedEmail ?? p.email,
    email_status: p.guessedEmail ? 'extrapolated' : 'verified',
    email_domain_catchall: false,
    organization: {
      name: c.name,
      primary_domain: c.domain,
      estimated_num_employees: c.employees,
      industry: c.industry,
      country: COUNTRY_NAMES[c.country] ?? c.country,
      founded_year: 1990,
      linkedin_url: c.linkedin,
    },
    ...(p.phone ? { phone_numbers: [] } : {}),
  }
}

/** The universe's person a detail names: by profile, by address, or by name at a domain. */
export function findPerson(sc: Scenario, d: Record<string, unknown>): ScenarioPerson | undefined {
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string).trim().toLowerCase() : '')
  const linkedin = s('linkedin_url').replace(/\/$/, '')
  const email = s('email')
  const domain = s('domain') || s('company_domain') || s('organization_domain')
  return sc.universe.people.find(
    (p) =>
      (linkedin && p.linkedin.toLowerCase() === linkedin) ||
      (email && (p.email === email || p.guessedEmail === email)) ||
      (domain &&
        p.company === domain &&
        p.first.toLowerCase() === s('first_name') &&
        p.last.toLowerCase() === s('last_name')),
  )
}

export const companyOfPerson = (sc: Scenario, p: ScenarioPerson) =>
  sc.universe.companies.find((c) => c.domain === p.company)!

/**
 * What QuickEmailVerification says of an address: the universe's own address takes mail, a guess at
 * a company it knows does not, and anything else is unknown.
 */
export function qevVerdict(sc: Scenario, address: string) {
  const a = address.trim().toLowerCase()
  const [user = '', domain = ''] = a.split('@')
  const own = sc.universe.people.some((p) => p.email === a)
  const known = sc.universe.companies.some((c) => c.domain === domain)
  return {
    result: own ? 'valid' : known ? 'invalid' : 'unknown',
    reason: own ? 'accepted_email' : known ? 'rejected_email' : 'unavailable_smtp',
    disposable: 'false',
    accept_all: 'false',
    role: 'false',
    free: 'false',
    email: a,
    user,
    domain,
    mx_record: `mx.${domain}`,
    mx_domain: domain,
    safe_to_send: own ? 'true' : 'false',
    did_you_mean: '',
    success: 'true',
    message: '',
  }
}

/** QEV's verdict as a contact keeps it (valid, invalid, unknown: the universe has no catch-all). */
export const qevStatus = (verdict: { result: string }) =>
  verdict.result === 'valid' ? 'valid' : verdict.result === 'invalid' ? 'invalid' : 'unknown'

/** What Bouncer says of an address: the universe's own address takes mail, a guess does not. */
export function bouncerVerdict(sc: Scenario, address: string) {
  const a = address.trim().toLowerCase()
  const domain = a.split('@')[1] ?? ''
  const own = sc.universe.people.find((p) => p.email === a)
  const known = sc.universe.companies.some((c) => c.domain === domain)
  const status = own ? 'deliverable' : known ? 'undeliverable' : 'unknown'
  return {
    email: a,
    status,
    reason: own ? 'accepted_email' : known ? 'rejected_email' : 'unavailable_smtp',
    domain: { name: domain, acceptAll: 'no', disposable: 'no', free: 'no' },
    account: { role: 'no', disabled: 'no', fullMailbox: 'no' },
    dns: { type: 'MX', record: `mx.${domain}` },
    provider: 'google.com',
    score: own ? 100 : 0,
    toxicity: 0,
  }
}

/** The universe person a contact is, when it is one. */
export function personOfContact(sc: Scenario, c: Contact): ScenarioPerson | undefined {
  if (c.personKey) return sc.universe.people.find((p) => p.key === c.personKey)
  return undefined
}

/** One call to a provider, answered from the universe. */
export function providerAnswer(
  state: State,
  sc: Scenario,
  provider: string,
  method: string,
  path: string,
  body: Record<string, unknown>,
  callId: string,
  mint: () => string,
  at: string,
): ProviderAnswer | null {
  const [bare, search = ''] = path.split('?', 2) as [string, string?]
  const query = new URLSearchParams(search)
  const visible = sc.universe.companies
  if (provider === 'generect' && method === 'POST') {
    const filtered = visible.filter(
      (c) =>
        inLocations(c, body.locations ?? body.company_locations) &&
        inHeadcounts(c, body.headcounts) &&
        inIndustries(c, body.industries ?? body.company_industries) &&
        !(Array.isArray(body.exclude_domains) && body.exclude_domains.includes(c.domain)),
    )
    if (/^\/search\/database\/companies\/count\/?$/.test(bare))
      return {
        status: 200,
        body: { data: { results_count: filtered.length }, meta: { amount_charged: 0 } },
        results: filtered.length,
        costUsd: 0,
        credits: null,
        operation: 'company_search',
      }
    if (/^\/search\/database\/companies\/?$/.test(bare)) {
      const offset = Number(body.offset_by ?? 0)
      const rows = filtered.slice(offset, offset + Number(body.limit_by ?? 100)).map(companyRow)
      const cost = Math.round(rows.length * 0.0045 * 10000) / 10000
      return {
        status: 200,
        body: { data: { companies: rows }, meta: { amount_charged: cost } },
        results: rows.length,
        costUsd: cost,
        credits: null,
        operation: 'company_search',
      }
    }
    const leadsFor = () => {
      const link = String(body.company_link ?? '')
        .replace(/\/$/, '')
        .toLowerCase()
      return sc.universe.people.filter((p) => {
        if (p.hidden) return false
        const c = companyOfPerson(sc, p)
        return (
          (!link || c.linkedin.toLowerCase() === link) &&
          (link ||
            (inLocations(c, body.company_locations) && inIndustries(c, body.company_industries))) &&
          titleMatches(p.title, body.job_titles)
        )
      })
    }
    if (/^\/search\/database\/leads\/count\/?$/.test(bare)) {
      const n = leadsFor().length
      return {
        status: 200,
        body: { data: { results_count: n }, meta: { amount_charged: 0 } },
        results: n,
        costUsd: 0,
        credits: null,
        operation: 'contact_search',
      }
    }
    if (/^\/search\/database\/leads\/?$/.test(bare)) {
      const rows = leadsFor().map((p) => leadRow(p, companyOfPerson(sc, p)))
      const cost = Math.round(rows.length * 0.0045 * 10000) / 10000
      return {
        status: 200,
        body: { data: { leads: rows }, meta: { amount_charged: cost } },
        results: rows.length,
        costUsd: cost,
        credits: null,
        operation: 'contact_search',
      }
    }
  }
  if (provider === 'apollo' && method === 'POST') {
    if (bare === '/people/bulk_match') {
      const details = Array.isArray(body.details) ? (body.details as Record<string, unknown>[]) : []
      const matches = details.map((d) => {
        const p = findPerson(sc, d)
        return p ? apolloPerson(p, companyOfPerson(sc, p)) : null
      })
      const credits = matches.filter(Boolean).length
      const phones = body.reveal_phone_number === true
      if (phones) addPhones(state, sc, details, mint, at)
      return {
        status: 200,
        body: {
          status: 'success',
          matches,
          credits_consumed: credits,
          total_requested_enrichments: details.length,
          unique_enriched_records: credits,
          missing_records: details.length - credits,
        },
        results: credits,
        costUsd: Math.round(credits * APOLLO_CREDIT_USD * 10000) / 10000,
        credits,
        operation: 'enrichment',
        deliveredLater: phones,
        ...(phones && credits
          ? {
              pending: {
                credits: credits * 5,
                costUsd: Math.round(credits * 5 * APOLLO_CREDIT_USD * 1e6) / 1e6,
              },
            }
          : {}),
      }
    }
    if (bare === '/people/match') {
      const p = findPerson(sc, body)
      return {
        status: 200,
        body: { person: p ? apolloPerson(p, companyOfPerson(sc, p)) : null },
        results: p ? 1 : 0,
        costUsd: p ? APOLLO_CREDIT_USD : 0,
        credits: p ? 1 : 0,
        operation: 'enrichment',
      }
    }
    if (bare === '/mixed_people/api_search') {
      const titles = query.getAll('person_titles[]')
      const people = sc.universe.people
        .filter((p) => !p.hidden && titleMatches(p.title, titles))
        .map((p) => ({
          id: `apollo-${p.key}`,
          first_name: p.first,
          last_name_obfuscated: `${p.last[0]}***`,
          title: p.title,
          has_email: true,
          has_direct_phone: p.phone ? 'Yes' : 'Maybe: please request',
          organization: { name: companyOfPerson(sc, p).name },
        }))
      return {
        status: 200,
        body: {
          people,
          pagination: { page: 1, per_page: 100, total_entries: people.length, total_pages: 1 },
        },
        results: people.length,
        costUsd: 0,
        credits: null,
        operation: 'contact_search',
      }
    }
  }
  if (provider === 'bouncer' && method === 'GET') {
    if (bare === '/email/verify') {
      const email = query.get('email') ?? ''
      return {
        status: 200,
        body: bouncerVerdict(sc, email),
        results: 1,
        costUsd: 0.0056,
        credits: null,
        operation: 'verification',
      }
    }
    if (bare === '/credits')
      return {
        status: 200,
        body: { credits: 5000 },
        results: null,
        costUsd: 0,
        credits: null,
        operation: 'other',
      }
  }
  if (provider === 'quickemailverification' && method === 'GET' && bare === '/v1/verify')
    return {
      status: 200,
      body: qevVerdict(sc, query.get('email') ?? ''),
      results: 1,
      costUsd: 0.0007,
      credits: null,
      operation: 'verification',
    }
  if (provider === 'bettercontact') {
    if (method === 'POST' && /^\/?$/.test(bare)) {
      const data = Array.isArray(body.data) ? body.data : []
      return {
        status: 201,
        body: {
          id: `bc-${callId.slice(0, 8)}`,
          status: 'in progress',
          message: `${data.length} contacts submitted`,
        },
        results: null,
        costUsd: 0,
        credits: null,
        operation: 'email_find',
      }
    }
    if (method === 'GET' && /^\/[^/]+$/.test(bare)) {
      const requestId = bare.slice(1)
      const submitted = state.providerCalls.find(
        (c) =>
          c.provider === 'bettercontact' &&
          (c.response as { id?: string } | null)?.id === requestId,
      )
      if (!submitted)
        return {
          status: 404,
          body: { message: 'Not found' },
          results: null,
          costUsd: 0,
          credits: null,
          operation: 'email_find',
        }
      const rows = (
        ((submitted.params as { body?: { data?: unknown[] } }).body?.data ?? []) as Record<
          string,
          unknown
        >[]
      ).map((d) => {
        const p = findPerson(sc, d)
        const custom = (d.custom_fields ?? {}) as Record<string, unknown>
        return {
          contact_first_name: d.first_name ?? null,
          contact_last_name: d.last_name ?? null,
          contact_email_address: p ? p.email : null,
          contact_email_address_status: p ? 'deliverable' : null,
          contact_phone_number: null,
          custom_fields: Object.entries(custom).map(([name, value], position) => ({
            name,
            value,
            position,
          })),
        }
      })
      const found = rows.filter((r) => r.contact_email_address).length
      const earlier = state.providerCalls.filter(
        (c) => c.provider === 'bettercontact' && c.endpoint === bare,
      ).length
      const credits = earlier ? 0 : found
      return {
        status: 200,
        body: {
          id: requestId,
          status: 'terminated',
          credits_consumed: found,
          credits_left: String(1000 - found),
          data: rows,
          summary: { total: rows.length, valid: found },
        },
        results: found,
        costUsd: Math.round(credits * BETTERCONTACT_CREDIT_USD * 10000) / 10000,
        credits,
        operation: 'email_find',
      }
    }
  }
  return null
}

/** Apollo's phones arrive after the call and the engine writes them onto the contacts itself. */
function addPhones(
  state: State,
  sc: Scenario,
  details: Record<string, unknown>[],
  mint: () => string,
  at: string,
) {
  for (const d of details) {
    const p = findPerson(sc, d)
    if (!p?.phone) continue
    const contact = state.contacts.find((c) => c.personKey === p.key)
    if (!contact || state.phones.some((x) => x.contactId === contact.id)) continue
    state.phones.push({
      id: mint(),
      projectId: contact.projectId,
      createdAt: at,
      contactId: contact.id,
      number: p.phone.replace(/\s+/g, ''),
      kind: 'mobile',
      source: 'apollo',
      state: 'active',
    })
  }
}
