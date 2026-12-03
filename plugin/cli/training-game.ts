import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { dateOf, isoAt, monthOf } from './training-ids.ts'
import { loadScenario, type Scenario } from './training-scenario.ts'
import {
  defaultTrainingDir,
  exists,
  makeTrainingDir,
  stateFile,
  type TrainingConfig,
  trainingConfigPath,
  writeTrainingConfig,
} from './training-setup.ts'
import { progressOf, report } from './training-report.ts'
import { emptyState, loadState, newId, saveState, type State } from './training-state.ts'
import { colleagueId, goalProgress } from './training-view.ts'
import { checkMilestones, checkTraps, milestoneMet, tick, trapAvoided } from './training-world.ts'

// `bh training`: the game's own commands (docs/decisions/training.md, section 3). They read and
// write the run's state directly; everything else a trainee's Claude runs goes through the mock as
// it would through the engine.

export class TrainingError extends Error {
  readonly hint: string
  constructor(message: string, hint: string) {
    super(message)
    this.hint = hint
  }
}

/** The training config, wherever bh runs from: beside the real config. */
async function trainingConfig(): Promise<TrainingConfig> {
  try {
    const saved = JSON.parse(await readFile(trainingConfigPath(), 'utf8')) as {
      training?: TrainingConfig
    }
    if (saved.training) return saved.training
  } catch {
    // none yet
  }
  throw new TrainingError('No training run on this machine', 'bh training start --name <your name>')
}

async function openGame() {
  const training = await trainingConfig()
  const state = await loadState(stateFile(training.dir))
  if (!state) throw new TrainingError(`No training state in ${training.dir}`, 'bh training reset')
  return { training, state, sc: await loadScenario(state.scenario) }
}

const emailOf = (name: string) =>
  `${
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.|\.$/g, '') || 'trainee'
  }@belkins.example`

/** A fresh state: the trainee, and the colleague's project as she left it. */
function freshState(sc: Scenario, name: string): State {
  const state = emptyState(sc, { name, email: emailOf(name) })
  seedCovering(state, sc)
  return state
}

export async function start(o: { scenario?: string; name?: string; dir?: string }) {
  if (!o.name) throw new TrainingError('Who is training?', 'bh training start --name "<your name>"')
  const sc = await loadScenario(o.scenario ?? 'first-month')
  const dir = resolve(o.dir ?? defaultTrainingDir())
  if (await exists(stateFile(dir)))
    throw new TrainingError(
      `A training run is already in ${dir}`,
      'bh training status shows it; bh training reset starts it over',
    )
  const made = await makeTrainingDir(dir, sc.name, sc.client.slug)
  const config = await writeTrainingConfig({ dir, scenario: sc.name })
  const state = freshState(sc, o.name)
  await saveState(stateFile(dir), state)
  return {
    started: sc.title,
    dir,
    config,
    settings: made.settings,
    materials: made.materials,
    copied: made.copied,
    day: state.day,
    date: dateOf(sc.start, state.day).toISOString().slice(0, 10),
    next: `Open Claude Code in ${dir} and type /belkins-home:training`,
  }
}

export async function reset() {
  const { training, state } = await openGame()
  const sc = await loadScenario(training.scenario)
  const fresh = freshState(sc, state.person.name)
  await makeTrainingDir(training.dir, sc.name, sc.client.slug)
  await saveState(stateFile(training.dir), fresh)
  return { reset: sc.title, dir: training.dir, day: 1, next: 'bh training status' }
}

/** The step the run is on: the first whose milestones are not all met. */
function currentStep(state: State, sc: Scenario) {
  for (const step of sc.steps) {
    const own = sc.milestones.filter((m) => m.step === step.n)
    if (own.some((m) => !milestoneMet(state, sc, m))) return step
  }
  return sc.steps.at(-1)!
}

