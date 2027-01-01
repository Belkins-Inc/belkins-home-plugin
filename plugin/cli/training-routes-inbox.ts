import {
  type Body,
  conflict,
  created,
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
import { dncEntryFor } from './training-rules.ts'
import type { CallList, Enrollment, Meeting, Message, Reply, Thread } from './training-state.ts'
import { companyOf, contactName, live, meetingRow } from './training-view.ts'
import { CLASSES, NO_ANSWER, WANTS_TO_TALK } from './reply-classes.ts'
import { applyClass } from './training-world.ts'

// Replies and what follows them: the inbox, threads, triage and its rules, answers to approve,
// meetings, re-engagements and referrals, call lists and the dialer, and system mail
// (apps/engine/src/modules/{inbox,enrollments/followups,meetings,calls,dialer,system-mail}).

const LISTED = ['reply', 'auto_reply', 'bounce']

const dateIso = (ymd: string | null) => (ymd ? `${ymd}T00:00:00.000Z` : null)

function threadOf(ctx: Ctx, threadId: string): Thread {
  return ownRow(
    ctx,
    ctx.state.threads.find((t) => t.id === threadId),
    'That thread',
  )
}

const enrollmentOf = (ctx: Ctx, t: Thread): Enrollment | undefined =>
  ctx.state.enrollments.find((e) => e.id === t.enrollmentId)

function inboxRow(ctx: Ctx, m: Message) {
  const t = ctx.state.threads.find((x) => x.id === m.threadId)!
  const contact = ctx.state.contacts.find((c) => c.id === t.contactId)
  const e = enrollmentOf(ctx, t)
  return {
    id: m.id,
    threadId: m.threadId,
    kind: m.kind,
    at: m.sentAt,
    from: m.from,
    subject: m.subject,
    body: m.body,
    classification: m.classification,
    note: m.note,
    followUpOn: dateIso(m.followUpOn),
    triagedAt: m.triagedAt,
    keptAt: null,
    firstName: contact?.first ?? null,
    lastName: contact?.last ?? null,
    title: contact?.title ?? null,
    company: companyOf(ctx.state, contact)?.name ?? null,
    strategyId: e?.strategyId ?? null,
    leadStatus: e?.status ?? null,
  }
}

/** The prefixes a mail client puts before a subject it answers (inbox/answers.ts). */
const ANSWER_PREFIX = /^(?:(?:re|aw|sv|antw|odp|vs)[ \t]*:[ \t]*)+/i

/** What a new answer goes under, unless a person sets one: one "Re: ", as answerSubject does. */
function answerSubject(lastIn: string | null | undefined, thread: string | null | undefined) {
  const base = (lastIn?.trim() || thread?.trim() || '').replace(ANSWER_PREFIX, '').trim()
  return base ? `Re: ${base}` : 'Re:'
}

/** The deal stages a person sets on a lead (inbox/routes.ts). */
const DEAL_STAGES = ['opportunity', 'proposal', 'won', 'lost']

/** A thread's stage, as the inbox computes it. */
function stageOf(ctx: Ctx, t: Thread): string | null {
  if (t.status === 'closed') return 'closed'
  if (ctx.state.meetings.some((m) => m.threadId === t.id && m.status !== 'cancelled'))
    return 'meeting'
  if (ctx.state.replies.some((r) => r.threadId === t.id && r.status === 'draft')) return 'draft'
  const last = ctx.state.messages.filter((m) => m.threadId === t.id).at(-1)
  if (!last) return null
  return last.direction === 'in' ? 'reply' : 'waiting'
}

function threadListRow(ctx: Ctx, t: Thread) {
  const messages = ctx.state.messages.filter((m) => m.threadId === t.id)
  const last = messages.at(-1)
  const lastIn = messages.filter((m) => m.direction === 'in').at(-1)
  const contact = ctx.state.contacts.find((c) => c.id === t.contactId)
  return {
    id: t.id,
    status: t.status === 'closed' ? 'closed' : last?.direction === 'out' ? 'waiting' : 'open',
    channel: t.channel,
    subject: messages.find((m) => m.subject)?.subject ?? null,
    lastMessageAt: last?.sentAt ?? null,
    mailbox: t.mailbox,
    lead: contact?.email ?? null,
    lastFrom: last?.from ?? null,
    lastClass: lastIn?.classification ?? null,
    stage: stageOf(ctx, t),
    link: null,
  }
}

/** Whom an email answer in the thread goes to: whoever wrote last, else its lead; null on LinkedIn. */
function answerGoesTo(ctx: Ctx, t: Thread): string | null {
  if (t.channel !== 'email') return null
  const last = ctx.state.messages.findLast(
    (m) =>
      m.threadId === t.id && m.direction === 'in' && m.kind !== 'booking' && m.kind !== 'bounce',
  )
  return last?.from ?? ctx.state.contacts.find((c) => c.id === t.contactId)?.email ?? null
}

function replyRow(r: Reply, to: string | null) {
  return {
    id: r.id,
    status: r.status,
    body: r.body,
    note: r.note,
    cc: [],
    bcc: [],
    to,
    inReplyTo: null,
    draftedVia: 'api',
    approvedAt: r.approvedAt,
    sentAt: r.sentAt,
    lastError: null,
    files: [],
    subject: r.subject,
  }
}

function threadAnswer(ctx: Ctx, t: Thread) {
  const p = ctx.state.projects.find((x) => x.id === t.projectId)!
  const contact = ctx.state.contacts.find((c) => c.id === t.contactId)
  const company = companyOf(ctx.state, contact)
  const e = enrollmentOf(ctx, t)
  const s = e && ctx.state.strategies.find((x) => x.id === e.strategyId)
  const messages = ctx.state.messages.filter((m) => m.threadId === t.id)
  // A booking notice is the booking page's mail, not the lead's: a reply never takes its subject.
  const lastInSubject = messages
    .filter((m) => m.direction === 'in' && m.kind !== 'booking' && m.subject)
    .at(-1)?.subject
  const firstSubject = messages.find((m) => m.subject)?.subject
  const sender = ctx.state.senders.find((x) => x.id === e?.senderId)
  const colleagues = ctx.state.enrollments
    .filter(
      (x) =>
        x.id !== e?.id &&
        live(x) &&
        companyOf(
          ctx.state,
          ctx.state.contacts.find((c) => c.id === x.contactId),
        )?.id === company?.id &&
        company,
    )
    .map((x) => {
      const c = ctx.state.contacts.find((y) => y.id === x.contactId)
      const st = ctx.state.strategies.find((y) => y.id === x.strategyId)
      return {
        enrollmentId: x.id,
        contactId: x.contactId,
        firstName: c?.first ?? null,
        lastName: c?.last ?? null,
        email: c?.email ?? null,
        title: c?.title ?? null,
        strategyId: x.strategyId,
        strategy: st?.name ?? '',
        status: x.status,
        pauseReason: x.status === 'paused' ? 'company_meeting' : null,
        step: x.sent.length,
        steps: st?.plans[0]?.steps.length ?? 0,
        nextAt: null,
        nextChannel: null,
        inThread: false,
        inDraft: false,
      }
    })
  return {
    id: t.id,
    projectId: p.id,
    project: p.slug,
    subject: firstSubject ?? null,
    status:
      t.status === 'closed' ? 'closed' : messages.at(-1)?.direction === 'out' ? 'waiting' : 'open',
    closedAt: t.status === 'closed' ? (t.closedAt ?? null) : null,
    closedBy: t.status === 'closed' ? ctx.state.person.name : null,
    closedNote: t.closeNote,
    enrollmentId: t.enrollmentId,
    contactId: t.contactId,
    firstName: contact?.first ?? null,
    lastName: contact?.last ?? null,
    email: contact?.email ?? null,
    emailStatus: contact?.emailStatus ?? null,
    mailbox: t.mailbox,
    continues: null,
    continuedIn: [],
    channel: t.channel,
    sender: sender?.name ?? null,
    linkedinProfile: t.channel === 'linkedin' ? t.mailbox : null,
    linkedinUrl: contact?.linkedin ?? null,
    title: contact?.title ?? null,
    dealStage: t.stage,
    timezone: null,
    company: company?.name ?? null,
    domain: company?.domain ?? null,
    labels: [],
    companyLabels: [],
    companyLinkedinUrl: company?.linkedin ?? null,
    industry: company?.industry ?? null,
    employees: company?.employees ?? null,
    country: company?.country ?? null,
    strategyId: s?.id ?? null,
    strategy: s?.name ?? null,
    leadStatus: e?.status ?? null,
    stopReason: e?.stopReason ?? null,
    pauseReason: e?.status === 'paused' ? 'out_of_office' : null,
    pausedUntil: e?.pausedUntil ?? null,
    stuckReason: null,
    stuckCode: e?.stuck ?? null,
    stuckStep: null,
    link: null,
    replyTo: answerGoesTo(ctx, t),
    replyCc: [],
    replySubject: t.channel === 'email' ? answerSubject(lastInSubject, firstSubject) : null,
    colleagues,
    messages: messages.map((m) => ({
      step: m.kind === 'step' ? (m.reaction ?? null) : null,
      followUpOn: dateIso(m.followUpOn),
      triagedBy: m.triagedAt ? ctx.state.person.name : null,
      id: m.id,
      direction: m.direction,
      kind:
        m.kind === 'step'
          ? 'outreach'
          : m.kind === 'answer'
            ? 'manual'
            : m.kind === 'booking'
              ? 'auto_reply'
              : m.kind,
      at: m.sentAt,
      from: m.from,
      to: [m.to],
      cc: null,
      ccHeader: null,
      subject: m.subject,
      body: m.body,
      attachments: null,
      bodyMissing: false,
      classification: m.classification,
      note: m.note,
      triagedAt: m.triagedAt,
      triagedVia: m.triagedAt ? 'api' : null,
      named: null,
    })),
    replies: ctx.state.replies
      .filter((r) => r.threadId === t.id)
      .map((r) => replyRow(r, answerGoesTo(ctx, t))),
  }
}

function triage(ctx: Ctx) {
  const m = ownRow(
    ctx,
    ctx.state.messages.find((x) => x.id === ctx.params.id && x.direction === 'in'),
    'That inbound message',
  )
  const cls = str(ctx.body, 'classification')
  if (cls && !CLASSES.includes(cls))
    throw invalid(
      `classification: Invalid option: expected one of ${CLASSES.map((c) => `"${c}"`).join('|')}`,
    )
  for (const key of ['followUpOn', 'returnDate'])
    if (ctx.body[key] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(ctx.body[key])))
      throw invalid(`${key}: YYYY-MM-DD`)
  const t = ctx.state.threads.find((x) => x.id === m.threadId)!
  const e = enrollmentOf(ctx, t)
  const changes =
    !!cls &&
    (cls !== m.classification ||
      ctx.body.followUpOn !== undefined ||
      ctx.body.returnDate !== undefined)
  if (cls) m.classification = cls
  if (str(ctx.body, 'note')) m.note = str(ctx.body, 'note')!
  if (str(ctx.body, 'followUpOn')) m.followUpOn = str(ctx.body, 'followUpOn')!
  if (str(ctx.body, 'returnDate')) m.returnOn = str(ctx.body, 'returnDate')!
  if (changes) applyClass(ctx.state, m, e, nowIso(ctx))
  m.triaged = true
  m.triagedAt = nowIso(ctx)
  return {
    id: m.id,
    classification: m.classification,
    note: m.note,
    triagedAt: m.triagedAt,
    keptAt: null,
    heldUntil: m.classification === 'unsubscribe' && changes ? nowIso(ctx, 1) : null,
  }
}

