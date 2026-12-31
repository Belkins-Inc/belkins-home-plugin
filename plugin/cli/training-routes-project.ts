import { ymdOf } from './training-ids.ts'
import {
  type Body,
  conflict,
  type Ctx,
  id,
  invalid,
  lower,
  need,
  notFound,
  nowIso,
  ownRow,
  projectOf,
  Refusal,
  type Route,
  str,
} from './training-http.ts'
import { brokenBy, dncEntryFor } from './training-rules.ts'
import type { Dnc, Project } from './training-state.ts'
import {
  goalProgress,
  hypothesisRow,
  managerId,
  noteRow,
  people,
  projectRow,
  taskRow,
  userName,
} from './training-view.ts'

// The project and its memory: who is asking, projects, the client's company, notes, questions,
// goals, exclusions, do-not-contact, tasks, hand-overs, the client's Slack messages, hypotheses and
// issues (apps/engine/src/modules/{projects,notes,research,compliance,tasks,client,hypotheses}).

const NOTE_KINDS = ['decision', 'insight', 'client_feedback', 'rule', 'todo']
const EXCLUSION_KINDS = [
  'country',
  'country_outside',
  'industry',
  'business_model',
  'employees_below',
  'employees_above',
  'rating_above',
  'other',
]
const DNC_REASONS = [
  'unsubscribed',
  'complaint',
  'bounced',
  'competitor',
  'existing_customer',
  'client_request',
  'registry',
  'crm',
  'other',
]

const enumRefusal = (key: string, values: string[]) =>
  invalid(`${key}: Invalid option: expected one of ${values.map((v) => `"${v}"`).join('|')}`)

function me(ctx: Ctx) {
  return {
    id: ctx.state.person.id,
    email: ctx.state.person.email,
    isAdmin: false,
    via: 'api',
    tokenKind: 'person',
    organisationId: ctx.state.orgId,
    slackUserId: null,
    slackAccounts: [],
    meteredOnly: false,
    accountUrl: null,
    opsUrl: null,
    webUrl: null,
  }
}

const projectListRow = (ctx: Ctx, p: Project) => ({
  id: p.id,
  slug: p.slug,
  name: p.name,
  status: p.status,
  timezone: p.timezone,
  organisation: ctx.sc.agency.org,
  owner: userName(ctx.state, ctx.sc, p.createdBy),
  mine: p.createdBy === ctx.state.person.id,
  toApprove: ctx.state.replies.filter((r) => r.projectId === p.id && r.status === 'draft').length,
})

function createProject(ctx: Ctx) {
  const slug = need(ctx.body, 'slug')
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug))
    throw invalid('slug: lowercase letters, digits and dashes')
  const name = need(ctx.body, 'name')
  if (ctx.state.projects.some((p) => p.slug === slug))
    throw conflict(
      `Project "${slug}" already exists`,
      'Work in that project (bh projects lists them), or give the new one another name',
    )
  const project: Project = {
    id: id(ctx),
    slug,
    name,
    clientName: str(ctx.body, 'clientName') ?? name,
    timezone: str(ctx.body, 'timezone') ?? 'UTC',
    status: 'active',
    brief: null,
    createdAt: nowIso(ctx),
    createdBy: ctx.state.person.id,
    companyDetails: ctx.body.companyDetails
      ? companyDetails(ctx.body.companyDetails as Body)
      : null,
    replyCc: null,
  }
  ctx.state.projects.push(project)
  return {
    id: project.id,
    slug,
    name,
    clientName: project.clientName,
    status: 'active',
    timezone: project.timezone,
    agentEnabled: false,
    ownTenants: true,
    egress: null,
    organisation: ctx.sc.agency.org,
    link: null,
  }
}

/** The client's company as the engine keeps it: checked as company-details.ts checks it. */
function companyDetails(body: Body) {
  const legalName = need(body, 'legalName')
  const address = (body.address ?? {}) as Body
  const contact = (body.contact ?? {}) as Body
  const lines = Array.isArray(address.lines) ? (address.lines as string[]) : []
  if (!lines.length) throw invalid('address.lines: Too small: expected array to have >=1 items')
  const phone = str(body, 'phone')
  if (phone && !/^\+?[0-9][0-9 ().-]{5,}$/.test(phone))
    throw invalid('phone: A phone number: digits, an optional + and spaces')
  const website = str(body, 'website')
    ?.replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
  return {
    legalName,
    ...(website ? { website: website.toLowerCase() } : {}),
    address: {
      lines,
      city: need(address, 'city'),
      ...(str(address, 'region') ? { region: str(address, 'region') } : {}),
      postalCode: need(address, 'postalCode'),
      country: need(address, 'country').toUpperCase(),
    },
    ...(phone ? { phone } : {}),
    contact: {
      firstName: need(contact, 'firstName'),
      lastName: need(contact, 'lastName'),
      ...(str(contact, 'email') ? { email: str(contact, 'email')!.toLowerCase() } : {}),
      ...(str(contact, 'phone') ? { phone: str(contact, 'phone') } : {}),
    },
  }
}

