import {
  type Body,
  conflict,
  type Ctx,
  id,
  invalid,
  need,
  notFound,
  nowIso,
  ownRow,
  projectOf,
  Refusal,
  type Route,
  str,
} from './training-http.ts'
import { dncForContact } from './training-rules.ts'
import type { Copy, Enrollment, Plan, PlanStep, Standing, Strategy } from './training-state.ts'
import { companyOf, contactName, live, outcomes, userEmail } from './training-view.ts'

// Strategies: the plan, the copy for each lead's steps, enrolling (with the engine's skips: a
// company not qualified, a contact on do-not-contact), what launch waits on, and launch itself
// (apps/engine/src/modules/{strategies,enrollments,copy}).

const STRATEGY_FIELDS = [
  'name',
  'brief',
  'sendDays',
  'blackoutDates',
  'skipHolidays',
  'windowStart',
  'windowEnd',
  'dailyLimit',
  'maxPerCompany',
  'companySizeCaps',
  'targetActive',
  'startSpreadDays',
  'companyStaggerDays',
  'companyStaggerChannels',
  'catchAllPolicy',
  'firstEmailsFirst',
  'holdUnserved',
  'linkedinAlreadyConnected',
  'linkedinInviteShare',
  'linkedinInvitePriority',
  'greeting',
  'callScript',
  'callPolicy',
  'segments',
  'personas',
  'senders',
]

const CHANNELS = ['email', 'linkedin_invite', 'linkedin_message', 'call', 'telegram_message']

export function strategyOf(ctx: Ctx, raw = ctx.params.id!): Strategy {
  const found = ctx.state.strategies.filter(
    (s) => s.id === raw || (raw.length >= 8 && s.id.startsWith(raw)),
  )
  if (found.length > 1) throw conflict(`${raw} names more than one strategy`)
  return ownRow(ctx, found[0], 'Strategy')
}

function checkFields(body: Body) {
  const unknown = Object.keys(body).filter((k) => !STRATEGY_FIELDS.includes(k))
  if (unknown.length)
    throw invalid(
      `Unknown field(s): ${unknown.join(', ')}`,
      `The fields are ${STRATEGY_FIELDS.join(', ')}`,
    )
}

function applyFields(ctx: Ctx, s: Strategy, body: Body) {
  const changed: Record<string, { from: unknown; to: unknown }> = {}
  for (const key of STRATEGY_FIELDS) {
    if (body[key] === undefined || key === 'name') continue
    if (
      key === 'segments' &&
      !(body.segments as string[]).every((x) =>
        ctx.state.segments.some((g) => g.id === x && g.projectId === s.projectId),
      )
    )
      throw invalid("Some segments are not this project's")
    if (
      key === 'personas' &&
      !(body.personas as { personaId: string }[]).every((x) =>
        ctx.state.personas.some((g) => g.id === x.personaId && g.projectId === s.projectId),
      )
    )
      throw invalid("Some personas are not this project's")
    if (
      key === 'senders' &&
      !(body.senders as string[]).every((x) =>
        ctx.state.senders.some((g) => g.id === x && g.projectId === s.projectId),
      )
    )
      throw invalid(
        'Some senders do not write for this project',
        "Use the project's own senders (bh senders), or put the sender on the project first",
      )
    changed[key] = { from: s.data[key] ?? null, to: body[key] }
    s.data[key] = body[key]
  }
  if (str(body, 'name') && body.name !== s.name) {
    changed.name = { from: s.name, to: body.name }
    s.name = str(body, 'name')!
  }
  return changed
}

function createStrategy(ctx: Ctx) {
  const p = projectOf(ctx)
  checkFields(ctx.body)
  const s: Strategy = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    name: need(ctx.body, 'name'),
    status: 'draft',
    data: {},
    plans: [],
    launchedAt: null,
    launchedBy: null,
  }
  applyFields(ctx, s, ctx.body)
  if (!s.data.senders)
    s.data.senders = ctx.state.senders.filter((x) => x.projectId === p.id).map((x) => x.id)
  ctx.state.strategies.push(s)
  return { id: s.id }
}

function toStep(ctx: Ctx, raw: Body, position: number): PlanStep {
  const channel = need(raw, 'channel')
  if (!CHANNELS.includes(channel))
    throw invalid(
      `plans.0.steps.${position - 1}.channel: Invalid option: expected one of ${CHANNELS.map((c) => `"${c}"`).join('|')}`,
    )
  const guidance = str(raw, 'guidance')
  if (guidance && /[—–]/.test(guidance))
    throw invalid(
      `plans.0.steps.${position - 1}.guidance: a dash (— or –); the writer copies its wording, so write two sentences or use a comma`,
    )
  return {
    id: id(ctx),
    position,
    channel: channel as PlanStep['channel'],
    delayDays: position === 1 ? 0 : typeof raw.delayDays === 'number' ? raw.delayDays : 3,
    anchor: raw.anchor === 'invite_accepted' ? 'invite_accepted' : 'previous_step',
    condition: (raw.condition as PlanStep['condition']) ?? null,
    maxWaitDays: typeof raw.maxWaitDays === 'number' ? raw.maxWaitDays : 10,
    withoutNote: channel === 'linkedin_invite' ? raw.withoutNote !== false : false,
    data: {
      guidance: guidance ?? null,
      hypothesis: str(raw, 'hypothesis') ?? null,
      track: str(raw, 'track') ?? 'main',
    },
  }
}

function setPlans(ctx: Ctx) {
  const s = strategyOf(ctx)
  if (s.status === 'archived') throw conflict('The strategy is archived')
  const plans = Array.isArray(ctx.body.plans) ? (ctx.body.plans as Body[]) : []
  if (!plans.length) throw invalid('plans: Too small: expected array to have >=1 items')
  const sent = ctx.state.copies.some(
    (c) =>
      ctx.state.enrollments.find((e) => e.id === c.enrollmentId)?.strategyId === s.id &&
      c.status === 'sent',
  )
  if (sent)
    throw conflict(
      'Steps went out already: the plan is frozen',
      'bh plan add-step adds a step after the ones sent',
    )
  s.plans = plans.map((plan) => {
    const steps = Array.isArray(plan.steps) ? (plan.steps as Body[]) : []
    if (!steps.length) throw invalid('plans.0.steps: Too small: expected array to have >=1 items')
    return {
      id: id(ctx),
      name: str(plan, 'name') ?? null,
      appliesWhen: str(plan, 'appliesWhen') ?? 'email_and_linkedin',
      steps: steps.map((st, i) => toStep(ctx, st, i + 1)),
    }
  })
  // Leads enrolled before get the new plan's messages to write.
  for (const e of ctx.state.enrollments.filter((x) => x.strategyId === s.id && live(x)))
    makeMessages(ctx, e, s.plans[0]!)
  return s.plans.map((plan) => ({
    id: plan.id,
    appliesWhen: plan.appliesWhen,
    steps: plan.steps.length,
    leads: ctx.state.enrollments.filter((e) => e.strategyId === s.id).length,
  }))
}

