import type { BhConfig } from './config.ts'
import { answerStatus, type Ctx, Refusal, type Route } from './training-http.ts'
import { inboxRoutes } from './training-routes-inbox.ts'
import { projectRoutes } from './training-routes-project.ts'
import { readRoutes } from './training-routes-reads.ts'
import { sendingRoutes } from './training-routes-sending.ts'
import { sourcingRoutes } from './training-routes-sourcing.ts'
import { strategyRoutes } from './training-routes-strategy.ts'
import { loadScenario, type Scenario } from './training-scenario.ts'
import { stateFile } from './training-setup.ts'
import { loadState, saveState, type State } from './training-state.ts'
import { checkMilestones, checkTraps } from './training-world.ts'

// The engine, in-process (docs/decisions/training.md, sections 1 and 6): client.ts hands every
// request of a training run here instead of to fetch, and gets back a Response as the engine would
// write it — the same paths, the same answer shapes, the same refusals. Only this file and cli.ts
// (bh training) are imported from outside the training-*.ts files.

const ROUTES: { method: string; pattern: RegExp; names: string[]; answer: Route[2] }[] = [
  ...projectRoutes,
  ...readRoutes,
  ...sendingRoutes,
  ...sourcingRoutes,
  ...strategyRoutes,
  ...inboxRoutes,
].map(([method, path, answer]) => {
  const names: string[] = []
  const pattern = new RegExp(
    `^${path.replace(/:([a-zA-Z]+)/g, (_m, name: string) => {
      names.push(name)
      return '([^/]+)'
    })}$`,
  )
  return { method, pattern, names, answer }
})

/** The bh command a request came from, as the person typed it: what `not_in_training` names. */
function commandOf(): string {
  const words = process.argv.slice(2).filter((w) => !w.startsWith('-'))
  return words.length ? `bh ${words.slice(0, 2).join(' ')}` : 'this command'
}

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** A run's scenario and state, as a training config names them. */
export async function openRun(
  config: BhConfig,
): Promise<{ sc: Scenario; state: State; file: string }> {
  const training = config.training
  if (!training)
    throw new Refusal(
      409,
      'no_training',
      'This config names no training run',
      'bh training start --name <your name>',
    )
  const file = stateFile(training.dir)
  const state = await loadState(file)
  if (!state)
    throw new Refusal(
      409,
      'no_training',
      `No training state in ${training.dir}`,
      'bh training start --name <your name>, or bh training reset',
    )
  return { sc: await loadScenario(state.scenario), state, file }
}

/** One request, answered from the run's state: a Response, as fetch would have given. */
export async function trainingResponse(
  config: BhConfig,
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Response> {
  let run: Awaited<ReturnType<typeof openRun>>
  try {
    run = await openRun(config)
  } catch (error) {
    if (error instanceof Refusal) return refusal(error)
    throw error
  }
  const [bare, search = ''] = path.split('?', 2) as [string, string?]
  for (const route of ROUTES) {
    if (route.method !== method) continue
    const match = route.pattern.exec(bare)
    if (!match) continue
    const params: Record<string, string> = {}
    route.names.forEach((name, i) => {
      params[name] = decodeURIComponent(match[i + 1]!)
    })
    const ctx: Ctx = {
      state: run.state,
      sc: run.sc,
      method,
      path: bare,
      query: new URLSearchParams(search),
      body: (body ?? {}) as Ctx['body'],
      params,
      named: headers['x-bh-project'],
    }
    const before = JSON.stringify(run.state)
    try {
      const answer = await route.answer(ctx)
      checkTraps(run.state, run.sc)
      checkMilestones(run.state, run.sc)
      if (JSON.stringify(run.state) !== before) await saveState(run.file, run.state)
      return json(method === 'POST' && answerStatus(answer) === 201 ? 201 : 200, answer)
    } catch (error) {
      if (error instanceof Refusal) return refusal(error)
      throw error
    }
  }
  return refusal(
    new Refusal(
      404,
      'not_in_training',
      `training: ${commandOf()} is not in training (${method} ${bare})`,
      'Training answers the commands its steps use; bh training status says where you are',
    ),
  )
}

function refusal(error: Refusal): Response {
  return json(error.status, {
    error: {
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
      ...(error.details !== undefined ? { details: error.details } : {}),
    },
  })
}