function companyDetailsAnswer(p: Project) {
  const d = p.companyDetails as Record<string, unknown> | null
  const has = (key: string) => !!d && d[key] !== undefined
  const missing = (fields: string[]) => fields.filter((f) => !has(f))
  // The training's organisation chose its owner for the providers' mail (bh org tenant-contact).
  return {
    ownTenants: true,
    details: d,
    notices: { email: 'owner@training.test', name: 'The owner', from: 'owner' },
    missing: {
      google: missing(['legalName', 'address', 'contact']),
      microsoft: missing(['legalName', 'website', 'address', 'phone', 'contact']),
    },
    fixed: [],
  }
}

function addNote(ctx: Ctx) {
  const p = projectOf(ctx)
  const kind = need(ctx.body, 'kind')
  if (!NOTE_KINDS.includes(kind)) throw enumRefusal('kind', NOTE_KINDS)
  const title = need(ctx.body, 'title')
  if (title.length > 200) throw invalid('title: Too big: expected string to have <=200 characters')
  const supersedes = Array.isArray(ctx.body.supersedes) ? (ctx.body.supersedes as string[]) : []
  const old = supersedes.map((s) =>
    ctx.state.notes.find((n) => n.projectId === p.id && n.id === s && !n.supersededBy),
  )
  if (old.some((n) => !n)) throw notFound('A note to supersede (or it is already superseded)')
  const note = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    kind,
    title,
    body: str(ctx.body, 'body') ?? null,
    supersededBy: null,
    supersedes,
    by: ctx.state.person.id,
  }
  for (const n of old) n!.supersededBy = note.id
  ctx.state.notes.push(note)
  return { id: note.id, kind, title, createdAt: note.createdAt }
}

function addQuestion(ctx: Ctx) {
  const p = projectOf(ctx)
  const question = need(ctx.body, 'question')
  if (question.length < 5)
    throw invalid('question: Too small: expected string to have >=5 characters')
  const asked = ctx.body.asked === true
  const q = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    body: question,
    note: str(ctx.body, 'context') ?? null,
    status: (asked ? 'asked' : 'open') as 'asked' | 'open',
    askedAt: asked ? nowIso(ctx) : null,
    answer: null,
    answeredAt: null,
    answerDue: asked ? ctx.state.day + 1 : null,
    pendingLater: false,
    threadId: str(ctx.body, 'threadId') ?? null,
  }
  ctx.state.questions.push(q)
  return { id: q.id, status: q.status }
}

const questionRow = (ctx: Ctx, q: Ctx['state']['questions'][number]) => ({
  id: q.id,
  question: q.body,
  context: q.note,
  status: q.status,
  askedAt: q.askedAt,
  answer: q.answer,
  answeredAt: q.answeredAt,
  slackRef: null,
  createdAt: q.createdAt,
  threads: q.threadId ? [q.threadId] : [],
})

function setGoal(ctx: Ctx) {
  const p = projectOf(ctx)
  const month = ctx.params.month!
  if (!/^\d{4}-\d{2}$/.test(month)) throw invalid('month: YYYY-MM')
  const target = ctx.body.meetingsTarget
  if (typeof target !== 'number' || !Number.isInteger(target) || target <= 0)
    throw invalid(
      `meetingsTarget: Invalid input: expected number, received ${target === null ? 'null' : typeof target}`,
    )
  const counts = (str(ctx.body, 'counts') ?? 'qualified') as 'held' | 'qualified' | 'booked'
  const existing = ctx.state.goals.find((g) => g.projectId === p.id && g.month === month)
  if (existing) Object.assign(existing, { target, counts })
  else
    ctx.state.goals.push({
      id: id(ctx),
      projectId: p.id,
      createdAt: nowIso(ctx),
      month,
      target,
      counts,
    })
  return goalProgress(ctx.state, ctx.sc, p.id, month)
}