function draftReply(ctx: Ctx) {
  const t = threadOf(ctx, ctx.params.id!)
  const body = need(ctx.body, 'body')
  for (const r of ctx.state.replies)
    if (r.threadId === t.id && r.status === 'draft') r.status = 'discarded'
  const previous = ctx.state.replies.filter((r) => r.threadId === t.id).at(-1)
  const lastIn = ctx.state.messages
    .filter((m) => m.threadId === t.id && m.direction === 'in' && m.kind !== 'booking' && m.subject)
    .at(-1)
  const subject =
    t.channel === 'email'
      ? (str(ctx.body, 'subject') ??
        answerSubject(
          lastIn?.subject,
          ctx.state.messages.find((m) => m.threadId === t.id && m.subject)?.subject,
        ))
      : null
  const r: Reply = {
    id: id(ctx),
    projectId: t.projectId,
    createdAt: nowIso(ctx),
    threadId: t.id,
    body,
    subject,
    status: 'draft',
    note: str(ctx.body, 'note') ?? null,
    approvedAt: null,
    sentAt: null,
    by: ctx.state.person.id,
  }
  ctx.state.replies.push(r)
  return {
    id: r.id,
    status: 'draft',
    cc: [],
    bcc: [],
    previousId: previous?.id ?? null,
    reviewerId: null,
    to: answerGoesTo(ctx, t),
    inReplyTo: null,
    files: [],
    slots: [],
    subject,
    link: null,
  }
}

