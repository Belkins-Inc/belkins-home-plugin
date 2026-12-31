import {
  type Body,
  type Ctx,
  id,
  invalid,
  lower,
  need,
  nowIso,
  ownRow,
  projectOf,
  Refusal,
  type Route,
  str,
} from './training-http.ts'
import {
  bouncerVerdict,
  CATALOG,
  findPerson,
  providerAnswer,
  qevStatus,
} from './training-providers.ts'
import { brokenBy, describeExclusion, dncEntryFor } from './training-rules.ts'
import type { Company, Persona, Segment } from './training-state.ts'
import { live, outcomes } from './training-view.ts'

// Who to write to and finding them: personas, segments, sources, the providers behind `bh call`,
// companies and their verdicts, contacts, address checks, phones and spend
// (apps/engine/src/modules/{research,leads,providers,phones}).

const list = (body: Body, key: string) =>
  Array.isArray(body[key]) ? (body[key] as unknown[]).map(String) : undefined

function personaRow(ctx: Ctx, p: Persona) {
  const d = p.data
  const leads = ctx.state.enrollments.filter(
    (e) => e.projectId === p.projectId && e.personaId === p.id,
  )
  return {
    id: p.id,
    name: p.name,
    description: (d.description as string) ?? null,
    titles: (d.titles as string[]) ?? [],
    excludedTitles: (d.excludedTitles as string[]) ?? [],
    seniorities: (d.seniorities as string[]) ?? [],
    departments: (d.departments as string[]) ?? [],
    searchHints: (d.searchHints as string) ?? null,
    status: p.status,
    retiredAt: null,
    candidates: 0,
    reserve: 0,
    ...outcomes(ctx.state, leads),
    lastEnrolledAt:
      leads
        .map((e) => e.createdAt)
        .sort()
        .at(-1) ?? null,
    strategies: ctx.state.strategies
      .filter((s) =>
        ((s.data.personas as { personaId: string }[]) ?? []).some((x) => x.personaId === p.id),
      )
      .map((s) => {
        const { enrolled, contacted, replied, meetings } = outcomes(
          ctx.state,
          leads.filter((e) => e.strategyId === s.id),
        )
        return {
          id: s.id,
          name: s.name,
          status: s.status,
          maxPerCompany: null,
          angle: null,
          enrolled,
          contacted,
          replied,
          meetings,
        }
      }),
  }
}

function upsertPersona(ctx: Ctx) {
  const p = projectOf(ctx)
  const name = need(ctx.body, 'name')
  let persona = ctx.state.personas.find((x) => x.projectId === p.id && x.name === name)
  if (!persona) {
    persona = {
      id: id(ctx),
      projectId: p.id,
      createdAt: nowIso(ctx),
      name,
      status: 'active',
      data: {},
    }
    ctx.state.personas.push(persona)
  }
  for (const key of ['titles', 'excludedTitles', 'seniorities', 'departments'])
    if (list(ctx.body, key)) persona.data[key] = list(ctx.body, key)
  if (str(ctx.body, 'searchHints')) persona.data.searchHints = str(ctx.body, 'searchHints')
  if (str(ctx.body, 'description')) persona.data.description = str(ctx.body, 'description')
  const row = personaRow(ctx, persona)
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    titles: row.titles,
    excludedTitles: row.excludedTitles,
    seniorities: row.seniorities,
    departments: row.departments,
  }
}

function segmentRow(ctx: Ctx, s: Segment) {
  const verdicts = ctx.state.verdicts.filter((v) => v.segmentId === s.id)
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    definition: (s.data.definition as string) ?? null,
    criteria: (s.data.criteria as object) ?? null,
    notes: null,
    estimatedCompanies: (s.data.estimatedCompanies as number) ?? null,
    found: verdicts.length,
    qualified: verdicts.filter((v) => v.verdict === 'qualified').length,
    disqualified: verdicts.filter((v) => v.verdict === 'rejected').length,
    toJudge: 0,
    waitingOnFact: 0,
    waitingOnClient: 0,
    activeSources: ctx.state.sources.filter((x) => x.data.segmentId === s.id).length,
    searches: 0,
    lastSearchAt: null,
  }
}

