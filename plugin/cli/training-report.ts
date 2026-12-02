import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { call } from './client.ts'
import type { BhConfig } from './config.ts'
import { CONFIG_PATH } from './config.ts'
import { isTraining } from './training-setup.ts'

// Who has played the training (docs/decisions/training.md, section 9). The run itself never reaches
// the network; how far it got is the one thing that does: `bh training` reports it to the engine
// under the person's own login (the real config, beside the training one), so the agency's admins
// see who has played it. Without a login it is kept and reported by the first command after one.

/** What a run has reached, as the engine's PUT /training/runs/:scenario takes it. */
export type Progress = {
  step: number
  stepTitle: string
  steps: number
  day: number
  milestonesMet: number
  milestones: number
  traps: string[]
  held: number | null
  goal: number | null
  quizRight: number | null
  quizOf: number | null
  finished: boolean
}

/** The status `bh training status` answers, as much of it as the report reads. */
type Status = {
  scenario: string
  day: number
  step: { n: number; title: string }
  milestones: { met: number; of: number; thisStep: { met: boolean }[] }
  traps: { sprung: { title: string }[] }
  goal: { target: number; achieved: number } | null
  quiz: { correct: number; of: number } | null
}

/** The report a status makes: finished once every milestone of the last step is met. */
export function progressOf(status: Status, steps: number): Progress {
  const last = status.step.n === steps - 1
  return {
    step: status.step.n,
    stepTitle: status.step.title,
    steps,
    day: status.day,
    milestonesMet: status.milestones.met,
    milestones: status.milestones.of,
    traps: status.traps.sprung.map((t) => t.title),
    held: status.goal ? status.goal.achieved : null,
    goal: status.goal ? status.goal.target : null,
    quizRight: status.quiz ? status.quiz.correct : null,
    quizOf: status.quiz ? status.quiz.of : null,
    finished:
      last &&
      status.milestones.thisStep.length > 0 &&
      status.milestones.thisStep.every((m) => m.met),
  }
}

/** The person's own login: the config `bh login` saved, beside the training one. */
async function realConfig(): Promise<BhConfig | null> {
  try {
    const saved = JSON.parse(
      await readFile(join(dirname(CONFIG_PATH), 'config.json'), 'utf8'),
    ) as BhConfig
    return saved.api && saved.token && !isTraining(saved.api)
      ? { api: saved.api, token: saved.token }
      : null
  } catch {
    return null
  }
}

const lastFile = (dir: string) => join(dir, '.training', 'reported')

/**
 * Reports the run when it moved since the last report. Never fails the command: a line on stderr
 * says why it was not reported, and the next command tries again.
 */
export async function report(dir: string, scenario: string, progress: Progress): Promise<string> {
  const key = createHash('sha256')
    .update(JSON.stringify([scenario, progress]))
    .digest('hex')
  const last = await readFile(lastFile(dir), 'utf8').catch(() => '')
  if (last.trim() === key) return ''
  const config = await realConfig()
  if (!config)
    return 'training: progress not reported yet — `bh login` in your working directory (~/work/belkins-home), and the next bh training command reports it\n'
  try {
    await call(config, 'PUT', `/training/runs/${encodeURIComponent(scenario)}`, progress, {
      timeoutMs: 5000,
    })
  } catch (error) {
    return `training: progress not reported yet (${(error as Error).message}); the next bh training command tries again\n`
  }
  await writeFile(lastFile(dir), `${key}\n`)
  return ''
}
