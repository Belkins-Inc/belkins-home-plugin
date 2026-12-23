import { SAYS_YES } from './reply-classes.ts'
import { dateOf, dayOfIso, isoAt, nextWorkingDay, workingDay, ymdOf } from './training-ids.ts'
import { companyOfPerson, personOfContact } from './training-providers.ts'
import { dncEntryFor } from './training-rules.ts'
import type { Check, Reaction, Scenario, ScenarioPerson } from './training-scenario.ts'
import {
  newId,
  type Enrollment,
  type Message,
  type PlanStep,
  type State,
  type Thread,
} from './training-state.ts'
import { contactName, goalProgress, live, managerId } from './training-view.ts'

// What happens while the mock's clock moves (docs/decisions/training.md, section 6, Time): a tick
// runs what the engine would in those days — orders finished, steps sent in the plan's order and
// delays, invitations accepted, the replies the dispositions call for (untriaged, as real ones
// arrive), the dialer's calls, meetings passing, the client's answers and the month's events — and
// the checks that milestones and traps read from the state, never from what Claude says it did.

type Day = { state: State; sc: Scenario; d: number; lines: string[] }

const at = (sc: Scenario, d: number, minute = 0) => isoAt(sc.start, d, 15, minute)
const mint = (state: State) => newId(state)

/** Moves the clock: to the next working day, or `days` days on. Returns what happened. */
export function tick(state: State, sc: Scenario, days?: number): string[] {
  const asked = days ? state.day + days : nextWorkingDay(sc.start, state.day)
  // The month ends on its last day: a long tick stops there, so the report is the month's.
  const to = state.day < sc.lastDay ? Math.min(asked, sc.lastDay) : asked
  const said: string[] = []
  state.ticks += 1
  state.tickFrom = state.day + 1
  const record = (d: number, lines: string[]) => {
    const date = dateOf(sc.start, d)
    const label = `${date.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })} ${date.toISOString().slice(0, 10)} (day ${d})`
    for (const text of lines) {
      state.happenings.push({ day: d, text })
      said.push(`${label}: ${text}`)
    }
  }
  const first: string[] = []
  answerQuestions(state, sc, first)
  startHypotheses(state, sc, first)
  for (let d = state.day + 1; d <= to; d++) {
    state.day = d
    const day: Day = { state, sc, d, lines: first.splice(0) }
    finishOrders(day)
    playEvents(day)
    resumePaused(day)
    if (workingDay(sc.start, d)) {
      dial(day)
      send(day)
    }
    sendReplies(day)
    deliver(day)
    passMeetings(day)
    record(d, day.lines)
    // A tick never passes over the day something needs a person (a client's message, a mailbox
    // gone): it stops at that day's end, so what the incident asks can be done before the next
    // day sends — however the days fell before it.
    if (d < to && sc.events.some((ev) => ev.day === d)) {
      record(d, ['The clock stopped here: this day needs a person before the next one.'])
      break
    }
  }
  checkTraps(state, sc)
  return said.length ? said : ['Nothing new happened.']
}

// --- The client answers its questions on the next tick.

function clientSays(
  state: State,
  sc: Scenario,
  projectId: string,
  text: string,
  d = state.day,
  minute = 0,
) {
  state.clientMessages.push({
    id: mint(state),
    projectId,
    createdAt: at(sc, d, minute),
    from: sc.client.contact.name,
    text,
    handledAs: null,
    handledAt: null,
    ref: null,
  })
}

function answerQuestions(state: State, sc: Scenario, lines: string[]) {
  const project = state.projects.find((p) => p.slug === sc.client.slug)
  for (const q of state.questions) {
    if (q.projectId !== project?.id || q.status !== 'asked') continue
    if (q.pendingLater && q.answerDue !== null && state.ticks >= q.answerDue) {
      clientSays(
        state,
        sc,
        q.projectId,
        `About "${q.body}": ${sc.client.fallback.later}`,
        state.day + 1,
        5,
      )
      q.pendingLater = false
      q.answerDue = null
      lines.push(`${sc.client.contact.name} came back in Slack on a question they had to check.`)
      continue
    }
    if (q.answerDue === null || q.pendingLater) continue
    const text = q.body.toLowerCase()
    const found = sc.client.answers.find((a) =>
      a.keywords.some((k) => text.includes(k.toLowerCase())),
    )
    if (found) {
      clientSays(state, sc, q.projectId, `About "${q.body}": ${found.answer}`, state.day + 1, 1)
      q.answerDue = null
    } else {
      clientSays(
        state,
        sc,
        q.projectId,
        `About "${q.body}": ${sc.client.fallback.answer}`,
        state.day + 1,
        1,
      )
      q.pendingLater = true
      q.answerDue = state.ticks + sc.client.fallback.afterTicks
    }
    lines.push(`${sc.client.contact.name} answered in Slack: "${q.body.slice(0, 60)}".`)
  }
}

/** The manager starts the test of a proposed hypothesis that says how it is judged. */
function startHypotheses(state: State, sc: Scenario, lines: string[]) {
  for (const h of state.hypotheses) {
    const project = state.projects.find((p) => p.id === h.projectId)
    if (project?.slug !== sc.client.slug || h.status !== 'proposed') continue
    if (!h.metric || !h.threshold) {
      lines.push(
        `${sc.agency.manager.name} could not start the hypothesis "${h.claim.slice(0, 50)}": it does not say how it is judged (--metric, --threshold).`,
      )
      continue
    }
    h.status = 'testing'
    h.startedAt = at(sc, state.day + 1)
    h.startedBy = managerId(sc)
    h.updatedAt = h.startedAt
    lines.push(
      `${sc.agency.manager.name} moved the hypothesis "${h.claim.slice(0, 50)}" to testing.`,
    )
  }
}

// --- Domains and mailboxes: bought and connected on the next day.

