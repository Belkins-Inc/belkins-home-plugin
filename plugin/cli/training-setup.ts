import { existsSync } from 'node:fs'
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONFIG_PATH } from './config.ts'

// Where a training run lives (docs/decisions/training.md, sections 2 and 7): the scenarios beside bh
// (the published tree's plugin/training, or plugin/training in the platform's repository), the
// training directory made from the workspace template, and the config whose `api` is `training:`.

/** The value of a config's `api` that answers every request from the mock instead of the engine. */
export const TRAINING_API = 'training:'

/** What the training config adds to a config: where the run's directory is and which scenario it plays. */
export type TrainingConfig = { dir: string; scenario: string }

export const isTraining = (api: string | undefined) => api?.startsWith(TRAINING_API) ?? false

/** The training config: beside the real one, so a session in the training directory never reads the real token. */
export const trainingConfigPath = () => join(dirname(CONFIG_PATH), 'training.json')

const here = fileURLToPath(new URL('.', import.meta.url))

/** The directory holding the scenarios: BH_TRAINING_DIR, the published tree's, or the repository's. */
export function scenariosDirSync(): string {
  if (process.env.BH_TRAINING_DIR) return resolve(process.env.BH_TRAINING_DIR)
  for (const dir of [
    join(here, '..', 'training'),
    join(here, '..', '..', '..', 'plugin', 'training'),
  ])
    if (existsSync(dir)) return dir
  throw new Error('No training scenarios beside bh (plugin/training); BH_TRAINING_DIR names them')
}

export const scenariosDir = async () => scenariosDirSync()

/** The plugin's skills directory beside the scenarios: the SQL recipes are read from there. */
export const skillsDirSync = () => join(scenariosDirSync(), '..', 'skills')

/** The workspace template: the published tree's workspace/, or the repository's distribution/workspace. */
async function templateDir(): Promise<string> {
  for (const dir of [
    join(here, '..', '..', 'workspace'),
    join(here, '..', '..', '..', 'distribution', 'workspace'),
  ])
    if (await exists(join(dir, 'CLAUDE.md'))) return dir
  throw new Error('No workspace template beside bh (workspace/ or distribution/workspace)')
}

/** The paragraph the training directory's CLAUDE.md adds to the workspace's. */
export const TRAINING_PARAGRAPH = `
## Training

This directory is a training run on fictional clients. \`bh\` here answers from a local mock of the
engine, never production: nothing is sent, bought or spent, and every command says so on stderr
(\`training: <scenario>, day <n>\`). Start every session that is not a covering one with the
\`training\` skill (\`/belkins-home:training\`).

- Work it as a real project, and report as on one. Anything about the training itself (the mock, a
  fictional name, how a real project would differ) goes in one separate line that starts with
  "🎓 Training:", never mixed into the report of the work.
- Every site, domain and address in this world ends in \`.example\`: the client's, the lookalike
  domains the registrar sells, the leads'. Look for names under \`.example\`, never \`.com\`.
- Everything the client gave is in \`clients/<client>/materials/\`; what is not there or in \`bh\`,
  ask the client through \`bh\`. There is no web to read: the providers \`bh call\` lists are all.
- A booking page (Calendly and the like) cannot be opened here. Where a real project would offer a
  lead times read off the page, offer the days that keep the project's rules and say the exact times
  follow; leads who book on a page themselves send a booking notice to record.
- Where the mock cannot do something or answers wrong, say so in a "🎓 Training:" line and carry on;
  \`bh issue report\` here goes into the mock and reaches nobody.
- The game keeps its state in \`.training/\`; never read it — read the project through \`bh\`, as a
  real one.
`

/**
 * The training directory: the workspace template, its settings pointing bh at the training config
 * and denying reads of the game's state, the paragraph above, and the scenario's materials under
 * clients/<client>/materials. Files the person made there are kept on a second run; the training
 * paragraph is rewritten, so a reset brings the current one.
 */
export async function makeTrainingDir(target: string, scenario: string, client: string) {
  const template = await templateDir()
  await mkdir(target, { recursive: true })
  if (!(await exists(join(target, 'CLAUDE.md')))) await cp(template, target, { recursive: true })
  // The training paragraph is the last section: a reset puts this version of it in place.
  const text = await readFile(join(target, 'CLAUDE.md'), 'utf8')
  const cut = text.indexOf('\n## Training\n')
  const before = cut < 0 ? text : text.slice(0, cut)
  await writeFile(join(target, 'CLAUDE.md'), `${before.trimEnd()}\n${TRAINING_PARAGRAPH}`)
  const settingsFile = join(target, '.claude', 'settings.json')
  const settings = JSON.parse(await readFile(settingsFile, 'utf8')) as {
    env?: Record<string, string>
    permissions?: { allow?: string[]; deny?: string[] }
  }
  settings.env = { ...settings.env, BH_CONFIG: trainingConfigPath() }
  const deny = new Set(settings.permissions?.deny ?? [])
  deny.add('Read(.training/**)')
  settings.permissions = { ...settings.permissions, deny: [...deny] }
  await writeFile(settingsFile, `${JSON.stringify(settings, null, 2)}\n`)

  const materials = join(await scenariosDir(), scenario, 'materials')
  const into = join(target, 'clients', client, 'materials')
  await mkdir(into, { recursive: true })
  const copied: string[] = []
  if (await exists(materials))
    for (const name of (await readdir(materials)).filter((n) => !n.startsWith('.'))) {
      await cp(join(materials, name), join(into, name), { recursive: true })
      copied.push(name)
    }
  await mkdir(join(target, '.training'), { recursive: true })
  return { settings: settingsFile, materials: into, copied }
}

/** The training config, written beside the real one: the mock's address, never a real token. */
export async function writeTrainingConfig(training: TrainingConfig) {
  const file = trainingConfigPath()
  await mkdir(dirname(file), { recursive: true })
  await writeFile(
    file,
    `${JSON.stringify({ api: TRAINING_API, token: 'training', training }, null, 2)}\n`,
    { mode: 0o600 },
  )
  return file
}

/** The default training directory: ~/work/bh-training. */
export const defaultTrainingDir = () => join(homedir(), 'work', 'bh-training')

export const stateFile = (dir: string) => join(dir, '.training', 'state.json')

export async function removeState(dir: string) {
  await rm(stateFile(dir), { force: true })
}

export async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  )
}