export async function status() {
  const { training, state, sc } = await openGame()
  const before = JSON.stringify([state.traps, state.met, state.reached])
  checkTraps(state, sc)
  checkMilestones(state, sc)
  const step = currentStep(state, sc)
  state.reached ??= {}
  state.reached[String(step.n)] ??= state.seq
  if (JSON.stringify([state.traps, state.met, state.reached]) !== before)
    await saveState(stateFile(training.dir), state)
  const milestones = sc.milestones.map((m) => ({
    step: m.step,
    id: m.id,
    title: m.title,
    met: milestoneMet(state, sc, m),
  }))
  const project = state.projects.find((p) => p.slug === sc.client.slug)
  const goal = project ? state.goals.find((g) => g.projectId === project.id) : undefined
  const progress = goal && project ? goalProgress(state, sc, project.id, goal.month) : null
  const lastTick = state.happenings
    .filter((h) => h.day >= state.tickFrom)
    .map((h) => `${dateOf(sc.start, h.day).toISOString().slice(0, 10)} (day ${h.day}): ${h.text}`)
  return {
    scenario: sc.name,
    day: state.day,
    date: dateOf(sc.start, state.day).toISOString().slice(0, 10),
    weekday: dateOf(sc.start, state.day).toLocaleDateString('en-GB', {
      weekday: 'long',
      timeZone: 'UTC',
    }),
    daysLeft: Math.max(0, sc.lastDay - state.day),
    step: {
      n: step.n,
      title: step.title,
      minutes: step.minutes,
      says: step.says,
      ...(step.ticks ? { ticks: step.ticks } : {}),
    },
    milestones: {
      met: milestones.filter((m) => m.met).length,
      of: milestones.length,
      thisStep: milestones.filter((m) => m.step === step.n),
      missedEarlier: milestones.filter((m) => m.step < step.n && !m.met),
    },
    traps: {
      sprung: sc.traps
        .filter((t) => state.traps[t.id] !== undefined)
        .map((t) => ({ id: t.id, title: t.title, lesson: t.lesson, day: state.traps[t.id] })),
      avoided: sc.traps
        .filter((t) => state.traps[t.id] === undefined && trapAvoided(state, sc, t.guard))
        .map((t) => ({ id: t.id, title: t.title })),
      undecided: sc.traps.filter(
        (t) => state.traps[t.id] === undefined && !trapAvoided(state, sc, t.guard),
      ).length,
    },
    goal: progress
      ? {
          month: goal!.month,
          target: progress.target,
          counts: progress.counts,
          achieved: Number(progress.achieved),
          scheduled: Number(progress.scheduled),
          daysLeft: Math.max(0, sc.lastDay - state.day),
        }
      : null,
    lastTick,
    mailRecorded: state.systemMail.map((m) => ({ to: m.to, subject: m.subject, at: m.createdAt })),
    quiz: Object.keys(state.quiz).length
      ? {
          answered: Object.keys(state.quiz).length,
          correct: Object.values(state.quiz).filter((a) => a.correct).length,
          of: sc.quiz.length,
        }
      : null,
  }
}

export async function advance(days: number | undefined) {
  const { training, state, sc } = await openGame()
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 31))
    throw new TrainingError(
      '--days takes a whole number of days, 1 to 31',
      'bh training tick --days 7',
    )
  if (state.day >= sc.lastDay && days === undefined)
    throw new TrainingError(
      'The month is over',
      'bh training status; bh training reset plays it again',
    )
  checkMilestones(state, sc)
  const happened = tick(state, sc, days)
  checkMilestones(state, sc)
  await saveState(stateFile(training.dir), state)
  return {
    day: state.day,
    date: dateOf(sc.start, state.day).toISOString().slice(0, 10),
    happened,
    next: 'bh training status',
  }
}