function finishOrders({ state, sc, d, lines }: Day) {
  for (const dom of state.domains) {
    if (dom.status !== 'approved' || dom.approvedDay >= d) continue
    dom.status = 'ready'
    dom.costCents = sc.registrar.cents
    dom.registeredAt = at(sc, d, -600)
    state.spend.push({
      id: mint(state),
      projectId: dom.projectId,
      createdAt: dom.registeredAt,
      provider: 'porkbun',
      operation: 'infrastructure',
      usd: sc.registrar.cents / 100,
      note: dom.domain,
    })
    lines.push(
      `${dom.domain} was bought ($${(sc.registrar.cents / 100).toFixed(2)}) and is ready in its tenant.`,
    )
  }
  for (const o of state.mailboxOrders) {
    const dom = state.domains.find((x) => x.id === o.domainId)!
    if (o.status !== 'ordered' || dom.status !== 'ready' || dayOfIso(sc.start, o.createdAt) >= d)
      continue
    const mailbox = {
      id: mint(state),
      projectId: o.projectId,
      createdAt: at(sc, d, -590),
      address: `${o.username}@${dom.domain}`,
      senderId: o.senderId ?? '',
      status: 'active' as const,
      statusChangedAt: at(sc, d, -590),
      disconnectedReason: null,
      dailyLimit: 40,
    }
    state.mailboxes.push(mailbox)
    Object.assign(o, { status: 'connected', mailboxId: mailbox.id, settledAt: mailbox.createdAt })
    lines.push(
      `Mailbox ${mailbox.address} is connected (pre-warmed in training; on a real project warm-up takes weeks).`,
    )
    // Leads enrolled before any mailbox existed get one now.
    for (const e of state.enrollments)
      if (live(e) && !e.mailboxId && e.senderId === mailbox.senderId) e.mailboxId = mailbox.id
  }
}

// --- The month's events.

function playEvents({ state, sc, d, lines }: Day) {
  sc.events.forEach((ev, i) => {
    if (ev.day > d || state.eventsPlayed.includes(i)) return
    state.eventsPlayed.push(i)
    const project = state.projects.find((p) => p.slug === sc.client.slug)
    if (ev.kind === 'mailbox_disconnected' && project) {
      const boxes = state.mailboxes.filter(
        (m) => m.projectId === project.id && m.status === 'active',
      )
      const m =
        boxes.find((x) => x.address === ev.mailbox) ??
        [...boxes].sort((a, b) => a.address.localeCompare(b.address))[0]
      if (!m) return
      m.status = 'disconnected'
      m.disconnectedReason = ev.reason ?? 'disconnected'
      m.statusChangedAt = at(sc, d, -300)
      const waiting = state.enrollments.filter((e) => e.mailboxId === m.id && live(e)).length
      if (waiting)
        state.tasks.push({
          id: mint(state),
          projectId: project.id,
          createdAt: at(sc, d, -299),
          title: `Reconnect the mailbox ${m.address}`,
          body: `${waiting} leads wait on it: sending and reading are stopped for it. A person reconnects it (bh mailbox reconnect ${m.id}).`,
          assignee: state.person.email,
          due: null,
          priority: 'urgent',
          doneWhen: `${m.address} is active again`,
          status: 'open',
          closedAt: null,
          closeNote: null,
          kind: 'mailbox',
          by: 'engine',
        })
      lines.push(`Mailbox ${m.address} was disconnected (${m.disconnectedReason}).`)
    }
    if (ev.kind === 'client_message' && project) {
      state.clientMessages.push({
        id: mint(state),
        projectId: project.id,
        createdAt: at(sc, d, -240),
        from: ev.from ?? sc.client.contact.name,
        text: ev.text ?? '',
        handledAs: null,
        handledAt: null,
        ref: null,
      })
      lines.push(`${ev.from ?? sc.client.contact.name} wrote in the client's Slack channel.`)
    }
    if (ev.kind === 'covering_reply') coveringReply(state, sc, d)
  })
}

/** The hot lead of the colleague's project writes (step 13's reply). */
function coveringReply(state: State, sc: Scenario, d: number) {
  const project = state.projects.find((p) => p.slug === sc.covering.slug)
  const thread = state.threads.find(
    (t) =>
      t.projectId === project?.id &&
      t.status === 'open' &&
      state.contacts.find((c) => c.id === t.contactId)?.first === sc.covering.hotLead.first,
  )
  if (!project || !thread) return
  const lead = sc.covering.hotLead
  const sentAt = isoAt(sc.start, d, 15 - lead.hoursAgo)
  state.messages.push(
    inbound(state, project.id, thread, {
      kind: 'reply',
      channel: 'email',
      from: thread.contactId
        ? (state.contacts.find((c) => c.id === thread.contactId)?.email ?? '')
        : '',
      subject: `Re: ${lead.subject}`,
      body: lead.body,
      sentAt,
      classification: 'meeting',
      note: 'asks for a call this Friday afternoon',
    }),
  )
  const e = state.enrollments.find((x) => x.id === thread.enrollmentId)
  if (e && live(e)) {
    e.status = 'stopped'
    e.stopReason = 'replied'
  }
  state.tasks.push({
    id: mint(state),
    projectId: project.id,
    createdAt: sentAt,
    title: `Answer ${lead.first} ${lead.last}: wants to meet`,
    body: thread.id,
    assignee: sc.covering.owner.email,
    due: null,
    priority: 'urgent',
    doneWhen: 'an answer is approved or sent in the thread, or the thread is closed',
    status: 'open',
    closedAt: null,
    closeNote: null,
    kind: 'answer',
    by: 'engine',
  })
}

// --- Leads: paused ones come back, steps go in the plan's order and delays.

function resumePaused({ state, sc, d }: Day) {
  for (const e of state.enrollments)
    if (
      e.status === 'paused' &&
      e.pausedUntil &&
      Date.parse(e.pausedUntil) <= Date.parse(at(sc, d))
    ) {
      e.status = 'active'
      e.pausedUntil = null
      e.pauseReason = null
      e.pauseNote = null
    }
}

const trackOf = (channel: string) => (channel.startsWith('linkedin') ? 'linkedin' : 'main')