function upsertSegment(ctx: Ctx, segment?: Segment) {
  const p = segment ? ctx.state.projects.find((x) => x.id === segment.projectId)! : projectOf(ctx)
  const name = segment ? (str(ctx.body, 'name') ?? segment.name) : need(ctx.body, 'name')
  let s = segment ?? ctx.state.segments.find((x) => x.projectId === p.id && x.name === name)
  if (!s) {
    s = { id: id(ctx), projectId: p.id, createdAt: nowIso(ctx), name, status: 'active', data: {} }
    ctx.state.segments.push(s)
  }
  s.name = name
  if (str(ctx.body, 'definition')) s.data.definition = str(ctx.body, 'definition')
  const criteriaChanged =
    !!ctx.body.criteria &&
    typeof ctx.body.criteria === 'object' &&
    JSON.stringify(ctx.body.criteria) !== JSON.stringify(s.data.criteria ?? null)
  if (ctx.body.criteria && typeof ctx.body.criteria === 'object')
    s.data.criteria = ctx.body.criteria
  if (ctx.body.estimatedCompanies !== undefined)
    s.data.estimatedCompanies = ctx.body.estimatedCompanies
  if (ctx.body.clientLine !== undefined) s.data.clientLine = ctx.body.clientLine
  if (str(ctx.body, 'status')) s.status = str(ctx.body, 'status') as Segment['status']
  const row = {
    id: s.id,
    name: s.name,
    status: s.status,
    estimatedCompanies: (s.data.estimatedCompanies as number) ?? null,
    clientLine: (s.data.clientLine as string) ?? '',
  }
  // New criteria list the segment's qualified companies that break them; none is taken out.
  return criteriaChanged ? { ...row, qualifiedThatBreakThem: criteriaBreaks(ctx, s) } : row
}

/** The segment's qualified companies outside its criteria's employee band or countries, and why. */
function criteriaBreaks(ctx: Ctx, s: Segment) {
  const criteria = (s.data.criteria ?? {}) as {
    employees?: { from?: number; to?: number }
    countries?: string[]
  }
  return ctx.state.verdicts
    .filter((v) => v.segmentId === s.id && v.verdict === 'qualified')
    .flatMap((v) => {
      const company = ctx.state.companies.find((c) => c.id === v.companyId)
      if (!company) return []
      const why: string[] = []
      const { from, to } = criteria.employees ?? {}
      if (company.employees !== null && from !== undefined && company.employees < from)
        why.push(`employees ${company.employees} < ${from}`)
      if (company.employees !== null && to !== undefined && company.employees > to)
        why.push(`employees ${company.employees} > ${to}`)
      if (company.country && criteria.countries && !criteria.countries.includes(company.country))
        why.push(`country ${company.country} not in ${criteria.countries.join(', ')}`)
      if (!why.length) return []
      const liveLeads = ctx.state.enrollments.filter(
        (e) =>
          e.segmentId === s.id &&
          live(e) &&
          ctx.state.contacts.find((c) => c.id === e.contactId)?.companyId === company.id,
      ).length
      return [{ domain: company.domain, why, liveLeads }]
    })
}

/** A catalog path pattern as a person writes the path: ^\/[^/]+$ is /<id>. */
const readablePath = (pattern: string) =>
  pattern
    .replace(/^\^|\$$/g, '')
    .replace(/\\\//g, '/')
    .replace(/\[\^\/\]\+/g, '<id>')
    .replace(/\/\?/g, '/')

function callProvider(ctx: Ctx) {
  const provider = ctx.params.name!
  const known = CATALOG.find((c) => c.name === provider)
  if (!known)
    throw new Refusal(404, 'unknown_provider', `No provider called ${provider}`, 'bh providers')
  const slug = str(ctx.body, 'project')
  if (!slug)
    throw new Refusal(
      400,
      'no_project',
      'A provider call belongs to a project, so its cost lands somewhere',
      'bh use <project>, or --project <slug>',
    )
  const p = projectOf(ctx, slug)
  const method = need(ctx.body, 'method').toUpperCase()
  const path = need(ctx.body, 'path')
  const body = (ctx.body.body ?? {}) as Body
  const callId = id(ctx)
  const answer = providerAnswer(
    ctx.state,
    ctx.sc,
    provider,
    method,
    path,
    body,
    callId,
    () => id(ctx),
    nowIso(ctx),
  )
  if (!answer)
    throw new Refusal(
      404,
      'not_in_training',
      `training: ${provider} ${method} ${path} is not in training`,
      `Training answers: ${known.endpoints.map((e) => `${e[0]} ${readablePath(e[1])}`).join('; ')} (paths are relative to the provider's base, as bh providers shows)`,
    )
  const refs = (ctx.body.refs ?? {}) as Body
  // A verifier asked about the address a contact holds sets the contact's status, as the engine does.
  if (provider === 'quickemailverification' && str(refs, 'contactId')) {
    const contact = ctx.state.contacts.find((c) => c.id === refs.contactId)
    const verdict = answer.body as { email: string; result: string }
    if (contact && lower(contact.email) === verdict.email) contact.emailStatus = qevStatus(verdict)
  }
  if (provider === 'bouncer' && str(refs, 'contactId')) {
    const contact = ctx.state.contacts.find((c) => c.id === refs.contactId)
    const verdict = answer.body as { email: string; status: string }
    if (contact && lower(contact.email) === verdict.email)
      contact.emailStatus =
        verdict.status === 'deliverable'
          ? 'valid'
          : verdict.status === 'undeliverable'
            ? 'invalid'
            : 'unknown'
  }
  ctx.state.providerCalls.push({
    id: callId,
    projectId: p.id,
    createdAt: nowIso(ctx),
    provider,
    method,
    endpoint: path.split('?')[0]!,
    params: { query: path.split('?')[1] ?? null, body },
    status: answer.status,
    results: answer.results,
    costUsd: answer.costUsd,
    credits: answer.credits,
    response: answer.body,
  })
  if (answer.costUsd > 0)
    ctx.state.spend.push({
      id: id(ctx),
      projectId: p.id,
      createdAt: nowIso(ctx),
      provider,
      operation: answer.operation,
      usd: answer.costUsd,
      note: null,
    })
  return {
    callId,
    status: answer.status,
    costUsd: answer.costUsd,
    results: answer.results,
    credits: answer.credits,
    creditsLeft: answer.credits === null ? null : 5000,
    deliveredLater: answer.deliveredLater ?? false,
    ...(answer.pending ? { pending: answer.pending } : {}),
    body: answer.body,
    contentType: 'application/json',
  }
}

function upsertCompanies(ctx: Ctx) {
  const p = projectOf(ctx)
  const rows = Array.isArray(ctx.body) ? (ctx.body as Body[]) : []
  if (!rows.length) throw invalid('body: Too small: expected array to have >=1 items')
  return rows.map((row) => {
    const domain = lower(str(row, 'domain'))
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]!
    if (!domain && !str(row, 'linkedinUrl'))
      throw new Refusal(
        422,
        'not_a_company_domain',
        'Row 1: a company needs its domain or its LinkedIn page',
      )
    let c = ctx.state.companies.find((x) => x.projectId === p.id && x.domain === domain)
    if (!c) {
      c = {
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx),
        domain,
        name: str(row, 'name') ?? domain,
        country: null,
        employees: null,
        industry: null,
        facts: {},
        linkedin: null,
      }
      ctx.state.companies.push(c)
    }
    if (str(row, 'name')) c.name = str(row, 'name')!
    if (str(row, 'country')) c.country = str(row, 'country')!.toUpperCase().replace(/^UK$/, 'GB')
    if (typeof row.employeeCount === 'number') c.employees = row.employeeCount
    if (str(row, 'industry')) c.industry = str(row, 'industry')!
    if (str(row, 'linkedinUrl')) c.linkedin = str(row, 'linkedinUrl')!
    if (row.facts && typeof row.facts === 'object')
      c.facts = { ...(row.facts as object), ...c.facts }
    return { id: c.id, domain: c.domain, name: c.name }
  })
}