function approveReply(ctx: Ctx) {
  const r = ownRow(
    ctx,
    ctx.state.replies.find((x) => x.id === ctx.params.id),
    'That reply',
  )
  if (r.status !== 'draft')
    throw new Refusal(409, 'not_a_draft', `That reply is ${r.status}, not a draft`)
  if (str(ctx.body, 'body')) r.body = str(ctx.body, 'body')!
  if (typeof ctx.body.subject === 'string') r.subject = ctx.body.subject || r.subject
  r.status = 'approved'
  r.approvedAt = nowIso(ctx)
  const t = ctx.state.threads.find((x) => x.id === r.threadId)!
  for (const m of ctx.state.messages)
    if (m.threadId === t.id && m.direction === 'in' && !m.triaged) {
      m.triaged = true
      m.triagedAt = nowIso(ctx)
    }
  for (const task of ctx.state.tasks)
    if (task.status === 'open' && task.kind === 'answer' && task.body === t.id) {
      task.status = 'done'
      task.closedAt = nowIso(ctx)
    }
  const contact = ctx.state.contacts.find((c) => c.id === t.contactId)
  return {
    id: r.id,
    status: 'approved',
    cc: [],
    bcc: [],
    sendAt: null,
    approvedAt: r.approvedAt,
    inReplyTo: null,
    from: t.mailbox,
    to: t.channel === 'email' ? answerGoesTo(ctx, t) : (contact?.linkedin ?? null),
    subject: r.subject,
    sendsAt: nowIso(ctx, 1),
    link: null,
  }
}

function bookingFor(ctx: Ctx, contactId: string | null, at: string) {
  return ctx.state.bookings.find(
    (b) => b.contactId === contactId && Math.abs(Date.parse(b.at) - Date.parse(at)) < 3 * 3_600_000,
  )
}

function recordMeeting(ctx: Ctx) {
  const p = projectOf(ctx)
  const at = need(ctx.body, 'at')
  if (Number.isNaN(Date.parse(at))) throw invalid('at: Invalid ISO datetime')
  const threadId = str(ctx.body, 'threadId') ?? null
  const t = threadId ? threadOf(ctx, threadId) : undefined
  const contactId = str(ctx.body, 'contactId') ?? t?.contactId ?? null
  if (!contactId) throw invalid('name the lead: contactId or threadId')
  if (t && !t.contactId) throw conflict('That thread has no lead')
  const calendarId = str(ctx.body, 'calendarId') ?? null
  if (!calendarId && !str(ctx.body, 'bookedThrough'))
    throw invalid('say where: calendarId or bookedThrough')
  const calendar = calendarId
    ? ctx.state.calendars.find((c) => c.id === calendarId && c.projectId === p.id)
    : undefined
  if (calendarId && !calendar) throw notFound('That calendar')
  const iso = new Date(at).toISOString()
  const already = ctx.state.meetings.find(
    (m) =>
      m.contactId === contactId && m.at === iso && m.status !== 'cancelled' && m.status !== 'void',
  )
  if (already)
    throw conflict('That meeting is already in Home', `bh meetings — it is ${already.id}`)
  const booking = bookingFor(ctx, contactId, iso)
  const m: Meeting = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    contactId,
    threadId: t?.id ?? null,
    calendarId,
    at: iso,
    minutes: Number(ctx.body.minutes ?? calendar?.meetingMinutes ?? 30),
    status: ctx.body.pending === true ? 'scheduled' : 'scheduled',
    outcome: null,
    source: 'record',
    fate: booking?.fate ?? null,
    settledAt: null,
  }
  ctx.state.meetings.push(m)
  return created({
    id: m.id,
    status: 'scheduled',
    scheduledAt: m.at,
    minutes: m.minutes,
    senderId: calendar?.senderId ?? null,
    calendarId,
    bookedThrough: str(ctx.body, 'bookedThrough') ?? calendar?.name ?? 'external',
    pausedColleagues: 0,
  })
}