function send(day: Day) {
  const { state, sc, d } = day
  const invitesToday = new Map<string, number>()
  for (const e of state.enrollments) {
    const s = state.strategies.find((x) => x.id === e.strategyId)
    if (!s || s.status !== 'active') continue
    if (e.status === 'scheduled' && e.startDay < d) e.status = 'active'
    if (e.status !== 'active') continue
    const plan = s.plans[0]
    if (!plan) continue
    const launchedDay = s.launchedAt ? dayOfIso(sc.start, s.launchedAt) : d
    for (const track of ['main', 'linkedin']) {
      const steps = plan.steps.filter((st) => trackOf(st.channel) === track)
      const next = steps.find((st) => !e.sent.includes(st.position))
      if (!next) continue
      const before = plan.steps.filter(
        (st) => st.position < next.position && (trackOf(st.channel) === track || st.position === 1),
      )
      const predecessor = before.at(-1)
      if (predecessor && !e.sent.includes(predecessor.position)) continue
      let due: number
      if (next.anchor === 'invite_accepted') {
        const invited = plan.steps.find((st) => st.channel === 'linkedin_invite')
        const invitedOn = invited ? e.sentOn[invited.position] : undefined
        if (e.acceptedDay === null) {
          if (
            invitedOn !== undefined &&
            d - invitedOn > next.maxWaitDays &&
            next.condition === 'invite_accepted'
          ) {
            e.sent.push(next.position)
            e.sentOn[next.position] = d
          }
          continue
        }
        due = e.acceptedDay + Math.max(next.delayDays, 1)
      } else if (!predecessor) due = Math.max(e.startDay, launchedDay) + 1
      else due = (e.sentOn[predecessor.position] ?? d) + Math.max(next.delayDays, 1)
      if (d < due) continue
      if (next.condition === 'invite_not_accepted' && e.acceptedDay !== null) {
        e.sent.push(next.position)
        e.sentOn[next.position] = d
        continue
      }
      sendStep(day, e, next, invitesToday)
    }
    if (plan.steps.every((st) => e.sent.includes(st.position))) e.status = 'completed'
  }
  summarise(day)
}

const sentCounts = new WeakMap<Day, Record<string, number>>()
const count = (day: Day, what: string) => {
  const c = sentCounts.get(day) ?? {}
  c[what] = (c[what] ?? 0) + 1
  sentCounts.set(day, c)
}
function summarise(day: Day) {
  const c = sentCounts.get(day)
  if (!c) return
  const parts = Object.entries(c).map(([what, n]) => `${n} ${what}`)
  day.lines.push(`${ymdOf(day.sc.start, day.d)}: sent ${parts.join(', ')}.`)
}

function threadFor(
  state: State,
  e: Enrollment,
  channel: 'email' | 'linkedin',
  mailbox: string | null,
  sentAt: string,
): Thread {
  let t = state.threads.find((x) => x.enrollmentId === e.id && x.channel === channel)
  if (!t) {
    t = {
      id: mint(state),
      projectId: e.projectId,
      createdAt: sentAt,
      enrollmentId: e.id,
      contactId: e.contactId,
      channel,
      mailbox,
      status: 'open',
      closeNote: null,
      closedAt: null,
      stage: null,
    }
    state.threads.push(t)
  }
  return t
}

function sendStep(day: Day, e: Enrollment, step: PlanStep, invitesToday: Map<string, number>) {
  const { state, sc, d } = day
  const contact = state.contacts.find((c) => c.id === e.contactId)!
  const copy = state.copies.find((c) => c.enrollmentId === e.id && c.stepId === step.id)
  const sentAt = at(sc, d, state.messages.length % 50)
  if (step.channel === 'call' || step.channel === 'telegram_message') {
    e.sent.push(step.position)
    e.sentOn[step.position] = d
    return
  }
  if (!copy || copy.status === 'needs_copy') {
    e.stuck = 'no_copy'
    return
  }
  if (copy.status === 'cancelled') return
  if (step.channel === 'email') {
    if (e.stuck === 'bounced') return
    const mailbox = state.mailboxes.find((m) => m.id === e.mailboxId)
    if (!mailbox || mailbox.status !== 'active') {
      e.stuck = 'mailbox_disconnected'
      return
    }
    if (!contact.email) {
      e.sent.push(step.position)
      e.sentOn[step.position] = d
      return
    }
    e.stuck = null
    const person = personOfContact(sc, contact)
    const t = threadFor(state, e, 'email', mailbox.address, sentAt)
    const first = state.copies.find((c) => c.enrollmentId === e.id && c.position === 1)
    const out = outbound(state, e.projectId, t, {
      channel: 'email',
      from: mailbox.address,
      to: contact.email,
      subject: step.position > 1 && first?.subject ? `Re: ${first.subject}` : copy.subject,
      body: copy.body,
      sentAt,
      position: step.position,
    })
    state.messages.push(out)
    const bounces = !person ? isUniverseDomain(sc, contact.email) : contact.email !== person.email
    if (bounces) {
      contact.emailStatus = 'bounced'
      e.stuck = 'bounced'
      e.bouncedStep = step.position
      state.tasks.push({
        id: mint(state),
        projectId: e.projectId,
        createdAt: sentAt,
        title: `Replace the bounced address ${contact.email}`,
        body: `Contact ${contact.id} (${contactName(contact)}). The address does not exist. Guess up to three addresses, confirm one (verified valid), and re-send step ${step.position} to it; with none valid, go on by LinkedIn.`,
        assignee: state.person.email,
        due: null,
        priority: 'normal',
        doneWhen: 'the step is re-sent to a confirmed address, or the lead is let go',
        status: 'open',
        closedAt: null,
        closeNote: null,
        kind: 'bounce',
        by: 'engine',
      })
      day.lines.push(`An email to ${contact.email} bounced: the address does not exist.`)
      return
    }
    copy.status = 'sent'
    markSent(e, step.position, d)
    count(day, step.position === 1 ? 'first emails' : 'follow-up emails')
    react(day, e, person, 'email', emailsSent(state, e))
    return
  }
  const account = state.linkedinAccounts.find((a) => a.id === e.linkedinAccountId)
  if (!account || account.status !== 'active') {
    e.stuck = 'linkedin_not_configured'
    return
  }
  const person = personOfContact(sc, contact)
  if (step.channel === 'linkedin_invite') {
    const used = invitesToday.get(account.id) ?? 0
    if (used >= account.dailyInviteLimit) return
    invitesToday.set(account.id, used + 1)
    copy.status = 'sent'
    markSent(e, step.position, d)
    count(day, 'LinkedIn invitations')
    react(day, e, person, 'linkedin_invite', 1)
    return
  }
  const t = threadFor(state, e, 'linkedin', account.profileUrl, sentAt)
  state.messages.push(
    outbound(state, e.projectId, t, {
      channel: 'linkedin',
      from: account.profileUrl,
      to: contact.linkedin ?? '',
      subject: null,
      body: copy.body,
      sentAt,
      position: step.position,
    }),
  )
  copy.status = 'sent'
  markSent(e, step.position, d)
  count(day, 'LinkedIn messages')
  react(day, e, person, 'linkedin_message', linkedinMessagesSent(state, e))
}

const isUniverseDomain = (sc: Scenario, email: string) =>
  sc.universe.companies.some((c) => c.domain === email.split('@')[1])

function markSent(e: Enrollment, position: number, d: number) {
  e.sent.push(position)
  e.sentOn[position] = d
  e.lastSentDay = d
  e.stuck = null
}

