import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { idOf, isoAt } from './training-ids.ts'
import type { Scenario } from './training-scenario.ts'

// The mock's state (docs/decisions/training.md, section 6): one JSON document in the training
// directory's .training/state.json, read at the start of every bh command and written after any
// change. Rows keep the engine's names where an answer shows them; times are ISO strings on the
// mock's clock, which moves only on `bh training tick`.

export type Row = { id: string; projectId: string; createdAt: string }

export type Project = {
  id: string
  slug: string
  name: string
  /** What its leads read; none in a run begun before there was one: its name. */
  clientName?: string
  timezone: string
  status: 'active' | 'archived'
  brief: string | null
  createdAt: string
  createdBy: string
  companyDetails: Record<string, unknown> | null
  replyCc: string | null
}

export type Note = Row & {
  kind: string
  title: string
  body: string | null
  supersededBy: string | null
  supersedes: string[]
  by: string
}

export type Question = Row & {
  body: string
  note: string | null
  status: 'open' | 'asked' | 'answered' | 'dropped'
  askedAt: string | null
  answer: string | null
  answeredAt: string | null
  /** Day the client answers on (a tick on or after it). */
  answerDue: number | null
  /** A fallback answer, then the later one. */
  pendingLater: boolean
  threadId: string | null
}

export type Hypothesis = Row & {
  claim: string
  status: 'proposed' | 'testing' | 'confirmed' | 'rejected' | 'parked'
  evidence: string | null
  by: string
  updatedAt: string | null
  metric: string | null
  threshold: string | null
  verdict: string | null
  segmentId: string | null
  personaId: string | null
  strategyId: string | null
  startedAt: string | null
  startedBy: string | null
  settledAt: string | null
}

export type Task = Row & {
  title: string
  body: string | null
  assignee: string | null
  due: string | null
  priority: 'normal' | 'urgent'
  doneWhen: string | null
  status: 'open' | 'done' | 'cancelled'
  closedAt: string | null
  closeNote: string | null
  kind: string | null
  by: string
}

export type Goal = Row & { month: string; target: number; counts: 'held' | 'qualified' | 'booked' }

export type Exclusion = Row & { kind: string; value: string; note: string | null }

export type Dnc = Row & {
  kind: 'email' | 'domain' | 'linkedin'
  value: string
  reason: string
  note: string | null
}

export type Persona = Row & {
  name: string
  status: 'active' | 'retired'
  data: Record<string, unknown>
}

export type Segment = Row & {
  name: string
  status: 'active' | 'archived'
  data: Record<string, unknown>
}

export type Source = Row & { name: string; kind: string; data: Record<string, unknown> }

export type Company = Row & {
  domain: string
  name: string
  country: string | null
  employees: number | null
  industry: string | null
  facts: Record<string, unknown>
  linkedin: string | null
}

export type Verdict = Row & {
  companyId: string
  segmentId: string | null
  verdict: 'qualified' | 'rejected'
  reason: string | null
  /** What copy is written from, merged over judgements as the engine's segment_companies.signal. */
  signal?: Record<string, unknown>
}

export type Contact = Row & {
  companyId: string | null
  first: string | null
  last: string | null
  title: string | null
  email: string | null
  emailStatus: string | null
  linkedin: string | null
  /** The universe's person, when the contact is one. */
  personKey: string | null
  facts: Record<string, unknown>
  referredBy: string | null
}

export type Phone = Row & {
  contactId: string
  number: string
  kind: string
  source: string
  state: 'active' | 'invalid'
}

export type Sender = Row & {
  name: string
  title: string | null
  signature: string | null
  signatureHtml: string | null
  photoId: string | null
}

export type SenderImage = {
  id: string
  senderId: string
  contentType: string
  bytes: number
  /** The picture itself (base64), so the signature preview shows it; runs started before it have none. */
  data?: string
  createdAt: string
}

export type Domain = Row & {
  domain: string
  status: string
  costCents: number | null
  maxCents: number
  redirectTo: string | null
  approvedDay: number
  registeredAt: string | null
}

export type MailboxOrder = Row & {
  domainId: string
  username: string
  first: string
  last: string
  senderId: string | null
  status: string
  mailboxId: string | null
  settledAt: string | null
}

export type Mailbox = Row & {
  address: string
  senderId: string
  status: 'active' | 'paused' | 'disconnected' | 'archived'
  statusChangedAt: string
  disconnectedReason: string | null
  dailyLimit: number
}

export type Calendar = Row & {
  name: string
  bookingUrl: string
  senderId: string | null
  timezone: string
  meetingMinutes: number
}

export type LinkedinAccount = Row & {
  unipileAccountId: string
  name: string
  profileUrl: string
  senderId: string
  status: string
  dailyInviteLimit: number
  dailyMessageLimit: number
}

/** A plan's step, as `bh plan set` takes it (the engine's names). */
export type PlanStep = {
  id: string
  position: number
  channel: 'email' | 'linkedin_invite' | 'linkedin_message' | 'call' | 'telegram_message'
  delayDays: number
  anchor: 'previous_step' | 'invite_accepted'
  condition: 'invite_accepted' | 'invite_not_accepted' | null
  maxWaitDays: number
  withoutNote: boolean
  data: Record<string, unknown>
}

