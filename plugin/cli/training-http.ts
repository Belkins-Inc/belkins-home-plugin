import { now, newId, type Project, type State } from './training-state.ts'
import type { Scenario } from './training-scenario.ts'

// What every route of the mock stands on: the request as a handler sees it, and the engine's
// refusal in its own shape ({error: {code, message, hint}}, platform/http/errors.ts).

export class Refusal extends Error {
  readonly status: number
  readonly code: string
  readonly hint: string | undefined
  readonly details: unknown
  constructor(status: number, code: string, message: string, hint?: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.hint = hint
    this.details = details
  }
}

export const refuse = (status: number, code: string, message: string, hint?: string) =>
  new Refusal(status, code, message, hint)

export const notFound = (what: string) => new Refusal(404, 'not_found', `${what} does not exist`)

export const invalid = (message: string, hint?: string) =>
  new Refusal(400, 'invalid_request', message, hint)

export const conflict = (message: string, hint?: string) =>
  new Refusal(409, 'conflict', message, hint)

export type Body = Record<string, unknown>

export type Ctx = {
  state: State
  sc: Scenario
  method: string
  path: string
  query: URLSearchParams
  body: Body
  /** The route's :params, by name. */
  params: Record<string, string>
  /** The project the command named (x-bh-project), if any. */
  named: string | undefined
}

/** A route of the mock: method, path with :params, and what it answers (or a Refusal it throws). */
export type Route = [method: string, path: string, answer: (ctx: Ctx) => unknown]

/** The project a :slug names; 404 as the engine says it. */
export function projectOf(ctx: Ctx, slug = ctx.params.slug): Project {
  const found = ctx.state.projects.find((p) => p.slug === slug || p.id === slug)
  if (!found) throw new Refusal(404, 'not_found', `Project "${slug}" does not exist`)
  return found
}

/** The project a row belongs to, held to the one the command named (#1153). */
export function ownRow<T extends { projectId: string }>(
  ctx: Ctx,
  row: T | undefined,
  what: string,
): T {
  if (!row) throw notFound(what)
  if (ctx.named) {
    const project = ctx.state.projects.find((p) => p.id === row.projectId)
    if (project && project.slug !== ctx.named)
      throw new Refusal(
        403,
        'other_project',
        `That ${what.toLowerCase()} is of project ${project.slug}, not ${ctx.named}`,
        `Name the project it is of: --project ${project.slug}`,
      )
  }
  return row
}

export const nowIso = (ctx: Ctx, minute = 0) => now(ctx.state, ctx.sc, minute)
export const id = (ctx: Ctx) => newId(ctx.state)

/** A body string, trimmed, or undefined. */
export function str(body: Body, key: string): string | undefined {
  const value = body[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** A required body string: zod's refusal when it is missing. */
export function need(body: Body, key: string): string {
  const value = str(body, key)
  if (value === undefined)
    throw invalid(
      `${key}: Invalid input: expected string, received ${body[key] === undefined ? 'undefined' : typeof body[key]}`,
    )
  return value
}

export function num(body: Body, key: string): number | undefined {
  const value = body[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export const lower = (value: string | null | undefined) => (value ?? '').trim().toLowerCase()

/** A person's name from an address: "maria.lopez@x" → "Maria Lopez". */
export function nameOfAddress(address: string): string {
  return address
    .split('@')[0]!
    .split(/[._-]/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ')
}

const CREATED = Symbol.for('training.created')
/** An answer the engine sends with 201 (a calendar added). */
export const created = <T extends object>(answer: T): T =>
  Object.defineProperty(answer, CREATED, { value: true, enumerable: false })
export const answerStatus = (answer: unknown) =>
  answer && typeof answer === 'object' && (answer as Record<symbol, unknown>)[CREATED] ? 201 : 200