function addExclusion(ctx: Ctx) {
  const p = projectOf(ctx)
  const kind = need(ctx.body, 'kind')
  if (!EXCLUSION_KINDS.includes(kind)) throw enumRefusal('kind', EXCLUSION_KINDS)
  let value = need(ctx.body, 'value')
  if (kind === 'country' || kind === 'country_outside')
    value = value
      .split(',')
      .map((v) => v.trim().toUpperCase())
      .filter(Boolean)
      .join(',')
  const note = str(ctx.body, 'note') ?? null
  let x = ctx.state.exclusions.find(
    (e) => e.projectId === p.id && e.kind === kind && e.value === value,
  )
  if (x) x.note = note
  else {
    x = { id: id(ctx), projectId: p.id, createdAt: nowIso(ctx), kind, value, note }
    ctx.state.exclusions.push(x)
  }
  const qualifiedThatBreakIt = ctx.state.verdicts
    .filter((v) => v.projectId === p.id && v.verdict === 'qualified')
    .flatMap((v) => {
      const company = ctx.state.companies.find((c) => c.id === v.companyId)
      return company && brokenBy(ctx.state, p.id, company).some((b) => b.id === x.id)
        ? [
            {
              domain: company.domain,
              segment: ctx.state.segments.find((s) => s.id === v.segmentId)?.name ?? '',
            },
          ]
        : []
    })
  return { id: x.id, kind, value, note, qualifiedThatBreakIt }
}

function dncValue(kind: string, raw: string): string {
  const value = raw.trim().toLowerCase()
  if (value.length < 3) throw invalid('value: Too small: expected string to have >=3 characters')
  if (kind === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value))
    throw invalid(`${value}: not an email address`, 'An address: ann@acme.com')
  if (kind === 'domain' && !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(value.replace(/^@/, '')))
    throw invalid(`${value}: not a domain`, 'A domain: acme.com')
  return kind === 'domain' ? value.replace(/^@/, '') : value
}

/** One do-not-contact entry added (or found there already); live leads it covers stop. */
function addDnc(ctx: Ctx, projectId: string, body: Body): { entry: Dnc; already: boolean } {
  const kind = need(body, 'kind')
  const reason = need(body, 'reason')
  if (!DNC_REASONS.includes(reason)) throw enumRefusal('reason', DNC_REASONS)
  const value = dncValue(kind, need(body, 'value'))
  const found = ctx.state.dnc.find((d) => d.projectId === projectId && d.value === value)
  if (found) return { entry: found, already: true }
  const entry: Dnc = {
    id: id(ctx),
    projectId,
    createdAt: nowIso(ctx),
    kind: kind as Dnc['kind'],
    value,
    reason,
    note: str(body, 'note') ?? null,
  }
  ctx.state.dnc.push(entry)
  return { entry, already: false }
}

/** Live leads a new entry covers are stopped, as the engine does (the count `stopped` says). */
function stopCovered(ctx: Ctx, projectId: string): number {
  let stopped = 0
  for (const e of ctx.state.enrollments) {
    if (e.projectId !== projectId || !['active', 'scheduled', 'paused'].includes(e.status)) continue
    const c = ctx.state.contacts.find((x) => x.id === e.contactId)
    const company = ctx.state.companies.find((x) => x.id === c?.companyId)
    const hit = [c?.email, company?.domain, c?.linkedin].some(
      (v) => v && dncEntryFor(ctx.state, projectId, v),
    )
    if (hit) {
      e.status = 'stopped'
      e.stopReason = 'dnc'
      stopped++
    }
  }
  return stopped
}

const dncRow = (ctx: Ctx, d: Dnc) => ({
  id: d.id,
  kind: d.kind,
  value: d.value,
  reason: d.reason,
  note: d.note,
  everyProject: false,
  addedAt: d.createdAt,
  addedBy: ctx.state.person.email,
  addedVia: 'api',
})

function openTask(ctx: Ctx) {
  const p = projectOf(ctx)
  const title = need(ctx.body, 'title')
  const assignee = str(ctx.body, 'assignee')
  if (assignee && !people(ctx.state, ctx.sc).some((x) => x.email === lower(assignee)))
    throw notFound(`Nobody who may reach the project is at ${assignee}`)
  const t = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    title,
    body: str(ctx.body, 'body') ?? null,
    assignee: assignee ? lower(assignee) : ctx.state.person.email,
    due: str(ctx.body, 'dueAt') ?? null,
    priority: (str(ctx.body, 'priority') ?? 'normal') as 'normal' | 'urgent',
    doneWhen: str(ctx.body, 'doneWhen') ?? null,
    status: 'open' as const,
    closedAt: null,
    closeNote: null,
    kind: null,
    by: ctx.state.person.id,
  }
  ctx.state.tasks.push(t)
  return { id: t.id, title, priority: t.priority, dueAt: t.due, status: 'open' }
}

