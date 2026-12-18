import { idOf, isoAt, monthOf, ymdOf } from './training-ids.ts'
import type { Scenario } from './training-scenario.ts'
import type {
  Company,
  Contact,
  Enrollment,
  Hypothesis,
  Meeting,
  Note,
  Project,
  State,
  Task,
} from './training-state.ts'

// Rows as the engine's routes write them, made from the mock's state: shared by every route file
// that shows the same row (a note in `bh note list` and in `bh brief`, a hypothesis in both).

/** The people a run knows: the trainee, the agency's manager and the colleague the trainee covers. */
export function people(state: State, sc: Scenario) {
  return [
    { id: state.person.id, name: state.person.name, email: state.person.email },
    { id: idOf(sc.name, -1), name: sc.agency.manager.name, email: sc.agency.manager.email },
    { id: idOf(sc.name, -2), name: sc.covering.owner.name, email: sc.covering.owner.email },
  ]
}

export const userName = (state: State, sc: Scenario, id: string | null) =>
  people(state, sc).find((p) => p.id === id || p.email === id)?.name ?? null

export const userEmail = (state: State, sc: Scenario, id: string | null) =>
  people(state, sc).find((p) => p.id === id || p.email === id)?.email ?? null

export const managerId = (sc: Scenario) => idOf(sc.name, -1)
export const colleagueId = (sc: Scenario) => idOf(sc.name, -2)

/** The project row as GET /projects/:slug answers it: the whole row, snake_case. */
export function projectRow(state: State, p: Project) {
  return {
    agency_name: null,
    agency_name_set_by: null,
    agency_name_set_via: null,
    mailbox_daily_limit: null,
    mailbox_daily_limit_set_by: null,
    mailbox_daily_limit_set_via: null,
    mailbox_guards_off: false,
    mailbox_guards_off_set_by: null,
    mailbox_guards_off_set_via: null,
    agent_enabled: false,
    agent_enabled_by: null,
    archived_at: null,
    archived_by: null,
    archived_via: null,
    brief: p.brief,
    client_meeting_emails: true,
    client_meeting_emails_set_by: null,
    client_meeting_emails_set_via: null,
    company_details: p.companyDetails,
    company_details_set_by: p.companyDetails ? state.person.id : null,
    company_details_set_via: p.companyDetails ? 'api' : null,
    copy_allowed: [],
    copy_allowed_set_by: null,
    copy_allowed_set_via: null,
    created_at: p.createdAt,
    created_by: p.createdBy,
    created_via: 'api',
    daily_domain_cap: 3,
    dialer_off: false,
    dialer_earlier_calls_before: null,
    dialer_organization_id: null,
    dialer_queue_id: null,
    dialer_workspace_id: null,
    egress_id: null,
    id: p.id,
    lead_cost_alert_usd: null,
    max_live_per_company: null,
    meeting_recording: false,
    meeting_recording_set_by: null,
    meeting_recording_set_via: null,
    meeting_app: 'meet',
    meeting_app_set_by: null,
    meeting_app_set_via: null,
    meeting_reminders: true,
    meeting_reminders_set_by: null,
    meeting_reminders_set_via: null,
    meeting_text: null,
    meeting_text_set_by: null,
    meeting_text_set_via: null,
    name: p.name,
    organisation_id: state.orgId,
    own_tenants: true,
    pairing_wait_days: null,
    pairing_wait_days_set_by: null,
    pairing_wait_days_set_via: null,
    reply_bcc: [],
    reply_bcc_set_by: null,
    reply_bcc_set_via: null,
    reply_cc: p.replyCc ? [p.replyCc] : [],
    reply_cc_set_by: null,
    reply_cc_set_via: null,
    seed_hold: false,
    seed_hold_set_by: null,
    seed_hold_set_via: null,
    setup_skipped: [],
    setup_skipped_by: null,
    setup_skipped_via: null,
    slack_channel: `#${p.slug}`,
    slack_channel_id: null,
    slack_channel_set_by: null,
    slack_channel_set_via: null,
    slack_client_briefs_only: false,
    slack_client_briefs_only_set_by: null,
    slack_client_briefs_only_set_via: null,
    slack_client_channel: `#${p.slug}-client`,
    slack_client_channel_id: null,
    slack_client_channel_set_by: null,
    slack_client_channel_set_via: null,
    slack_client_workspace_id: null,
    slack_workspace_id: null,
    slug: p.slug,
    status: p.status,
    timezone: p.timezone,
  }
}

export const noteRow = (n: Note) => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  createdAt: n.createdAt,
})

export function hypothesisRow(state: State, sc: Scenario, h: Hypothesis) {
  const name = <T extends { id: string; name: string }>(rows: T[], id: string | null) =>
    rows.find((r) => r.id === id)?.name ?? null
  return {
    id: h.id,
    claim: h.claim,
    evidence: h.evidence,
    status: h.status,
    segmentId: h.segmentId,
    segment: name(state.segments, h.segmentId),
    personaId: h.personaId,
    persona: name(state.personas, h.personaId),
    strategyId: h.strategyId,
    strategy: name(state.strategies, h.strategyId),
    metric: h.metric,
    threshold: h.threshold,
    testingBy: userName(state, sc, h.startedBy),
    testingAt: h.startedAt,
    verdict: h.verdict,
    verdictAt: h.settledAt,
    createdBy: userName(state, sc, h.by),
    createdVia: 'api',
    createdAt: h.createdAt,
    updatedAt: h.updatedAt,
  }
}