/** The fields of a step `bh plan step` may change in training; the rest is the engine's alone. */
const STEP_FIELDS = ['guidance', 'hypothesis', 'delayDays', 'track', 'withoutNote']

/** `bh plan step`: one step's guidance, hypothesis, delay, track or note, as the engine changes them. */
function updateStep(ctx: Ctx) {
  const s = strategyOf(ctx)
  const step = s.plans.flatMap((p) => p.steps).find((st) => st.id === ctx.params.stepId)
  if (!step) throw notFound('Step')
  const other = Object.keys(ctx.body).filter((k) => !STEP_FIELDS.includes(k))
  if (other.length)
    throw new Refusal(
      400,
      'not_in_training',
      `training: bh plan step changes ${STEP_FIELDS.join(', ')} here, not ${other.join(', ')}`,
      'Set the rest on a real project; the training plays on without it',
    )
  const guidance = ctx.body.guidance === null ? null : str(ctx.body, 'guidance')
  if (guidance && /[—–]/.test(guidance))
    throw invalid(
      'guidance: a dash (— or –); the writer copies its wording, so write two sentences or use a comma',
    )
  if (ctx.body.delayDays !== undefined) {
    if (step.position === 1)
      throw invalid(
        "A plan's first step has no delay; it goes when the lead starts",
        'Pick a later step; bh strategy show lists step ids',
      )
    if (typeof ctx.body.delayDays !== 'number' || ctx.body.delayDays < 0)
      throw invalid('delayDays: Invalid input: expected a whole number of days, 0 or more')
  }
  const track = str(ctx.body, 'track')
  if (track === 'linkedin' && !step.channel.startsWith('linkedin'))
    throw invalid(
      'Only a LinkedIn invite or message can run on the LinkedIn track',
      'Pick a LinkedIn step; bh strategy show lists step ids',
    )
  if (ctx.body.withoutNote === true && step.channel !== 'linkedin_invite')
    throw invalid(
      'Only a LinkedIn invite can go without a note',
      "Pick the plan's linkedin_invite step; bh strategy show lists step ids",
    )
  if (ctx.body.guidance !== undefined) step.data.guidance = guidance ?? null
  if (ctx.body.hypothesis !== undefined)
    step.data.hypothesis = ctx.body.hypothesis === null ? null : str(ctx.body, 'hypothesis')
  if (typeof ctx.body.delayDays === 'number') step.delayDays = ctx.body.delayDays
  if (track) step.data.track = track
  if (typeof ctx.body.withoutNote === 'boolean') step.withoutNote = ctx.body.withoutNote
  return {
    id: step.id,
    position: step.position,
    delayDays: step.delayDays,
    track: step.data.track ?? 'main',
    guidance: step.data.guidance ?? null,
    hypothesis: step.data.hypothesis ?? null,
    withoutNote: step.withoutNote,
    withdrawAfterDays: null,
    callPolicy: null,
    newThread: false,
    threadOf: null,
    earlierThread: null,
    variants: null,
    messagesChanged: 0,
  }
}

/** A lead's messages, one per step: waiting for copy, or ready at once (a bare invitation, a call). */
function makeMessages(ctx: Ctx, e: Enrollment, plan: Plan) {
  ctx.state.copies = ctx.state.copies.filter((c) => c.enrollmentId !== e.id || c.status === 'sent')
  for (const step of plan.steps) {
    const bare = (step.channel === 'linkedin_invite' && step.withoutNote) || step.channel === 'call'
    const copy: Copy = {
      id: id(ctx),
      projectId: e.projectId,
      createdAt: nowIso(ctx),
      enrollmentId: e.id,
      stepId: step.id,
      position: step.position,
      status: bare ? 'ready' : 'needs_copy',
      subject: null,
      body: '',
      angle: null,
    }
    ctx.state.copies.push(copy)
  }
}

/** The plan a strategy's leads follow: the first template (training plays one). */
export const planOf = (s: Strategy): Plan | undefined => s.plans[0]

/** What launch waits on, as beforeLaunch lists it. */
function beforeLaunch(ctx: Ctx, s: Strategy) {
  const plan = planOf(s)
  const senders = (s.data.senders as string[] | undefined) ?? []
  const mailboxes = ctx.state.mailboxes.filter(
    (m) => senders.includes(m.senderId) && m.status === 'active',
  )
  const linkedin = ctx.state.linkedinAccounts.filter(
    (a) => senders.includes(a.senderId) && a.status === 'active',
  )
  const leads = ctx.state.enrollments.filter((e) => e.strategyId === s.id && live(e))
  const messages = ctx.state.copies.filter((c) => leads.some((e) => e.id === c.enrollmentId))
  const written = messages.filter((c) => c.status !== 'needs_copy').length
  const hasEmail = plan?.steps.some((x) => x.channel === 'email') ?? false
  const hasLinkedin = plan?.steps.some((x) => x.channel.startsWith('linkedin')) ?? false
  const unchecked = leads.filter((e) => {
    const c = ctx.state.contacts.find((x) => x.id === e.contactId)
    return c && c.emailStatus !== 'valid'
  }).length
  const checks = [
    {
      key: 'plans',
      item: 'Plan templates',
      ok: s.plans.length > 0 && !!plan?.steps.length,
      detail: `${s.plans.length} template(s), ${plan?.steps.length ?? 0} step(s)`,
      blocks: true,
      fix: 'plans',
    },
    {
      key: 'senders',
      item: hasEmail ? 'Senders with a working mailbox' : 'Senders',
      ok: senders.length > 0 && (!hasEmail || mailboxes.length > 0),
      detail: `${senders.length} sender(s), ${mailboxes.length} active mailbox(es)${hasLinkedin ? `, ${linkedin.length} active LinkedIn account(s)` : ''}`,
      blocks: true,
      fix: 'senders',
    },
    {
      key: 'leads',
      item: 'Leads enrolled',
      ok: leads.length > 0,
      detail: String(leads.length),
      blocks: true,
      fix: 'leads',
    },
    {
      key: 'copy',
      item: 'Copy for every step',
      ok: messages.length > 0 && written === messages.length,
      detail: `${written} of ${messages.length}`,
      blocks: true,
      fix: 'copy',
    },
  ]
  if (hasLinkedin)
    checks.push({
      key: 'linkedin',
      item: 'LinkedIn for LinkedIn steps',
      ok: linkedin.length > 0,
      detail: `${linkedin.length} active LinkedIn account(s)`,
      blocks: false,
      fix: 'senders',
    })
  if (unchecked)
    checks.push({
      key: 'unverified_emails',
      item: 'Verified email addresses for email steps',
      ok: false,
      detail: `${unchecked} lead(s) with an unchecked, invalid or held catch-all address on an email plan`,
      blocks: false,
      fix: 'leads',
    })
  return checks
}