function updateMeeting(ctx: Ctx) {
  const m = ownRow(
    ctx,
    ctx.state.meetings.find((x) => x.id === ctx.params.id),
    'That meeting',
  )
  const status = str(ctx.body, 'status')
  const outcome = str(ctx.body, 'outcome')
  const noShowBy = str(ctx.body, 'noShowBy')
  if (!['scheduled', 'held', 'no_show'].includes(m.status))
    throw conflict(`That meeting is ${m.status === 'void' ? 'cancelled' : m.status}`)
  if (status && !['held', 'no_show', 'pending', 'scheduled'].includes(status))
    throw invalid('status: Invalid option: expected one of "held"|"no_show"|"pending"|"scheduled"')
  if (status && Date.parse(m.at) > Date.parse(nowIso(ctx)) + 3_600_000)
    throw conflict('That meeting has not happened yet')
  if (outcome && (status ?? m.status) !== 'held')
    throw invalid('Only a held meeting has an outcome', '--status held')
  if (noShowBy && !['lead', 'rep', 'both'].includes(noShowBy))
    throw invalid('noShowBy: Invalid option: expected one of "lead"|"rep"|"both"')
  if (noShowBy && (status ?? m.status) !== 'no_show')
    throw invalid('Only a no-show has somebody who missed it', '--status no_show')
  if (status && status !== m.status) m.noShowBy = null
  if (status) m.status = status as Meeting['status']
  if (status === 'no_show') m.outcome = null
  if (noShowBy) m.noShowBy = noShowBy as Meeting['noShowBy']
  if (outcome) m.outcome = outcome
  if (status) m.settledAt = nowIso(ctx)
  return { id: m.id, status: m.status, outcome: m.outcome, clientFeedback: null }
}

/** A lead's new enrolment in the same strategy: a re-engagement or a referred colleague. */
function followOn(
  ctx: Ctx,
  from: Enrollment,
  contactId: string,
  kind: 're_engagement' | 'referral',
  startDay: number,
) {
  const s = ctx.state.strategies.find((x) => x.id === from.strategyId)!
  if (s.status === 'archived') throw conflict('The strategy is archived')
  const plan = s.plans[0]
  if (!plan?.steps.length)
    throw new Refusal(409, 'no_plan', 'The earlier lead has no plan template to follow')
  const e: Enrollment = {
    ...from,
    id: id(ctx),
    createdAt: nowIso(ctx),
    contactId,
    kind,
    bouncedStep: null,
    status: 'scheduled',
    startDay,
    stopReason: null,
    pausedUntil: null,
    sent: [],
    sentOn: {},
    lastSentDay: null,
    acceptedDay: null,
    stuck: null,
    referredBy: kind === 'referral' ? from.contactId : null,
  }
  ctx.state.enrollments.push(e)
  ctx.state.enrolled.push({ contactId, day: ctx.state.day })
  for (const step of plan.steps) {
    const bare = (step.channel === 'linkedin_invite' && step.withoutNote) || step.channel === 'call'
    ctx.state.copies.push({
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
    })
  }
  return { e, steps: plan.steps.length }
}

function inboundOf(ctx: Ctx) {
  const m = ctx.state.messages.find((x) => x.id === ctx.params.id && x.direction === 'in')
  const t = m && ctx.state.threads.find((x) => x.id === m.threadId)
  const e = t && enrollmentOf(ctx, t)
  if (!m || !e) throw notFound("That reply (an inbound message in a lead's thread)")
  return { m: ownRow(ctx, m, 'That reply'), e }
}

function reengage(ctx: Ctx) {
  const { m, e } = inboundOf(ctx)
  const on = str(ctx.body, 'on') ?? m.followUpOn
  if (!on)
    throw new Refusal(
      400,
      'no_date',
      'When should we write again?',
      'Pass --on YYYY-MM-DD, or triage the reply with --follow-up first',
    )
  const day =
    Math.round(
      (Date.parse(`${on}T00:00:00Z`) - Date.parse(`${ctx.sc.start}T00:00:00Z`)) / 86_400_000,
    ) + 1
  if (day <= ctx.state.day) throw invalid('A re-engagement starts on a future day')
  const contact = ctx.state.contacts.find((c) => c.id === e.contactId)!
  if (dncEntryFor(ctx.state, e.projectId, contact.email ?? ''))
    throw new Refusal(409, 'dnc', 'The contact is on the do-not-contact list')
  if (ctx.state.enrollments.some((x) => x.contactId === contact.id && live(x)))
    throw new Refusal(409, 'already_live', 'The contact is already in a live strategy')
  const { e: next, steps } = followOn(ctx, e, contact.id, 're_engagement', day)
  return { enrollmentId: next.id, startsAt: on, steps, needsCopy: steps }
}

function refer(ctx: Ctx) {
  const { e } = inboundOf(ctx)
  const email = need(ctx.body, 'email').toLowerCase()
  const lead = ctx.state.contacts.find((c) => c.id === e.contactId)!
  const blocked = dncEntryFor(ctx.state, e.projectId, email)
  if (blocked) throw new Refusal(409, 'dnc', `${blocked.value} is on the do-not-contact list`)
  const checked = ctx.state.addressChecks.find((a) => a.address === email)
  if (checked && checked.status === 'invalid')
    throw new Refusal(
      409,
      'invalid_address',
      `${email} is invalid`,
      'Check or replace the address before referring this colleague',
    )
  let colleague = ctx.state.contacts.find((c) => c.projectId === e.projectId && c.email === email)
  const person = ctx.sc.universe.people.find((x) => x.email === email)
  if (!colleague) {
    colleague = {
      id: id(ctx),
      projectId: e.projectId,
      createdAt: nowIso(ctx),
      companyId: lead.companyId,
      first: str(ctx.body, 'firstName') ?? person?.first ?? null,
      last: str(ctx.body, 'lastName') ?? person?.last ?? null,
      title: str(ctx.body, 'title') ?? person?.title ?? null,
      email,
      emailStatus: checked?.status === 'valid' ? 'valid' : null,
      linkedin: person?.linkedin ?? null,
      personKey: person?.key ?? null,
      // Where it came from is the contact's source, not one of its facts (inbox/colleagues.ts).
      facts: {},
      referredBy: lead.id,
    }
    ctx.state.contacts.push(colleague)
  }
  if (ctx.state.enrollments.some((x) => x.contactId === colleague.id && live(x)))
    throw new Refusal(409, 'already_live', 'The contact is already in a live strategy')
  const { e: next, steps } = followOn(ctx, e, colleague.id, 'referral', ctx.state.day)
  next.status = 'active'
  const mailbox = ctx.state.mailboxes.find((x) => x.id === next.mailboxId)
  return {
    contactId: colleague.id,
    enrollmentId: next.id,
    steps,
    referredBy: contactName(lead) ?? '',
    ...(mailbox ? { mailbox: mailbox.address } : {}),
  }
}