function judge(ctx: Ctx) {
  const s = ownRow(
    ctx,
    ctx.state.segments.find((x) => x.id === ctx.params.id),
    'That segment',
  )
  const rows = Array.isArray(ctx.body) ? (ctx.body as Body[]) : []
  const band = (s.data.criteria as { employees?: { from?: number; to?: number } } | undefined)
    ?.employees
  for (const row of rows) {
    const status = str(row, 'status') ?? 'new'
    if ((status === 'qualified' || status === 'disqualified') && !str(row, 'reason'))
      throw invalid(
        status === 'qualified'
          ? 'reason: a qualification says why: reason, the sentence a person reads'
          : 'reason: a disqualification says why',
      )
  }
  const results = rows.map((row) => {
    const status = str(row, 'status') ?? 'new'
    const company = ctx.state.companies.find(
      (c) =>
        c.projectId === s.projectId &&
        (c.id === row.companyId || c.domain === lower(str(row, 'domain'))),
    )
    if (!company)
      return {
        domain: str(row, 'domain') ?? String(row.companyId),
        status: 'missing',
        refused: 'not a company of this project — bh companies upsert first',
      }
    const existing = ctx.state.verdicts.find(
      (v) => v.companyId === company.id && v.segmentId === s.id,
    )
    const was = existing
      ? existing.verdict === 'qualified'
        ? 'qualified'
        : 'disqualified'
      : 'none'
    if (status === 'qualified') {
      const dnc = dncEntryFor(ctx.state, s.projectId, company.domain)
      if (dnc)
        return {
          domain: company.domain,
          status: was,
          refused: `on the do-not-contact list: ${dnc.kind} ${dnc.value} (${dnc.reason}), entry ${dnc.id}`,
        }
      const broken = brokenBy(ctx.state, s.projectId, company)
      if (broken.length)
        return {
          domain: company.domain,
          status: was,
          refused: `breaks the client's exclusion: ${broken.map(describeExclusion).join('; ')}`,
          exclusionIds: broken.map((x) => x.id),
        }
      if (
        band &&
        company.employees !== null &&
        ((band.from && company.employees < band.from) || (band.to && company.employees > band.to))
      )
        return {
          domain: company.domain,
          status: was,
          refused: `outside the segment's employee band: ${company.employees} employees, the segment takes ${band.from ?? 0} to ${band.to ?? '∞'}; a headcount you checked goes in signal.headcount`,
        }
    }
    if (status === 'qualified' || status === 'disqualified') {
      const verdict = status === 'qualified' ? ('qualified' as const) : ('rejected' as const)
      const signal =
        row.signal && typeof row.signal === 'object' && !Array.isArray(row.signal)
          ? (row.signal as Record<string, unknown>)
          : {}
      if (existing)
        Object.assign(existing, {
          verdict,
          reason: str(row, 'reason') ?? null,
          signal: { ...existing.signal, ...signal },
        })
      else
        ctx.state.verdicts.push({
          id: id(ctx),
          projectId: s.projectId,
          createdAt: nowIso(ctx),
          companyId: company.id,
          segmentId: s.id,
          verdict,
          reason: str(row, 'reason') ?? null,
          signal,
        })
      if (verdict === 'rejected') stopLeadsAt(ctx, company)
    }
    const evidence = Array.isArray(row.evidence) && row.evidence.length
    return {
      domain: company.domain,
      status,
      ...(evidence
        ? {}
        : {
            warning: `${status} without evidence: add {fact, value, url, seenAt} so the next reader can check it`,
          }),
    }
  })
  const refused = results.filter((r) => 'refused' in r).length
  return { saved: results.length - refused, refused, results }
}