function showStrategy(ctx: Ctx) {
  const s = strategyOf(ctx)
  const leads = ctx.state.enrollments.filter((e) => e.strategyId === s.id)
  const byStatus: Record<string, number> = {}
  for (const e of leads) byStatus[e.status] = (byStatus[e.status] ?? 0) + 1
  const companyOfLead = new Map(
    ctx.state.contacts.filter((c) => c.projectId === s.projectId).map((c) => [c.id, c.companyId]),
  )
  const d = s.data
  const project = ctx.state.projects.find((p) => p.id === s.projectId)
  return {
    id: s.id,
    name: s.name,
    // The training run never approves its copy (bh copy approve).
    copyApproval: null,
    owner: userEmail(ctx.state, ctx.sc, project?.createdBy ?? null) ?? ctx.state.person.email,
    launchedBy: s.launchedBy
      ? (userEmail(ctx.state, ctx.sc, s.launchedBy) ?? ctx.state.person.email)
      : null,
    link: null,
    status: s.status,
    brief: (d.brief as string) ?? null,
    greeting: (d.greeting as string) ?? null,
    callScript: (d.callScript as string) ?? null,
    callPolicy: (d.callPolicy as object) ?? null,
    sending: {
      sendDays: (d.sendDays as number[]) ?? [1, 2, 3, 4, 5],
      windowStart: `${(d.windowStart as string) ?? '09:00'}:00`.slice(0, 8),
      windowEnd: `${(d.windowEnd as string) ?? '17:00'}:00`.slice(0, 8),
      dailyLimit: (d.dailyLimit as number) ?? null,
      maxPerCompany: (d.maxPerCompany as number) ?? 2,
      companySizeCaps: (d.companySizeCaps as unknown[]) ?? [],
      targetActive: (d.targetActive as number) ?? null,
      startSpreadDays: (d.startSpreadDays as number) ?? 3,
      companyStaggerDays: (d.companyStaggerDays as number) ?? 2,
      companyStaggerChannels: (d.companyStaggerChannels as string) ?? 'all',
      catchAllPolicy: (d.catchAllPolicy as string) ?? 'hold',
      firstEmailsFirst: (d.firstEmailsFirst as boolean) ?? false,
      holdUnserved: (d.holdUnserved as boolean) ?? false,
      linkedinAlreadyConnected: (d.linkedinAlreadyConnected as string) ?? 'skip',
      linkedinInviteShare: (d.linkedinInviteShare as number) ?? 1,
      linkedinInvitePriority: (d.linkedinInvitePriority as string) ?? 'normal',
      blackoutDates: (d.blackoutDates as string[]) ?? [],
      skipHolidays: (d.skipHolidays as boolean) ?? true,
    },
    segments: ((d.segments as string[]) ?? []).map((sid) => {
      const g = ctx.state.segments.find((x) => x.id === sid)
      const qualified = ctx.state.verdicts.filter(
        (v) => v.segmentId === sid && v.verdict === 'qualified',
      ).length
      const mine = leads.filter((e) => e.segmentId === sid)
      // Worked companies, not leads: a company holds a lead of each persona.
      const worked = new Set(mine.map((e) => companyOfLead.get(e.contactId))).size
      const tally = outcomes(ctx.state, mine)
      return {
        id: sid,
        name: g?.name ?? '',
        status: g?.status ?? 'active',
        qualified,
        worked,
        left: Math.max(0, qualified - worked),
        excluded: 0,
        enrolled: tally.enrolled,
        replied: tally.replied,
        positive: tally.positive,
        meetings: tally.meetings,
        spendUsd: 0,
      }
    }),
    excludedCompanies: 0,
    personas: (
      (d.personas as { personaId: string; maxPerCompany?: number; angle?: string }[]) ?? []
    ).map((x, i) => ({
      id: x.personaId,
      name: ctx.state.personas.find((p) => p.id === x.personaId)?.name ?? '',
      position: i + 1,
      maxPerCompany: x.maxPerCompany ?? null,
      angle: x.angle ?? null,
      candidates: 0,
      reserve: 0,
      ...outcomes(
        ctx.state,
        leads.filter((e) => e.personaId === x.personaId),
      ),
    })),
    senders: ((d.senders as string[]) ?? []).map((sid) => ({
      id: sid,
      name: ctx.state.senders.find((x) => x.id === sid)?.name ?? '',
      // How they sign on this strategy alone: the training run sets none.
      signature: null,
      signatureHtml: null,
    })),
    plans: s.plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      appliesWhen: plan.appliesWhen,
      steps: plan.steps.map((st) => ({
        id: st.id,
        position: st.position,
        channel: st.channel,
        delayDays: st.delayDays,
        anchor: st.anchor,
        condition: st.condition,
        maxWaitDays: st.maxWaitDays,
        newThread: false,
        threadOf: null,
        earlierThread: false,
        inmail: false,
        withoutNote: st.withoutNote,
        withdrawAfterDays: null,
        callPolicy: null,
        track: st.data.track ?? 'main',
        delayHours: 0,
        guidance: st.data.guidance ?? null,
        hypothesis: st.data.hypothesis ?? null,
        // The training gives no step to chosen leads alone (add-step --leads).
        chosenOnly: false,
        chosenLeads: null,
      })),
    })),
    enrollments: byStatus,
    beforeLaunch: beforeLaunch(ctx, s),
  }
}

/**
 * The mailbox a new lead gets: the sender's active mailbox with the fewest leads. `planned` is the
 * mailboxes a dry run has already handed out in the same call, which it never writes: without them
 * every row of a dry run would show the same mailbox.
 */
function pickMailbox(ctx: Ctx, senderId: string | null, planned: string[] = []) {
  const boxes = ctx.state.mailboxes.filter((m) => m.senderId === senderId && m.status === 'active')
  if (!boxes.length) return null
  const load = (mid: string) =>
    ctx.state.enrollments.filter((e) => e.mailboxId === mid && live(e)).length +
    planned.filter((x) => x === mid).length
  return [...boxes].sort(
    (a, b) => load(a.id) - load(b.id) || a.address.localeCompare(b.address),
  )[0]!
}

/** Countries one zone does not cover: a lead timed by their main one may be hours off (platform/regions.ts). */
// As platform/regions.ts MULTI_ZONE_COUNTRIES: Argentina and Kazakhstan keep one clock.
const MULTI_ZONE = new Set(['US', 'CA', 'AU', 'BR', 'MX', 'RU', 'ID', 'CD', 'CL', 'MN'])