function callListRow(ctx: Ctx, l: CallList) {
  return {
    id: l.id,
    name: l.name,
    note: null,
    contacts: l.rows.length,
    withdrawn: l.rows.filter((r) => r.withdrawnAt).length,
    called: l.rows.filter((r) => r.calledAt).length,
    meetings: l.rows.filter((r) => r.outcome === 'meeting').length,
    createdBy: ctx.state.person.name,
    createdVia: 'api',
    createdAt: l.createdAt,
    dialerListId: l.pushedAt ? `dl-${l.id.slice(0, 8)}` : null,
    dialerPushedAt: l.pushedAt,
    dialerError: null,
    offQueueSince: null,
    caller: null,
    attempts: null,
    stepId: null,
    link: null,
  }
}

const pushed = (l: CallList) => ({
  dialerListId: `dl-${l.id.slice(0, 8)}`,
  members: l.rows.length,
  skipped: [],
  queueId: 'q-training',
  error: null,
})

function callRows(ctx: Ctx, projectId: string, rows: Body[], existing: CallList | null) {
  const rejected: { contactId: string; reason: string }[] = []
  const accepted = rows.flatMap((row) => {
    const contactId = String(row.contactId ?? '')
    const c = ctx.state.contacts.find((x) => x.id === contactId && x.projectId === projectId)
    if (!c) return (rejected.push({ contactId, reason: 'not a contact of this project' }), [])
    if (dncEntryFor(ctx.state, projectId, c.email ?? ''))
      return (rejected.push({ contactId, reason: 'on do-not-contact' }), [])
    const phones = ctx.state.phones.filter((x) => x.contactId === c.id && x.state === 'active')
    if (!phones.length) return (rejected.push({ contactId, reason: 'no phone number' }), [])
    if (existing?.rows.some((r) => r.contactId === c.id))
      return (rejected.push({ contactId, reason: 'already on this list' }), [])
    return [{ contactId, script: str(row, 'script') ?? null, reason: str(row, 'reason') ?? null }]
  })
  if (rejected.length)
    throw new Refusal(
      400,
      'invalid_request',
      `${rejected.length} of ${rows.length} contacts cannot go on this list`,
      'Drop them, add a number with bh phones add, or pass allowRepeat for people already on another list',
      { rejected },
    )
  return accepted
}

function createCallList(ctx: Ctx) {
  const p = projectOf(ctx)
  const name = need(ctx.body, 'name')
  if (ctx.state.callLists.some((l) => l.projectId === p.id && l.name === name))
    throw conflict(`A call list named "${name}" already exists`, 'Give the list another name')
  const rows = Array.isArray(ctx.body.contacts) ? (ctx.body.contacts as Body[]) : []
  if (!rows.length) throw invalid('contacts: Too small: expected array to have >=1 items')
  const accepted = callRows(ctx, p.id, rows, null)
  const list: CallList = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    name,
    strategyId: null,
    pushedAt: nowIso(ctx),
    pushedDay: ctx.state.day,
    rows: accepted.map((r, i) => ({
      ...r,
      position: i + 1,
      outcome: null,
      note: null,
      calledAt: null,
    })),
  }
  ctx.state.callLists.push(list)
  return { ...callListRow(ctx, list), dialer: pushed(list) }
}

function callListShow(ctx: Ctx) {
  const l = ownRow(
    ctx,
    ctx.state.callLists.find((x) => x.id === ctx.params.id),
    'That call list',
  )
  const p = ctx.state.projects.find((x) => x.id === l.projectId)!
  return {
    ...callListRow(ctx, l),
    project: p.slug,
    people: l.rows.map((r) => {
      const c = ctx.state.contacts.find((x) => x.id === r.contactId)
      const company = companyOf(ctx.state, c)
      const e = ctx.state.enrollments.find((x) => x.contactId === r.contactId)
      const s = e && ctx.state.strategies.find((x) => x.id === e.strategyId)
      const emails = ctx.state.messages.filter(
        (m) =>
          m.direction === 'out' &&
          m.kind === 'step' &&
          m.channel === 'email' &&
          ctx.state.threads.find((t) => t.id === m.threadId)?.contactId === r.contactId,
      )
      return {
        position: r.position,
        contactId: r.contactId,
        firstName: c?.first ?? null,
        lastName: c?.last ?? null,
        title: c?.title ?? null,
        company: company?.name ?? null,
        domain: company?.domain ?? null,
        phone: ctx.state.phones.find((x) => x.contactId === r.contactId)?.number ?? '',
        email: c?.email ?? null,
        linkedinUrl: c?.linkedin ?? null,
        reason: r.reason,
        script: r.script,
        enrollmentId: e?.id ?? null,
        strategy: s?.name ?? null,
        emailsSent: emails.length,
        lastSubject: emails.find((m) => m.subject)?.subject ?? null,
        outcome: r.outcome,
        outcomeNote: r.note,
        outcomeAt: r.calledAt,
        outcomeBy: r.calledAt ? 'Belkins Dialer' : null,
        outcomeVia: r.calledAt ? 'dialer' : null,
        dialerSkipped: null,
        closedReason: null,
        closedAt: null,
        attempts: r.calledAt ? 1 : null,
        withdrawnAt: r.withdrawnAt ?? null,
        withdrawnReason: r.withdrawnAt ? 'removed' : null,
        withdrawnBy: r.withdrawnAt ? ctx.state.person.name : null,
        withdrawnVia: r.withdrawnAt ? 'api' : null,
        withdrawnNote: r.withdrawnReason ?? null,
      }
    }),
    calls: l.rows
      .filter((r) => r.calledAt)
      .map((r) => ({
        callId: `call-${r.contactId.slice(0, 8)}`,
        contactId: r.contactId,
        placedAt: r.calledAt!,
        endedAt: r.calledAt,
        talkSeconds: r.outcome === 'no_answer' ? null : 180,
        connected: r.outcome !== 'no_answer',
        conversation: r.outcome !== 'no_answer',
        outcome:
          r.outcome === 'meeting'
            ? 'MEETING_BOOKED'
            : r.outcome === 'call_back'
              ? 'CALLBACK'
              : 'NO_ANSWER',
        notes: r.note,
        followUpAt: null,
        lossReason: null,
        referral: null,
      })),
  }
}

