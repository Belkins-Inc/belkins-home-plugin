import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONFIG_PATH } from './config.ts'
import { claudeDir } from './setup.ts'

// Whether the plugin on this machine is what was published. Claude Code takes a third-party
// marketplace's new version only where auto-update is on, and applies it from the next session, so
// a teammate could work for weeks on skills that named commands their bh did not have, or bh that
// the skills no longer described. The publish stamps the tree it pushes (plugin/cli/published.json,
// .github/scripts/build-plugin-repo.sh); bh compares its own stamp and the installed skills' with the
// published one, at most once every few hours, and says on stderr how to catch up.

/** The stamp of what is published now: the plugin repository's main, through GitHub's raw files. */
export const PUBLISHED_URL =
  'https://raw.githubusercontent.com/Belkins-Inc/belkins-home-plugin/main/plugin/cli/published.json'

/** How often the published stamp is read: a few times a working day, not on every command. */
export const CHECK_EVERY_MS = 6 * 3_600_000

const PLUGIN_ID = 'belkins-home@belkins-home'

/**
 * Which parts of the plugin here are behind the published tree, by stamp. `cli` is bh's own (null:
 * bh runs from the platform's source, never behind); `skills` the installed copies' Claude Code
 * loads (null: the plugin is not installed through Claude Code, nothing to say; a copy with no stamp
 * predates stamps, so it is behind).
 */
export function behind(
  published: string,
  cli: string | null,
  skills: (string | null)[] | null,
): ('bh' | 'skills')[] {
  const out: ('bh' | 'skills')[] = []
  if (cli !== null && cli !== published) out.push('bh')
  if (skills !== null && skills.length > 0 && !skills.includes(published)) out.push('skills')
  return out
}

/** What bh says on stderr when part of the plugin is behind. */
export function staleNote(parts: ('bh' | 'skills')[]): string {
  const what = parts.length === 2 ? 'bh and the skills' : parts[0] === 'bh' ? 'bh' : 'the skills'
  return [
    `bh: ${what} on this machine are behind the published plugin.`,
    'Update: claude plugin marketplace update belkins-home && claude plugin update belkins-home@belkins-home',
    'then start a new Claude Code session; bh setup turns auto-update on for every session.',
    '',
  ].join('\n')
}

async function stampAt(file: string): Promise<string | null> {
  try {
    const tree = (JSON.parse(await readFile(file, 'utf8')) as { tree?: unknown }).tree
    return typeof tree === 'string' ? tree : null
  } catch {
    return null
  }
}

/** The stamps of the copies of the plugin Claude Code installed (one a scope), or null for none. */
async function installedStamps(dir: string): Promise<(string | null)[] | null> {
  try {
    const listed = JSON.parse(
      await readFile(join(dir, 'plugins', 'installed_plugins.json'), 'utf8'),
    ) as { plugins?: Record<string, { installPath?: string }[]> }
    const copies = listed.plugins?.[PLUGIN_ID] ?? []
    if (!copies.length) return null
    return await Promise.all(
      copies.map(async (c) =>
        c.installPath ? await stampAt(join(c.installPath, 'cli', 'published.json')) : null,
      ),
    )
  } catch {
    return null
  }
}

export type FreshnessDeps = {
  /** bh's own stamp file, beside its code in a published plugin. */
  stampFile: string
  /** Where the time of the last check is kept. */
  stateFile: string
  /** Claude Code's own directory (~/.claude). */
  claudeDir: string
  fetch: typeof fetch
  now: Date
  /**
   * Asks now, whenever it last asked: bh refused a flag or a command it does not know, which a
   * hint or a skill from a newer plugin names (#1202), so whether it is behind is the question.
   */
  always?: boolean
}

const defaults = (): FreshnessDeps => ({
  stampFile: join(dirname(fileURLToPath(import.meta.url)), 'published.json'),
  stateFile: join(dirname(CONFIG_PATH), 'update-check.json'),
  claudeDir: claudeDir(),
  fetch,
  now: new Date(),
})

/**
 * A note when bh or the installed skills are behind the published plugin, else null. Checked only
 * from a published plugin, once every CHECK_EVERY_MS, and never in the way: a network that does not
 * answer in two seconds, or anything else that fails, says nothing. BH_NO_UPDATE_CHECK turns it off.
 * With `always` it asks whatever the time of the last check.
 */
export async function checkFreshness(deps: Partial<FreshnessDeps> = {}): Promise<string | null> {
  if (process.env.BH_NO_UPDATE_CHECK) return null
  const d = { ...defaults(), ...deps }
  const own = await stampAt(d.stampFile)
  if (own === null) return null
  if (!d.always)
    try {
      const last = JSON.parse(await readFile(d.stateFile, 'utf8')) as { checkedAt?: string }
      const at = last.checkedAt ? Date.parse(last.checkedAt) : NaN
      if (d.now.getTime() - at < CHECK_EVERY_MS) return null
    } catch {
      // Never checked here.
    }
  try {
    // Kept before asking, so a check that fails is not tried again on every command.
    await mkdir(dirname(d.stateFile), { recursive: true })
    await writeFile(d.stateFile, `${JSON.stringify({ checkedAt: d.now.toISOString() })}\n`)
    const answer = await d.fetch(PUBLISHED_URL, { signal: AbortSignal.timeout(2000) })
    if (!answer.ok) return null
    const published = ((await answer.json()) as { tree?: unknown }).tree
    if (typeof published !== 'string') return null
    const parts = behind(published, own, await installedStamps(d.claudeDir))
    return parts.length ? staleNote(parts) : null
  } catch {
    return null
  }
}