/** The company facts that name its region, as leads/zones.ts reads them (plain or `{value}`). */
const REGION_FACTS = ['hq_state', 'state', 'region', 'hq_region']

/**
 * A lead timed by a zone that may be hours off its own: its company's country of several zones
 * with no region in its facts, or the project's when no country is known (enrollments/routes.ts).
 * Contacts in training carry no timezone or country of their own.
 */
function zoneWarning(
  ctx: Ctx,
  projectId: string,
  company: { country: string | null; facts: Record<string, unknown> },
): { zoneWarning?: string } {
  const country = company.country
  if (!country) {
    const project = ctx.state.projects.find((p) => p.id === projectId)
    return {
      zoneWarning: `no timezone or country is known: timed by the project's (${project?.timezone ?? 'UTC'})`,
    }
  }
  const upper = country.toUpperCase()
  if (!MULTI_ZONE.has(upper)) return {}
  const region = REGION_FACTS.map((k) => company.facts[k]).find(
    (v) => (typeof v === 'string' && v.trim()) || (v && typeof v === 'object' && 'value' in v),
  )
  if (region) return {}
  const zone = upper === 'CA' ? 'America/Toronto' : upper === 'US' ? 'America/New_York' : upper
  return {
    zoneWarning: `timed by ${zone}, one of ${upper}'s several zones: set the timezone, or the company's hq_state`,
  }
}

function enroll(ctx: Ctx) {
  const s = strategyOf(ctx)
  if (s.status === 'archived') throw conflict('The strategy is archived')
  const plan = planOf(s)
  if (!plan) throw conflict('The strategy has no plan templates', 'bh plan set')
  const leads = Array.isArray(ctx.body.leads) ? (ctx.body.leads as Body[]) : []
  if (!leads.length) throw invalid('leads: Too small: expected array to have >=1 items')
  const dryRun = ctx.body.dryRun === true
  const segments = (s.data.segments as string[]) ?? []
  const personas = ((s.data.personas as { personaId: string }[]) ?? []).map((x) => x.personaId)
  const senders = (s.data.senders as string[]) ?? []
  const perCompany = (s.data.maxPerCompany as number) ?? 2
  const results: Record<string, unknown>[] = []
  const seen: string[] = []
  const planned: string[] = []
  for (const lead of leads) {
    const contactId = String(lead.contactId ?? '')
    const skip = (why: string) => results.push({ contactId, skipped: why })
    const c = ctx.state.contacts.find((x) => x.id === contactId && x.projectId === s.projectId)
    if (!c) {
      skip('not a contact of this project')
      continue
    }
    const segmentId = String(lead.segmentId ?? '')
    if (!segments.includes(segmentId)) {
      skip('the segment is not in this strategy')
      continue
    }
    const company = companyOf(ctx.state, c)
    if (!company) {
      skip('the contact has no company, so nothing qualified it')
      continue
    }
    const verdict = ctx.state.verdicts.find(
      (v) => v.companyId === company.id && v.segmentId === segmentId,
    )
    if (verdict?.verdict === 'rejected') {
      skip(`the company is disqualified: ${verdict.reason ?? ''}`)
      continue
    }
    if (verdict?.verdict !== 'qualified') {
      skip('the company is not qualified in this segment')
      continue
    }
    const personaId = String(lead.personaId ?? '')
    if (!personas.includes(personaId)) {
      skip('the persona is not in this strategy')
      continue
    }
    if (dncForContact(ctx.state, s.projectId, c)) {
      skip('on the do-not-contact list')
      continue
    }
    if (!c.email && !c.linkedin) {
      skip('no usable email and no LinkedIn profile')
      continue
    }
    const atCompany =
      ctx.state.enrollments.filter(
        (e) =>
          e.strategyId === s.id &&
          live(e) &&
          companyOf(
            ctx.state,
            ctx.state.contacts.find((x) => x.id === e.contactId),
          )?.id === company.id,
      ).length + seen.filter((x) => x === company.id).length
    if (atCompany >= perCompany) {
      skip(`the company already has ${atCompany} of ${perCompany}`)
      continue
    }
    if (ctx.state.enrollments.some((e) => e.contactId === c.id && live(e))) {
      skip('already in a live strategy')
      continue
    }
    const senderId = str(lead, 'senderId') ?? senders[0] ?? null
    // A row may name the mailbox, as a dry run answered it (BH issue 1533).
    const named = ctx.state.mailboxes.find(
      (m) => m.id === str(lead, 'mailboxId') && m.senderId === senderId && m.status === 'active',
    )
    const mailbox = named ?? pickMailbox(ctx, senderId, planned)
    if (dryRun && mailbox) planned.push(mailbox.id)
    seen.push(company.id)
    const row: Record<string, unknown> = {
      contactId,
      plan: plan.appliesWhen,
      ...zoneWarning(ctx, s.projectId, company),
      senderId,
      mailbox: mailbox?.address ?? null,
      mailboxId: mailbox?.id ?? null,
      startsAt: nowIso(ctx),
    }
    if (!dryRun) {
      const e: Enrollment = {
        id: id(ctx),
        projectId: s.projectId,
        createdAt: nowIso(ctx),
        strategyId: s.id,
        contactId,
        segmentId,
        personaId,
        senderId,
        kind: 'first',
        bouncedStep: null,
        // Active from the start, as the engine enrolls; a draft strategy sends nothing until launch.
        status: 'active',
        startDay: ctx.state.day,
        stopReason: null,
        pausedUntil: null,
        mailboxId: mailbox?.id ?? null,
        linkedinAccountId:
          ctx.state.linkedinAccounts.find((a) => a.senderId === senderId)?.id ?? null,
        sent: [],
        sentOn: {},
        lastSentDay: null,
        acceptedDay: null,
        stuck: null,
        referredBy: null,
      }
      ctx.state.enrollments.push(e)
      ctx.state.enrolled.push({ contactId, day: ctx.state.day })
      makeMessages(ctx, e, plan)
      row.enrollmentId = e.id
    }
    results.push(row)
  }
  const enrolled = results.filter((r) => r.enrollmentId).length
  return {
    enrolled,
    skipped: results.filter((r) => r.skipped).length,
    fellBack: 0,
    unserved: 0,
    youngDomain: 0,
    linkedinPaused: 0,
    linkedinSkipped: 0,
    channelPending: 0,
    zoneWarnings: results.filter((r) => r.zoneWarning).length,
    namesakes: 0,
    restarts: 0,
    completedBefore: 0,
    completedLately: 0,
    results,
  }
}