function handleClientMessage(ctx: Ctx) {
  const m = ownRow(
    ctx,
    ctx.state.clientMessages.find((x) => x.id === ctx.params.id),
    'That client message',
  )
  const as = need(ctx.body, 'as')
  if (!['note', 'answer', 'task', 'nothing'].includes(as))
    throw enumRefusal('as', ['note', 'answer', 'task', 'nothing'])
  if (m.handledAs) throw conflict(`That message was handled already, as ${m.handledAs}`)
  let ref = str(ctx.body, 'ref') ?? null
  if ((as === 'answer' || as === 'task') && !ref)
    throw invalid('ref: an answer names its question and a task names itself (ref)')
  if (as === 'note' && !ref) {
    const firstLine = m.text.split('\n').find((l) => l.trim()) ?? m.text
    const note = {
      id: id(ctx),
      projectId: m.projectId,
      createdAt: nowIso(ctx),
      kind: 'client_feedback',
      title:
        str(ctx.body, 'title') ??
        (firstLine.length > 200 ? `${firstLine.slice(0, 199)}…` : firstLine),
      body: `${m.text}\n\n${m.from} in Slack, ${ymdOf(ctx.sc.start, ctx.state.day)}: https://slack.com/archives/C0TRAINING/p${m.id.replace(/-/g, '').slice(0, 16)}`,
      supersededBy: null,
      supersedes: [],
      by: ctx.state.person.id,
    }
    ctx.state.notes.push(note)
    ref = note.id
  }
  if (as === 'answer') {
    const q = ctx.state.questions.find(
      (x) =>
        x.id === ref &&
        x.projectId === m.projectId &&
        (x.status === 'open' || x.status === 'asked'),
    )
    if (!q) throw notFound("An open question with that id in the message's project")
    Object.assign(q, { status: 'answered', answer: m.text, answeredAt: nowIso(ctx) })
  }
  if (as === 'task' && !ctx.state.tasks.some((t) => t.id === ref && t.projectId === m.projectId))
    throw notFound("That task in the message's project")
  m.handledAs = as
  m.handledAt = nowIso(ctx)
  m.ref = ref
  return { id: m.id, handledAs: as, ref }
}

function clientMessageRow(ctx: Ctx, m: Ctx['state']['clientMessages'][number]) {
  return {
    id: m.id,
    channelId: 'C0TRAINING',
    ts: String(Date.parse(m.createdAt) / 1000),
    threadTs: null,
    slackUserId: 'U0CLIENT',
    author: m.from,
    authorEmail: null,
    fromClient: true,
    unknownAuthor: false,
    text: m.text,
    files: [],
    postedAt: m.createdAt,
    editedAt: null,
    deletedAt: null,
    handledAt: m.handledAt,
    handledAs: m.handledAs,
    handledRef: m.ref,
    handledVia: m.handledAs ? 'api' : null,
    handledBy: m.handledAs ? ctx.state.person.name : null,
    raw: m.text,
    link: `https://slack.com/archives/C0TRAINING/p${m.id.replace(/-/g, '').slice(0, 16)}`,
  }
}

const HYPOTHESIS_STATUSES = ['proposed', 'testing', 'confirmed', 'rejected', 'parked']

/** The move rules of apps/engine/src/modules/hypotheses/domain.ts, against the row as it would stand. */
function hypothesisRefusal(
  next: { status: string; metric: string | null; threshold: string | null; verdict: string | null },
  from: string | null,
) {
  if (next.status === 'testing' && from !== 'testing' && !(next.metric && next.threshold))
    return invalid(
      'A test says how it is judged before it starts',
      '--metric <what is measured> --threshold <what confirms it>',
    )
  if ((next.status === 'confirmed' || next.status === 'rejected') && !next.verdict)
    return invalid(
      `A ${next.status} hypothesis carries its verdict`,
      '--verdict <what the results showed, with figures>',
    )
  return null
}

function linkOf(ctx: Ctx, projectId: string, key: 'segmentId' | 'personaId' | 'strategyId') {
  const value = ctx.body[key]
  if (value === undefined) return undefined
  if (value === null) return null
  const rows =
    key === 'segmentId'
      ? ctx.state.segments
      : key === 'personaId'
        ? ctx.state.personas
        : ctx.state.strategies
  const what = key.replace('Id', '')
  if (!rows.some((r) => r.id === value && r.projectId === projectId))
    throw notFound(`No ${what} ${String(value)} in this project`)
  return value as string
}