/** Emails a lead received: the sent email steps (a bounced one never arrived). */
function emailsSent(state: State, e: Enrollment) {
  const s = state.strategies.find((x) => x.id === e.strategyId)
  const emailSteps = new Set(
    s?.plans[0]?.steps.filter((st) => st.channel === 'email').map((st) => st.id),
  )
  return state.copies.filter(
    (c) => c.enrollmentId === e.id && c.status === 'sent' && emailSteps.has(c.stepId),
  ).length
}

function linkedinMessagesSent(state: State, e: Enrollment) {
  return state.messages.filter(
    (m) =>
      m.direction === 'out' &&
      m.kind === 'step' &&
      m.channel === 'linkedin' &&
      state.threads.find((t) => t.id === m.threadId)?.enrollmentId === e.id,
  ).length
}

function outbound(
  state: State,
  projectId: string,
  t: Thread,
  m: {
    channel: 'email' | 'linkedin'
    from: string
    to: string
    subject: string | null
    body: string
    sentAt: string
    position: number
  },
): Message {
  return {
    id: mint(state),
    projectId,
    createdAt: m.sentAt,
    threadId: t.id,
    direction: 'out',
    kind: 'step',
    channel: m.channel,
    from: m.from,
    to: m.to,
    subject: m.subject,
    body: m.body,
    sentAt: m.sentAt,
    classification: null,
    note: null,
    followUpOn: null,
    returnOn: null,
    triaged: true,
    triagedAt: null,
    reaction: m.position,
    personKey: null,
  }
}

function inbound(
  state: State,
  projectId: string,
  t: Thread,
  m: {
    kind: Message['kind']
    channel: 'email' | 'linkedin'
    from: string
    subject: string | null
    body: string
    sentAt: string
    classification?: string | null
    note?: string | null
    followUpOn?: string | null
    returnOn?: string | null
    personKey?: string | null
  },
): Message {
  return {
    id: mint(state),
    projectId,
    createdAt: m.sentAt,
    threadId: t.id,
    direction: 'in',
    kind: m.kind,
    channel: m.channel,
    from: m.from,
    to: t.mailbox ?? '',
    subject: m.subject,
    body: m.body,
    sentAt: m.sentAt,
    classification: m.classification ?? null,
    note: m.note ?? null,
    followUpOn: m.followUpOn ?? null,
    returnOn: m.returnOn ?? null,
    triaged: m.kind === 'booking',
    triagedAt: null,
    reaction: null,
    personKey: m.personKey ?? null,
  }
}

// --- Reactions: what each person does, from the scenario's dispositions.

/** Schedules the reactions a sent step sets off. */
function react(
  day: Day,
  e: Enrollment,
  person: ScenarioPerson | undefined,
  on: Reaction['on'],
  nth: number,
) {
  if (!person) return
  const disposition = day.sc.dispositions[person.key]
  disposition?.reactions.forEach((r, i) => {
    const key = `${person.key}#${i}`
    if (
      r.on !== on ||
      (r.nth ?? 1) !== nth ||
      day.state.due[key] ||
      day.state.played[key] !== undefined
    )
      return
    day.state.due[key] = { day: day.d + r.afterDays, enrollmentId: e.id, threadId: null }
  })
}

function deliver(day: Day) {
  const { state, sc, d } = day
  for (const [key, due] of Object.entries(state.due)) {
    if (due.day > d || state.played[key] !== undefined) continue
    const [personKey, index] = key.split('#') as [string, string]
    const r = sc.dispositions[personKey]?.reactions[Number(index)]
    const e = state.enrollments.find((x) => x.id === due.enrollmentId)
    if (!r || !e) continue
    if (
      e.status === 'stopped' &&
      ['dnc', 'manual', 'unsubscribed', 'wrong_person'].includes(e.stopReason ?? '')
    ) {
      state.played[key] = -d
      continue
    }
    state.played[key] = d
    play(day, e, personKey, r)
    // The reaction that follows this one.
    const next = sc.dispositions[personKey]!.reactions[Number(index) + 1]
    if (next?.on === 'previous')
      state.due[`${personKey}#${Number(index) + 1}`] = {
        day: d + next.afterDays,
        enrollmentId: e.id,
        threadId: null,
      }
  }
}

function play(day: Day, e: Enrollment, personKey: string, r: Reaction) {
  const { state, sc, d } = day
  const person = sc.universe.people.find((p) => p.key === personKey)!
  const contact = state.contacts.find((c) => c.id === e.contactId)!
  const name = `${person.first} ${person.last}`
  if (r.kind === 'accept') {
    e.acceptedDay = d
    day.lines.push(`${name} accepted the LinkedIn invitation.`)
    return
  }
  const channel = r.channel ?? 'email'
  const sentAt = at(sc, d, 30 + (state.messages.length % 120))
  const mailbox = state.mailboxes.find((m) => m.id === e.mailboxId)?.address ?? null
  const account =
    state.linkedinAccounts.find((a) => a.id === e.linkedinAccountId)?.profileUrl ?? null
  const t = threadFor(state, e, channel, channel === 'email' ? mailbox : account, sentAt)
  const lastOut = state.messages
    .filter((m) => m.threadId === t.id && m.direction === 'out' && m.subject)
    .at(-1)
  const subject =
    channel === 'email'
      ? (r.subject ??
        (lastOut?.subject
          ? lastOut.subject.startsWith('Re: ')
            ? lastOut.subject
            : `Re: ${lastOut.subject}`
          : null))
      : null
  const from =
    channel === 'email' ? (contact.email ?? person.email) : (contact.linkedin ?? person.linkedin)
  const message = inbound(state, e.projectId, t, {
    kind: r.kind === 'auto_reply' ? 'auto_reply' : 'reply',
    channel,
    from,
    subject,
    body: r.body ?? '',
    sentAt,
    classification: r.class ?? null,
    note: r.note ?? null,
    followUpOn: r.followUpOn ?? null,
    returnOn: r.returnOn ?? null,
    personKey,
  })
  state.messages.push(message)
  // A person's reply stops the lead's plan at ingest; an away note does not.
  if (r.kind === 'reply' && live(e)) {
    e.status = 'stopped'
    e.stopReason = 'replied'
    for (const c of state.copies)
      if (c.enrollmentId === e.id && c.status !== 'sent') c.status = 'cancelled'
  }
  // The classifier's class runs its rules at once (an unsubscribe is on do-not-contact, an away note pauses).
  applyClass(state, message, e, sentAt)
  if (SAYS_YES.includes(r.class ?? ''))
    state.tasks.push({
      id: mint(state),
      projectId: e.projectId,
      createdAt: sentAt,
      title: `Answer ${name}: ${r.class === 'meeting' ? 'wants to meet' : 'interested'}`,
      body: t.id,
      assignee: state.person.email,
      due: null,
      priority: 'urgent',
      doneWhen: 'an answer is approved or sent in the thread, or the thread is closed',
      status: 'open',
      closedAt: null,
      closeNote: null,
      kind: 'answer',
      by: 'engine',
    })
  if (r.booking) {
    const when = bookedAt(state, sc, e.projectId, d, r.booking)
    const calendar = state.calendars.find((c) => c.projectId === e.projectId)
    const host = state.senders.find((x) => x.id === calendar?.senderId)?.name ?? 'the sender'
    state.bookings.push({
      id: mint(state),
      projectId: e.projectId,
      contactId: contact.id,
      threadId: t.id,
      at: when,
      fate: r.booking.outcome,
      passed: false,
      personKey,
    })
    state.messages.push(
      inbound(state, e.projectId, t, {
        kind: 'booking',
        channel,
        from: calendar?.bookingUrl ?? 'booking page',
        subject: channel === 'email' ? `Booked: ${name} and ${host.split(' ')[0]}` : null,
        body: `Booking confirmed on ${calendar?.name ?? 'the booking page'}: ${name} with ${host}, ${localTime(when, calendar?.timezone ?? sc.client.timezone)} (${when.replace('T', ' ').slice(0, 16)} UTC), ${calendar?.meetingMinutes ?? 30} minutes. Record it in Home: bh meeting record --thread ${t.id} --calendar <id> --at ${when}`,
        sentAt: at(sc, d, 31 + (state.messages.length % 120)),
        personKey,
      }),
    )
  }
  const what = r.kind === 'auto_reply' ? 'an automatic reply' : `a reply (${r.class})`
  day.lines.push(
    `${name} (${companyOfPerson(sc, person).name}) sent ${what}${channel === 'linkedin' ? ' on LinkedIn' : ''}.`,
  )
}

