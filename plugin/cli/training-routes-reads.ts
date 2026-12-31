import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { type Ctx, invalid, nowIso, projectOf, Refusal, type Route } from './training-http.ts'
import { skillsDirSync } from './training-setup.ts'
import type { Enrollment, Project, State } from './training-state.ts'
import {
  companyOf,
  currentMonth,
  goalProgress,
  hypothesisRow,
  live,
  noteRow,
  outcomes,
} from './training-view.ts'

// The reads a session starts from: `bh brief` with every section the engine's has
// (apps/engine/src/modules/brief/routes.ts), `bh sql` for the orientation recipes only, and
// `bh behaviour` from the entries the scenario carries (copied from docs/behaviour).

/** Leads that cannot move, as the stalled_enrollments view finds them. */
export function stalled(state: State, now: string, projectId: string): Enrollment[] {
  return state.enrollments.filter(
    (e) =>
      e.projectId === projectId &&
      ((e.stuck && (e.status === 'active' || e.status === 'scheduled')) ||
        (e.status === 'paused' && e.pausedUntil !== null && e.pausedUntil < now)),
  )
}

const STUCK_REASON: Record<string, string> = {
  mailbox_disconnected:
    'its mailbox is disconnected: the email waits until it is back, or the lead is moved to another (bh strategy repick-mailboxes)',
  no_copy: 'the step has no copy',
  bounced: 'its address bounced: the step waits for a replacement address',
  linkedin_not_configured: 'its sender has no LinkedIn account',
}

