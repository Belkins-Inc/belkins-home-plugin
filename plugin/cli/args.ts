import type { ParseArgsConfig } from 'node:util'

type Options = NonNullable<ParseArgsConfig['options']>

/** A word on the command line bh could not read as the flags it was given; exit 2, with a hint. */
export class ArgumentError extends Error {
  readonly hint: string
  constructor(message: string, hint: string) {
    super(message)
    this.hint = hint
  }
}

/**
 * Flags that name a row or an address. Left empty they name nothing, and a command that drops an
 * empty value would act as if the flag were not given: `--mailbox "$box"` with `$box` unset wrote
 * from the lead's own mailbox and was refused for having none (#1780). On other flags an empty
 * value means something (`--signature ""` clears it), so they keep it.
 */
const NAMING = new Set([
  'into',
  'mailbox',
  'contact',
  'sender',
  'project',
  'company',
  'thread',
  'lead',
])

/** A word that reads as a flag: `--name`, `--name=…`, or a short one bh knows (`-h`). */
function flagLike(word: string, options: Options): boolean {
  if (/^--[a-z][a-z0-9-]*(=|$)/i.test(word)) return true
  if (/^-[a-z]$/i.test(word))
    return Object.values(options).some((option) => option.short === word.slice(1))
  return false
}

/**
 * The command line as node's parseArgs reads it. parseArgs refuses a value that starts with a dash
 * as "ambiguous" (`--signature "-- \nName"`, #1503; `--threshold -5`), so a string flag's next
 * word is its value unless that word is itself a flag: `--into --dry-run` is an `--into` with no
 * value, as an unset shell variable leaves it (`--into $target --dry-run`, #1749), and is refused
 * by name rather than as ambiguous. Words after a bare `--` are positionals, untouched.
 */
export function argumentsOf(argv: string[], options: Options): string[] {
  const words: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!
    if (word === '--') {
      words.push(...argv.slice(i))
      break
    }
    const match = /^--([^=]+)(=([\s\S]*))?$/.exec(word)
    const name = match?.[1]
    if (!match || !name || options[name]?.type !== 'string') {
      words.push(word)
      continue
    }
    let value = match[3]
    if (value === undefined) {
      const next = argv[i + 1]
      if (next === undefined || flagLike(next, options))
        throw new ArgumentError(
          `--${name} has no value${next === undefined ? '' : `: the word after it is ${next}`}`,
          `--${name} <value>; a shell variable that is empty or unset leaves it none`,
        )
      value = next
      i++
    }
    if (value === '' && NAMING.has(name))
      throw new ArgumentError(
        `--${name} is empty`,
        `--${name} <value>; a shell variable that is empty or unset leaves it none`,
      )
    words.push(`--${name}=${value}`)
  }
  return words
}