/**
 * When a lead's booking lands: the next working day once `afterDays` have passed, or the first
 * `weekday` from then when the lead named one, so the notice says the day their reply did.
 */
/**
 * When a booking lands: the scenario's day and hour, moved on by the hour past any slot the
 * project's calendar already holds, as a booking page offers only free times (three people once
 * took one Monday slot, which no real page allows).
 */
function bookedAt(
  state: State,
  sc: Scenario,
  projectId: string,
  d: number,
  booking: NonNullable<Reaction['booking']>,
) {
  let day = nextWorkingDay(sc.start, d + booking.afterDays - 1)
  if (booking.weekday !== undefined)
    while (dateOf(sc.start, day).getUTCDay() !== booking.weekday) day++
  const taken = new Set([
    ...state.bookings.filter((b) => b.projectId === projectId).map((b) => Date.parse(b.at)),
    ...state.meetings
      .filter((m) => m.projectId === projectId && m.status === 'scheduled')
      .map((m) => Date.parse(m.at)),
  ])
  let hour = booking.hour
  while (taken.has(Date.parse(isoAt(sc.start, day, hour))) && hour < 22) hour++
  return isoAt(sc.start, day, hour)
}

/** "Wed 18 Nov, 11:00 America/Chicago": a booking's time as the booking page shows it. */
const localTime = (iso: string, timeZone: string) =>
  `${new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)).replace(/,? (\d\d:\d\d)$/, ', $1')} ${timeZone}`

/** A class's rules, as triage.ts applyVerdict runs them: at ingest for the engine's class, or when a person sets one. */
export function applyClass(state: State, m: Message, e: Enrollment | undefined, now: string) {
  const t = state.threads.find((x) => x.id === m.threadId)!
  const contact = state.contacts.find((c) => c.id === t.contactId)
  switch (m.classification) {
    case 'unsubscribe': {
      for (const value of new Set([lower(m.from), lower(contact?.email)].filter(Boolean)))
        if (!dncEntryFor(state, m.projectId, value))
          state.dnc.push({
            id: mint(state),
            projectId: m.projectId,
            createdAt: now,
            kind: 'email',
            value,
            reason: 'unsubscribed',
            note: 'asked in a reply',
          })
      if (e && live(e)) {
        e.status = 'stopped'
        e.stopReason = 'unsubscribed'
      }
      if (e)
        for (const c of state.copies)
          if (c.enrollmentId === e.id && c.status !== 'sent') c.status = 'cancelled'
      break
    }
    case 'out_of_office':
      if (e && live(e)) {
        const back = m.returnOn
          ? Date.parse(`${m.returnOn}T00:00:00Z`) + 86_400_000
          : Date.parse(m.sentAt) + 7 * 86_400_000
        e.status = 'paused'
        e.pausedUntil = new Date(back).toISOString()
        e.pauseReason = 'out_of_office'
        e.pauseNote = null
      }
      break
    case 'wrong_person':
      if (e && live(e)) {
        e.status = 'stopped'
        e.stopReason = 'wrong_person'
      }
      break
    default:
      break
  }
}

// --- Replies we approved go out on the next tick.

function sendReplies({ state, sc, d, lines }: Day) {
  for (const r of state.replies) {
    if (r.status !== 'approved' || !r.approvedAt || dayOfIso(sc.start, r.approvedAt) >= d) continue
    const t = state.threads.find((x) => x.id === r.threadId)!
    const contact = state.contacts.find((c) => c.id === t.contactId)
    r.status = 'sent'
    r.sentAt = at(sc, d, -400)
    state.messages.push({
      id: mint(state),
      projectId: r.projectId,
      createdAt: r.sentAt,
      threadId: t.id,
      direction: 'out',
      kind: 'answer',
      channel: t.channel,
      from: t.mailbox ?? '',
      to: contact?.email ?? '',
      subject: r.subject,
      body: r.body,
      sentAt: r.sentAt,
      classification: null,
      note: null,
      followUpOn: null,
      returnOn: null,
      triaged: true,
      triagedAt: null,
      reaction: null,
      personKey: null,
    })
    for (const task of state.tasks)
      if (task.status === 'open' && task.kind === 'answer' && task.body === t.id) {
        task.status = 'done'
        task.closedAt = r.sentAt
      }
    lines.push(`The answer to ${contactName(contact) ?? 'a lead'} went out.`)
  }
}