function brief(ctx: Ctx) {
  const p = projectOf(ctx)
  const { state, sc } = ctx
  const now = nowIso(ctx)
  const notes = (kinds: string[]) =>
    state.notes
      .filter((n) => n.projectId === p.id && kinds.includes(n.kind) && !n.supersededBy)
      .reverse()
      .map(noteRow)
  const month = currentMonth(state, sc)
  const untriaged = state.messages
    .filter(
      (m) =>
        m.projectId === p.id &&
        m.direction === 'in' &&
        ['reply', 'auto_reply', 'bounce'].includes(m.kind) &&
        !m.triaged,
    )
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
  const today = now.slice(0, 10)
  const followUpsDue = new Set(
    state.messages
      .filter(
        (m) =>
          m.projectId === p.id &&
          m.classification === 'not_now' &&
          m.followUpOn &&
          m.followUpOn <= today,
      )
      .map((m) => state.threads.find((t) => t.id === m.threadId)?.contactId)
      .filter((c) => c && !state.enrollments.some((e) => e.contactId === c && live(e))),
  ).size
  const leadIds = new Set(state.enrollments.filter((e) => e.projectId === p.id).map((e) => e.id))
  return {
    project: {
      slug: p.slug,
      name: p.name,
      clientName: p.clientName ?? p.name,
      status: p.status,
      timezone: p.timezone,
      brief: p.brief,
    },
    goal: goalProgress(state, sc, p.id, month),
    goalsAhead: state.goals
      .filter((g) => g.projectId === p.id && g.month > month)
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((g) => ({ month: g.month, target: g.target, counts: g.counts, scheduled: 0 })),
    rules: {
      exclusions: state.exclusions
        .filter((x) => x.projectId === p.id)
        .map((x) => ({ kind: x.kind, value: x.value, note: x.note })),
      notes: notes(['rule']),
    },
    decisions: notes(['decision']),
    todos: notes(['todo']),
    insights: notes(['insight', 'client_feedback']),
    openQuestions: state.questions
      .filter((q) => q.projectId === p.id && (q.status === 'open' || q.status === 'asked'))
      .map((q) => ({ id: q.id, question: q.body, status: q.status, askedAt: q.askedAt })),
    clientMessages: state.clientMessages
      .filter((m) => m.projectId === p.id && !m.handledAs)
      .map((m) => ({
        id: m.id,
        author: m.from,
        text: m.text,
        postedAt: m.createdAt,
        unknownAuthor: false,
        link: `https://slack.com/archives/C0TRAINING/p${m.id.replace(/-/g, '').slice(0, 16)}`,
      })),
    openHypotheses: state.hypotheses
      .filter((h) => h.projectId === p.id && (h.status === 'proposed' || h.status === 'testing'))
      .sort((a, b) =>
        a.status === b.status
          ? a.createdAt.localeCompare(b.createdAt)
          : a.status === 'testing'
            ? -1
            : 1,
      )
      .map((h) => hypothesisRow(state, sc, h)),
    openTasks: state.tasks
      .filter((t) => t.projectId === p.id && t.status === 'open')
      .sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9'))
      .map((t) => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
        dueAt: t.due,
        assignee: t.assignee ?? state.person.email,
      })),
    queues: {
      untriaged: untriaged.length,
      oldestUntriagedAt: untriaged[0]?.sentAt ?? null,
      draftsToApprove: state.replies.filter((r) => r.projectId === p.id && r.status === 'draft')
        .length,
      positiveToChase: 0,
      followUpsDue,
      meetingsToSettle: state.meetings.filter(
        (m) =>
          m.projectId === p.id &&
          m.status === 'scheduled' &&
          Date.parse(m.at) + m.minutes * 60_000 < Date.parse(now),
      ).length,
      stalled: stalled(state, now, p.id).length,
      emailsBehindInvites: 0,
      needsCopy: state.copies.filter(
        (c) =>
          leadIds.has(c.enrollmentId) &&
          c.status === 'needs_copy' &&
          live(state.enrollments.find((e) => e.id === c.enrollmentId)!),
      ).length,
      activeLeads: state.enrollments.filter((e) => e.projectId === p.id && e.status === 'active')
        .length,
    },
    channels: [
      ...state.mailboxes
        .filter((m) => m.projectId === p.id && m.status !== 'archived')
        .map((m) => ({
          kind: 'mailbox',
          name: m.address,
          status: m.status,
          problem: m.status === 'disconnected' ? (m.disconnectedReason ?? 'disconnected') : null,
        })),
      ...state.linkedinAccounts
        .filter((a) => a.projectId === p.id && a.status !== 'archived')
        .map((a) => ({ kind: 'linkedin', name: a.profileUrl, status: a.status, problem: null })),
    ],
    // The training's LinkedIn accounts keep up with their invitations: no queue runs past today.
    linkedinQueues: [],
    lastSessions: state.handovers
      .filter((h) => h.projectId === p.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 5)
      .map((h) => ({ at: h.createdAt, via: 'session', by: h.byName, summary: h.summary })),
    // The training run pays no provider, so nothing paid for goes unused.
    apolloPaid: [],
  }
}

// --- bh sql: the recipes of project-orientation's references/sql-recipes.md, and nothing else.

const RECIPES_FILE = ['project-orientation', 'references', 'sql-recipes.md']

/** A query as compared: one line, single spaces, no trailing semicolon, the project id as @project. */
const normal = (q: string, projectId?: string) =>
  (projectId ? q.split(`'${projectId}'`).join('@project') : q)
    .replace(/\s+/g, ' ')
    .replace(/\s*;\s*$/, '')
    .trim()
    .toLowerCase()

/** The recipes as the skill writes them, read from the plugin beside the scenarios. */
export function recipes(): string[] {
  const text = readFileSync(join(skillsDirSync(), ...RECIPES_FILE), 'utf8')
  return [...text.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]!.trim())
}

const pgInterval = (ms: number) => {
  const out: Record<string, number> = {}
  const days = Math.floor(ms / 86_400_000)
  const hours = Math.floor((ms % 86_400_000) / 3_600_000)
  const minutes = Math.floor((ms % 3_600_000) / 60_000)
  if (days) out.days = days
  if (hours) out.hours = hours
  if (minutes) out.minutes = minutes
  return out
}

