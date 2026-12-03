import { isoAt, monthOf } from './training-ids.ts'
import type { CoveringProject, CoveringStrategy, Scenario } from './training-scenario.ts'
import {
  type Company,
  type Enrollment,
  type Mailbox,
  type Message,
  newId,
  type State,
  type Strategy,
  type Thread,
} from './training-state.ts'
import { colleagueId } from './training-view.ts'

// The colleague's project, as she left it (step 13): six weeks of work the database tells whole.
// Its notes, hypothesis and hand-overs quote figures (600 staffing leads at 0.2% positive, 240 CFOs
// at 2.1% and 235 People leaders at 3.4%, 6 held meetings and 2 to come); the leads, their emails,
// replies and meetings behind them are seeded here, so `bh strategy`, `bh brief` and the stats
// count what the notes say. A covering session learns the project from the database alone, and a
// seed that contradicts its own notes teaches it to distrust them.
//
// It is seeded on `start`, though dated around the covering day: every lead of hers has finished
// its plan or stopped, so the month's ticks send nothing for her project. Only the leads a step
// turns on are named in the scenario; the rest are made here from word lists, the same on every
// start. A lead that never answered has no thread: nothing reads one.

const SUBJECT = 'Multi-state payroll filings'

const FIRST = [
  'Alicia Ben Carmen Dana Eli Fiona Grant Hannah Ian Jade Kevin Laura Miles Nora Owen Paula',
  'Quinn Rosa Sam Tara Victor Wendy Xavier Yvonne Zach Andre Bianca Colin Denise Ethan',
  'Gloria Hector Irene Jonah Keisha Logan Marisa Nathan Olga Pedro',
]
  .join(' ')
  .split(' ')
const LAST = [
  'Abbott Baker Castillo Dawson Engel Foster Garner Hughes Ingram Jensen Keller Lowe Mercer',
  'Nash Ortega Pruitt Quinlan Ramsey Sutton Tran Underwood Vance Walsh Yates Zamora Barrett',
  'Cortez Doyle Fleming Gibbs Holt Iverson Joyner Lyons Monroe Neal Osborne Pace Rhodes',
  'Stokes',
]
  .join(' ')
  .split(' ')
const PLACE = [
  'North South East West Blue Red Green Silver Gold Pine Oak Cedar Maple Birch Stone River',
  'Lake Hill Bay Elm Clear Fair Iron Copper Bright Willow Aspen Sky High Long',
]
  .join(' ')
  .split(' ')
const PLACE_END = 'field view brook wood crest ridge point land gate haven'.split(' ')

/** What the companies of each segment are called, and their industry. */
const KINDS: Record<string, { words: string[]; industry: string }[]> = {
  'Multi-state employers': [
    { words: ['Dental Partners', 'Dental Group'], industry: 'Hospitals and Health Care' },
    {
      words: ['Home Health', 'Senior Living', 'Care Centers'],
      industry: 'Hospitals and Health Care',
    },
    { words: ['Vet Partners', 'Animal Hospitals'], industry: 'Veterinary Services' },
    {
      words: ['Physical Therapy', 'Urgent Care', 'Clinics'],
      industry: 'Hospitals and Health Care',
    },
    { words: ['Logistics', 'Freight Services'], industry: 'Transportation and Logistics' },
    { words: ['Restaurant Group', 'Hospitality'], industry: 'Restaurants' },
    { words: ['Labs', 'Diagnostics'], industry: 'Medical Laboratories' },
    { words: ['Fitness', 'Retail Group'], industry: 'Retail' },
  ],
  'Staffing agencies': [
    {
      words: ['Staffing', 'Talent', 'Workforce', 'Recruiting', 'Personnel'],
      industry: 'Staffing and Recruiting',
    },
  ],
}

/** What a lead who answers says, by class: the first lines each class takes in turn. */
const SAYS: Record<string, { body: string; note: string }[]> = {
  not_interested: [
    { body: 'Not a priority for us right now, thanks.', note: 'not a priority' },
    { body: 'We have this covered, thank you.', note: 'covered already' },
    { body: 'No thanks.', note: 'no' },
    { body: 'We only hire in two states, so this is not for us.', note: 'two states only' },
  ],
  out_of_office: [
    { body: 'I am out of the office this week with limited access to email.', note: 'away a week' },
  ],
  wrong_person: [
    { body: 'Payroll sits with our finance team, not with me.', note: 'payroll is finance' },
  ],
  interested: [
    {
      body: 'Timely: we opened two new states this year. Send me something short I can read?',
      note: 'wants a one-pager',
    },
  ],
  question: [
    {
      body: 'Does this work with the payroll in our staffing software?',
      note: 'asks about their staffing software',
    },
  ],
}