function addHypothesis(ctx: Ctx) {
  const p = projectOf(ctx)
  const claim = need(ctx.body, 'claim')
  const status = str(ctx.body, 'status') ?? 'proposed'
  if (!HYPOTHESIS_STATUSES.includes(status)) throw enumRefusal('status', HYPOTHESIS_STATUSES)
  const row = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    claim,
    status: status as 'proposed',
    evidence: str(ctx.body, 'evidence') ?? null,
    by: ctx.state.person.id,
    updatedAt: null,
    metric: str(ctx.body, 'metric') ?? null,
    threshold: str(ctx.body, 'threshold') ?? null,
    verdict: str(ctx.body, 'verdict') ?? null,
    segmentId: linkOf(ctx, p.id, 'segmentId') ?? null,
    personaId: linkOf(ctx, p.id, 'personaId') ?? null,
    strategyId: linkOf(ctx, p.id, 'strategyId') ?? null,
    startedAt: status === 'testing' ? nowIso(ctx) : null,
    startedBy: status === 'testing' ? ctx.state.person.id : null,
    settledAt: null,
  }
  const refused = hypothesisRefusal(row, null)
  if (refused) throw refused
  ctx.state.hypotheses.push(row)
  return { ...hypothesisRow(ctx.state, ctx.sc, row), link: null }
}

function updateHypothesis(ctx: Ctx) {
  const h = ownRow(
    ctx,
    ctx.state.hypotheses.find((x) => x.id === ctx.params.id),
    'That hypothesis',
  )
  const keys = Object.keys(ctx.body).filter((k) => ctx.body[k] !== undefined)
  if (!keys.length) throw invalid('body: nothing to change')
  if (ctx.body.evidence !== undefined && ctx.body.addEvidence !== undefined)
    throw invalid('either evidence or addEvidence, not both')
  const status = str(ctx.body, 'status') ?? h.status
  if (!HYPOTHESIS_STATUSES.includes(status)) throw enumRefusal('status', HYPOTHESIS_STATUSES)
  const next = {
    status,
    metric: str(ctx.body, 'metric') ?? h.metric,
    threshold: str(ctx.body, 'threshold') ?? h.threshold,
    verdict: str(ctx.body, 'verdict') ?? h.verdict,
  }
  const refused = hypothesisRefusal(next, h.status)
  if (refused) throw refused
  const segmentId = linkOf(ctx, h.projectId, 'segmentId')
  const personaId = linkOf(ctx, h.projectId, 'personaId')
  const strategyId = linkOf(ctx, h.projectId, 'strategyId')
  if (segmentId !== undefined) h.segmentId = segmentId
  if (personaId !== undefined) h.personaId = personaId
  if (strategyId !== undefined) h.strategyId = strategyId
  if (str(ctx.body, 'claim')) h.claim = str(ctx.body, 'claim')!
  if (str(ctx.body, 'evidence')) h.evidence = str(ctx.body, 'evidence')!
  const add = str(ctx.body, 'addEvidence')
  if (add) {
    const line = `${ymdOf(ctx.sc.start, ctx.state.day)}: ${add}`
    h.evidence = h.evidence ? `${h.evidence}\n${line}` : line
  }
  if (status === 'testing' && h.status !== 'testing') {
    h.startedAt = nowIso(ctx)
    h.startedBy = ctx.state.person.id
  }
  if ((status === 'confirmed' || status === 'rejected') && h.status !== status)
    h.settledAt = nowIso(ctx)
  if (status !== 'confirmed' && status !== 'rejected' && h.verdict && !ctx.body.verdict) {
    next.verdict = null
    h.settledAt = null
  }
  Object.assign(h, next, { status, updatedAt: nowIso(ctx) })
  return { ...hypothesisRow(ctx.state, ctx.sc, h), link: null }
}