function copyQueue(ctx: Ctx) {
  const s = strategyOf(ctx)
  const plan = planOf(s)
  const limit = Number(ctx.query.get('limit') ?? 50)
  const offset = Number(ctx.query.get('offset') ?? 0)
  const rows = ctx.state.copies
    .filter((c) => c.status === 'needs_copy')
    .flatMap((c) => {
      const e = ctx.state.enrollments.find((x) => x.id === c.enrollmentId)
      if (!e || e.strategyId !== s.id || !live(e)) return []
      const contact = ctx.state.contacts.find((x) => x.id === e.contactId)!
      const company = companyOf(ctx.state, contact)
      const step = plan?.steps.find((x) => x.id === c.stepId)
      const sender = ctx.state.senders.find((x) => x.id === e.senderId)
      const persona = ((s.data.personas as { personaId: string; angle?: string }[]) ?? []).find(
        (x) => x.personaId === e.personaId,
      )
      // The judged signal of the lead's company in its segment, as the engine's queue reads
      // segment_companies.signal; empty is no signal.
      const judged = company
        ? ctx.state.verdicts.find((v) => v.companyId === company.id && v.segmentId === e.segmentId)
            ?.signal
        : undefined
      const signal = judged && Object.keys(judged).length ? judged : null
      return [
        {
          messageId: c.id,
          enrollmentId: e.id,
          kind: e.kind,
          followsEnrollmentId: null,
          // The training enrolls no client's list.
          clientList: null,
          strategyBrief: (s.data.brief as string) ?? null,
          greeting: (s.data.greeting as string) ?? null,
          signal,
          timezone: null,
          referredBy: e.referredBy
            ? contactName(ctx.state.contacts.find((x) => x.id === e.referredBy))
            : null,
          // The thread of the reply that named them: the referrer's.
          referredInThread: e.referredBy
            ? (ctx.state.threads.find((t) => t.contactId === e.referredBy)?.id ?? null)
            : null,
          // The training's referrals come from replies, never a call.
          referredOnCall: null,
          position: c.position,
          channel: step?.channel ?? 'email',
          condition: step?.condition ?? null,
          variant: null,
          guidance: (step?.data.guidance as string) ?? null,
          hypothesis: (step?.data.hypothesis as string) ?? null,
          newThread: null,
          threadOf: null,
          earlierThread: false,
          inmail: false,
          firstName: contact.first,
          lastName: contact.last,
          title: contact.title,
          email: contact.email,
          contactFacts: contact.facts,
          company: company?.name ?? null,
          domain: company?.domain ?? null,
          // The company's facts as it was saved with them; its country, size and industry are its
          // own fields, not facts (enrollments/routes.ts, the copy queue).
          companyFacts: company?.facts ?? null,
          persona: ctx.state.personas.find((x) => x.id === e.personaId)?.name ?? '',
          personaAngle: persona?.angle ?? null,
          segment: ctx.state.segments.find((x) => x.id === e.segmentId)?.name ?? '',
          sender: sender?.name ?? '',
          signature: sender?.signature ?? null,
          // The training world's leads take their LinkedIn from their own sender (#1558).
          linkedinFrom: null,
          emailSender: sender?.name ?? '',
          problem:
            e.kind === 'first' && !signal
              ? 'no signal: nothing is known about why this company is in the segment; write from the brief and make no observation'
              : null,
          earlierSteps: ctx.state.copies
            .filter((x) => x.enrollmentId === e.id && x.position < c.position)
            .map((x) => ({
              position: x.position,
              channel: plan?.steps.find((st) => st.id === x.stepId)?.channel ?? 'email',
              subject: x.subject,
              body: x.body || null,
            })),
        },
      ]
    })
  return rows.slice(offset, offset + limit)
}

/** The engine's floor checks on one message (copy/domain.ts copyProblems), the ones copy can trip. */
function copyProblems(ctx: Ctx, c: Copy | undefined, row: Body): string[] {
  if (!c) return ['no such message']
  if (c.status === 'sent') return ['it is already sent']
  const e = ctx.state.enrollments.find((x) => x.id === c.enrollmentId)
  const s = e && ctx.state.strategies.find((x) => x.id === e.strategyId)
  const step = s && planOf(s)?.steps.find((x) => x.id === c.stepId)
  const body = String(row.body ?? '')
  const subject = typeof row.subject === 'string' ? row.subject : null
  const problems: string[] = []
  if (step?.channel === 'linkedin_invite' && step.withoutNote)
    problems.push(
      'the step sends its invitation without a note; switch it to a note first (withoutNote: false)',
    )
  if (step?.channel === 'email') {
    if (body.length < 20) problems.push('the body is shorter than 20 characters')
    if (body.length > 2500) problems.push('the body is longer than 2500 characters')
    // Every email carries a subject, a follow-up too: it goes as "Re: " and its thread's first
    // subject, and the check compares them (enrollments/domain.ts, copyProblems).
    if (!subject || subject.trim().length < 3) problems.push('an email needs a subject')
    if (subject && subject.length > 90) problems.push('the subject is longer than 90 characters')
  }
  if (step?.channel === 'linkedin_message' && subject)
    problems.push('a LinkedIn message has no subject')
  const gap = /\{\{?[a-z_ ]+\}?\}|\[[^[\]]*[a-z][^[\]]*\]|<[a-z][a-z ]*>/i.exec(body)?.[0]
  if (gap) problems.push(`a placeholder was left in the copy (${gap})`)
  if (/[—–]| - /.test(body))
    problems.push('a dash (—, – or a spaced hyphen); write two sentences or use a comma')
  return problems
}

function copyCheck(ctx: Ctx) {
  const rows = Array.isArray(ctx.body.messages) ? (ctx.body.messages as Body[]) : []
  const messages = rows.flatMap((row) => {
    const c = ctx.state.copies.find((x) => x.id === row.messageId)
    const problems = copyProblems(ctx, c, row)
    if (!problems.length) return []
    const e = c && ctx.state.enrollments.find((x) => x.id === c.enrollmentId)
    const contact = e && ctx.state.contacts.find((x) => x.id === e.contactId)
    return [
      {
        messageId: row.messageId,
        lead: contactName(contact),
        company: companyOf(ctx.state, contact)?.name ?? null,
        position: c?.position ?? null,
        problems,
        warnings: [],
      },
    ]
  })
  return { checked: rows.length, withProblems: messages.length, withWarnings: 0, messages }
}