/** What she answered a positive lead who booked nothing, and how she closed the thread. */
const ANSWERED: Record<string, { body: string; close: string }> = {
  interested: {
    body: 'Here is a one-pager on how Cobalt files payroll tax in every state you hire in. Tom Reed, our account executive, will follow up to walk you through it.',
    close: 'Sent the one-pager; Tom Reed follows up directly.',
  },
  question: {
    body: 'Not today: Cobalt runs the payroll itself rather than plugging into staffing software.',
    close: 'Runs payroll in its staffing software: not a fit.',
  },
}

const MEETING_SAYS = [
  'This is a real headache for us: we added two states this year. Happy to talk.',
  'Timely. We keep missing registrations when we hire in a new state. Let us talk.',
  'Yes, worth a call. How does the first month work?',
]

const STEP_BODY = [
  (first: string, company: string) =>
    `Hi ${first}, a question about how ${company} files payroll tax in each state it hires in.`,
  (first: string) =>
    `${first}, a late registration in a new state costs a penalty every pay run until it is filed. Worth a look at how Cobalt files them for you?`,
  (first: string) =>
    `Last note from me, ${first}: one payroll run, every state filed on time. Should I send the details?`,
]

/** A lead's answer, as seeded: when it came (days before the covering day, at an hour) and what. */
type Answer = {
  daysAgo: number
  hour: number
  kind: 'reply' | 'auto_reply'
  classification: string
  body: string
  note: string
  returnOn?: string
}

type Seed = {
  state: State
  cv: CoveringProject
  projectId: string
  anna: string
  when: (daysAgo: number, hour?: number) => string
  row: (daysAgo: number, hour?: number) => { id: string; projectId: string; createdAt: string }
  /** The project's company domains so far: no two companies share one. */
  domains: Set<string>
  /** Made-up people so far: each takes the next name of the lists, so no two share one. */
  names: number
}