/** A company judged out stops its live leads in that project (its leads are no longer the segment's). */
function stopLeadsAt(ctx: Ctx, company: Company) {
  for (const e of ctx.state.enrollments) {
    const c = ctx.state.contacts.find((x) => x.id === e.contactId)
    if (c?.companyId === company.id && ['active', 'scheduled', 'paused'].includes(e.status)) {
      e.status = 'stopped'
      e.stopReason = 'manual'
    }
  }
}

function upsertContacts(ctx: Ctx) {
  const p = projectOf(ctx)
  const rows = Array.isArray(ctx.body) ? (ctx.body as Body[]) : []
  if (!rows.length) throw invalid('body: Too small: expected array to have >=1 items')
  const emails = rows.map((r) => lower(str(r, 'email'))).filter(Boolean)
  const twice = emails.find((e, i) => emails.indexOf(e) !== i)
  if (twice)
    throw new Refusal(409, 'duplicate_email', `An address is on more than one row: ${twice}`)
  return rows.map((row, i) => {
    const email = lower(str(row, 'email')) || null
    const linkedin = str(row, 'linkedinUrl')?.replace(/\/$/, '') ?? null
    if (!email && !linkedin) throw invalid(`${i}: a contact needs an email or a LinkedIn profile`)
    let c = ctx.state.contacts.find(
      (x) =>
        x.projectId === p.id &&
        ((email && x.email === email) || (linkedin && x.linkedin === linkedin)),
    )
    const created = !c
    const [first, ...rest] = (str(row, 'fullName') ?? '').split(' ')
    const person = findPerson(ctx.sc, {
      email: email ?? '',
      linkedin_url: linkedin ?? '',
      first_name: str(row, 'firstName') ?? first ?? '',
      last_name: str(row, 'lastName') ?? rest.join(' '),
      domain: str(row, 'companyDomain') ?? email?.split('@')[1] ?? '',
    })
    const domain = lower(str(row, 'companyDomain')) || email?.split('@')[1] || person?.company || ''
    let company = ctx.state.companies.find((x) => x.projectId === p.id && x.domain === domain)
    if (!company && domain) {
      company = {
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx),
        domain,
        name: domain,
        country: null,
        employees: null,
        industry: null,
        facts: {},
        linkedin: null,
      }
      ctx.state.companies.push(company)
    }
    if (!c) {
      c = {
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx),
        companyId: company?.id ?? null,
        first: null,
        last: null,
        title: null,
        email: null,
        emailStatus: null,
        linkedin: null,
        personKey: null,
        facts: {},
        referredBy: null,
      }
      ctx.state.contacts.push(c)
    }
    c.first = str(row, 'firstName') ?? (first || c.first)
    c.last = str(row, 'lastName') ?? (rest.join(' ') || c.last)
    c.title = str(row, 'title') ?? c.title
    if (email) c.email = email
    if (linkedin) c.linkedin = linkedin
    if (str(row, 'emailStatus')) c.emailStatus = str(row, 'emailStatus')!
    if (!c.companyId && company) c.companyId = company.id
    c.personKey = c.personKey ?? person?.key ?? null
    const warnings: string[] = []
    if (email && company && email.split('@')[1] !== company.domain)
      warnings.push(
        `${email} is not at the company's domain ${company.domain}: the person may work elsewhere now. Check it before enrolling`,
      )
    if (!c.first) warnings.push('saved without a first name: copy cannot greet them')
    return {
      id: c.id,
      email: c.email,
      linkedinUrl: c.linkedin,
      created,
      ...(warnings.length ? { warnings } : {}),
    }
  })
}