/**
 * `bh answers`: the leads' replies waiting for our answer, across the run's projects, those who
 * want to talk first (apps/engine/src/modules/inbox/writing.ts). A reply is answered once anything
 * of ours went out in its thread after it, or a draft of ours waits there (draftId says which).
 */
function answersWaiting(ctx: Ctx) {
  const { state } = ctx
  const items = state.messages
    .filter(
      (m) =>
        m.direction === 'in' &&
        m.kind === 'reply' &&
        m.classification !== null &&
        !NO_ANSWER.includes(m.classification),
    )
    .flatMap((m) => {
      const t = state.threads.find((x) => x.id === m.threadId)
      if (!t || t.status !== 'open') return []
      const later = state.messages.some(
        (x) => x.threadId === t.id && x.direction === 'out' && x.sentAt > m.sentAt,
      )
      const sent = state.replies.some(
        (r) =>
          r.threadId === t.id && ['approved', 'sent'].includes(r.status) && r.createdAt > m.sentAt,
      )
      if (later || sent) return []
      const p = state.projects.find((x) => x.id === m.projectId)
      const c = state.contacts.find((x) => x.id === t.contactId)
      return [
        {
          kind: 'reply' as const,
          project: p?.slug ?? '',
          projectName: p?.name ?? '',
          urgent: WANTS_TO_TALK.includes(m.classification ?? ''),
          at: m.sentAt,
          threadId: t.id,
          messageId: m.id,
          draftId:
            state.replies.find((r) => r.threadId === t.id && r.status === 'draft')?.id ?? null,
          lead: c ? contactName(c) : m.from,
          classification: m.classification,
          ask: null,
          askedBy: null,
          questionId: null,
          question: null,
          answer: null,
          strategyId: null,
          strategy: null,
          steps: null,
        },
      ]
    })
  return items.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.at.localeCompare(b.at))
}