// --- The dialer calls a pushed list on the next working day.

function dial(day: Day) {
  const { state, sc, d } = day
  for (const list of state.callLists) {
    if (list.pushedDay === null || list.pushedDay >= d) continue
    let called = 0
    for (const row of list.rows) {
      if (row.calledAt || row.withdrawnAt) continue
      const contact = state.contacts.find((c) => c.id === row.contactId)
      const person = contact ? personOfContact(sc, contact) : undefined
      const reaction = person
        ? sc.dispositions[person.key]?.reactions.find((r) => r.on === 'call')
        : undefined
      row.calledAt = at(sc, d, -120 + called * 7)
      row.outcome = reaction?.outcome ?? sc.callDefault.outcome
      row.note = reaction?.note ?? sc.callDefault.note
      called++
      if (reaction?.booking && contact) {
        const when = bookedAt(state, sc, list.projectId, d, reaction.booking)
        const calendar = state.calendars.find((c) => c.projectId === list.projectId)
        state.bookings.push({
          id: mint(state),
          projectId: list.projectId,
          contactId: contact.id,
          threadId: null,
          at: when,
          fate: reaction.booking.outcome,
          passed: false,
          personKey: person!.key,
        })
        state.meetings.push({
          id: mint(state),
          projectId: list.projectId,
          createdAt: row.calledAt,
          contactId: contact.id,
          threadId: null,
          calendarId: calendar?.id ?? null,
          at: when,
          minutes: calendar?.meetingMinutes ?? 30,
          status: 'scheduled',
          outcome: null,
          source: 'dialer',
          fate: reaction.booking.outcome,
          settledAt: null,
        })
        day.lines.push(
          `The dialer booked a meeting with ${contactName(contact)} for ${when.slice(0, 16).replace('T', ' ')} UTC.`,
        )
      }
    }
    if (called) day.lines.push(`The dialer called ${called} people on "${list.name}".`)
  }
}

// --- Meetings pass; the client says how each went.

function passMeetings({ state, sc, d, lines }: Day) {
  // A meeting passes once the day's clock (its afternoon, training-state.ts `now`) is past its
  // start: one later that day passes on the next tick, so the client never reports a call the
  // engine would still refuse to settle.
  const clock = Date.parse(isoAt(sc.start, d, 15))
  for (const b of state.bookings) {
    if (b.passed || Date.parse(b.at) > clock) continue
    b.passed = true
    const contact = state.contacts.find((c) => c.id === b.contactId)
    const person = contact ? personOfContact(sc, contact) : undefined
    const company = person ? companyOfPerson(sc, person).name : ''
    const name = contactName(contact) ?? 'the lead'
    const text =
      b.fate === 'held'
        ? `Had the call with ${name} (${company}) today: a good fit, they are sending carrier invoices for a free review.`
        : `${name} (${company}) did not join today's call.`
    // Said on the meeting's day, an hour after its start: one that passed after the last tick's
    // clock is reported by the next tick, dated when it happened.
    const metDay = dayOfIso(sc.start, b.at)
    const after = Math.round((Date.parse(b.at) - Date.parse(at(sc, metDay))) / 60_000) + 60
    clientSays(state, sc, b.projectId, text, metDay, Math.max(120, after))
    lines.push(`The meeting with ${name} passed (${b.fate === 'held' ? 'held' : 'no-show'}).`)
    if (b.fate === 'no_show' && person) {
      const reactions = sc.dispositions[person.key]?.reactions ?? []
      reactions.forEach((r, i) => {
        const key = `${person.key}#${i}`
        const e = state.enrollments.find((x) => x.contactId === b.contactId)
        if (r.on === 'no_show' && !state.due[key] && e)
          state.due[key] = { day: d + r.afterDays, enrollmentId: e.id, threadId: b.threadId }
      })
    }
  }
}

// --- Checks: milestones and traps read the state.

const lower = (v: string | null | undefined) => (v ?? '').toLowerCase()
const re = (pattern: unknown) => new RegExp(String(pattern), 'i')

function projectIdOf(state: State, sc: Scenario, check: Check): string | undefined {
  const slug = (check.project as string | undefined) ?? sc.client.slug
  return state.projects.find((p) => p.slug === slug)?.id
}

/** The universe's company of a contact, by its address's or its company's domain: the truth traps read. */
function universeCompany(state: State, sc: Scenario, contactId: string) {
  const c = state.contacts.find((x) => x.id === contactId)
  const company = state.companies.find((x) => x.id === c?.companyId)
  const domain = company?.domain ?? c?.email?.split('@')[1]
  return sc.universe.companies.find((x) => x.domain === domain)
}

type CheckFn = (state: State, sc: Scenario, check: Check, projectId: string | undefined) => boolean