function copyWrite(ctx: Ctx) {
  const rows = Array.isArray(ctx.body.messages) ? (ctx.body.messages as Body[]) : []
  if (!rows.length) throw invalid('messages: Too small: expected array to have >=1 items')
  const refused = rows.flatMap((row) => {
    if (!str(row, 'angle'))
      return [{ messageId: row.messageId, problems: ['an angle is required'] }]
    const c = ctx.state.copies.find((x) => x.id === row.messageId)
    const problems = copyProblems(ctx, c, row)
    if (c && c.status !== 'needs_copy' && ctx.body.replace !== true && !problems.length)
      return [{ messageId: row.messageId, problems: [`it is already ${c.status}`] }]
    return problems.length ? [{ messageId: row.messageId, problems }] : []
  })
  if (refused.length)
    throw new Refusal(
      400,
      'copy_refused',
      `${refused.length} of ${rows.length} messages were refused; nothing was written`,
      'Fix these and send the batch again',
      refused,
    )
  for (const row of rows) {
    const c = ctx.state.copies.find((x) => x.id === row.messageId)!
    c.subject = typeof row.subject === 'string' ? row.subject : null
    c.body = String(row.body)
    c.angle = str(row, 'angle')!
    c.status = 'ready'
  }
  return { written: rows.length, withProblems: 0, messages: [] }
}

function preview(ctx: Ctx) {
  const c = ownRow(
    ctx,
    ctx.state.copies.find((x) => x.id === ctx.params.id),
    'Message',
  )
  const e = ctx.state.enrollments.find((x) => x.id === c.enrollmentId)!
  const s = ctx.state.strategies.find((x) => x.id === e.strategyId)!
  const step = planOf(s)?.steps.find((x) => x.id === c.stepId)
  const contact = ctx.state.contacts.find((x) => x.id === e.contactId)
  const sender = ctx.state.senders.find((x) => x.id === e.senderId)
  const mailbox = ctx.state.mailboxes.find((x) => x.id === e.mailboxId)
  const first = ctx.state.copies.find((x) => x.enrollmentId === e.id && x.position === 1)
  const isEmail = step?.channel === 'email'
  return {
    channel: step?.channel ?? 'email',
    status: c.status,
    position: c.position,
    angle: c.angle,
    dueAt: null,
    from: mailbox ? `${sender?.name ?? ''} <${mailbox.address}>` : (sender?.name ?? ''),
    to: contact?.email ?? null,
    subject: isEmail
      ? c.position > 1 && first?.subject
        ? `Re: ${first.subject}`
        : c.subject
      : null,
    body: c.body
      ? isEmail && sender?.signature
        ? `${c.body}\n\n${sender.signature}`
        : c.body
      : null,
    html: null,
  }
}

function launch(ctx: Ctx) {
  const s = strategyOf(ctx)
  if (s.status === 'archived') throw conflict('The strategy is archived')
  if (s.status === 'active') return { id: s.id, status: 'active' }
  const waiting = beforeLaunch(ctx, s).filter((c) => c.blocks && !c.ok)
  if (waiting.length)
    throw new Refusal(
      409,
      'not_ready',
      `Launch waits on: ${waiting.map((c) => `${c.item} (${c.detail})`).join('; ')}`,
      `bh strategy show ${s.id}`,
    )
  s.status = 'active'
  s.launchedAt = nowIso(ctx)
  s.launchedBy = ctx.state.person.id
  const leads = ctx.state.enrollments.filter(
    (e) => e.strategyId === s.id && e.status === 'active' && !e.sent.length,
  )
  const next = new Date(Date.parse(nowIso(ctx)) + 86_400_000).toISOString().slice(0, 10)
  return {
    id: s.id,
    status: 'active',
    sendsFrom: nowIso(ctx, 1),
    firstTouches: {
      dailyLimit: (s.data.dailyLimit as number) ?? null,
      byDay: [{ day: next, leads: leads.length }],
    },
  }
}

const STANDINGS = ['candidate', 'held', 'rejected', 'enrolled'] as const

/**
 * `bh stand`: where a person stands in the strategy's selection, one or a list
 * (apps/engine/src/modules/enrollments/routes.ts). Another project's person or persona, a
 * candidate on do-not-contact, and a person live in the strategy (who stays enrolled) are skipped
 * with the engine's reasons; one person named alone who is not the project's is refused.
 */
function stand(ctx: Ctx) {
  const s = ownRow(
    ctx,
    ctx.state.strategies.find((x) => x.id === ctx.params.id),
    'That strategy',
  )
  const list = Array.isArray(ctx.body)
  const rows = list ? (ctx.body as unknown as Body[]) : [ctx.body]
  if (!rows.length)
    throw invalid(
      'Name at least one person',
      'bh stand <strategy-id> --contact <id> --status candidate',
    )
  for (const row of rows) {
    need(row, 'contactId')
    const status = need(row, 'status')
    if (!(STANDINGS as readonly string[]).includes(status))
      throw invalid(`status is ${STANDINGS.join(', ')}, not ${status}`)
    if ((status === 'held' || status === 'rejected') && !str(row, 'reason'))
      throw invalid('Say why it is held or rejected', '--reason "<why>"')
  }
  const ours = (contactId: string) =>
    ctx.state.contacts.find((c) => c.id === contactId && c.projectId === s.projectId)
  const ourPersona = (personaId: unknown) =>
    typeof personaId !== 'string' ||
    ctx.state.personas.some((p) => p.id === personaId && p.projectId === s.projectId)
  if (!list && !ours(str(ctx.body, 'contactId')!))
    throw new Refusal(
      404,
      'not_found',
      'Not a contact of this project',
      'bh contacts upsert adds a person to it',
    )
  if (!list && !ourPersona(ctx.body.personaId))
    throw new Refusal(404, 'not_found', 'Not a persona of this project', 'bh personas')
  const standings = (ctx.state.standings ??= [])
  const results = rows.map((row) => {
    const contactId = str(row, 'contactId')!
    const status = str(row, 'status') as Standing['status']
    const contact = ours(contactId)
    const isLive = ctx.state.enrollments.some(
      (e) => e.strategyId === s.id && e.contactId === contactId && live(e),
    )
    const dnc =
      status === 'candidate' && contact ? dncForContact(ctx.state, s.projectId, contact) : undefined
    const skipped = !contact
      ? 'not a contact of this project'
      : !ourPersona(row.personaId)
        ? 'not a persona of this project'
        : dnc
          ? `on the do-not-contact list: ${dnc.kind} ${dnc.value} (${dnc.reason})`
          : status === 'enrolled' && !isLive
            ? 'not live in this strategy: bh enroll enrolls a person'
            : status !== 'enrolled' && isLive
              ? 'live in this strategy: it stays enrolled'
              : null
    if (skipped) return { contactId, status, skipped }
    const kept = standings.find((x) => x.strategyId === s.id && x.contactId === contactId)
    const next: Standing = {
      strategyId: s.id,
      contactId,
      status,
      // Left out keeps the stored persona; null says the person stands under none.
      personaId:
        row.personaId === undefined ? (kept?.personaId ?? null) : (row.personaId as string | null),
      reason: status === 'enrolled' ? null : (str(row, 'reason') ?? null),
      at: nowIso(ctx),
    }
    if (kept) Object.assign(kept, next)
    else standings.push(next)
    return { contactId, status }
  })
  if (!list) return results[0]!
  const stood = results.filter((r) => !('skipped' in r)).length
  return { stood, skipped: results.length - stood, results }
}