export function taskRow(state: State, sc: Scenario, t: Task) {
  return {
    id: t.id,
    title: t.title,
    body: t.body,
    priority: t.priority,
    dueAt: t.due,
    doneWhen: t.doneWhen,
    status: t.status,
    assignee: userEmail(state, sc, t.assignee) ?? t.assignee ?? state.person.email,
    assigneeName: userName(state, sc, t.assignee) ?? state.person.name,
    createdVia: t.by === 'engine' ? 'engine' : 'api',
    createdAt: t.createdAt,
    place: null,
  }
}

/** A month's goal as the goal_progress view gives it: achieved and scheduled as bigint strings. */
export function goalProgress(state: State, sc: Scenario, projectId: string, month: string) {
  const goal = state.goals.find((g) => g.projectId === projectId && g.month === month)
  if (!goal) return null
  const inMonth = state.meetings.filter(
    (m) => m.projectId === projectId && m.at.slice(0, 7) === month,
  )
  const achieved = inMonth.filter((m) =>
    goal.counts === 'booked'
      ? ['scheduled', 'held', 'no_show'].includes(m.status)
      : m.status === 'held' &&
        (goal.counts === 'held' || ['qualified', 'opportunity', 'won'].includes(m.outcome ?? '')),
  ).length
  return {
    month: `${month}-01T00:00:00.000Z`,
    target: goal.target,
    counts: goal.counts,
    achieved: String(achieved),
    scheduled: String(inMonth.filter((m) => m.status === 'scheduled').length),
  }
}

export const currentMonth = (state: State, sc: Scenario) => monthOf(sc.start, state.day)
export const today = (state: State, sc: Scenario) => ymdOf(sc.start, state.day)
export const nowIso = (state: State, sc: Scenario) => isoAt(sc.start, state.day)

export const contactName = (c: Contact | undefined) =>
  c ? [c.first, c.last].filter(Boolean).join(' ') || null : null

export const companyOf = (state: State, c: Contact | undefined): Company | undefined =>
  c?.companyId ? state.companies.find((x) => x.id === c.companyId) : undefined

export function meetingRow(state: State, sc: Scenario, m: Meeting) {
  const contact = state.contacts.find((c) => c.id === m.contactId)
  const calendar = state.calendars.find((c) => c.id === m.calendarId)
  const sender = calendar ? state.senders.find((s) => s.id === calendar.senderId) : undefined
  return {
    id: m.id,
    status: m.status === 'void' ? 'cancelled' : m.status,
    scheduledAt: m.at,
    minutes: m.minutes,
    calendarId: m.calendarId,
    contactId: m.contactId,
    threadId: m.threadId,
    providerEventId: null,
    inviteSentAt: null,
    noticeBouncedTo: null,
    calendarError: null,
    rescheduledFrom: null,
    outcome: m.outcome,
    clientFeedback: null,
    cancelAt: null,
    bookedThrough: calendar ? 'external' : null,
    voidedAt: m.status === 'void' ? m.settledAt : null,
    voidReason: null,
    lead: contactName(contact),
    email: contact?.email ?? null,
    company: companyOf(state, contact)?.name ?? null,
    calendar: calendar?.name ?? null,
    calendarProvider: calendar ? 'external' : null,
    bookingUrl: calendar?.bookingUrl ?? null,
    sender: sender?.name ?? null,
    bookedVia: m.source === 'engine' ? 'engine' : m.source === 'dialer' ? 'dialer' : 'api',
    bookedBy:
      m.source === 'engine'
        ? null
        : m.source === 'dialer'
          ? 'Belkins Dialer'
          : (userName(state, sc, m.by ?? null) ?? state.person.name),
    leadTimezone: null,
    place: 'video',
    location: null,
    joinUrl: null,
    // Every meeting of the mock is booked elsewhere: no copy of an invitation for the rep.
    repInvite: null,
    link: null,
  }
}

/** Whether an enrolment is live (it can still send). */
export const live = (e: Enrollment) =>
  e.status === 'active' || e.status === 'scheduled' || e.status === 'paused'

/** A reply class that counts as positive, as the engine's enrollment_outcomes view counts one. */
const POSITIVE = new Set(['interested', 'meeting', 'question', 'referral'])

/**
 * What came of a set of leads, as the engine's enrollment_outcomes view counts it: a lead
 * contacted once a step went out, replied once a reply came in its thread, positive once that reply
 * was of a positive class, and with a meeting once one is scheduled or held for it. One pass over
 * the threads, messages and meetings: the colleague's project holds a thousand leads.
 */
export function outcomes(state: State, leads: Enrollment[]) {
  const ids = new Set(leads.map((e) => e.id))
  const leadOfThread = new Map<string, string>()
  for (const t of state.threads)
    if (t.enrollmentId && ids.has(t.enrollmentId)) leadOfThread.set(t.id, t.enrollmentId)
  const replied = new Set<string>()
  const positive = new Set<string>()
  for (const m of state.messages) {
    if (m.direction !== 'in' || m.kind !== 'reply') continue
    const lead = leadOfThread.get(m.threadId)
    if (!lead) continue
    replied.add(lead)
    if (POSITIVE.has(m.classification ?? '')) positive.add(lead)
  }
  const metContacts = new Set<string | null>()
  const metLeads = new Set<string>()
  for (const m of state.meetings) {
    if (m.status !== 'scheduled' && m.status !== 'held') continue
    metContacts.add(m.contactId)
    const lead = m.threadId ? leadOfThread.get(m.threadId) : undefined
    if (lead) metLeads.add(lead)
  }
  return {
    enrolled: leads.length,
    contacted: leads.filter((e) => e.sent.length > 0).length,
    replied: leads.filter((e) => replied.has(e.id)).length,
    positive: leads.filter((e) => positive.has(e.id)).length,
    meetings: leads.filter((e) => metContacts.has(e.contactId) || metLeads.has(e.id)).length,
  }
}