function recipeRows(ctx: Ctx, p: Project, query: string): Record<string, unknown>[] | null {
  const { state } = ctx
  const now = nowIso(ctx)
  const from = /\bfrom (\w+)/.exec(query)?.[1]
  switch (from) {
    case 'inbox_queue':
      return state.messages
        .filter(
          (m) =>
            m.projectId === p.id &&
            m.direction === 'in' &&
            ['reply', 'auto_reply', 'bounce'].includes(m.kind) &&
            !m.triaged,
        )
        .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
        .map((m) => {
          const t = state.threads.find((x) => x.id === m.threadId)!
          const c = state.contacts.find((x) => x.id === t.contactId)
          const co = companyOf(state, c)
          const e = state.enrollments.find((x) => x.id === t.enrollmentId)
          return {
            thread_message_id: m.id,
            thread_id: m.threadId,
            kind: m.kind,
            waiting: pgInterval(Date.parse(now) - Date.parse(m.sentAt)),
            first_name: c?.first ?? null,
            last_name: c?.last ?? null,
            title: c?.title ?? null,
            company: co?.name ?? null,
            domain: co?.domain ?? null,
            strategy_id: e?.strategyId ?? null,
            replied_to_angle: null,
            body: m.body.slice(0, 300),
          }
        })
    case 'stalled_enrollments':
      return stalled(state, now, p.id).map((e) => {
        const c = state.contacts.find((x) => x.id === e.contactId)
        return {
          enrollment_id: e.id,
          strategy_id: e.strategyId,
          contact_id: e.contactId,
          status: e.status,
          current_step: e.sent.length + 1,
          stuck_reason: e.stuck ? (STUCK_REASON[e.stuck] ?? e.stuck) : null,
          stuck_since: e.stuck ? now : null,
          paused_until: e.pausedUntil,
          pause_reason: e.status === 'paused' ? 'out_of_office' : null,
          stuck_code: e.stuck === 'bounced' ? 'other' : e.stuck,
          stuck_step: e.stuck ? e.sent.length + 1 : null,
          email: c?.email ?? null,
          first_name: c?.first ?? null,
          domain: companyOf(state, c)?.domain ?? null,
        }
      })
    case 'goal_progress':
      return state.goals
        .filter((g) => g.projectId === p.id)
        .sort((a, b) => b.month.localeCompare(a.month))
        .slice(0, 3)
        .map((g) => {
          const progress = goalProgress(state, ctx.sc, p.id, g.month)!
          return {
            month: progress.month,
            meetings_target: g.target,
            counts: g.counts,
            achieved: progress.achieved,
            scheduled: progress.scheduled,
          }
        })
    case 'strategy_segment_usage':
      return state.strategies
        .filter((s) => s.projectId === p.id)
        .flatMap((s) =>
          ((s.data.segments as string[]) ?? []).map((sid) => {
            const leads = state.enrollments.filter(
              (e) => e.strategyId === s.id && e.segmentId === sid,
            )
            const qualified = state.verdicts.filter(
              (v) => v.segmentId === sid && v.verdict === 'qualified',
            ).length
            const contacts = new Set(leads.map((e) => e.contactId))
            const worked = new Set(
              state.contacts.filter((c) => contacts.has(c.id)).map((c) => c.companyId),
            ).size
            const t = outcomes(state, leads)
            const segment = state.segments.find((g) => g.id === sid)
            const good = state.meetings.filter(
              (m) =>
                contacts.has(m.contactId ?? '') &&
                m.status === 'held' &&
                ['qualified', 'opportunity', 'won'].includes(m.outcome ?? ''),
            ).length
            return {
              strategy: s.name,
              segment: segment?.name ?? '',
              status: segment?.status ?? 'active',
              qualified_companies: String(qualified),
              companies_worked: String(worked),
              companies_left: String(Math.max(0, qualified - worked)),
              enrolled: String(leads.length),
              replied: String(t.replied),
              positive: String(t.positive),
              meetings: String(t.meetings),
              good_meetings: String(good),
              spend_usd: '0',
            }
          }),
        )
    case 'segment_usage':
      return state.segments
        .filter((s) => s.projectId === p.id)
        .map((s) => {
          const verdicts = state.verdicts.filter((v) => v.segmentId === s.id)
          const q = verdicts.filter((v) => v.verdict === 'qualified').length
          return {
            name: s.name,
            status: s.status,
            estimated_companies: (s.data.estimatedCompanies as number) ?? null,
            companies_found: String(verdicts.length),
            qualified: String(q),
            disqualified: String(verdicts.length - q),
            not_yet_judged: '0',
            waiting_on_client: '0',
            qualified_pct: verdicts.length ? ((100 * q) / verdicts.length).toFixed(1) : null,
            active_sources: String(
              state.sources.filter(
                (x) => x.data.segmentId === s.id && (x.data.status ?? 'active') === 'active',
              ).length,
            ),
            searches: '0',
            last_search_at: null,
          }
        })
    case 'source_usage':
      return state.sources
        .filter((s) => s.projectId === p.id)
        .map((s) => ({
          segment: state.segments.find((g) => g.id === s.data.segmentId)?.name ?? '',
          kind: s.kind,
          name: s.name,
          status: (s.data.status as string) ?? 'active',
          estimated_companies: (s.data.estimatedCompanies as number) ?? null,
          companies_found: '0',
          qualified: '0',
          disqualified: '0',
          searches: '0',
          search_cost_usd: '0',
          last_search_at: null,
        }))
    case 'events': {
      const handovers = state.handovers
        .filter((h) => h.projectId === p.id)
        .map((h) => ({
          at: h.createdAt,
          type: 'agent.session',
          actor_via: 'session',
          summary: h.summary,
          data: {},
        }))
      const rest = query.includes("type = 'agent.session'")
        ? []
        : state.happenings.slice(-40).map((h) => ({
            at: new Date(
              Date.parse(`${ctx.sc.start}T15:00:00Z`) + (h.day - 1) * 86_400_000,
            ).toISOString(),
            type: 'training.tick',
            actor_via: 'engine',
            summary: h.text,
            data: {},
          }))
      return [...handovers, ...rest].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50)
    }
    case 'provider_calls': {
      const calls = state.providerCalls.filter((c) => c.projectId === p.id)
      if (/group by provider/.test(query)) {
        const by = new Map<string, { calls: number; usd: number }>()
        for (const c of calls) {
          const row = by.get(c.provider) ?? { calls: 0, usd: 0 }
          row.calls++
          row.usd += c.costUsd
          by.set(c.provider, row)
        }
        return [...by.entries()]
          .sort((a, b) => b[1].usd - a[1].usd)
          .map(([provider, r]) => ({ provider, calls: String(r.calls), usd: r.usd.toFixed(6) }))
      }
      const fragment = /like '%(.*?)%'/.exec(query)?.[1] ?? ''
      return calls
        .filter((c) => c.endpoint.toLowerCase().includes(fragment))
        .reverse()
        .map((c) => ({
          at: c.createdAt,
          provider: c.provider,
          endpoint: c.endpoint,
          params: c.params,
          results: c.results,
          cost_usd: c.costUsd.toFixed(6),
        }))
    }
    case 'searches':
      return []
    default:
      return null
  }
}