export const projectRoutes: Route[] = [
  ['GET', '/me', me],
  ['GET', '/health', () => ({ ok: true, training: true })],
  [
    'GET',
    '/orgs',
    (ctx) => [
      {
        id: ctx.state.orgId,
        slug: ctx.sc.agency.org,
        name: ctx.sc.agency.orgName,
        billing: 'external',
        role: 'member',
      },
    ],
  ],
  [
    'GET',
    '/projects',
    (ctx) =>
      ctx.state.projects
        .map((p) => projectListRow(ctx, p))
        .sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name)),
  ],
  ['POST', '/projects', createProject],
  ['GET', '/projects/:slug', (ctx) => projectRow(ctx.state, projectOf(ctx))],
  [
    'PATCH',
    '/projects/:slug',
    (ctx) => {
      const p = projectOf(ctx)
      if (typeof ctx.body.brief === 'string') p.brief = ctx.body.brief
      if (str(ctx.body, 'name')) p.name = str(ctx.body, 'name')!
      if (str(ctx.body, 'clientName')) p.clientName = str(ctx.body, 'clientName')!
      if (str(ctx.body, 'timezone')) p.timezone = str(ctx.body, 'timezone')!
      if (Array.isArray(ctx.body.replyCc)) p.replyCc = (ctx.body.replyCc as string[])[0] ?? null
      return projectRow(ctx.state, p)
    },
  ],
  // The training's client has no portal, so no brief of their own to read.
  [
    'GET',
    '/projects/:slug/client-brief',
    (ctx) => {
      projectOf(ctx)
      return { clientPortal: false, brief: null, draft: null, published: null, version: 0 }
    },
  ],
  ['GET', '/projects/:slug/company-details', (ctx) => companyDetailsAnswer(projectOf(ctx))],
  [
    'PUT',
    '/projects/:slug/company-details',
    (ctx) => {
      const p = projectOf(ctx)
      p.companyDetails = companyDetails(ctx.body)
      return companyDetailsAnswer(p)
    },
  ],
  [
    'PUT',
    '/orgs/:org/company-details',
    () => {
      throw new Refusal(
        409,
        'conflict',
        'An agency organisation keeps no company of its own: the client is a project’s',
        'bh company-details set --project <slug> …',
      )
    },
  ],

  // Notes
  ['POST', '/projects/:slug/notes', addNote],
  [
    'GET',
    '/projects/:slug/notes',
    (ctx) => {
      const p = projectOf(ctx)
      const kind = ctx.query.get('kind')
      const all = ctx.query.get('all') === 'true' || ctx.query.get('all') === '1'
      return ctx.state.notes
        .filter(
          (n) => n.projectId === p.id && (!kind || n.kind === kind) && (all || !n.supersededBy),
        )
        .reverse()
        .map((n) => ({
          ...noteRow(n),
          supersededAt: n.supersededBy ? n.createdAt : null,
          author: userName(ctx.state, ctx.sc, n.by),
          via: n.by === 'engine' ? 'engine' : 'api',
        }))
    },
  ],

  // Client questions
  ['POST', '/projects/:slug/questions', addQuestion],
  [
    'GET',
    '/projects/:slug/questions',
    (ctx) => {
      const p = projectOf(ctx)
      const status = ctx.query.get('status')
      return ctx.state.questions
        .filter(
          (q) =>
            q.projectId === p.id &&
            (status === 'all'
              ? true
              : status
                ? q.status === status
                : q.status === 'open' || q.status === 'asked'),
        )
        .map((q) => questionRow(ctx, q))
    },
  ],
  [
    'POST',
    '/questions/:id/ask',
    (ctx) => {
      const q = ownRow(
        ctx,
        ctx.state.questions.find((x) => x.id === ctx.params.id),
        'That question',
      )
      if (q.status !== 'open') throw conflict(`That question is ${q.status}, not open`)
      const p = ctx.state.projects.find((x) => x.id === q.projectId)!
      Object.assign(q, { status: 'asked', askedAt: nowIso(ctx), answerDue: ctx.state.day + 1 })
      return { id: q.id, status: 'asked', askedAt: q.askedAt, channel: `#${p.slug}-client` }
    },
  ],
  [
    'PATCH',
    '/questions/:id',
    (ctx) => {
      const q = ownRow(
        ctx,
        ctx.state.questions.find((x) => x.id === ctx.params.id),
        'That question',
      )
      const status = need(ctx.body, 'status')
      if (!['asked', 'answered', 'dropped'].includes(status))
        throw enumRefusal('status', ['asked', 'answered', 'dropped'])
      if (status === 'answered') {
        const answer = str(ctx.body, 'answer')
        if (!answer) throw invalid('answer: an answered question carries the answer')
        Object.assign(q, { answer, answeredAt: nowIso(ctx), answerDue: null, pendingLater: false })
      }
      if (status === 'asked' && q.status === 'open') {
        q.askedAt = nowIso(ctx)
        q.answerDue = ctx.state.day + 1
      }
      if (status === 'dropped') q.answerDue = null
      q.status = status as 'asked'
      return { id: q.id, status }
    },
  ],

  // Goals
  ['PUT', '/projects/:slug/goals/:month', setGoal],
  [
    'GET',
    '/projects/:slug/goals',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.goals
        .filter((g) => g.projectId === p.id)
        .sort((a, b) => b.month.localeCompare(a.month))
        .map((g) => ({
          ...goalProgress(ctx.state, ctx.sc, p.id, g.month)!,
          done: null,
          doneBy: null,
          doneAt: null,
        }))
    },
  ],
  [
    'DELETE',
    '/projects/:slug/goals/:month',
    (ctx) => {
      const p = projectOf(ctx)
      const i = ctx.state.goals.findIndex(
        (g) => g.projectId === p.id && g.month === ctx.params.month,
      )
      if (i < 0)
        throw new Refusal(
          404,
          'not_found',
          `No goal for ${ctx.params.month}`,
          'bh goals lists the months set',
        )
      const [g] = ctx.state.goals.splice(i, 1)
      return { month: g!.month, removed: true, target: g!.target, counts: g!.counts, done: null }
    },
  ],

  // Exclusions
  ['POST', '/projects/:slug/exclusions', addExclusion],
  [
    'GET',
    '/projects/:slug/exclusions',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.exclusions
        .filter((x) => x.projectId === p.id)
        .sort((a, b) => a.kind.localeCompare(b.kind))
        .map((x) => ({
          id: x.id,
          kind: x.kind,
          value: x.value,
          note: x.note,
          createdAt: x.createdAt,
        }))
    },
  ],
  [
    'DELETE',
    '/exclusions/:id',
    (ctx) => {
      const i = ctx.state.exclusions.findIndex((x) => x.id === ctx.params.id)
      if (i < 0) throw notFound('That exclusion')
      ctx.state.exclusions.splice(i, 1)
      return { removed: ctx.params.id }
    },
  ],

  // Do-not-contact
  [
    'POST',
    '/projects/:slug/dnc',
    (ctx) => {
      const p = projectOf(ctx)
      const { entry, already } = addDnc(ctx, p.id, ctx.body)
      if (already)
        return {
          id: entry.id,
          kind: entry.kind,
          value: entry.value,
          already: true,
          reason: entry.reason,
          note: entry.note,
        }
      return {
        id: entry.id,
        kind: entry.kind,
        value: entry.value,
        stopped: stopCovered(ctx, p.id),
        delisted: 0,
        dialer: 0,
      }
    },
  ],
  [
    'POST',
    '/projects/:slug/dnc/import',
    (ctx) => {
      const p = projectOf(ctx)
      const rows = Array.isArray(ctx.body) ? (ctx.body as Body[]) : []
      let added = 0
      let already = 0
      const invalidRows: { row: number; value: string; why: string }[] = []
      rows.forEach((row, i) => {
        try {
          if (addDnc(ctx, p.id, row).already) already++
          else added++
        } catch (error) {
          if (!(error instanceof Refusal)) throw error
          invalidRows.push({ row: i + 1, value: String(row.value ?? ''), why: error.message })
        }
      })
      // The covered live leads stop, as the entries' own fan-out stops them; the answer does not
      // count them (leads/dnc.ts, importDnc).
      stopCovered(ctx, p.id)
      return { added, already, refused: invalidRows.length, invalid: invalidRows }
    },
  ],
  [
    'GET',
    '/projects/:slug/dnc',
    (ctx) => {
      const p = projectOf(ctx)
      const q = lower(ctx.query.get('q'))
      const kind = ctx.query.get('kind')
      const reason = ctx.query.get('reason')
      const offset = Number(ctx.query.get('offset') ?? 0)
      const limit = Number(ctx.query.get('limit') ?? 2000)
      return ctx.state.dnc
        .filter(
          (d) =>
            d.projectId === p.id &&
            (!q || d.value.includes(q)) &&
            (!kind || d.kind === kind) &&
            (!reason || d.reason === reason),
        )
        .reverse()
        .slice(offset, offset + limit)
        .map((d) => dncRow(ctx, d))
    },
  ],
  [
    'POST',
    '/projects/:slug/dnc/check',
    (ctx) => {
      const p = projectOf(ctx)
      const values = Array.isArray(ctx.body) ? (ctx.body as unknown[]).map(String) : []
      const entries = values.flatMap((v) => {
        const d = dncEntryFor(ctx.state, p.id, v)
        return d
          ? [
              {
                value: v.toLowerCase(),
                blockedBy: { id: d.id, kind: d.kind, value: d.value, reason: d.reason },
              },
            ]
          : []
      })
      return { checked: values.length, blocked: entries.length, entries }
    },
  ],
  [
    'DELETE',
    '/dnc/:id',
    (ctx) => {
      const i = ctx.state.dnc.findIndex((d) => d.id === ctx.params.id)
      if (i < 0) throw notFound('That entry')
      ctx.state.dnc.splice(i, 1)
      return { removed: ctx.params.id }
    },
  ],

  // Tasks
  ['POST', '/projects/:slug/tasks', openTask],
  [
    'GET',
    '/projects/:slug/tasks',
    (ctx) => {
      const p = projectOf(ctx)
      const status = ctx.query.get('status') ?? 'open'
      return ctx.state.tasks
        .filter((t) => t.projectId === p.id && t.status === status)
        .sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9'))
        .map((t) => taskRow(ctx.state, ctx.sc, t))
    },
  ],
  [
    'GET',
    '/tasks/:id',
    (ctx) => {
      const t = ownRow(
        ctx,
        ctx.state.tasks.find((x) => x.id === ctx.params.id),
        'Task',
      )
      const p = ctx.state.projects.find((x) => x.id === t.projectId)!
      const row = taskRow(ctx.state, ctx.sc, t)
      return {
        id: t.id,
        project: p.slug,
        title: t.title,
        body: t.body,
        priority: t.priority,
        dueAt: t.due,
        doneWhen: t.doneWhen,
        status: t.status,
        kind: t.kind,
        items: null,
        assignee: row.assignee,
        createdVia: row.createdVia,
        createdAt: t.createdAt,
        closedAt: t.closedAt,
        closeNote: t.closeNote,
        place: null,
      }
    },
  ],
  [
    'POST',
    '/tasks/:id/close',
    (ctx) => {
      const t = ownRow(
        ctx,
        ctx.state.tasks.find((x) => x.id === ctx.params.id),
        'Task',
      )
      if (t.status !== 'open') throw conflict(`The task is already ${t.status}`)
      t.status = (str(ctx.body, 'status') ?? 'done') as 'done'
      t.closedAt = nowIso(ctx)
      t.closeNote = str(ctx.body, 'note') ?? null
      return { id: t.id, status: t.status, closedAt: t.closedAt }
    },
  ],

  // Hand-overs
  [
    'POST',
    '/projects/:slug/sessions/end',
    (ctx) => {
      const p = projectOf(ctx)
      const summary = need(ctx.body, 'summary')
      if (summary.length < 20)
        throw invalid('summary: say what was done, what is left and what to watch')
      ctx.state.handovers.push({
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx, ctx.state.handovers.length),
        summary,
        by: ctx.state.person.id,
        byName: ctx.state.person.name,
        seq: ctx.state.seq,
      })
      return { recorded: true }
    },
  ],

  // The client's Slack messages
  [
    'GET',
    '/projects/:slug/client-messages',
    (ctx) => {
      const p = projectOf(ctx)
      const all = ctx.query.get('all') === '1'
      return {
        project: p.slug,
        channel: `#${p.slug}-client`,
        messages: ctx.state.clientMessages
          .filter((m) => m.projectId === p.id && (all || !m.handledAs))
          .reverse()
          .map((m) => clientMessageRow(ctx, m)),
      }
    },
  ],
  ['POST', '/client-messages/:id/handle', handleClientMessage],

  // Hypotheses
  ['POST', '/projects/:slug/hypotheses', addHypothesis],
  [
    'GET',
    '/projects/:slug/hypotheses',
    (ctx) => {
      const p = projectOf(ctx)
      const status = ctx.query.get('status') ?? 'open'
      return ctx.state.hypotheses
        .filter(
          (h) =>
            h.projectId === p.id &&
            (status === 'all' ||
              (status === 'open'
                ? h.status === 'proposed' || h.status === 'testing'
                : h.status === status)),
        )
        .reverse()
        .map((h) => ({ ...hypothesisRow(ctx.state, ctx.sc, h), link: null }))
    },
  ],
  ['PATCH', '/hypotheses/:id', updateHypothesis],

  // Issues: recorded in the run, never filed.
  [
    'POST',
    '/issues',
    (ctx) => {
      const title = need(ctx.body, 'title')
      const body = need(ctx.body, 'body')
      const issue = {
        id: id(ctx),
        projectId: '',
        createdAt: nowIso(ctx),
        number: 9000 + ctx.state.issues.length + 1,
        title,
        body,
        kind: str(ctx.body, 'kind') ?? 'bug',
      }
      ctx.state.issues.push(issue)
      return {
        number: issue.number,
        kind: issue.kind,
        title,
        status: 'open',
        createdAt: issue.createdAt,
      }
    },
  ],
  [
    'GET',
    '/projects/:slug/members',
    (ctx) => {
      projectOf(ctx)
      return people(ctx.state, ctx.sc).map((x) => ({
        userId: x.id,
        email: x.email,
        name: x.name,
        role: x.id === managerId(ctx.sc) ? 'owner' : 'member',
      }))
    },
  ],
]
