import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { scenariosDir } from './training-setup.ts'

// A scenario as plugin/training/<name>/scenario.json holds it; the format is documented in
// plugin/training/README.md. Everything the mock answers that is not the trainee's own work comes
// from here: the client, the universe the providers find, how each person answers, the month's
// events, the steps, the milestones and traps, the quiz and the colleague's project.

export type ScenarioCompany = {
  name: string
  domain: string
  country: string
  employees: number
  industry: string
  city: string
  region?: string
  /** What the company is for in the game (the canon's role column). */
  role: string
  linkedin: string
  description: string | null
}

export type ScenarioPerson = {
  key: string
  first: string
  last: string
  title: string
  seniority: string
  /** The company's domain. */
  company: string
  /** The address an email finder returns and a checker calls valid. */
  email: string
  /** An address a people search guesses that bounces when enrolled unchecked. */
  guessedEmail?: string
  phone: string | null
  linkedin: string
  /** Found only through a lead's referral or a search by name, not in company searches. */
  hidden?: boolean
}

/** One thing a person does in answer: a reply, an acceptance, a call outcome. */
export type Reaction = {
  /** What sets it off: the n-th message on a channel, the previous reaction, or a call. */
  on: 'email' | 'linkedin_invite' | 'linkedin_message' | 'previous' | 'call' | 'no_show'
  nth?: number
  afterDays: number
  /** accept: the invitation is accepted; reply: a message the classifier gives `class`. */
  kind: 'reply' | 'auto_reply' | 'accept' | 'bounce' | 'call'
  class?: string
  channel?: 'email' | 'linkedin'
  subject?: string
  body?: string
  /** not_now: when to write again (YYYY-MM-DD). */
  followUpOn?: string
  /** out_of_office: the first day back (YYYY-MM-DD). */
  returnOn?: string
  /** referral: the person named, by key. */
  refers?: string
  /** A booking on the client's page that comes with the reply: days after it, at an hour (UTC). */
  booking?: {
    afterDays: number
    /** The weekday the lead names (1 Monday … 5 Friday): the meeting is the first one from then. */
    weekday?: number
    hour: number
    outcome: 'held' | 'no_show'
  }
  /** call: the dialer's outcome and the caller's note. */
  outcome?: string
  note?: string
}

export type Disposition = { kind: string; reactions: Reaction[] }

export type ScenarioEvent = {
  day: number
  kind: 'mailbox_disconnected' | 'client_message' | 'covering_reply'
  /** mailbox_disconnected: the address that drops (else the first connected one). */
  mailbox?: string
  reason?: string
  /** client_message: who writes, and what. */
  from?: string
  text?: string
}

/** A check on the state, by kind; the kinds are training-game.ts's (CHECKS). */
export type Check = { kind: string } & Record<string, unknown>

export type Milestone = { id: string; step: number; title: string; check: Check }
export type Trap = {
  id: string
  step: number
  title: string
  lesson: string
  check: Check
  /** Once this holds the trap can no longer spring (the rule is where a tool enforces it). */
  guard?: Check
}

export type QuizQuestion = { question: string; options: string[] }

export type ScenarioStep = {
  n: number
  title: string
  minutes: number
  /** What the person types (the guide's sentence). */
  says: string
  /** The ticks the guide runs in the step: before the person's sentence or after the work, and how many days each. */
  ticks?: { when: 'before' | 'after'; days: (number | null)[] }
}

export type BehaviourEntry = {
  topic: string
  topicTitle: string
  /** The topic's opening sentences, as the engine serves them. */
  topicSummary: string
  title: string
  body: string
}