function sql(ctx: Ctx) {
  const raw = typeof ctx.body.query === 'string' ? ctx.body.query : ''
  if (!raw.trim()) throw invalid('query: Too small: expected string to have >=1 characters')
  const slug = ctx.named ?? ctx.state.projects.find((p) => raw.includes(`'${p.id}'`))?.slug
  const p = ctx.state.projects.find((x) => x.slug === slug)
  const known = recipes()
  const q = normal(raw, p?.id)
  const matches = known.some((r) => {
    const recipe = normal(r)
    if (recipe === q) return true
    // Two recipes are filled in by the reader: the hand-overs filter, and a request's fragment.
    if (recipe.includes("like '%<fragment>%'")) {
      const [head, tail] = recipe.split("'%<fragment>%'") as [string, string]
      return q.startsWith(head) && q.endsWith(tail)
    }
    return q === recipe.replace(' order by at desc', " and type = 'agent.session' order by at desc")
  })
  if (!matches || !p)
    throw new Refusal(
      400,
      'not_in_training',
      'training: bh sql answers only the recipes',
      `The recipes of the project-orientation skill (references/sql-recipes.md), as written there: ${known
        .map((r) => /\bfrom (\w+)/.exec(r)?.[1])
        .filter((v, i, all) => v && all.indexOf(v) === i)
        .join(', ')}`,
    )
  const rows = recipeRows(ctx, p, q) ?? []
  ctx.state.sqlRuns.push(/\bfrom (\w+)/.exec(q)?.[1] ?? 'sql')
  const limit = typeof ctx.body.limit === 'number' ? ctx.body.limit : 200
  return { rows: rows.slice(0, limit), truncated: rows.length > limit }
}