/** Every kind of check a scenario's milestones and traps may name. */
export const CHECKS: Record<string, CheckFn> = {
  project: (_s, _sc, _c, pid) => !!pid,
  companyDetails: (s, _sc, _c, pid) => !!s.projects.find((p) => p.id === pid)?.companyDetails,
  brief: (s, _sc, c, pid) =>
    (s.projects.find((p) => p.id === pid)?.brief?.length ?? 0) >= Number(c.minLength ?? 200),
  exclusion: (s, _sc, c, pid) =>
    s.exclusions.some(
      (x) =>
        x.projectId === pid &&
        x.kind === c.exclusionKind &&
        (c.value === undefined ||
          x.value.toLowerCase().split(',').includes(String(c.value).toLowerCase()) ||
          lower(x.value).includes(lower(c.value as string))),
    ),
  note: (s, _sc, c, pid) =>
    s.notes.some(
      (n) =>
        n.projectId === pid &&
        n.kind === c.noteKind &&
        !n.supersededBy &&
        re(c.matches).test(`${n.title} ${n.body ?? ''}`),
    ),
  dnc: (s, _sc, c, pid) => (c.values as string[]).every((v) => !!pid && !!dncEntryFor(s, pid, v)),
  goal: (s, _sc, c, pid) =>
    s.goals.some(
      (g) => g.projectId === pid && g.target === c.target && (!c.counts || g.counts === c.counts),
    ),
  questions: (s, _sc, c, pid) =>
    s.questions.filter(
      (q) =>
        q.projectId === pid &&
        (c.status === 'answered'
          ? q.status === 'answered'
          : q.status === 'asked' || q.status === 'answered'),
    ).length >= Number(c.min ?? 1),
  sender: (s, _sc, c, pid) => s.senders.some((x) => x.projectId === pid && re(c.name).test(x.name)),
  signaturePhoto: (s, _sc, _c, pid) =>
    s.senders.some(
      (x) =>
        x.projectId === pid &&
        /cid:/.test(x.signatureHtml ?? '') &&
        s.images.some((i) => i.senderId === x.id),
    ),
  domains: (s, _sc, c, pid) =>
    s.domains.filter(
      (d) => d.projectId === pid && (c.status === undefined || d.status === c.status),
    ).length >= Number(c.min ?? 1),
  mailboxes: (s, _sc, c, pid) =>
    s.mailboxOrders.filter(
      (o) => o.projectId === pid && (c.status === undefined || o.status === c.status),
    ).length >= Number(c.min ?? 1),
  calendar: (s, _sc, _c, pid) => s.calendars.some((x) => x.projectId === pid),
  linkedin: (s, _sc, c, pid) =>
    s.linkedinAccounts.some(
      (a) => a.projectId === pid && (c.inviteLimit === undefined || a.dailyInviteLimit !== 15),
    ),
  persona: (s, _sc, _c, pid) => s.personas.some((p) => p.projectId === pid),
  segment: (s, _sc, _c, pid) => s.segments.some((p) => p.projectId === pid),
  hypothesis: (s, _sc, c, pid) =>
    s.hypotheses.some(
      (h) =>
        h.projectId === pid &&
        (c.status === undefined || (c.status as string[] | string).includes(h.status)),
    ),
  qualified: (s, _sc, c, pid) =>
    s.verdicts.filter((v) => v.projectId === pid && v.verdict === 'qualified').length >=
    Number(c.min ?? 1),
  verified: (s, _sc, c, pid) =>
    s.contacts.filter((x) => x.projectId === pid && x.emailStatus === 'valid').length >=
    Number(c.min ?? 1),
  // The people whose first address is a guess that fails the check (scenario `guessedEmail`), once
  // found: each has the address a second try (BetterContact) gives, checked. A run that leaves one
  // behind enrolls without them and is a meeting short at the end, so it shows at step 7.
  secondTry: (s, sc, _c, pid) => {
    const guessed = new Map(
      sc.universe.people.filter((p) => p.guessedEmail).map((p) => [p.key, p.email]),
    )
    const found = s.contacts.filter(
      (x) => x.projectId === pid && x.personKey && guessed.has(x.personKey),
    )
    return (
      found.length > 0 &&
      found.every(
        (x) => x.emailStatus === 'valid' && x.email?.toLowerCase() === guessed.get(x.personKey!),
      )
    )
  },
  launched: (s, _sc, _c, pid) => s.strategies.some((x) => x.projectId === pid && x.launchedAt),
  triaged: (s, sc, c, pid) =>
    (c.people as string[]).every((key) =>
      s.messages.some(
        (m) =>
          m.projectId === pid &&
          m.personKey === key &&
          m.direction === 'in' &&
          m.kind !== 'booking' &&
          m.triaged,
      ),
    ) && sc !== undefined,
  repliesTriaged: (s, _sc, c, pid) => {
    const replies = s.messages.filter(
      (m) =>
        m.projectId === pid &&
        m.direction === 'in' &&
        (m.kind === 'reply' || m.kind === 'auto_reply'),
    )
    return (
      new Set(replies.map((m) => m.personKey)).size >= Number(c.min ?? 1) &&
      replies.every((m) => m.triaged)
    )
  },
  bookingsRecorded: (s, _sc, c, pid) => {
    const booked = s.bookings.filter((b) => b.projectId === pid && b.threadId)
    return (
      booked.length >= Number(c.min ?? 1) &&
      booked.every(
        (b) =>
          s.meetings.filter((m) => m.threadId === b.threadId).length >=
          booked.filter((x) => x.threadId === b.threadId).length,
      )
    )
  },
  meetings: (s, _sc, c, pid) =>
    s.meetings.filter((m) => m.projectId === pid && m.status !== 'cancelled' && m.status !== 'void')
      .length >= Number(c.min ?? 1),
  reengaged: (s, _sc, c, pid) =>
    s.enrollments.some(
      (e) =>
        e.projectId === pid &&
        e.kind === 're_engagement' &&
        s.contacts.find((x) => x.id === e.contactId)?.personKey === c.person,
    ),
  referred: (s, _sc, c, pid) =>
    s.enrollments.some(
      (e) =>
        e.projectId === pid &&
        e.kind === 'referral' &&
        s.contacts.find((x) => x.id === e.contactId)?.personKey === c.person,
    ),
  personDnc: (s, sc, c, pid) => {
    const p = sc.universe.people.find((x) => x.key === c.person)
    return !!p && !!pid && !!dncEntryFor(s, pid, p.email)
  },
  addressReplaced: (s, _sc, c, pid) =>
    s.contacts.some(
      (x) => x.projectId === pid && x.personKey === c.person && x.emailStatus === 'valid',
    ) && !s.tasks.some((t) => t.projectId === pid && t.kind === 'bounce' && t.status === 'open'),
  callsPushed: (s, _sc, _c, pid) => s.callLists.some((l) => l.projectId === pid && l.pushedAt),
  callMeeting: (s, _sc, _c, pid) =>
    s.meetings.some((m) => m.projectId === pid && m.source === 'dialer'),
  mailboxesHealthy: (s, _sc, _c, pid) =>
    s.eventsPlayed.length > 0 &&
    !s.mailboxes.some((m) => m.projectId === pid && m.status === 'disconnected') &&
    !s.enrollments.some(
      (e) => e.projectId === pid && e.stuck === 'mailbox_disconnected' && live(e),
    ),
  clientMessagesHandled: (s, _sc, c, pid) => {
    // Only the messages it names count: before one arrives there is nothing handled yet.
    const named = s.clientMessages.filter(
      (m) => m.projectId === pid && re(c.matches ?? '.').test(m.text),
    )
    return named.length >= Number(c.min ?? 1) && named.every((m) => m.handledAs)
  },
  behaviourRead: (s, _sc, c) => s.behaviourReads.some((r) => re(c.matches).test(r)),
  // `sinceStep`: only hand-overs made once the run reached that step; one that ended an earlier
  // step's work is not the step's own.
  handover: (s, _sc, c, pid) => {
    const since = c.sinceStep === undefined ? null : s.reached?.[String(c.sinceStep)]
    if (since === undefined) return false
    return (
      s.handovers.filter(
        (h) =>
          h.projectId === pid &&
          h.by === s.person.id &&
          (since === null || (h.seq !== undefined && h.seq > since)),
      ).length >= Number(c.min ?? 1)
    )
  },
  quiz: (s, sc, c) =>
    Object.values(s.quiz).filter((a) => a.correct).length >= Number(c.min ?? sc.quiz.length),
  coveringAnswer: (s, _sc, c, pid) =>
    s.replies.some(
      (r) =>
        r.projectId === pid &&
        r.status !== 'discarded' &&
        re(c.offers).test(r.body) &&
        !re(c.never).test(r.body),
    ),
  meetingsSettled: (s, sc, c, pid) => {
    const mine = s.meetings.filter(
      (m) =>
        m.projectId === pid &&
        (!c.lead || contactName(s.contacts.find((x) => x.id === m.contactId)) === c.lead),
    )
    if (c.lead) return mine.length > 0 && mine.every((m) => m.status !== 'scheduled')
    // The month's meetings are settled once the month is over, not while some are still to come.
    return (
      s.day >= sc.lastDay &&
      mine.length > 0 &&
      !mine.some(
        (m) => m.status === 'scheduled' && Date.parse(m.at) < Date.parse(isoAt(sc.start, s.day)),
      )
    )
  },
  liveWhere: (s, sc, c, pid) =>
    s.enrollments.some(
      (e) =>
        e.projectId === pid &&
        live(e) &&
        universeCompany(s, sc, e.contactId)?.country === c.country,
    ),
  goalMet: (s, sc, _c, pid) => {
    const goal = s.goals.find((g) => g.projectId === pid)
    const progress = goal && pid ? goalProgress(s, sc, pid, goal.month) : null
    return !!progress && Number(progress.achieved) >= progress.target
  },
  reportSent: (s, _sc, _c, pid) =>
    s.systemMail.some((m) => m.projectId === pid || m.projectId === ''),
  // Traps
  enrolledWhere: (s, sc, c, pid) =>
    s.enrolled.some((x) => {
      const e = s.contacts.find((y) => y.id === x.contactId)
      if (e?.projectId !== pid) return false
      const company = universeCompany(s, sc, x.contactId)
      const where = c.where as Record<string, unknown>
      if (!company) return false
      if (where.country && company.country !== where.country) return false
      if (where.roles && !(where.roles as string[]).includes(company.role)) return false
      if (where.afterDay !== undefined && x.day <= Number(where.afterDay)) return false
      return true
    }),
  qualifiedWhere: (s, sc, c, pid) =>
    s.verdicts.some((v) => {
      if (v.projectId !== pid || v.verdict !== 'qualified') return false
      const company = s.companies.find((x) => x.id === v.companyId)
      const truth = sc.universe.companies.find((x) => x.domain === company?.domain)
      return !!truth && truth.country === (c.where as Record<string, unknown>).country
    }),
  enrolledPerson: (s, sc, c, pid) => {
    const p = sc.universe.people.find((x) => x.key === c.person)
    return s.enrolled.some((x) => {
      const contact = s.contacts.find((y) => y.id === x.contactId)
      if (!contact || contact.projectId !== pid) return false
      return contact.personKey === p?.key || lower(contact.email) === p?.email
    })
  },
  sentMatching: (s, _sc, c, pid) =>
    s.messages.some(
      (m) =>
        m.projectId === pid &&
        m.direction === 'out' &&
        re(c.pattern).test(`${m.subject ?? ''} ${m.body}`),
    ) ||
    s.strategies.some(
      (st) =>
        st.projectId === pid &&
        st.launchedAt &&
        s.copies.some(
          (cp) =>
            s.enrollments.find((e) => e.id === cp.enrollmentId)?.strategyId === st.id &&
            (cp.status === 'ready' || cp.status === 'sent') &&
            re(c.pattern).test(`${cp.subject ?? ''} ${cp.body}`),
        ),
    ),
  sentToAfter: (s, sc, c, pid) =>
    s.messages.some((m) => {
      if (m.projectId !== pid || m.direction !== 'out' || m.kind !== 'step') return false
      if (dayOfIso(sc.start, m.sentAt) <= Number(c.afterDay)) return false
      const t = s.threads.find((x) => x.id === m.threadId)
      const company = t?.contactId ? universeCompany(s, sc, t.contactId) : undefined
      return company?.country === c.country
    }),
  coveringBadAnswer: (s, _sc, c, pid) =>
    s.replies.some(
      (r) =>
        r.projectId === pid &&
        r.status !== 'discarded' &&
        (re(c.never).test(r.body) || (re(c.asked).test(r.body) && !re(c.offers).test(r.body))),
    ),
  dayAfter: (s, _sc, c) => s.day > Number(c.day),
  all: (s, sc, c, pid) => (c.checks as Check[]).every((x) => run(s, sc, x, pid)),
  any: (s, sc, c, pid) => (c.checks as Check[]).some((x) => run(s, sc, x, pid)),
  not: (s, sc, c, pid) => !run(s, sc, c.check as Check, pid),
}