function checkAddress(ctx: Ctx) {
  const c = ownRow(
    ctx,
    ctx.state.contacts.find((x) => x.id === ctx.params.id),
    'That contact',
  )
  const address = need(ctx.body, 'address').toLowerCase()
  const reason = str(ctx.body, 'reason') ?? 'bounce_replacement'
  const earlier = ctx.state.addressChecks.filter((a) => a.contactId === c.id)
  if (
    reason === 'bounce_replacement' &&
    earlier.length >= 3 &&
    !earlier.some((a) => a.address === address)
  )
    throw new Refusal(
      409,
      'too_many_guesses',
      '3 addresses were already checked for this contact',
      'Let the lead go, or find the address another way',
    )
  // The engine's verifier while Bouncer has credits, as the universe's always has.
  const said = bouncerVerdict(ctx.sc, address).status
  const status = said === 'deliverable' ? 'valid' : said === 'undeliverable' ? 'invalid' : 'unknown'
  const check = {
    id: id(ctx),
    projectId: c.projectId,
    createdAt: nowIso(ctx),
    contactId: c.id,
    address,
    reason,
    status: status as 'valid',
  }
  ctx.state.addressChecks.push(check)
  ctx.state.spend.push({
    id: id(ctx),
    projectId: c.projectId,
    createdAt: nowIso(ctx),
    provider: 'bouncer',
    operation: 'verification',
    usd: 0.0056,
    note: null,
  })
  let addressSet = false
  if (lower(c.email) === address) c.emailStatus = status
  else if (!c.email && status === 'valid') {
    c.email = address
    c.emailStatus = 'valid'
    addressSet = true
  }
  return {
    id: check.id,
    address,
    provider: 'bouncer',
    status,
    ...(addressSet ? { addressSet: true } : {}),
  }
}

function replaceAddress(ctx: Ctx) {
  const c = ownRow(
    ctx,
    ctx.state.contacts.find((x) => x.id === ctx.params.id),
    'That contact',
  )
  const address = need(ctx.body, 'address').toLowerCase()
  const confirmed = ctx.state.addressChecks.some(
    (a) => a.contactId === c.id && a.address === address && a.status === 'valid',
  )
  if (!confirmed)
    throw new Refusal(
      409,
      'not_confirmed',
      `${address} has not been confirmed for this contact`,
      `bh address check ${c.id} --address ${address}`,
    )
  c.email = address
  c.emailStatus = 'valid'
  let resent: string | null = null
  for (const e of ctx.state.enrollments.filter((x) => x.contactId === c.id)) {
    if (e.stuck === 'bounced') {
      e.stuck = null
      // The bounced step goes again to the new address on the next send day.
      e.sent = e.sent.filter((pos) => pos !== e.bouncedStep)
      e.bouncedStep = null
      if (e.status === 'stopped' && e.stopReason === 'bounced') {
        e.status = 'active'
        e.stopReason = null
      }
      resent = e.id
    }
  }
  for (const t of ctx.state.tasks)
    if (t.status === 'open' && t.kind === 'bounce' && t.body?.includes(c.id)) {
      t.status = 'done'
      t.closedAt = nowIso(ctx)
      t.closeNote = `replaced with ${address}`
    }
  return { contactId: c.id, address, resent, undoUntil: nowIso(ctx, 1) }
}

function phoneRow(ctx: Ctx, ph: Ctx['state']['phones'][number], rank: number) {
  return {
    id: ph.id,
    contactId: ph.contactId,
    e164: ph.number,
    extension: null,
    kind: ph.kind,
    source: ph.source,
    confidence: null,
    state: ph.state,
    invalidReason: null,
    rank,
    onDnc: false,
    lookup: null,
    registryHold: null,
    registryCheckedAt: null,
    kindHold: null,
    anyKind: null,
  }
}

function addPhonesRoute(ctx: Ctx) {
  const p = projectOf(ctx)
  const rows = Array.isArray(ctx.body) ? (ctx.body as Body[]) : []
  let added = 0
  let already = 0
  const invalidRows: { row: number; number: string; why: string }[] = []
  const phones: { id: string; contactId: string; e164: string }[] = []
  rows.forEach((row, i) => {
    const contact = ctx.state.contacts.find((c) => c.id === row.contactId && c.projectId === p.id)
    const number = String(row.number ?? '').replace(/[^\d+]/g, '')
    if (!contact)
      return invalidRows.push({ row: i + 1, number, why: 'not a contact of this project' })
    if (!/^\+\d{8,15}$/.test(number))
      return invalidRows.push({
        row: i + 1,
        number,
        why: 'not a phone number in international form (+1…)',
      })
    if (ctx.state.phones.some((x) => x.contactId === contact.id && x.number === number))
      return already++
    const phone = {
      id: id(ctx),
      projectId: p.id,
      createdAt: nowIso(ctx),
      contactId: contact.id,
      number,
      kind: str(row, 'kind') ?? 'other',
      source: str(row, 'source') ?? 'manual',
      state: 'active' as const,
    }
    ctx.state.phones.push(phone)
    phones.push({ id: phone.id, contactId: contact.id, e164: number })
    added++
  })
  return { added, already, dnc: 0, refused: invalidRows.length, invalid: invalidRows, phones }
}