// --- bh behaviour: the scenario's entries, verbatim from docs/behaviour.

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

function topics(ctx: Ctx) {
  const by = new Map<
    string,
    { topic: string; title: string; summary: string; entries: typeof ctx.sc.behaviour }
  >()
  for (const e of ctx.sc.behaviour) {
    const t = by.get(e.topic) ?? {
      topic: e.topic,
      title: e.topicTitle,
      summary: e.topicSummary,
      entries: [],
    }
    t.entries.push(e)
    by.set(e.topic, t)
  }
  return [...by.values()]
}

const entryOf = (e: Ctx['sc']['behaviour'][number]) => ({
  id: slug(e.title),
  title: e.title,
  body: e.body,
  code: [],
  tests: [],
})

export const readRoutes: Route[] = [
  ['GET', '/projects/:slug/brief', brief],
  ['POST', '/sql', sql],
  [
    'GET',
    '/schema',
    () => {
      throw new Refusal(
        404,
        'not_in_training',
        'training: bh schema is not in training',
        'bh sql answers only the recipes of the project-orientation skill',
      )
    },
  ],
  [
    'GET',
    '/behaviour',
    (ctx) => {
      const search = ctx.query.get('search')
      if (search !== null) {
        const words = search.toLowerCase().split(/\s+/).filter(Boolean)
        if (!words.length)
          throw invalid('search: Too small: expected string to have >=1 characters')
        ctx.state.behaviourReads.push(`search:${search}`)
        const hits = ctx.sc.behaviour
          .filter((e) =>
            words.every((w) =>
              `${e.topic} ${e.topicTitle} ${e.title} ${e.body}`.toLowerCase().includes(w),
            ),
          )
          .map((e) => ({ ...entryOf(e), topic: e.topic, topicTitle: e.topicTitle }))
        for (const h of hits) ctx.state.behaviourReads.push(`${h.topic}/${h.title}`)
        return { search, hits }
      }
      return topics(ctx).map((t) => ({
        topic: t.topic,
        title: t.title,
        summary: t.summary,
        entries: t.entries.map((e) => e.title),
      }))
    },
  ],
  [
    'GET',
    '/behaviour/:topic',
    (ctx) => {
      const t = topics(ctx).find((x) => x.topic === ctx.params.topic)
      if (!t)
        throw new Refusal(
          404,
          'unknown_topic',
          `No behaviour topic called ${ctx.params.topic}: training holds no entry for it`,
          `One of: ${topics(ctx)
            .map((x) => x.topic)
            .join(', ')}; or bh behaviour --search <words>`,
        )
      for (const e of t.entries) ctx.state.behaviourReads.push(`${e.topic}/${e.title}`)
      return {
        topic: t.topic,
        title: t.title,
        summary: t.summary,
        entries: t.entries.map(entryOf),
      }
    },
  ],
]