export type Scenario = {
  name: string
  title: string
  /** Day 1 of the run, YYYY-MM-DD (a Monday). */
  start: string
  /** The last day of the month the run plays. */
  lastDay: number
  steps: ScenarioStep[]
  agency: { org: string; orgName: string; manager: { name: string; email: string } }
  client: {
    slug: string
    name: string
    domain: string
    timezone: string
    contact: { name: string; title: string; email: string }
    answers: { about: string; keywords: string[]; answer: string }[]
    fallback: { answer: string; later: string; afterTicks: number }
    customers: string[]
    doNotContact: string[]
    rules: { pricing: string }
  }
  registrar: { cents: number; available: string[]; taken: string[] }
  mailboxPlan: { domains: number; perDomain: number; perMailbox: number }
  linkedin: { unipileAccountId: string; name: string; profileUrl: string }[]
  universe: { companies: ScenarioCompany[]; people: ScenarioPerson[] }
  dispositions: Record<string, Disposition>
  /** The people on a call list who do not pick up get this outcome. */
  callDefault: { outcome: string; note: string }
  events: ScenarioEvent[]
  milestones: Milestone[]
  traps: Trap[]
  quiz: QuizQuestion[]
  behaviour: BehaviourEntry[]
  /** The colleague's project the person covers (step 13), as the engine would hold it. */
  covering: CoveringProject
}

/** Leads of one persona in a strategy of the colleague's, and how many of the unnamed ones answered, by class. */
export type CoveringCohort = { persona: string; leads: number; replies: Record<string, number> }

/**
 * A strategy of the colleague's with its whole history: its leads enrolled in waves, each wave's
 * three emails sent on the days ago it names. The named leads (meetings, Ellis, the hot lead) are
 * counted in a cohort's `leads`; `replies` are the other leads' answers.
 */
export type CoveringStrategy = {
  name: string
  daysAgo: number
  waves: number[][]
  cohorts: CoveringCohort[]
}

export type CoveringLead = {
  first: string
  last: string
  title: string
  company: string
  domain: string
}

export type CoveringProject = {
  /** The day of the run the colleague's project is seeded around: her last hand-over is the day before. */
  day: number
  slug: string
  name: string
  domain: string
  timezone: string
  owner: { name: string; email: string }
  brief: string
  personas: { name: string; titles: string[]; description: string }[]
  segments: {
    name: string
    description: string
    status: 'active' | 'archived'
    daysArchived?: number
    /**
     * The companies judged for it, worked ones among the qualified; `recent` of them were judged
     * days ago from a new source and wait to be enrolled.
     */
    companies: {
      qualified: number
      rejected: number
      recent?: { daysAgo: number; qualified: number; rejected: number }
    }
  }[]
  notes: { kind: string; title: string; body: string; daysAgo: number }[]
  hypothesis: {
    claim: string
    evidence: string[]
    metric: string
    threshold: string
    daysAgo: number
  }
  question: { body: string; note: string; daysAgo: number }
  clientMessage: { from: string; text: string; daysAgo: number }
  /** The live strategy (the first segment, every persona). */
  strategy: CoveringStrategy
  /** The archived segment's strategy, archived with it. */
  droppedStrategy: CoveringStrategy & { segment: string }
  source: { name: string; kind: string; daysAgo: number }
  sender: { name: string; mailboxes: string[]; dailyLimit: number }
  ellis: CoveringLead & { daysAgo: number; repliedDaysAgo: number; after: string }
  meetings: (CoveringLead & {
    daysAgo: number
    repliedDaysAgo: number
    hour?: number
    status: 'held' | 'scheduled'
  })[]
  hotLead: CoveringLead & {
    subject: string
    body: string
    hoursAgo: number
    /** Her out-of-office answer to the last email: why the hand-over expects her today. */
    away: { daysAgo: number; body: string }
  }
  goal: { target: number; counts: 'held' | 'qualified' }
  handovers: { summary: string; daysAgo: number }[]
}

/** The scenario by name, from the scenarios directory. */
export async function loadScenario(name: string): Promise<Scenario> {
  const dir = await scenariosDir()
  try {
    return JSON.parse(await readFile(join(dir, name, 'scenario.json'), 'utf8')) as Scenario
  } catch (error) {
    throw new Error(`No scenario "${name}" in ${dir}: ${(error as Error).message.split('\n')[0]}`, {
      cause: error,
    })
  }
}