function spendAnswer(ctx: Ctx) {
  const p = projectOf(ctx)
  const rows = new Map<
    string,
    { provider: string; operation: string; usd: number; units: number }
  >()
  for (const s of ctx.state.spend.filter((x) => x.projectId === p.id)) {
    const key = `${s.provider}/${s.operation}`
    const row = rows.get(key) ?? { provider: s.provider, operation: s.operation, usd: 0, units: 0 }
    row.usd += s.usd
    row.units += 1
    rows.set(key, row)
  }
  const total = [...rows.values()].reduce((n, r) => n + r.usd, 0)
  const verified = ctx.state.contacts.filter(
    (c) => c.projectId === p.id && c.emailStatus === 'valid',
  ).length
  return {
    from: `${nowIso(ctx).slice(0, 7)}-01T00:00:00.000Z`,
    to: nowIso(ctx),
    totalUsd: Math.round(total * 100) / 100,
    rows: [...rows.values()]
      .sort((a, b) => b.usd - a.usd)
      .map((r) => ({
        provider: r.provider,
        operation: r.operation,
        costUsd: r.usd.toFixed(6),
        units: String(r.units),
        rows: String(r.units),
        results: null,
        chargedCents: null,
      })),
    perLead: {
      verifiedLeads: verified,
      usd: Math.round(total * 100) / 100,
      usdPerLead: verified ? Math.round((total / verified) * 100) / 100 : null,
      steps: [...rows.values()].map((r) => ({
        provider: r.provider,
        operation: r.operation,
        usd: Math.round(r.usd * 100) / 100,
        usdPerLead: verified ? Math.round((r.usd / verified) * 100) / 100 : null,
      })),
      limitUsd: null,
    },
    // The mock's phones are in at once: none is still to be delivered.
    pending: [],
    // The mock's sourcing pays Apollo for nobody it does not keep.
    apolloPaid: [],
    balances: [],
  }
}