export const strategyRoutes: Route[] = [
  [
    'GET',
    '/projects/:slug/strategies',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.strategies
        .filter((s) => s.projectId === p.id)
        .map((s) => {
          const leads = ctx.state.enrollments.filter((e) => e.strategyId === s.id)
          const tally = outcomes(ctx.state, leads)
          return {
            id: s.id,
            name: s.name,
            status: s.status,
            launchedAt: s.launchedAt,
            leads: leads.length,
            contacted: tally.contacted,
            replied: tally.replied,
            positive: tally.positive,
            meetings: tally.meetings,
          }
        })
    },
  ],
  ['POST', '/projects/:slug/strategies', createStrategy],
  [
    'PATCH',
    '/strategies/:id',
    (ctx) => {
      const s = strategyOf(ctx)
      if (s.status === 'archived') throw conflict('The strategy is archived')
      checkFields(ctx.body)
      return { id: s.id, changed: applyFields(ctx, s, ctx.body) }
    },
  ],
  ['GET', '/strategies/:id', showStrategy],
  ['PUT', '/strategies/:id/plans', setPlans],
  ['PATCH', '/strategies/:id/steps/:stepId', updateStep],
  [
    'POST',
    '/strategies/:id/steps',
    (ctx) => {
      const s = strategyOf(ctx)
      const plan = planOf(s)
      if (!plan) throw conflict('The strategy has no plan templates', 'bh plan set')
      const after = Number(ctx.body.after ?? plan.steps.length)
      const step = toStep(ctx, (ctx.body.step ?? {}) as Body, after + 1)
      const dryRun = ctx.body.dryRun === true
      if (!dryRun) {
        plan.steps.splice(after, 0, step)
        plan.steps.forEach((st, i) => (st.position = i + 1))
      }
      return {
        planId: plan.id,
        position: after + 1,
        stepId: dryRun ? null : step.id,
        added: 0,
        passed: 0,
        ended: 0,
        noChannel: 0,
        linkedinPaused: 0,
        dryRun,
      }
    },
  ],
  ['POST', '/strategies/:id/enroll', enroll],
  ['POST', '/strategies/:id/contacts', stand],
  ['GET', '/strategies/:id/copy-queue', copyQueue],
  ['POST', '/copy/check', copyCheck],
  ['POST', '/copy', copyWrite],
  ['GET', '/messages/:id/preview', preview],
  ['POST', '/strategies/:id/launch', launch],
  [
    'POST',
    '/strategies/:id/pause',
    (ctx) => {
      const s = strategyOf(ctx)
      if (s.status !== 'active') throw conflict(`The strategy is ${s.status}`)
      s.status = 'paused'
      return { id: s.id, status: 'paused' }
    },
  ],
  [
    'POST',
    '/strategies/:id/mailboxes/repick',
    (ctx) => {
      const s = strategyOf(ctx)
      const dryRun = ctx.body.dryRun === true
      const stuck = ctx.state.enrollments.filter(
        (e) =>
          e.strategyId === s.id &&
          live(e) &&
          ctx.state.mailboxes.find((m) => m.id === e.mailboxId)?.status !== 'active',
      )
      const moves = stuck.flatMap((e) => {
        const to = pickMailbox(ctx, e.senderId)
        if (!to) return []
        const from = ctx.state.mailboxes.find((m) => m.id === e.mailboxId)?.address ?? null
        if (!dryRun) {
          e.mailboxId = to.id
          if (e.stuck === 'mailbox_disconnected') e.stuck = null
        }
        return [{ enrollmentId: e.id, from, to: to.address }]
      })
      return { dryRun, checked: stuck.length, moved: moves.length, moves }
    },
  ],
  ['POST', '/enrollments/:id/stop', stopLead],
  ['POST', '/enrollments/stop', overLeads(stopLead)],
  ['POST', '/enrollments/:id/pause', pauseLead],
  ['POST', '/enrollments/pause', overLeads(pauseLead)],
  ['POST', '/enrollments/:id/unpause', unpauseLead],
  ['POST', '/enrollments/unpause', overLeads(unpauseLead)],
  ['POST', '/enrollments/:id/resume', resumeLead],
  ['POST', '/enrollments/resume', overLeads(resumeLead)],
  ['GET', '/projects/:slug/leads', leadsPage],
]

function stopLead(ctx: Ctx) {
  const e = ownRow(
    ctx,
    ctx.state.enrollments.find((x) => x.id === ctx.params.id),
    'That lead',
  )
  if (!live(e)) throw conflict('Only a scheduled, running or paused lead can be stopped')
  e.status = 'stopped'
  e.stopReason = 'manual'
  for (const c of ctx.state.copies)
    if (c.enrollmentId === e.id && c.status !== 'sent') c.status = 'cancelled'
  return { id: e.id, status: 'stopped' }
}

function pauseLead(ctx: Ctx) {
  const e = ownRow(
    ctx,
    ctx.state.enrollments.find((x) => x.id === ctx.params.id),
    'That lead',
  )
  const until = str(ctx.body, 'until')
  if (until !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(until))
    throw invalid('until: Invalid input: expected a date, YYYY-MM-DD')
  const resumeAt = until ? `${until}T00:00:00.000Z` : null
  if (resumeAt && Date.parse(resumeAt) <= Date.parse(nowIso(ctx)))
    throw invalid(
      `${until} has begun already`,
      'Name a later day, or leave --until out to hold the lead until a person lets it go on',
    )
  const away = e.status === 'paused' && e.pauseReason === 'out_of_office'
  if (away && (!resumeAt || Date.parse(resumeAt) <= Date.parse(e.pausedUntil ?? '')))
    throw conflict(
      `The lead is held for an away note${e.pausedUntil ? ` until ${e.pausedUntil.slice(0, 10)}` : ''}`,
      'Hold it longer with a later day (until) and a note saying why (note); it goes on by itself on its day otherwise',
    )
  const running = e.status === 'active' || e.status === 'scheduled'
  if (!running && !(e.status === 'paused'))
    throw conflict(
      'Only a running or scheduled lead, one a person paused, or one held for an away note can be paused',
    )
  e.status = 'paused'
  e.pauseReason = 'manual'
  e.pausedUntil = resumeAt
  e.pauseNote = str(ctx.body, 'note') ?? null
  return { id: e.id, status: 'paused', pausedUntil: resumeAt }
}

function unpauseLead(ctx: Ctx) {
  const e = ownRow(
    ctx,
    ctx.state.enrollments.find((x) => x.id === ctx.params.id),
    'That lead',
  )
  if (e.status !== 'paused') throw conflict('Only a lead a person paused can be let go on here')
  e.status = 'active'
  e.pauseReason = null
  e.pausedUntil = null
  e.pauseNote = null
  return { id: e.id, status: 'active' }
}