export const inboxRoutes: Route[] = [
  [
    'GET',
    '/projects/:slug/inbox',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.messages
        .filter(
          (m) =>
            m.projectId === p.id && m.direction === 'in' && LISTED.includes(m.kind) && !m.triaged,
        )
        .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
        .map((m) => inboxRow(ctx, m))
    },
  ],
  [
    'GET',
    '/projects/:slug/threads',
    (ctx) => {
      const p = projectOf(ctx)
      const status = ctx.query.get('status')
      return ctx.state.threads
        .filter((t) => t.projectId === p.id)
        .map((t) => threadListRow(ctx, t))
        .filter((t) => !status || t.status === status)
        .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''))
    },
  ],
  ['GET', '/threads/:id', (ctx) => threadAnswer(ctx, threadOf(ctx, ctx.params.id!))],
  [
    'POST',
    '/threads/read',
    (ctx) => ({
      threads: ((ctx.body.threadIds as string[] | undefined) ?? []).map((id) =>
        threadAnswer(ctx, threadOf(ctx, id)),
      ),
    }),
  ],
  [
    'POST',
    '/threads/:id/deal-stage',
    (ctx) => {
      // The deal stage is the lead's (the contact's), so every thread of theirs shows it.
      const t = threadOf(ctx, ctx.params.id!)
      const stage = ctx.body.stage === null ? null : str(ctx.body, 'stage')
      if (stage !== null && !DEAL_STAGES.includes(stage ?? ''))
        throw invalid(
          `stage: Invalid option: expected one of ${DEAL_STAGES.map((x) => `"${x}"`).join('|')}`,
        )
      if (!t.contactId) throw invalid('A deal stage belongs to a lead; this thread has no contact')
      for (const x of ctx.state.threads) if (x.contactId === t.contactId) x.stage = stage ?? null
      return { contactId: t.contactId, dealStage: stage ?? null }
    },
  ],
  [
    'POST',
    '/threads/:id/close',
    (ctx) => {
      const t = threadOf(ctx, ctx.params.id!)
      const note = need(ctx.body, 'note')
      t.status = 'closed'
      t.closeNote = note
      t.closedAt = nowIso(ctx)
      const reviewed = ctx.state.messages.filter(
        (m) => m.threadId === t.id && m.direction === 'in' && !m.triaged,
      )
      for (const m of reviewed) {
        m.triaged = true
        m.triagedAt = nowIso(ctx)
      }
      for (const r of ctx.state.replies)
        if (r.threadId === t.id && r.status === 'draft') r.status = 'discarded'
      // Settled without an answer: the task to answer it is done, as the engine's closeThread.
      for (const task of ctx.state.tasks)
        if (task.status === 'open' && task.kind === 'answer' && task.body === t.id) {
          task.status = 'done'
          task.closedAt = nowIso(ctx)
        }
      return {
        id: t.id,
        status: 'closed',
        closedAt: t.closedAt,
        closedNote: note,
        reviewed: reviewed.map((m) => m.id),
      }
    },
  ],
  [
    'POST',
    '/threads/:id/reopen',
    (ctx) => {
      const t = threadOf(ctx, ctx.params.id!)
      if (t.status !== 'closed') throw new Refusal(409, 'not_closed', 'That thread is not closed')
      t.status = 'open'
      return { id: t.id, status: 'open' }
    },
  ],
  ['POST', '/thread-messages/:id/triage', triage],
  [
    'POST',
    '/thread-messages/:id/untriage',
    (ctx) => {
      const m = ownRow(
        ctx,
        ctx.state.messages.find((x) => x.id === ctx.params.id),
        'That inbound message',
      )
      if (!m.triaged) throw new Refusal(409, 'not_triaged', 'That reply is not triaged')
      m.triaged = false
      m.triagedAt = null
      return { id: m.id, classification: m.classification, note: m.note, triagedAt: null }
    },
  ],
  ['POST', '/threads/:id/replies', draftReply],
  [
    'POST',
    '/replies/:id/revise',
    (ctx) => {
      const old = ownRow(
        ctx,
        ctx.state.replies.find((x) => x.id === ctx.params.id),
        'That reply',
      )
      ctx.params.id = old.threadId
      return draftReply(ctx)
    },
  ],
  ['POST', '/replies/:id/approve', approveReply],
  [
    'POST',
    '/replies/:id/discard',
    (ctx) => {
      const r = ownRow(
        ctx,
        ctx.state.replies.find((x) => x.id === ctx.params.id),
        'That reply',
      )
      if (r.status === 'sent') throw new Refusal(409, 'too_late', 'That reply went already')
      r.status = 'discarded'
      return { id: r.id, status: 'discarded' }
    },
  ],
  [
    'GET',
    '/projects/:slug/replies',
    (ctx) => {
      const p = projectOf(ctx)
      const status = ctx.query.get('status') || 'draft'
      return ctx.state.replies
        .filter((r) => r.projectId === p.id && r.status === status)
        .map((r) => {
          const t = ctx.state.threads.find((x) => x.id === r.threadId)!
          const c = ctx.state.contacts.find((x) => x.id === t.contactId)
          return {
            id: r.id,
            threadId: r.threadId,
            status: r.status,
            body: r.body,
            note: r.note,
            cc: [],
            bcc: [],
            approveBy: null,
            sendAt: null,
            lastError: null,
            createdAt: r.createdAt,
            firstName: c?.first ?? null,
            lastName: c?.last ?? null,
            email: c?.email ?? null,
            subject: r.subject,
          }
        })
    },
  ],

  // Meetings
  [
    'GET',
    '/projects/:slug/meetings',
    (ctx) => {
      const p = projectOf(ctx)
      const upcoming = ctx.query.get('upcoming') === 'true'
      const rows = ctx.state.meetings.filter(
        (m) =>
          m.projectId === p.id && (!upcoming || (m.status === 'scheduled' && m.at > nowIso(ctx))),
      )
      rows.sort((a, b) => (upcoming ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)))
      return rows.map((m) => meetingRow(ctx.state, ctx.sc, m))
    },
  ],
  [
    'POST',
    '/projects/:slug/meetings',
    (ctx) => {
      const p = projectOf(ctx)
      const calendar = ctx.state.calendars.find(
        (c) => c.id === ctx.body.calendarId && c.projectId === p.id,
      )
      if (!calendar)
        throw new Refusal(
          409,
          'calendar_unavailable',
          'No such calendar in this project',
          'bh calendars',
        )
      throw new Refusal(
        409,
        'calendar_unavailable',
        `That calendar is a booking page Home cannot write to: book on ${calendar.bookingUrl} in a browser, then bh meeting record --calendar ${calendar.id}`,
        'bh calendars',
      )
    },
  ],
  ['POST', '/projects/:slug/meetings/record', recordMeeting],
  ['PATCH', '/meetings/:id', updateMeeting],
  [
    'POST',
    '/meetings/:id/cancel',
    (ctx) => {
      const m = ownRow(
        ctx,
        ctx.state.meetings.find((x) => x.id === ctx.params.id),
        'That meeting',
      )
      if (m.status !== 'scheduled') throw conflict(`That meeting is ${m.status}`)
      m.status = 'cancelled'
      return { id: m.id, status: 'cancelled', cancelAt: nowIso(ctx) }
    },
  ],
  [
    'POST',
    '/meetings/:id/void',
    (ctx) => {
      const m = ownRow(
        ctx,
        ctx.state.meetings.find((x) => x.id === ctx.params.id),
        'That meeting',
      )
      const reason = need(ctx.body, 'reason')
      const from = m.status
      m.status = 'void'
      m.settledAt = nowIso(ctx)
      return { id: m.id, status: 'cancelled', voided: true, reason, from }
    },
  ],

  // Follow-ups
  ['POST', '/thread-messages/:id/reengage', reengage],
  ['POST', '/thread-messages/:id/refer', refer],
  ['GET', '/me/answers', answersWaiting],

  // Calls
  [
    'GET',
    '/projects/:slug/call-lists',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.callLists
        .filter((l) => l.projectId === p.id)
        .reverse()
        .map((l) => callListRow(ctx, l))
    },
  ],
  ['POST', '/projects/:slug/call-lists', createCallList],
  ['GET', '/call-lists/:id', callListShow],
  [
    'POST',
    '/call-lists/:id/contacts/withdraw',
    (ctx) => {
      const l = ownRow(
        ctx,
        ctx.state.callLists.find((x) => x.id === ctx.params.id),
        'That call list',
      )
      const ids = Array.isArray(ctx.body.contactIds)
        ? [...new Set(ctx.body.contactIds as string[])]
        : []
      if (!ids.length) throw invalid('contactIds: Too small: expected array to have >=1 items')
      const reason = need(ctx.body, 'reason')
      const missing = ids.filter((c) => !l.rows.some((r) => r.contactId === c))
      if (missing.length)
        throw invalid(
          `${missing.length} of ${ids.length} ${ids.length === 1 ? 'person is' : 'people are'} not on "${l.name}"; nothing was done`,
          'Take their contact ids from bh calls show <list-id>',
        )
      const rows = l.rows.filter((r) => ids.includes(r.contactId))
      const alreadyOff = rows.filter((r) => r.withdrawnAt).map((r) => r.contactId)
      const leaving = rows.filter((r) => !r.withdrawnAt)
      for (const r of leaving) {
        r.withdrawnAt = nowIso(ctx)
        r.withdrawnReason = reason
      }
      return {
        ...callListRow(ctx, l),
        withdrawnNow: leaving.length,
        alreadyOff,
        dialer: l.pushedAt ? leaving.length : 0,
        link: null,
      }
    },
  ],
  [
    'POST',
    '/call-lists/:id/contacts',
    (ctx) => {
      const l = ownRow(
        ctx,
        ctx.state.callLists.find((x) => x.id === ctx.params.id),
        'That call list',
      )
      const rows = Array.isArray(ctx.body.contacts) ? (ctx.body.contacts as Body[]) : []
      const accepted = callRows(ctx, l.projectId, rows, l)
      for (const r of accepted)
        l.rows.push({
          ...r,
          position: l.rows.length + 1,
          outcome: null,
          note: null,
          calledAt: null,
        })
      return { ...callListRow(ctx, l), added: accepted.length, dialer: pushed(l) }
    },
  ],
  [
    'PUT',
    '/call-lists/:id/briefs',
    (ctx) => {
      const l = ownRow(
        ctx,
        ctx.state.callLists.find((x) => x.id === ctx.params.id),
        'That call list',
      )
      const rows = Array.isArray(ctx.body.contacts) ? (ctx.body.contacts as Body[]) : []
      const missing = rows
        .filter((r) => !l.rows.some((x) => x.contactId === r.contactId))
        .map((r) => String(r.contactId))
      if (missing.length)
        throw new Refusal(
          400,
          'invalid_request',
          `${missing.length} of ${rows.length} contacts are not on this call list`,
          undefined,
          { contactIds: missing },
        )
      let reasons = 0
      let scripts = 0
      for (const r of rows) {
        const row = l.rows.find((x) => x.contactId === r.contactId)!
        if (r.reason !== undefined) {
          row.reason = (r.reason as string | null) ?? null
          reasons++
        }
        if (r.script !== undefined) {
          row.script = (r.script as string | null) ?? null
          scripts++
        }
      }
      return {
        listId: l.id,
        changed: rows.length,
        reasons,
        scripts,
        dialer: { scripts, briefs: reasons, held: 0, skipped: [], pending: 0, error: null },
      }
    },
  ],
  [
    'POST',
    '/call-lists/:id/dialer',
    (ctx) => {
      const l = ownRow(
        ctx,
        ctx.state.callLists.find((x) => x.id === ctx.params.id),
        'That call list',
      )
      if (ctx.body.caller && ctx.body.queue)
        throw invalid(
          'Give the list to a caller (their own queue) or put it on a queue, not both: --caller or --queue',
        )
      l.pushedAt = l.pushedAt ?? nowIso(ctx)
      l.pushedDay = l.pushedDay ?? ctx.state.day
      return pushed(l)
    },
  ],
  [
    'GET',
    '/projects/:slug/call-queue',
    (ctx) => {
      const p = projectOf(ctx)
      const waiting = ctx.state.callLists
        .filter((l) => l.projectId === p.id)
        .flatMap((l) => l.rows)
        .filter((r) => !r.calledAt).length
      return {
        dialer: true,
        queueId: 'q-training',
        caller: null,
        waiting,
        dialled: 0,
        days: 14,
        openForDays: 14,
        perDay: 40,
        reachable: null,
        room: 40 - waiting,
        phones: { room: 40 - waiting, perDay: 40, waiting, unlisted: 0 },
      }
    },
  ],
  [
    'GET',
    '/projects/:slug/dialer/people',
    (ctx) => ({
      project: projectOf(ctx).slug,
      workspaceId: 'ws-training',
      queueId: 'q-training',
      people: [
        {
          id: 'caller-1',
          name: 'Training Caller',
          email: 'caller@belkins.example',
          roles: ['agent'],
          agent: true,
          ownQueueId: null,
        },
      ],
    }),
  ],

  // System mail: recorded and shown, never sent.
  [
    'POST',
    '/system-mail/send',
    (ctx) => {
      const to = Array.isArray(ctx.body.to) ? (ctx.body.to as string[]) : []
      if (!to.length) throw invalid('to: Too small: expected array to have >=1 items')
      const slug = str(ctx.body, 'project') ?? ctx.named
      const p = slug ? projectOf(ctx, slug) : undefined
      const mail = {
        id: id(ctx),
        projectId: p?.id ?? '',
        createdAt: nowIso(ctx),
        to,
        subject: need(ctx.body, 'subject'),
        body: need(ctx.body, 'text'),
      }
      ctx.state.systemMail.push(mail)
      return {
        id: mail.id,
        status: 'sent',
        resendId: null,
        from: need(ctx.body, 'from'),
        to: new Set(to).size,
      }
    },
  ],
  [
    'GET',
    '/system-mail/domains',
    () => [
      {
        domain: 'reports.belkins.example',
        status: 'verified',
        verifiedAt: null,
        dnsWrittenAt: null,
        checkedAt: null,
        createdAt: '2026-01-05T00:00:00.000Z',
        records: [],
      },
    ],
  ],
]
