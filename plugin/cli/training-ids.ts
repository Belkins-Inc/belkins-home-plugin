import { createHash } from 'node:crypto'

// Ids and times in the mock: deterministic, so the same scenario and the same actions give the same
// state (docs/decisions/training.md, section 1), and shaped as the engine's (UUIDs, ISO times).

/** The n-th id of a run: a UUID made from the scenario and a counter, the same on every replay. */
export function idOf(scenario: string, n: number): string {
  const hex = createHash('sha256').update(`${scenario}:${n}`).digest('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

const DAY_MS = 86_400_000

/** The date of a day of the run: day 1 is the scenario's start date. */
export function dateOf(start: string, day: number): Date {
  return new Date(Date.parse(`${start}T00:00:00Z`) + (day - 1) * DAY_MS)
}

/** The ISO time of a day of the run at an hour (UTC): what the engine would stamp. */
export function isoAt(start: string, day: number, hour = 15, minute = 0): string {
  return new Date(dateOf(start, day).getTime() + (hour * 60 + minute) * 60_000).toISOString()
}

/** The day of the run an ISO time falls on. */
export function dayOfIso(start: string, iso: string): number {
  return Math.floor((Date.parse(iso) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1
}

/** Whether a day of the run is a working day (Monday to Friday). */
export function workingDay(start: string, day: number): boolean {
  const weekday = dateOf(start, day).getUTCDay()
  return weekday !== 0 && weekday !== 6
}

/** The next working day after a day. */
export function nextWorkingDay(start: string, day: number): number {
  let next = day + 1
  while (!workingDay(start, next)) next++
  return next
}

/** YYYY-MM of a day of the run. */
export const monthOf = (start: string, day: number) => dateOf(start, day).toISOString().slice(0, 7)

/** YYYY-MM-DD of a day of the run. */
export const ymdOf = (start: string, day: number) => dateOf(start, day).toISOString().slice(0, 10)