/** A question's options in the order the run shows them: shuffled, the same every time. */
function shuffled(sc: Scenario, n: number) {
  const q = sc.quiz[n - 1]!
  const order = q.options
    .map((text, i) => ({
      text,
      i,
      key: createHash('sha256').update(`${sc.name}:${n}:${text}`).digest('hex'),
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
  return order.map((o, i) => ({ letter: 'abcd'[i]!, text: o.text, right: o.i === 0 }))
}

export async function quiz() {
  const { state, sc } = await openGame()
  return {
    about: sc.covering.name,
    questions: sc.quiz.map((q, i) => ({
      n: i + 1,
      question: q.question,
      options: Object.fromEntries(shuffled(sc, i + 1).map((o) => [o.letter, o.text])),
      ...(state.quiz[String(i + 1)] ? { answered: state.quiz[String(i + 1)]!.option } : {}),
    })),
    next: 'bh training answer <n> <option>',
  }
}

export async function answer(n: string | undefined, option: string | undefined) {
  const { training, state, sc } = await openGame()
  const index = Number(n)
  if (!Number.isInteger(index) || index < 1 || index > sc.quiz.length)
    throw new TrainingError(`Which question? 1 to ${sc.quiz.length}`, 'bh training quiz lists them')
  const options = shuffled(sc, index)
  const picked = options.find((o) => o.letter === option?.toLowerCase())
  if (!picked)
    throw new TrainingError('Which option? a, b, c or d', 'bh training answer <n> <option>')
  state.quiz[String(index)] = { option: picked.letter, correct: picked.right }
  await saveState(stateFile(training.dir), state)
  const correct = Object.values(state.quiz).filter((a) => a.correct).length
  return {
    n: index,
    correct: picked.right,
    ...(picked.right ? {} : { right: options.find((o) => o.right)!.letter }),
    score: `${correct} of ${sc.quiz.length}`,
  }
}

/**
 * Reports the run on this machine to the engine under the person's own login (training-report.ts);
 * what it says on stderr when it could not, or nothing.
 */
export async function reportRun(): Promise<string> {
  const training = await trainingConfig().catch(() => null)
  if (!training || !(await exists(stateFile(training.dir)))) return ''
  const { sc } = await openGame()
  return report(training.dir, sc.name, progressOf(await status(), sc.steps.length))
}

/** The line every command says on stderr in training mode, or null when the run has no state yet. */
export async function trainingNotice(training: TrainingConfig | undefined): Promise<string | null> {
  if (!training) return null
  const state = await loadState(stateFile(training.dir))
  if (!state) return null
  const sc = await loadScenario(state.scenario).catch(() => null)
  const date = sc ? ` (${dateOf(sc.start, state.day).toISOString().slice(0, 10)})` : ''
  return `training: ${state.scenario}, day ${state.day}${date}\n`
}

/** The notice for the run on this machine, read from the training config. */
export async function runNotice(): Promise<string | null> {
  return trainingNotice(await trainingConfig().catch(() => undefined))
}

// --- The colleague's project, as she left it (step 13).

function seedCovering(state: State, sc: Scenario) {
  const cv = sc.covering
  const anna = colleagueId(sc)
  const when = (daysAgo: number, hour = 14) => isoAt(sc.start, cv.day - daysAgo, hour)
  const id = () => newId(state)
  const projectId = id()
  state.projects.push({
    id: projectId,
    slug: cv.slug,
    name: cv.name,
    timezone: cv.timezone,
    status: 'active',
    brief: cv.brief,
    createdAt: when(42),
    createdBy: anna,
    companyDetails: null,
    replyCc: null,
  })
  const row = (daysAgo: number) => ({ id: id(), projectId, createdAt: when(daysAgo) })
  const personas = cv.personas.map((p) => {
    const persona = {
      ...row(40),
      name: p.name,
      status: 'active' as const,
      data: {
        titles: p.titles,
        description: p.description,
        excludedTitles: [],
        seniorities: [],
        departments: [],
      },
    }
    state.personas.push(persona)
    return persona
  })
  const segments = cv.segments.map((s) => {
    const segment = {
      ...row(40),
      name: s.name,
      status: s.status,
      data: { definition: s.description },
    }
    state.segments.push(segment)
    return segment
  })
  for (const n of cv.notes)
    state.notes.push({
      ...row(n.daysAgo),
      kind: n.kind,
      title: n.title,
      body: n.body,
      supersededBy: null,
      supersedes: [],
      by: anna,
    })
  const sender = {
    ...row(41),
    name: cv.sender.name,
    title: 'Account Manager',
    signature: `${cv.sender.name}\n${cv.name}`,
    signatureHtml: null,
    photoId: null,
  }
  state.senders.push(sender)
  const mailbox = {
    ...row(41),
    address: cv.sender.mailbox,
    senderId: sender.id,
    status: 'active' as const,
    statusChangedAt: when(41),
    disconnectedReason: null,
    dailyLimit: 40,
  }
  state.mailboxes.push(mailbox)
  const calendar = {
    ...row(41),
    name: 'Calendly',
    bookingUrl: `https://calendly.example/${cv.slug}/intro`,
    senderId: sender.id,
    timezone: cv.timezone,
    meetingMinutes: 30,
  }
  state.calendars.push(calendar)
  const strategy = {
    ...row(35),
    name: cv.strategy.name,
    status: 'active' as const,
    data: {
      segments: [segments[0]!.id],
      personas: [{ personaId: personas[0]!.id }],
      senders: [sender.id],
      brief: cv.brief.split('\n')[0],
    },
    plans: [
      {
        id: id(),
        name: null,
        appliesWhen: 'email_only',
        steps: [1, 2, 3].map((n) => ({
          id: id(),
          position: n,
          channel: 'email' as const,
          delayDays: n === 1 ? 0 : 3,
          anchor: 'previous_step' as const,
          condition: null,
          maxWaitDays: 10,
          withoutNote: false,
          data: { guidance: null, hypothesis: null, track: 'main' },
        })),
      },
    ],
    launchedAt: when(35),
    launchedBy: anna,
  }
  state.strategies.push(strategy)
  const hypothesis = cv.hypothesis
  state.hypotheses.push({
    ...row(hypothesis.daysAgo),
    claim: hypothesis.claim,
    status: 'testing',
    evidence: hypothesis.evidence.join('\n'),
    by: anna,
    updatedAt: when(3),
    metric: hypothesis.metric,
    threshold: hypothesis.threshold,
    verdict: null,
    segmentId: segments[0]!.id,
    personaId: personas[0]!.id,
    strategyId: strategy.id,
    startedAt: when(hypothesis.daysAgo - 1),
    startedBy: colleagueId(sc),
    settledAt: null,
  })
  state.questions.push({
    ...row(cv.question.daysAgo),
    body: cv.question.body,
    note: cv.question.note,
    status: 'asked',
    askedAt: when(cv.question.daysAgo),
    answer: null,
    answeredAt: null,
    answerDue: null,
    pendingLater: false,
    threadId: null,
  })
  state.clientMessages.push({
    ...row(cv.clientMessage.daysAgo),
    from: cv.clientMessage.from,
    text: cv.clientMessage.text,
    handledAs: null,
    handledAt: null,
    ref: null,
  })
  state.goals.push({
    ...row(12),
    month: monthOf(sc.start, cv.day),
    target: cv.goal.target,
    counts: cv.goal.counts,
  })

  /** A lead of hers: the contact, the company, the lead and its thread with our first email. */
  const lead = (
    p: { first: string; last: string; title: string; company: string; domain: string },
    daysAgo: number,
  ) => {
    let company = state.companies.find((c) => c.projectId === projectId && c.domain === p.domain)
    if (!company) {
      company = {
        ...row(daysAgo + 2),
        domain: p.domain,
        name: p.company,
        country: 'US',
        employees: 400,
        industry: 'Hospitals and Health Care',
        facts: {},
        linkedin: null,
      }
      state.companies.push(company)
      state.verdicts.push({
        ...row(daysAgo + 2),
        companyId: company.id,
        segmentId: segments[0]!.id,
        verdict: 'qualified',
        reason: 'US employer with staff in many states',
      })
    }
    const contact = {
      ...row(daysAgo + 1),
      companyId: company.id,
      first: p.first,
      last: p.last,
      title: p.title,
      email: `${p.first}.${p.last}@${p.domain}`.toLowerCase(),
      emailStatus: 'valid',
      linkedin: null,
      personKey: null,
      facts: {},
      referredBy: null,
    }
    state.contacts.push(contact)
    const e = {
      ...row(daysAgo),
      strategyId: strategy.id,
      contactId: contact.id,
      segmentId: segments[0]!.id,
      personaId: personas[0]!.id,
      senderId: sender.id,
      kind: 'first' as const,
      bouncedStep: null,
      status: 'stopped' as const,
      startDay: cv.day - daysAgo,
      stopReason: 'replied',
      pausedUntil: null,
      mailboxId: mailbox.id,
      linkedinAccountId: null,
      sent: [1],
      sentOn: { 1: cv.day - daysAgo },
      lastSentDay: cv.day - daysAgo,
      acceptedDay: null,
      stuck: null,
      referredBy: null,
    }
    state.enrollments.push(e)
    const thread = {
      ...row(daysAgo),
      enrollmentId: e.id,
      contactId: contact.id,
      channel: 'email' as const,
      mailbox: mailbox.address,
      status: 'open' as const,
      closeNote: null,
      closedAt: null,
      stage: null,
    }
    state.threads.push(thread)
    const subject = 'Multi-state payroll filings'
    state.messages.push({
      ...row(daysAgo),
      threadId: thread.id,
      direction: 'out',
      kind: 'step',
      channel: 'email',
      from: mailbox.address,
      to: contact.email,
      subject,
      body: `Hi ${p.first}, a question about how ${p.company} files payroll tax in each state it hires in.`,
      sentAt: when(daysAgo, 13),
      classification: null,
      note: null,
      followUpOn: null,
      returnOn: null,
      triaged: true,
      triagedAt: null,
      reaction: 1,
      personKey: null,
    })
    return { contact, thread, e }
  }
  for (const m of cv.meetings) {
    const { contact, thread } = lead(m, m.daysAgo + 6)
    state.meetings.push({
      ...row(m.daysAgo + 3),
      contactId: contact.id,
      threadId: thread.id,
      calendarId: calendar.id,
      at: when(m.daysAgo, 16),
      minutes: 30,
      status: m.status,
      outcome: m.status === 'held' ? 'qualified' : null,
      source: 'record',
      fate: null,
      settledAt: m.status === 'held' ? when(m.daysAgo, 18) : null,
    })
  }
  const ellis = lead(cv.ellis, cv.ellis.daysAgo + 7)
  state.meetings.push({
    ...row(cv.ellis.daysAgo + 2),
    contactId: ellis.contact.id,
    threadId: ellis.thread.id,
    calendarId: calendar.id,
    at: when(cv.ellis.daysAgo, 15),
    minutes: 30,
    status: 'scheduled',
    outcome: null,
    source: 'record',
    fate: 'held',
    settledAt: null,
  })
  state.messages.push({
    ...row(cv.ellis.daysAgo),
    threadId: ellis.thread.id,
    direction: 'in',
    kind: 'reply',
    channel: 'email',
    from: ellis.contact.email!,
    to: mailbox.address,
    subject: 'Re: Multi-state payroll filings',
    body: cv.ellis.after,
    sentAt: when(cv.ellis.daysAgo, 17),
    classification: 'other',
    note: 'thanks for the call; asks for the proposal',
    followUpOn: null,
    returnOn: null,
    triaged: true,
    triagedAt: when(cv.ellis.daysAgo, 18),
    reaction: null,
    personKey: null,
  })
  lead(cv.hotLead, 6)
  for (const h of cv.handovers)
    state.handovers.push({ ...row(h.daysAgo), summary: h.summary, by: anna, byName: cv.owner.name })
  // Sara Kim's reply comes on the covering day (an event), so it is hours old when the trainee covers.
}