export const sourcingRoutes: Route[] = [
  // Personas and segments
  [
    'GET',
    '/projects/:slug/personas',
    (ctx) => {
      const p = projectOf(ctx)
      const all = ctx.query.get('all') === '1'
      return ctx.state.personas
        .filter((x) => x.projectId === p.id && (all || x.status === 'active'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((x) => personaRow(ctx, x))
    },
  ],
  ['POST', '/projects/:slug/personas', upsertPersona],
  [
    'PATCH',
    '/personas/:id',
    (ctx) => {
      const persona = ownRow(
        ctx,
        ctx.state.personas.find((x) => x.id === ctx.params.id),
        'That persona',
      )
      if (!Object.keys(ctx.body).length) throw invalid('Nothing to change')
      for (const key of ['titles', 'excludedTitles', 'seniorities', 'departments'])
        if (list(ctx.body, key)) persona.data[key] = list(ctx.body, key)
      if (str(ctx.body, 'name')) persona.name = str(ctx.body, 'name')!
      if (str(ctx.body, 'description')) persona.data.description = str(ctx.body, 'description')
      if (str(ctx.body, 'searchHints')) persona.data.searchHints = str(ctx.body, 'searchHints')
      const row = personaRow(ctx, persona)
      return {
        id: row.id,
        name: row.name,
        status: row.status,
        retiredAt: null,
        description: row.description,
        titles: row.titles,
        excludedTitles: row.excludedTitles,
        seniorities: row.seniorities,
        departments: row.departments,
        searchHints: row.searchHints,
      }
    },
  ],
  [
    'GET',
    '/projects/:slug/segments',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.segments
        .filter((s) => s.projectId === p.id)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => segmentRow(ctx, s))
    },
  ],
  ['POST', '/projects/:slug/segments', (ctx) => upsertSegment(ctx)],
  [
    'PATCH',
    '/segments/:id',
    (ctx) =>
      upsertSegment(
        ctx,
        ownRow(
          ctx,
          ctx.state.segments.find((x) => x.id === ctx.params.id),
          'That segment',
        ),
      ),
  ],

  // Sources and searches
  [
    'GET',
    '/projects/:slug/sources',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.sources
        .filter((s) => s.projectId === p.id)
        .map((s) => ({
          id: s.id,
          segment: ctx.state.segments.find((x) => x.id === s.data.segmentId)?.name ?? '',
          kind: s.kind,
          name: s.name,
          status: (s.data.status as string) ?? 'active',
          provider: (s.data.provider as string) ?? null,
          query: (s.data.query as object) ?? null,
          instructions: (s.data.instructions as string) ?? null,
          cursor: (s.data.cursor as string) ?? null,
          estimatedCompanies: (s.data.estimatedCompanies as number) ?? null,
          found: 0,
          qualified: 0,
          disqualified: 0,
          searches: 0,
          searchCostUsd: 0,
          searchChargedCents: 0,
          lastSearchAt: null,
        }))
    },
  ],
  [
    'POST',
    '/segments/:id/sources',
    (ctx) => {
      const s = ownRow(
        ctx,
        ctx.state.segments.find((x) => x.id === ctx.params.id),
        'That segment',
      )
      const name = need(ctx.body, 'name')
      const kind = need(ctx.body, 'kind')
      let source = ctx.state.sources.find((x) => x.data.segmentId === s.id && x.name === name)
      if (!source) {
        source = {
          id: id(ctx),
          projectId: s.projectId,
          createdAt: nowIso(ctx),
          name,
          kind,
          data: { segmentId: s.id },
        }
        ctx.state.sources.push(source)
      }
      Object.assign(source.data, {
        provider: str(ctx.body, 'provider') ?? null,
        query: ctx.body.query ?? null,
        instructions: str(ctx.body, 'instructions') ?? null,
      })
      return { id: source.id, name, kind, status: 'active', estimatedCompanies: null }
    },
  ],
  [
    'PATCH',
    '/sources/:id',
    (ctx) => {
      // bh source update: a rename keeps the id; status, cursor, instructions and the estimate
      // change as the engine's research routes change them.
      const source = ownRow(
        ctx,
        ctx.state.sources.find((x) => x.id === ctx.params.id),
        'That source',
      )
      const b = ctx.body
      const status = str(b, 'status')
      if (status && !['active', 'paused', 'exhausted'].includes(status))
        throw invalid(`status is active, paused or exhausted, not ${status}`, 'bh source update')
      const name = str(b, 'name')
      if (
        name &&
        ctx.state.sources.some(
          (x) =>
            x.id !== source.id && x.data.segmentId === source.data.segmentId && x.name === name,
        )
      )
        throw new Refusal(
          409,
          'conflict',
          `The segment already has a source named ${name}`,
          'Pick another name',
        )
      const touched = ['name', 'status', 'cursor', 'instructions', 'estimatedCompanies'].filter(
        (k) => b[k] !== undefined,
      )
      if (!touched.length)
        throw invalid('Nothing to change', 'bh source update <id> --status paused')
      if (name) source.name = name
      if (status) source.data.status = status
      for (const k of ['cursor', 'instructions', 'estimatedCompanies'])
        if (b[k] !== undefined) source.data[k] = b[k]
      return {
        id: source.id,
        name: source.name,
        status: (source.data.status as string) ?? 'active',
        cursor: (source.data.cursor as string) ?? null,
        estimatedCompanies: (source.data.estimatedCompanies as number) ?? null,
      }
    },
  ],
  [
    'POST',
    '/projects/:slug/searches',
    (ctx) => {
      const p = projectOf(ctx)
      const kind = need(ctx.body, 'kind')
      if (kind === 'companies' && !str(ctx.body, 'sourceId'))
        throw invalid('A company search names its source (sourceId)', 'bh sources lists them')
      if (kind === 'contacts' && !str(ctx.body, 'strategyId') && !str(ctx.body, 'segmentId'))
        throw invalid(
          'A contact search names its strategy (strategyId), or — sizing before a strategy exists — its segment (segmentId)',
        )
      const callIds = Array.isArray(ctx.body.callIds) ? (ctx.body.callIds as string[]) : []
      const cost = ctx.state.providerCalls
        .filter((c) => c.projectId === p.id && callIds.includes(c.id))
        .reduce((n, c) => n + c.costUsd, 0)
      return { id: id(ctx), costUsd: cost.toFixed(6) }
    },
  ],

  // Providers
  [
    'GET',
    '/providers',
    () =>
      CATALOG.map((c) => ({
        name: c.name,
        configured: true,
        baseUrl: `https://training.${c.name}.example`,
        docs: `https://training.${c.name}.example/docs`,
        agentMayCall: c.name === 'bouncer' || c.name === 'quickemailverification',
        off: null,
        ...(c.usd ? { usdPerCredit: c.usd, creditsLeft: 5000, creditsLeftAt: null } : {}),
        endpoints: c.endpoints.map(
          ([method, path, operation, perCallUsd, perResultUsd, guardRepeats, what]) => ({
            method,
            path,
            what,
            operation,
            perCallUsd,
            perResultUsd,
            guardRepeats,
          }),
        ),
      })),
  ],
  ['POST', '/providers/:name/call', callProvider],
  [
    'GET',
    '/projects/:slug/provider-calls',
    (ctx) => {
      const p = projectOf(ctx)
      const provider = ctx.query.get('provider')
      const path = ctx.query.get('path')?.replace(/^\/+|\/+$/g, '')
      const calls = ctx.state.providerCalls
        .filter(
          (c) =>
            c.projectId === p.id &&
            (!provider || c.provider === provider) &&
            (path === undefined || c.endpoint.replace(/^\/+|\/+$/g, '') === path),
        )
        .toReversed()
        .slice(0, Number(ctx.query.get('limit') ?? 50))
      return {
        calls: calls.map((c) => ({
          id: c.id,
          at: c.createdAt,
          provider: c.provider,
          method: c.method,
          endpoint: c.endpoint,
          status: c.status,
          results: c.results,
          costUsd: c.costUsd.toFixed(6),
          credits: c.credits === null ? null : String(c.credits),
          strategyId: null,
          segmentId: null,
          sourceId: null,
          searchId: null,
          asked: JSON.stringify(c.params).slice(0, 400),
          answer: 'kept',
        })),
        nextCursor: null,
      }
    },
  ],
  [
    'GET',
    '/provider-calls/:id',
    (ctx) => {
      const c = ownRow(
        ctx,
        ctx.state.providerCalls.find((x) => x.id === ctx.params.id),
        'That call',
      )
      return {
        id: c.id,
        provider: c.provider,
        method: c.method,
        endpoint: c.endpoint,
        params: c.params,
        at: c.createdAt,
        status: c.status,
        results: c.results,
        costUsd: c.costUsd.toFixed(6),
        credits: c.credits === null ? null : String(c.credits),
        creditsLeft: null,
        response: c.response,
        deliveries: [],
      }
    },
  ],

  // Companies and verdicts
  ['POST', '/projects/:slug/companies', upsertCompanies],
  ['POST', '/segments/:id/companies', judge],
  [
    'GET',
    '/segments/:id/companies',
    (ctx) => {
      const s = ownRow(
        ctx,
        ctx.state.segments.find((x) => x.id === ctx.params.id),
        'That segment',
      )
      const want = ctx.query.get('status')
      const rows = ctx.state.verdicts
        .filter((v) => v.segmentId === s.id)
        .map((v) => {
          const c = ctx.state.companies.find((x) => x.id === v.companyId)!
          const status = v.verdict === 'qualified' ? 'qualified' : 'disqualified'
          return {
            id: c.id,
            domain: c.domain,
            name: c.name,
            country: c.country,
            industry: c.industry,
            employeeCount: c.employees,
            linkedinUrl: c.linkedin,
            status,
            waitingOn: null,
            reason: v.reason,
            evidence: [],
            exclusionId: null,
            exclusion: null,
            searchId: null,
            questionId: null,
            question: null,
            signal: {},
            checkedAt: v.createdAt,
            source: null,
            verdicts: 1,
            judgedBy: ctx.state.person.name,
            judgedVia: 'api',
          }
        })
        .filter((r) => !want || r.status === want)
      const count = (st: string) => rows.filter((r) => r.status === st).length
      return {
        companies: rows,
        total: rows.length,
        counts: {
          all: rows.length,
          new: 0,
          qualified: count('qualified'),
          disqualified: count('disqualified'),
          fact: 0,
          client: 0,
        },
        limit: 100,
        offset: 0,
      }
    },
  ],

  // Contacts, addresses, phones
  ['POST', '/projects/:slug/contacts', upsertContacts],
  ['POST', '/contacts/:id/address-checks', checkAddress],
  [
    'GET',
    '/contacts/:id/address-checks',
    (ctx) =>
      ctx.state.addressChecks
        .filter((a) => a.contactId === ctx.params.id)
        .map((a) => ({
          id: a.id,
          address: a.address,
          provider: 'bouncer',
          reason: a.reason,
          status: a.status,
          requestedAt: a.createdAt,
          resultAt: a.createdAt,
        })),
  ],
  [
    'POST',
    '/projects/:slug/address-checks/collect',
    (ctx) => (projectOf(ctx), { pending: 0, settled: 0 }),
  ],
  ['POST', '/contacts/:id/replace-address', replaceAddress],
  [
    'GET',
    '/contacts/:id/phones',
    (ctx) => {
      const c = ownRow(
        ctx,
        ctx.state.contacts.find((x) => x.id === ctx.params.id),
        'That contact',
      )
      return ctx.state.phones
        .filter((x) => x.contactId === c.id)
        .map((x, i) => phoneRow(ctx, x, i + 1))
    },
  ],
  ['POST', '/projects/:slug/phones', addPhonesRoute],

  // Spend
  ['GET', '/projects/:slug/spend', spendAnswer],
  [
    'POST',
    '/projects/:slug/spend',
    (ctx) => {
      const p = projectOf(ctx)
      const row = {
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx),
        provider: need(ctx.body, 'provider'),
        operation: need(ctx.body, 'operation'),
        usd: Number(ctx.body.costUsd ?? 0),
        note: str(ctx.body, 'note') ?? null,
      }
      ctx.state.spend.push(row)
      return {
        id: row.id,
        provider: row.provider,
        operation: row.operation,
        costUsd: row.usd.toFixed(6),
        at: row.createdAt,
      }
    },
  ],
]