export type Plan = { id: string; name: string | null; appliesWhen: string; steps: PlanStep[] }

export type Strategy = Row & {
  name: string
  status: 'draft' | 'active' | 'paused' | 'archived'
  data: Record<string, unknown>
  plans: Plan[]
  launchedAt: string | null
  launchedBy: string | null
}

/** A lead: a contact enrolled in a strategy. */
export type Enrollment = Row & {
  strategyId: string
  contactId: string
  segmentId: string | null
  personaId: string | null
  senderId: string | null
  kind: 'first' | 're_engagement' | 'referral'
  /** The plan step whose email bounced, waiting for a replacement address. */
  bouncedStep: number | null
  status: 'scheduled' | 'active' | 'paused' | 'stopped' | 'completed'
  startDay: number
  stopReason: string | null
  pausedUntil: string | null
  /** Why it is paused: an away note, or a person (`bh lead pause`); runs started before it have none. */
  pauseReason?: 'out_of_office' | 'manual' | null
  /** The note given with the pause (`bh lead pause --note`), while that pause lasts. */
  pauseNote?: string | null
  mailboxId: string | null
  linkedinAccountId: string | null
  /** Positions of the plan's steps already sent (or skipped), and the day each went. */
  sent: number[]
  sentOn: Record<string, number>
  /** Day the last step went, and the day the invitation was accepted. */
  lastSentDay: number | null
  acceptedDay: number | null
  stuck: string | null
  referredBy: string | null
}

/** One step's copy for one lead. */
export type Copy = Row & {
  enrollmentId: string
  stepId: string
  position: number
  status: 'needs_copy' | 'ready' | 'sent' | 'skipped' | 'cancelled'
  subject: string | null
  body: string
  angle: string | null
}

export type Message = Row & {
  threadId: string
  direction: 'in' | 'out'
  kind: 'step' | 'reply' | 'auto_reply' | 'bounce' | 'answer' | 'booking'
  channel: 'email' | 'linkedin'
  from: string
  to: string
  subject: string | null
  body: string
  sentAt: string
  classification: string | null
  note: string | null
  followUpOn: string | null
  returnOn: string | null
  triaged: boolean
  triagedAt: string | null
  /** The scenario's reaction behind an inbound message. */
  reaction: number | null
  personKey: string | null
}

export type Thread = Row & {
  enrollmentId: string | null
  contactId: string | null
  channel: 'email' | 'linkedin'
  mailbox: string | null
  status: 'open' | 'closed'
  closeNote: string | null
  closedAt: string | null
  stage: string | null
}

export type Reply = Row & {
  threadId: string
  body: string
  subject: string | null
  status: 'draft' | 'approved' | 'sent' | 'discarded'
  note: string | null
  approvedAt: string | null
  sentAt: string | null
  by: string
}

export type Meeting = Row & {
  contactId: string | null
  threadId: string | null
  calendarId: string | null
  at: string
  minutes: number
  status: 'scheduled' | 'held' | 'no_show' | 'cancelled' | 'void'
  outcome: string | null
  /** Who missed a no-show, once somebody says; runs started before it have none. */
  noShowBy?: 'lead' | 'rep' | 'both' | null
  source: string
  /** What the scenario says happens when it passes. */
  fate: 'held' | 'no_show' | null
  settledAt: string | null
  /** Who recorded it, when not the trainee (the colleague's meetings); runs started before it have none. */
  by?: string | null
}

export type CallList = Row & {
  name: string
  strategyId: string | null
  pushedAt: string | null
  pushedDay: number | null
  rows: {
    contactId: string
    position: number
    script: string | null
    reason: string | null
    outcome: string | null
    note: string | null
    calledAt: string | null
    /** Taken off the list (`bh calls withdraw`): the dialer no longer calls them. */
    withdrawnAt?: string | null
    withdrawnReason?: string | null
  }[]
}

export type ClientMessage = Row & {
  from: string
  text: string
  handledAs: string | null
  handledAt: string | null
  ref: string | null
}

/** `seq`: the run's id counter when it was recorded, to tell it from hand-overs before a step. */
export type Handover = Row & { summary: string; by: string; byName: string; seq?: number }

export type Spend = Row & { provider: string; operation: string; usd: number; note: string | null }

/** A call through `bh call`, with what the provider's mock answered. */
export type ProviderCall = Row & {
  provider: string
  method: string
  endpoint: string
  params: unknown
  status: number
  results: number | null
  costUsd: number
  credits: number | null
  response: unknown
}

export type AddressCheck = Row & {
  contactId: string
  address: string
  reason: string
  status: 'valid' | 'invalid' | 'risky' | 'unknown'
}

export type SystemMail = Row & { to: string[]; subject: string; body: string }

export type Issue = Row & { number: number; title: string; body: string; kind: string }

export type Happening = { day: number; text: string }