function resumeLead(ctx: Ctx) {
  const e = ownRow(
    ctx,
    ctx.state.enrollments.find((x) => x.id === ctx.params.id),
    'That lead',
  )
  if (e.status !== 'stopped' || e.stopReason !== 'replied')
    throw conflict('Only a lead a reply stopped can be put back')
  e.status = 'active'
  e.stopReason = null
  for (const c of ctx.state.copies)
    if (c.enrollmentId === e.id && c.status === 'cancelled')
      c.status = c.body ? 'ready' : 'needs_copy'
  return { id: e.id, status: 'active' }
}

/**
 * An act over the leads a body names, each judged alone, as the engine answers it
 * (platform/each-row.ts): a lead that is not there refuses the request, any other refusal its own
 * row, and a dry run plays on a copy of the state.
 */
function overLeads(act: (ctx: Ctx) => object) {
  return (ctx: Ctx) => {
    // The leads by their ids, or as rows with a day, a note or a reason of their own.
    const own = new Map(
      (Array.isArray(ctx.body.rows) ? (ctx.body.rows as Record<string, unknown>[]) : []).map(
        ({ enrollmentId, ...said }) => [String(enrollmentId), said],
      ),
    )
    const named = own.size ? [...own.keys()] : ctx.body.enrollmentIds
    if (!Array.isArray(named) || !named.length)
      throw invalid('enrollmentIds: Invalid input: expected array')
    const ids = [...new Set(named.map(String))]
    for (const lead of ids)
      ownRow(
        ctx,
        ctx.state.enrollments.find((x) => x.id === lead),
        'That lead',
      )
    const dryRun = ctx.body.dryRun === true
    const state = dryRun ? structuredClone(ctx.state) : ctx.state
    const results = ids.map((lead) => {
      try {
        return {
          ...act({ ...ctx, state, params: { id: lead }, body: { ...ctx.body, ...own.get(lead) } }),
          id: lead,
        }
      } catch (error) {
        // What is wrong with the request itself is refused whole.
        if (!(error instanceof Refusal) || error.status === 400) throw error
        const { code, message, hint } = error
        return { id: lead, refused: code, why: message, ...(hint ? { hint } : {}) }
      }
    })
    const refused = results.filter((r) => 'refused' in r).length
    return { dryRun, done: results.length - refused, refused, results }
  }
}

const LEAD_STATES = ['all', 'in_plan', 'paused', 'stuck', 'replied', 'ended'] as const

/** A lead's state as `bh leads --state` filters it (enrollments/plan.ts, stateOfRow). */
function leadState(e: Enrollment): (typeof LEAD_STATES)[number] {
  if (e.status === 'active' && e.stuck) return 'stuck'
  if (e.status === 'active' || e.status === 'scheduled') return 'in_plan'
  if (e.status === 'paused') return 'paused'
  if (e.stopReason === 'replied') return 'replied'
  return 'ended'
}

/** `bh leads`: a page of the project's leads, the total and the count per state, as the engine pages them. */
function leadsPage(ctx: Ctx) {
  const p = projectOf(ctx)
  const strategy = ctx.query.get('strategy') ?? ctx.query.get('strategyId')
  const segment = ctx.query.get('segment')
  const state = (ctx.query.get('state') ?? 'all') as (typeof LEAD_STATES)[number]
  if (!LEAD_STATES.includes(state))
    throw invalid(`state: Invalid option: expected one of ${LEAD_STATES.join('|')}`)
  const q = (ctx.query.get('q') ?? '').trim().toLowerCase()
  const limit = Number(ctx.query.get('limit') ?? 100)
  const offset = Number(ctx.query.get('offset') ?? 0)
  const rows = ctx.state.enrollments
    .filter(
      (e) =>
        e.projectId === p.id &&
        (!strategy || e.strategyId === strategy) &&
        (!segment || e.segmentId === segment),
    )
    .map((e) => {
      const c = ctx.state.contacts.find((x) => x.id === e.contactId)
      const company = companyOf(ctx.state, c)
      const s = ctx.state.strategies.find((x) => x.id === e.strategyId)
      const copies = ctx.state.copies
        .filter((x) => x.enrollmentId === e.id)
        .sort((a, b) => a.position - b.position)
      const next = copies.find((x) => x.status === 'needs_copy' || x.status === 'ready')
      const step = next && s ? planOf(s)?.steps.find((x) => x.id === next.stepId) : undefined
      const lastSent = ctx.state.messages
        .filter((m) =>
          ctx.state.threads.some((t) => t.id === m.threadId && t.enrollmentId === e.id),
        )
        .map((m) => m.sentAt)
        .sort()
        .at(-1)
      return {
        e,
        row: {
          id: e.id,
          status: e.status,
          kind: e.kind,
          stopReason: e.stopReason,
          pauseReason: e.status === 'paused' && e.pausedUntil ? `until ${e.pausedUntil}` : null,
          pauseNote: e.status === 'paused' ? (e.pauseNote ?? null) : null,
          // The training plays every lead on all its channels: none is taken off one.
          channelsOff: [] as string[],
          stuckReason: e.stuck,
          stuckCode: e.stuck ? 'stuck' : null,
          stuckStep: null,
          currentStep: e.sent.length ? Math.max(...e.sent) : 0,
          enrolledAt: e.createdAt,
          strategyId: e.strategyId,
          strategy: s?.name ?? '',
          contactId: e.contactId,
          lead: contactName(c),
          title: c?.title ?? null,
          email: c?.email ?? null,
          esp: null,
          company: company?.name ?? null,
          domain: company?.domain ?? null,
          labels: [] as string[],
          companyLabels: [] as string[],
          segment: ctx.state.segments.find((x) => x.id === e.segmentId)?.name ?? null,
          steps: copies.length,
          nextChannel: step?.channel ?? null,
          nextAt: null,
          lastTouchAt: lastSent ?? null,
        },
      }
    })
    .filter(
      ({ row }) =>
        !q ||
        [row.lead, row.company, row.domain, row.email].some((x) => x?.toLowerCase().includes(q)),
    )
  const counts = Object.fromEntries(LEAD_STATES.map((k) => [k, 0])) as Record<
    (typeof LEAD_STATES)[number],
    number
  >
  for (const { e } of rows) {
    counts[leadState(e)] += 1
    counts.all += 1
  }
  const inState = rows.filter(({ e }) => state === 'all' || leadState(e) === state)
  return {
    leads: inState.slice(offset, offset + limit).map(({ row }) => row),
    total: inState.length,
    counts,
    esps: inState.length ? [{ esp: 'pending', count: inState.length }] : [],
    limit,
    offset,
  }
}