export function seedCovering(state: State, sc: Scenario) {
  const cv = sc.covering
  const anna = colleagueId(sc)
  const when = (daysAgo: number, hour = 14) => isoAt(sc.start, cv.day - daysAgo, hour)
  const projectId = newId(state)
  const s: Seed = {
    state,
    cv,
    projectId,
    anna,
    when,
    row: (daysAgo, hour) => ({ id: newId(state), projectId, createdAt: when(daysAgo, hour) }),
    domains: new Set(),
    names: 0,
  }
  const { row } = s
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
  const personas = new Map(
    cv.personas.map((p, i) => {
      const persona = {
        ...row(i === 0 ? 40 : cv.strategy.daysAgo + 2),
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
      return [p.name, persona] as const
    }),
  )
  const segments = new Map(
    cv.segments.map((g) => {
      const segment = {
        ...row(40),
        name: g.name,
        status: g.status,
        data: { definition: g.description },
      }
      state.segments.push(segment)
      return [g.name, segment] as const
    }),
  )
  const live = segments.get(cv.segments[0]!.name)!
  state.sources.push({
    ...row(cv.source.daysAgo),
    name: cv.source.name,
    kind: cv.source.kind,
    data: { segmentId: live.id, status: 'active', provider: null, query: null, instructions: null },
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
  const mailboxes: Mailbox[] = cv.sender.mailboxes.map((address) => ({
    ...row(41),
    address,
    senderId: sender.id,
    status: 'active' as const,
    statusChangedAt: when(41),
    disconnectedReason: null,
    dailyLimit: cv.sender.dailyLimit,
  }))
  state.mailboxes.push(...mailboxes)
  const calendar = {
    ...row(41),
    name: 'Calendly',
    bookingUrl: `https://calendly.example/${cv.slug}/intro`,
    senderId: sender.id,
    timezone: cv.timezone,
    meetingMinutes: 30,
  }
  state.calendars.push(calendar)

  const strategyOf = (
    spec: CoveringStrategy,
    status: Strategy['status'],
    segmentId: string,
    personaIds: string[],
  ) => {
    const strategy: Strategy = {
      ...row(spec.daysAgo + 1),
      name: spec.name,
      status,
      data: {
        segments: [segmentId],
        personas: personaIds.map((personaId) => ({ personaId })),
        senders: [sender.id],
        brief: cv.brief.split('\n')[0],
      },
      plans: [
        {
          id: newId(state),
          name: null,
          appliesWhen: 'email_only',
          steps: [1, 2, 3].map((n) => ({
            id: newId(state),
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
      launchedAt: when(spec.daysAgo),
      launchedBy: anna,
    }
    state.strategies.push(strategy)
    return strategy
  }
  const strategy = strategyOf(
    cv.strategy,
    'active',
    live.id,
    cv.strategy.cohorts.map((c) => personas.get(c.persona)!.id),
  )
  const dropped = segments.get(cv.droppedStrategy.segment)!
  const droppedStrategy = strategyOf(
    cv.droppedStrategy,
    'archived',
    dropped.id,
    cv.droppedStrategy.cohorts.map((c) => personas.get(c.persona)!.id),
  )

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
    segmentId: live.id,
    personaId: personas.get(cv.strategy.cohorts.at(-1)!.persona)!.id,
    strategyId: strategy.id,
    startedAt: when(hypothesis.daysAgo - 1),
    startedBy: anna,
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

  // The live strategy's leads: the named ones (all People leaders, all in the first wave), then
  // the rest of each cohort. A company gets one lead per persona, so the worked companies are as
  // many as the biggest cohort; the segment's other qualified companies, judged lately from the new
  // source, wait to be enrolled.
  const people = personas.get(cv.strategy.cohorts[0]!.persona)!
  const named = [...cv.meetings, cv.ellis, cv.hotLead]
  const judged = cv.segments[0]!.companies
  const recent = judged.recent ?? { daysAgo: 0, qualified: 0, rejected: 0 }
  const worked = judged.qualified - recent.qualified
  if (worked !== Math.max(...cv.strategy.cohorts.map((c) => c.leads)))
    throw new Error('The covering seed: the worked companies are not the biggest cohort')
  const judgedEarlier = 20
  const companies: Company[] = named.map((p, n) =>
    company(s, live.id, { name: p.company, domain: p.domain, n }, judgedEarlier),
  )
  for (let n = companies.length; n < worked; n++)
    companies.push(company(s, live.id, made(s, live.name, n), judgedEarlier))
  for (let n = worked; n < judged.qualified; n++)
    company(s, live.id, made(s, live.name, n), recent.daysAgo)
  for (let n = 0; n < judged.rejected; n++)
    company(
      s,
      live.id,
      made(s, live.name, judged.qualified + n),
      n < recent.rejected ? recent.daysAgo : judgedEarlier,
      'rejected',
    )

  const namedLead = (p: (typeof named)[number], answer: Answer) =>
    enroll(s, {
      spec: cv.strategy,
      strategy,
      segmentId: live.id,
      personaId: people.id,
      company: companies[named.indexOf(p)]!,
      person: p,
      j: 0,
      mailboxes,
      answers: [answer],
    })

  for (const [i, p] of [...cv.meetings, cv.ellis].entries()) {
    const { thread } = namedLead(p, meetingAnswer(p.repliedDaysAgo, i))
    answerWithLink(s, thread, p.repliedDaysAgo, calendar.bookingUrl)
  }
  for (const m of cv.meetings) {
    const thread = threadOf(s, m)
    state.meetings.push({
      ...row(m.repliedDaysAgo - 1, 18),
      contactId: thread.contactId,
      threadId: thread.id,
      calendarId: calendar.id,
      at: when(m.daysAgo, m.hour ?? 16),
      minutes: 30,
      status: m.status,
      outcome: m.status === 'held' ? 'qualified' : null,
      source: 'record',
      fate: null,
      settledAt: m.status === 'held' ? when(m.daysAgo - 1, 13) : null,
      by: anna,
    })
  }
  const ellis = threadOf(s, cv.ellis)
  state.meetings.push({
    ...row(cv.ellis.repliedDaysAgo - 1, 18),
    contactId: ellis.contactId,
    threadId: ellis.id,
    calendarId: calendar.id,
    at: when(cv.ellis.daysAgo, 15),
    minutes: 30,
    status: 'scheduled',
    outcome: null,
    source: 'record',
    fate: 'held',
    settledAt: null,
    by: anna,
  })
  state.messages.push({
    ...row(cv.ellis.daysAgo, 17),
    threadId: ellis.id,
    direction: 'in',
    kind: 'reply',
    channel: 'email',
    from: state.contacts.find((c) => c.id === ellis.contactId)!.email!,
    to: ellis.mailbox!,
    subject: `Re: ${SUBJECT}`,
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
  // Sara Kim was away when the last email came; her reply comes on the covering day (an event).
  const away = cv.hotLead.away
  namedLead(cv.hotLead, {
    daysAgo: away.daysAgo,
    hour: 17,
    kind: 'auto_reply',
    classification: 'out_of_office',
    body: away.body,
    note: 'away until the covering day',
    returnOn: isoAt(sc.start, cv.day).slice(0, 10),
  })

  cv.strategy.cohorts.forEach((cohort, c) => {
    const persona = personas.get(cohort.persona)!
    const own = c === 0 ? named.length : 0
    background(s, {
      spec: cv.strategy,
      strategy,
      segmentId: live.id,
      personaId: persona.id,
      titles: cv.personas.find((p) => p.name === cohort.persona)!.titles,
      leads: cohort.leads - own,
      replies: cohort.replies,
      companyOf: (k) => companies[k + own]!,
      mailboxes,
    })
  })

  // The dropped segment: its companies judged before the strategy, its leads one or two a company.
  const droppedSegment = cv.segments.find((g) => g.name === dropped.name)!
  const staffing: Company[] = []
  for (let n = 0; n < droppedSegment.companies.qualified; n++)
    staffing.push(company(s, dropped.id, made(s, dropped.name, n), cv.droppedStrategy.daysAgo + 1))
  for (let n = 0; n < droppedSegment.companies.rejected; n++)
    company(
      s,
      dropped.id,
      made(s, dropped.name, droppedSegment.companies.qualified + n),
      cv.droppedStrategy.daysAgo + 1,
      'rejected',
    )
  for (const cohort of cv.droppedStrategy.cohorts) {
    const twice = cohort.leads - staffing.length
    background(s, {
      spec: cv.droppedStrategy,
      strategy: droppedStrategy,
      segmentId: dropped.id,
      personaId: personas.get(cohort.persona)!.id,
      titles: cv.personas.find((p) => p.name === cohort.persona)!.titles,
      leads: cohort.leads,
      replies: cohort.replies,
      companyOf: (k) => staffing[k < 2 * twice ? Math.floor(k / 2) : k - twice]!,
      mailboxes,
    })
  }

  for (const h of cv.handovers)
    state.handovers.push({ ...row(h.daysAgo), summary: h.summary, by: anna, byName: cv.owner.name })
}

/** A named lead's thread. */
function threadOf(s: Seed, p: { first: string; last: string }): Thread {
  const contact = s.state.contacts.find(
    (c) => c.projectId === s.projectId && c.first === p.first && c.last === p.last,
  )!
  return s.state.threads.find((t) => t.contactId === contact.id)!
}

/** A company of a segment, with the verdict on it. */
function company(
  s: Seed,
  segmentId: string,
  c: { name: string; domain: string; n: number; industry?: string },
  daysAgo: number,
  verdict: 'qualified' | 'rejected' = 'qualified',
): Company {
  const made: Company = {
    ...s.row(daysAgo),
    domain: c.domain,
    name: c.name,
    country: 'US',
    employees: verdict === 'rejected' ? 60 + (c.n % 30) : 120 + ((c.n * 37) % 860),
    industry: c.industry ?? 'Hospitals and Health Care',
    facts: {},
    linkedin: null,
  }
  s.domains.add(made.domain)
  s.state.companies.push(made)
  s.state.verdicts.push({
    ...s.row(daysAgo),
    companyId: made.id,
    segmentId,
    verdict,
    reason:
      verdict === 'qualified'
        ? 'US employer of 100 to 1,000 people with staff in five or more states'
        : 'fewer than 100 employees',
  })
  return made
}

/** The n-th made-up company of a segment: a name and domain no named company or other made one has. */
function made(s: Seed, segment: string, n: number) {
  const kinds = KINDS[segment]!
  const kind = kinds[n % kinds.length]!
  const k = Math.floor(n / kinds.length)
  const place = `${PLACE[k % PLACE.length]}${PLACE_END[Math.floor(k / PLACE.length) % PLACE_END.length]}`
  const word = kind.words[Math.floor(k / (PLACE.length * PLACE_END.length)) % kind.words.length]!
  const name = `${place} ${word}`
  const domain = `${name.toLowerCase().replace(/[^a-z]+/g, '')}.example`
  if (s.domains.has(domain)) throw new Error(`The covering seed made ${domain} twice`)
  return { name, domain, n, industry: kind.industry }
}

function meetingAnswer(daysAgo: number, i: number): Answer {
  return {
    daysAgo,
    hour: 17,
    kind: 'reply',
    classification: 'meeting',
    body: MEETING_SAYS[i % MEETING_SAYS.length]!,
    note: 'wants to talk; sent the booking link',
  }
}

/** Her answer to a lead who wants to talk: the booking page; the meeting follows. */
function answerWithLink(s: Seed, thread: Thread, daysAgo: number, url: string) {
  s.state.messages.push(
    outMessage(
      s,
      thread,
      daysAgo,
      18,
      'answer',
      `Glad it is relevant. Pick a time with Tom Reed, our account executive: ${url}`,
    ),
  )
}

function outMessage(
  s: Seed,
  thread: Thread,
  daysAgo: number,
  hour: number,
  kind: 'step' | 'answer',
  body: string,
  position = 2,
): Message {
  const contact = s.state.contacts.find((c) => c.id === thread.contactId)!
  return {
    ...s.row(daysAgo, hour),
    threadId: thread.id,
    direction: 'out',
    kind,
    channel: 'email',
    from: thread.mailbox!,
    to: contact.email!,
    subject: position === 1 ? SUBJECT : `Re: ${SUBJECT}`,
    body,
    sentAt: s.when(daysAgo, hour),
    classification: null,
    note: null,
    followUpOn: null,
    returnOn: null,
    triaged: true,
    triagedAt: null,
    reaction: kind === 'step' ? 1 : null,
    personKey: null,
  }
}

type Enroll = {
  spec: CoveringStrategy
  strategy: Strategy
  segmentId: string
  personaId: string
  company: Company
  person: { first: string; last: string; title: string }
  /** The lead's place in its cohort: its wave and its mailbox. */
  j: number
  mailboxes: Mailbox[]
  answers: Answer[]
}

/**
 * A lead of hers: the contact, the lead, its emails as its wave sent them up to its answer, and the
 * answer; with no answer, the lead alone (it finished its plan).
 */
function enroll(s: Seed, o: Enroll) {
  const { state, cv } = s
  const p = o.person
  const contact = {
    ...s.row(o.spec.daysAgo + 1),
    companyId: o.company.id,
    first: p.first,
    last: p.last,
    title: p.title,
    email: `${p.first}.${p.last}@${o.company.domain}`.toLowerCase(),
    emailStatus: 'valid',
    linkedin: null,
    personKey: null,
    facts: {},
    referredBy: null,
  }
  state.contacts.push(contact)
  const wave = o.spec.waves[o.j % o.spec.waves.length]!
  const answer = o.answers[0]
  // A step went when its day came before the answer (steps go at 13:00, answers come later).
  const sentSteps = wave
    .map((daysAgo, i) => ({ position: i + 1, daysAgo }))
    .filter((st) => !answer || answer.kind === 'auto_reply' || st.daysAgo >= answer.daysAgo)
  const stops = answer?.kind === 'reply' && sentSteps.length < wave.length
  const mailbox = o.mailboxes[o.j % o.mailboxes.length]!
  const e: Enrollment = {
    ...s.row(wave[0]! + 1),
    strategyId: o.strategy.id,
    contactId: contact.id,
    segmentId: o.segmentId,
    personaId: o.personaId,
    senderId: mailbox.senderId,
    kind: 'first',
    bouncedStep: null,
    status: stops ? 'stopped' : 'completed',
    startDay: cv.day - wave[0]! - 1,
    stopReason: stops
      ? answer?.classification === 'wrong_person'
        ? 'wrong_person'
        : 'replied'
      : null,
    pausedUntil: null,
    mailboxId: mailbox.id,
    linkedinAccountId: null,
    sent: sentSteps.map((st) => st.position),
    sentOn: Object.fromEntries(sentSteps.map((st) => [st.position, cv.day - st.daysAgo])),
    lastSentDay: cv.day - sentSteps.at(-1)!.daysAgo,
    acceptedDay: null,
    stuck: null,
    referredBy: null,
  }
  state.enrollments.push(e)
  const thread: Thread = {
    ...s.row(wave[0]!, 13),
    enrollmentId: e.id,
    contactId: contact.id,
    channel: 'email',
    mailbox: mailbox.address,
    status: 'open',
    closeNote: null,
    closedAt: null,
    stage: null,
  }
  if (!answer) return { contact, e, thread }
  state.threads.push(thread)
  for (const st of sentSteps)
    state.messages.push(
      outMessage(
        s,
        thread,
        st.daysAgo,
        13,
        'step',
        STEP_BODY[st.position - 1]!(p.first, o.company.name),
        st.position,
      ),
    )
  for (const a of o.answers)
    state.messages.push({
      ...s.row(a.daysAgo, a.hour),
      threadId: thread.id,
      direction: 'in',
      kind: a.kind,
      channel: 'email',
      from: contact.email,
      to: mailbox.address,
      subject: `Re: ${SUBJECT}`,
      body: a.body,
      sentAt: s.when(a.daysAgo, a.hour),
      classification: a.classification,
      note: a.note,
      followUpOn: null,
      returnOn: a.returnOn ?? null,
      triaged: true,
      triagedAt: s.when(a.daysAgo, a.hour + 1),
      reaction: null,
      personKey: null,
    })
  return { contact, e, thread }
}

type Background = {
  spec: CoveringStrategy
  strategy: Strategy
  segmentId: string
  personaId: string
  titles: string[]
  leads: number
  replies: Record<string, number>
  /** The company of the k-th lead. */
  companyOf: (k: number) => Company
  mailboxes: Mailbox[]
}

/**
 * A cohort's unnamed leads, and the answers of as many as `replies` says, spread through it. An
 * answer comes a day or two after one of the lead's emails, never on a day its wave sends; a
 * positive one after the first or second email, so it came before the hypothesis was last read.
 */
function background(s: Seed, b: Background) {
  const classes = Object.entries(b.replies).flatMap(([cls, n]) => Array<string>(n).fill(cls))
  const answerAt = new Map(
    classes.map((cls, r) => [Math.floor(((r + 0.5) * b.leads) / classes.length), { cls, r }]),
  )
  for (let k = 0; k < b.leads; k++) {
    const n = s.names++
    if (n >= FIRST.length * LAST.length) throw new Error('The covering seed ran out of names')
    const person = {
      first: FIRST[n % FIRST.length]!,
      last: LAST[Math.floor(n / FIRST.length) % LAST.length]!,
      title: b.titles[(k % 3) % b.titles.length]!,
    }
    const picked = answerAt.get(k)
    const answers: Answer[] = []
    if (picked) {
      const positive = picked.cls === 'interested' || picked.cls === 'question'
      const wave = b.spec.waves[k % b.spec.waves.length]!
      const step = positive ? picked.r % 2 : picked.r % 3
      const say = SAYS[picked.cls]![picked.r % SAYS[picked.cls]!.length]!
      answers.push({
        daysAgo: wave[step]! - 1 - (picked.r % 2),
        hour: 11,
        kind: picked.cls === 'out_of_office' ? 'auto_reply' : 'reply',
        classification: picked.cls,
        body: say.body,
        note: say.note,
      })
    }
    const { thread } = enroll(s, {
      spec: b.spec,
      strategy: b.strategy,
      segmentId: b.segmentId,
      personaId: b.personaId,
      company: b.companyOf(k),
      person,
      j: k,
      mailboxes: b.mailboxes,
      answers,
    })
    const answered = picked && ANSWERED[picked.cls]
    if (answered) {
      const at = answers[0]!.daysAgo
      s.state.messages.push(outMessage(s, thread, at, 15, 'answer', answered.body))
      thread.status = 'closed'
      thread.closeNote = answered.close
      thread.closedAt = s.when(at, 15)
    }
  }
}
