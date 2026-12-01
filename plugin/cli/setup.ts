import { execFileSync } from 'node:child_process'
import { access, appendFile, cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BhError } from './client.ts'

/**
 * What `bh setup` does once the plugin is installed: the working directory from the template, and
 * `bh` on the PATH of the person's own terminal (Claude Code already puts the plugin's bin/ on its
 * shell's). It runs as `node <plugin>/cli/cli.ts setup`, so the agent that sets a teammate up never
 * has to download and run a script — which its permission check refuses. Each part checks first,
 * so a second run changes nothing — except that a directory made from an older template gets what
 * the template's settings now say about the plugin.
 */
export async function setup(dir?: string) {
  const { bin, workspace: template } = await layout()
  const target = resolve(dir ?? join(homedir(), 'work', 'belkins-home'))
  let workspace: 'created' | 'kept'
  if (await exists(join(target, 'CLAUDE.md'))) workspace = 'kept'
  else {
    await mkdir(target, { recursive: true })
    await cp(template, target, { recursive: true })
    workspace = 'created'
  }
  const settings = await pluginSettings(template, join(target, '.claude', 'settings.json'))
  // The person's own settings too: a session started anywhere else (a checkout, a client's folder)
  // reads only those, and without them the plugin stayed weeks behind what was published.
  const userSettings = await pluginSettings(template, join(claudeDir(), 'settings.json'))
  const path = process.platform === 'win32' ? windowsPath(bin) : await posixPath(bin)
  return { workspace: target, [workspace]: true, settings, userSettings, path, next: 'bh login' }
}

/** The settings keys the template owns: the marketplace, auto-updated, and the plugin in it. */
const PLUGIN_KEYS = ['extraKnownMarketplaces', 'enabledPlugins'] as const

/** Where Claude Code keeps the person's own settings and plugins. */
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')

/**
 * The template's plugin entries written into a settings file — the working directory's
 * .claude/settings.json and the person's own ~/.claude/settings.json — so Claude Code started
 * anywhere keeps the plugin current by itself. Everything else in the file — permissions a person
 * added — is left as it is.
 */
async function pluginSettings(template: string, file: string): Promise<'updated' | 'kept'> {
  const wanted = JSON.parse(await readFile(join(template, '.claude', 'settings.json'), 'utf8'))
  const text = await readFile(file, 'utf8').catch(() => '{}')
  const current = JSON.parse(text) as Record<string, Record<string, unknown> | undefined>
  for (const key of PLUGIN_KEYS) current[key] = { ...current[key], ...wanted[key] }
  const next = `${JSON.stringify(current, null, 2)}\n`
  if (next === text) return 'kept'
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, next)
  return 'updated'
}

/** Where bin/ and the workspace template are: the published plugin, or the platform repository. */
async function layout() {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const candidates = [
    { bin: join(here, '..', 'bin'), workspace: join(here, '..', '..', 'workspace') },
    {
      bin: join(here, '..', '..', '..', 'plugin', 'bin'),
      workspace: join(here, '..', '..', '..', 'distribution', 'workspace'),
    },
  ]
  for (const found of candidates)
    if ((await exists(join(found.bin, 'bh'))) && (await exists(found.workspace))) return found
  throw new BhError('bh setup: no plugin around this CLI', {
    hint: 'Install the plugin first: claude plugin install belkins-home@belkins-home',
  })
}

/** A link in ~/.local/bin, and that directory on the PATH of the login shell's rc file. */
async function posixPath(bin: string) {
  const dir = join(homedir(), '.local', 'bin')
  const link = join(dir, 'bh')
  await mkdir(dir, { recursive: true })
  await rm(link, { force: true })
  await symlink(join(bin, 'bh'), link)
  const rc = join(homedir(), basename(process.env.SHELL ?? '') === 'zsh' ? '.zshrc' : '.bashrc')
  const line = 'export PATH="$HOME/.local/bin:$PATH"'
  const text = await readFile(rc, 'utf8').catch(() => '')
  if (!text.includes(line)) await appendFile(rc, `\n${line}\n`)
  return { link, rc, newTerminal: !(process.env.PATH ?? '').split(':').includes(dir) }
}

/** The plugin's bin/ (with bh.cmd) on the user's PATH, which every new terminal reads. */
function windowsPath(bin: string) {
  const ps = (script: string) =>
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
    }).trim()
  const current = ps("[Environment]::GetEnvironmentVariable('Path', 'User')")
  const entries = current.split(';').filter(Boolean)
  const added = !entries.some((entry) => entry.toLowerCase() === bin.toLowerCase())
  if (added) {
    const next = [...entries, bin].join(';').replaceAll("'", "''")
    ps(`[Environment]::SetEnvironmentVariable('Path', '${next}', 'User')`)
  }
  return { userPath: bin, added, newTerminal: true }
}

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  )
}