/** A booking a lead made on the client's page: what becomes of it when its time passes. */
export type Booking = {
  id: string
  projectId: string
  contactId: string
  threadId: string | null
  at: string
  fate: 'held' | 'no_show'
  /** The reaction that follows a no-show (a rebooking), by `<person>#<index>`. */
  passed: boolean
  personKey: string | null
}

export type Standing = {
  strategyId: string
  contactId: string
  status: 'candidate' | 'held' | 'rejected' | 'enrolled'
  personaId: string | null
  reason: string | null
  at: string
}

export type State = {
  version: 1
  scenario: string
  person: { id: string; name: string; email: string }
  day: number
  seq: number
  /** Ticks the clock has made: a client's answer comes on a tick, never at once. */
  ticks: number
  /** The first day the last tick played: `bh training status` shows what happened since. */
  tickFrom: number
  orgId: string
  projects: Project[]
  notes: Note[]
  questions: Question[]
  hypotheses: Hypothesis[]
  tasks: Task[]
  goals: Goal[]
  exclusions: Exclusion[]
  dnc: Dnc[]
  personas: Persona[]
  segments: Segment[]
  sources: Source[]
  companies: Company[]
  verdicts: Verdict[]
  contacts: Contact[]
  phones: Phone[]
  senders: Sender[]
  images: SenderImage[]
  domains: Domain[]
  mailboxOrders: MailboxOrder[]
  mailboxes: Mailbox[]
  calendars: Calendar[]
  linkedinAccounts: LinkedinAccount[]
  strategies: Strategy[]
  enrollments: Enrollment[]
  copies: Copy[]
  threads: Thread[]
  messages: Message[]
  replies: Reply[]
  meetings: Meeting[]
  callLists: CallList[]
  clientMessages: ClientMessage[]
  handovers: Handover[]
  spend: Spend[]
  providerCalls: ProviderCall[]
  addressChecks: AddressCheck[]
  systemMail: SystemMail[]
  issues: Issue[]
  /** Reactions due, by `<personKey>#<index>`: the day each comes, and the lead it answers. */
  due: Record<string, { day: number; enrollmentId: string | null; threadId: string | null }>
  /** Reactions already played, by `<personKey>#<index>`, and the day each played. */
  played: Record<string, number>
  bookings: Booking[]
  /** Events already played, by index. */
  eventsPlayed: number[]
  /** What happened on each tick, newest last: `bh training status` shows the last tick's. */
  happenings: Happening[]
  /** Behaviour entries read, by "<topic>/<title>" or the search. */
  behaviourReads: string[]
  /** The SQL recipes run. */
  sqlRuns: string[]
  traps: Record<string, number>
  /** Milestones met, by id, with the day: once met, one stays met (runs started before it have none). */
  met?: Record<string, number>
  /**
   * Steps `bh training status` has named as current, by number, with the run's id counter then: a
   * step's own work comes after it (a hand-over made in an earlier step's work is not step 12's).
   */
  reached?: Record<string, number>
  quiz: Record<string, { option: string; correct: boolean }>
  /** Where people stand in a strategy's selection (`bh stand`); runs started before it have none. */
  standings?: Standing[]
  /** Every enrolment an enroll accepted, kept even once the lead stops (the traps read it). */
  enrolled: { contactId: string; day: number }[]
}

/** A new id for the run, from its counter. */
export function newId(state: State): string {
  state.seq += 1
  return idOf(state.scenario, state.seq)
}

/** Now on the mock's clock: the current day, in the working day's afternoon (UTC). */
export function now(state: State, scenario: Scenario, minute = 0): string {
  return isoAt(scenario.start, state.day, 15, minute)
}

export function emptyState(scenario: Scenario, person: { name: string; email: string }): State {
  const state: State = {
    version: 1,
    scenario: scenario.name,
    person: { id: '', ...person },
    day: 1,
    seq: 0,
    ticks: 0,
    tickFrom: 1,
    orgId: '',
    projects: [],
    notes: [],
    questions: [],
    hypotheses: [],
    tasks: [],
    goals: [],
    exclusions: [],
    dnc: [],
    personas: [],
    segments: [],
    sources: [],
    companies: [],
    verdicts: [],
    contacts: [],
    phones: [],
    senders: [],
    images: [],
    domains: [],
    mailboxOrders: [],
    mailboxes: [],
    calendars: [],
    linkedinAccounts: [],
    strategies: [],
    enrollments: [],
    copies: [],
    threads: [],
    messages: [],
    replies: [],
    meetings: [],
    callLists: [],
    clientMessages: [],
    handovers: [],
    spend: [],
    providerCalls: [],
    addressChecks: [],
    systemMail: [],
    issues: [],
    due: {},
    played: {},
    bookings: [],
    eventsPlayed: [],
    happenings: [],
    behaviourReads: [],
    sqlRuns: [],
    traps: {},
    met: {},
    reached: {},
    quiz: {},
    enrolled: [],
  }
  state.person.id = newId(state)
  state.orgId = newId(state)
  return state
}

export async function loadState(file: string): Promise<State | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as State
  } catch {
    return null
  }
}

/** Written whole and renamed into place, so a command cut short never leaves half a state. */
export async function saveState(file: string, state: State) {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(state, null, 1)}\n`)
  await rename(temp, file)
}