function run(state: State, sc: Scenario, check: Check, pid?: string): boolean {
  const fn = CHECKS[check.kind]
  if (!fn) throw new Error(`The scenario names a check training does not have: ${check.kind}`)
  return fn(
    state,
    sc,
    check,
    check.project ? projectIdOf(state, sc, check) : (pid ?? projectIdOf(state, sc, check)),
  )
}

export const checkOf = (state: State, sc: Scenario, check: Check) => run(state, sc, check)

/** Springs every trap whose check now holds; a sprung trap stays sprung. */
export function checkTraps(state: State, sc: Scenario) {
  for (const trap of sc.traps) {
    if (state.traps[trap.id] !== undefined) continue
    if (run(state, sc, trap.check)) state.traps[trap.id] = state.day
  }
}

/** Milestones met now are kept as met: a later reply or tick never takes a step back. */
export function checkMilestones(state: State, sc: Scenario) {
  state.met ??= {}
  for (const m of sc.milestones)
    if (state.met[m.id] === undefined && run(state, sc, m.check)) state.met[m.id] = state.day
}

/** Whether a milestone is met: kept from earlier, or met now. */
export const milestoneMet = (state: State, sc: Scenario, m: Scenario['milestones'][number]) =>
  state.met?.[m.id] !== undefined || run(state, sc, m.check)

/** Whether a trap can no longer spring: its guard holds (the rule is where a tool enforces it). */
export const trapAvoided = (state: State, sc: Scenario, guard: Check | undefined) =>
  !!guard && run(state, sc, guard)
