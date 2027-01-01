#!/usr/bin/env node
// bh — the team's CLI for the engine's API (docs/decisions/tools.md). JSON out; errors verbatim.

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'

import { ArgumentError, argumentsOf } from './args.ts'
import { attachmentPath, saveNew } from './attachment.ts'
import { chunk, copyCheckParts, merge, refusedIn, sendRows, warnedIn } from './batch.ts'
import { consoleLogin, meetbotLogin } from './console-login.ts'
import { linkedinOpen } from './linkedin-chrome.ts'
import { BhError, call, callFile, callText } from './client.ts'
import { conversions } from './conversions.ts'
import { readDncCsv } from './csv.ts'
import { checkFreshness } from './freshness.ts'
import {
  CONFIG_PATH,
  SESSION,
  type BhConfig,
  loadConfig,
  loadSavedConfig,
  loadSessionProject,
  saveConfig,
  saveSessionProject,
  type SessionPick,
} from './config.ts'
import {
  providerPath,
  readBlocks,
  readInput,
  readRows,
  readSecrets,
  readText,
  withImages,
} from './input.ts'
import { namedIds, namedRows } from './rows.ts'
import { DEFAULT_API, openInBrowser, startLogin, waitForLogin } from './login.ts'
import { ARGUMENTS, OPTIONS } from './options.ts'
import { setup } from './setup.ts'
import {
  answer as trainingAnswer,
  advance as trainingTick,
  quiz as trainingQuiz,
  reportRun as trainingReport,
  reset as trainingReset,
  runNotice,
  start as trainingStart,
  status as trainingStatus,
  TrainingError,
  trainingNotice,
} from './training-game.ts'
import { isTraining } from './training-setup.ts'
import { hasProjectToken, withProjectId } from './sql.ts'

/** Entries per page `bh dnc list` reads; the engine answers up to 5,000. */
const DNC_PAGE = 2000
/** Rows per dnc import or check request; the engine takes up to 10,000. */
const DNC_CHUNK = 5000

/** Companies and contacts per label request; the engine takes up to 1,000 of each. */
const LABEL_CHUNK = 1000

/** Messages per copy check request (the engine's cap), within its 8 MB body. */
const COPY_CHECK_MAX = 2000
const COPY_CHECK_BYTES = 6 * 1024 * 1024
/** The most messages one copy write takes: all of them or none, so bh does not split it. */
const COPY_WRITE_MAX = 500

/** `bh linkedin fill --form`: the form's name on the command line, and the engine's. */
const FILL_FORMS = new Map([
  ['sign-up', 'signUp'],
  ['sign-in', 'signIn'],
  ['add-email', 'addEmail'],
  ['password', 'password'],
  ['welcome', 'welcome'],
])

type LabelAnswer = {
  label: { id: string; name: string }
  companies: number
  contacts: number
  unknown: { companies: string[]; contacts: string[] }
}

/**
 * What --on names, comma separated or a line each from stdin (`-`): a name with no kind of its own
 * takes the one before it, so `project:acme,globex` is both projects.
 */
async function placesOf(given: string) {
  const places: string[] = []
  let kind = ''
  for (const name of (given === '-' ? await readText('-') : given).split(/[,\n]/)) {
    const place = name.trim()
    if (!place) continue
    if (place.includes(':')) kind = place.slice(0, place.indexOf(':') + 1)
    places.push(place.includes(':') || place === 'platform' ? place : `${kind}${place}`)
  }
  return places
}

/** What `bh label add|remove` names: --company and --contact lists, and the rows of --file. */
async function labelTargets(o: { company?: string; contact?: string; file?: string }) {
  const list = (v: string | undefined) =>
    (v ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  const companies = list(o.company)
  const contacts = list(o.contact)
  for (const row of o.file ? await readRows(o.file) : []) {
    const r = row as { company?: unknown; contact?: unknown }
    if (typeof r.company === 'string') companies.push(r.company)
    else if (typeof r.contact === 'string') contacts.push(r.contact)
    else
      throw new BhError(
        `A row names neither a company nor a contact: ${JSON.stringify(row)}`,
        { hint: '[{"company":"acme.com"},{"contact":"ann@acme.com"}]' },
        2,
      )
  }
  if (!companies.length && !contacts.length)
    throw new BhError(
      'Name a company or a contact',
      {
        hint: 'bh label add Partner --company acme.com --contact ann@acme.com, or --file',
      },
      2,
    )
  return { companies, contacts }
}

/** The parts' answers as one. */
const mergeLabelAnswers = (answers: LabelAnswer[]): LabelAnswer => ({
  label: answers[0]!.label,
  companies: answers.reduce((n, a) => n + a.companies, 0),
  contacts: answers.reduce((n, a) => n + a.contacts, 0),
  unknown: {
    companies: answers.flatMap((a) => a.unknown.companies),
    contacts: answers.flatMap((a) => a.unknown.contacts),
  },
})

const USAGE = `bh <command> [options] — JSON out, errors verbatim.

Every command takes --api <url> (or BH_API) and --token <token|-> (or BH_TOKEN) over the saved
login. One that works a project or names a row by its id takes --project <slug> (or BH_PROJECT):
a row of another project is then refused; elsewhere --project is refused. A secret flag given -
is read from stdin, or asked with the typing hidden at a terminal, so it stays out of the shell's
history. A --file of JSON takes a path, - for stdin, or the JSON itself ('{"catchAllPolicy":"hold"}').

  setup [--dir <path>]                  once, after the plugin is installed: the working directory
                                         (~/work/belkins-home) and bh on your terminal's PATH
  training start [<scenario>] --name <n> [--dir <path>]   a training run: a client's month played against a
                                         mock of the engine in ~/work/bh-training (first-month unless said), with
                                         no spend and no real mail; open Claude Code there and type
                                         /belkins-home:training
  training status                       the step, what it asks, the milestones met, the traps sprung, the clock,
                                         the goal's pace, what the last tick brought
  training tick [--days <n>]            moves the mock's clock (to the next working day unless said) and runs what
                                         the engine would: orders, steps sent, replies, calls, meetings, the client
  training quiz | training answer <n> <option>   the questions on the colleague's project, graded
  training reset                        the scenario over, from day 1
  training runs <org> [--scenario <s>]  every member of the organisation and how far their run got,
                                         finished first (its admins); each run reports itself under
                                         its player's own login
  login [--api <url>] [--no-browser]    connect: prints a link to approve in the browser (production by default);
                                         in a terminal it waits, elsewhere run bh login --wait after approving
  login --wait                           collect the token once the link is approved
  login [--api <url>] --token -         save a token made by hand, once the engine takes it: pasted at the
                                         prompt, or piped (op read '…' | bh login --token -)
  use [<project>]                       the project this Claude Code session acts on; with no slug, which one
                                         and why. Each session keeps its own and none is ever defaulted;
                                         outside a session, --project or BH_PROJECT; either beats bh use.
                                         Subagents share their session's pick: once it picked two projects,
                                         every command must name its own (--project or BH_PROJECT), and every
                                         file it saves an answer to or sends (/tmp/<slug>-brief.json): agents
                                         in parallel write over a name they share. A slug as a
                                         word (bh brief acme, bh project update acme) is refused, never
                                         dropped for the pick
  whoami | health
  projects [--org <slug>] [--all] | project create <slug> --name <name> [--client-name <name>] [--timezone <tz>] [--org <slug>] [--owner <user-id>]
                                         --name is the team's; --client-name the client's company, which its leads
                                         read on a meeting's invitation: the name unless given
       [--legal-name <n> --address … --city … --postal-code … --country … --first <n> --last <n>]
                                         with its client's company, as company-details set takes it (the website, phone and
                                         --email are optional for a project): a new project sends from a Google organisation
                                         and a Microsoft tenant of its own, made under that company with its first domains of
                                         each; their mail goes to the owner bh org tenant-contact chose.
                                         projects --all: archived ones too, and to an organisation's admin every
                                         project of it, not only those whose team they are on ("mine")
  project members | project member <user-id> [--role owner|member] | project member remove <user-id>
  project move <slug> --org <org>        move a project and all it owns to another organisation (platform admin)
  project copy <from> <to> [--name <name>] [--dry-run]
                                         a new project of the same organisation with <from>'s setup: brief, personas,
                                         segments, companies and contacts with what providers found (emails checked,
                                         phones looked up: nothing is bought again), labels, do-not-contact, notes,
                                         hypotheses, strategies (as drafts) with plans and copy; never leads, senders,
                                         mailboxes, threads, meetings or tasks (bh behaviour projects). An admin of it
  project setup [--project <slug>]       the set-up checklist the web app's Setup shows: each step, done or not,
                                         and what is left before the first launch (also: bh setup status)
  project setup skip <step> [--undo]     go without an optional step (rules, linkedin, agent), or take it back up
                                         and answers the checklist (also: bh setup skip <step>; a person only)
  project archive [<slug>] [--undo]     off every list: its agent off, its open tasks cancelled; refused while a
                                         strategy is live; --undo makes it active again (its owner or an org admin)
  project preview [<slug>]               a link that opens the client portal as the project's client sees it,
                                         nothing on it changing anything: once, within five minutes, for an hour
                                         (the web app's Open as client; its team, an owner of the organisation)
  project mailbox-limit <n>|off <slug> [<slug> …] [--guards on|off] [--reason <text>]   every mailbox made for
                                         each project sends up to <n> a day (1–2000, above the platform's 100):
                                         each is set to it now, a new one starts at it, none may be set above it;
                                         off: back to the platform's 100, those above it brought down, guards on.
                                         --guards off: the providers' daily budgets no longer cap them (a young
                                         domain's for Microsoft leads too) and seed notes in spam no longer hold their outreach; the
                                         domains may burn (the guard domain-limits, which bh waive lifts for one
                                         domain, or until a day). Shared agency mailboxes are left alone; the warm-up
                                         ladder still paces a mailbox not yet warmed (an admin or owner of the
                                         organisation; --guards off an owner alone)
  project remove <slug> [--dry-run]      delete a project that never worked for anyone, with its senders, mailboxes,
                                         placement tests, tasks and events, and the domains only it used (platform admin)
  orgs | org create <slug> --name <name> [--billing external|metered]   organisations you belong to (the platform admin: all); metered: a Dylan organisation of our own, for testing
  org billing <slug> external          billed outside the platform, as the agencies are (platform admin)
  org agency-sql <slug> on|off          its people read every such agency through bh sql --agencies, and they
                                         read its rows (platform admin)
  org rename <slug> [--slug <new>] [--name <new>]   a new slug or name (platform admin)
  org delete <slug> [--to <org>] [--dry-run]   delete an organisation its projects left, for good; its issues and
                                         erasures move to --to; --dry-run only counts (platform admin)
  org spend [<slug>] [--month YYYY-MM]   what the organisation spent in a month (this one unless named): in
                                         total, by service and operation, by project (every project's, though you
                                         are not on its team), the agent's runs; with no slug, the organisation of
                                         the current project (an admin or owner of it)
  org protections [<slug>]             whether the engine pauses its unhealthy strategies, its daily lead cap, today's count;
                                         with no slug, the organisation of the current project
  org autopause <slug> on|off          on: a strategy past a health limit is paused by the engine, not only flagged (platform admin)
  org lead-cap <slug> <n>|off          new leads its projects may enroll a day, UTC (platform admin)
  org tenant-contact <slug> [<user-id>|off]   the owner who receives Google's and Microsoft's mail for its projects'
                                         own tenants, in place of the client's contact (an owner chooses one of its owners;
                                         off: the client's contact's address again, where a project gave one)
  org approve <slug>                    let an organisation that signed itself up send and buy (platform admin)
  org erase <slug> [--email <e>] [--linkedin <url>] [--phone <number>] [--contact <id>] [--note <t>]   forget a person who
                                         asked, in every project of the organisation; only hashes stay, so it never writes
                                         to them again (its admin; final). --phone finds the one person who holds a number
                                         (one known by name and number alone); --contact says which, when several do.
                                         Confirm it in their thread first (bh reply approve <id> --allow-dnc --reason ...):
                                         it is refused while that answer has not gone, and nothing reaches them after
  org erasures <slug> [--limit <n>]     when people were erased and by whom, never who
  org leave <slug> [--reason <t>]      close a signed-up organisation's account: strategies paused, agents' keys revoked,
                                         tenants and domains let go, its personal data erased 30 days later (its admin; final)
  org leaving <slug>                   when it left, what is still waited on, when its data is erased
  org tier <slug> [--price <price_…>]   its platform tier and this month's leads; with --price, a Checkout link to subscribe
  org tier <slug> --grant <leads> --note <text>   a tier of that many new leads a month with no payment, until it
                                         subscribes (platform admin; a partner's before payments open)
  wallet [--org <slug>] [--limit <n>]   a signed-up organisation's balance and ledger, newest first
  wallet top-up <dollars> [--org <slug>]   a Checkout link that adds to the wallet once paid (its admin)
  wallet credit <dollars> --org <slug> --note <text>   money into the wallet with no payment, the note shown to the
                                         organisation in its history (platform admin; a partner's credit)
  company-details [--org <slug> | --project <slug>]   the company behind a signed-up organisation, or a project's client
                                         (its own tenants are made under it), as Google and Pax8 (Microsoft) are told
                                         when they make its tenants; what each still needs, which are made with them (fixed)
  company-details set --legal-name <n> --website <acme.com> --phone <p> --address <street[; line 2]> --city <c>
       [--region <r>] --postal-code <p> --country <US> --first <n> --last <n> --email <e> [--contact-phone <p>]
       [--org <slug> | --project <slug>]
                                         given once for both providers, until a provider's tenant is made with them; the
                                         contact receives the providers' notices: not on a domain being bought (its admin).
                                         --postal-code is left out for a country that has none (AE, HK, QA…).
                                         For a project: --legal-name, the address and --first/--last are asked; Pax8's
                                         --website and --phone once a Microsoft tenant is ordered; --email only where the
                                         organisation chose no owner for the mail (bh org tenant-contact)
  google-org [--org <slug>]             its own Google Workspace organisation, where bought Google mailboxes live:
                                         made on the first Google domain bought; state, what it waits for, the terms link
  google-org details --company <legal name> --address <street[; line 2]> --city <c> [--region <r>]
       --postal-code <p> --country <US> --first <n> --last <n> --email <e> [--phone <p>] [--org <slug>]
                                         what Google is told about the company, its customer of record (its admin)
  microsoft-seeds                       Microsoft 365 tenants the engine makes through Pax8 (warm-up seeds, and the
                                         clients' sending tenants), how far each is and what holds it, the seed ceiling
                                         and the sending headroom (platform admin)
  microsoft-seeds make [<domain>] [--seeds <n>]   orders "Belkins Group NN" through Pax8 (Exchange Online
                                         (Plan 1), 12 seats unless said, a 1-year commitment) on an aged domain (none
                                         given: one held for these tenants; closeouts are paused), signs in as
                                         its first admin, sets the app up, connects the domain and hands it to
                                         warm-up on an egress with room (platform admin)
  microsoft-seeds make --for sending    orders "Belkins Mail NN" through Pax8 (Exchange Online (Plan 1), one seat, a
                                         1-year commitment), signs in as its first admin, sets the app up and puts it
                                         in the default pool as belkinsmailNN; its seats are bought there as mailboxes
                                         are ordered (platform admin)
  microsoft-seeds grow [--free-domains <n>]   the room the clients' Microsoft tenants have for more domains, and the
                                         free domains the engine keeps: below it the engine orders the next sending
                                         tenant itself, in your name; 0 stops it (platform admin)
  microsoft-seeds mailbox                makes PAX8_MAILBOX (where Pax8 writes new tenants' admin logins) if it is
                                         missing, and lists its last week's subjects, bodies never — but Gmail's
                                         forwarding confirmation's link and code (platform admin)
  microsoft-seeds update <ref> --retry   the console service signs in now, not after a refused sign-in's wait;
                                         <ref> is the number, the name (belkinsmailNN), the domain or the id (platform admin)
  microsoft-seeds update <ref> --regrant   a ready seed tenant's admin signed in to again by the console service and
                                         its app given what was added since it was made (platform admin)
  microsoft-seeds move <ref>            moves a ready seed tenant's seeds onto a new domain: buys one, adds and
                                         verifies it in the tenant with Exchange's records and DKIM, then renames each
                                         seed onto it (its old address an alias; its mailbox and its circles stay); for
                                         one whose seeds' answers Gmail files as spam for its domain (platform admin)
  google-org record <org> --customer-id <C0…>   Google's customer, made in Partner Sales Console: the engine gives
                                         the customer the terms link and carries on (platform admin)
  partner <org>                         a partner (Folderly): its Google service account, scopes, ceiling and the
                                         organisations it ordered; its Microsoft app, permissions, ceiling, Customer
                                         Agreement and tenants; its placement ceiling — through the partner API (platform admin)
  partner set <org> [--google-key -] [--google-scopes <url,…>] [--max-orgs <n>] [--max-orgs-day <n>|none]
       [--max-licences <n>]              makes the organisation a partner, or changes it: --google-key - reads its
                                         service account's JSON key from stdin; --max-orgs is how many organisations
                                         it may order in 30 days, --max-orgs-day in any 24 hours (none: no daily
                                         ceiling) (platform admin; docs/decisions/partner-tenants.md)
  partner set <org> [--microsoft-app <id>] [--microsoft-permissions <a,b>] [--max-tenants <n>]
       [--max-tenants-day <n>|none] [--max-seats <n>]   its Microsoft side: the multi-tenant app granted
                                         admin consent in each tenant, the Graph application permissions granted
                                         (Folderly Network's six unless said), how many tenants it may order in 30
                                         days and in any 24 hours, the seats one may hold (platform admin)
  partner placement <org> [--days <n>]  its placement tests day by day: tests, notes wanted and given, turned
                                         away for room or for its ceiling, where they landed (platform admin)
  partner set <org> --placement-notes <n>   its placement tests on our seeds: how many notes it may
                                         reserve in a UTC day (0 stops them) (platform admin;
                                         docs/decisions/partner-placement.md)
  partner agreement <org> --first-name <f> --last-name <l> --email <e> --note "<how it was given>"
                                         records, once, who of the partner accepted the Microsoft Customer
                                         Agreement, on their word: every Microsoft tenant it orders names them
                                         as the signatory (never a Belkins person) (platform admin)
  partner key <org> --email <e> [--name <n>]   a partner API key for one of its people (bh org add first),
                                         shown once (platform admin)
  google-orgs                           Google organisations of ours the engine makes as reseller, and how far each is
  google-orgs make --for seeds|sending|network [<domain>] [--company <name>] [--seeds <n>] [--licences <n>]
       [--key-from <tenant>] [--ip <address>]   buys the domain (none given: a picked new name; aged
                                         closeouts are paused since 2026-11-15) and Business
                                         Starter, signs in as its admin, grants delegation and DKIM, then makes it a
                                         seed organisation, a clients tenant in the default pool (sending) or a pod's
                                         tenant for the network, out of the pool and capped at 250 users (platform admin)
  google-orgs update <domain> [--ip <address>|none] [--retry]   the IP its admin signs in through; --retry: the
                                         console service tries now, not after a refused sign-in's wait (platform admin)
  google-orgs move <domain>             moves a ready seed organisation's seeds onto a new domain: buys one, has the
                                         console grant our delegation again, adds and verifies it, gives it DKIM, then
                                         renames each seed onto it (its mailbox and its circles stay); for one whose
                                         seeds' answers Gmail files as spam for its domain (platform admin)
  google-orgs sso-grant <domain>        the seed sign-in pilot: has the console grant the organisation's seed client
                                         Cloud Identity's SSO scope beside its seed scopes, and says whether Google
                                         mints a token under it yet; asked again, where it stands (platform admin)
  google-orgs grow [--free-users <n>]    the room the clients' Google tenants have, and the free users the engine keeps
                                         there by ordering sending organisations itself, one at a time, in your name;
                                         0 stops it. Domains whose mailboxes wait in a full tenant move to one with room
                                         by themselves (platform admin)
  org dialer <slug> <dialer-org-id>|new|none   link the organisation to its Belkins Dialer organization; new makes
                                         one of its own (an organisation made now gets one by itself) (platform admin)
  dialer | dialer snapshot <dialer-org-id>   the dialer's link, journals and inbox; a new journal mark after an expiry (platform admin)
  dialer users <dialer-org-id>          its people, their roles and workspaces: who can work a queue (platform admin)
  dialer queue <name> [--hours 08:00-18:00] [--replace] --project <p>   makes the project's queue in its workspace and attaches its
                                         lists (its organisation's admin); a queue's id is refused as a name, and a name other
                                         than the project's queue's own needs --replace (a new queue takes its place and lists)
  dialer archive <queue-id> --project <p>   detaches every list from a queue made by mistake and archives it; not the
                                         project's own, one a caller works or one a call list was put on (its organisation's admin)
  dialer lines [<1-5>] [--mode parallel|power] [--queue <id|name>] --project <p>   how the project's queue rings:
                                         lines per caller (under the dialer organization's cap) and mode; parallel rings
                                         2 to 5 people for one caller and hangs up on a second who answers
                                         (ABANDONED_SECOND_ANSWER), power rings one at a time (its organisation's admin)
  dialer country <CC|none> [--queue <id|name>] --project <p>   whose numbers call a lead of a country the queue
                                         holds no number of (the dialer's default: GB); a European country, e.g. DE
                                         for a DACH project; every queue of the workspace unless one is named
                                         (its organisation's admin)
  dialer hours [<08:00-18:00>] [--queue <id|name>] --project <p>   the calling hours of every queue of the project's
                                         workspace (callers' own and desktop ones included), or with hours sets them
                                         there or on the one named (its organisation's admin); on each lead's own
                                         clock, the dialer's only one: no caller's clock, no window per region
  dialer key <dialer-org-id>            what our key opens there: scopes, writes, workspaces, expiry (platform admin)
  dialer read <dialer-org-id> <path[?query]>   reads what the dialer holds there, e.g. workspaces/<id>/numbers, coverage (platform admin)
  dialer invite <email,…> [--role operator|manager|admin] --project <p>   invites people to the project's dialer workspace
                                         (its organisation's admin); someone already in or invited is added to it,
                                         an admin of the dialer organization too, to be given lists; --role admin
                                         makes a new one, for the whole organization (platform admin)
  dialer resend <email> --project <p>   sends the letter of their invitation to the project's workspace again
  dialer role <email> operator|manager|admin --project <p>   the role of someone already in the project's dialer
                                         organization; an admin sees every workspace there (platform admin, a person)
  dialer people --project <p>           who is in the project's dialer workspace, and who works its queue (its organisation's admin)
  dialer holds --project <p>            who is off every dialer list while a meeting with them or their company is on, by meeting
  dialer differences [--project <p>] [--reason <code>] [--open] [--limit <n>]   where the dialer and Home differ about
                                         who may be called, as the nightly comparison found it: counts by reason and
                                         kind; --open leaves out what is over, --limit adds the newest n rows. A
                                         record only. Every project without --project (platform admin)
  dialer block <dialer-lead-id>... | --file <f|-> --project <p> [--dry-run]   blocks these leads in the dialer again (off
                                         every list, do-not-call), each a person do-not-contact covers or whose
                                         every number is on do-not-call: whom bh dialer differences names as
                                         rung_though_blocked. The file is JSON: ids, or objects with "leadId";
                                         sent within a minute (a person)
  dialer hold call-again|keep-off <meeting-id> --project <p>   after a meeting cancelled or missed: its person and their
                                         colleagues back on the dialer lists they were on, or kept off them (a person)
  dialer remove <email|user-id> --project <p>   takes someone out of the project's dialer workspace and its queues,
                                         keeping their other workspaces; someone only invited loses it from the
                                         invitation; ownLists are lists given to them alone (its organisation's admin)
  dialer queues --project <p>           the queues of the project's dialer workspace a list can go on (calls push --queue):
                                         the project's own (project: true), callers' own, any made on the dialer's desktop,
                                         each with the dialer's lists on it (listIds): the project's call lists (callLists, with
                                         the people still to be called, waiting) and those made in the dialer (otherLists)
  dialer numbers buy <1-10> [--country US|CA|DE|…] [--type local|mobile] [--region NY] [--area-code 212] [--city <c>] --project <p>   caller numbers for the project's workspace, a month of rent each from the dialer budget; outside the US and Canada only under a bundle the dialer's operator mapped (the project's owner or an admin of its organisation, a person)
  dialer agents <email,…> [--queue <id|name>] [--dry-run] --project <p>   who works the project's queue, or the one
                                         named; replaces the set (its organisation's admin). A caller's own queue given to
                                         another caller goes to them whole: its lists ("lists", from and to), the calls made
                                         from it and the lists given to them later
  dialer orgs                           the dialer organizations our key can see, and the organisation linked to each (platform admin)
  dialer workspaces <dialer-org-id>     its workspaces and their queues, and the project linked to each (platform admin)
  dialer route <workspace-id> <queue-id> [none]   the calls dialed from a queue of a workspace linked to another
                                         project are the project's (--project): kept here, their people matched
                                         among its contacts; none takes the route away (platform admin)
  dialer link new --project <p>          a dialer workspace of the project's own, made now with its queue, as a new
                                         project gets one by itself: for one unlinked with link none; an answer, not a
                                         second one, when it has one (its organisation's admin)
  dialer link <workspace-id> [--queue <queue-id>] [--take] | dialer link none   link the project to a dialer workspace: its new
                                         call lists go there and are attached to the queue, its own one made there
                                         when --queue is left out; --take claims one another app's externalRef holds
                                         (platform admin)
  client-access | client-access add <email> | client-access remove <user-id>   who watches the project in the
                                         client app (an organisation billed outside the platform; a person only);
                                         clientApp.url is where the client signs in with a code mailed to them, and
                                         clientApp.signInMail says when that code would not be sent
  client-access link <user-id|email>    a one-time sign-in link for that client, working for a day, for you to
                                         send them yourself when the code mail does not reach them (a person only)
  org members <org> | org add <org> --email <e> [--name <n>] [--role owner|admin|member] [--no-invite] | org role <org> <user-id> --role owner|admin|member | org remove <org> <user-id>
                                         someone new to it is mailed where and how to sign in (invited.sent; reason
                                         when it could not go: tell them by hand); --no-invite mails nothing
  org invite <org> <user-id>             mail a member again where and how to sign in (its admin; a person only)
  staff list <org>                       who works for the agency: title, line, kind, country, first and last day,
                                         whether they can still sign in (its admins and owners; docs/decisions/agency-staff.md)
  staff add <org> --user <user-id> --title <t> --started <YYYY-MM-DD> [--reports-to <employee-id>]
       [--kind employee|contractor] [--country <XX>] [--manager on]   a member becomes staff (a person only;
                                         --manager is an owner's)
  staff set <org> <employee-id> [--title <t>] [--reports-to <employee-id>|none] [--kind employee|contractor]
       [--country <XX>|none] [--started <YYYY-MM-DD>] [--manager on|off]   change the record (a person only)
  staff end <org> <employee-id> --last-day <YYYY-MM-DD>   end the employment; the engine takes them out of the
                                         organisation once that day is over (at once when it already is)
  staff rehire <org> <employee-id>       clear the last day
  staff changes <org> <employee-id>      the record's trail: who changed what, and when
       staff add and staff set also take --position <position-id>|none: the position their KPIs are judged by
  agency-workspace [--org <slug>]       the agency's own Google Workspace (docs/decisions/agency-workspace.md): its
                                         domain, client id, directory admin, unit, status, mailboxes, last audit and
                                         sweep, and adminConsoleScopes, the line its owner pastes into the Admin
                                         console's domain-wide delegation; connected: false when none is. Every
                                         agency-workspace command takes --org, else the one agency you belong to
  agency-workspace connect --domain <d> --key <service account JSON file|-> --directory-admin <email>
                                         connect it, or again with a new key (a platform admin; refused until the
                                         owner granted the scopes); the key is sent, never printed
  agency-workspace resume                a paused Workspace mints again (an owner)
  agency-workspace disconnect --confirm  its key dropped and every one of its mailboxes disconnected (an owner)
  agency-workspace changes               who connected it, paused, resumed or disconnected it, and when
  agency-workspace users                 the users of its organisational unit named Sales Outreach (wherever it sits;
                                         never an admin or a suspended user), read from the directory now: address, name,
                                         unit, and once added the project, sender and status of its mailbox
  agency-workspace add --project <slug> [--sender <name>] --address <a> [--address <a>]… | … --all
                                         users of the boundary become mailboxes of the project, writing as the
                                         project's sender of that name (made when there is none; without
                                         --sender, a sender of each user's own name); --address also takes
                                         a,b,…; --all every user not on a project yet; answers added and kept
                                         (an admin or owner of the agency; an admin in a project they work in)
  kpis list <org> [--month YYYY-MM]      each person's month against their position's targets: an admin or owner
                                         everyone, a manager their line, anyone else on staff themselves
                                         (docs/decisions/agency-kpis.md); this month by default
  kpis show <org> <employee-id> [--month YYYY-MM]   one person's month, every KPI, and the meetings and
                                         answers each was counted from
  kpis replay                            count every KPI again from the first event (a platform admin only)
  positions list <org> [--month YYYY-MM] the positions, the KPIs each judges and that month's targets
  positions add <org> --name <n> --kpis <k,k> [--target <kpi=n,kpi=n>] [--from YYYY-MM]   a position (an owner only);
                                         KPIs: meetings_booked meetings_held held_rate qualified
                                         project_meetings_held qualified_rate replies_approved time_to_answer
                                         calls_made call_meetings
  positions set <org> <position-id> [--name <n>] [--kpis <k,k>] [--target <kpi=n|none,…>] [--from YYYY-MM]
                                         change it; targets apply from --from (this month by default) on
  project update [--name <n>] [--client-name <name>] [--timezone <tz>] [--domain-cap <n>] [--brief <text> | --brief-file <path>]   (a person only)
       [--client-name <name>]            the client's company, as its leads read it: a meeting's invitation, an
                                         email the engine opens about one, the booking page. --name is the team's
                                         own and no lead reads it; a new --name leaves this as it is
       [--client-brief-file <path>]      with the brief: what the client reads of it (bh client-brief says how it is
                                         written). The project's first goes live to the client at once, and a first
                                         brief is refused without it; a later one is a draft
       [--reply-bcc a@x.com,b@y.com]     every answer in its email threads copies them without the lead seeing
                                         them ("" for nobody)
       [--reply-cc a@x.com]              every answer in its email threads copies them in the open, besides the
                                         lead's reply-all ("" for nobody); steps of a plan copy nobody
       [--lead-cost-alert <usd>|off]     a task opens while the last 30 days cost more than this per verified
                                         enrolled lead (default 0.05); the same as
                                         bh setting set spend.lead-cost-alert-usd
       [--max-live-per-company <n>|off]  people of one company live at once across all its strategies (default 3);
                                         enroll skips the next one; a strategy whose own cap at the company is
                                         larger fills its own; off: each strategy's own caps alone; the same as
                                         bh setting set enroll.max-live-per-company
       [--copy-allow <term>,<term>]      products and brands its copy quotes as written ("seamless tubing"): bh
                                         copy check's hype, phrase and spelling rules leave them alone ("" for none);
                                         the same as bh setting set copy.allowed-terms
       [--seed-hold on|off]              on (default): outreach from its own mailboxes to Google or Microsoft stops
                                         by itself while their domain's seed notes there go to spam; off: it goes
                                         on, the ladder only stops climbing, and holding is yours (bh placement);
                                         the same as bh waive seed-hold, which also takes one domain, and a last day
       [--pairing-wait <days>|off]       send days a lead waits for its better mailboxes (an aged domain, the
                                         pairing table's first host) before the next ones take it: they fill to
                                         that many days and only the overflow goes on; gateway leads go to a
                                         younger Google domain, never to Microsoft. off (default): the engine's
                                         rule, the next ones only when they start it 3 send days sooner; the same
                                         as bh setting set enroll.pairing-wait-days
       [--agency-name <name>|off]        the agency its client is told works it (a white-label client): the
                                         client portal and its sign-in mail name it, never the organisation;
                                         off (default): the organisation's own name
  brief [--project <slug>]              read this first, every session
  client-brief [--project <slug>]       what the client reads on the portal's Brief: a text apart from the team's
                                         brief, which no client reads. brief: what they read now; draft: saved, not
                                         published; teamBriefChangedAt: the team's brief changed since; version: what
                                         --seen takes. (brief --client answers the same)
  client-brief draft [--file <path|->] [--lines <json|path>] --seen <version>
                                         saves a draft: the parts ## What you sell, ## Who you sell to, ## Regions,
                                         ## Titles and ## Meetings, any of them left out, said to the client in plain
                                         words. --lines: what the client reads of segments on Plan, {"<segment id>":
                                         "<one short line>"} (segments in bh client-brief lists them; line null: none
                                         yet). The client reads none of it until it is published: ask the person
                                         you work with whether to publish it now or review it first
  client-brief publish --seen <version>  (a person only) the client reads the draft from now: only on that person's yes
  behaviour [<topic>] | behaviour --search <words>   how the engine behaves ("When …, the engine …"):
                                         the topics, one topic's entries, or the entries with every word;
                                         read it before answering "what happens when …"
  sql "<select …>" [--limit <n>]        read anything, read-only; @project stands for the current project's id
                                         where it stands on its own (inside quotes, as in 'a@projects.io', it is text).
                                         It reads every project you see, not only the current one: a query that names
                                         none is answered with "reads", the projects its rows may be of; add
                                         project_id = @project for one client's rows
  sql --agencies "<select …>"           every project of every agency that reads the others (bh org agency-sql),
                                         no money but your own organisation's spend rows (its admins and owners);
                                         the answer names each organisation and yours: name a row's
                                         organisation by projects.organisation_id, not projects.agency_name
  schema [<table>] [--agencies]         the tables and views bh sql reads: columns, checks, references
  sql --reply-io "<select …>" [--limit <n>]
                                         the Reply.io archive: every workspace Reply held before it was
                                         dropped (contacts, sequences, emails sent, LinkedIn, threads and their
                                         messages, calls), read-only, 60 s a read; Belkins' people alone
  schema --reply-io [<view>]            the archive's views and what each holds, with their columns
  note add --kind <decision|insight|client_feedback|rule|todo> --title <t> [--body <b> | --body-file <path|->] [--supersedes <id,id>]
       [--strategy <id>] [--segment <id>]   --supersedes: the notes it replaces, each by its id or the
                                         start of it (8 characters or more); one it cannot find refuses the note
  note list [--kind <k>] [--all]
  history                               what the project holds from another platform (legacy BH): imported
                                         threads and their messages, calls and transcripts, leads continuing a thread
  history continue [--strategy <id,id>] [--enrollment <id,id>] [--dry-run]
                                         a live lead not yet emailed here whose contact has an imported email thread
                                         on the lead's mailbox sends its first email into that thread, answering it
                                         under its subject (a person); without --strategy or --enrollment, every such lead
  issue report --title <t> --body <b> | --body-file <path|->  [--kind bug|question|wish]
       [--harm people|money|customer|work|convenience --reach one|several|all --workaround yes|no] [--new]
                                         a defect, a question or a wish about the platform, to the people who
                                         fix it; the session's project goes with it when there is one. Name
                                         leads, mailboxes and strategies by id rather than pasting their text.
                                         A bug's three answers draft its priority (harm: whom it hurts, the
                                         worst first: people we write to or call, money, a client or customer,
                                         our work, convenience). The same as an open report joins it instead;
                                         --new files it anyway
  issues [--status open|closed|all|in_progress|done|wont_fix|duplicate] [--kind <k>] [--priority p0,p1,…|untriaged] [--mine] [--org <slug>] [--limit <n>]
                                         the reports you see: yours and your organisation's (open by default),
                                         each with its priority, how many projects ask for it and its parts
  issues --platform bh|dialer | --assignee <email|me> [the filters above]   one platform's or one
                                         person's work: the reports not split into parts, and the parts
  issue vote <number>                    ask for a report too, from the session's project: a wish is planned
                                         once three projects ask
  issue show <number>                    a report, its status and its conversation
  issue comment <number> --body <b> | --body-file <path|->   add what you found to a report
  issue close <number> [--status done|wont_fix|duplicate] [--fixed-in <pr or commit>] [--duplicate-of <n>] [--note <t>]
                                         settle a report; the note is what its reporter reads (platform admin)
  issue reopen <number> [--note <t>]     (platform admin)
  issue triage <number> --priority p0|p1|p2|p3 [--note <t>]   set or confirm a report's priority (platform admin)
  issue part <number> --platform bh|dialer --title <t> --body <b> | --body-file <path|-> [--assignee <email>]
                                         split off the share of a report one platform does, as a report of its
                                         own under it; the report then follows its parts and is settled when the
                                         last one is (platform admin)
  issue assign <number> [--assignee <email>|none] [--platform bh|dialer]   give a report or a part to a
                                         platform and a person of the platform team, who hears of it in Slack
                                         (platform admin)
  task open --title <t> --assignee <email> [--priority urgent] [--due <iso>] [--done-when <text>] [--body <b> | --body-file <path|->]
            [--thread <thread-id>]      --thread: the conversation it is about (bh thread <id> shows it)
  task list [--status open|done|cancelled]
  task show <id>                        one task whole: every item a task the engine keeps per project lists
  task update <id> [--title <t>] [--body <b> | --body-file <path|->] [--done-when <text>] [--note <text>] [--due <iso|none>]
                                        change an open task's words or its due date (--due none takes it off);
                                        --note adds a line below its body; Slack is not told again
  task close <id> [--status done|cancelled] [--note <text>] | task reopen <id>
  task assign <id> --assignee <email> [--note <text>]   hand an open task to someone else; Slack tells them afresh
  session end --summary <text>           the hand-over: done, left, to watch
  segments | segment create --name <n> --client-line <text> [--body <definition> | --body-file <path|->] [--criteria <json>] [--estimate <n>]
                                         --client-line: what the client reads of it on Plan, one short line said to
                                         them (who they are, size, where; 240 characters at most), never our notes; a
                                         new segment is refused without it. Later: bh client-brief draft --lines
  segment update <id> [--name <n>] [--body <definition> | --body-file <path|->] [--criteria <json>] [--estimate <n|null>] [--status active|paused|exhausted|archived]
                                         a definition of several lines goes by --body-file: some shells end the
                                         command at the first line break of --body and drop the flags after it
                                         --estimate null clears an estimate set by mistake
  personas [--all] | persona upsert --name <n> [--titles "a|b"] [--excluded-titles "a|b"] [--seniorities "a|b"]
       [--departments "a|b"] [--hints <search hints>] [--body <description>]   a field left out keeps its value
  persona update <id> [--name <n>] [--titles "a|b"] [--excluded-titles "a|b"] [--seniorities "a|b"]
       [--departments "a|b"] [--hints <t>] [--body <t>]   by id: a rename keeps the persona, its leads and ladders
  persona retire <id> | persona activate <id>   a retired persona is hidden from bh personas (--all shows it)
                                         and goes on no ladder and no enroll again; its leads keep it. One on the
                                         ladder of a strategy that is not archived is taken off first
  strategies | strategy create --file <json> | strategy update <id> --file <json> | strategy show <id|first 8+ characters> [--project <slug>]
                                         "greeting": the line its emails open with, one name slot: "Hey {first},",
                                         "Hi Dr. {last},", "Guten Tag {full},", "Добрий день, {name}!" ({name}: as the
                                         language writes it, unchecked); null: the house's "Hi {first},"
                                         "callScript": the base of the calling script for its people (OPENER, WHY YOU,
                                         QUESTION, …, in the call's language, up to 10,000 characters); slots {first},
                                         {last}, {full}, {company}, {title} are filled per person when a call step
                                         puts a lead on the call list; scripts for one person are written from it
                                         (call-scripts skill); null takes it off
                                         "callPolicy": {"attempts":5,"spacingMinutes":30,"openForDays":14}, the tries of
                                         its call-step list in the dialer (1-10, 15-10080 minutes apart, open 1-90 days; 3 half
                                         an hour apart for 14 days for what is left out), set before any lead reaches a call
                                         step; changed later, the dialer's list gets it within five minutes; null takes it off;
                                         a call step with its own "callPolicy" (bh plan step) calls its leads from a list of its own
  strategy launch <id> | strategy pause <id> [--reason <t>] | strategy archive <id>   (a person only); launch
                                         answers firstTouches: leads starting on each day, beside the daily limit;
                                         archive is for good: its live leads stop (strategy_archived), unsent messages cancelled
  strategy exclude <id> --company <id|domain> --reason <t>   keep a company out of this strategy only (a person only)
  strategy exclude <id> --file <json|jsonl|->          [{"domain"|"companyId","reason","excluded":false to let back in}]
  strategy include <id> --company <id|domain> [--reason <t>]   let it back in
                                         enroll skips its people; those already in a plan keep going ("live")
  leads [--q <text>] [--strategy <id>] [--state in_plan|paused|stuck|replied|ended] [--label <name>] [--limit <n>] [--offset <n>]
                                         --label: the lead or its company carries it
  lead show <enrollment-id>... [--file <json|jsonl|->]   a lead's plan step by step; several (or a page of
                                         bh leads): {"leads"}, read at once, never one by one in a loop
                                         The writes below take many: ids as words, or --file <json|jsonl|-> of
                                         ids, {"enrollmentId"} or {"id"} (bh leads --state paused | bh lead
                                         unpause --file -); a step's as {"messageId"} or {"id"}. --dry-run says
                                         what would happen to each and changes nothing. Each row is judged alone:
                                         one refused stops no other, and says why beside its id; exit 1 when
                                         every row was
  lead resume <enrollment-id>... [--file <json|jsonl|->] [--dry-run]   put back a lead a reply stopped when the
                                         reply needed nothing, or one stopped as
                                         the wrong person once they are known to be at the company, one do-not-contact
                                         stopped once nothing on it blocks the person, or one a do-not-call stopped
                                         once its call is corrected to one that never reached them (a person only)
  lead pause <enrollment-id>... [--until <YYYY-MM-DD>] [--note <why>] [--file <json|jsonl|->] [--dry-run]
  lead unpause <enrollment-id>... [--file <json|jsonl|->] [--dry-run]   hold a lead by
                                         hand, and let it go on (a person only; unpause also lets go one paused with
                                         thread pause-colleagues, one held for a new address its lead gave, or one
                                         held after a call, which pause also holds anew);
                                         with --until the engine lets it go on when that day
                                         begins (UTC), as after an out-of-office; pausing it again changes the date;
                                         a lead held for an away note is held longer with a later --until and --note
                                         a row of --file may give its own "until" and "note" (for stop, "reason");
                                         a field a command does not read from a row is refused
  lead stop <enrollment-id>... --reason <t> [--file <json|jsonl|->] [--dry-run]   end a lead for good; frees the
                                         contact for another strategy (a person only)
  lead move <enrollment-id>... --mailbox <id|address> | --sender <id> | --account <linkedin-account-id>
                         [--note <why>] [--file <json|jsonl|->] [--dry-run]   the leads you name go on from another
                                         mailbox of their sender, with another sender of their strategy, or from
                                         another LinkedIn account that may carry them. One already emailed goes on in
                                         a new thread, its next email to be written again. --sender takes the
                                         mailbox and LinkedIn account of the new sender, and the copy that names the
                                         old one is written again. Refused: one invited or written to on LinkedIn
                                         (--sender, --account), a mailbox that would not send to it now, a step
                                         being sent. Each row says from what to what, what becomes of the thread
                                         ("goes_on", "starts_again") and which steps need copy (a person only)
  lead send <message-id>... [--checked] [--file <json|jsonl|->] [--dry-run]   send a LinkedIn message step of a
                                         lead's plan now, by hand: one skipped
                                         because the invitation was not accepted in time, once the lead accepted, or
                                         one that failed; within the account's limits and pace and the lead's send
                                         window, else refused with why. --checked: one cut off mid-send whose chat
                                         you read and it is not there. At most 50, one after the other: an account
                                         keeps its pace, so of several from one account the later are refused for
                                         now. --dry-run says what would go (step, text, account); the account's
                                         limits and pace are judged only as it goes (a person only)
  lead invited <message-id>... [--at <ISO time>] [--file <json|jsonl|->] [--dry-run]   the lead's invitation step
                                         went by hand from its LinkedIn account
                                         (when, now unless --at): it counts as sent, the engine sends none and
                                         watches it for the acceptance as its own, so the messages after it follow;
                                         steps skipped for want of an invitation are put back; never withdrawn.
                                         Takes one not sent yet, failed, or skipped as already invited by LinkedIn;
                                         --file: [{"messageId","at"?}], --at for those that give none
                                         (a person only)
  lead linkedin <enrollment-id>... invite [--note <text>] | lead linkedin <enrollment-id>... message --text <text>
                [--from <linkedin-account-id>] [--dry-run]
  lead linkedin invite --file <json|jsonl|-> | lead linkedin message --file <json|jsonl|->   [{"enrollmentId","text"?}]
                                         one LinkedIn touch for a lead whose plan has none left to send (an
                                         email-only plan): an invitation (with a note, or none) or a message, added
                                         to its own plan beside the emails; the engine sends it in the lead's send
                                         window within the account's limits and pace, and reads the acceptance and
                                         a reply (which stops the lead) as for any step. From the lead's own account,
                                         else the only active one of its sender, else --from; --dry-run says
                                         which account and its room left today, adding nothing. Several leads share
                                         the note or text; a row's own text goes before it (a person only)
  lead restart <enrollment-id>... [--file <json|jsonl|->] [--dry-run]   send a lead already written to again from step 1
                                         as a new lead of its strategy, its copy kept: on its mailbox while that sends
                                         to it, else on the one of its sender's that would start it soonest; its first
                                         email goes with the mailbox's follow-ups, by due age, before its never-emailed
                                         leads; the caps do not count it again; --file: [{"enrollmentId"}] (a person only)
  lead restart --mailbox <mailbox-id> [--strategy <id>] [--dry-run]   the same for the running leads already written
                                         to that wait on a paused or archived mailbox (the project's waiting task names
                                         them), the 200 waiting longest a run; left counts the rest (a person only)
  lead channel-off <enrollment-id>... --channel <email|linkedin|call|telegram,…> --note <why>
               [--file <json|jsonl|->] [--dry-run]
                                         take leads off a channel and keep their others: their steps there that
                                         have not gone are cancelled (off call, they leave the call lists they
                                         are on too), and only channel-on brings the channel back; refused for
                                         a lead nothing else goes to (bh lead stop); answers what goes on
                                         (goesOn); someone who asks not to be contacted at all: bh dnc add;
                                         --file: [{"enrollmentId"}] (a person only)
  lead channel-on <enrollment-id>... --channel <…> [--note <why>] [--file <json|jsonl|->] [--dry-run]
                                         put them back on it: the steps and call lists channel-off took come
                                         back, no others (a person only)
  lead skip-invite <enrollment-id>... --note <why> [--file <json|jsonl|->] [--dry-run]   do not send the
                                         leads' LinkedIn invitations that have not gone: each is skipped with the
                                         note, its lead's emails go on, and its LinkedIn messages that waited on the
                                         acceptance are skipped; nothing is withdrawn; --file: [{"enrollmentId"}]
                                         (a person only)
  step move <message-id>... --to <YYYY-MM-DD | ISO time> [--only] [--note <why>] [--file <json|jsonl|->] [--dry-run]
                                         one lead's step that has not gone goes no earlier than that day (from its
                                         first minute where the lead is): the send window and the limits still say
                                         when; the lead's later steps keep their distance behind it, or with --only
                                         their own days; it cannot bring a step before the day its plan has it on;
                                         the ids are the steps' (their id in bh lead show); every lead's: bh plan step;
                                         --file: [{"messageId","to","note"}] (a person only)
  step skip <message-id>... --note <why> [--file <json|jsonl|->] [--dry-run]   do not send them: each lead's plan goes on
                                         without the step, the next one counting its delay from the last that went; a
                                         lead with no step left completes; every lead's: bh plan remove;
                                         --file: [{"messageId","note"}] (a person only)
  step reopen <message-id>... [--note <why>] [--file <json|jsonl|->] [--dry-run]   put back steps a person skipped (step
                                         skip, lead skip-invite), never one the engine skipped, while no later
                                         step has gone; --file: [{"messageId","note"}] (a person only)
  step add <enrollment-id>... --file <step.json> [--dry-run]   one more step for these leads alone, after their last:
                                         {"channel","delayDays","delayHours","note"}; an email or a Telegram message
                                         then waits for its copy (bh copy write), a LinkedIn one carries its "text" (an
                                         invitation's note, or the message) and "linkedinAccountId" as bh lead linkedin
                                         does; in the middle of a plan: bh plan add-step; or --file alone, each lead with its
                                         own: [{"enrollmentId","channel","delayDays",…}] (a person only)
  strategy unlaunch <id>                 undo a launch or resume within a minute, before anything is sent (a person only)
  strategy owner <id> --email <e> | strategy owner <id> --clear   whose its leads are: the person mentioned on their
                                         replies in Slack, whose answers queue and tasks they reach; whoever launched it
                                         until a person names someone else of ours on the project; --clear gives them
                                         back to the launcher (a person only)
  strategy confirm-employers <id> --note <how you know> [--dry-run]   confirm at once where every contact of its
                                         leads held for their employer works who has no LinkedIn profile to check
                                         (moved from legacy BH, say); those with a profile stay with the check;
                                         --dry-run counts them and names a few (a person only)
  strategy respread <id> [--dry-run] [--spread]   count again the start dates of a launched strategy's leads that sent
                                         nothing, on its send days, colleagues companyStaggerDays apart: earlier as
                                         well as later; a sendDays or companyStaggerDays update does it by itself.
                                         A start stamped after its day's window goes to that window's opening.
                                         --spread spreads them again as one batch from today over startSpreadDays
                                         send days (1: all start today), as a startSpreadDays update does by itself
                                         (a person only)
  strategy repick-mailboxes <id> [--dry-run]   give each lead that has sent nothing yet a mailbox of its sender
                                         that serves its provider (mailbox update --recipients), sends outreach
                                         on its first day, lands best by its test emails on the lead's side
                                         (bh mail-health), sits on an aged domain (>=90d) for gateway and
                                         Microsoft leads when one does, and sits as high in the pairing table
                                         as one would (Gmail leads on Microsoft, every other lead on Google, a
                                         gateway's never on Microsoft; bh mailboxes plan): off held, badly
                                         placed, warming-alone and young-domain mailboxes when the sender has
                                         another; a person only
                 [--even]                   also spread leads on mailboxes that send, by room: a lead moves to the
                                         sender's mailbox that would send its first email soonest (the emails of
                                         leads that sent nothing over what it starts a day), while it starts there no later than
                                         the ones left behind; so a ramping or placement-held backlog moves to
                                         warmed mailboxes, and mailboxes added after enrollment get their share;
                                         a restart is weighed by the follow-ups due on a mailbox over its outreach
                                         a day, as its first email waits with them; stayed: kept, soonest,
                                         pairing, seeds (one would start it sooner but its test emails land
                                         worse on the lead's side), dedicated (only mailboxes dedicated to other strategies would
                                         send it: name them on this one), nowhere
                 [--to-provider google|microsoft] [--only <mailbox-id,…>] [--skip <mailbox-id,…>]
                                         where leads may move to; where they come from is unchanged
                 [--change-sender]          a lead whose sender has no mailbox for its provider that takes new leads
                                         (intake on), or is no longer on the strategy, moves to another sender
                                         who has one; only leads with nothing
                                         sent on any channel; written copy that names the old sender is cleared
                                         (needsCopy), the rest and call steps stay; without it the answer counts
                                         them (couldChangeSender)
                 [--to-sender <id>]         only this: leads of the strategy's other senders with nothing sent on any
                                         channel move to this one of its senders, onto their least-loaded mailbox
                                         (--only/--skip/--to-provider narrow which) while it carries 2 fewer leads
                                         than the lead's; stuck-on-room leads first. Copy naming the old sender is cleared (needsCopy,
                                         the messages in needsCopyMessages). Their LinkedIn account, or with none the
                                         email_only template (a step asking what the old one asked keeps its copy), or with
                                         none their LinkedIn steps skipped when emails do not wait on them;
                                         otherwise the lead stays (refused). A LinkedIn-only lead (no mailbox)
                                         moves onto their least-loaded LinkedIn account while it carries 2 fewer
                 [--limit <n>] [--stuck]    at most n leads of the strategy (stuck ones first), so a new mailbox
                                         is filled with a few days of what it starts; only leads stuck on
                                         mailbox_room. With --to-sender too.
                 [--late]                   only leads whose first email is more than a day late (stuck on
                                         mailbox_room, sending_hold, domain_cap or domain_outreach), each to the
                                         sender's mailbox that would send it soonest, weighing the follow-ups due
                                         on each within a day (they go before a new lead) and the leads not yet
                                         written to there: what the waiting task offers. With --to-sender too.
                 [--new-thread]             also move leads that continue an earlier thread written from their
                                         mailbox (never moved without it): each opens a new thread from its new
                                         mailbox, the thread is let go, and its first email's copy, written as an
                                         answer, is cleared to be written again (newThread on the move)
                 [--emailed]                with --to-sender: also leads already emailed (and nothing else sent), each
                                         onto a new thread from the new sender's mailbox, all its unsent copy
                                         cleared to be written again (emailed on the move); one whose sender is
                                         off the strategy moves whatever the load. Without it a sender taken off
                                         keeps writing to their emailed leads from their mailbox until each ends
                 [--enrollment <id,…>]      only these leads; with --to-sender they move whatever the load (undoes
                                         a wrong move). A referral or re-engagement lead keeps the sender of the
                                         thread it follows: it moves to another sender only back to that one
                                         The engine itself moves a lead off a mailbox that will never send it
                                         (held on its side, bad placement, paused, archived, disconnected) to
                                         another of its sender's; leads waiting a day get a task per strategy
  reply unapprove <id>                   take an approval back before the reply goes (a person only)
  plan set <strategy-id> --file <json>                 {"plans":[{"appliesWhen":"email_only","steps":[{"channel":"email"},…]}]}
                                         a "call" step puts the lead on the strategy's call list when reached
                                         (handed to the dialer when the project is linked); its guidance is the brief;
                                         "callPolicy": {"attempts":5,"spacingMinutes":30,"openForDays":5} on a call step
                                         gives it tries of its own on a list of its own (what it leaves out: the strategy's
                                         callPolicy), so a plan calls in blocks between emails; joining it ends the
                                         lead's block before; a call step without one shares the strategy's list and tries;
                                         a "telegram_message" step goes from the sender's own Telegram to a lead it
                                         knows (a peer matched to the contact: bh telegram match), else it is skipped;
                                         a linkedin_invite step goes without a note unless it says "withoutNote": false;
                                         "withdrawAfterDays" (1-30) on it withdraws an invitation still unaccepted that long
                                         (unset: the account's days, else 30; never off);
                                         "inmail": true on a linkedin_message step sends it to a lead the account is not
                                         connected to as an InMail from its Sales Navigator, under the copy's subject (one
                                         credit; none to an open profile), and as a message to a connection; on no
                                         condition it waits for no acceptance, "condition": "invite_not_accepted" sends it
                                         once the invitation went unaccepted; skipped with why when the account has no
                                         Sales Navigator or credits, or LinkedIn takes no InMail for the lead
                                         "track": "linkedin" (an invite or LinkedIn message) runs it beside the emails:
                                         timed on its own track, it never holds an email; "delayHours" (0-23) adds
                                         hours to "delayDays"; "variants": [{"name","withoutNote","guidance"},…] (2-4)
                                         split the step's leads in turn, an A/B test read in strategy show;
                                         on a draft that has sent nothing, its enrolled leads' plans are copied again,
                                         written copy kept where a step keeps its channel and the lead its variant; a lead keeps its
                                         variant where the step still has one of that name, else that copy is written again (a person only)
  plan step <strategy-id> <step-id> --file <json>      {"guidance","hypothesis","withoutNote","withdrawAfterDays","callPolicy","newThread","threadOf","earlierThread","delayDays","track","variants"}: one step's,
                                         frozen templates too; step ids in strategy show; a step's guidance holds for
                                         each of its variants, a variant's own adds to it
                                         variants (a person only): on a step with variants, [{"name","guidance"}] for names
                                         it has gives them new guidance, read for every message not yet written; on one
                                         without, 2-4 [{"name","guidance"}] become its variants: its unsent messages split
                                         between them, copy written under an angle of a variant's name to that one, the
                                         rest in turn; copy already written stays (the answer counts it, writtenBefore)
                                         withoutNote (a LinkedIn invite; a person only): send it with no note; unsent invites follow
                                         withdrawAfterDays (a LinkedIn invite, 1-30 or null for the account's, else 30; a person
                                         only): withdraw its invitations still unaccepted after that many days, those already out included
                                         callPolicy (a call step, {attempts,spacingMinutes,openForDays} or null; a person only):
                                         leads reaching it from then on go on its own list with these tries; null shares the
                                         strategy's list again (leads on its own list keep their block)
                                         newThread (a follow-up email; a person only): true starts its own thread; false answers
                                         in the thread of threadOf, the position of an earlier email step (null: the latest thread opened before it),
                                         as "Re: <that thread's first subject>"; every email not yet sent follows
                                         earlierThread (an email opening a thread in the plan; a person only): true when it
                                         continues a thread opened before the plan (another platform, an earlier sequence),
                                         so its subject is that thread's "Re: …" and bh copy check lets it stand
                                         delayDays (not the first step; a person only): send days after the step before;
                                         leads enrolled later get it and every lead's unsent message of the step moves
                                         track ("main" | "linkedin"; a LinkedIn step; a person only): unsent messages of the step move
  plan add-step <strategy-id> --after <position> --file <step.json> [--plan <plan-id>] [--leads <json|jsonl|->] [--dry-run]
                                         put a step after <position>, running leads too: later steps move one place on,
                                         each live lead that sent nothing past that point gets it (needing copy, bh copy
                                         queue); leads past it or ended do not; --plan when the strategy has several (a person only)
                                         --leads [{"enrollmentId"}] (or ids): only those leads get it, and no lead enrolled
                                         later: a LinkedIn invite or message on "track": "linkedin", beside their emails
                                         (a LinkedIn track for a strategy's best leads while the rest stay on email; add
                                         each step of the track with the same --leads); the answer lists each chosen lead
                                         that did not get it and why (skipped: not_on_plan, ended, passed,
                                         no_linkedin_profile, no_linkedin_account: its sender has none)
  plan add-template <strategy-id> --file <template.json>   {"appliesWhen","name","steps"}: one template of a kind
                                         the strategy lacks, launched too (an email_only beside email_and_linkedin);
                                         its other templates and enrolled leads' plans stay; leads enrolled later
                                         whose data picks that kind get it (a person only)
  plan files <strategy-id> <step-id> --attach <file>… | --no-attach
                                         the files a LinkedIn message step sends with every lead's message of it, in
                                         place of the ones it had (--no-attach: none): PDF, PNG, JPEG, MP4 or .mov, at
                                         most 3 and 15 MB together, no scripts or passwords; its messages not yet sent
                                         carry them; strategy show lists them on the step; never an email step (a person only)
  plan remove <strategy-id> <step-id>   take a step out, frozen templates too: its unsent messages are cancelled; the
                                         last step: a lead whose next step it was ends there; one in the middle: the steps
                                         after it move one place back and the next counts its delay from the one before,
                                         refused once any of its messages went, or while a later email continues its
                                         thread or a later step waits on its invitation; never the first (a person only)
  companies upsert --file <json|jsonl|->               [{"domain","name","linkedinUrl","employeeCount","country","facts"}]
                                         a company with no site of its own (or only a bit.ly, a social page):
                                         its "linkedinUrl" company page, no "domain"; kept by that page
                                         a company already there keeps its employee count from the first source
                                         (another's goes to its employee_counts fact) and takes nothing from a
                                         record of another entity on its domain; a country its state or its LinkedIn page
                                         speaks against is not saved (countryKept says why); "overwrite": true
                                         replaces all three
                                         every --file of rows: a JSON array, or JSONL (a .jsonl file always is);
                                         sent 500 rows or 512 KB at a time, answered as one; a refused row exits 1
  companies judge <segment-id> --file <json|jsonl|->   [{"domain","status":"new|qualified|disqualified","reason","questionId","signal":{…},"sourceId","searchId",
                                         "evidence":[{"fact","value","url","seenAt"}],"exclusionId"}]; signal is an object,
                                         e.g. "signal":{"seen":"2026-11-05","source":"own site","summary":"…"}
                                         every verdict is kept; a company breaking an exclusion is not qualified (the refusal
                                         names its exclusionIds); qualified and disqualified need a reason; a verdict without evidence is warned about
  companies in <segment-id> [--status new|qualified|disqualified] [--waiting fact|client] [--q <text>] [--limit <n>] [--offset <n>]
                                         answers {companies, total, counts, limit, offset}
  companies verdicts <segment-id> --company <id>       every verdict ever passed on that company
  companies breaks <segment-id>          qualified companies that break the segment's criteria or the client's rules
                                         now, each with why and its live leads (ids for bh lead stop); none is taken out
  companies domain <company-id|wrong-domain> <right-domain>   correct a company's domain, keeping the company with its
                                         contacts, verdicts and leads; refused when another company has it; its mail
                                         provider is read again from the new domain
  sources | source add <segment-id> --kind linkedin|trustpilot|web|directory|import --name <n> [--provider <p>]
       [--query <json>] [--body <instructions>] [--estimate <n>]
  source update <id> [--name <n>] [--status active|paused|exhausted] [--cursor <c>] [--estimate <n|null>] [--body <instructions>]
                                         --estimate reads back as estimatedCompanies, in bh segments and bh sources;
                                         --estimate null clears it
  search record --file <json>            {"kind":"companies","sourceId","provider","query","cursor","results","newRecords","duplicates","callIds":[…]}
                                         {"kind":"contacts","strategyId","companyId","provider","query","results","newRecords","duplicates","callIds":[…],
                                          "dropped":{"former","title","over_cap","other_company","duplicate","location","invalid": <n>}}
                                         a company search names its sourceId, a contact search its strategyId — or,
                                         sizing a segment before its strategy exists, its segmentId
  exclusions | exclusion add --kind country|country_outside|industry|business_model|employees_below|employees_above|rating_above|other --value <v> [--note <why>]
  exclusion remove <id>
  exclusion except <id> --company <domain> --approved-by <who> --reason <why>   (a person only) the client approved
                                         this company despite the exclusion: it may be qualified while the exclusion
                                         keeps refusing the rest; bh exclusions lists each exclusion's exceptions
  exclusion except <id> --company <domain> --remove   holds the company to the exclusion again
  client messages [--all] [--limit <n>] what the client wrote in the project's Slack channel and nobody
                                         has handled, and what someone wrote whom nobody has named
                                         (unknownAuthor); --all for the whole channel, the team's included
  client handle <id> --as note|answer|task|nothing [--ref <note|question|task id>] [--title <t>]
                                         what became of it: client feedback (a note, made unless --ref),
                                         the answer to an open question (--ref), a task (--ref), nothing
  client message <id> --client|--ours    whose it is, when the engine cannot tell or counted it wrongly:
                                         holds for all its author wrote on the project, and writes next
  questions [--status open|asked|answered|dropped|all] | question add (--body <question> | --body-file <path|->) [--note <context>] [--asked]
                                         [--thread <thread-id>]: the lead's thread whose answer waits for it
  question ask <id>                      post it in the project's client Slack channel; the client's reply
                                         in that thread is the answer, and the lead's thread waits in bh answers
  question asked <id> | question answer <id> (--body <answer, verbatim> | --body-file <path|->) | question drop <id>
  question link <id> --thread <thread-id>   another lead's thread waits for this question too (not a second one)
  question written <id> --thread <thread-id>   the answer already reached that lead in a message we sent before
                                         the question was answered: the thread leaves bh answers (one sent after
                                         the answer settles it by itself)
  hypothesis list [--status open|proposed|testing|confirmed|rejected|parked|all]   open: proposed and testing
  hypothesis add --claim <t> [--evidence <why> | --evidence-file <path|->] [--segment <id>] [--persona <id>] [--strategy <id>]
       [--metric <what is measured>] [--threshold <what confirms it>] [--status proposed|parked]
  hypothesis update <id> [--claim <t>] [--evidence <why> | --evidence-file <path|-> | --add-evidence <a dated line>]
       [--segment|--persona|--strategy <id|none>] [--metric <m>] [--threshold <t>]
       [--status proposed|testing|confirmed|rejected|parked] [--verdict <what the results showed>]
                                         testing: a person only, with --metric and --threshold;
                                         confirmed and rejected carry --verdict
  calls                                 the project's call lists: who was handed to callers, and how far they got
  calls queue [--open-days <1-90>] [--caller <email>]   the project's dialer queue, or with --caller that caller's
                                         own (where a list given to them goes): people waiting on its lists (waiting), those
                                         dialled first from a list in the last 14 days (dialled, perDay), and how many more a
                                         list open --open-days (14) would see dialled (room; null with no calls to judge by):
                                         read it before finding phones for a list; mode (parallel|power) and linesPerCaller
                                         say how it rings (bh dialer lines); phones is what a phone search meets across the
                                         project's lists, phones.room how many people numbers may still be bought for (0: the
                                         project does not call; null: not held back), past it bh call … --allow-backlog
  calls numbers                         which of a person's numbers the project calls (any, mobile, mobile-or-direct,
                                         office), and for each choice how many of its people with a number could be
                                         called (callable of people), and who on its lists now would move to another
                                         number of theirs (moving) or leave their list (leaving), list by list: read it,
                                         and say what a choice drops, before bh setting set calls.numbers <choice>.
                                         Within a minute of it every list, call step and the dialer follow; no number is
                                         marked invalid, and changing it back puts people back. One person on any number
                                         of theirs: bh waive number-kind --for lead:<contact-id>
  calls call <call-id> [--recording]    one call (its id or the dialer's, as calls show lists it): the number rung, how
                                         it went, its transcript (Rep: / Prospect: lines) and whether it was recorded;
                                         --recording mints a link that plays it, for a few minutes, from the first
                                         address that opens it (a person only)
  calls follow-ups [--caller <email>] [--overdue] --project <p>   the follow-ups still to do: each person's latest
                                         follow-up no later call that reached them settled (a meeting, a no, the
                                         wrong person or another follow-up settles it), soonest first, with its kind
                                         (CALL, EMAIL, SEND_INFORMATION) and the calls since that reached nobody
  calls call-back <call-id>... | --file <f|-> --at <iso> | --cancel [--note <t>] [--dry-run]   sets or moves the
                                         call-back on those calls in the dialer (a call's id or the dialer's, as calls
                                         follow-ups lists them), on no Home list as well; --cancel takes it off, so nobody
                                         rings it: the follow-up is done with, its list's call_back cleared and its task
                                         closed, and plansWaiting are the plans still paused for it (bh lead unpause)
  calls correct <call-id>... | --file <f|-> --outcome interested|not_interested|wrong_person|do_not_call
        --note <what they said> [--dry-run]   (a person only) a call somebody talked on that the caller saved as
                                         voicemail, no answer or nothing: what the person said becomes its outcome, in
                                         the dialer and here, so it counts as a talk and does what that outcome does (a
                                         no stops their plans). A call-back on such a call: calls call-back
  calls create --name <n> --file <json|jsonl|-> [--note <t>] [--allow-repeat] [--allow-backlog]   (a person only)
       [--attempts <1-10>] [--spacing <15-10080 minutes>] [--open-days <1-90>] [--caller <email> [--new-queue <name>]]
       [--only-list-number]
                                         --new-queue: the list goes on a queue of its own, made with that name, the
                                         caller its only agent, dialled apart from their other lists;
                                         --only-list-number: the dialer gets each person's listed number alone, never
                                         their other numbers (a list of mobiles never rings a main line); in a project linked to
                                         a dialer workspace the list goes to the dialer too: tries per person (3), minutes
                                         between them (30), days it stays open (14); --caller gives it to that caller
                                         alone: it goes on their own queue (made the first time, them its only agent), not
                                         the project's queue every caller works and shares retries on (bh dialer people
                                         shows each one's ownQueueId); its "dialer" says what went and who was left out
                                         [{"contactId","phone","reason","script"}] in call order; phone is optional: without it
                                         the contact's first live number not on do-not-call, with it one of theirs (bh phones);
                                         reason: why this person, now (≤2,000 characters; the dialer's brief for this list);
                                         script: what to say to them (≤10,000, line breaks kept; the dialer's calling script,
                                         shown first on the call); all or nothing: a contact on dnc, outside the project,
                                         with no such number or already on a list is refused (--allow-repeat lets the last through),
                                         and one who said not interested, legacy BH's calls included: only when the person you
                                         work with asks for that one by name, "callAnyway":"<why>" on their row, kept on
                                         the list's event; one who asked not to be called is refused all the same
                                         In a project linked to the dialer a list of any size is made; its "backlog" warns
                                         (null: no need) when the people waiting on its dialer lists and these, at the pace
                                         of the last 14 days, would not all be dialled within the list's open days: tell the
                                         person. --allow-backlog is no longer needed. Buying phones has its own limit (calls queue)
  calls push <list-id> [--attempts …] [--caller <email|none> | --queue <queue-id|name|none>] [--new-queue <name>]
                                         hand the list to the dialer again after a push that failed (a person only); --attempts, --spacing,
                                         --open-days change the tries of a list the dialer already has (what is left out
                                         stays as it has it; a strategy's call-step list takes them from the strategy's
                                         "callPolicy", a call step's own list from the step's) for people still open, never
                                         reopening those whose tries were spent (calls restart does); --caller moves the list to
                                         that caller's own queue, --queue to any queue of the project's workspace (bh dialer
                                         queues), it off every other queue that holds it; either none: back on the project's; naming none of these leaves
                                         it where it is, and alsoOn names any other queue that holds it too; a list whose strategy is
                                         paused goes on its queue once it runs again (held); --new-queue makes a
                                         queue of that name for the list alone, its caller (--caller, else the list's) the
                                         only agent
  calls claim <list-id> [--contact <id,…>]   the people the dialer left off the list as IDENTITY_CONFLICT for a lead it
                                         holds (legacy BH's, or one made on its desktop): the one live lead with their
                                         e-mail, else the one with their number named as they are and no other
                                         contact's number, becomes theirs (re-keyed to the contact; its calls come to
                                         Home from then on) and the list is handed over again; who could not be claimed
                                         is named with why (a person only). One whose only number is on a colleague's
                                         lead (a main line) has nothing to claim: the answer names whose
  calls restart <list-id> [--outcomes <o,…>|all] [--call-anyway]   start the list over in the dialer: its people whose
                                         last outcome is one of --outcomes are called again, tries counted afresh and its
                                         open days from now (default: nobody reached them: never_called, no_outcome,
                                         no_answer, busy, voicemail, left_voicemail, silent_call, technical_failure; all:
                                         everyone; follow_up, interested, not_interested, wrong_person, wrong_number, hung_up,
                                         screener, meeting_booked, do_not_call by name); --call-anyway: the queue calls them
                                         even if it already called them from another of its lists; it hands the list over
                                         again first (pushed), so numbers added since (bh phones add) reach the dialer (a person only)
  calls remove <list-id>                take back a list nobody called from: off the dialer's queue and archived there,
                                         its people's leads on no other live list archived too (leadsArchived),
                                         then gone from Home with its people (a person only)
  calls briefs <list-id> --file <json|jsonl|-> [--dry-run]   [{"contactId","phone","reason","script"}] change the number
                                         people on the list are rung on, or what callers read for them; null clears a reason or
                                         a script, a field left out stays; phone (a person only) is one of theirs: the dialer
                                         rings it first from then on, on every list, and calls someone whose tries were spent
                                         afresh on it ("closed" says who was closed and whether calledAgain); "dialer" says
                                         numbers set, reopened and numbersRefused with why; a list the dialer has gets it all,
                                         spread over the dialer's rate: "dialer" says scripts and briefs sent, held (the dialer
                                         had them already), skipped (no lead there), pending (what the engine sends within
                                         minutes); anything the dialer has not taken goes again with the same file
  calls show <list-id> [--out <file.csv>]   its people in call order, each with their latest call from it
                                         (lastCallId, lastDialerCallId), and its calls (id, dialerCallId): bh calls call
                                         takes either; --out writes the caller's CSV (call_id, dialer_call_id)
  calls add <list-id> --file <json|jsonl|-> [--allow-repeat] [--allow-backlog]   [{"contactId","phone","reason","script"}]
                                         people added after the ones on the list, checked as calls create checks them,
                                         all or nothing, with the same "backlog" warning;
                                         a list the dialer has gets them at once ("dialer", as calls push answers); on a
                                         strategy's call-step list only someone the engine took off it for a UK number held
                                         for TPS/CTPS, or for want of a number the project calls, put back (a person only)
  calls withdraw <list-id> --contact <contact-id,…> --reason <t>   takes people off the list, in the dialer's copy too
                                         (within a minute), with no do-not-call: any list, a call-step list included;
                                         each must be on it, or nothing is done; someone already off is alreadyOff. A lead
                                         stopped by a person, a reply or as the wrong person after joining a list leaves
                                         it by itself (a person only)
  calls rename <list-id> --name <n>     the list's name only, in the dialer too for a list it has (callers see the new
                                         name); the same name again sends it to the dialer once more
  calls outcome <list-id> --contact <contact-id> --outcome no_answer|voicemail|wrong_number|not_interested|call_back|meeting|other|none [--note <t>]
                                         what a person says of someone on the list; the call itself keeps the outcome its
                                         caller saved (calls correct changes that);
                                         call_back --at <iso, with its zone> sets or moves the call-back on the person's
                                         latest call of the list in the dialer, which rings them then; their plans wait a
                                         day past it; none clears a wrong entry, and cancels a call-back in the dialer too;
                                         wrong_number marks dead the number their latest call from the list
                                         rang (wrongNumber says which), the list's own when none was; over a
                                         do-not-call a caller saved on a call of the list, wrong_number, voicemail
                                         or no_answer with --note <why> corrects that call, here and in the dialer:
                                         it never reached the lead, who may be called again (doNotCall says what was
                                         unblocked; a stranger's number stays blocked), and stillNo names a no on
                                         another call that keeps them off (a person only; bh behaviour dialer)
  goals | goal set <YYYY-MM> --target <meetings> [--counts qualified|held|booked] | goal done <YYYY-MM> --done <n>   (a person only)
  goal remove <YYYY-MM>                  the month has no goal, as though none were set (a person only)
  commitment                             the project's commitment: meetings sold, months, from when, and how much
                                         is delivered against the plan its goals make
  commitment set --meetings <n> --months <n> --from <YYYY-MM> [--counts qualified|held]   (a person only)
  commitment remove                      the project has no commitment (a person only)
  contacts upsert --file <json|jsonl|->                [{"email","linkedinUrl","firstName","lastName","fullName","title","companyDomain","companyLinkedinUrl","emailStatus","facts",
                                          "country","timezone"}]   country: ISO 3166 two letters (PL); timezone: IANA
                                         (Europe/Warsaw) — the lead's send window and meeting times go by them
                                         a contact already at a company stays there and the row is warned; add
                                         "moveCompany": true to move them (the answer says companyChanged)
                                         "platformItself": true — companyDomain is a platform's and the company is that
                                         platform: a person who works at Yelp, at yelp.com
                                         a row whose address is a contact's but whose name or profile is another
                                         person's is refused, the contact kept; "samePerson": true if it is them
                                         a phone number is not a fact: facts.phone is refused, numbers go in with bh phones add
                                         fullName fills an empty (or initial-only) firstName/lastName: first word, then the rest
                                         a row with a contact's profile and a new address is refused: bh address check, then replace
  contacts [--q <text>] [--label <name>]   --q: every word in the name, the address or the company's domain
  contacts duplicates                    contacts likely one person, with their live leads: one LinkedIn profile
                                         (match linkedin), or the same full name at one company (match name);
                                         bothLive: each has a live lead, so the merge stops one
  contacts namesakes <id> <other-id> --note <why>   two contacts of one name at one company are two people:
                                         duplicates leaves the pair out and enroll starts both (a person only)
  contacts merge <keep-id> <drop-id> [--dry-run] [--stop <lead-id>]   one person: leads, conversations, meetings,
                                         calls, numbers, labels, standings and history move to the kept contact,
                                         which fills what it lacks; the other is deleted (a person only). When both
                                         have a live lead, --stop names the one to stop with the merge; without it
                                         the merge is refused, suggesting the one to stop (fewer sent, later start)
  contacts depart <id> --reason <how you know> [--undo]   they left the company: never enrolled again; a live
                                         lead is named, not stopped
  contacts archive <id>… --note <why> [--undo]   take contacts out of the project (a person only): off every
                                         list, never enrolled, live leads stopped, off call lists; nothing deleted,
                                         --undo puts them back. A person who asked not to be written to: bh dnc add;
                                         to be forgotten: bh org erase
  contacts move <id> --company <domain|company-id> [--note <t>]   to its real company record (a careers site,
                                         a domain saved by mistake); a domain with no company yet makes one; a live
                                         lead is named, not stopped (a person only)
  contacts move <id> --company none [--note <t>]   off any company (between jobs): their address at the company
                                         they left is kept as invalid, so nothing goes to it (a person only)
  contacts rename <id> [--first-name <n>] [--last-name <n>] [--note <t>]   correct a contact's name (a title
                                         saved as the first name, a name split wrong); a live lead is named: copy written before
                                         greets them by the old name
  contacts employer <id> [--live] [--confirm --note <how you know>]   whether they work at their company, read
                                         now from their LinkedIn profile ($0.0045, free when read in the last
                                         three days), as the engine does before a first step; the note says
                                         what was read and when: Generect's copy, up to two weeks old, or
                                         LinkedIn itself. --live has Generect read LinkedIn now ($0.03, about
                                         five seconds; when the answer must be today's: a first step to someone
                                         who may have just left). A current answer is what the person last wrote
                                         there, not proof they have not left. --confirm records that you know
                                         they work there, which lets their held leads go for 90 days (a person
                                         only) and stands over every read in them: the answer is yours, and
                                         --live shows LinkedIn beside it without changing anything; a read or
                                         --confirm that finds them there takes back a departure a check set
  contacts employer <id> --unconfirm [--clear-linkedin] --note <why>   take back a confirmation or a check
                                         you no longer stand by: their leads are held again, not re-read by the
                                         engine for 90 days; --clear-linkedin also takes the profile off (a
                                         namesake's), held until one is given (a person only)
  contacts employer <id> [--confirm] --same-person | --linkedin <profile> | --confirm --clear-linkedin --note <how you know>
                                         whose LinkedIn profile the contact has, when the check read it as
                                         another person's: no LinkedIn step goes to it, and --confirm alone is
                                         refused, until you say. --same-person: theirs, under another name (a
                                         nickname, a surname), never asked again while they have it;
                                         --linkedin: their own, in its place; --clear-linkedin: off, and only
                                         emails go. The first two without --confirm read the profile as a
                                         plain check does ($0.0045; a person only)
  labels                                 the project's own labels, with how many companies and contacts carry each
  label add <name> [--company <id|domain>,…] [--contact <id|email|linkedin-url>,…] [--file <json|jsonl|->]
                                         put it on (made if the project has none of that name, in any case);
                                         --file: [{"company":"acme.com"},{"contact":"ann@acme.com"},…]; answers
                                         how many it went on and what the project does not have ("unknown")
  label create <name>                    a label of the project's own, on nothing yet (refused when one has that name)
  label remove <name> [--company …] [--contact …] [--file …]   take it off; the label stays
  label rename <name> --name <new> | label delete <name>        delete takes it off everything that carries it
  phones <contact-id>                    a contact's numbers in dial order: kind, source, confidence, state, on do-not-call;
                                         kindHold: a live number the project does not call for its kind (calls numbers)
  phones add --file <json|jsonl|->       [{"contactId","number","kind":"mobile|direct|company|other","source","confidence":"high|medium|low","dnc","dncReason","dncNote"}]
  phones add <contact-id> --number <n> --source <s> [--kind <k>] [--confidence <c>] [--dnc] [--dnc-reason <r>] [--dnc-note <t>]
                                         each after the contact's last number, read as E.164 (+ country code; a national
                                         number reads with the contact's country); --dnc: it also goes on dnc, for the
                                         reason given (registry for a do-not-call registry; other when none is given).
                                         A number is one contact's, save a company's main line: --kind company may go on
                                         several colleagues at that company, a row for each you name (it is put on
                                         nobody else by itself). The dialer keeps a number on one lead only, so from one
                                         list it rings the line for the first of them; calls show says who was left off
                                         Apollo's delivered numbers go in by themselves; a call list the dialer has gets
                                         them at its next bh calls push or bh calls restart, not before
  phones set <phone-id> [--state active|invalid --reason <why>] [--rank <n>] [--kind <k>]
                                         a dead number (a caller's wrong number marks it by itself; it comes off the
                                         person's dialer lead within a minute), the dial order. Never to keep a kind of
                                         number off the lists: bh setting set calls.numbers does, and keeps it live
  esp                                    how many companies and contacts are on each email provider (MX:
                                         google, microsoft, proofpoint, mimecast…; pending = not looked up yet)
  dnc [list] [--q <text>] [--kind email|domain|phone|linkedin|person] [--reason <r>]
                                         the project's entries and the every-project ones, newest first: id, kind,
                                         value, reason, note, who added it; --q matches the value or the note
  dnc add --kind email|domain|phone|linkedin|person --value <v> --reason <r> [--note <t>] [--company <name>] [--every-project] | dnc remove <id> [--reason <why>]
                                         someone who asked not to be written to: --reason unsubscribed, which stops
                                         answers too; any other reason stops only what we would write first
                                         --company (a domain entry): the company it stands for, as the client named it;
                                         the entry then also blocks the project's company of that name at any other
                                         domain (constructor.io, Constructor: Constructor at constructor.com too);
                                         --every-project blocks it for every project of every organisation (the
                                         platform admin's alone); linkedin: a profile URL (kept as its key: the /in/
                                         name), for someone reached there alone; person: "First Last @ <domain or
                                         company name>" ("Last, First @ …" for a last name of several words), the
                                         person at that company whatever address they turn up with; kept as
                                         given, a short first name and its full one read as one both ways (Sam:
                                         Samuel or Samantha; Samantha: Sam, never Samuel). A value already there keeps its
                                         entry; another reason or note corrects it (updated: from, to)
                                         --reason: unsubscribed|complaint|bounced|competitor|existing_customer|client_request|registry|crm|other
                                         (say more in --note); dnc remove --reason: why it is lifted, kept on its
                                         dnc.removed event with who took it off (bh sql on dnc: removed_by, removed_via)
  dnc sources [list] | dnc sources add <project> [--note <t>] | dnc sources remove <project>
                                         other projects' do-not-contact lists this project honours (another
                                         organisation's too: a client's rule that a competitor's exclusions are
                                         off-limits): every entry there, today's and later ones, blocks here as
                                         its own does, but is listed and changed only there; add and remove are
                                         the platform admin's; add stops this project's people the list now covers
  dnc import <file.csv|-> [--reason <r>] [--note <t>] [--every-project]
                                         a column email, domain, phone and/or linkedin, or value (kind from "@", a
                                         linkedin.com/in/ URL, digits, or a kind column); first_name, last_name and
                                         company (or company_domain) columns add a person entry too; a company
                                         column names a domain row's company (as dnc add --company); reason and note
                                         columns win over the flags (a reason as for dnc add); no header: one value a line.
                                         answers {added, already, refused, invalid}; a refused row exits 1
  dnc check <address|domain|number|profile URL|"First Last @ company">… | dnc check --file <csv>
                                         which of them the list blocks (a domain blocks its subdomains) —
                                         before paying a provider to enrich or find anyone there; every
                                         value is checked (one word holding several, split by commas or
                                         spaces, is split); one it cannot read is under "invalid", exits 1
  crm                                    the CRMs a client can have (pipedrive, hubspot, attio, close,
                                         salesforce: provider) and the project's connection to each, its auth:
                                         key, or oauth (through our app); keyName: what its key is called, null
                                         for a CRM our app alone connects (Salesforce); asksToWrite: nothing is
                                         written there until a person agrees; unsubscribes: settings optOuts
                                         marks people there, and its warning (null: it cannot); link: bh crm
                                         invite makes one; oauth: our app, where the CRM has one: set up here
                                         (available), the accounts it reaches, limit, full, installUrl (what
                                         their admin installs first)
  crm connect <crm> --oauth [--host <address>]
                                         a link to allow our app in the CRM (bh crm connect hubspot --oauth; a person
                                         who is an admin of the client's account there), opened in the browser from
                                         a terminal; the CRM asks them to allow it, then the browser says it is
                                         connected. Not their admin: bh crm invite <crm>. Salesforce: an admin
                                         installs our package first (installUrl in the answer); --host signs in at
                                         the client's own address (acme.my.salesforce.com, or test.salesforce.com
                                         for a sandbox) rather than login.salesforce.com
  crm invite <crm>                       a link to send the admin of the client's CRM (bh crm invite hubspot), who
                                         allows our app themselves or pastes a key the page says how to make,
                                         whether or not our app is set up (Salesforce has no key: the page gives
                                         our package to install, then the app to allow) (a person; open 7 days,
                                         used once, connects as you)
  crm invite <crm> --revoke <id>         take back a link not yet used (its id from bh crm invite <crm>)
  crm connect <crm> --token-stdin        connect it with the client's key, piped in, never on the command line (a
                                         person; checked with the CRM, sealed on the server, never shown again):
                                         HubSpot's is a Service Key (Settings → Integrations → Service Keys; a
                                         legacy private app's token still works) with crm.objects.contacts.read
                                         and crm.objects.contacts.write, refused without them, and
                                         crm.schemas.contacts.write, crm.objects.owners.read,
                                         crm.objects.companies.read, crm.objects.companies.write,
                                         communication_preferences.write and crm.lists.read, said when missing;
                                         Pipedrive's an admin's API token (Personal preferences → API);
                                         Attio's an API key (Workspace settings → Developers; an admin) with
                                         record_permission:read-write and object_configuration:read, refused
                                         without them, and read-write on activity_configuration,
                                         activity_record, note and sequence_unsubscribe, and
                                         user_management:read, said when missing;
                                         Close's an API key of an admin's (Settings → Developer → API Keys) with
                                         Read, write, and delete (Read only does for dnc), refused when its user
                                         does not see every lead
  crm disconnect <crm>                   forget the key, or give our app's access back (a person); the app stays
                                         installed in the client's CRM until they remove it there
  crm call <crm> <METHOD> <path?query> [--body <json> | --body-file <path|->]
                                         its API as documented, the key added on the server: {status, body};
                                         a write changes the client's own records (a person, recorded)
  crm dnc <crm> [--dry-run] [--no-emails] [--no-domains] [--no-phones]
                                         everyone in the CRM onto dnc, reason crm: addresses, their company
                                         domains (not free mail, not the client's own) and numbers;
                                         as the connection is set (settings dnc; a --no-… leaves one out this
                                         once); --dry-run counts and shows a sample, writing nothing; those our
                                         own sync added there are left out (ours). A CRM too large for 45 s goes
                                         on in the background ({running, people so far}): run the same again for
                                         where it stands, then its result; bh crm shows it too (dncRead)
  crm dnc <crm> --auto on|off            the same every day by itself (a person), the first time within a quarter
                                         of an hour; on from the start for attio, close and salesforce, for the
                                         others once set.
                                         Without their companies: bh crm settings <crm> --body
                                         '{"dnc":{"domains":false}}'; companies already on the list stay.
                                         Only the people of a segment of theirs, every 15 minutes: segment, below
  crm export [--since <date>] [--per-person] [--json] [--out <file>]
                                         the project's per-person activity, for any CRM: a CSV row per step sent,
                                         LinkedIn invitation accepted, reply (its class), answer, meeting and call,
                                         with the person and where they stand (stage); every row tagged
                                         source belkins-home:<project>, activity_id stable; --per-person one row a
                                         person; --json by person; --since keeps what happened from then on
  crm sync <crm> [--since <date>] [--limit <n>] [--people <n>] [--dry-run]
                                         the same written into the client's CRM (pipedrive, hubspot, attio, close,
                                         salesforce; a person): the export's people (or as the settings widen it)
                                         found by address or added with
                                         their Belkins fields, each thing written once, a meeting or email whose
                                         state changed updated; runs pass after pass until done, until one writes
                                         nothing (more: what is left is refused), or until the CRM's day is spent
                                         (paused). --limit <n> (records, a contact counting as
                                         one) and --people <n> run one pass that writes no more, those with
                                         activity first; --dry-run counts the same and names whom it would write,
                                         and whom it would refuse and why (a lead with no address while the CRM
                                         lacks our id field; refused takes no --people place); Salesforce: a
                                         person added is a Lead, or with settings addAs contact a Contact, whose
                                         company is made an Account where none is theirs
                                         (accounts; accountsToCreate in --dry-run; a record of its own, beside
                                         --limit);
                                         with settings optOuts on, a lead who opted out is marked unsubscribed
                                         there (counted in optOuts): HubSpot's from all email, Attio's from its
                                         sequences, for good (nobody can be taken off that list); Salesforce's
                                         Email Opt Out is ticked; Pipedrive's only with its Campaigns add-on
  crm sync <crm> --auto on|off [--confirm]
                                         the same every ten minutes by itself, until switched off (a person).
                                         A CRM that asks first (bh crm: asksToWrite; every one written into):
                                         off until a person agrees, and nothing at all is written while it is
                                         (crm_sync_off); --auto on
                                         alone only says how much would be written and what goes where (lands),
                                         --confirm switches it on; a first test of at most 20 people while it is
                                         off: --people 5 --confirm
  crm settings <crm> [--body <json> | --body-file <path|->]
                                         what the connection syncs: kinds of activity, every lead or those with
                                         activity, each field's property (null: none; onOff: its default or null;
                                         one of the client's own as ownField says), since, owner (not where
                                         assigns is false: Attio), createProperties (makes: what it makes),
                                         propertyGroup (HubSpot: the group they are made in and moved to,
                                         by its label, {"propertyGroup":"Belkins"}), the UTM fields (HubSpot:
                                         utmSource, utmMedium, utmCampaign, utmContent, utmTerm, each onto the
                                         client's own property, written on contacts we added, where blank) and
                                         utmCampaigns ({"<strategy name>":"configurator-outbound"}),
                                         addAs ("lead" or "contact": what a person added is; Salesforce, lead
                                         unless set), createAccounts (Salesforce, for contacts; on unless
                                         false), dnc read
                                         back daily, optOuts (opt-outs as the CRM's unsubscribe), stop (a field
                                         meaning do-not-contact: {"object":"companies"|"contacts","property",
                                         "values":[…]}, [] any value; null none), companyFields (HubSpot: a segment
                                         signal key onto a company property, written on each synced contact's
                                         primary company: {"tier":"belkins_tier"}; null stops one),
                                         segment (HubSpot: {"id":"123"}: while dnc is on (--auto on), only
                                         the people of that HubSpot segment are on dnc, read every 15 minutes, as
                                         long as they are in it, by the settings' dnc; null: everyone, once a
                                         day); with a body, changes it (a person).
                                         hubspot: also what an admin who makes the Belkins properties by hand
                                         needs: each field's internal name (default), label, type (string:
                                         single-line text; enumeration: a dropdown) and a dropdown's options (each
                                         the label and the internal value), and leadId, the same of
                                         belkins_lead_id (unique: its values must be)
  crm segments <crm>                     the segments of contacts the client has there (HubSpot; its lists): id, name,
                                         active or not, people; own: the client's domains, never blocked by one;
                                         missing: what the key or our app lacks to read them
  crm stops <crm> [--dry-run] [--body <json> | --segment <id>]
                                         the records the settings' stop field marks onto dnc (reason crm: a
                                         company's domains, a contact's addresses) and the people of the settings'
                                         segment, and those no longer marked, or who left it, taken off — what the
                                         engine does every 15 minutes; --dry-run counts and names them, writing
                                         nothing, and with --body '{"object",…}' tries a field, with --segment <id>
                                         a segment (its people, and the live leads it would stop), before it is set
  enroll <strategy-id> --file <json|jsonl|-> [--dry-run] [--allow-namesakes] [--allow-written-before] [--allow-replied] [--allow-completed] [--client-list <what the list is>]    [{"contactId","segmentId","personaId","senderId"?,"mailboxId"?,"threadId"?}]
                                         --client-list "<whose list, of what, and when>" (a person): the batch is a
                                         list the client gave of people they vouch for (an event's attendees): its
                                         leads need no qualified company (none at all for a free-mail address) and
                                         wait for no employer check; a disqualified company, do-not-contact, the
                                         address check and every other rule still hold; kept on each lead
                                         senderId: write as that sender of the strategy (skipped with why when they
                                         cannot carry the plan); each result names its senderId, mailbox and
                                         mailboxId; mailboxId: write from that mailbox (one the strategy's leads may
                                         go on that sends to the lead, else skipped with why), so the rows of a dry
                                         run given back with their mailboxId go where the dry run said;
                                         a contact with an imported email thread goes on that thread's mailbox (thread),
                                         or the result says why not (notOnThreadMailbox); threadId (a person): continue
                                         that imported thread from its mailbox, as bh history continue does, or skip with why;
                                         a contact written to here before and stopped is a restart (restartOf):
                                         its own earlier lead takes no second place under the caps, and its first
                                         email goes with the mailbox's follow-ups, by due age
                                         a lead goes first to a sender with a mailbox for its mail provider,
                                         and on an aged domain (>=90d) for gateway and Microsoft leads when one sends;
                                         unserved counts leads no sender's mailboxes serve (put on any; with the
                                         strategy's holdUnserved they wait, stuck unserved_provider, for one that does);
                                         skips a company at the project's cap of people live across strategies
                                         (bh project update --max-live-per-company), and a contact whose namesake at
                                         the company is live (likely one person: bh contacts merge; --allow-namesakes
                                         if they are two people); a contact who answered on another platform or was
                                         written to there in the last 90 days (bh history; --allow-written-before when
                                         this lead continues that conversation, then bh history continue); a contact
                                         who replied in the project before, here or there, on any channel, but for a
                                         bounce, an auto-reply or an away note ("replied before (thread <id>, <class>,
                                         <date>)"; --allow-replied, a person, to write to them again on purpose; a
                                         "not now" follows with bh reengage)
                                         a lead one of these three guards skips carries guard and waive, the line that
                                         lifts it for them until a day (bh waive); an --allow-… goes past it for the
                                         whole batch, this once
                                         a contact who was written a whole sequence in the project before, in any
                                         strategy, and did not answer is enrolled, and named: completedBefore is
                                         that lead, and completedLately says when it ended if that was in the last
                                         90 days ("completed a sequence here on <date> with no reply (enrollment
                                         <id>, …)"); the answer counts both, so read the dry run before writing to
                                         the same people twice (--allow-completed is taken and changes nothing)
                                         a sender or mailbox named that has no LinkedIn account takes the plan with
                                         its LinkedIn steps skipped (linkedinSkipped) when its emails do not wait on
                                         them, else the lead is skipped with why
                                         youngDomain counts gateway leads placed on a domain under 90 days old;
                                         linkedinPaused counts leads on a paused LinkedIn account (their
                                         LinkedIn steps wait until it resumes; emails go meanwhile);
                                         zoneWarning on a lead timed by the project's zone or a guess at its
                                         country's (US, CA, AU…): set its timezone or the company's hq_state
  strategy titles <strategy-id> --title <t> | --file <json|jsonl|->   ["<title>", …] or [{"title"}]: the rung of the
                                         ladder each title fits, or why none (free); a ladder title fits as the role itself,
                                         not in front of another role ("Principal Accountant", "Principal Trumpet") nor behind
                                         Vice, Assistant, Associate, Deputy, Regional or Junior; a director alone is the head of
                                         the company, not of a function ("Directeur Marketing"); word order does not matter
                                         ("Manager of Supplier Diversity" fits "Supplier Diversity Manager")
  stand <strategy-id> --contact <id> --status candidate|held|rejected [--persona <id>] [--reason <t>]
  stand <strategy-id> --file <json|jsonl|->            [{"contactId","status","personaId","reason"}]
                                         a person live in the strategy stays enrolled (skipped, with why);
                                         --status enrolled puts back the row of one who is live
  worked <strategy-id> --file <json|jsonl|->           [{"domain","status":"pending|contacts_found|no_match|enrolled|exhausted","contactsFound"}]
                                         what a search inside a company came to; the engine records the rest as people stand
  copy queue <strategy-id> [--limit <n≤200>] [--offset <n>] [--all]   --all reads every page | copy write --file <json|jsonl|->   [{"messageId","subject","body","angle"}]
                                         at most 500 messages a call, all written or none (bh refuses a larger file);
                                         the answer lists house rules the copy breaks (written anyway, as copy check says);
                                         a referral's or re-engagement's step someone else already wrote is refused;
                                         --replace replaces theirs, on purpose only
  copy check --file <json|jsonl|->      the same file, checked against the house rules and written nowhere;
                                         every problem per messageId, exit 1 when there is one; sent 2,000 at a
                                         time and answered as one (colleagues compared within each 2,000 and
                                         with copy already written); a row may be a draft for a person the
                                         strategy has not enrolled: {"contactId","strategyId","position",
                                         "subject","body","angle","plan"}, read against the plan named
                                         (email_and_linkedin|email_only|linkedin_only), else the one the
                                         strategy enrolled them on, else the one they would get
  copy check --strategy <id> --contact <id> --position <n> [--plan <kind>] [--subject <s>] [--body <t> | --body-file <path|->] [--angle <a>]
                                         one such draft; with no body, the strategy's sample of that step
  copy clear <message-id> [<message-id> …]   take a written message's copy back out: it waits for copy again
                                         (needs_copy); not once sent, nor while the strategy's copy is approved;
                                         a person only
  copy approve <strategy-id>             a person approved the strategy's copy: its steps' guidance, the copy
                                         written for its leads and its samples are locked (rewriting, clearing
                                         and plan changes refused); copy still waiting is written as before
  copy unlock <strategy-id> --why <t>    a person unlocks the approved copy, dropping the approval; never
                                         without the person's own yes
  copy sample <strategy-id> --file <json|jsonl|-> [--replace]   [{"position","subject","body","newThread"}]
                                         sample emails of the strategy's steps, written for no lead: warm-up and
                                         placement tests carry them before launch, or when we send through another
                                         platform; --replace takes the earlier ones out
  copy samples <strategy-id> | copy sample-remove <strategy-id> <sample-id>
  copy versions                          the project's short versions of first emails that land in spam: asked for,
                                         being tried on our seeds, and how each read, with the text in spam
  copy version --file <json|jsonl|-> [--dry-run]   [{"id","subject","body"}]
                                         writes versions that were asked for (25 to 60 words, no link, another text
                                         than the one in spam), all or none; they go to our seeds, never to a lead;
                                         not bh copy sample, which stays in warm-up and is not read against the text
  copy test <message-id> --to <email>   send one written email step, as the lead would get it (their mailbox and
                                         sender), to your own address before launch; a person only, 10 a mailbox a day
  preview <message-id>                   html is null for a plan step: steps go as plain text
  senders | sender add --name <n> [--title <t>] [--signature <text>] | sender update <id> [--name] [--title] [--signature]
                                         add, update and share take --signature-html-file <file.html> too: answers sent by
                                         hand (bh reply) then go as text and HTML; plan steps always go as plain text with
                                         the --signature text, never the HTML or a picture; an empty file clears it;
                                         on update an empty --title or --signature "" clears it; a signature that
                                         starts with -- is given as --signature='--…'
  sender update <id> --strategy <strategy-id> [--signature <text>] [--signature-html-file <file.html>]
                                         how they sign on that strategy alone (a client's other brand): it wins over
                                         the project's and their own; empty clears it, and those sign again
  sender image <id> <file.png|jpg>       a picture for the HTML signature (100 KB at most); use the src it answers
  sender images <id> | sender image-remove <id> <image-id>
  sender photo <id> [<file.jpg|png> | --image <image-id> | --none]   the face beside their name: the engine sets it
                                         on each of their mailboxes in our tenants; with nothing, where each stands
  sender signature <id> [--strategy <strategy-id>] [--out <file.html>]   how they sign on this project, or on
                                         that strategy; --out writes it to open in a browser
  sender move <id> --to <project>        with their mailboxes and LinkedIn, while nothing was written as them
  sender remove <id>                     one nothing refers to (no mailbox, LinkedIn, message or strategy)
  sender merge <id> --into <id> [--dry-run]   the same person twice (a name spelt two ways): their mailboxes,
                                         LinkedIn and Telegram, leads of every state, strategies and history
                                         go to --into, and <id> is removed; --dry-run counts what would move
  sender share <id> [--title <t>] [--signature <text>] [--daily-share <n>]
                                         puts an agency sender on this project, named for this client
  sender unshare <id>                    takes them off it again

  mail-health <org> [--days <n>]         each sending domain over the last days (14): state and why, mailboxes and
                                         egresses, sent, bounces, Gmail's refusals, replies and blocks by receiving
                                         side (Google, Microsoft, Proofpoint, Mimecast, other gateways), seed
                                         verdicts — worst first
  benchmark <org> [--days 30|90]         its leads contacted over the last days (90) and the share that replied,
                                         replied positively and booked, in total and by channels, seniority,
                                         industry, size and country, beside the other agencies' rates, unnamed
                                         (an admin)
  notice list [--project <slug>] [--strategy <id>] [--person <me|email>]   the engine's own notices (reply
                                         cards, reminders, tasks, drafts, meetings, the weekly review):
                                         whom each goes to and when, what a person may change of it, and
                                         every change in force; with a project or a person, what each
                                         comes to there
  notice mute|unmute <notice>... [--project <slug,...>] [--channel <#name>] [--strategy <id,...>]
             [--person <me|email,...>] [--reason <t>] [--dry-run]
                                         whether it goes there at all; --channel: the projects whose team
                                         channel it is; a person with a project: theirs in it alone. A
                                         stopped mailbox, money and sign-in go though all is muted (a
                                         person only, as every change here)
  notice subscribe <notice>... --person <me|email,...> --project <slug,...>|--strategy <id,...> [--dry-run]
                                         gets it too, beside whose it is: reply-card (mentioned on it and
                                         its reminders), urgent-task (a copy in their messages); mute with
                                         the same --person ends it
  notice route <notice>... [--to <#channel|team|default>] [--after <30m,2h,6h,daily|none|default>]
             [--hours <9-18|default>] [--project …] [--strategy …] [--person …] [--reason <t>] [--dry-run]
                                         where it goes, how long to each reminder, and in which hours of
                                         the person's day; default puts one back
  review subscribe <org> [--email <e>] [--timezone <tz>] [--reviews on|off] [--alerts on|off]
                                         hear the weekly review (Monday 09:00 in --timezone, Europe/Berlin by
                                         default) and alerts about your projects in Slack; an admin may add --email
  review unsubscribe <org> [--email <e>] | review list <org>   who hears them, and the latest reviews
  review now <org> [--for <email>]       a review of your projects now, in your Slack messages within minutes (person)
  bounces <org> [--days <n>] [--project <slug>]
                                         how the mail sent over the last days (14) bounced: by class, day, sending
                                         mailbox, strategy, receiving side and recipient domain; codes; latest 50
  agency senders <org>                   the agency's own people, and who they write for
  agency add <org> --name <n> [--title <t>] [--signature <text>] [--signature-html-file <file.html>] [--company <name|id>]
                                         --company: they work at one of the agency's companies (bh company)
  agency remove <org> <id>               while they are on no project and hold no channel
  agency mailbox <org> --sender <id> --provider google|microsoft [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed]
                                         a mailbox of theirs, shared by every project they are on
  agency smtp <org> --sender <id> --file <json|jsonl|-> [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed]
                                         a password mailbox of theirs (rows as for mailbox smtp)
  agency jmap <org> --sender <id> --file <json|jsonl|-> [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed]
                                         a JMAP mailbox of theirs (rows as for mailbox jmap)
  agency linkedin <org> <unipile-account-id> --sender <id> [--invite-limit <n>] [--message-limit <n>] [--ramp yes|no] [--workspace main|legacy]
                                         --ramp: invitations climb from 5 a day, 5 more a week, to the limit
                                         (default yes for a person of an agency company); --workspace legacy:
                                         an account of legacy BH's Unipile, kept with its id and chats
  agency domains <org> | agency quote <org> <name>…   the agency's own domains, for its own senders
  agency closeouts <org> [--query <word>] [--age-min <years>] [--price-max-cents <n>] [--tld <tld>] [--limit <n>]
       [--names any|company]
                                         aged expired domains at a fixed price, as domain closeouts
  agency approve <org> <name>… --max-cents <n> [--redirect <url>] [--platform google|microsoft] [--tenant <name|id>]
       [--company <name|id>] [--closeout]
                                         buy them for the agency (its admin only); --platform picks where the
                                         mailboxes on them live (default google), --tenant which of that platform's
                                         tenants (default: the oldest in the default pool with room); --company: they
                                         are that company's, in its pod's tenant, and a sending one redirects to its site
  agency order <org> <domain> --sender <agency sender id> --first-name <n> --last-name <n> --username <u> | --file <f>
                                         a Workspace seat on it for one of its senders (its admin only); a username
                                         is 2 to 40 characters, as mailbox order takes it
  agency orders <org>                    what was ordered on the agency's domains and where each is
  agency retry <org> <domain>            the agency's bought domain that failed goes back on its way into a tenant;
                                         order its mailboxes again with agency order (its admin only)
  network <org>                          the agency's sending network (docs/decisions/sending-network.md): companies,
                                         people, mailboxes by platform and warm-up stage, LinkedIn, domains by status,
                                         tenants against their caps, pods, egresses, the seed pool and the network's part
  company list <org>                     its companies, each with people, mailboxes, domains, egress, who it writes for
  company show <org> <company>           one company: its people with their mailboxes and LinkedIn, its domains,
                                         orders under way, tenants, egress, site and who it writes for
  company add <org> --name <n> --domain <main domain> [--site <url>] [--linkedin <url>] [--address <postal>]
       [--country <US>] [--pod <n>] [--google-tenant <name|id>] [--microsoft-tenant <name|id>] [--egress <host name>]
                                         (its admin only) a company of a pod takes the pod's tenants unless named
  company update <org> <company> [--name] [--domain] [--site] [--linkedin] [--address] [--country] [--pod] [--google-tenant]
       [--microsoft-tenant] [--egress <host name|none>] [--status building|active|retired]   none clears a field
  company add-person <org> <company> --name <full name> [--title <t>] | <sender id>
       [--username <u>] [--sending yes|no] [--domains <d1,d2>] [--linkedin yes|no]
                                         onboards a person (a person only): an agency sender working there, their
                                         workplace mailbox first@<main domain> and one sending mailbox on each domain of
                                         the half their pair shares (--sending no: the workplace one only), warmed as
                                         every mailbox is, and their LinkedIn account made by the engine once the
                                         workplace mailbox is connected; bh company show says where each person stands
  company remove-person <org> <company> <sender id>
  company domains <org> <company> <domain>…   domains the agency holds, put under the company
  company remove-domain <org> <company> <domain>
  company order <org> <company> --sender <id> --first-name <n> --last-name <n> --username <u> --domains <d1,d2,…>
       | company order <org> <company> --file <json|jsonl|->   [{"senderId","domain","firstName","lastName","username"}]
                                         a person's mailboxes across the company's domains, or the whole company's, in
                                         one call (a person only): one a domain each, all ordered or none; a username
                                         is 2 to 40 characters, as mailbox order takes it
  company posts <org> <company> [--status scheduled|publishing|published|failed|cancelled]   its page's posts, by time
  company post <org> <company> --file <json|jsonl|-> [--dry-run]   schedules posts as its LinkedIn page, all or none,
                                         with no client project (its admin only): each on an account of one of its
                                         people who manages the page, as in linkedin post (bh linkedin pages
                                         <account id>); without pageId on that person's own profile, once
                                         bh linkedin profile-posts <id> on; cancel one with linkedin post cancel
  calendars                              the project's calendars: state, event type or booking link, last sync;
                                         markedFreeDates on a signed-in Outlook one: days with an all-day event
                                         marked Free, still offered (away? --blackout them)
  calendar connect --sender <id> --freebusy <address> | --hours-only <address> | --ics <feed url> --address <address>
                  [--timezone <iana>] [--hours "mon-fri 09:00-17:00; sat 10:00-12:00"] [--minutes <n>]
                  [--buffer <min>] [--notice <min>] [--cap <per day>] [--window <days>]
                                         a calendar of our own, booked through our organizer (docs/decisions/
                                         booking.md): a Google calendar that shares its free/busy with the
                                         organizer, a published calendar's feed (Outlook's ICS link), or
                                         working hours alone; the address gets the invitations
  calendar invite --sender <id> [--organize]
                                         a link for the sender's owner to connect their calendar without
                                         access to the tool (7 days; the first link used closes the rest);
                                         --organize: they sign in with Microsoft and let us write their
                                         Outlook calendar, so each meeting is their own event with a Teams
                                         link, the invitation from them; with Google too, their own Meet,
                                         where the setting meeting.google-rep-organizes is on
  calendar add-external --url <booking link> [--sender <id>] [--name <t>] [--minutes <n>] [--timezone <iana>]
                                         a booking page Home has no integration with (a client's Calendly): Claude
                                         reads its free times and books it in a browser, then records the meeting
                                         with --calendar (a person only)
  calendar update <id> [--event-type <id>] [--priority <n>] [--timezone <iana>] [--owner <name>] [--sender <id>]
                  [--name <t>] [--minutes <n>]   (name and minutes: an external calendar's or one of our own)
                  [--hours <spec>] [--buffer <min>] [--notice <min>] [--cap <n>|none] [--window <days>]
                                         (one of our own's rules)
                  [--shared <calendar id,…>|none]   (a signed-in Outlook calendar: the calendars shared
                                         into the account that count too; it is busy when any of them is)
                  [--blackout <YYYY-MM-DD,…>] [--clear-blackout <YYYY-MM-DD,…>|all]   days it takes no
                                         meeting on, in its own zone (a client's holidays; not an external
                                         calendar): bh slots, offers, links and bookings leave them out
  calendar shared <id>                   a signed-in Outlook calendar's calendars shared into the account
                                         (their ids, names, owners) and which of them count
                  [--sales-email <address>|none]   the client's salesperson invited to every meeting on it
                                         beside its owner (one of our own); booked ones: bh meeting reinvite
                  [--place video|in_person] [--location <address>|none]   where its meetings are held
                                         unless a booking says (one of our own); booked ones: bh meeting place
  calendar archive <id>                  out of booking for good; connecting again writes a new row
  slots [--days <n>] [--calendar <id>] [--limit <n>]   free slots, soonest first (not yet offered to anyone);
                                         --days up to 60 (a calendar of our own lists as far as its window,
                                         Cal.com 15 days); a note on one says its owner may be away that day
  slots offer <thread-id> --slots <iso,iso> [--calendar <id>]
                                         holds them for this lead for 72 h; a newer offer replaces an older one and
                                         may keep the times the thread already holds. For times a reply sent later
                                         offers, use bh reply draft --slots: the 72 h start when it is sent
  slots release <thread-id>              lets go the times the thread holds, so bh slots lists them again
                                         (times a waiting reply offers go with it: bh reply revise --slots "")
  slots link <thread-id> [--calendar <id>]   a page for the lead to book a time themselves (a week, one
                                         meeting; calendars of our own): its link and the soonest three
                                         times as links that open it with that time chosen
  conversions [--days <1-365>] [--file <json|jsonl|->]   first positive per contact in the last days (30), owner,
                                         answer, next reply, booking, attendance and qualification. Optional external
                                         receipts matched locally: projectId, contactId, receiptId, status paid, paidAt (UTC Z).
                                         No file: paid is unknown. A missing receipt proves nothing. No writes.
  meetings [--upcoming]                  each with its joinUrl and leadTimezone (null when nobody knows the lead's zone)
  meeting book --calendar <id> --at <iso> --thread <id> [--contact <id>] | --contact <id> [--lead-timezone <iana>]
               [--place video|in_person [--location <address>] [--place-timezone <iana>] [--time-checked]]
                                         (the calendar's place unless said; the zone and the check as
                                         bh meeting place takes them)
               [--guest <contact id|address>]… [--description <t>]
                                         asks the calendar again, then writes the event with the guest invited;
                                         --thread alone: the guest is whoever wrote the thread's last reply (the lead,
                                         or a colleague at their company, made a contact); --thread with --contact:
                                         that contact, the meeting counted for the thread's plan; a scheduled agent
                                         books only a slot offered in the thread (or to this lead); the answer's
                                         confirmation is what the lead is told, in the language of the call it was
                                         booked from, their threads, or what the project writes to their company or
                                         country: it goes after a minute, and bh reply unapprove <id> takes it back
                                         to a draft to revise; --guest: someone else from the prospect's side
                                         invited too (a contact of the project, or an address made one, referred by
                                         the lead), each named once, all invited or nothing booked; --description:
                                         the invitation's text for this meeting, in place of bh meeting text; the
                                         same person's meeting booked on a call (by the dialer, on no calendar yet) is
                                         taken over, not counted twice (one already on a calendar of ours is refused)
  meeting record --thread <id> and/or --contact <id|address> --at <iso> --calendar <external id> | --through <where>
                 [--minutes <n>] [--sender <id>] [--notes <t>] [--pending] [--booked-at <iso>]
                 [--channel email|linkedin|call] [--join-url <url>]
                 [--place video|in_person [--location <address>] [--place-timezone <iana>] [--time-checked]]
                 [--lead-timezone <iana>]
                                         a meeting booked outside Home (an external calendar, the client's own
                                         link): counted, written to no calendar; --join-url: the call's link the
                                         page's confirmation gives; --place: a call or in person (at --location),
                                         as its reminders word it (unsaid: a call when it has a link, else just
                                         "our meeting"); --contact: whom it is with (an address no contact
                                         has yet is kept as a colleague of the --thread's lead); --thread
                                         alone: its lead, refused when a colleague of theirs wrote last in it
                                         until --contact says who attends, the colleague or the lead they set
                                         the time for; the sender defaults to the
                                         calendar's, then the thread's (a person only); --pending: agreed, but the
                                         client counts it only once the prospect confirms it; --booked-at: when it
                                         was booked there, if before now (the client's figures count a meeting in
                                         the period it was booked); --channel: where it was booked from, when the
                                         thread it lands on does not say (a call, a conversation not in Home): the
                                         client's Outreach and Results count it there; --lead-timezone:
                                         the zone the lead agreed the time in, when neither the emails nor
                                         the call say it (their reminders tell the time in it); a time
                                         passed is recorded too, then marked: bh meeting update <id> --status held
  meeting move <id> --at <iso> [--join-url <url>]   on the calendar too (an agent: only to an offered slot);
                                         one booked outside Home moves in our books only, after it was moved there,
                                         and leaves its old link behind: --join-url gives the new time's (or later
                                         bh meeting update <id> --join-url, or the lead's new invitation); a pending
                                         one stays pending; a no_show that was in truth moved is corrected (a person)
  meeting cancel <id> [--reason <t>]     after 60 s, on the calendar too; the lead is told (a person only)
                                         one marked no_show by mistake: cancelled at once with --reason, nobody told
  meeting uncancel <id>                  keep it: within the 60 s after cancel
  meeting settle <id>... held|no_show|cancelled|moved|unsettled --reason <t> [--dry-run]
                                         what past meetings came to, put right from whatever they stand as
                                         (--file [{"meetingId"}] for the ids); nobody outside is told; the figures,
                                         open questions, stopped plans and paused colleagues follow; moved: to the
                                         lead's later meeting already here; unsettled: what came of it is not known
                                         after all; one still to come is refused: meeting cancel, meeting move
                                         (a person only)
  meeting void <id> --reason <t>         a meeting recorded by mistake (the wrong project, never a meeting): off in our
                                         books and out of every count, nobody told, no calendar change; one whose
                                         invitation the lead holds for a time to come is cancelled instead (a person only)
  meeting retry <id>                     write the event again after a calendar error (found, not doubled)
  meeting place <id> video|in_person [--location <address>] [--place-timezone <iana>] [--time-checked]
                                         where a meeting to come is held; one through the organizer gets its
                                         invitation again (a person only); --place-timezone: the zone of the
                                         place, which the lead is told the time in; while it is not said, or the
                                         time is before 7:00 or after 21:00 there, or that clock is not the
                                         lead's own, nothing goes to the lead: the answer's ask and hint say so,
                                         and whoever has the meeting in hand gets a task; --time-checked: the
                                         meeting's time is the one agreed, on the clock there, so it goes; if it
                                         is not, bh meeting move <id> --at <iso>
  meeting reinvite <id> [--guest <contact id|address>]… | [--no-guests] [--description <t>]
                                         send the invitation again, the time unchanged, as things are now: the
                                         calendar's owner and salesperson, the project's recording (a person only);
                                         --guest: the prospect's other people it invites from now on, in place of
                                         those it had (--no-guests: none); --description: its own text ("" the
                                         project's again)
  meeting app [meet|teams]               which call the project's meetings through the organizer are held on: Google
                                         Meet, or a Teams meeting our Microsoft organizer makes, for those booked
                                         from now on (a person only)
  meeting recording [on|off]             whether the project's meetings through the organizer are recorded, for those
                                         booked from now on (a person only; on Meet our host bot must be on, on
                                         Teams Teams records by itself)
  meeting reminders [on|off]             whether the engine reminds the project's leads of their meetings a day and
                                         an hour before (on by default); off for a project whose people write every
                                         message themselves, its unsent reminders dropped (a person only)
  meeting emails [on|off]                whether the engine emails the client's people with portal access about the
                                         project's meetings: booked, moved, cancelled, how it went (on by default);
                                         off for a project whose account manager tells the client themselves; also
                                         lists who stopped them for themselves (a person only)
  meeting transcript <id>                what a meeting through the organizer left: who came and how long, the
                                         host bot's comings and goings, the transcript, Meet's Docs
  meeting text [--text <t> | --file <path>]   the project's own text on its meetings' invitations, in place of
                                         the lead's details: {first} {last} {full} {company} {title} filled per
                                         lead (one lacking a value it names gets the standard text); the Meet
                                         and recording line follows it; --text "" takes it off (a person only)
  meeting update <id> [--status held|no_show|pending|scheduled] [--missed-by lead|rep|both]
                  [--outcome qualified|not_qualified|opportunity|won|lost]
                  [--feedback <client's words>] [--notes <t>] [--contact <id|address>] [--thread <id>]
                  [--lead-timezone <iana>]
                  [--invite <uid>] [--join-url <url>] [--invite-sent [--at <iso>]] [--booked-at <iso>]
                  [--at <iso>] [--channel email|linkedin|call|none] [--minutes <n>] [--sender <id>]
                  [--place video|in_person [--location <address>] [--place-timezone <iana>] [--time-checked]]
                                         (a person only)
                                         --missed-by: who missed a no_show: the lead, rep (the client's person did
                                         not come, the lead did) or both; alone, of one marked no_show already;
                                         --contact: whom it is with, when it was recorded for somebody else (a
                                         colleague comes in the lead's place): its reminders, the client's pages
                                         and their CRM follow, and nobody is told; refused while the person holds
                                         our invitation to it;
                                         --thread ties it to the thread it came from: it counts for that thread's
                                         plan, and takes its sender when it has none; --invite ties it to a calendar
                                         invitation's UID, so the invitation's moves and cancellation follow it (one
                                         recorded by hand for an invitation the engine could not place, with the link
                                         to join that invitation carries); --join-url alone: the call's link of one
                                         booked outside Home (its reminders not sent yet say it, as they say a
                                         --lead-timezone set); --status pending: not counted
                                         until the prospect confirms it (one no calendar event of ours holds; the lead
                                         is told nothing), --status scheduled confirms a pending one;
                                         --invite-sent: its invitation went outside Home (the client's calendar,
                                         their booking page), at --at or now, and its task to put it there closes;
                                         --booked-at: when a meeting booked outside Home was booked there (one
                                         carried over from legacy BH), the period the client's figures count it in;
                                         --at (without --invite-sent): when a past meeting booked outside Home took
                                         place (one carried from legacy BH with no time of its own came in at the
                                         time it was recorded there; with --booked-at when the booking was later);
                                         a time to come is bh meeting move; --channel: where it was booked from
                                         (none: as its thread or call says), the channel the client's figures
                                         count it under;
                                         --minutes: how long one booked outside Home is (5-480; Home's own lasts as
                                         its calendar event); --sender: the project's sender it is credited to;
                                         --place: where one to come is held, as bh meeting place sets it (its
                                         reminders not sent yet say it)
  meeting update <id> --prepare "<a point a line>" | --prepare none
                                         what to prepare for the call, in your words, or none: on the meeting's page,
                                         and the brief already in Slack (the client's channel, or the team's) is
                                         written again with it, in place; slackBrief says whether it was, and why not;
                                         an email that went stays as it was; given alone; a project whose client wants
                                         none in their channel: bh setting set brief.client-leaves-out prepare
                                         (a person only)
  mailboxes                              each mailbox, with its ladder day, today's outreach and warm-up as the engine
                                         sends them (outreachBudget, warmupBudget: count capacity from these, not
                                         dailyLimit), domainAgeDays as a young domain's rules read it (from the
                                         registry's first registration; under 60: Microsoft leads 20 a mailbox, 50 a domain),
                                         intakeLeft (emails new leads may still commit it to today: at 0 its new leads
                                         wait on mailbox_room), placement, the receiving sides its outreach
                                         is held on (outreachHeldSides: google, microsoft) since outreachHeldAt and why,
                                         disconnectedReason, tenantUser (its Google user is suspended, deleted or only an
                                         alias of another: nobody can sign in to it), and a warning the provider gave
                                         ahead of a disconnect
  mailboxes plan [--strategy <id>] [--per-day <n>]   the mailboxes the project's leads need under the pairing
                                         table (Gmail leads from Microsoft first; Outlook, gateway and other leads from
                                         Google first, gateways on domains >=90d): leads by side, waiting and never
                                         enrolled; need and have a day per host once warmed; how many Google, aged Google
                                         and Microsoft mailboxes to buy, which sit beyond the need (held first, then
                                         the fewest leads the table puts there); --per-day the first
                                         emails a day to plan for (default: what the mailboxes send); --strategy its
                                         waiting leads and its senders' mailboxes only
  mailbox connect --provider google|microsoft [--sender <id>] [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed] [--paused]
                                         prints the URL to open in a browser; --paused: it comes in switched off,
                                         sending and warming nothing until made active
  mailbox reconnect <id>                 a disconnected mailbox connected again: one a person signs in to prints the URL
                                         to open; a seat in one of our Google tenants is tried at once and made
                                         active when Google gives its token; one of an agency's own Workspace is
                                         connected at once when its user is in a unit named Sales Outreach, else
                                         refused with what a Workspace admin has to change (a person only)
  mailbox test <id> --to <email> [--subject <s>] [--body <b>]   one plain email from the mailbox, as its sender, to
                                         your own address, for no lead: a mailbox just connected checked before any
                                         strategy exists; it shares copy test's 10 a mailbox a day and counts toward
                                         the day, warm-up untouched; refused on a paused, disconnected or held
                                         mailbox (a person only)
  mailbox delete-user <id|address> [<id|address>…] [--confirm]   an archived mailbox's user deleted from the
                                         Google or Microsoft tenant we made it in, its mail with it, so its seat is
                                         no longer paid for; it cannot be brought back. Without --confirm it only says
                                         what it would delete (a platform admin; bh tenants cleanup names them). A
                                         workplace mailbox only once nothing holds it: its person's LinkedIn archived,
                                         no strategy or live lead on it; a refusal names what still does
  mailbox import --file <json|jsonl|-> [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed] [--paused]
                                         from another platform, by the refresh token it holds (same OAuth app):
                                         [{"provider":"google|microsoft","refreshToken","sender":"<name>"|"senderId"}];
                                         --paused: they arrive switched off, sending and warming nothing until made active
  mailbox smtp --file <json|jsonl|-> [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed]
                                         a mailbox on any SMTP/IMAP host, signed in with its password; both logins
                                         are tried first. [{"address","password","host":"zoho|zoho-eu|migadu|purelymail|fastmail|belkins"
                                         | "smtp":{"host","port"},"imap":{"host","port"}, "sender":"<name>"|"senderId",
                                         "saveSent":false (the host files sent mail itself)}] — adding it again reconnects it
  mailbox jmap --file <json|jsonl|-> [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed]
                                         a mailbox on a JMAP host (Stalwart), signed in with its password; the login
                                         and the right to send as the address are tried first. [{"address","password",
                                         "host":"belkins" | "url":"https://…", "user" (else the address), "sender":"<name>"|"senderId"}]
                                         host belkins is legacy BH's Stalwart servers, mail.belkins.co and
                                         email.belkins.co: the login is tried on each, and the one that takes it is kept
                                         — adding it again reconnects it, also one added with mailbox smtp
  mailbox update <id> [--daily-limit <n>] [--delay-min <s>] [--delay-max <s>] [--warmed|--not-warmed] [--status active|paused|archived]
                 [--sender <id>]            another sender of the project writes from it
                 [--recipients google,microsoft,…|'!microsoft,…'|any]   write only to leads whose mail that
                                         provider takes, or ('!…') to everyone's but those, providers not known yet
                                         included (none is refused: it is a domain with no MX; to write to
                                         nobody, --status paused)
                 [--intake on|off]          off: it takes no new lead (enroll, repick, a referral, the engine's own
                                         move) while its started leads finish and its warm-up goes on
                 [--sending-days <n> --reason <t>]   put a mailbox on the ladder at day n (not a warmed one: with
                                         --not-warmed); the reason is kept on the change's event
                 --not-warmed on a warmed one: the ladder again from its first day; --warmed needs a
                 domain registered 30 days ago or more
                                         (bh esp names them); a lead no mailbox of its sender serves may use any.
                                         Leads already enrolled keep theirs until strategy repick-mailboxes
  mailbox move <id> --to <project> [--sender <id>]
                                         a mailbox whose leads have all ended (none live, no step or answer left to
                                         send) goes to another project of the same organisation, writing as its
                                         sender (--sender; the project's only one when left out); its old threads stay
                                         in the first project, its domain follows once no other mailbox is left on it.
                                         An admin of the organisation
  domains                                the project's domains: the bought ones (state, tenant, DNS, cost, expiry)
                                         and those we did not buy that a person put on it (status external)
  domain external <name> [--registrar <name>] [--expires <YYYY-MM-DD>] [--auto-renew yes|no|unknown]
                  [--dns <who holds it>]   a domain we did not buy (a client's own, one that came over
                                         from legacy BH) put on the project, or what is known of it
                                         changed (none clears a field): listed in bh domains, its
                                         expiry and registrar read from the registry every day, and
                                         the project warned a month before it lapses (a person only)
  domain external <name> --remove        takes it off the project (a person only)
  domain registered <name> --on <YYYY-MM-DD> --reason <why>
                                         when the domain was first registered (its registry's WHOIS
                                         Creation Date), for one whose registry gives none or a wrong
                                         one: its age, the young-domain caps and the aged-domain pick
                                         count from it, and the engine never replaces it. The
                                         project's domain or one its mailboxes send from; not one we
                                         registered new (a person only). bh domains shows where each
                                         date came from (firstRegisteredFrom: registry, whois, person,
                                         estimate — no registry answered, so taken as young)
  domain quote <name> [<name>…]          availability and price at the registrar (free), and its credit
                                         (balanceCents; null with balanceError when the registrar does not say),
                                         cardHeld while its saved card is held (nothing is bought until it is fixed),
                                         and the mailboxes the project's leads need (mailboxPlan, as mailboxes plan)
  domain closeouts [--query <word>] [--age-min <years, 5>] [--price-max-cents <n>] [--tld <com>] [--limit <n, 20>]
       [--names any|company]
                                         aged expired domains at a fixed price, oldest first, without the ones on a
                                         domain blocklist or with a Spamhaus abuse history (refused says why);
                                         priceCents is the closeout alone, the first year comes on top;
                                         companyName marks a name ending in a company word (…group, …inc),
                                         --names company finds only those across the whole pool
  domain approve <name> [<name>…] --max-cents <n> [--redirect <client site url>] [--platform google|microsoft]
                 [--tenant <name|id>] [--closeout]   buy them (a person only); --closeout buys
                                         closeouts (refused while paused, since 2026-11-15): claimed,
                                         in our account days later, then as below:
                                         the engine buys, dresses DNS and puts each in a Workspace tenant
                                         (--tenant names it; default: the oldest in the default pool with room);
                                         cardHeld in the answer: they wait for the registrar's card to be fixed
  domain dkim <name> --record <TXT value> [--selector google]   publish the DKIM record minted in the
                                         Admin console (the task the engine opened says when), or
                                         another service's key under its selector, exactly as given
  domain release <name>                  let it lapse at expiry; refused while a mailbox sends from it (a person only)
  registrar card                         whether the registrar's saved card is held: declined once, after which
                                         nothing is charged or bought there (an admin)
  registrar card-fixed                   the card has room again, or a working one is primary at the registrar:
                                         the next pass charges and buys what waited (an admin)
  domain transfer <name>                 a signed-up organisation's bought domain: ask for its transfer code, to move it
                                         to a registrar of its own; it renews until it has moved (its admin)
  domain move <name> --tenant <name|id> [--with-mailboxes] [--confirm]   a bought domain goes to another Google tenant, one
                                         with room: the engine takes it out of its tenant and sets it up again,
                                         DKIM included; then retry its failed orders (an admin). Only a domain
                                         nothing lives on moves, unless --with-mailboxes: its mailboxes pause,
                                         their users are deleted there and made again in the new tenant, and each
                                         comes back as it was, warm-up kept; its waiting orders go along.
                                         A Microsoft domain goes to another Microsoft tenant, only with no
                                         mailbox on it: without --confirm it only says what would be done;
                                         its waiting orders are made there once it is ready
  domain platform <name> google|microsoft   a bought domain no tenant has taken yet goes on the other platform,
                                         its orders not yet begun with it; its DNS is redressed (an admin)
  domain retry <name>                    a bought domain that failed on its way into a tenant goes back on it once
                                         the cause is fixed; nothing is bought again (a person only)
  domain redirect <name> <url>|none      where its website goes: a 301 from the apex and every subdomain to the
                                         client's own site, or none (a person only)
  domain registrant <name>              who it is registered to at the registrar, and whether WHOIS privacy
                                         hides that from public RDAP (privacy is switched only in Porkbun's console)
  domain registrant <name> --file <json> [--dry-run]   make someone else its registrant, e.g. the client's
                                         own person before a transfer: {"firstName","lastName","organization",
                                         "address1","address2","city","state","postalCode","country":"US",
                                         "phone":"+1.6102601567","email"}; the registrar emails them a notice
                                         to confirm (the project's owner or an admin, a person only)
  domain reclaim <name> [--record <TXT value>]   a bought domain another Google account holds: without
                                         --record, Google's domain-in-use form with it and your email filled in
                                         (opened at a terminal; you pass its CAPTCHA); with the TXT record the
                                         form gives, it goes into DNS and the engine asks Google for the domain
                                         every hour until it lets go, then carries on (a person only)
  domain dns <name>                      its DNS records and redirects at the registrar (also on a bought domain
                                         that failed on its way into a tenant)
  domain dns <name> add --type A|AAAA|CNAME|ALIAS|TXT|CAA|MX|SRV|TLSA|HTTPS|SVCB|SSHFP --host <@|sub> --content <value> [--ttl <s>] [--priority <n>]
  domain dns <name> delete <record id>   (a person only; NS is refused, and on our domains the apex's MX, SPF, DMARC and DKIM)
  domain dmarc <name> --policy none|quarantine|reject [--dry-run]
                                         what receivers do with mail failing DMARC (a person only): bought
                                         domains start at none; raise it once the reports show only our mail.
                                         The engine keeps it: a record it puts back comes back with this policy
  domain dmarc <name> --record "v=DMARC1; p=…; sp=…; fo=1" [--policy …] [--dry-run]
                                         the whole record, for tags beyond the policy (sp, np, rua, ruf, adkim,
                                         aspf, fo, pct, ri); our report address stays first in rua=, and the
                                         engine keeps the record. --record none --policy p: back to ours
  system-mail domains                    the agency's system mail domains at Resend: status and records
  system-mail domain add <name>          connect a domain to Resend (a person only); the engine writes its
                                         records when our registrar holds it, otherwise answers what to add.
                                         Never a domain a mailbox sends from: system mail is not cold outreach
  system-mail domain verify <name>       ask Resend to check the DNS again (hourly by itself)
  system-mail send --from <addr|"Name <addr>"> --to <a,b> --subject <s> --body-file <path|->
             [--html-file <path>] [--reply-to <addr>] [--project <slug>]
                                         mail to people who expect it — a report, a notice, an invitation —
                                         from a verified system mail domain; at most 50 recipients (a person only)
  mailbox order <domain> [--sender <id>] --first-name <n> --last-name <n> --username <local part> | --file <json|jsonl|->
                                         [{"firstName","lastName","username"}] — a Workspace seat each, made once the
                                         domain is ready (a person only); a username is 2 to 40 characters, lowercase
                                         letters and digits with a single . _ or - between (one bad row refuses all)
  mailbox orders                         what was ordered and where each order has got to
  mailbox retry <order-id>               a failed or held order goes back in the queue once its cause is fixed (seats
                                         freed in its tenant); a user already made is not made again (a person only)
  mailbox hold <order-id>                an order nothing was made for yet is set aside: not made, and it takes no
                                         seat in its tenant, until mailbox retry (a person only)
  mailbox cancel <order-id>              an order nothing was made for yet (ordered or held) is called off for good:
                                         no seat, no licence, and its sender can be removed (a person only)
  tenants                                our Google Workspace and Microsoft 365 tenants, with the domains and mailboxes
                                         in each; a Google one's users as the engine counts them and as Google does
                                         (the larger counts against --max-users), and whether Google refused it a
                                         user for want of a licence (fullAt) (an admin); anyone else sees each
                                         client tenant's room before an order: domains, users, free seats, fullAt
  tenant add --name <n> --admin-email <super admin> --key <service account JSON file> | --key-from <tenant>
             [--max-domains <n>] [--max-users <n>] [--role clients|network] [--default-pool yes|no] [--org <slug>]
                                         the key is proved against the tenant before it is kept (an admin);
                                         --key-from shares the key another tenant holds, opened in the engine,
                                         --max-users caps its users (default 250; Google's Business cap is 300),
                                         --role: clients' domains (default) or a pod's network companies — never
                                         both, and a network one is out of the default pool; --default-pool no
                                         takes only domains approved into it with --tenant. --org: an agency's own
                                         Google customer in our partner account, fenced to that organisation, its
                                         domains taken in at once (tenant take); none is ever bought or moved into
                                         it (docs/decisions/agency-tenants.md)
  tenant take <id>                       an agency's own tenant: the verified domains its Google holds become the
                                         agency's in the engine, ready for mailbox orders (bh mailbox order), on the
                                         project whose mailboxes send from each, else the agency's own; one another
                                         organisation sends from, or one we bought, is skipped and said why. Run it
                                         again when the agency adds a domain in its Google (an admin)
  tenant delegate <id> [--dry-run]      an agency's own tenant: its mailboxes connected by signing in, on the domains
                                         taken in, reach Gmail through our service account's delegation instead; each
                                         moves once Google gives its token and Gmail opens, a disconnected one comes
                                         back (paused if it was never connected here), and one another organisation's or Google refuses is skipped and said
                                         why, which stays on the mailbox (its reason, mailbox.delegation_refused) (an admin)
  tenant update <id> [--status active|paused] [--max-domains <n>] [--max-users <n>] [--default-pool yes|no]
                     [--role clients|network] [--admin-email <e>] [--key <file>] [--seat-usd <n>]   (an admin); --seat-usd is what
                                         a mailbox's seat costs a month, which Spend counts
  tenant add --provider microsoft --name <n> --tenant-id <directory id> --client-id <app id> --key <private key PEM>
             --cert <certificate PEM> [--admin-email <e>] [--max-domains <n>] [--role clients|network]
             [--default-pool yes|no]
                                         a Microsoft 365 tenant: the app's certificate is proved against Graph and
                                         Exchange before it is kept; --admin-email records its administrator (an admin)
  tenant seats <id> --provider microsoft   its licences: bought and used; new mailboxes wait for a free one
  tenant update <id> --provider microsoft [--status active|paused] [--max-domains <n>] [--default-pool yes|no]
                     [--role clients|network] [--admin-email <e>] [--seat-usd <n>] [--pax8-subscription <id|none>]
                                         --pax8-subscription: a tenant bought through Pax8 has its seats bought by
                                         setting that Pax8 subscription's quantity, not on an Azure bill
  tenants cleanup                        the users our Google tenants pay for that may be let go: a mailbox archived,
                                         paused a month or more, or two weeks old with no lead's email sent, and users
                                         the engine does not know nobody signed in to for a month; nobody on a company's main
                                         domain (its workplace mailboxes) or on the tenant's own domain is named. The engine deletes none by itself:
                                         an archived mailbox's with bh mailbox delete-user, any other in the Google Admin
                                         console (an admin; #home-alerts counts them on the 1st of each month)
  tenant users <id>                      every user Google holds in a Google tenant, last sign-in, and the mailbox
                                         or order the engine holds of it; ones it holds nothing of come first,
                                         the longest unused first: where seats are freed (an admin)
  tenant console-login <id>              sign in to the Google Admin console through the console service's IP,
                                         so it can do DKIM (an admin; #home-alerts says when it is needed again)
  tenant console-credentials <id> --email <admin> [--totp]   the login the console service signs in with by
                                         itself when Google drops its session; asks for the password (and with
                                         --totp the authenticator secret) hidden, or reads them from stdin, one a
                                         line. --remove forgets it (an admin)
  tenant console-retry <id>              sign in with the stored login on the next pass, not hours after a failed try
  meetbot                                the meeting host bot: signed in or not, last seen, what went wrong (an admin)
  meetbot login                          sign the organizer in through the bot's own IP (a window opens; an admin)
  meetbot credentials --email <organizer> [--totp]   the login the bot signs in with by itself when Google
                                         drops its session (asks the password, and the authenticator secret)
  meetbot retry                          sign in with the stored login on the next pass, not hours after a failed try
  agent runs [--limit <n>]               the server agent's runs: what was waiting, outcome, cost, summary
  agent show <run-id>                    one run with its prompt and transcript
  agent run                              queue a run for the waiting work now (a person only)
  agent cancel <run-id>                  stop a queued or running run (a person only)
  agent on | agent off                   the project's switch: whether the engine starts runs by itself
  warmup review <domain> <google|microsoft> <open|release> --reason "<why>" --project <slug>
                                         An admin holds new emails and automatic mailbox moves for this
                                         project domain and recipient side, or releases that review.
                                         warmup status lists earlyPlacementWarnings, placementWarnings and placementReviews.
  warmup status                          the seeds, and each mailbox's ladder, notes and placement. Warm-up is
                                         always on: every mailbox climbs the thirty-day ladder on our own seeds —
                                         three days of warm-up alone, a trickle of 1–3 outreach a day to day 14,
                                         then about a quarter more a day, 4 to 92, beside 15 notes (every other one
                                         the project's copy); warmed past its 30th day, it keeps 8 notes a day
                                         going. Notes in spam are said and stop nothing; under 10% in the inbox at
                                         Google or Microsoft the engine holds the domain's outreach to that side's leads.
                                         Per mailbox: today's rung, the warm-up due
                                         by now, placement tests today (they count against the daily limit, not
                                         the rung), why it is behind (behind.why), and its domain's mail-health
                                         state and issues; pool: what the seed network carries today, and why
                                         it does not grow when short (held)
  warmup notes <domain> neutral|copy --reason <t>   what one sending domain's warm-up notes carry: neutral
                                         never carries the project's copy (as many notes, each neutral), for a
                                         domain whose copy lands in spam while neutral notes reach the inbox;
                                         copy is the default again. warmup status lists neutralDomains (a person only)
  warmup seeds                           our own seed organisations, Google and Microsoft 365: seeds held and
                                         ready, today's notes, the last week's spam and tabs (an admin)
  warmup seeds <admin email> [--count <n>]   adds an organisation lent to us, or tends it again: the engine keeps
                                         n seed users of its own there (default 4), in the home-seeds unit, on its
                                         domains; its Admin console grants the WARMUP_SEED_KEY service account
                                         domain-wide delegation first. One pool serves every mailbox; the list
                                         shows what the warming mailboxes want of it against 70% of its caps
  warmup grow [--max-microsoft <n>]      the ceiling on Microsoft 365 seed tenants (bh microsoft-seeds) the engine
                                         has made in all, those made by hand included; under it the engine orders
                                         what the network's daily decision gives Microsoft, one at a time, at most
                                         ten a day and two being made, in your name; 0 stops it (platform admin)
  warmup grow [--max-orgs <n>]           the ceiling on Google seed organisations of ours the engine orders by
                                         itself when the seeds cannot carry the warming mailboxes: daily, enough
                                         for the want two weeks out and a tenth more, Microsoft tenants first
                                         while under half the seeds and Google for the rest, at most ten a day
                                         and twenty being made at once, in the name of whoever set it; 0 stops
                                         it (an admin)
  warmup let-go <admin email> --reason <t>   lets one Google seed organisation of ours go from the warm-up: paused,
                                         its seeds retired; its users stay in Google until a person suspends it in
                                         Partner Sales Console (platform admin)
  warmup observers [--days 14]           the observer seeds, which never act on a note: how many each side has,
                                         and where their first-contact notes landed over the days, the share in
                                         spam by sending domain and by week of the domain's age (platform admin)
  warmup clients                         the Google seed organisations' clients: WARMUP_SEED_KEY's and the new
                                         ones, each with the organisations it serves and those moving to it,
                                         the split and its read-out date, the moves not done and what holds
                                         each (platform admin)
  warmup clients add <name> --key <file|->
                                         keeps a new seed client: a service account in a Google Cloud project of
                                         its own (Admin SDK and Gmail APIs on), its JSON key read from the file
                                         or stdin, sealed; Google is asked its client id (platform admin)
  warmup clients split [--share 50]      draws that share of our ready seed organisations at random and moves
                                         each to a new client in turn; the console service grants it, the
                                         engine proves the grant, then the organisation names it. Once 90% have
                                         moved, the domains that start warming draw a side at the same share
                                         and write to Google seeds of that side only (platform admin)
  warmup clients move <domain> --to <client> | --cancel
                                         moves one seed organisation to a client (a pilot before the split),
                                         or cancels its pending move (platform admin)
  warmup browser                         seeds in a browser: the split's organisations on each side, how many
                                         sign in by single sign-on and what holds the rest, the last day's
                                         visits, notes opened and rescued in the browser, those done through the
                                         API after all, the notes in spam waiting for a visit (spamWaiting) and
                                         the ones the API rescued instead (spamByApi), why Gmail said those
                                         found in spam over seven days were there (spamReasons: sender_reputation,
                                         blatant_spam, and the words not classified yet), and the domains on each
                                         side (platform admin)
  warmup browser split [--share 50] [--redraw]
                                         draws that share of our ready seed organisations for the browser (within
                                         each side of the clients' split), the rest kept on the API; the console
                                         grants each the SSO scope, the engine sets up its own identity provider,
                                         and once a working day the console rescues in Gmail the notes in spam of
                                         each seed that has any. Once 90% sign in by SSO, the domains that start warming draw a side
                                         and write to Google seeds of that side only. --redraw draws it again
                                         while no seed has been visited (platform admin)
  warmup browser outlook [--share 50]    draws that share of the Microsoft 365 seed tenants not in the split yet
                                         for the browser, the rest kept on the API: each browser one's seeds'
                                         domain is federated to its own identity provider, and once a working day
                                         the console reports the notes in Junk Email of each seed that has any as
                                         not junk in Outlook on the web (platform admin)
  warmup browser release <address>       a person signed in as the seed and answered Google's "Verify it's
                                         you" (wantPerson in bh warmup browser): it is visited again
                                         (platform admin)
  warmup ladder-trial                    trials of a gentler ladder for new domains: each arm's domains, outreach
                                         and warm-up a domain a day and first contacts in Google seeds' spam by
                                         domain week, the measure over days 21–41, and the leads' reply rate
                                         (platform admin)
  warmup ladder-trial start [--assign-days 28]
                                         for n days the engine draws every new domain of ours, once a day, to the
                                         gentle ladder (half the outreach over its first six weeks) or the usual
                                         one, kept even within each project; it ends the trial at its read-out,
                                         six weeks after the last domain drawn
  warmup ladder-trial end [--reason <text>]
                                         ends the running trial: its gentle domains climb the usual ladder again
  warmup gateway-trial                   trials of a mailbox's day for leads behind Proofpoint and Mimecast: each
                                         arm's mailboxes and outreach a mailbox a day, and by provider the emails
                                         sent, refused as blocked, and the threads answered by hand and by rule
                                         (platform admin)
  warmup gateway-trial start             draws every mailbox that wrote to such leads over the last fortnight to
                                         two arms, kept even within each project; for four weeks one writes them
                                         only among its first twenty outreach emails of the day
  warmup gateway-trial end [--reason <text>]
                                         ends the running trial: its capped mailboxes write to them as ever
  warmup sending-seeds                   seed organisations of ours, on Google or Microsoft 365, whose domain
                                         also sends for projects while every seed of theirs stays a seed, each with its
                                         mailboxes, what it waits for, the organisation that holds it, the project
                                         it is on and where its domain forwards: all of them for a platform admin,
                                         an organisation's admin those it holds
  warmup sending-seeds enable <domain> [--senders 4]
                                         makes a seed organisation a sending one: its seeds are kept when its
                                         domain sends, no mailbox on it writes to them, each answers at most 5
                                         notes a day; the engine then makes a mailbox on each of its oldest ready seeds (1 to 6),
                                         warming through the Gmail API until a project has them (a Microsoft
                                         tenant's through Graph, always)
  warmup sending-seeds disable <domain>  makes it a plain one again; refused while an organisation holds it or a
                                         mailbox of ours is on its domain
  warmup sending-seeds give <domain>... --org <slug> [--file <json|jsonl|->] [--dry-run]
                                         gives them to one organisation: its admins put them on its projects,
                                         and no other organisation uses them (platform admin)
  warmup sending-seeds take <domain>... [--file <json|jsonl|->] [--dry-run]
                                         takes them back from their organisation; refused while one is on a
                                         project (platform admin)
  warmup sending-seeds assign <domain> --project <slug> [--redirect <url>]
                                         puts one on a project of the organisation that holds it, whole: its senders
                                         write for the project, its mailboxes leave through the project's egress,
                                         and its domain forwards to --redirect, or where most of the project's
                                         domains forward (platform admin or an admin of that organisation)
  warmup sending-seeds release <domain>  gives it back to the organisation once none of its senders writes for
                                         the project; the forward goes
  warmup seeds <admin email> --provider microsoft --name <n> --tenant-id <directory id> --client-id <app id>
      --key <private key PEM> --cert <certificate PEM> [--count <n>] [--egress <host name|none>]
      [--pax8-subscription <id|none>]
                                         adds a Microsoft 365 seed tenant of ours (never a sending one), proved
                                         against Graph and Exchange first: the engine keeps n users of department
                                         home-seeds on its own domain (default 4), licensed with Exchange Online
                                         (Plan 1) — bought on the tenant's bill when none is free; a lower count
                                         takes the retired seeds' licences off and lowers the bill where Microsoft
                                         allows. Answers leave only through --egress, an egress of a group of up
                                         to five seed tenants that nothing of our sending holds; without one they
                                         are not sent. Without
                                         --key and --cert, tends it again, --count and --egress changed (an admin);
                                         --pax8-subscription: one bought through Pax8 has its seats bought there
  agent stats [--hours <n>]              across projects: runs, cost, queued / running, wait from reply to run
  placement [--days <n>]                 inbox placement on our own seeds, per environment, over the last days (an admin)
  placement seeds                        the seed mailboxes: environment, status, last note
  placement room [--days <n>]            each environment's seeds against the notes they took a day, ours and
                                         partners', and partners' notes turned away for room: when to add seeds
                                         (platform admin; 14 days unless said)
  placement seed connect --env google|m365|m365_defender|m365_proofpoint
                                         the URL to sign in to as the seed; it is only ever read (an admin)
  placement seed add <address> --env google|m365|m365_defender|m365_proofpoint
                                         a mailbox of a seed tenant the engine reads as a whole (domain-wide
                                         delegation, the tenant's app) made a seed, no sign-in (an admin)
  placement seed activate|suspect|archive <id>   put a seed back in the tests, set it aside, or retire it (an admin)
  placement grow                         each environment's ceiling on the seeds the engine adds by itself when
                                         short of room, its seeds, and the seeds it ordered this month (an admin)
  placement grow <environment> --max-seeds <n> | --off   let the engine grow an environment to n seeds, buying a
                                         seat each in its seed tenant; --off stops it (an admin)
  placement test <our address> [--per-environment <n>] [--env google,m365,m365_defender,m365_proofpoint]
                                         notes from that mailbox to n seeds in each environment, or in those
                                         named (default 1; Defender and Proofpoint from a Google mailbox only),
                                         queued and sent at the mailbox's own pace; they count toward its
                                         daily limit; once a week a mailbox, whoever asks, and 40 notes a
                                         week for a project's mailboxes together
  placement cancel <test-id> [--env <environments>]   a person's test's notes not sent yet, cancelled
                                         (those in the environments named); a test that sent none does not
                                         count toward the week, nor do its notes toward the 40
  placement show <test-id>               a test's notes: verdict, folders, filter scores
  placement detections --since <ISO> --until <ISO>   Microsoft decisions on this project's copy and mailbox tests
                                         to registered Microsoft seeds, up to an hour and 100 tests, end excluded
  placement google-reasons --project <slug> --domain <sender-domain> --since <ISO> --until <ISO>
                                         Gmail classifications for this project's Google senders on one domain
                                         (platform admins). First-contact warm-up to Workspace seeds and Google
                                         placement and manual tests. Up to 48 hours, end excluded.
  placement detections | google-reasons  Add --watch --domain <sender-domain> to either report to read only
                                         first-contact warm-up including mailbox seeds (platform admins).
                                         Same time limits. A missing receiving report leaves the reason unknown.
  placement look <seed address> --message-id <id>   where one message sits in a seed, e.g. a step sent
                                         there with bh copy test: verdict, folders, filter scores
  placement look <seed address> --from <address> [--days <n>]   the same for everything that sender sent
                                         the seed in the last days (3), e.g. a calendar invitation (an admin)
  placement digests <seed address> [--days <n>] [--all]   the quarantine digests a seed received (2 days),
                                         as text; --all lists every envelope instead, each marked digest or not
                                         (an admin: a seed's mail is every organisation's)
  placement mailbox <our address> [--days <n>] [--limit <n>]   its rate per environment over the days (30) and
                                         the notes behind it: kind, seed, subject, body, verdict, scores; its
                                         warm-up notes to our warm-up seeds and where they landed; its hold
  placement domain <domain> [--days <n>] [--limit <n>]   the same for every mailbox on a domain, and hold:
                                         each side's seeds as the seed hold reads them (5 days, Google first notes).
                                         state slipping is not "outreach held": between holdsBelow and climbsFrom
                                         nothing stops; bad (below holdsBelow) holds outreach; means says which
  placement codes [--days <n>] [--env m365|m365_defender|m365_proofpoint] [--source sfs|eng|atp|field|detection]
                  [--code <code>] [--moved]   Microsoft's codes on the notes of the last days (30): Junk with and
                                         without each, where seen, its meaning, new or moved on the last day (an admin)
  placement codes meanings               every code meaning read so far (an admin)
  placement code <source> <code> --meaning <text> --confidence documented|inferred|unknown [--evidence <text>]
                                         set what a code means; N or x stands for a varying digit (an admin)
  egress list                            the egresses mail leaves through: name, address, region, status, the
                                         projects, mailboxes and warm-up seed tenants on each (an admin;
                                         docs/decisions/sending-identity.md); an egress of seed tenants carries
                                         up to five of them and nothing of our sending (bh warmup seeds <admin>
                                         --egress <host name>)
  egress add <host name> --ip <ipv4> --proxy - [--region <region>] [--spare|--for-seeds]
                                         --proxy - reads http://user:pass@host:port from stdin (or asks, hidden)
                                         a host whose reverse DNS is <host name>, reached through its CONNECT proxy
  egress seeds <id> [off]               keeps the egress for the next group of Microsoft seed tenants' answers
                                         (out of the spares; never our sending's); the engine starts the next group
                                         there once the groups that have one are full (platform admin)
  egress active|spare|retire <id>        put an egress in use, set it aside as a spare, or retire it
  egress region <id> <region|none>       the cloud region the egress's address belongs to
  egress regions                         each region with the addresses the cloud lets us hold there
  egress quota <region> <addresses>      record a region's address quota as the cloud granted it (a new region too)
  egress assign <host name|none> --project <slug> | --company <name|id> | --mailbox <address>
                                         a client's mail, an agency company's, or one mailbox's, leaves through that
                                         egress (none: the engine's own address; for a mailbox, back to its project's
                                         or company's); a company's egress is its own
  linkedin                               this project's LinkedIn accounts, with today's invites and messages;
                                         notesOffUntil: LinkedIn's custom-note limit reached, invitations go
                                         without their note until then
                                         invitesLimitedUntil: LinkedIn refuses its invitations (its limit on
                                         them), they rest until then and messages go
                                         messageWaitingSince: a message arrived then and is not read yet;
                                         readingWaits: why its inbox waits to be read, once a message waits
                                         over an hour or none was read in six
  linkedin available [--workspace main|legacy]   accounts linked in Unipile that no project has attached
                                         (legacy: legacy BH's Unipile workspace, production only)
  linkedin cleanup                       (a platform admin) the LinkedIn accounts we pay Unipile for that do nothing:
                                         in Unipile and attached to no sender, archived here and still in Unipile,
                                         disconnected a week or more, paused two weeks or more, active and nothing
                                         sent for two weeks or more; with what they cost a month (both workspaces)
  linkedin connect <unipile-account-id> [--sender <id>] [--invite-limit <n>] [--message-limit <n>] [--workspace main|legacy]
                                         attaches it to the sender named like its owner unless --sender;
                                         legacy: an account of legacy BH's Unipile, kept with its id and chats
  linkedin invite --sender <id>          a link for the sender's owner to sign in to their LinkedIn without
                                         access to the tool; a disconnected account is signed in again
  linkedin update <id> [--invite-limit <n>] [--message-limit <n>] [--delay-min <s>] [--delay-max <s>] [--status active|paused|archived]
       [--reason <t>]                    with --status paused|active: why, kept in bh linkedin history with who
                                         paused or resumed it
       [--ramp yes|no]                   yes: invitations climb again from 5 a day, starting now; a profile we
                                         made climbs from 5 a day when its first 14 days end, yes or no
       [--withdraw-after <1-30>]         withdraw its invitations still unaccepted after that many days where their
                                         step sets none (30 by default, never off; never one sent by hand; a person only)
  linkedin update <id> --sender <id>    (a person) moves a project's account attached to the wrong sender to another
                                         of the project's, while no lead, chat or strategy is on it yet
  linkedin settle-archived <id> [--dry-run]   (a person) the live leads of an account archived for good: one that
                                         sent nothing on LinkedIn goes on with another active account of its
                                         sender, the others' unsent LinkedIn steps are skipped so they complete after
                                         their last email; the engine does it by itself for accounts archived from
                                         8 Dec 2026, so this is for one archived before
  linkedin withdrawals [<id>] [--days <1-30>]   the invitations the engine will withdraw from the account (each
                                         of this project's without <id>), any lead and age, oldest first, and the days
                                         the backlog takes at about 40 a day, asking LinkedIn nothing;
                                         --days: as if the account were set so
  linkedin pages <id>                    the company pages the account's owner manages: a post can go out as one
  linkedin posts [--status scheduled|publishing|published|failed|cancelled]   this project's posts, by time
  linkedin post --file <json|jsonl|-> [--dry-run]   schedules posts, all or none; the engine publishes each at its
                                         time, then its first comment, as the same author
                                         [{"linkedinAccountId","publishAt","text","pageId","firstComment","images"}]
                                         publishAt names its offset (2026-10-22T09:00:00-04:00); without pageId the
                                         post is the owner's own, refused unless profile posts are on for the
                                         account (bh linkedin profile-posts); an @ before a name is a mention;
                                         images: 1 to 9 PNG or JPEG paths (the file's folder unless absolute),
                                         each at most 5 MB and 6012 px a side, shown in that order
  linkedin post cancel <post-id>         a scheduled post is not published
  linkedin accounts <org>                the organisation's LinkedIn accounts: managed ones with their IP, login,
                                         sign-in and owner, and hosted-link ones
  linkedin create <org> --sender <id> [--country <US>] [--owner <user id>] [--invite-limit <n>]
       [--sign-up [--first <n>] [--last <n>] [--email <address>]]
                                         (an organisation admin) a managed account: an IP of its own in the sender's
                                         company's country, for good; --sign-up: still to be made on LinkedIn, with a
                                         password the engine makes and, for a company's person, their workplace mailbox
  linkedin show|history <id>             one account; what was done to it (the id bh linkedin or bh linkedin
                                         accounts prints, for a project's sender's account too)
  linkedin requests <id> [--day <YYYY-MM-DD>]   what it asked LinkedIn: 14 UTC days' totals with each
                                         operation's count, and the day's requests one by one (today by default)
  telegram                               this project's Telegram accounts: a sender's own Telegram, written to
                                         only for people it already knows (docs/decisions/telegram.md)
  telegram connect --sender <id> [--org <slug>]   a link for the sender's owner to link their Telegram (a QR code
                                         from the phone, Telegram → Devices); --org: an agency sender's, in Admin
  telegram invite --sender <id>          a link (7 days, once) for the sender's owner to link their Telegram
                                         without access to the tool; a disconnected account is linked again
  telegram reconnect <id>                a link to link a disconnected account again, as the same account
  telegram update <id> [--message-limit <n>] [--delay-min <s>] [--delay-max <s>] [--status active|paused|archived]
                                         at most 100 a day, delays at least 20 s
  telegram peers <id> [--search <text>] [--unmatched] [--set-aside] [--refresh]   the people the account
                                         already talks to, the latest first, and the contacts each is;
                                         --refresh: reads its chats now
  telegram match <peer-id> --contact <id>     says which contact the peer is (the account may write to them)
  telegram unmatch <peer-id> --contact <id>   takes it back
  telegram set-aside <peer-id> [--undo]  never offered, never written to (family, friends)
  linkedin login <id> [--username <address>] [--totp]   stores its LinkedIn login, sealed (password and key hidden)
  linkedin sign-in <id> [--browser]      signs it in to Unipile on its own IP now (the engine also does, every 6 h);
                                         --browser: with the session its remote browser holds
  linkedin checkpoint <id> [--code <c>]  the code LinkedIn asked for; no code waits for an approval in the app
  linkedin code|password <id>            its authenticator code now, or its password (both recorded)
  linkedin start <id> [--undo]          (an organisation admin) starts its work in BH's browser, once its ID check
                                         is done and, where BH keeps the login, two-step sign-in is on with BH's key:
                                         its warm-up, and its outreach once leads are enrolled; --undo: back to doing
                                         nothing
  linkedin welcome-done <id> [--undo]   LinkedIn's welcome pages after its sign-up done by your word (finished in the
                                         browser where BH did not see the feed); --undo: BH waits for the feed again
  linkedin created|verified <id> [--owner <user id|none>] [--undo]   marks it made on LinkedIn, or through its checks
                                         (verified: the engine then signs the ID check's phone out, as devices does)
  linkedin password-change <id>          (an organisation admin) its LinkedIn password changed in its browser to a new
                                         one the engine makes and keeps sealed, every other session left signed in
                                         (Unipile's too); due 7 days after it is marked verified, one a day at most
  linkedin devices <id>                  (an organisation admin) the engine signs the ID check's phone out in its
                                         browser: on LinkedIn's Where you're signed in, every session that is not the
                                         browser's own nor on the account's IP, one by one (never Sign out of all
                                         sessions: that ends Unipile's), and records it; anything unexpected stops it,
                                         saying why, for you to finish by hand; phone-signed-out <id> records that
  linkedin two-step <id>                 (an organisation admin) the engine sets LinkedIn's two-step sign-in up with BH's
                                         own authenticator key in its browser: where it is on with the person's phone (a
                                         CLEAR ID check does that), Turn off first; then Set up, Authenticator app, the
                                         password and the emailed code typed where asked, the key read and a code from
                                         it typed, and it checks LinkedIn shows it on before the key is the account's; a
                                         code from the phone, a phone number, an approval in the app or anything
                                         unexpected stops it, saying why; due the day after the ID check on accounts BH
                                         made, one security change a day at most
  linkedin chats <id>                    (a managed account) the chats where someone who is not its lead wrote last
                                         (two weeks at most), with who they are and the latest messages, and the
                                         answers left today (three a day) — to warm it up
  linkedin answer <id> --chat <chat-id> --text <t>
                                         answers in a chat bh linkedin chats showed: in its working hours, within its
                                         answers a day, 2-500 characters, no link, hashtag or mention
  linkedin profile <id>                  (an organisation admin) a managed account's profile after LinkedIn's ID check:
                                         what BH knows of its person (name, job title, company, city), the facts an
                                         admin gave, the headline, About, skills and current job's description, the
                                         words in them that read as AI, and whether the step is done. Write them by
                                         the linkedin-profile skill and show them to your person before you keep them
  linkedin profile <id> [--headline <t>] [--industry <t>] [--about <t>] [--skills "<a, b>"] [--facts <t>]
                     [--job-description <t>] [--file <json|->]
                                         keeps the words; --file holds {"headline","industry","about","skills",
                                         "jobDescription","facts"}, a field left out stays (220 characters, 2,600 for
                                         the About, 2,000 for the job's, 10 skills; the industry one of LinkedIn's,
                                         its closest named when it is not)
  linkedin profile <id> suggest [--facts <t>]   BH suggests the headline, industry, About, skills and job description in
                                         one model call from the job title, company and its site, city and facts; it
                                         replaces the words it has
  linkedin profile <id> fill [--by clicks|calls] [--dry-run]
                                         BH puts the headline, About and skills it keeps into LinkedIn in the
                                         account's open browser, signed in, after LinkedIn's welcome steps, the
                                         industry picked where LinkedIn's Edit intro has none; the step is done once
                                         all went in. --by clicks (the default) types them as a person types, each
                                         part on its own form, saved; --by calls sends each form's own Save as
                                         LinkedIn's page sends it, from inside that page, the skills one by one into
                                         the Skills section by LinkedIn's id (the About's top skills left as they
                                         are); --dry-run (calls) opens the forms and saves nothing, its history saying
                                         what each Save would send. With a job description kept, the job at the
                                         person's company gets it on its Edit role, with the job title, Full-time,
                                         Remote and the profile's city where it has none, Notify network off; company
                                         and dates never change. It answers as it starts; its history
                                         (bh linkedin history <id>) says each part as it goes
  linkedin profile <id> done [--undo]    the profile step done by your word (the person wrote it in the browser),
                                         or open again; optional, after the ID check, never in another step's way
  linkedin profile <id> skip [--undo]    the profile step skipped for now: the setup goes on, the step stays to
                                         come back to; --undo takes the skip back
  linkedin profile-posts <id> on|off     (a person) posts on its owner's own profile allowed, or not: off, it posts
                                         only as the pages they manage
  linkedin through <id> [--outreach unipile|browser] [--warmup unipile|browser]
                                         (an organisation admin) what does its outreach (profile views, invitations and
                                         their withdrawal, messages, reading replies and accepted invitations) and its
                                         warm-up (feed, likes, comments, accepting invitations): Unipile, while it is in
                                         Unipile, or BH's browser, refused until BH's browser does that work; each
                                         change is kept in its history; no flag: as it is set
  linkedin warmup <id> [--likes-a-day <0-10|default>] [--comments-a-day <0-3>] [--topics "<a, b>"]
                                         (an organisation admin) what a managed account does by itself each day: likes
                                         (connections' posts first, else its feed; default: 2 or 3), comments your own
                                         Claude writes, the topics its feed is searched for; no flag: as it is set
  linkedin warmup <id> [--invites-a-day <0-10|default>] [--invites-weekend <0-5|default>]
       [--invite-weeks <0-12|default>] [--invites-a-week <10-200|default>]
       [--invite-withdraw-days <7-60|default>] [--invite-pause-below <0-100|default>]
       [--invites now|resume]
                                         (an organisation admin) its network invitations: a few a day to people
                                         LinkedIn suggests on its My Network page, apart from its invitations to
                                         leads, from the day its warm-up starts; only through BH's browser. A
                                         random 0 to --invites-a-day each weekday (default: 5, and 10 by itself once
                                         its ID check is done and four weeks went well: 28 days since the first, 40%
                                         accepted, nothing held back by LinkedIn in 14 days; a person may set more
                                         than 5 only then; 0: none), 0 to --invites-weekend a Saturday or Sunday (2),
                                         for --invite-weeks (default: no end); no
                                         more once its invitations of both kinds in 7 days reach --invites-a-week
                                         (80); one unanswered --invite-withdraw-days (21) withdrawn; stopped when
                                         fewer than --invite-pause-below percent (30) of the last 20 were
                                         accepted, and --invites resume starts them again; --invites now sends one
                                         more to someone LinkedIn suggests, whatever the day planned, within about
                                         20 minutes and the same limits (bh linkedin history <id> says how it went)
  linkedin warmup <id> --start now|default
                                         (an organisation admin) a profile BH made keeps its warm-up quiet in its first
                                         14 days (warmup.quietUntil); now: its likes, comments and answers start now,
                                         default: back to its 14th day. Its invitations wait for the 14 days and
                                         their ramp either way, and its likes come from its feed to day 30; kept in
                                         its history
  linkedin feed <id>                     the posts a comment may go under now, with their text, and the comments left
                                         today (two LinkedIn requests)
  linkedin comment <id> --post <post-id> --text <t> [--url <post url>] [--author <name>]
                                         comments under a post bh linkedin feed showed: in its working hours, within
                                         its comments a day, 15-300 characters, no link, hashtag or mention
  linkedin owner <id> <user id|none>     who works in its browser
  linkedin open <id> [--chrome <path>]   its browser on this computer: your own Google Chrome through its IP, with
                                         its cookies (an organisation admin); close the window when done and the
                                         cookies go back. For what the remote browser cannot pass (sign-up's captcha)
  linkedin browser <id> [--close]        opens its remote browser on the server (or answers the one open): the open
                                         browser the steps below work in, the one the web app shows; --close closes
                                         it, its cookies kept (bh linkedin open is refused while it is open)
  linkedin call <id> <path> [--goto <page>]   (an organisation admin) one read of LinkedIn's own API (/voyager/api/…)
                                         made from inside its LinkedIn page in the remote browser (opened, signed in,
                                         first): the page's cookies and headers, no imitation; --goto opens a LinkedIn
                                         page first (not another person's profile). Answers LinkedIn's status and
                                         body; logged in bh linkedin requests as CALL
  linkedin calls <id> --page <page>      (an organisation admin) opens a LinkedIn page (/messaging/) in its remote
                                         browser, waits a few seconds, and lists the requests of LinkedIn's API the
                                         page made: which endpoints and queryIds LinkedIn's own page uses now
  linkedin look <id> [--page <page>] [--press <selector>]... [--type-into <selector> --type <words>] [--out <dir>]
                                         (an organisation admin) reads what a LinkedIn page is made of in its remote
                                         browser, saving nothing: goes to --page (its own profile and its edit pages
                                         too), presses up to three buttons that open a dialog (a Playwright
                                         selector each, such as 'role=button[name=/Edit about/i]'; never one that
                                         saves, sends or deletes), types --type (one line, 40 characters at most)
                                         into the field --type-into names, to see what LinkedIn suggests for it,
                                         and answers the dialog on top, else the page's main part, as its
                                         accessibility tree and its HTML; the field is emptied again after; --out
                                         writes them to <dir>/look.aria.yaml and <dir>/look.html
  linkedin fill <id> --form sign-up|sign-in|add-email|password|welcome
                                         (an organisation admin) the engine fills a form in its open browser with what
                                         it keeps: sign-up and sign-in from its login (and its name), add-email its
                                         mailbox on LinkedIn's Email addresses, password where LinkedIn asks for it
                                         again (pressing nothing), welcome the steps after the sign-up (location, job);
                                         a field LinkedIn has moved is left for a person
  linkedin email-code <id>               (an organisation admin) types LinkedIn's latest emailed code (last 10 minutes,
                                         from its mailbox) into its open browser; looks while it arrives, answering
                                         within about half a minute what became of it (typing.done); when the page
                                         has no field for it, prints the code (typing.code) to type in yourself
  linkedin id-check <id>                 (an organisation admin) opens LinkedIn's verification page in its open browser,
                                         signed in, and presses Verify your identity (the web app's Start ID check);
                                         answers whether it pressed
  linkedin email-link <id>               opens LinkedIn's latest link to confirm an added address (last 30 minutes,
                                         from its mailbox) in its open browser, on its own IP
  linkedin phone <id> --rent             (an organisation admin) rents it a US mobile number of its own at TextVerified,
                                         renewing monthly, for LinkedIn's texts; only on a US IP, one live number each
  linkedin phone <id> --stop-renewal     (an organisation admin) stops its number renewing at TextVerified: it stays
                                         its own, taking LinkedIn's texts, until its paid month runs out
  linkedin phone-number <id>             types its number into LinkedIn's phone form in its open browser and sends it,
                                         then types the code LinkedIn texts to it
  linkedin phone-code <id>               types LinkedIn's latest texted code (last 10 minutes) into its open browser,
                                         answering as email-code does: the code itself when the page has no field
  linkedin texted-code <id>              shows LinkedIn's latest code texted to its number (last 10 minutes), typing
                                         nothing: a person types it in themselves (an organisation admin)
  linkedin mail <id> [--since <time>] [--limit <n>] [--whole]
                                         (an organisation admin) the emails LinkedIn sent to its own mailbox since
                                         --since (a date or an ISO time; a week back by default), newest first, at
                                         most --limit (20; 30 at most), Spam and Trash too: when, from, subject,
                                         where it lies and the start of its text (--whole: all of it), links left
                                         out; reads only, the history keeping who read them
  linkedin mailbox <id> --workplace      its LinkedIn codes read from its person's workplace mailbox (an account
                                         that was theirs before they joined a company; refused until it is
                                         connected); the address on LinkedIn itself is changed in its browser
  linkedin archive <id> [--undo]         any account bh linkedin lists, after a minute's undo window: signed out
                                         of Unipile for good (a managed one's IP never given again)
  linkedin verifier list|invite <org> [--email <a> --name <n>]   the people who verify the accounts given to
                                         them (bh linkedin owner): invited by mail, they sign in with Google at that
                                         address and see only those accounts, until each is verified
  linkedin verifier give <id> --email <a> [--name <n>]   gives the account to a verifier by their own address:
                                         one already of the organisation, or someone new (with --name), invited now
  linkedin verifier link <id> --email <a> | --verifier <user id> [--unlock]   a verify link to the account (24 hours) for
                                         a verifier, someone new named from their address or one already of the
                                         organisation; the account is theirs now, no invite goes: send the link
                                         yourself, and opened it mails them a code that signs them in; --unlock: an
                                         account LinkedIn restricted and wants its person's ID for again, verified or
                                         not: the same pages open to them until its browser is signed in again
  linkedin verifier resend|disable|enable <org> <user id>   the invite again (once a minute); stop them signing
                                         in (their sessions end), or let them again (an organisation admin)
  proxy list                             the LinkedIn IP pool: free, in use, failing, retired (the platform admin's)
  proxy add --country <US> --host <h> --port <n> --username <u> --provider <name> [--paid-until <YYYY-MM-DD>]
            [--usd-month <n>]           checked through itself first; the password is asked hidden; --usd-month
                                         is what it costs a month (4.00 unless given), which Spend counts
  proxy update <id> [--paid-until <date|none>] [--usd-month <n>] [--username <u>]   a new login is checked
                                         before it is kept
  proxy check|retire|unretire <id>
  inbox                                  replies waiting for triage, with the engine's classification
  answers [--all]                        what waits for your own Claude to write, across your projects: your leads'
                                         replies with no answer, answers and rewrites you asked for, threads a client's
                                         answer reached that nothing we sent since carries (bh question written when an
                                         earlier message did), follow-up copy (--all: every project you see)
  answers done <thread-id> --note <why>  what a person asked for there is done, or no longer wanted, with nothing to
                                         write in it (a colleague was written to in a thread of their own): it
                                         leaves the list, the note kept with what was asked (a person only)
  inbox test-send --from <our address> --to <our address> [--subject <t>] [--body <t>] [--reply]
                                         a test of the round trip: sends through the provider; the
                                         answer reaches the inbox only through the reader. --reply answers
                                         the newest message --to sent --from
  inbox placement --mailbox <our address> --message-id <id>   where it landed: INBOX, SPAM, a tab
  thread <id>                            the whole conversation, with our replies; "colleagues": the company's
                                         other leads still in a plan (inThread / inDraft: the thread or our
                                         waiting answer copies them)
  thread show <id>... [--file <json|jsonl|->]   the same for many (what bh inbox or bh threads answered, too):
                                         {"threads"}, read at once, never one by one in a loop
  thread pause-colleagues <id> [--only <enrollment-id,…>]   pause those still running or scheduled, reason
                                         colleague_replied; lead unpause lets one go on (a person only)
  threads [--status open|waiting|closed] [--stage <stage>] [--from <address|domain>] [--lead none|any] [--since <date>] [--limit <n>]
                                         the project's conversations, newest first, those with no lead too;
                                         --from: anyone in it wrote from that address or domain. --stage: an
                                         inbox folder (reply, draft, waiting = Waiting on them, meeting, closed…);
                                         --status waiting is the thread's own: we wrote last, or only a bounce or
                                         an auto-reply came back
  threads close --note <why> (--ids <id,…> | --file <ids.txt> | the filters above)   closes each as thread
                                         close does; with filters, every conversation they list
  thread forward <id> --to <address> [--messages <id,…>]   copies of what we sent in it, from its own mailbox,
                                         to a team address; each message goes once (a person only)
       [--whole] [--subject <t>] [--meeting]   the whole conversation, both ways, as one email (again on
                                         every ask); --subject: its subject (--whole implied); --meeting:
                                         titled from the thread's meeting (the lead, company, time in the
                                         lead's zone), its details above the conversation
  thread close <id> --note <why>         no answer needed: it leaves Needs reply until the lead
                                         writes again; the note says why, for whoever reads the
                                         thread later (again on a closed thread: replaces the note)
  thread reopen <id>                     takes "no answer needed" back
  thread exclude <id> --note <why>       no part of the outreach (the account owner's own LinkedIn chat a move
                                         brought in, a note between colleagues): the team's inbox keeps it, the
                                         client's Inbox does not list it and no figure counts its replies or
                                         its imported messages; again on one left out: replaces the note
  threads exclude --note <why> (--ids <id,…> | --file <ids.txt>)   the same for several at once
  thread include <id>                    takes that back: the client sees it and the figures count it
  thread not-our-lead <id> [--note <why>]   "Not our lead", as the web app's class picker: left out of the
                                         outreach as exclude does (note "Not our lead" unless given) and closed
  thread review <id> [--class <c>] [--note <t>] [--follow-up <yyyy-mm-dd>] [--return <yyyy-mm-dd>]
                                         every reply in it nobody reviewed yet is, as triage does one; --class goes
                                         on the newest (Home's settle a conversation without answering it); answers
                                         the ids reviewed, each taken back with triage undo
  thread attachments <message-id>        the files a message carried, read from its mailbox, then the pictures it
                                         shows in place (inline: true; a signature's logo, or a pasted photo that is
                                         the whole reply); a LinkedIn message's, kept with it (kept: false for a
                                         shared post, a card, or a file LinkedIn removed)
  thread refetch <message-id>            a LinkedIn message asked for again: its text, what it carried (files, a
                                         voice note, a sticker, a shared post), and bodyMissing when still empty
  thread attachment <message-id> <n> [--out <file>]   saves file or picture n (from the list) as bh-attachments/<message-id>/<n>-<its name>,
                                         or --out; never over a file already there
  thread stage <id> opportunity|proposal|won|lost|none   where the deal with its lead stands after they answered
  triage <message-id> [--class <c>] [--note <t>] [--follow-up <yyyy-mm-dd>] [--return <yyyy-mm-dd>] [--keep]
  triage undo <message-id>              take it back: an unsubscribe within 60 s, or back into the queue
                                         confirm or change what a reply means; no --class marks it handled;
                                         --follow-up goes with not_now, interested, meeting or question (refused
                                         for any other class): on that day its owner gets a task to follow up;
                                         --keep leaves it in To review for a person (a project rule) and no
                                         server run is given it again
  reply draft <thread-id> --body <text> | --body-file <path> [--note <for the approver>] [--send-at <iso>]
       [--approve-by <iso>] [--sender <id>] [--cc a@x.com,b@y.com] [--bcc c@z.com] [--subject <s>]
       [--reviewer <email>]              who approves it; its Slack notice goes to them (left out: you, when you
                                         draft in your own session; else whoever launched the lead's strategy)
                                         --subject sends it under that subject, exactly as written (left out:
                                         "Re: " and the subject of the lead's last message, never an auto-reply's,
                                         else of our last one; "" for that)
                                         --cc copies people in the open (left out: whom the lead's message
                                         copied, bh thread's replyCc, and the project's --reply-cc; "" for none),
                                         --bcc without the lead seeing them
                                         (left out: the project's, bh project update --reply-bcc; "" for none)
       [--attach <file>]…                 a file to send with it (repeat for more). Email: only in an answer to a
                                         lead who wrote in this thread (or, attached by a person, who met us,
                                         talked to us on a call or replied in another thread); never in an email
                                         plan step; PDF, PNG, JPEG, .docx, .xlsx or .pptx, at most 3, together
                                         10 MB from a Google mailbox or one on our own mail server, 2 MB from
                                         a Microsoft or other SMTP one. LinkedIn: PDF, PNG, JPEG, MP4 or
                                         .mov, at most 3 and 15 MB together. No macros, scripts or passwords
       [--slots <iso,iso> [--calendar <id>]]   the times it offers (from bh slots, or the thread's own): held with
                                         it while it waits and for 72 h once it is sent; dropped, they are let go
       [--to <address>] [--in-reply-to <message-id>]   whom it goes to, under which message of the thread (left
                                         out: whoever had written last as it was drafted, under their message,
                                         whoever writes after; a new version keeps the waiting draft's, and
                                         must name one once someone else wrote since; a lead whose address was
                                         replaced: their new one. to on the draft says it): someone a message there names — its writer, or whom it
                                         was written to or copied, such as a colleague the lead introduced in an
                                         email of its own. --to alone: under the newest message naming them;
                                         --in-reply-to alone: to whoever wrote it. Copies default to the rest of
                                         that message (the lead who introduced them). The thread's lead, and
                                         anyone our own messages there were written to or copied, may be named
                                         too: under our last message, copying nobody
       [--replace]                        a draft another person wrote waits in the thread: yours replaces it all
                                         the same, with its reviewer and held times (left out: refused, saying
                                         who drafted it and when). A new version of your own needs none
                                         An answer approved for the same --send-at that has not gone refuses a new
                                         draft (two would go): bh reply unapprove <id> first, yours its next version
       [--mailbox <address> | --sender <id>] [--reason <why>]   from another of the project's mailboxes than
                                         the thread's (its sender is off the project, its mailbox should not
                                         write): a thread there carries on this one, answering the lead's message
                                         (--sender: that sender's mailbox on the thread's domain, else their only
                                         one); the move and why go to the approver and the record (a person only)
  reply draft --contact <id> --subject <s> --body <text> | --body-file <path> [--mailbox <address>]
       [--to <address>] [--note …] [--send-at …] [--approve-by …] [--reviewer …] [--cc …] [--bcc …]
       [--attach <file>]… [--slots <iso,iso> [--calendar <id>]]
                                         a first email to a lead we have no email thread with (met on a call,
                                         sequence not started): opens a thread on the mailbox their plan writes
                                         from (--mailbox: another of the project's), approved and sent as an
                                         answer; --to: another address than the contact's, where the lead asked
                                         to be written (their info@), the lead still the contact (their answer
                                         lands in the thread, do-not-contact and --attach read the lead);
                                         refused when a thread exists (write in it); one whose first
                                         email never went (discarded, failed) is taken up, moved to --mailbox
                                         when it names another (refused while a draft waits there); --slots
                                         holds the times it offers, as an answer's are. --attach
                                         (a person only) only to a lead who knows us: a meeting, a call with a
                                         conversation, or a reply of theirs in any thread; else send a link
  replies [--status draft|approved|sent|failed|discarded]
  reply approve <id> [--body <final text>] [--cc …] [--bcc …] [--subject <s>] [--send-at <iso|"">]
       [--approve-by <iso|"">]           (a person only); --send-at "" sends it as soon as it may
                                         an email to a lead who never spoke with us (a missed-call note) is
                                         outreach: five a day go from a mailbox at once, the rest take what is
                                         left of its day or wait for the next send day (waits says so; replies
                                         --status approved: waitsUntil and lastError, until when and why)
       [--as-written]                     the brackets in it ("[first name]" in a sample shown to the lead) are
                                         meant, not a gap left to fill in; without it such an answer is refused,
                                         and one with braces ("{when}") always is
       [--allow-dnc --reason <why>]       it goes even to an address on do-not-contact: a compliance answer (a data-
                                         subject request, an erasure confirmed) to whoever wrote last in their own
                                         thread, copying nobody, no times; one per message of theirs; recorded, the
                                         entry stays. Without it an answer to someone on do-not-contact is refused:
                                         whom it goes to and everyone it copies, the thread's lead only when it
                                         goes to them
  reply discard <id>                     withdraws a draft, an approved reply not gone yet, or a failed one
                                         (the thread's answer task its approval closed opens again while nothing
                                         else answers the lead)
  reply retry <id> [--allow-dnc --reason <why>]   sends a failed reply again as it was, after the undo minute (a
                                         person only); --allow-dnc as for approve; a LinkedIn answer that may have
                                         gone is looked for in its chat first, an email or a Telegram one refused:
                                         look, then discard it or draft it again
  reply check <id>                       a failed LinkedIn answer looked for in its chat, sending nothing: found,
                                         it is recorded as sent; not found, it stays failed
  reply resend <id> --mailbox <address> --reason <why> [--subject <s>] [--send-at …] [--approve-by …] [--reviewer …]
                                         a sent answer the lead never received, again from another of the
                                         project's mailboxes: a new thread there, the same text and copies as its
                                         draft (--subject: left out, the one it went under), approved and sent as
                                         any answer (a person only)
  reply reschedule <id> --send-at <iso|now>   moves when a draft or an approved reply goes, same id (now: as
                                         soon as it may; an approved one: a person only)
  reply assign <id> --reviewer <email>   who approves a draft: its Slack notice goes to them, posted anew
  reply revise <id> --body <text> | --body-file <path> [--note <for the approver>] [--cc …] [--bcc …]
       [--subject <s>] [--send-at <iso|"">] [--approve-by <iso|"">] [--attach <file>]… | [--no-attach]
       [--to <address>] [--in-reply-to <message-id>] [--slots <iso,iso|""> [--calendar <id>]]
                                         a new version of a draft; --to/--in-reply-to address it to someone else
                                         in the thread as reply draft does, copying the rest of that message unless
                                         --cc says (left out: it goes where it went, and once someone else wrote
                                         after the message it answers it must say whom); --cc/--bcc replace its copies
                                         ("" for none),
                                         --subject its subject (left out: it keeps it; "" for the lead's own),
                                         --attach its files (left out: it keeps them), --no-attach takes them off;
                                         the same text with a new --note or time keeps the same id; it keeps
                                         the times the draft holds for the lead (left out of --slots) and holds
                                         them once it is sent, --slots replaces them ("" lets them go)
  reply rewrite <id> --ask <what to change>   your own Claude rewrites it on its next pass (bh answers) | reply versions <id>
  reply ask <thread-id> [--ask <what to say>]  your own Claude writes the answer on its next pass (a person only)
  message send --contact <id> --channel email|linkedin|linkedin_invite --body <text> | --body-file <path>
       [--from <mailbox address | LinkedIn account or sender id>] [--to <address>] [--subject <s>]
       [--new-thread] [--at <iso>] [--note <for the approver>] [--draft] [--dry-run]
                                         one message to a contact, outside any plan. It goes on in their own
                                         conversation on that channel, from the mailbox or account it is on; with
                                         none it opens one (an email then needs --subject). --new-thread: an email
                                         under a subject of its own beside the conversation there is. linkedin_invite
                                         invites them, the text its note (none: no note). A person's goes after the
                                         undo minute, as an approved answer (bh reply unapprove takes it back);
                                         --draft, and what a scheduled agent writes, waits for bh reply approve.
                                         Someone who has not spoken with us is written to in their sending hours,
                                         within the mailbox's or account's limits; their running plan goes on.
                                         The same words to the same person go once in 30 days
  message send --file <json|jsonl|-> [--draft] [--dry-run]   up to 200, each judged alone:
                                         [{"contactId","channel","body","from"?,"to"?,"subject"?,"at"?,"newThread"?,"note"?}]
  reply-templates <strategy-id>          the fixed answers the engine sends on its own, by kind of reply
  reply-template approve <strategy-id> --class interested|meeting|question --body <text> | --body-file <path> [--cc a@x.com,b@y.com]
  reply-template approve <strategy-id> --class out_of_office|referral --subject <s> --body-file <path>
                                         a first email the engine sends on its own to the colleague an away note
                                         or a referral names, once the verifier calls their address valid; no --cc;
                                         slots {first_name} {referrer_first_name} {referrer_name} {company}
                                         ({referrer_name}: the full name, "Gabriel Kesseler said to reach out")
                                         slots {first_name} {company}; --cc copies people in the open; replaces that kind's answer (a person only)
  reply-template archive <id>            take an automatic answer out of use (a person only)
  providers                              what bh call reaches, whether it is configured, prices, credits left,
                                         and "paused" on one that paused our account (Apollo over a payment)
  providers price <provider> --usd <n> [--from <date>]   the dollar price of one credit from that day (UTC)
                                         on, or from now (an admin); calls already booked at a price keep it
  providers caps                         each paid provider's daily cap on the project and its organisation's,
                                         and what today (UTC) used of them; past one a call is refused, unpaid
  providers cap <provider> --usd <n>|default [--reason <text>]   the project's own daily cap on the provider
                                         (an admin or owner of its organisation), for a run they decided; the
                                         organisation's ceiling does not hold it; default goes back to the engine's
  setting list [--on <what>]             every setting: what it does, what it takes, the value that holds on it and
                                         where that comes from (default: nobody set it). --on: project:<slug>,
                                         strategy:<id>, domain:<name>, mailbox:<address>, organisation:<slug> or
                                         platform; the project worked on unless said. The narrowest value wins: a
                                         mailbox's, its domain's, the strategy's, the project's, its organisation's,
                                         the platform's, then the default
  setting list --key <key>               everywhere one is set, by whom and why
  setting show <key> [--on <what>]       one there: its value, and every value it had there
  setting set <key> <value> [--on <what>,<what>] [--until YYYY-MM-DD] [--reason <why>] [--was <value>] [--dry-run]
                                         sets it on all of them or on none (project:acme,globex is both projects;
                                         --on - reads them from stdin, one a line). none takes a limit off; a list is
                                         comma separated. --until: the last day it holds, UTC. --was: refused where
                                         another value holds by now. --dry-run answers what would change (a person
                                         only; on an organisation its admin, on the platform its admin)
  setting unset <key> [--on <what>,<what>] [--reason <why>] [--was <value>] [--dry-run]
                                         ends the one set there: the wider value, or the default, holds again
  waive list [--guard <guard>] [--project <slug>]   the guards a person may lift, what each stops, and every waiver
                                         that holds: for what, until when, by whom and why
  waive <guard> --for <what>,<what> --until YYYY-MM-DD|none --reason <why> [--dry-run]
                                         the guard lets them past through that day (UTC), then holds again by itself.
                                         --for: lead:<contact or lead id>, company:<id>, domain:<name>, project:<slug>
                                         (lead:a,b,c is three leads; --for - reads them from stdin, one a line); what a
                                         guard is lifted for is in waive list, and a refusal prints the whole line. A
                                         person only; domain-limits an owner of the organisation alone. Never lifted:
                                         an unsubscribe, a spam complaint, an erasure, a lead's own no, the screening
                                         of a call
  waive end <guard> --for <what>,<what> [--reason <why>] [--dry-run]   the guard holds for them again
  limits                                 what each paid tool has left, how fast it goes, and which are low
  limits read                            read every balance now (an admin)
  limits set <tool> --below <n>|off      alert #home-alerts below this (an admin); limits reset <tool> to the default
  limits renews <tool> --day <n>|off    the day of the month its plan renews (an admin): not low when it renews first
  call <provider> <METHOD> <path?query> [--body <json> | --body-file <path|->] [--again] [--allow-backlog]
       [--strategy <id>] [--segment <id>] [--source <id>] [--search <id>] [--company <id>] [--contact <id>]
                                         the provider's answer on stdout, with what the engine says of it added as
                                         bh_notice (a "valid" that is catch-all); cost and refusals on stderr
                                         (a refusal's details.callId names the earlier call); a collect with no refs
                                         is tied to its submit's; the leading "/" may be left out (Git Bash rewrites it)
  call list [--source <id>] [--provider <p> [--path <path>]] [--from <date>] [--to <date>] [--limit <n>] [--cursor <c>]
                                         the project's earlier calls, newest first: what each asked, its cost, and
                                         whether the answer is still kept (kept|cleared) for call show to read, free
  call show <call-id>                    an earlier call with what the provider answered (use it again instead of paying again),
                                         and what it delivered later (Apollo's phones) under deliveries
  cache person <linkedin-url>            what was bought about a person, any project, free; a Generect enrichment by URL
                                         is answered from here by itself (--again buys it anew)
  cache company <linkedin-url> | cache company --domain <d>    the same for a company; by domain, only the page
                                         that is the domain's own company, never a subsidiary's or a brand's on its site
  cache people <company-url|linkedin-id> [--former]           the people bought so far who work there (not all of them)
  hiring                                 our copy of companies' public job boards (Greenhouse, Lever, Ashby,
                                         Workable): boards and open postings per ATS, and how fresh; free
  hiring companies --body <json> | --body-file <path|->
                                         companies by the postings they have open: titles, notTitles (regex),
                                         departments, postedWithinDays, countries, remote, ats, domains,
                                         minPostings, employees {from,to}, withDomain, limit, offset
  hiring postings --body <json> | --body-file <path|->    the matching postings themselves, newest first
  hiring boards --domain <d> | hiring boards <ats> <slug>  the boards we hold and how their reads went
  hiring boards add --file <jsonl> [--source import:<list>]
                                         boards to read from now on: {"ats","slug","name"?,"domain"?} a line
  spend [--from <date>] [--to <date>]    this month's spend by provider unless dates are given, and credits left;
                                         perLead: provider spend per lead enrolled with a valid address, by step,
                                         against the project's limit
  spend add --provider <p> --operation subscription|data_purchase|infrastructure|llm|other --usd <n> [--note <t>]
  address check <contact-id> --address <a> [--provider quickemailverification|bouncer|scrubby] [--reason bounce_replacement|catch_all|new_contact] [--again]
                                         up to three guesses per bounced contact; Scrubby answers later
  address checks <contact-id> | address collect      collect: Scrubby's answers for the project
  address replace <contact-id> --address <a> [--reason <why>]   a confirmed address: the bounced step goes again to it;
                                         without a bounce (a lead who named another address), the plan and the
                                         answers in their thread go to it from now on (until they themself write from
                                         another; to on a draft shows it); --reason is kept with the change;
                                         the new address the contact's own note gave (free mail too) needs no check, and a lead held
                                         for it goes on; an address a message gives as a colleague's (who took over
                                         from someone who left) is refused, someone_elses: bh refer makes them a
                                         contact of their own
  address replace <contact-id> --address <a> --confirmed-by-person --note <how you know it>
                                         a person (never an agent) confirms an address nothing else does (a catch-all
                                         one two providers found, spelled on a call); it stands as catch-all: a
                                         one-off email goes to it, the strategy's catch-all policy decides its steps
  address replace <contact-id> --undo    takes the replacement back within its minute (undoUntil): the old address
                                         returns, the step sent again is dropped (a person only)
  reengage <message-id> [--on <yyyy-mm-dd>]           write again from that day; the id is the reply's, from bh inbox (a person only)
  refer <message-id> --email <e> [--first-name <n>] [--last-name <n>] [--title <t>] [--linkedin <url>] [--strategy <id>]   the colleague they named (a person; the server agent only from a lead's referral, to a checked valid address);
                                         names given set theirs on a contact already held; the lead's whole plan is
                                         copied and its steps need copy (bh copy queue); the company's cap does not count them;
                                         --strategy (a person): a reply whose writer was never a lead here (a conversation
                                         brought from legacy BH) refers into that strategy, written by the thread's sender;
                                         refused for a catch-all address the strategy will not email and no --linkedin
  refer --call <call-id> --email <e> [--first-name <n>] [--last-name <n>] [--title <t>] [--linkedin <url>]   the colleague named on a call
                                         (Home's id, as its "Referral from a call" task gives it, or the dialer's): as from a reply, the plan of the
                                         person called copied; the server agent only to the address the caller took down
  refer --call <call-id> --phone <number> --first-name <n> --last-name <n> --searched "<where, and what came of it>" [--title <t>] [--kind company|direct|mobile] [--another-person]
                                         a colleague whose address and profile a search did not find: kept as a contact
                                         at the company of the person called, to go on a call list (bh calls create);
                                         no strategy enrolls them until an address or a profile is found, which fills
                                         the same contact. One held there under the name already is given the number;
                                         a name like somebody's there is refused, naming them, unless --another-person
  token create --name <n> [--kind scheduled_agent] [--for <email>] | token list | token revoke <id> | token unrevoke <id>
  oauth-client add --name <n> --redirect <uri,...> [--auth basic|post]   a confidential client of Dylan's
                                         OAuth server, for an agent platform that asks for an id and a
                                         secret (an admin only); the secret is shown once
  oauth-client list | oauth-client remove <client-id>   remove ends every connection made through it
  platform                              every organisation side by side — people, projects, running strategies,
                                         sent in 7 days, meetings booked in 30 — and the platform admins (platform admin)
  admins | admin add <email> [--name <n>] | admin remove <user-id|email>   platform admins reach every
                                         organisation without being added to it; nobody removes themselves (platform admin)
  user add --email <e> --name <n> [--admin] | users
  user set <id> [--email <e>] [--name <n>] [--admin|--no-admin] [--delivery|--no-delivery]   correct a
                                         person's record (an admin only); the email is what Google sign-in matches;
                                         --no-delivery: builds the platform, works no project — on no project's team
                                         (handing on a project they own takes them off it), and what they launch is the
                                         project owner's
  user disable <id> | user enable <id>   refuse or restore every session and token they hold
  slack                                  the workspaces the bot is in (ours is home), each project's channel,
                                         what is reaching nobody, and the projects whose leads' replies
                                         reach no channel (withoutChannel)
  slack connect [--project <slug> [--team <workspace>]]   the install URL to open in a browser; with a
                                         project, Slack's own screen picks the channel its nudges go to
                                         and joins the app to it (a private channel included). The page
                                         opens on the workspace named in "workspace": the one --team names
                                         (a connected one's name, or any by team id T…, a client's own
                                         too: its admin approves the app there), else the project's,
                                         its organisation's, yours; null when none is known, and the
                                         page's title then says which workspace Slack chose
  slack channel <#channel|id|none> [--team <workspace>]   the project's fallback for people without Slack
                                         linked, in its workspace (or the one named); "none" leaves it quiet
  slack channel <#channel|id|none> --client [--team <workspace>]   the channel the project's client
                                         is in: their messages there reach the platform, no nudge goes
                                         there; the app must be in it (/invite @Belkins Home)
  slack client-channel create [--name <channel>] [--invite <email,...>]   Home makes the project's
                                         client channel (private, ours) unless it has one, adds the
                                         project's team, and asks the client in through Slack Connect:
                                         these addresses and every client granted the project
  slack client-channel briefs-only <on|off>   on: the client channel gets booked meetings' briefs
                                         only, and the summary after a meeting goes to the team
                                         channel instead of under the brief
  slack disconnect [--team <workspace>]  takes the bot out of one workspace (an admin only)
  slack link                             a URL to open in a browser (10 minutes): Sign in with Slack says which
                                         Slack account is yours, so your tasks reach its direct messages even
                                         when its address is not the one you sign in here with
  slack unlink                           forgets your Slack account: your work goes to your projects' channels
  slack post (--body <text> | --body-file <path|->) [--blocks-file <path|->] [--to <#channel|email>]
             [--thread <link|ts>] [--mention <email|name|member id, ...>] [--team <workspace>]
                                         the bot says it, in Markdown: to a channel, to a person by
                                         email, or to the project's channel (a #channel is looked
                                         for in the workspace of the project's channel, else ours;
                                         --team names another); --thread answers under
                                         a message (Slack's "Copy link"); --mention notifies people,
                                         found by email, by name as Slack shows it, or by member id;
                                         --blocks-file posts a designed card instead (Block Kit JSON:
                                         a list of blocks, or {"blocks": [...]}), the body its
                                         notification text; only one of the two files may be -
  slack edit <link|ts> (--body <text> | --body-file <path|->) [--blocks-file <path|->] [--mention <...>]
                                         rewrites a post you made with bh slack post (the link is
                                         Slack's "Copy link", the ts what the post answered); what
                                         it first said and who changed it are kept
  slack delete <link|ts>                 takes a post you made with bh slack post out of Slack
`

/**
 * An id or name a command takes and was not given (`bh copy queue` with no strategy id): refused
 * before a request names "undefined" (belkins-home-plugin#217), with the command's usage line.
 */
class MissingArgument extends Error {}

/**
 * A value put into a request's path or query: `?`, `#` or `/` in it must not reach another route,
 * and a value left out is refused (MissingArgument) rather than sent as "undefined".
 */
const seg = (value: unknown) => {
  if (value === undefined || value === null || String(value).trim() === '')
    throw new MissingArgument()
  return encodeURIComponent(String(value))
}

/** The usage lines (USAGE) of `bh <cmd> <sub>`, or of `bh <cmd>` when it has no such sub-command. */
function usageOf(cmd: string | undefined, sub: string | undefined): string[] {
  if (!cmd) return []
  const shapes = USAGE.split('\n')
    .flatMap((line) => line.trim().split(/\s{3,}|\s\|\s/))
    .map((x) => x.trim())
  const of = (name: string) =>
    shapes.filter((x) => x === name || x.startsWith(`${name} `)).map((x) => `bh ${x}`)
  return (sub ? of(`${cmd} ${sub}`) : []).concat(sub && of(`${cmd} ${sub}`).length ? [] : of(cmd))
}

/** A missing id or name, said as bh says any usage error: what is missing, and the command's usage. */
function missingArgument(argv: readonly string[]): BhError {
  const { positionals: pos } = parsed([...argv])
  const [cmd, sub] = pos
  const usage = usageOf(cmd, sub)
  return new BhError(
    `bh ${pos.join(' ')}: an id or name it needs is missing`,
    { hint: usage.length ? usage.join(' | ') : 'bh --help' },
    2,
  )
}

/** A list flag: items split on "|" (titles can hold commas), or on "," when there is no "|". */
const list = (v: string) =>
  v
    .split(v.includes('|') ? '|' : ',')
    .map((x) => x.trim())
    .filter(Boolean)

const out = (value: unknown): void => {
  // Where the object is worked on in the web app (the engine adds it when WEB_URL is set); on
  // stderr, so the JSON on stdout stays what a script reads. Written once stdout has taken the
  // whole answer: a pipe's writes are asynchronous on macOS, and with both streams on one pipe
  // (2>&1) a line written meanwhile can land inside a string of the JSON, its line break a raw
  // control character a parser refuses (#1011).
  const link = linkOf(value)
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`, () => {
    if (link) process.stderr.write(`open: ${link}\n`)
  })
}

/**
 * A provider's answer with what the engine says of it beside it, as `bh_notice`: a script reads
 * stdout, and one read QuickEmailVerification's `valid` where the notice on stderr called the
 * address catch-all (BH issue 2014). Nothing of the provider's is changed, the name is ours, and it
 * is there only when there is a notice. An answer that is a list has no place for it: stderr alone
 * says it.
 */
const withNotice = (body: unknown, notice: string | undefined): unknown =>
  notice && body !== null && typeof body === 'object' && !Array.isArray(body)
    ? { bh_notice: notice, ...body }
    : body

/** The web link an answer carries: its own, or the one its rows share (rows of their own, none). */
function linkOf(value: unknown): string | null {
  const own = (row: unknown) => {
    const link = row && typeof row === 'object' ? (row as { link?: unknown }).link : null
    return typeof link === 'string' && link ? link : null
  }
  if (!Array.isArray(value)) return own(value)
  const links = new Set(value.map(own))
  return links.size === 1 ? [...links][0]! : null
}

const addresses = (list: string) =>
  list
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean)

/** --cc and --bcc as given: a flag left out keeps what is there, an empty one clears it. */
/** `--attach <file>`…: the files to send with an answer, as the engine takes them; `--no-attach` none. */
async function attached(o: { attach?: string[]; 'no-attach'?: boolean }) {
  if (o['no-attach']) return { files: [] }
  if (!o.attach?.length) return {}
  return {
    files: await Promise.all(
      o.attach.map(async (path) => ({
        name: basename(path),
        content: (await readFile(path)).toString('base64'),
      })),
    ),
  }
}

/** A reply's times as given: '' takes one off (sends as soon as it may, or no approve-by). */
function times(o: { 'send-at'?: string; 'approve-by'?: string }) {
  return {
    ...(o['send-at'] !== undefined ? { sendAt: o['send-at'] } : {}),
    ...(o['approve-by'] !== undefined ? { approveBy: o['approve-by'] } : {}),
  }
}

/**
 * Flags every command reads: which API and whose token; --help prints the usage. --project is read
 * only by a command that works a project or names a row by its id (options.ts): elsewhere it would
 * be dropped, so it is refused.
 */
const EVERYWHERE = ['api', 'token', 'help']

/** A flag a command does not read is refused, so nobody believes it took effect. */
function takesOnly(o: Record<string, unknown>, command: string, flags: string[]) {
  const stray = Object.keys(o).filter(
    (k) => o[k] !== undefined && !EVERYWHERE.includes(k) && !flags.includes(k),
  )
  if (stray.length)
    throw new BhError(
      `bh ${command} does not take ${stray.map((f) => `--${f}`).join(', ')}`,
      {
        hint: flags.length
          ? `It takes ${[...new Set(flags)].map((f) => `--${f}`).join(', ')}`
          : 'It takes no flags',
      },
      2,
    )
}

/** The most words a command reads with this sub-command (ARGUMENTS, options.ts); null: any number. */
function wordsRead(
  counted: number | Record<string, number | null> | undefined,
  sub: string | undefined,
): number | null {
  if (counted === undefined) return null
  if (typeof counted === 'number') return counted
  const key = sub ?? ''
  return (Object.hasOwn(counted, key) ? counted[key] : counted['*']) ?? null
}

/** Words past those a command reads (ARGUMENTS, options.ts): refused, never dropped. */
function strayWords(pos: readonly string[], most: number): BhError {
  const said = pos.slice(0, most).join(' ')
  const usage = usageOf(pos[0], pos[1])
  return new BhError(
    `bh ${said} does not take ${pos
      .slice(most)
      .map((w) => JSON.stringify(w))
      .join(' ')}`,
    {
      hint: [
        ...(usage.length ? [usage.join(' | ')] : []),
        'the project is named with --project <slug> or BH_PROJECT',
      ].join('; '),
    },
    2,
  )
}

/**
 * A secret given as a flag's value, or `-`: read from stdin, or asked with the typing hidden at a
 * terminal, so it stays out of the shell's history.
 */
async function secret(value: string, question: string): Promise<string> {
  if (value !== '-') return value
  const [answer] = await readSecrets([question])
  if (!answer?.trim()) throw new BhError('Nothing came on stdin', { hint: question.trim() }, 2)
  return answer.trim()
}

/** `--allow-dnc` needs `--reason`: why this one answer goes past do-not-contact. */
function dncOverride(reason: string | undefined): string {
  if (!reason?.trim())
    throw new BhError(
      'Why must it go past do-not-contact?',
      { hint: '--allow-dnc --reason "GDPR article 15 request"' },
      2,
    )
  return reason.trim()
}

/** `--after 30m,2h,6h,daily`: the wait before each reminder, and one a day after them. */
function reminderWaits(said: string): { after: number[]; daily: boolean } | null {
  if (said === 'default') return null
  if (said === 'none') return { after: [], daily: false }
  const words = list(said)
  const unit = { m: 1, h: 60, d: 1440 }
  const after = words
    .filter((w) => w !== 'daily')
    .map((w) => {
      const [, n, u] = /^(\d+)([mhd])$/.exec(w) ?? []
      if (!n)
        throw new BhError(
          `--after does not read ${JSON.stringify(w)}`,
          { hint: '--after 30m,2h,6h,daily | none | default' },
          2,
        )
      return Number(n) * unit[u as keyof typeof unit]
    })
  return { after, daily: words.includes('daily') }
}

/** `--hours 9-18`: the hours of the person's day a notice goes in. */
function noticeHours(said: string): [number, number] | null {
  if (said === 'default') return null
  const [, from, until] = /^(\d{1,2})-(\d{1,2})$/.exec(said.trim()) ?? []
  if (!from || !until)
    throw new BhError(
      `--hours does not read ${JSON.stringify(said)}`,
      { hint: '--hours 9-18, whole hours in the zone of whoever it is for; or default' },
      2,
    )
  return [Number(from), Number(until)]
}

/** `--slots <iso,iso> [--calendar <id>]`: the times a draft offers, held with it. */
function offered(o: { slots?: string; calendar?: string }) {
  if (!o.slots) return {}
  return {
    slots: String(o.slots)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    ...(o.calendar ? { calendarId: o.calendar } : {}),
  }
}

function copies(o: { cc?: string; bcc?: string }) {
  return {
    ...(o.cc !== undefined ? { cc: addresses(o.cc) } : {}),
    ...(o.bcc !== undefined ? { bcc: addresses(o.bcc) } : {}),
  }
}

/** A dialer list's attempt policy, from --attempts, --spacing (minutes) and --open-days. */
function attemptsOf(o: { attempts?: string; spacing?: string; 'open-days'?: string }) {
  return {
    ...(o.attempts ? { attempts: Number(o.attempts) } : {}),
    ...(o.spacing ? { spacingMinutes: Number(o.spacing) } : {}),
    ...(o['open-days'] ? { openForDays: Number(o['open-days']) } : {}),
  }
}

/** `--hours 08:00-18:00`: a dialer queue's calling hours, as minutes since local midnight. */
function callingHours(value: string | undefined) {
  if (!value) return {}
  const m = value.match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/)
  if (!m) throw new BhError('Calling hours are HH:MM-HH:MM', { hint: '--hours 08:00-18:00' }, 2)
  const [, fh, fm, uh, um] = m.map(Number)
  return { callFromMinute: fh! * 60 + fm!, callUntilMinute: uh! * 60 + um! }
}

/** `--default-pool yes|no`: whether a tenant takes domains approved without naming a tenant. */
function defaultPool(value: string | undefined): { defaultPool?: boolean } {
  if (value === undefined) return {}
  if (['yes', 'true'].includes(value)) return { defaultPool: true }
  if (['no', 'false'].includes(value)) return { defaultPool: false }
  throw new BhError(`--default-pool takes yes or no, not ${value}`, {}, 2)
}

/** `--role clients|network`: what a tenant is for — clients' domains, or a pod's network companies. */
function tenantRole(value: string | undefined): {
  role?: 'clients' | 'network'
} {
  if (value === undefined) return {}
  if (value === 'clients' || value === 'network') return { role: value }
  throw new BhError(`--role takes clients or network, not ${value}`, {}, 2)
}

/**
 * The Pax8 subscription a Microsoft tenant bought through Pax8 holds its seats in, so the engine
 * buys them there; `none` puts it back on its Azure bill.
 */
function pax8Subscription(o: Record<string, unknown>): {
  pax8Subscription?: string | null
} {
  const given = o['pax8-subscription']
  if (typeof given !== 'string') return {}
  return { pax8Subscription: given === 'none' ? null : given }
}

/** A closeout search's filters as a query string; what is not given is left to the engine. */
function closeoutQuery(o: Record<string, unknown>): URLSearchParams {
  const q = new URLSearchParams()
  const pairs: [string, unknown][] = [
    ['query', o.query],
    ['ageMin', o['age-min']],
    ['priceMaxCents', o['price-max-cents']],
    ['tld', o.tld],
    ['limit', o.limit],
    ['names', o.names],
  ]
  for (const [k, v] of pairs) if (typeof v === 'string' && v) q.set(k, v)
  return q
}

/** `--<name> yes|no` as a boolean field of the same name; absent when not given. */
function yesNo(name: string, value: string | undefined): Record<string, boolean> {
  if (value === undefined) return {}
  if (['yes', 'true', 'on'].includes(value)) return { [name]: true }
  if (['no', 'false', 'off'].includes(value)) return { [name]: false }
  throw new BhError(`--${name} takes yes or no, not ${value}`, {}, 2)
}

/**
 * `--withdraw-after <1-30>`: the days after which an account's invitations still unaccepted are
 * withdrawn. Withdrawal is always on (30 by default), so "off" is refused with what to do instead.
 */
function withdrawAfter(value: string | boolean): number {
  const days = Number(value)
  if (Number.isInteger(days) && days >= 1 && days <= 30) return days
  throw new BhError(
    `--withdraw-after takes 1 to 30 days, not ${String(value)}`,
    {
      hint: 'Invitations still unaccepted are always withdrawn, after 30 days unless the account sets fewer: --withdraw-after 30 for the default',
    },
    2,
  )
}

/** A long text from --<name> or --<name>-file <path|-> (stdin), never both (belkins-home-plugin#112). */
async function textOf(
  name: string,
  inline: string | undefined,
  file: string | undefined,
): Promise<string | undefined> {
  if (file !== undefined && inline !== undefined)
    throw new BhError(`Give --${name} or --${name}-file, not both`, {}, 2)
  return file !== undefined ? readText(file) : inline
}

/** A text field when it has something in it; absent otherwise. */
const withText = (field: string, value: string | undefined): Record<string, string> =>
  value ? { [field]: value } : {}

/** `none` clears a field; anything else is its value. */
const orNone = (value: string) => (value === 'none' ? null : value)

/**
 * The agency's companies (docs/decisions/sending-network.md): `bh company <sub> <org> [<company>] …`.
 * An egress is given through `/egresses/assign`, so a company's address follows the same rules as
 * every other.
 */
async function company(
  config: Awaited<ReturnType<typeof loadConfig>>,
  sub: string | undefined,
  rest: string[],
  o: Record<string, string | string[] | boolean | undefined>,
) {
  const [org, ref, ...more] = rest
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
  if (!org)
    throw new BhError('Which organisation?', { hint: `bh company ${sub ?? 'list'} belkins …` }, 2)
  const base = `/orgs/${encodeURIComponent(org)}/companies`
  const one = () => {
    if (!ref) throw new BhError('Which company?', { hint: `bh company list ${org} names them` }, 2)
    return `${base}/${encodeURIComponent(ref)}`
  }
  /** The fields a company is added or changed with, from the flags given. */
  const fields = () => {
    const f: Record<string, unknown> = {}
    const set = (flag: unknown, field: string) => {
      const v = text(flag)
      if (v !== undefined) f[field] = orNone(v)
    }
    set(o.name, 'name')
    set(o.domain, 'mainDomain')
    set(o.site, 'siteUrl')
    set(o.linkedin, 'linkedinUrl')
    set(o.address, 'postalAddress')
    set(o.country, 'country')
    set(o['google-tenant'], 'workspaceTenant')
    set(o['microsoft-tenant'], 'microsoftTenant')
    const pod = text(o.pod)
    if (pod !== undefined) f.pod = pod === 'none' ? null : Number(pod)
    return f
  }
  const egress = async (name: string) => {
    const egressName = text(o.egress)
    if (egressName === undefined) return {}
    const answer = (await call(config, 'POST', '/egresses/assign', {
      egress: orNone(egressName),
      company: name,
    })) as { egress: string | null }
    return { egress: answer.egress }
  }
  switch (sub) {
    case undefined:
    case 'list':
      return out(await call(config, 'GET', base))
    case 'show':
      return out(await call(config, 'GET', one()))
    case 'add': {
      if (!text(o.name) || !text(o.domain))
        throw new BhError(
          'A company needs its name and main domain',
          {
            hint: `bh company add ${org} --name "Larkspan Partners" --domain larkspanpartners.com`,
          },
          2,
        )
      const made = (await call(config, 'POST', base, fields())) as {
        id: string
        name: string
      }
      return out({ ...made, ...(await egress(made.id)) })
    }
    case 'update': {
      const { status } = o
      const body = {
        ...fields(),
        ...(typeof status === 'string' ? { status } : {}),
      }
      const changed = Object.keys(body).length
        ? ((await call(config, 'PATCH', one(), body)) as { id: string })
        : ((await call(config, 'GET', one())) as { id: string })
      return out({ ...changed, ...(await egress(changed.id)) })
    }
    case 'add-person': {
      // The whole onboarding: sender, mailboxes, warm-up and the LinkedIn account asked for.
      const sender = more[0] ?? text(o.sender)
      if (!sender && !text(o.name))
        throw new BhError(
          'Who?',
          {
            hint: `bh company add-person ${org} <company> --name "Anna Reyes" [--title "…"], or a sender id`,
          },
          2,
        )
      const domains = text(o.domains)
      return out(
        await call(config, 'POST', `${one()}/onboard`, {
          ...(sender ? { senderId: sender } : { name: text(o.name) }),
          ...(text(o.title) ? { title: text(o.title) } : {}),
          ...(text(o.username) ? { username: text(o.username) } : {}),
          ...(domains
            ? {
                domains: domains
                  .split(',')
                  .map((d) => d.trim())
                  .filter(Boolean),
              }
            : {}),
          ...yesNo('sending', text(o.sending)),
          ...yesNo('linkedin', text(o.linkedin)),
        }),
      )
    }
    case 'remove-person': {
      const sender = more[0]
      if (!sender)
        throw new BhError('Which person?', { hint: `bh agency senders ${org} lists their ids` }, 2)
      return out(await call(config, 'DELETE', `${one()}/people/${encodeURIComponent(sender)}`))
    }
    case 'domains':
      if (!more.length)
        throw new BhError('Which domains?', { hint: `bh agency domains ${org} lists them` }, 2)
      return out(await call(config, 'POST', `${one()}/domains`, { domains: more }))
    case 'remove-domain':
      if (!more[0]) throw new BhError('Which domain?', {}, 2)
      return out(await call(config, 'DELETE', `${one()}/domains/${encodeURIComponent(more[0])}`))
    case 'order': {
      const rows = text(o.file)
        ? await readRows(text(o.file)!)
        : (text(o.domains) ?? '')
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean)
            .map((domain) => ({
              senderId: text(o.sender),
              domain,
              firstName: text(o['first-name']),
              lastName: text(o['last-name']),
              username: text(o.username),
            }))
      if (!rows.length)
        throw new BhError(
          'Which mailboxes?',
          {
            hint: `bh company order ${org} <company> --sender <id> --first-name <n> --last-name <n> --username <u> --domains a.com,b.com, or --file`,
          },
          2,
        )
      return out(await call(config, 'POST', `${one()}/mailboxes`, { mailboxes: rows }))
    }
    case 'posts':
      return out(
        await call(
          config,
          'GET',
          `${one()}/linkedin-posts?${new URLSearchParams(text(o.status) ? { status: text(o.status)! } : {})}`,
        ),
      )
    case 'post':
      if (!text(o.file))
        throw new BhError(
          'Which posts?',
          {
            hint: `bh company post ${org} <company> --file posts.json   [{"linkedinAccountId","pageId","publishAt","text","firstComment","images"}]`,
          },
          2,
        )
      return out(
        await call(config, 'POST', `${one()}/linkedin-posts`, {
          posts: await withImages(await readRows(text(o.file)!), text(o.file)!),
          dryRun: Boolean(o['dry-run']),
        }),
      )
  }
  throw new BhError(
    `bh company has no ${sub}`,
    {
      hint: 'list, show, add, update, add-person, remove-person, domains, remove-domain, order, warmup, posts or post',
    },
    2,
  )
}

/**
 * One step's draft for a person a strategy has not enrolled, as `bh copy check` sends it: the copy
 * given (`--subject`, `--body` or `--body-file`), else the strategy's sample of that step
 * (`bh copy sample`).
 */
async function draftToCheck(
  config: BhConfig,
  o: {
    strategy?: string
    contact?: string
    position?: string
    subject?: string
    body?: string
    'body-file'?: string
    angle?: string
    plan?: string
  },
) {
  const position = Number(o.position)
  if (o.plan !== undefined && !PLAN_KINDS.includes(o.plan))
    throw new BhError(`--plan is ${PLAN_KINDS.join(', ')}`, { hint: '--plan email_only' }, 2)
  if (!o.strategy || !o.contact || !Number.isInteger(position) || position < 1)
    throw new BhError(
      'Which strategy, which contact, which step?',
      {
        hint: 'bh copy check --strategy <id> --contact <id> --position <n> [--plan <kind>] [--subject <s>] [--body <text> | --body-file <path|->] [--angle <a>]',
      },
      2,
    )
  let subject = o.subject
  let body = await textOf('body', o.body, o['body-file'])
  if (body === undefined) {
    const { samples } = (await call(config, 'GET', `/strategies/${seg(o.strategy)}/samples`)) as {
      samples: { position: number; subject: string; body: string }[]
    }
    const sample = samples.find((x) => x.position === position)
    if (!sample)
      throw new BhError(
        `No copy to check: no --body, and the strategy has no sample of step ${position}`,
        { hint: '--body <text> or --body-file <path|->, or bh copy sample' },
        2,
      )
    body = sample.body
    subject ??= sample.subject
  }
  return {
    strategyId: o.strategy,
    contactId: o.contact,
    position,
    ...(subject !== undefined ? { subject } : {}),
    body,
    ...(o.angle ? { angle: o.angle } : {}),
    ...(o.plan ? { plan: o.plan } : {}),
  }
}

/** A strategy's plan templates, by the leads each applies to. */
const PLAN_KINDS = ['email_and_linkedin', 'email_only', 'linkedin_only']

/**
 * `--estimate <n>` as the engine takes it: a whole number of companies, or null ("null", "none")
 * to clear one set by mistake (#1099); left out, nothing.
 */
function estimateOf(given: string | undefined): { estimatedCompanies?: number | null } {
  if (given === undefined) return {}
  const v = given.trim().toLowerCase()
  if (v === 'null' || v === 'none') return { estimatedCompanies: null }
  if (!/^\d+$/.test(v))
    throw new BhError(
      `--estimate ${given} is not a number of companies`,
      { hint: '--estimate 1200, or --estimate null to clear it' },
      2,
    )
  return { estimatedCompanies: Number(v) }
}

function need(file: string | undefined): string {
  if (!file)
    throw new BhError(
      'Where is the input?',
      { hint: '--file <path>, or --file - to read stdin' },
      2,
    )
  return file
}

/** Where a project the session's `bh use` picked is said to come from. */
const PICKED = 'bh use, this session'

/**
 * Where the project comes from, first found wins: --project, BH_PROJECT, then this Claude Code
 * session's `bh use`. Nothing is ever defaulted: a default is whatever someone picked last, and
 * acting on another client's project is the worst thing a wrong guess can do. A session that
 * picked more than one project names none (`several`): its subagents share the pick, and the one
 * picked last may be another agent's client (belkins-home-plugin#148).
 */
function currentProject(
  flag: string | undefined,
  session: SessionPick | undefined,
): { slug: string; from: string; several?: string[] } | null {
  if (flag) return { slug: flag, from: '--project' }
  if (process.env.BH_PROJECT) return { slug: process.env.BH_PROJECT, from: 'BH_PROJECT' }
  if (!session) return null
  return {
    slug: session.slug,
    from: PICKED,
    ...(session.picked.length > 1 ? { several: session.picked } : {}),
  }
}

function noProject(): BhError {
  return new BhError(
    SESSION ? 'No project in this session' : 'No project',
    {
      hint: SESSION
        ? 'bh use <slug> once per session, or --project <slug> on each command (a subagent always names it); bh projects lists them'
        : 'not in a Claude Code session, so bh use cannot hold: --project <slug> or BH_PROJECT; bh projects lists them',
    },
    2,
  )
}

/** Why a session that picked several projects is refused one: the agents in it share the pick. */
const SEVERAL =
  'This session picked more than one project, so bh use holds none: a Claude Code session and its subagents share one pick, and the last one may be another agent’s client'
function severalProjects(picked: string[]): BhError {
  return new BhError(
    SEVERAL,
    {
      picked,
      hint: 'name the project on every command: --project <slug>, or BH_PROJECT=<slug> before bh',
    },
    2,
  )
}

/** The one organisation the caller belongs to that pays from a wallet; asks for --org otherwise. */
async function onlyMeteredOrg(config: Parameters<typeof call>[0]): Promise<string> {
  const orgs = (await call(config, 'GET', '/orgs')) as {
    slug: string
    billing: string
  }[]
  const metered = orgs.filter((x) => x.billing === 'metered')
  if (metered.length !== 1) throw new BhError('Name the organisation: --org <slug>', {}, 2)
  return metered[0]!.slug
}

/** The one agency (an organisation billed outside the wallet) the caller reaches; asks for --org otherwise. */
async function onlyAgencyOrg(config: Parameters<typeof call>[0]): Promise<string> {
  const orgs = (await call(config, 'GET', '/orgs')) as { slug: string; billing: string }[]
  const agencies = orgs.filter((x) => x.billing !== 'metered')
  if (agencies.length !== 1)
    throw new BhError('Name the organisation: --org <slug>', { hint: 'bh orgs lists them' }, 2)
  return agencies[0]!.slug
}

type AgencyWorkspaceAnswer = { scopes: string[] } & Record<string, unknown>

/** An agency's Workspace as bh shows it: with the scopes as the one line its owner pastes into Google's Admin console. */
const agencyWorkspaceShown = (ws: AgencyWorkspaceAnswer) => ({
  ...ws,
  adminConsoleScopes: ws.scopes.join(','),
})

/** Addresses per `bh agency-workspace add` request: the engine takes up to 500. */
const AGENCY_WORKSPACE_ADD_CHUNK = 500

/** Every flag bh knows; which command reads which is OPTIONS (options.ts). */
const FLAGS = {
  api: { type: 'string' },
  token: { type: 'string' },
  wait: { type: 'boolean' },
  open: { type: 'boolean' },
  'no-browser': { type: 'boolean' },
  totp: { type: 'boolean' },
  image: { type: 'string' },
  none: { type: 'boolean' },
  workplace: { type: 'boolean' },
  pending: { type: 'boolean' },
  rent: { type: 'boolean' },
  'stop-renewal': { type: 'boolean' },
  'sign-up': { type: 'boolean' },
  browser: { type: 'boolean' },
  chrome: { type: 'string' },
  goto: { type: 'string' },
  page: { type: 'string' },
  press: { type: 'string', multiple: true },
  'type-into': { type: 'string' },
  first: { type: 'string' },
  last: { type: 'string' },
  'customer-id': { type: 'string' },
  city: { type: 'string' },
  'postal-code': { type: 'string' },
  'legal-name': { type: 'string' },
  website: { type: 'string' },
  'contact-phone': { type: 'string' },
  phone: { type: 'string' },
  country: { type: 'string' },
  confirm: { type: 'boolean' },
  unconfirm: { type: 'boolean' },
  live: { type: 'boolean' },
  'clear-linkedin': { type: 'boolean' },
  'same-person': { type: 'boolean' },
  undo: { type: 'boolean' },
  refresh: { type: 'boolean' },
  unmatched: { type: 'boolean' },
  'set-aside': { type: 'boolean' },
  port: { type: 'string' },
  'paid-until': { type: 'string' },
  'usd-month': { type: 'string' },
  'seat-usd': { type: 'string' },
  'pax8-subscription': { type: 'string' },
  remove: { type: 'boolean' },
  clear: { type: 'boolean' },
  // bh linkedin fill's form, and bh linkedin browser --close.
  form: { type: 'string' },
  // bh linkedin profile fill: by clicks or by calls.
  by: { type: 'string' },
  close: { type: 'boolean' },
  project: { type: 'string' },
  name: { type: 'string' },
  slug: { type: 'string' },
  billing: { type: 'string' },
  price: { type: 'string' },
  grant: { type: 'string' },
  timezone: { type: 'string' },
  limit: { type: 'string' },
  hours: { type: 'string' },
  'area-code': { type: 'string' },
  kind: { type: 'string' },
  title: { type: 'string' },
  body: { type: 'string' },
  supersedes: { type: 'string' },
  all: { type: 'boolean' },
  agencies: { type: 'boolean' },
  'reply-io': { type: 'boolean' },
  assignee: { type: 'string' },
  priority: { type: 'string' },
  harm: { type: 'string' },
  reach: { type: 'string' },
  new: { type: 'boolean' },
  workaround: { type: 'string' },
  due: { type: 'string' },
  'done-when': { type: 'string' },
  status: { type: 'string' },
  // bh threads: an inbox folder (the conversation's stage).
  stage: { type: 'string' },
  note: { type: 'string' },
  only: { type: 'string' },
  skip: { type: 'string' },
  even: { type: 'boolean' },
  'to-provider': { type: 'string' },
  'change-sender': { type: 'boolean' },
  'to-sender': { type: 'string' },
  enrollment: { type: 'string' },
  stuck: { type: 'boolean' },
  late: { type: 'boolean' },
  'new-thread': { type: 'boolean' },
  draft: { type: 'boolean' },
  emailed: { type: 'boolean' },
  spread: { type: 'boolean' },
  summary: { type: 'string' },
  for: { type: 'string' },
  email: { type: 'string' },
  org: { type: 'string' },
  role: { type: 'string' },
  done: { type: 'string' },
  ask: { type: 'string' },
  admin: { type: 'boolean' },
  'admin-email': { type: 'string' },
  'max-domains': { type: 'string' },
  'max-users': { type: 'string' },
  'key-from': { type: 'string' },
  'default-pool': { type: 'string' },
  'google-tenant': { type: 'string' },
  'microsoft-tenant': { type: 'string' },
  site: { type: 'string' },
  linkedin: { type: 'string' },
  pod: { type: 'string' },
  domains: { type: 'string' },
  ramp: { type: 'string' },
  sending: { type: 'string' },
  tenant: { type: 'string' },
  env: { type: 'string' },
  platform: { type: 'string' },
  policy: { type: 'string' },
  'per-environment': { type: 'string' },
  ip: { type: 'string' },
  proxy: { type: 'string' },
  spare: { type: 'boolean' },
  region: { type: 'string' },
  'tenant-id': { type: 'string' },
  egress: { type: 'string' },
  'client-id': { type: 'string' },
  cert: { type: 'string' },
  'max-cents': { type: 'string' },
  closeout: { type: 'boolean' },
  'age-min': { type: 'string' },
  'price-max-cents': { type: 'string' },
  names: { type: 'string' },
  tld: { type: 'string' },
  redirect: { type: 'string' },
  auth: { type: 'string' },
  record: { type: 'string' },
  registrar: { type: 'string' },
  expires: { type: 'string' },
  'auto-renew': { type: 'string' },
  dns: { type: 'string' },
  type: { type: 'string' },
  host: { type: 'string' },
  content: { type: 'string' },
  ttl: { type: 'string' },
  selector: { type: 'string' },
  username: { type: 'string' },
  'no-admin': { type: 'boolean' },
  delivery: { type: 'boolean' },
  'no-delivery': { type: 'boolean' },
  'no-invite': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  provider: { type: 'string' },
  file: { type: 'string' },
  lead: { type: 'string' },
  messages: { type: 'string' },
  ids: { type: 'string' },
  titles: { type: 'string' },
  value: { type: 'string' },
  reason: { type: 'string' },
  why: { type: 'string' },
  'approved-by': { type: 'string' },
  guard: { type: 'string' },
  guards: { type: 'string' },
  contact: { type: 'string' },
  strategy: { type: 'string' },
  segment: { type: 'string' },
  persona: { type: 'string' },
  source: { type: 'string' },
  path: { type: 'string' },
  search: { type: 'string' },
  company: { type: 'string' },
  again: { type: 'boolean' },
  'confirmed-by-person': { type: 'boolean' },
  checked: { type: 'boolean' },
  domain: { type: 'string' },
  former: { type: 'boolean' },
  'every-project': { type: 'boolean' },
  reviews: { type: 'string' },
  alerts: { type: 'string' },
  address: { type: 'string' },
  'brief-file': { type: 'string' },
  'client-brief-file': { type: 'string' },
  'client-line': { type: 'string' },
  lines: { type: 'string' },
  seen: { type: 'string' },
  brief: { type: 'string' },
  criteria: { type: 'string' },
  'excluded-titles': { type: 'string' },
  seniorities: { type: 'string' },
  departments: { type: 'string' },
  hints: { type: 'string' },
  'approve-by': { type: 'string' },
  on: { type: 'string' },
  'first-name': { type: 'string' },
  call: { type: 'string' },
  'last-name': { type: 'string' },
  usd: { type: 'string' },
  below: { type: 'string' },
  estimate: { type: 'string' },
  cursor: { type: 'string' },
  query: { type: 'string' },
  target: { type: 'string' },
  counts: { type: 'string' },
  asked: { type: 'boolean' },
  operation: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  person: { type: 'string' },
  subject: { type: 'string' },
  position: { type: 'string' },
  angle: { type: 'string' },
  reply: { type: 'boolean' },
  mailbox: { type: 'string' },
  'message-id': { type: 'string' },
  'dry-run': { type: 'boolean' },
  'with-mailboxes': { type: 'boolean' },
  watch: { type: 'boolean' },
  after: { type: 'string' },
  plan: { type: 'string' },
  leads: { type: 'string' },
  replace: { type: 'boolean' },
  q: { type: 'string' },
  waiting: { type: 'string' },
  state: { type: 'string' },
  offset: { type: 'string' },
  until: { type: 'string' },
  sender: { type: 'string' },
  account: { type: 'string' },
  senders: { type: 'string' },
  recipients: { type: 'string' },
  intake: { type: 'string' },
  into: { type: 'string' },
  signature: { type: 'string' },
  'signature-html-file': { type: 'string' },
  out: { type: 'string' },
  'daily-share': { type: 'string' },
  'daily-limit': { type: 'string' },
  'sending-days': { type: 'string' },
  'invite-limit': { type: 'string' },
  'message-limit': { type: 'string' },
  workspace: { type: 'string' },
  outreach: { type: 'string' },
  warmup: { type: 'string' },
  'likes-a-day': { type: 'string' },
  'invites-a-day': { type: 'string' },
  'invites-weekend': { type: 'string' },
  'invite-weeks': { type: 'string' },
  'invites-a-week': { type: 'string' },
  'invite-withdraw-days': { type: 'string' },
  'invite-pause-below': { type: 'string' },
  invites: { type: 'string' },
  start: { type: 'string' },
  'comments-a-day': { type: 'string' },
  topics: { type: 'string' },
  headline: { type: 'string' },
  industry: { type: 'string' },
  about: { type: 'string' },
  skills: { type: 'string' },
  facts: { type: 'string' },
  'job-description': { type: 'string' },
  post: { type: 'string' },
  chat: { type: 'string' },
  text: { type: 'string' },
  author: { type: 'string' },
  'domain-cap': { type: 'string' },
  'reply-bcc': { type: 'string' },
  'reply-cc': { type: 'string' },
  'copy-allow': { type: 'string' },
  'seed-hold': { type: 'string' },
  'pairing-wait': { type: 'string' },
  was: { type: 'string' },
  'agency-name': { type: 'string' },
  'client-name': { type: 'string' },
  reviewer: { type: 'string' },
  'lead-cost-alert': { type: 'string' },
  'max-live-per-company': { type: 'string' },
  'allow-namesakes': { type: 'boolean' },
  'allow-written-before': { type: 'boolean' },
  'allow-replied': { type: 'boolean' },
  'allow-completed': { type: 'boolean' },
  'client-list': { type: 'string' },
  stop: { type: 'string' },
  class: { type: 'string' },
  keep: { type: 'boolean' },
  staff: { type: 'boolean' },
  apply: { type: 'boolean' },
  cc: { type: 'string' },
  bcc: { type: 'string' },
  attach: { type: 'string', multiple: true },
  'no-attach': { type: 'boolean' },
  guest: { type: 'string', multiple: true },
  'no-guests': { type: 'boolean' },
  description: { type: 'string' },
  'follow-up': { type: 'string' },
  return: { type: 'string' },
  'body-file': { type: 'string' },
  'evidence-file': { type: 'string' },
  'blocks-file': { type: 'string' },
  'html-file': { type: 'string' },
  'reply-to': { type: 'string' },
  'in-reply-to': { type: 'string' },
  'send-at': { type: 'string' },
  'lead-timezone': { type: 'string' },
  prepare: { type: 'string' },
  'place-timezone': { type: 'string' },
  'time-checked': { type: 'boolean' },
  'missed-by': { type: 'string' },
  'sales-email': { type: 'string' },
  place: { type: 'string' },
  organize: { type: 'boolean' },
  location: { type: 'string' },
  'delay-min': { type: 'string' },
  'delay-max': { type: 'string' },
  warmed: { type: 'boolean' },
  'not-warmed': { type: 'boolean' },
  paused: { type: 'boolean' },
  key: { type: 'string' },
  'event-type': { type: 'string' },
  owner: { type: 'string' },
  verifier: { type: 'string' },
  unlock: { type: 'boolean' },
  url: { type: 'string' },
  day: { type: 'string' },
  days: { type: 'string' },
  calendar: { type: 'string' },
  slots: { type: 'string' },
  thread: { type: 'string' },
  mention: { type: 'string' },
  team: { type: 'string' },
  client: { type: 'boolean' },
  ours: { type: 'boolean' },
  as: { type: 'string' },
  ref: { type: 'string' },
  invite: { type: 'string' },
  'join-url': { type: 'string' },
  'invite-sent': { type: 'boolean' },
  'booked-at': { type: 'string' },
  channel: { type: 'string' },
  whole: { type: 'boolean' },
  meeting: { type: 'boolean' },
  at: { type: 'string' },
  'withdraw-after': { type: 'string' },
  through: { type: 'string' },
  minutes: { type: 'string' },
  freebusy: { type: 'string' },
  ics: { type: 'string' },
  'hours-only': { type: 'string' },
  buffer: { type: 'string' },
  notice: { type: 'string' },
  cap: { type: 'string' },
  window: { type: 'string' },
  outcome: { type: 'string' },
  'allow-repeat': { type: 'boolean' },
  'another-person': { type: 'boolean' },
  searched: { type: 'string' },
  'allow-backlog': { type: 'boolean' },
  'only-list-number': { type: 'boolean' },
  recording: { type: 'boolean' },
  // bh calls follow-ups: only those whose time has come.
  overdue: { type: 'boolean' },
  mode: { type: 'string' },
  'allow-dnc': { type: 'boolean' },
  // bh reply approve: the brackets in the answer are meant for the lead.
  'as-written': { type: 'boolean' },
  attempts: { type: 'string' },
  spacing: { type: 'string' },
  'open-days': { type: 'string' },
  caller: { type: 'string' },
  queue: { type: 'string' },
  'new-queue': { type: 'string' },
  outcomes: { type: 'string' },
  'call-anyway': { type: 'boolean' },
  take: { type: 'boolean' },
  feedback: { type: 'string' },
  notes: { type: 'string' },
  upcoming: { type: 'boolean' },
  count: { type: 'string' },
  'max-orgs': { type: 'string' },
  // bh warmup clients split / browser split: the share of seed organisations; move --cancel: drop a
  // pending move.
  share: { type: 'string' },
  cancel: { type: 'boolean' },
  // bh warmup browser split --redraw: draw the split again before any visit.
  redraw: { type: 'boolean' },
  'max-licences': { type: 'string' },
  'max-orgs-day': { type: 'string' },
  'google-key': { type: 'string' },
  'google-scopes': { type: 'string' },
  'microsoft-app': { type: 'string' },
  'microsoft-permissions': { type: 'string' },
  'max-tenants': { type: 'string' },
  'max-tenants-day': { type: 'string' },
  'max-seats': { type: 'string' },
  'placement-notes': { type: 'string' },
  'per-day': { type: 'string' },
  'assign-days': { type: 'string' },
  'max-microsoft': { type: 'string' },
  'max-seeds': { type: 'string' },
  off: { type: 'boolean' },
  'for-seeds': { type: 'boolean' },
  'free-users': { type: 'string' },
  'free-domains': { type: 'string' },
  seeds: { type: 'string' },
  licences: { type: 'string' },
  retry: { type: 'boolean' },
  regrant: { type: 'boolean' },
  claim: { type: 'string' },
  evidence: { type: 'string' },
  'add-evidence': { type: 'string' },
  metric: { type: 'string' },
  threshold: { type: 'string' },
  verdict: { type: 'string' },
  dir: { type: 'string' },
  code: { type: 'string' },
  meaning: { type: 'string' },
  confidence: { type: 'string' },
  moved: { type: 'boolean' },
  number: { type: 'string' },
  rank: { type: 'string' },
  dnc: { type: 'boolean' },
  'dnc-reason': { type: 'string' },
  'dnc-note': { type: 'string' },
  label: { type: 'string' },
  'token-stdin': { type: 'boolean' },
  oauth: { type: 'boolean' },
  revoke: { type: 'string' },
  'no-emails': { type: 'boolean' },
  'no-domains': { type: 'boolean' },
  'no-phones': { type: 'boolean' },
  since: { type: 'string' },
  json: { type: 'boolean' },
  'per-person': { type: 'boolean' },
  people: { type: 'string' },
  shared: { type: 'string' },
  blackout: { type: 'string' },
  'clear-blackout': { type: 'string' },
  auto: { type: 'string' },
  mine: { type: 'boolean' },
  'fixed-in': { type: 'string' },
  'duplicate-of': { type: 'string' },
  // bh staff
  user: { type: 'string' },
  started: { type: 'string' },
  'reports-to': { type: 'string' },
  manager: { type: 'string' },
  'last-day': { type: 'string' },
  'directory-admin': { type: 'string' },
  // bh kpis, bh positions
  month: { type: 'string' },
  kpis: { type: 'string' },
  // bh training runs
  scenario: { type: 'string' },
  // bh commitment set
  meetings: { type: 'string' },
  months: { type: 'string' },
} as const

/** A UUID of version 7 (time first, then random), as the engine's own ids are. */
function uuidv7(): string {
  const bytes = randomBytes(16)
  const ms = BigInt(Date.now())
  for (let i = 0; i < 6; i++) bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn)
  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** A provider call whose answer never came back, named so it can be read rather than made again. */
function callUnanswered(error: BhError, callId: string): BhError {
  return new BhError(
    error.message,
    {
      ...(error.payload as object),
      callId,
      hint: `The engine may have made the call: bh call show ${callId} reads it once it is on the ledger (the provider's answer, what it cost); not there after a few minutes, it was not made, and running the command again is safe`,
    },
    error.exitCode,
    { unsure: true },
  )
}

/** A file of copy whose write never answered: what to read before it is sent again (BH issue 2006). */
function copyUnanswered(error: BhError, messages: readonly unknown[]): BhError {
  const first = (messages[0] as { messageId?: string } | undefined)?.messageId ?? '<message-id>'
  return new BhError(
    error.message,
    {
      ...(error.payload as object),
      hint: `The engine may still be writing the file, all of it or nothing: in a few minutes bh preview ${first} shows whether its first message carries this copy. If not, send the same file again: a message is written over, never doubled`,
    },
    error.exitCode,
    { unsure: true },
  )
}

/**
 * The flags as given. A flag bh does not know, or one missing its value, is a usage error (exit 2,
 * with a hint) like every other, not a crash.
 */
function parsed(given: string[]) {
  // `--only` names rows on other commands; on `bh step move` it is a switch (its later steps stay).
  const argv = given.some((w, i) => w === 'step' && given[i + 1] === 'move')
    ? given.map((w) => (w === '--only' ? '--only=yes' : w))
    : given
  try {
    return parseArgs({ args: argumentsOf(argv, FLAGS), allowPositionals: true, options: FLAGS })
  } catch (error) {
    const hint = error instanceof ArgumentError ? error.hint : 'bh --help'
    throw new BhError((error as Error).message.split('\n')[0]!, { hint }, 2)
  }
}

type Rows = { file?: string; 'dry-run'?: boolean }

/** One row named by its id alone: asked of by its own path, whose answer is the row's. */
const isOne = (o: Rows, ids: string[]) => !o.file && !o['dry-run'] && ids.length < 2

/** What became of each of many rows; the exit is non-zero when every one was refused. */
function outRows(answer: unknown): void {
  out(answer)
  const { done, refused } = answer as { done: number; refused: number }
  if (!refused) return
  process.stderr.write(`refused: ${refused} ${refused === 1 ? 'row' : 'rows'}, see "refused"\n`)
  if (!done) process.exitCode = 1
}

/**
 * What `bh lead show` and `bh thread show` read: one by its path, or many in one request each part. The
 * parts are the most the engine reads at once (LEADS_A_READ in modules/enrollments/lead-read.ts,
 * THREADS_A_READ in modules/inbox/thread-read.ts; bh imports nothing).
 */
const MANY = {
  enrollmentId: { path: '/enrollments', part: 200 },
  threadId: { path: '/threads', part: 50 },
} as const

/** One row as its own answer, or many (words or `--file`) in one list, in the order given. */
async function readMany(
  config: BhConfig,
  file: string | undefined,
  ids: string[],
  key: keyof typeof MANY,
  usage: string,
): Promise<void> {
  const { path, part } = MANY[key]
  if (!file && ids.length === 1) return out(await call(config, 'GET', `${path}/${seg(ids[0])}`))
  const hint = `${usage}, or --file [{"${key}"}]`
  const named = [...new Set(await namedIds(file, ids, key, hint, 'all'))]
  const answers: unknown[] = []
  for (const some of chunk(named, part))
    answers.push(await call(config, 'POST', `${path}/read`, { [`${key}s`]: some }))
  out(merge(answers))
}

/** `bh lead pause|unpause|stop|resume`: one lead by its path, or many, each judged alone. */
async function actOnLeads(
  config: BhConfig,
  o: Rows,
  ids: string[],
  act: 'pause' | 'unpause' | 'stop' | 'resume',
  how: Record<string, unknown> = {},
): Promise<void> {
  if (isOne(o, ids))
    return out(await call(config, 'POST', `/enrollments/${seg(ids[0])}/${act}`, how))
  const reads = ROW_FIELDS[act]
  const rows = await namedRows(
    o.file,
    ids,
    'enrollmentId',
    `bh lead ${act} <enrollment-id>..., or --file [{"enrollmentId"${reads.map((k) => `,"${k}"?`).join('')}}]`,
    reads,
  )
  // Rows with fields of their own go as rows; plain ids as ids.
  const own = rows.map(({ id, row }) => ({
    enrollmentId: id,
    ...Object.fromEntries(reads.filter((k) => row[k] != null).map((k) => [k, row[k]])),
  }))
  outRows(
    await call(config, 'POST', `/enrollments/${act}`, {
      ...(own.some((r) => Object.keys(r).length > 1)
        ? { rows: own }
        : { enrollmentIds: own.map((r) => r.enrollmentId) }),
      ...how,
      dryRun: Boolean(o['dry-run']),
    }),
  )
}

/** Whom a meeting is with: a contact by its id, or anyone by their address (`--contact`). */
const attendeeOf = (contact: string | undefined) => {
  if (!contact) return {}
  return contact.includes('@') ? { attendee: { email: contact } } : { contactId: contact }
}

/** What a row of `--file` may say for its own lead, over the flag of that name. */
const ROW_FIELDS = {
  pause: ['until', 'note'],
  stop: ['reason'],
  unpause: [],
  resume: [],
} as const satisfies Record<string, readonly string[]>

async function main(argv: string[]): Promise<void> {
  const { values: o, positionals: pos } = parsed(argv)
  const [cmd, sub, arg] = pos
  // Each command takes only the flags it reads (options.ts, made from this file), so a flag it
  // would drop is refused instead of silently ignored (belkins-home-plugin#112).
  const reads = cmd && !o.help ? OPTIONS[cmd] : undefined
  if (reads) {
    const named = sub !== undefined && Object.hasOwn(reads, sub)
    takesOnly(o, named ? `${cmd} ${sub}` : cmd!, [
      ...(reads['*'] ?? []),
      ...((named ? reads[sub] : sub === undefined ? reads[''] : undefined) ?? []),
    ])
  }
  // And only the words it reads: `bh brief amplify360` once ran the session's `bh use` pick, the
  // slug dropped, and an agent read another client's brief (#1153).
  // Counted per sub-command: `bh project update acme --seed-hold off` set the pick's hold, the slug
  // dropped, because `project mailbox-limit` reads every word (#1604).
  const most = cmd && !o.help ? wordsRead(ARGUMENTS[cmd], sub) : null
  if (most !== null && pos.length > most) throw strayWords(pos, most)
  // --api and --token go over BH_API, BH_TOKEN and the saved login, for every request this run makes.
  if (o.token === '-') o.token = await secret('-', 'Token: ')
  const current = currentProject(o.project, await loadSessionProject())
  const config: BhConfig = {
    ...(await loadConfig()),
    ...(o.api ? { api: o.api } : {}),
    ...(o.token ? { token: o.token } : {}),
    // A project the command named (not the session's pick) goes with every request: the engine
    // refuses an id of another project's row under it (#1153).
    ...(current && current.from !== PICKED ? { project: current.slug } : {}),
  }
  const p = () => {
    if (!current) throw noProject()
    if (current.several) throw severalProjects(current.several)
    return encodeURIComponent(current.slug)
  }
  /** A file of rows, sent in chunks; a row the engine refused makes the exit non-zero. */
  const batch = async (path: string, rows?: unknown[]): Promise<void> => {
    const answer = await sendRows(config, path, rows ?? (await readRows(need(o.file))))
    out(answer)
    const refused = refusedIn(answer)
    if (refused) {
      process.stderr.write(`refused: ${refused} ${refused === 1 ? 'row' : 'rows'}, see "refused"\n`)
      process.exitCode = 1
    }
    const warned = warnedIn(answer)
    if (warned)
      process.stderr.write(`warned: ${warned} ${warned === 1 ? 'row' : 'rows'}, see "warnings"\n`)
  }

  /** The engine names a domain by id; people and agents name it by itself, in this project. */
  const domainId = async (name: string | undefined): Promise<string> => {
    if (!name) throw new BhError('Which domain?', { hint: 'Name it: bh domain … getacme.com' }, 2)
    const rows = (await call(config, 'GET', `/projects/${p()}/domains`)) as {
      id: string
      domain: string
    }[]
    const found = rows.find((r) => r.domain.toLowerCase() === name.toLowerCase())
    if (!found)
      throw new BhError(
        `${name} is not a domain of project ${current!.slug}`,
        { hint: 'bh domains lists them' },
        2,
      )
    return found.id
  }

  /**
   * The project's set-up checklist, as the web app's Setup shows it (#1036); given a step, that
   * optional step skipped (or, with --undo, taken back up) first.
   */
  const checklist = async (skip: string | undefined) => {
    const asked = sub === 'setup' ? arg : sub
    if (asked === 'skip') {
      if (!skip)
        throw new BhError(
          'Which step?',
          {
            hint: 'bh project setup skip <step> [--undo]; bh project setup lists the steps',
          },
          2,
        )
      await call(config, 'PUT', `/projects/${p()}/setup/skip`, {
        step: skip,
        skipped: !o.undo,
      })
    }
    return call(config, 'GET', `/projects/${p()}/setup`)
  }

  if (!cmd || o.help) return void process.stdout.write(USAGE)
  // A training run says so on every command, as the freshness notice does (training-game.ts).
  if (isTraining(config.api) && cmd !== 'training')
    process.stderr.write((await trainingNotice(config.training)) ?? '')
  switch (cmd) {
    case 'training': {
      // The game's own commands (training-game.ts); its refusals are usage errors like bh's own.
      const game = async (run: () => Promise<unknown>) => {
        try {
          out(await run())
        } catch (error) {
          if (!(error instanceof TrainingError)) throw error
          throw new BhError(error.message, { hint: error.hint }, 2)
        }
        process.stderr.write((await runNotice()) ?? '')
        // How far the run got goes to the engine under the person's own login (training-report.ts).
        process.stderr.write(await trainingReport().catch(() => ''))
      }
      // Who has played it, read from the engine: from the working directory, never the training one.
      if (sub === 'runs') {
        if (isTraining(config.api))
          throw new BhError(
            'This is a training run: bh here answers from the mock',
            { hint: 'Ask from your working directory (~/work/belkins-home)' },
            2,
          )
        const scenario = o.scenario ? `?scenario=${encodeURIComponent(o.scenario)}` : ''
        return out(await call(config, 'GET', `/orgs/${seg(arg)}/training${scenario}`))
      }
      if (sub === 'start')
        return game(() => trainingStart({ scenario: arg, name: o.name, dir: o.dir }))
      if (sub === 'status') return game(trainingStatus)
      if (sub === 'tick')
        return game(() => trainingTick(o.days === undefined ? undefined : Number(o.days)))
      if (sub === 'quiz') return game(trainingQuiz)
      if (sub === 'answer') return game(() => trainingAnswer(arg, pos[3]))
      if (sub === 'reset') return game(trainingReset)
      throw new BhError(
        sub ? `bh training has no ${sub}` : 'Which training command?',
        { hint: 'bh training start|status|tick|quiz|answer|reset|runs' },
        2,
      )
    }
    case 'setup':
      // `bh setup status` and `bh setup skip` are the project's checklist, as the issue that asked
      // for it named them; a bare `bh setup` is still the plugin's install.
      if (sub === 'status' || sub === 'skip')
        return out(await checklist(sub === 'skip' ? arg : undefined))
      return out(await setup(o.dir))
    case 'login': {
      if (isTraining(config.api))
        throw new BhError(
          'This is a training run: bh here answers from the mock, and holds no login',
          {
            hint: 'Log in from your working directory (~/work/belkins-home), not the training one',
          },
          2,
        )
      const saved = await loadSavedConfig()
      if (o.token) {
        // Saved only once the engine takes it: a token pasted wrong must not replace a working one.
        const next = {
          ...saved,
          api: config.api ?? DEFAULT_API,
          token: o.token,
        }
        const me = await call(next, 'GET', '/me')
        await saveConfig(next)
        return out({ saved: CONFIG_PATH, api: next.api, me })
      }
      if (!o.wait) {
        const pending = await startLogin(o.api ?? saved.api ?? DEFAULT_API, !o['no-browser'])
        const minutes = Math.round((new Date(pending.expiresAt).getTime() - Date.now()) / 60_000)
        if (!process.stdout.isTTY)
          return out({
            open: pending.link,
            expiresInMinutes: minutes,
            next: 'bh login --wait',
          })
        process.stderr.write(
          `Open this link, sign in and approve (valid ${minutes} minutes):\n\n  ${pending.link}\n\nWaiting…\n`,
        )
      }
      const { email: _, ...next } = await waitForLogin(saved)
      await saveConfig(next)
      return out({
        saved: CONFIG_PATH,
        api: next.api,
        me: await call(next, 'GET', '/me'),
      })
    }
    case 'use': {
      if (!sub) {
        if (!current) throw noProject()
        if (current.several) throw severalProjects(current.several)
        return out({ project: current.slug, from: current.from })
      }
      if (!SESSION) throw noProject()
      const found = await call(config, 'GET', `/projects/${encodeURIComponent(sub)}`)
      await saveSessionProject(sub)
      const picked = (await loadSessionProject())?.picked ?? [sub]
      // Said at once, so an agent that just picked knows its later commands must name the project.
      return out({
        project: found,
        for: 'this session',
        ...(picked.length > 1
          ? {
              but: `${SEVERAL}. Name it on every command: --project ${sub}`,
              picked,
            }
          : {}),
      })
    }
    case 'whoami':
      return out(await call(config, 'GET', '/me'))
    case 'health':
      return out(await call(config, 'GET', '/health'))
    case 'projects': {
      // --all: archived ones too (belkins-home-plugin#15), and for an organisation's admin every
      // project of it, not only those whose team they are on, as Admin → Projects lists them (#1244).
      const query = new URLSearchParams({
        ...(o.org ? { org: o.org } : {}),
        ...(o.all ? { all: '1' } : {}),
      })
      const all = (await call(config, 'GET', `/projects${query.size ? `?${query}` : ''}`)) as {
        status?: string
      }[]
      const listed = o.all ? all : all.filter((x) => x.status !== 'archived')
      // An empty list is a person on no project's team yet, not a fault (#1483): said so.
      if (!listed.length)
        process.stderr.write(
          "none: a member sees the projects whose team they are on; a project's owner or the organisation's admin adds them (bh project member <user-id> --project <slug>, or Admin → Projects)\n",
        )
      return out(listed)
    }
    case 'project':
      if (sub === 'create')
        return out(
          await call(config, 'POST', '/projects', {
            slug: arg,
            name: o.name,
            ...(o['client-name'] ? { clientName: o['client-name'] } : {}),
            ...(o.timezone ? { timezone: o.timezone } : {}),
            ...(o.org ? { org: o.org } : {}),
            ...(o.owner ? { ownerId: o.owner } : {}),
            // The client's company, which the project's own tenants are made under.
            ...(o['legal-name'] ? { companyDetails: companyDetailsOf(o) } : {}),
          }),
        )
      if (sub === 'move')
        return out(
          await call(config, 'PUT', `/projects/${seg(arg)}/organisation`, {
            org: o.org,
          }),
        )
      if (sub === 'copy')
        return out(
          await call(config, 'POST', `/projects/${seg(arg)}/copy`, {
            slug:
              pos[3] ??
              (() => {
                throw new BhError(
                  'The new project’s slug?',
                  { hint: 'bh project copy <from> <to>' },
                  2,
                )
              })(),
            ...(o.name ? { name: o.name } : {}),
            ...(o['dry-run'] ? { dryRun: true } : {}),
          }),
        )
      if (sub === 'mailbox-limit') {
        const slugs = pos.slice(3)
        if (!arg || !slugs.length)
          throw new BhError(
            'The limit and the projects?',
            { hint: 'bh project mailbox-limit <n>|off <slug> [<slug> …]' },
            2,
          )
        const dailyLimit = arg === 'off' ? null : Number(arg)
        if (dailyLimit !== null && !Number.isInteger(dailyLimit))
          throw new BhError(`${arg} is not a whole number`, { hint: 'A number, or off' }, 2)
        const set = []
        for (const slug of slugs)
          set.push(
            await call(config, 'PUT', `/projects/${seg(slug)}/mailbox-limit`, {
              dailyLimit,
              ...(o.reason ? { reason: o.reason } : {}),
              ...(o.guards ? { guards: o.guards } : {}),
            }),
          )
        return out(set.length === 1 ? set[0] : set)
      }
      if (sub === 'remove')
        return out(
          await call(config, 'POST', `/projects/${seg(arg)}/remove`, {
            dryRun: Boolean(o['dry-run']),
          }),
        )
      if (sub === 'archive')
        return out(
          await call(
            config,
            'POST',
            `/projects/${arg ? encodeURIComponent(arg) : p()}/archive`,
            o.undo ? { undo: true } : {},
          ),
        )
      if (sub === 'preview')
        return out(
          await call(
            config,
            'POST',
            `/projects/${arg ? encodeURIComponent(arg) : p()}/client-preview`,
            {},
          ),
        )
      if (sub === 'members') return out(await call(config, 'GET', `/projects/${p()}/members`))
      if (sub === 'setup') return out(await checklist(arg === 'skip' ? pos[3] : undefined))
      if (sub === 'member' && arg === 'remove')
        return out(await call(config, 'DELETE', `/projects/${p()}/members/${seg(pos[3])}`))
      if (sub === 'member')
        return out(
          await call(
            config,
            'PUT',
            `/projects/${p()}/members/${seg(arg)}`,
            o.role ? { role: o.role } : {},
          ),
        )
      if (sub === 'update') {
        // The first brief comes with what the client reads of it, or their page stays empty.
        if ((o.brief || o['brief-file']) && !o['client-brief-file']) {
          const client = (await call(config, 'GET', `/projects/${p()}/client-brief`)) as {
            clientPortal: boolean
            brief: string | null
            draft: unknown
          }
          if (client.clientPortal && !client.brief && !client.draft)
            throw new BhError(
              "This project's client has no brief to read yet: write it with the team brief",
              {
                hint: 'Add --client-brief-file <path>: ## What you sell, ## Who you sell to, ## Regions, ## Titles, ## Meetings, in plain words said to the client, nothing internal in it. It goes live to the client at once',
              },
              2,
            )
        }
        return out(
          await call(config, 'PATCH', `/projects/${p()}`, {
            ...(o['client-brief-file']
              ? { clientBrief: await readText(o['client-brief-file']) }
              : {}),
            ...(o.name ? { name: o.name } : {}),
            // Never dropped when empty: a project always has a client, and the engine says so.
            ...(o['client-name'] !== undefined ? { clientName: o['client-name'] } : {}),
            ...(o.timezone ? { timezone: o.timezone } : {}),
            ...(o['domain-cap'] ? { dailyDomainCap: Number(o['domain-cap']) } : {}),
            ...(o['reply-bcc'] !== undefined ? { replyBcc: addresses(o['reply-bcc']) } : {}),
            ...(o['reply-cc'] !== undefined ? { replyCc: addresses(o['reply-cc']) } : {}),
            // Products and brands the copy check's word rules leave alone, comma-separated; '' for none.
            ...(o['copy-allow'] !== undefined
              ? {
                  copyAllowed: String(o['copy-allow'])
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean),
                }
              : {}),
            ...(o['lead-cost-alert'] !== undefined
              ? {
                  leadCostAlertUsd:
                    o['lead-cost-alert'] === 'off' ? null : Number(o['lead-cost-alert']),
                }
              : {}),
            ...(o['max-live-per-company'] !== undefined
              ? {
                  maxLivePerCompany:
                    o['max-live-per-company'] === 'off' ? null : Number(o['max-live-per-company']),
                }
              : {}),
            ...(o['seed-hold'] === undefined
              ? {}
              : o['seed-hold'] === 'on' || o['seed-hold'] === 'off'
                ? { seedHold: o['seed-hold'] === 'on' }
                : (() => {
                    throw new BhError('--seed-hold is on or off', { hint: '--seed-hold off' }, 2)
                  })()),
            // NaN would reach the engine as null and clear the setting: refused here.
            ...(o['pairing-wait'] === undefined
              ? {}
              : o['pairing-wait'] === 'off' || /^\d+$/.test(o['pairing-wait'])
                ? {
                    pairingWaitDays: o['pairing-wait'] === 'off' ? null : Number(o['pairing-wait']),
                  }
                : (() => {
                    throw new BhError(
                      '--pairing-wait is a number of send days (1-30) or off',
                      { hint: '--pairing-wait 5' },
                      2,
                    )
                  })()),
            // The agency its client is told works it (a white-label client); off: its organisation.
            ...(o['agency-name'] !== undefined
              ? { agencyName: o['agency-name'] === 'off' ? null : String(o['agency-name']) }
              : {}),
            ...(o['brief-file']
              ? { brief: await readText(o['brief-file']) }
              : o.brief
                ? { brief: o.brief }
                : {}),
          }),
        )
      }
      break
    case 'client-brief': {
      const path = `/projects/${p()}/client-brief`
      if (!sub) return out(await call(config, 'GET', path))
      if (sub !== 'draft' && sub !== 'publish') break
      const hint =
        sub === 'draft'
          ? 'bh client-brief draft [--file <path|->] [--lines <json|path>] --seen <version>'
          : 'bh client-brief publish --seen <version>'
      if (!/^\d+$/.test(o.seen ?? ''))
        throw new BhError(
          'Read the client brief first, and pass its version as --seen',
          { hint: `bh client-brief, then ${hint}` },
          2,
        )
      const seen = Number(o.seen)
      if (sub === 'publish') return out(await call(config, 'POST', `${path}/publish`, { seen }))
      if (!o.file && !o.lines)
        throw new BhError('A draft needs its text, or the lines of segments', { hint }, 2)
      const saved = (await call(config, 'PUT', path, {
        seen,
        ...(o.file ? { text: await readText(o.file) } : {}),
        ...(o.lines ? { lines: await readInput(o.lines) } : {}),
      })) as Record<string, unknown>
      // Whoever saved it is with the person now: the change is not left waiting to be noticed.
      return out({
        next: `The client does not see it yet. Ask the person: publish it now (bh client-brief publish --seen ${saved.version}), or review it first?`,
        ...saved,
      })
    }
    case 'brief':
      if (o.client) return out(await call(config, 'GET', `/projects/${p()}/client-brief`))
      return out(await call(config, 'GET', `/projects/${p()}/brief`))
    case 'answers':
      if (sub === 'done') {
        if (!o.note)
          throw new BhError(
            'What was asked needs a note saying why nothing is left to write',
            {
              hint: 'bh answers done <thread-id> --note "<where it was done, or why it is not wanted>"',
            },
            2,
          )
        return out(await call(config, 'POST', `/threads/${seg(arg)}/asked/done`, { note: o.note }))
      }
      return out(await call(config, 'GET', `/me/answers${o.all ? '?all=1' : ''}`))
    case 'behaviour':
      if (o.search)
        return out(
          await call(config, 'GET', `/behaviour?${new URLSearchParams({ search: o.search })}`),
        )
      return out(
        await call(config, 'GET', sub ? `/behaviour/${encodeURIComponent(sub)}` : '/behaviour'),
      )
    case 'sql': {
      let query = sub ?? ''
      if (o['reply-io'])
        return out(
          await call(config, 'POST', '/reply-io/sql', {
            query,
            ...(o.limit ? { limit: Number(o.limit) } : {}),
          }),
        )
      // @project stands for the current project's id: no shell expands it, and SQL has no use for it.
      // Only as a token of its own: inside quotes or comments it is left as written.
      if (hasProjectToken(query)) {
        const found = (await call(config, 'GET', `/projects/${p()}`)) as {
          id: string
        }
        query = withProjectId(query, found.id)
      }
      return out(
        await call(config, 'POST', '/sql', {
          query,
          ...(o.limit ? { limit: Number(o.limit) } : {}),
          ...(o.agencies ? { scope: 'agencies' } : {}),
        }),
      )
    }
    case 'schema': {
      if (o['reply-io'])
        return out(
          await call(
            config,
            'GET',
            `/reply-io/schema${sub ? `?${new URLSearchParams({ table: sub })}` : ''}`,
          ),
        )
      const q = new URLSearchParams({
        ...(sub ? { table: sub } : {}),
        ...(o.agencies ? { scope: 'agencies' } : {}),
      }).toString()
      return out(await call(config, 'GET', `/schema${q ? `?${q}` : ''}`))
    }
    case 'history':
      if (sub === 'continue') {
        const ids = (v: string | undefined) =>
          v
            ?.split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        return out(
          await call(config, 'POST', `/projects/${p()}/history/continue`, {
            dryRun: Boolean(o['dry-run']),
            ...(o.strategy ? { strategyIds: ids(o.strategy) } : {}),
            ...(o.enrollment ? { enrollmentIds: ids(o.enrollment) } : {}),
          }),
        )
      }
      if (!sub) return out(await call(config, 'GET', `/projects/${p()}/history`))
      break
    case 'note':
      if (sub === 'add') {
        return out(
          await call(config, 'POST', `/projects/${p()}/notes`, {
            kind: o.kind,
            title: o.title,
            ...withText('body', await textOf('body', o.body, o['body-file'])),
            ...(o.supersedes ? { supersedes: o.supersedes.split(',').map((s) => s.trim()) } : {}),
            ...(o.strategy ? { strategyId: o.strategy } : {}),
            ...(o.segment ? { segmentId: o.segment } : {}),
          }),
        )
      }
      if (sub === 'list') {
        const q = new URLSearchParams({
          ...(o.kind ? { kind: o.kind } : {}),
          ...(o.all ? { all: 'true' } : {}),
        })
        return out(await call(config, 'GET', `/projects/${p()}/notes?${q}`))
      }
      break
    case 'issues': {
      const q = new URLSearchParams({
        ...(o.status ? { status: o.status } : {}),
        ...(o.kind ? { kind: o.kind } : {}),
        ...(o.mine ? { mine: 'true' } : {}),
        ...(o.org ? { org: o.org } : {}),
        ...(o.priority ? { priority: o.priority } : {}),
        ...(o.platform ? { platform: o.platform } : {}),
        ...(o.assignee ? { assignee: o.assignee } : {}),
        ...(o.limit ? { limit: o.limit } : {}),
      })
      return out(await call(config, 'GET', `/issues?${q}`))
    }
    case 'issue': {
      if (sub === 'report') {
        // The project goes with the report when the session has exactly one; a report is never
        // refused for want of one.
        const project = current && !current.several ? current.slug : undefined
        return out(
          await call(config, 'POST', '/issues', {
            title: o.title,
            ...(o.kind ? { kind: o.kind } : {}),
            ...withText('body', await textOf('body', o.body, o['body-file'])),
            ...(project ? { project } : {}),
            ...(o.harm ? { harm: o.harm } : {}),
            ...(o.reach ? { reach: o.reach } : {}),
            ...yesNo('workaround', o.workaround),
            ...(o.new ? { new: true } : {}),
          }),
        )
      }
      const number = () => {
        if (!arg || !/^\d+$/.test(arg))
          throw new BhError(
            'Which issue?',
            { hint: `bh issue ${sub} <number>; bh issues lists them` },
            2,
          )
        return arg
      }
      if (sub === 'show') return out(await call(config, 'GET', `/issues/${number()}`))
      if (sub === 'vote') {
        const project = current && !current.several ? current.slug : undefined
        return out(
          await call(config, 'POST', `/issues/${number()}/votes`, project ? { project } : {}),
        )
      }
      if (sub === 'triage')
        return out(
          await call(config, 'POST', `/issues/${number()}/priority`, {
            priority: o.priority,
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      if (sub === 'part')
        return out(
          await call(config, 'POST', `/issues/${number()}/parts`, {
            platform: o.platform,
            title: o.title,
            ...withText('body', await textOf('body', o.body, o['body-file'])),
            ...(o.assignee ? { assignee: o.assignee } : {}),
          }),
        )
      if (sub === 'assign')
        return out(
          await call(config, 'POST', `/issues/${number()}/assignment`, {
            ...(o.assignee ? { assignee: o.assignee === 'none' ? null : o.assignee } : {}),
            ...(o.platform ? { platform: o.platform } : {}),
          }),
        )
      if (sub === 'comment')
        return out(
          await call(config, 'POST', `/issues/${number()}/comments`, {
            ...withText('body', await textOf('body', o.body, o['body-file'])),
          }),
        )
      if (sub === 'close' || sub === 'reopen')
        return out(
          await call(config, 'POST', `/issues/${number()}/status`, {
            status: sub === 'reopen' ? 'open' : (o.status ?? 'done'),
            ...(o['fixed-in'] ? { fixedIn: o['fixed-in'] } : {}),
            ...(o['duplicate-of'] ? { duplicateOf: Number(o['duplicate-of']) } : {}),
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      break
    }
    case 'task':
      if (sub === 'show') return out(await call(config, 'GET', `/tasks/${seg(arg)}`))
      if (sub === 'reopen') return out(await call(config, 'POST', `/tasks/${seg(arg)}/reopen`, {}))
      if (sub === 'assign')
        return out(
          await call(config, 'POST', `/tasks/${seg(arg)}/assign`, {
            assignee: o.assignee,
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      if (sub === 'open') {
        return out(
          await call(config, 'POST', `/projects/${p()}/tasks`, {
            title: o.title,
            assignee: o.assignee,
            ...(o.priority ? { priority: o.priority } : {}),
            ...(o.due ? { dueAt: o.due } : {}),
            ...(o['done-when'] ? { doneWhen: o['done-when'] } : {}),
            ...withText('body', await textOf('body', o.body, o['body-file'])),
            ...(o.thread ? { threadId: o.thread } : {}),
          }),
        )
      }
      if (sub === 'update') {
        const body = await textOf('body', o.body, o['body-file'])
        return out(
          await call(config, 'PATCH', `/tasks/${seg(arg)}`, {
            ...(o.title ? { title: o.title } : {}),
            ...(body !== undefined ? { body } : {}),
            ...(o['done-when'] !== undefined ? { doneWhen: o['done-when'] } : {}),
            ...(o.note ? { note: o.note } : {}),
            ...(o.due !== undefined ? { dueAt: orNone(o.due) } : {}),
          }),
        )
      }
      if (sub === 'list')
        return out(
          await call(
            config,
            'GET',
            `/projects/${p()}/tasks?${new URLSearchParams(o.status ? { status: o.status } : {})}`,
          ),
        )
      if (sub === 'close')
        return out(
          await call(config, 'POST', `/tasks/${seg(arg)}/close`, {
            ...(o.status ? { status: o.status } : {}),
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      break
    case 'session':
      if (sub === 'end')
        return out(
          await call(config, 'POST', `/projects/${p()}/sessions/end`, {
            summary: o.summary,
          }),
        )
      break
    case 'segments':
      return out(await call(config, 'GET', `/projects/${p()}/segments`))
    case 'segment':
      if (sub === 'create') {
        // A new segment comes with what its client reads of it, never our definition.
        if (o['client-line'] === undefined) {
          const client = (await call(config, 'GET', `/projects/${p()}/client-brief`)) as {
            clientPortal: boolean
            segments?: { name: string }[]
          }
          if (client.clientPortal && !client.segments?.some((s) => s.name === o.name))
            throw new BhError(
              'Say what the client reads of this segment',
              {
                hint: '--client-line "<one short line said to them: who, what size, where, who not>", 240 characters at most, nothing of ours in it. They read it on Plan once a strategy with the segment is launched',
              },
              2,
            )
        }
        return out(
          await call(config, 'POST', `/projects/${p()}/segments`, {
            name: o.name,
            ...(o['client-line'] !== undefined ? { clientLine: o['client-line'] } : {}),
            // A definition of several lines goes by --body-file: a shell that ends the command at
            // its first line break drops the flags after it (#1698).
            ...withText('definition', await textOf('body', o.body, o['body-file'])),
            ...(o.criteria ? { criteria: JSON.parse(o.criteria) } : {}),
            ...estimateOf(o.estimate),
          }),
        )
      }
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/segments/${seg(arg)}`, {
            ...(o.name ? { name: o.name } : {}),
            ...withText('definition', await textOf('body', o.body, o['body-file'])),
            ...(o.criteria ? { criteria: JSON.parse(o.criteria) } : {}),
            ...estimateOf(o.estimate),
            ...(o.status ? { status: o.status } : {}),
          }),
        )
      break
    case 'personas':
      return out(await call(config, 'GET', `/projects/${p()}/personas${o.all ? '?all=1' : ''}`))
    case 'persona': {
      const fields = {
        ...(o.titles ? { titles: list(o.titles) } : {}),
        ...(o['excluded-titles'] ? { excludedTitles: list(o['excluded-titles']) } : {}),
        ...(o.seniorities ? { seniorities: list(o.seniorities) } : {}),
        ...(o.departments ? { departments: list(o.departments) } : {}),
        ...(o.hints ? { searchHints: o.hints } : {}),
        ...(o.body ? { description: o.body } : {}),
      }
      if (sub === 'upsert')
        return out(
          await call(config, 'POST', `/projects/${p()}/personas`, {
            name: o.name,
            ...fields,
          }),
        )
      if (sub === 'update' || sub === 'retire' || sub === 'activate') {
        if (!arg)
          throw new BhError('Which persona?', { hint: 'bh personas --all lists their ids' }, 2)
        return out(
          await call(
            config,
            'PATCH',
            `/personas/${seg(arg)}`,
            sub === 'update'
              ? { ...(o.name ? { name: o.name } : {}), ...fields }
              : { status: sub === 'retire' ? 'retired' : 'active' },
          ),
        )
      }
      break
    }
    case 'strategies':
      return out(await call(config, 'GET', `/projects/${p()}/strategies`))
    case 'strategy':
      if (sub === 'create')
        return out(
          await call(config, 'POST', `/projects/${p()}/strategies`, await readInput(need(o.file))),
        )
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/strategies/${seg(arg)}`, await readInput(need(o.file))),
        )
      // A project named on the command scopes the id (config.project): a start of one matches that
      // project's strategies alone, a whole one of another project is refused (#1129).
      if (sub === 'show') return out(await call(config, 'GET', `/strategies/${seg(arg)}`))
      if (sub === 'exclude' || sub === 'include') {
        if (o.file)
          return out(
            await call(
              config,
              'POST',
              `/strategies/${seg(arg)}/company-exclusions`,
              await readInput(o.file),
            ),
          )
        if (!o.company)
          throw new BhError('Which company?', { hint: '--company <id|domain>, or --file' }, 2)
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/company-exclusions`, {
            ...(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(o.company)
              ? { companyId: o.company }
              : { domain: o.company }),
            excluded: sub === 'exclude',
            ...(o.reason ? { reason: o.reason } : {}),
          }),
        )
      }
      if (sub === 'titles') {
        const given = o.file ? await readInput(o.file) : o.title ? [o.title] : null
        if (given === null)
          throw new BhError(
            'Which titles?',
            { hint: '--title "<title>", or --file <json|jsonl|-> with ["<title>", …]' },
            2,
          )
        const titles = (Array.isArray(given) ? given : [given]).map((t) =>
          t && typeof t === 'object' && 'title' in t ? (t as { title: unknown }).title : t,
        )
        return out(await call(config, 'POST', `/strategies/${seg(arg)}/titles`, { titles }))
      }
      if (sub === 'confirm-employers') {
        if (!o.note && !o['dry-run'])
          throw new BhError(
            'Say how you know they work there',
            {
              hint: 'bh strategy confirm-employers <id> --note "<how you know>"; --dry-run counts them first',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/employer-confirmations`, {
            dryRun: Boolean(o['dry-run']),
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      }
      if (sub === 'respread')
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/respread`, {
            dryRun: Boolean(o['dry-run']),
            ...(o.spread ? { spread: true } : {}),
          }),
        )
      if (sub === 'repick-mailboxes')
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/mailboxes/repick`, {
            dryRun: Boolean(o['dry-run']),
            ...(o.even ? { even: true } : {}),
            ...(o['to-provider'] ? { toProvider: o['to-provider'] } : {}),
            ...(o.only ? { only: list(o.only) } : {}),
            ...(o.skip ? { skip: list(o.skip) } : {}),
            ...(o['change-sender'] ? { changeSender: true } : {}),
            ...(o['to-sender'] ? { toSender: o['to-sender'] } : {}),
            ...(o.limit ? { limit: Number(o.limit) } : {}),
            ...(o.stuck ? { stuck: true } : {}),
            ...(o.late ? { late: true } : {}),
            ...(o['new-thread'] ? { newThread: true } : {}),
            ...(o.emailed ? { emailed: true } : {}),
            ...(o.enrollment ? { enrollments: list(o.enrollment) } : {}),
          }),
        )
      if (sub === 'owner') {
        if (!o.email && !o.clear)
          throw new BhError(
            'Whose are its leads?',
            {
              hint: 'bh strategy owner <id> --email <e>; --clear gives them back to whoever launched it',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/owner`, {
            owner: o.clear ? null : o.email,
          }),
        )
      }
      if (sub === 'launch')
        return out(await call(config, 'POST', `/strategies/${seg(arg)}/launch`, {}))
      if (sub === 'unlaunch')
        return out(await call(config, 'POST', `/strategies/${seg(arg)}/unlaunch`, {}))
      if (sub === 'archive')
        return out(await call(config, 'POST', `/strategies/${seg(arg)}/archive`, {}))
      if (sub === 'pause')
        return out(
          await call(
            config,
            'POST',
            `/strategies/${seg(arg)}/pause`,
            o.reason ? { reason: o.reason } : {},
          ),
        )
      break
    case 'plan':
      if (sub === 'set')
        return out(
          await call(config, 'PUT', `/strategies/${seg(arg)}/plans`, await readInput(need(o.file))),
        )
      if (sub === 'step') {
        if (!pos[3])
          throw new BhError('Which step?', { hint: 'bh strategy show <id> lists its step ids' }, 2)
        return out(
          await call(
            config,
            'PATCH',
            `/strategies/${seg(arg)}/steps/${seg(pos[3])}`,
            await readInput(need(o.file)),
          ),
        )
      }
      if (sub === 'add-template')
        return out(
          await call(
            config,
            'POST',
            `/strategies/${seg(arg)}/plans`,
            await readInput(need(o.file)),
          ),
        )
      if (sub === 'add-step')
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/steps`, {
            after: Number(need(o.after)),
            step: await readInput(need(o.file)),
            ...(o.plan ? { planId: o.plan } : {}),
            ...(o.leads
              ? {
                  leads: (await readRows(o.leads)).map((r) =>
                    typeof r === 'string' ? r : (r as { enrollmentId?: unknown }).enrollmentId,
                  ),
                }
              : {}),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      if (sub === 'remove') {
        if (!pos[3])
          throw new BhError('Which step?', { hint: 'bh strategy show <id> lists its step ids' }, 2)
        return out(await call(config, 'DELETE', `/strategies/${seg(arg)}/steps/${seg(pos[3])}`))
      }
      if (sub === 'files') {
        if (!pos[3])
          throw new BhError('Which step?', { hint: 'bh strategy show <id> lists its step ids' }, 2)
        const given = await attached(o)
        if (!given.files)
          throw new BhError(
            'Which files?',
            { hint: '--attach <file> for each (repeat it), or --no-attach to take them off' },
            2,
          )
        return out(
          await call(config, 'PUT', `/strategies/${seg(arg)}/steps/${seg(pos[3])}/files`, given),
        )
      }
      break
    case 'companies':
      if (sub === 'upsert') return batch(`/projects/${p()}/companies`)
      if (sub === 'judge') return batch(`/segments/${seg(arg)}/companies`)
      if (sub === 'in')
        return out(
          await call(
            config,
            'GET',
            `/segments/${seg(arg)}/companies?${new URLSearchParams({
              ...(o.status ? { status: o.status } : {}),
              ...(o.waiting ? { waiting: o.waiting } : {}),
              ...(o.q ? { q: o.q } : {}),
              ...(o.limit ? { limit: o.limit } : {}),
              ...(o.offset ? { offset: o.offset } : {}),
            })}`,
          ),
        )
      if (sub === 'breaks')
        return out(await call(config, 'GET', `/segments/${seg(arg)}/criteria-breaks`))
      if (sub === 'verdicts') {
        if (!o.company)
          throw new BhError(
            'Which company?',
            { hint: '--company <id>, as bh companies in lists them' },
            2,
          )
        return out(
          await call(config, 'GET', `/segments/${seg(arg)}/companies/${seg(o.company)}/verdicts`),
        )
      }
      if (sub === 'domain') {
        if (!arg || !pos[3])
          throw new BhError(
            'Which company, and its right domain?',
            {
              hint: 'bh companies domain <company-id|wrong-domain> <right-domain>',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/companies/domain`, {
            company: arg,
            domain: pos[3],
          }),
        )
      }
      break
    case 'sources':
      return out(await call(config, 'GET', `/projects/${p()}/sources`))
    case 'source':
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/segments/${seg(arg)}/sources`, {
            kind: o.kind,
            name: o.name,
            ...(o.provider ? { provider: o.provider } : {}),
            ...(o.query ? { query: JSON.parse(o.query) } : {}),
            ...(o.body ? { instructions: o.body } : {}),
            ...estimateOf(o.estimate),
          }),
        )
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/sources/${seg(arg)}`, {
            ...(o.name ? { name: o.name } : {}),
            ...(o.status ? { status: o.status } : {}),
            ...(o.cursor !== undefined ? { cursor: o.cursor } : {}),
            ...estimateOf(o.estimate),
            ...(o.body ? { instructions: o.body } : {}),
          }),
        )
      break
    case 'search':
      if (sub === 'record')
        return out(
          await call(config, 'POST', `/projects/${p()}/searches`, await readInput(need(o.file))),
        )
      break
    case 'exclusions':
      return out(await call(config, 'GET', `/projects/${p()}/exclusions`))
    case 'exclusion':
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/exclusions`, {
            kind: o.kind,
            value: o.value,
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      if (sub === 'remove') return out(await call(config, 'DELETE', `/exclusions/${seg(arg)}`))
      if (sub === 'except') {
        if (!arg)
          throw new BhError('Which exclusion?', { hint: 'bh exclusions lists their ids' }, 2)
        if (!o.company)
          throw new BhError(
            'Which company?',
            { hint: '--company <domain>, as bh companies lists it' },
            2,
          )
        if (o.remove)
          return out(
            await call(config, 'DELETE', `/exclusions/${seg(arg)}/exceptions/${seg(o.company)}`),
          )
        if (!o['approved-by'])
          throw new BhError(
            'Who on the client side approved it?',
            { hint: '--approved-by "Jeremy, in the 11-30 batch review"' },
            2,
          )
        if (!o.reason) throw new BhError('Why?', { hint: '--reason <t>' }, 2)
        return out(
          await call(config, 'POST', `/exclusions/${seg(arg)}/exceptions`, {
            company: o.company,
            approvedBy: o['approved-by'],
            reason: o.reason,
          }),
        )
      }
      break
    case 'questions':
      return out(
        await call(
          config,
          'GET',
          `/projects/${p()}/questions?${new URLSearchParams(o.status ? { status: o.status } : {})}`,
        ),
      )
    case 'client': {
      if (sub === 'messages') {
        const q = new URLSearchParams({
          ...(o.all ? { all: '1' } : {}),
          ...(o.limit ? { limit: o.limit } : {}),
        })
        return out(await call(config, 'GET', `/projects/${p()}/client-messages?${q}`))
      }
      if ((sub === 'handle' || sub === 'message') && !arg)
        throw new BhError('Which message?', { hint: 'its id, from bh client messages' }, 2)
      if (sub === 'handle') {
        if (!o.as)
          throw new BhError('What became of it?', { hint: '--as note|answer|task|nothing' }, 2)
        return out(
          await call(config, 'POST', `/client-messages/${seg(arg)}/handle`, {
            as: o.as,
            ...(o.ref ? { ref: o.ref } : {}),
            ...(o.title ? { title: o.title } : {}),
          }),
        )
      }
      if (sub === 'message') {
        if (Boolean(o.client) === Boolean(o.ours))
          throw new BhError('Whose is it?', { hint: '--client or --ours' }, 2)
        return out(
          await call(config, 'PATCH', `/client-messages/${seg(arg)}`, {
            fromClient: Boolean(o.client),
          }),
        )
      }
      break
    }
    case 'question':
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/questions`, {
            question: await textOf('body', o.body, o['body-file']),
            ...(o.note ? { context: o.note } : {}),
            ...(o.asked ? { asked: true } : {}),
            ...(o.thread ? { threadId: o.thread } : {}),
          }),
        )
      if (sub === 'ask') return out(await call(config, 'POST', `/questions/${seg(arg)}/ask`, {}))
      if (sub === 'link')
        return out(
          await call(config, 'POST', `/questions/${seg(arg)}/threads`, {
            threadId: need(o.thread),
          }),
        )
      if (sub === 'written')
        return out(
          await call(config, 'POST', `/questions/${seg(arg)}/written`, {
            threadId: need(o.thread),
          }),
        )
      if (sub === 'asked')
        return out(
          await call(config, 'PATCH', `/questions/${seg(arg)}`, {
            status: 'asked',
          }),
        )
      if (sub === 'answer')
        return out(
          await call(config, 'PATCH', `/questions/${seg(arg)}`, {
            status: 'answered',
            answer: await textOf('body', o.body, o['body-file']),
          }),
        )
      if (sub === 'drop')
        return out(
          await call(config, 'PATCH', `/questions/${seg(arg)}`, {
            status: 'dropped',
          }),
        )
      break
    case 'hypothesis': {
      // "none" clears a link; an id sets it.
      const ref = (v: string) => (v === 'none' ? null : v)
      const links = {
        ...(o.segment !== undefined ? { segmentId: ref(o.segment) } : {}),
        ...(o.persona !== undefined ? { personaId: ref(o.persona) } : {}),
        ...(o.strategy !== undefined ? { strategyId: ref(o.strategy) } : {}),
      }
      const judged = {
        ...withText('evidence', await textOf('evidence', o.evidence, o['evidence-file'])),
        ...(o.metric ? { metric: o.metric } : {}),
        ...(o.threshold ? { threshold: o.threshold } : {}),
        ...(o.status ? { status: o.status } : {}),
        ...(o.verdict ? { verdict: o.verdict } : {}),
      }
      if (sub === 'list')
        return out(
          await call(
            config,
            'GET',
            `/projects/${p()}/hypotheses${o.status ? `?status=${encodeURIComponent(o.status)}` : ''}`,
          ),
        )
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/hypotheses`, {
            claim: o.claim,
            ...links,
            ...judged,
          }),
        )
      if (sub === 'update') {
        if (!arg) throw new BhError('Which hypothesis?', { hint: 'bh hypothesis list' }, 2)
        return out(
          await call(config, 'PATCH', `/hypotheses/${seg(arg)}`, {
            ...(o.claim ? { claim: o.claim } : {}),
            ...(o['add-evidence'] ? { addEvidence: o['add-evidence'] } : {}),
            ...links,
            ...judged,
          }),
        )
      }
      break
    }
    case 'calls': {
      if (!sub) return out(await call(config, 'GET', `/projects/${p()}/call-lists`))
      if (sub === 'create')
        return out(
          await call(config, 'POST', `/projects/${p()}/call-lists`, {
            name: o.name,
            ...(o.note ? { note: o.note } : {}),
            allowRepeat: o['allow-repeat'] ?? false,
            ...(o['allow-backlog'] ? { allowBacklog: true } : {}),
            ...attemptsOf(o),
            ...(o.caller ? { caller: o.caller } : {}),
            ...(o['new-queue'] ? { newQueue: o['new-queue'] } : {}),
            ...(o['only-list-number'] ? { onlyListNumber: true } : {}),
            contacts: await readRows(need(o.file)),
          }),
        )
      if (sub === 'follow-ups')
        return out(
          await call(
            config,
            'GET',
            `/projects/${p()}/call-follow-ups?${new URLSearchParams({
              ...(o.caller ? { caller: o.caller } : {}),
              ...(o.overdue ? { due: 'true' } : {}),
            }).toString()}`,
          ),
        )
      if (sub === 'call-back') {
        const callIds = await namedIds(
          o.file,
          pos.slice(2),
          'callId',
          'bh calls call-back <call-id>... | --file <f>, --at <iso> or --cancel; bh calls follow-ups lists them',
        )
        if (!o.at === !o.cancel)
          throw new BhError(
            o.at ? 'Set a time, or cancel?' : 'When?',
            { hint: '--at 2026-12-19T15:00:00Z, with its zone, or --cancel' },
            2,
          )
        return out(
          await call(config, 'POST', '/calls/call-backs', {
            callIds,
            at: o.cancel ? null : o.at,
            ...(o.note ? { note: o.note } : {}),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'correct') {
        const callIds = await namedIds(
          o.file,
          pos.slice(2),
          'callId',
          'bh calls correct <call-id>... | --file <f>, --outcome <o> --note <what they said>; bh calls show <list-id> lists them',
        )
        if (!o.outcome)
          throw new BhError(
            'What came of the call?',
            { hint: '--outcome interested|not_interested|wrong_person|do_not_call' },
            2,
          )
        if (!o.note) throw new BhError('What did they say?', { hint: '--note <t>' }, 2)
        return out(
          await call(config, 'POST', '/calls/corrections', {
            callIds,
            outcome: o.outcome,
            note: o.note,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'call') {
        if (!arg) throw new BhError('Which call?', { hint: 'bh calls show <list-id>' }, 2)
        if (o.recording) return out(await call(config, 'POST', `/calls/${seg(arg)}/recording`))
        return out(await call(config, 'GET', `/calls/${seg(arg)}`))
      }
      if (sub === 'numbers') return out(await call(config, 'GET', `/projects/${p()}/call-numbers`))
      if (sub === 'queue')
        return out(
          await call(
            config,
            'GET',
            `/projects/${p()}/call-queue?${new URLSearchParams({
              ...(o['open-days'] ? { openDays: o['open-days'] } : {}),
              ...(o.caller ? { caller: o.caller } : {}),
            })}`,
          ),
        )
      if (!arg) throw new BhError('Which call list?', { hint: 'bh calls' }, 2)
      if (sub === 'push')
        return out(
          await call(config, 'POST', `/call-lists/${seg(arg)}/dialer`, {
            ...attemptsOf(o),
            ...(o.caller ? { caller: o.caller === 'none' ? null : o.caller } : {}),
            ...(o.queue ? { queue: o.queue === 'none' ? null : o.queue } : {}),
            ...(o['new-queue'] ? { newQueue: o['new-queue'] } : {}),
          }),
        )
      if (sub === 'claim')
        return out(
          await call(
            config,
            'POST',
            `/call-lists/${seg(arg)}/dialer/claim`,
            o.contact ? { contactIds: o.contact.split(',').map((x) => x.trim()) } : {},
          ),
        )
      if (sub === 'restart')
        return out(
          await call(config, 'POST', `/call-lists/${seg(arg)}/dialer/restart`, {
            ...(o.outcomes ? { outcomes: o.outcomes.split(',').map((x) => x.trim()) } : {}),
            ...(o['call-anyway'] ? { callAnyway: true } : {}),
          }),
        )
      if (sub === 'remove') return out(await call(config, 'DELETE', `/call-lists/${seg(arg)}`))
      if (sub === 'briefs')
        return out(
          await call(config, 'PUT', `/call-lists/${seg(arg)}/briefs`, {
            contacts: await readRows(need(o.file)),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/call-lists/${seg(arg)}/contacts`, {
            allowRepeat: o['allow-repeat'] ?? false,
            ...(o['allow-backlog'] ? { allowBacklog: true } : {}),
            contacts: await readRows(need(o.file)),
          }),
        )
      if (sub === 'withdraw') {
        if (!o.contact)
          throw new BhError('Whom to take off?', { hint: '--contact <contact-id,…>' }, 2)
        if (!o.reason) throw new BhError('Why?', { hint: '--reason <t>' }, 2)
        return out(
          await call(config, 'POST', `/call-lists/${seg(arg)}/contacts/withdraw`, {
            contactIds: o.contact
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean),
            reason: o.reason,
          }),
        )
      }
      if (sub === 'rename') {
        if (!o.name) throw new BhError('What is it called now?', { hint: '--name <n>' }, 2)
        return out(
          await call(config, 'PATCH', `/call-lists/${seg(arg)}`, {
            name: o.name,
          }),
        )
      }
      if (sub === 'show') {
        if (o.out) {
          await writeFile(o.out, await callText(config, `/call-lists/${seg(arg)}/csv`))
          return out({ written: o.out })
        }
        return out(await call(config, 'GET', `/call-lists/${seg(arg)}`))
      }
      if (sub === 'outcome') {
        if (!o.contact) throw new BhError('Which contact?', { hint: 'bh calls show <list-id>' }, 2)
        if (!o.outcome)
          throw new BhError('What came of the call?', { hint: '--outcome no_answer|…|none' }, 2)
        return out(
          await call(config, 'PATCH', `/call-lists/${seg(arg)}/contacts/${seg(o.contact)}`, {
            outcome: o.outcome === 'none' ? null : o.outcome,
            ...(o.note ? { note: o.note } : {}),
            ...(o.at ? { followUpAt: o.at } : {}),
          }),
        )
      }
      break
    }
    case 'goals':
      return out(await call(config, 'GET', `/projects/${p()}/goals`))
    case 'orgs':
      return out(await call(config, 'GET', '/orgs'))
    case 'dialer':
      if (sub === 'orgs') return out(await call(config, 'GET', '/dialer/organizations'))
      if (sub === 'users') {
        if (!arg) throw new BhError('Which dialer organization?', { hint: 'bh dialer orgs' }, 2)
        return out(
          await call(config, 'GET', `/dialer/organizations/${encodeURIComponent(arg)}/users`),
        )
      }
      if (sub === 'queue') {
        if (!arg)
          throw new BhError(
            'What is the queue called?',
            { hint: 'bh dialer queue <name> --project <project>' },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/dialer/queue`, {
            name: pos.slice(2).join(' '),
            ...callingHours(o.hours),
            ...(o.replace ? { replace: true } : {}),
          }),
        )
      }
      if (sub === 'holds') return out(await call(config, 'GET', `/projects/${p()}/dialer/holds`))
      if (sub === 'differences') {
        const query = {
          ...(o.reason ? { reason: o.reason } : {}),
          ...(o.open ? { open: 'true' } : {}),
          ...(o.limit ? { limit: o.limit } : {}),
        }
        const asked = new URLSearchParams(query).toString()
        const of = o.project ? `/projects/${encodeURIComponent(o.project)}` : ''
        return out(await call(config, 'GET', `${of}/dialer/differences${asked ? `?${asked}` : ''}`))
      }
      if (sub === 'block') {
        const leadIds = await namedIds(
          o.file,
          pos.slice(2),
          'leadId',
          'bh dialer block <dialer-lead-id>... | --file <f> --project <project>',
        )
        return out(
          await call(config, 'POST', `/projects/${p()}/dialer/leads/block`, {
            leadIds,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'hold') {
        const meeting = pos[3]
        if ((arg !== 'call-again' && arg !== 'keep-off') || !meeting)
          throw new BhError(
            'Call them again, or keep them off?',
            { hint: 'bh dialer hold call-again|keep-off <meeting-id> --project <project>' },
            2,
          )
        return out(
          await call(
            config,
            'POST',
            `/projects/${p()}/dialer/holds/${encodeURIComponent(meeting)}`,
            { decision: arg === 'call-again' ? 'call_again' : 'keep_off' },
          ),
        )
      }
      if (sub === 'lines') {
        if (!arg && !o.mode)
          throw new BhError(
            'How many lines per caller, or which mode?',
            { hint: 'bh dialer lines <1-5> [--mode parallel|power] --project <project>' },
            2,
          )
        if (o.mode && o.mode !== 'parallel' && o.mode !== 'power')
          throw new BhError('Which mode?', { hint: '--mode parallel|power' }, 2)
        return out(
          await call(config, 'PUT', `/projects/${p()}/dialer/lines`, {
            ...(arg ? { linesPerCaller: Number(arg) } : {}),
            ...(o.mode ? { mode: o.mode } : {}),
            ...(o.queue ? { queue: o.queue } : {}),
          }),
        )
      }
      if (sub === 'country') {
        if (!arg)
          throw new BhError(
            'Which country should call a lead of a country the queue has no number of?',
            { hint: 'bh dialer country DE --project <project>, or none' },
            2,
          )
        return out(
          await call(config, 'PUT', `/projects/${p()}/dialer/country`, {
            country: arg.toLowerCase() === 'none' ? null : arg,
            ...(o.queue ? { queue: o.queue } : {}),
          }),
        )
      }
      if (sub === 'hours') {
        if (!arg) return out(await call(config, 'GET', `/projects/${p()}/dialer/hours`))
        return out(
          await call(config, 'PUT', `/projects/${p()}/dialer/hours`, {
            ...callingHours(arg),
            ...(o.queue ? { queue: o.queue } : {}),
          }),
        )
      }
      if (sub === 'key') {
        if (!arg) throw new BhError('Which dialer organization?', { hint: 'bh dialer orgs' }, 2)
        return out(
          await call(config, 'GET', `/dialer/organizations/${encodeURIComponent(arg)}/key`),
        )
      }
      if (sub === 'read') {
        const what = pos[3]
        if (!arg || !what)
          throw new BhError(
            'Which dialer organization, and what in it?',
            { hint: 'bh dialer read <dialer-org-id> workspaces/<id>/numbers' },
            2,
          )
        const [path, query] = what.replace(/^\/+/, '').split('?', 2)
        const qs = new URLSearchParams(query ?? '')
        qs.set('path', path!)
        return out(
          await call(config, 'GET', `/dialer/organizations/${encodeURIComponent(arg)}/read?${qs}`),
        )
      }
      if (sub === 'role') {
        const role = pos[3]
        if (!arg || !['operator', 'manager', 'admin'].includes(role ?? ''))
          throw new BhError(
            'Whose role, and which?',
            {
              hint: 'bh dialer role <email> operator|manager|admin --project <project>',
            },
            2,
          )
        return out(
          await call(config, 'PUT', `/projects/${p()}/dialer/role`, {
            email: arg,
            role,
          }),
        )
      }
      if (sub === 'invite') {
        if (!arg)
          throw new BhError(
            'Whom to invite?',
            { hint: 'bh dialer invite <email,…> --project <project>' },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/dialer/invitations`, {
            emails: pos
              .slice(2)
              .flatMap((a) => a.split(','))
              .filter(Boolean),
            ...(o.role ? { role: o.role } : {}),
          }),
        )
      }
      if (sub === 'resend') {
        if (!arg)
          throw new BhError(
            'Whose invitation?',
            { hint: 'bh dialer resend <email> --project <project>' },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/dialer/invitations/resend`, { email: arg }),
        )
      }
      if (sub === 'numbers') {
        const count = Number(pos[3])
        if (arg !== 'buy' || !Number.isInteger(count) || count < 1)
          throw new BhError(
            'How many numbers to buy?',
            {
              hint: 'bh dialer numbers buy <1-10> [--country US|CA|DE] [--type local|mobile] [--region NY] [--area-code 212] [--city Austin] --project <project>',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/dialer/numbers`, {
            count,
            ...(o.country ? { country: o.country.toUpperCase() } : {}),
            ...(o.type ? { type: o.type.toUpperCase() } : {}),
            ...(o.region ? { region: o.region } : {}),
            ...(o['area-code'] ? { areaCode: o['area-code'] } : {}),
            ...(o.city ? { locality: o.city } : {}),
          }),
        )
      }
      if (sub === 'people') return out(await call(config, 'GET', `/projects/${p()}/dialer/people`))
      if (sub === 'remove') {
        if (!arg)
          throw new BhError(
            'Whom to take out?',
            { hint: 'bh dialer remove <email|user-id> --project <project>' },
            2,
          )
        return out(
          await call(config, 'DELETE', `/projects/${p()}/dialer/people/${encodeURIComponent(arg)}`),
        )
      }
      if (sub === 'queues') return out(await call(config, 'GET', `/projects/${p()}/dialer/queues`))
      if (sub === 'archive') {
        if (!arg)
          throw new BhError(
            'Which queue?',
            { hint: 'bh dialer queues --project <project> lists them' },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/dialer/queues/${seg(arg)}/archive`, {}),
        )
      }
      if (sub === 'agents') {
        if (!arg)
          throw new BhError(
            'Who works the queue?',
            { hint: 'bh dialer people --project <project>' },
            2,
          )
        return out(
          await call(config, 'PUT', `/projects/${p()}/dialer/agents`, {
            agents: pos
              .slice(2)
              .flatMap((a) => a.split(','))
              .filter(Boolean),
            ...(o.queue ? { queue: o.queue } : {}),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'workspaces') {
        if (!arg) throw new BhError('Which dialer organization?', { hint: 'bh dialer' }, 2)
        return out(
          await call(config, 'GET', `/dialer/organizations/${encodeURIComponent(arg)}/workspaces`),
        )
      }
      if (sub === 'route') {
        const queue = pos[3]
        if (!arg || !queue)
          throw new BhError(
            'Which workspace and queue?',
            { hint: 'bh dialer route <workspace-id> <queue-id> --project <p>' },
            2,
          )
        return out(
          await call(config, 'PUT', `/dialer/queue-routes/${encodeURIComponent(queue)}`, {
            workspaceId: arg,
            project: pos[4] === 'none' ? null : p(),
          }),
        )
      }
      if (sub === 'link') {
        if (!arg)
          throw new BhError(
            'Which workspace?',
            {
              hint: 'bh dialer link new --project <p> (its own), or bh dialer workspaces <dialer-org-id>',
            },
            2,
          )
        if (arg === 'new') return out(await call(config, 'POST', `/projects/${p()}/dialer`))
        return out(
          await call(
            config,
            'PUT',
            `/projects/${p()}/dialer`,
            arg === 'none'
              ? { workspaceId: null }
              : {
                  workspaceId: arg,
                  ...(o.queue ? { queueId: o.queue } : {}),
                  ...(o.take ? { take: true } : {}),
                },
          ),
        )
      }
      if (sub === 'snapshot')
        return out(
          await call(config, 'POST', `/dialer/organizations/${encodeURIComponent(arg!)}/snapshot`),
        )
      return out(await call(config, 'GET', '/dialer'))
    case 'client-access':
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/client-access`, {
            email: arg,
          }),
        )
      if (sub === 'remove')
        return out(await call(config, 'DELETE', `/projects/${p()}/client-access/${seg(arg)}`))
      if (sub === 'link') {
        let userId = arg
        if (arg?.includes('@')) {
          const access = (await call(config, 'GET', `/projects/${p()}/client-access`)) as {
            grants: { userId: string; email: string }[]
          }
          userId = access.grants.find((g) => g.email === arg.toLowerCase())?.userId
          if (!userId)
            throw new BhError(`${arg} has no access to this project`, {
              hint: 'bh client-access lists who does',
            })
        }
        return out(await call(config, 'POST', `/projects/${p()}/client-access/${seg(userId)}/link`))
      }
      return out(await call(config, 'GET', `/projects/${p()}/client-access`))
    case 'google-orgs': {
      if (!sub) return out(await call(config, 'GET', '/google-orgs'))
      if (sub === 'make' && (o.for === 'seeds' || o.for === 'sending' || o.for === 'network'))
        return out(
          await call(config, 'POST', '/google-orgs', {
            purpose: o.for,
            ...(arg ? { domain: arg } : {}),
            ...(o.company ? { company: o.company } : {}),
            ...(o.seeds !== undefined ? { seeds: Number(o.seeds) } : {}),
            ...(o.licences !== undefined ? { licences: Number(o.licences) } : {}),
            ...(o['key-from'] ? { keyFrom: o['key-from'] } : {}),
            ...(o.ip ? { ip: o.ip } : {}),
          }),
        )
      if (sub === 'grow')
        return out(
          o['free-users'] === undefined
            ? await call(config, 'GET', '/google-orgs/growth')
            : await call(config, 'PUT', '/google-orgs/growth', {
                freeUsers: Number(o['free-users']),
              }),
        )
      if (sub === 'move' && arg)
        return out(
          await call(config, 'POST', `/google-orgs/${encodeURIComponent(arg)}/seed-domain`, {}),
        )
      if (sub === 'sso-grant' && arg)
        return out(
          await call(config, 'POST', `/google-orgs/${encodeURIComponent(arg)}/sso-grant`, {}),
        )
      if (sub === 'update' && arg)
        return out(
          await call(config, 'PATCH', `/google-orgs/${encodeURIComponent(arg)}`, {
            ...(o.ip ? { ip: o.ip === 'none' ? null : o.ip } : {}),
            ...(o.retry ? { retry: true } : {}),
          }),
        )
      throw new BhError(
        'bh google-orgs make --for seeds|sending [<domain>] [--company <name>] [--seeds <n>] [--licences <n>] [--key-from <tenant>] [--ip <address>]',
        { hint: 'bh google-orgs lists them' },
        2,
      )
    }
    case 'partner': {
      const usage =
        'bh partner <org> | partner set <org> [--google-key -] [--google-scopes <url,…>] [--max-orgs <n>] [--max-orgs-day <n>|none] [--max-licences <n>] [--microsoft-app <id>] [--microsoft-permissions <a,b>] [--max-tenants <n>] [--max-tenants-day <n>|none] [--max-seats <n>] [--placement-notes <n>] | partner placement <org> [--days <n>] | partner agreement <org> --first-name <f> --last-name <l> --email <e> --note <n> | partner key <org> --email <e> [--name <n>]'
      if (sub === 'set' && arg) {
        // Microsoft's flags set the organisation's Microsoft side; any other, or none, its Google's.
        const microsoftGiven =
          o['microsoft-app'] !== undefined ||
          o['microsoft-permissions'] !== undefined ||
          o['max-tenants'] !== undefined ||
          o['max-tenants-day'] !== undefined ||
          o['max-seats'] !== undefined
        const googleGiven =
          o['google-key'] !== undefined ||
          o['google-scopes'] !== undefined ||
          o['max-orgs'] !== undefined ||
          o['max-orgs-day'] !== undefined ||
          o['max-licences'] !== undefined
        // Its placement tests on our seeds: a ceiling of their own, set apart from either side.
        const placement =
          o['placement-notes'] !== undefined
            ? await call(config, 'PUT', `/partners/${seg(arg)}/placement`, {
                notesADay: Number(o['placement-notes']),
              })
            : null
        if (placement && !microsoftGiven && !googleGiven) return out(placement)
        const microsoft = microsoftGiven
          ? await call(config, 'PUT', `/partners/${seg(arg)}/microsoft`, {
              ...(o['microsoft-app'] ? { appId: o['microsoft-app'] } : {}),
              ...(o['microsoft-permissions']
                ? {
                    permissions: o['microsoft-permissions']
                      .split(',')
                      .map((p) => p.trim())
                      .filter(Boolean),
                  }
                : {}),
              ...(o['max-tenants'] !== undefined ? { maxTenants: Number(o['max-tenants']) } : {}),
              ...(o['max-tenants-day'] !== undefined
                ? {
                    maxTenantsDay:
                      o['max-tenants-day'] === 'none' ? null : Number(o['max-tenants-day']),
                  }
                : {}),
              ...(o['max-seats'] !== undefined ? { maxSeats: Number(o['max-seats']) } : {}),
            })
          : null
        if (microsoft && !googleGiven) return out(microsoft)
        return out(
          await call(config, 'PUT', `/partners/${seg(arg)}/google`, {
            // The JSON key Google Cloud made, whole: it spans lines, so stdin is read to its end.
            ...(o['google-key'] === '-'
              ? { key: (await readText('-')).trim() }
              : o['google-key']
                ? { key: o['google-key'] }
                : {}),
            ...(o['google-scopes']
              ? {
                  scopes: o['google-scopes']
                    .split(',')
                    .map((scope) => scope.trim())
                    .filter(Boolean),
                }
              : {}),
            ...(o['max-orgs'] !== undefined ? { maxOrgs: Number(o['max-orgs']) } : {}),
            ...(o['max-orgs-day'] !== undefined
              ? {
                  maxOrgsDay: o['max-orgs-day'] === 'none' ? null : Number(o['max-orgs-day']),
                }
              : {}),
            ...(o['max-licences'] !== undefined ? { maxLicences: Number(o['max-licences']) } : {}),
          }),
        )
      }
      if (sub === 'agreement' && arg)
        return out(
          await call(config, 'PUT', `/partners/${seg(arg)}/microsoft/agreement`, {
            firstName: o['first-name'],
            lastName: o['last-name'],
            email: o.email,
            note: o.note,
          }),
        )
      if (sub === 'placement' && arg)
        return out(
          await call(
            config,
            'GET',
            `/partners/${seg(arg)}/placement${o.days ? `?days=${Number(o.days)}` : ''}`,
          ),
        )
      if (sub === 'key' && arg && o.email)
        return out(
          await call(config, 'POST', `/partners/${seg(arg)}/keys`, {
            email: o.email,
            ...(o.name ? { name: o.name } : {}),
          }),
        )
      if (
        sub &&
        !arg &&
        sub !== 'set' &&
        sub !== 'key' &&
        sub !== 'agreement' &&
        sub !== 'placement'
      )
        return out(await call(config, 'GET', `/partners/${seg(sub)}`))
      throw new BhError(usage, { hint: 'bh partner <org> shows one' }, 2)
    }
    case 'microsoft-seeds': {
      if (!sub) return out(await call(config, 'GET', '/microsoft-seeds'))
      if (sub === 'make')
        return out(
          await call(config, 'POST', '/microsoft-seeds', {
            ...(o.for !== undefined ? { for: o.for } : {}),
            ...(arg ? { domain: arg } : {}),
            ...(o.seeds !== undefined ? { seeds: Number(o.seeds) } : {}),
          }),
        )
      if (sub === 'grow')
        return out(
          o['free-domains'] === undefined
            ? await call(config, 'GET', '/microsoft-seeds/sending-growth')
            : await call(config, 'PUT', '/microsoft-seeds/sending-growth', {
                freeDomains: Number(o['free-domains']),
              }),
        )
      if (sub === 'mailbox') return out(await call(config, 'POST', '/microsoft-seeds/mailbox', {}))
      if (sub === 'move' && arg)
        return out(
          await call(config, 'POST', `/microsoft-seeds/${encodeURIComponent(arg)}/seed-domain`, {}),
        )
      if (sub === 'update' && arg && (o.retry || o.regrant))
        return out(
          await call(config, 'PATCH', `/microsoft-seeds/${encodeURIComponent(arg)}`, {
            ...(o.retry ? { retry: true } : {}),
            ...(o.regrant ? { regrant: true } : {}),
          }),
        )
      throw new BhError(
        'bh microsoft-seeds [make [--for seeds|sending] [<domain>] [--seeds <n>] | grow [--free-domains <n>] | move <ref> | update <ref> --retry|--regrant]',
        { hint: 'bh microsoft-seeds lists them' },
        2,
      )
    }
    case 'company-details': {
      // A project's own: its client's company, which its own tenants are made under.
      const path = o.project
        ? `/projects/${seg(o.project)}/company-details`
        : `/orgs/${seg(o.org ?? (await onlyMeteredOrg(config)))}/company-details`
      if (sub === 'set') return out(await call(config, 'PUT', path, companyDetailsOf(o)))
      if (sub) throw new BhError('bh company-details [set …]', {}, 2)
      return out(await call(config, 'GET', path))
    }
    case 'google-org': {
      if (sub === 'record') {
        if (!arg || !o['customer-id'])
          throw new BhError('bh google-org record <org> --customer-id <C0…>', {}, 2)
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/google-organisation/customer`, {
            customerId: o['customer-id'],
          }),
        )
      }
      const org = o.org ?? (await onlyMeteredOrg(config))
      if (sub === 'details')
        return out(
          await call(config, 'PUT', `/orgs/${seg(org)}/google-organisation`, {
            company: o.company,
            address: {
              lines: (o.address ?? '')
                .split(';')
                .map((line) => line.trim())
                .filter(Boolean),
              city: o.city,
              ...(o.region ? { region: o.region } : {}),
              ...(o['postal-code']?.trim() ? { postalCode: o['postal-code'] } : {}),
              country: o.country,
            },
            contact: {
              firstName: o.first,
              lastName: o.last,
              email: o.email,
              ...(o.phone ? { phone: o.phone } : {}),
            },
          }),
        )
      if (sub)
        throw new BhError('bh google-org [details …|record <org> --customer-id <C0…>]', {}, 2)
      return out(await call(config, 'GET', `/orgs/${seg(org)}/google-organisation`))
    }
    case 'wallet': {
      const org = o.org ?? (await onlyMeteredOrg(config))
      if (sub === 'top-up') {
        const dollars = Number(arg)
        if (!Number.isFinite(dollars) || dollars <= 0)
          throw new BhError('bh wallet top-up <dollars>', {}, 2)
        return out(
          await call(config, 'POST', `/orgs/${seg(org)}/wallet/top-up`, {
            amountCents: Math.round(dollars * 100),
          }),
        )
      }
      if (sub === 'credit') {
        const dollars = Number(arg)
        if (!Number.isFinite(dollars) || dollars <= 0 || !o.org || !o.note)
          throw new BhError('bh wallet credit <dollars> --org <slug> --note <text>', {}, 2)
        return out(
          await call(config, 'POST', `/orgs/${seg(o.org)}/wallet/credit`, {
            amountCents: Math.round(dollars * 100),
            note: o.note,
          }),
        )
      }
      return out(
        await call(config, 'GET', `/orgs/${seg(org)}/wallet${o.limit ? `?limit=${o.limit}` : ''}`),
      )
    }
    case 'org':
      if (sub === 'create')
        return out(
          await call(config, 'POST', '/orgs', {
            slug: arg,
            name: o.name,
            ...(o.billing ? { billing: o.billing } : {}),
          }),
        )
      if (sub === 'billing')
        return out(await call(config, 'PATCH', `/orgs/${seg(arg)}`, { billing: pos[3] }))
      if (sub === 'agency-sql') {
        if (pos[3] !== 'on' && pos[3] !== 'off')
          throw new BhError(
            `agency-sql takes on or off, not ${pos[3] ?? 'nothing'}`,
            { hint: 'bh org agency-sql <slug> on|off' },
            2,
          )
        return out(await call(config, 'PATCH', `/orgs/${seg(arg)}`, { agencySql: pos[3] === 'on' }))
      }
      if (sub === 'rename') {
        if (!o.slug && !o.name)
          throw new BhError('Name a new slug or name', {
            hint: 'bh org rename <slug> [--slug <new>] [--name <new>]',
          })
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/rename`, {
            ...(o.slug ? { slug: o.slug } : {}),
            ...(o.name ? { name: o.name } : {}),
          }),
        )
      }
      if (sub === 'delete')
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/remove`, {
            dryRun: Boolean(o['dry-run']),
            ...(o.to ? { to: o.to } : {}),
          }),
        )
      if (sub === 'protections' || sub === 'spend') {
        // No slug: the organisation of the project this command acts on (plugin#205).
        let org = arg
        if (!org) {
          if (!current)
            throw new BhError(
              'Which organisation?',
              {
                hint: `bh org ${sub} <slug>, or name a project: --project <slug>`,
              },
              2,
            )
          const project = (await call(config, 'GET', `/projects/${p()}`)) as {
            organisation_id: string
          }
          const orgs = (await call(config, 'GET', '/orgs')) as {
            id: string
            slug: string
          }[]
          const found = orgs.find((x) => x.id === project.organisation_id)
          if (!found)
            throw new BhError(
              `The organisation of project ${current.slug} is not one of yours`,
              { hint: `bh orgs lists them; bh org ${sub} <slug>` },
              2,
            )
          org = found.slug
        }
        if (sub === 'spend')
          return out(
            await call(
              config,
              'GET',
              `/orgs/${encodeURIComponent(org)}/spend${o.month ? `?month=${encodeURIComponent(o.month)}` : ''}`,
            ),
          )
        return out(await call(config, 'GET', `/orgs/${encodeURIComponent(org)}/protections`))
      }
      if ((sub === 'autopause' || sub === 'lead-cap') && pos[3] === undefined)
        throw new BhError(
          'Which organisation, and what value?',
          {
            hint: `bh org ${sub} <slug> ${sub === 'autopause' ? 'on|off' : '<n>|off'}`,
          },
          2,
        )
      if (sub === 'autopause') {
        if (pos[3] !== 'on' && pos[3] !== 'off')
          throw new BhError(`autopause takes on or off, not ${pos[3] ?? 'nothing'}`, {}, 2)
        return out(
          await call(config, 'PUT', `/orgs/${seg(arg)}/protections`, {
            autopause: pos[3] === 'on',
          }),
        )
      }
      if (sub === 'lead-cap') {
        const cap = pos[3] === 'off' ? null : Number(pos[3])
        if (cap !== null && !(Number.isInteger(cap) && cap > 0))
          throw new BhError(`lead-cap takes a whole number above 0 or off, not ${pos[3]}`, {}, 2)
        return out(
          await call(config, 'PUT', `/orgs/${seg(arg)}/protections`, {
            dailyLeadCap: cap,
          }),
        )
      }
      if (sub === 'tenant-contact') {
        if (!arg)
          throw new BhError(
            'Which organisation?',
            { hint: 'bh org tenant-contact <slug> [<user-id>|off]' },
            2,
          )
        if (pos[3] === undefined)
          return out(await call(config, 'GET', `/orgs/${seg(arg)}/tenant-contact`))
        return out(
          await call(config, 'PUT', `/orgs/${seg(arg)}/tenant-contact`, {
            userId: pos[3] === 'off' ? null : pos[3],
          }),
        )
      }
      if (sub === 'approve') return out(await call(config, 'POST', `/orgs/${seg(arg)}/approve`))
      if (sub === 'leave')
        return out(
          await call(
            config,
            'POST',
            `/orgs/${seg(arg)}/leave`,
            o.reason ? { reason: o.reason } : {},
          ),
        )
      if (sub === 'leaving') return out(await call(config, 'GET', `/orgs/${seg(arg)}/leave`))
      if (sub === 'erase') {
        if (!o.email && !o.linkedin && !o.phone && !o.contact)
          throw new BhError('erase needs --email, --linkedin, --phone or --contact', {}, 2)
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/erasures`, {
            ...(o.email ? { email: o.email } : {}),
            ...(o.linkedin ? { linkedinUrl: o.linkedin } : {}),
            ...(o.phone ? { phone: o.phone } : {}),
            ...(o.contact ? { contactId: o.contact } : {}),
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      }
      if (sub === 'erasures')
        return out(
          await call(
            config,
            'GET',
            `/orgs/${seg(arg)}/erasures${o.limit ? `?limit=${o.limit}` : ''}`,
          ),
        )
      if (sub === 'tier') {
        if (o.grant !== undefined) {
          const leads = Number(o.grant)
          if (!Number.isInteger(leads) || leads < 1 || !o.note)
            throw new BhError('bh org tier <slug> --grant <leads> --note <text>', {}, 2)
          return out(
            await call(config, 'POST', `/orgs/${seg(arg)}/tier/grant`, {
              leadsPerMonth: leads,
              note: o.note,
            }),
          )
        }
        return out(
          o.price
            ? await call(config, 'POST', `/orgs/${seg(arg)}/tier`, {
                priceId: o.price,
              })
            : await call(config, 'GET', `/orgs/${seg(arg)}/tier`),
        )
      }
      if (sub === 'dialer' && pos[3] === 'new')
        return out(await call(config, 'POST', `/orgs/${seg(arg)}/dialer`))
      if (sub === 'dialer')
        return out(
          await call(config, 'PUT', `/orgs/${seg(arg)}/dialer`, {
            organizationId: pos[3] === 'none' ? null : pos[3],
          }),
        )
      if (sub === 'members') return out(await call(config, 'GET', `/orgs/${seg(arg)}/members`))
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/members`, {
            email: o.email,
            ...(o.name ? { name: o.name } : {}),
            ...(o.role ? { role: o.role } : {}),
            ...(o['no-invite'] ? { invite: false } : {}),
          }),
        )
      if (sub === 'invite') {
        if (!pos[3])
          throw new BhError(
            'Which member?',
            { hint: 'bh org members <org> lists them, with ids' },
            2,
          )
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/members/${seg(pos[3])}/invite`, {}),
        )
      }
      if (sub === 'role')
        return out(
          await call(config, 'PATCH', `/orgs/${seg(arg)}/members/${seg(pos[3])}`, { role: o.role }),
        )
      if (sub === 'remove')
        return out(await call(config, 'DELETE', `/orgs/${seg(arg)}/members/${seg(pos[3])}`))
      break
    case 'staff': {
      const staff = `/orgs/${seg(arg)}/staff`
      const onOff = (flag: string, v: string | undefined) => {
        if (v !== 'on' && v !== 'off')
          throw new BhError(`--${flag} takes on or off, not ${v ?? 'nothing'}`, {}, 2)
        return v === 'on'
      }
      const orNone = (v: string) => (v === 'none' ? null : v)
      if (sub === 'list') return out(await call(config, 'GET', staff))
      if (sub === 'add') {
        if (!o.user || !o.title || !o.started)
          throw new BhError(
            'Who, as what, and since when?',
            {
              hint: 'bh staff add <org> --user <user-id> --title <t> --started <YYYY-MM-DD>; bh org members <org> lists the ids',
            },
            2,
          )
        return out(
          await call(config, 'POST', staff, {
            userId: o.user,
            title: o.title,
            startedOn: o.started,
            ...(o['reports-to'] ? { reportsTo: o['reports-to'] } : {}),
            ...(o.kind ? { kind: o.kind } : {}),
            ...(o.country ? { country: o.country } : {}),
            ...(o.manager !== undefined ? { manager: onOff('manager', o.manager) } : {}),
            ...(o.position ? { positionId: orNone(o.position) } : {}),
          }),
        )
      }
      if (!pos[3])
        throw new BhError(
          'Which employee?',
          { hint: 'bh staff list <org> lists them, with ids' },
          2,
        )
      const one = `${staff}/${seg(pos[3])}`
      if (sub === 'set')
        return out(
          await call(config, 'PATCH', one, {
            ...(o.title ? { title: o.title } : {}),
            ...(o['reports-to'] ? { reportsTo: orNone(o['reports-to']) } : {}),
            ...(o.kind ? { kind: o.kind } : {}),
            ...(o.country ? { country: orNone(o.country) } : {}),
            ...(o.started ? { startedOn: o.started } : {}),
            ...(o.manager !== undefined ? { manager: onOff('manager', o.manager) } : {}),
            ...(o.position ? { positionId: orNone(o.position) } : {}),
          }),
        )
      if (sub === 'end') {
        if (!o['last-day'])
          throw new BhError(
            'Their last day?',
            { hint: 'bh staff end <org> <id> --last-day <YYYY-MM-DD>' },
            2,
          )
        return out(await call(config, 'PATCH', one, { endedOn: o['last-day'] }))
      }
      if (sub === 'rehire') return out(await call(config, 'PATCH', one, { endedOn: null }))
      if (sub === 'changes') return out(await call(config, 'GET', `${one}/changes`))
      break
    }
    case 'agency-workspace': {
      // An agency's own Google Workspace (docs/decisions/agency-workspace.md).
      const org = o.org ?? (await onlyAgencyOrg(config))
      const ws = `/orgs/${seg(org)}/workspace`
      if (!sub) {
        const found = (await call(config, 'GET', ws)) as AgencyWorkspaceAnswer | null
        if (found) return out(agencyWorkspaceShown(found))
        return out({
          connected: false,
          org,
          hint: `A platform admin connects it: bh agency-workspace connect --org ${org} --domain <d> --key <service account JSON file> --directory-admin <email>`,
        })
      }
      if (sub === 'connect') {
        if (!o.domain || !o.key || !o['directory-admin'])
          throw new BhError(
            'Which domain, with which key, read as which admin?',
            {
              hint: 'bh agency-workspace connect --domain <d> --key <service account JSON file|-> --directory-admin <email>',
            },
            2,
          )
        const key = (await readText(o.key)).trim()
        try {
          JSON.parse(key)
        } catch {
          // Never the key itself: it opens every user of the agency's Workspace.
          throw new BhError(
            `${o.key === '-' ? 'stdin' : o.key} is not a service account's JSON key`,
            { hint: "the JSON file Google Cloud gives when a service account's key is made" },
            2,
          )
        }
        const answer = (await call(config, 'PUT', ws, {
          domain: o.domain,
          key,
          directoryAdmin: o['directory-admin'],
        })) as AgencyWorkspaceAnswer
        return out(agencyWorkspaceShown(answer))
      }
      if (sub === 'resume') {
        const answer = (await call(config, 'POST', `${ws}/resume`)) as AgencyWorkspaceAnswer
        return out(agencyWorkspaceShown(answer))
      }
      if (sub === 'disconnect') {
        if (!o.confirm)
          throw new BhError(
            `Disconnecting drops ${org}'s Workspace key and disconnects every one of its mailboxes: nothing is sent from them again until a platform admin connects it anew`,
            { hint: 'bh agency-workspace disconnect --confirm' },
            2,
          )
        return out(await call(config, 'DELETE', ws))
      }
      if (sub === 'changes') return out(await call(config, 'GET', `${ws}/changes`))
      if (sub === 'users') {
        const users = (await call(config, 'GET', `${ws}/users`)) as {
          address: string
          name: string
          unit: string
          mailboxId: string | null
          senderId: string | null
          sender: string | null
          project: string | null
          status: string | null
        }[]
        return out(
          users.map((u) => ({
            address: u.address,
            name: u.name,
            unit: u.unit,
            added: u.mailboxId !== null,
            project: u.project,
            sender: u.sender,
            status: u.status,
            mailboxId: u.mailboxId,
          })),
        )
      }
      if (sub === 'add') {
        if (o.all && o.address) throw new BhError('Either --address or --all, not both', {}, 2)
        if (!o.project)
          throw new BhError(
            'Which project do they send for?',
            {
              hint: 'bh agency-workspace add --project <slug> [--sender <name>] --address <a>…; bh projects lists them',
            },
            2,
          )
        let addresses: string[]
        if (o.all) {
          const users = (await call(config, 'GET', `${ws}/users`)) as {
            address: string
            project: string | null
          }[]
          addresses = users.filter((u) => u.project === null).map((u) => u.address)
          if (!addresses.length)
            return out({
              added: [],
              kept: [],
              note: 'Every user inside the boundary is on a project already',
            })
        } else {
          // --address is one value elsewhere; here it repeats, and a repeat must not drop the others.
          const given = o.address
            ? (parseArgs({
                args: argumentsOf(argv, FLAGS),
                allowPositionals: true,
                options: { ...FLAGS, address: { type: 'string', multiple: true } },
              }).values.address ?? [])
            : []
          addresses = given.flatMap(list)
          if (!addresses.length)
            throw new BhError(
              'Which users?',
              {
                hint: 'bh agency-workspace add --project <slug> [--sender <name>] --address <a> [--address <a>]… or --all; bh agency-workspace users lists them',
              },
              2,
            )
        }
        const done: { added: unknown[]; kept: string[] } = { added: [], kept: [] }
        for (let i = 0; i < addresses.length; i += AGENCY_WORKSPACE_ADD_CHUNK) {
          const part = (await call(config, 'POST', `${ws}/senders`, {
            project: o.project,
            ...(o.sender ? { sender: o.sender } : {}),
            addresses: addresses.slice(i, i + AGENCY_WORKSPACE_ADD_CHUNK),
          })) as { added: unknown[]; kept: string[] }
          done.added.push(...part.added)
          done.kept.push(...part.kept)
        }
        return out(done)
      }
      break
    }
    case 'kpis': {
      const month = o.month ? `?month=${encodeURIComponent(o.month)}` : ''
      if (sub === 'replay') return out(await call(config, 'POST', '/kpis/replay'))
      if (sub === 'list') return out(await call(config, 'GET', `/orgs/${seg(arg)}/kpis${month}`))
      if (sub === 'show') {
        if (!pos[3])
          throw new BhError('Whose?', { hint: 'bh kpis list <org> lists them, with ids' }, 2)
        return out(await call(config, 'GET', `/orgs/${seg(arg)}/kpis/${seg(pos[3])}${month}`))
      }
      break
    }
    case 'positions': {
      const positions = `/orgs/${seg(arg)}/positions`
      const kpisOf = (v: string | undefined) =>
        v
          ? {
              kpis: v
                .split(',')
                .map((k) => k.trim())
                .filter(Boolean),
            }
          : {}
      const targetsOf = (v: string | undefined) => {
        if (!v) return {}
        const targets: Record<string, number | null> = {}
        for (const pair of v.split(',')) {
          const [kpi, n] = pair.split('=').map((x) => x.trim())
          if (!kpi || n === undefined || (n !== 'none' && !Number.isFinite(Number(n))))
            throw new BhError(`--target takes kpi=n or kpi=none, not ${pair}`, {}, 2)
          targets[kpi] = n === 'none' ? null : Number(n)
        }
        return { targets }
      }
      const from = o.from ? { from: o.from } : {}
      if (sub === 'list')
        return out(
          await call(
            config,
            'GET',
            `${positions}${o.month ? `?month=${encodeURIComponent(o.month)}` : ''}`,
          ),
        )
      if (sub === 'add') {
        if (!o.name || !o.kpis)
          throw new BhError(
            'What is it called, and which KPIs does it judge?',
            { hint: 'bh positions add <org> --name SDR --kpis meetings_booked,held_rate' },
            2,
          )
        return out(
          await call(config, 'POST', positions, {
            name: o.name,
            ...kpisOf(o.kpis),
            ...targetsOf(o.target),
            ...from,
          }),
        )
      }
      if (sub === 'set') {
        if (!pos[3])
          throw new BhError(
            'Which position?',
            { hint: 'bh positions list <org> lists them, with ids' },
            2,
          )
        return out(
          await call(config, 'PATCH', `${positions}/${seg(pos[3])}`, {
            ...(o.name ? { name: o.name } : {}),
            ...kpisOf(o.kpis),
            ...targetsOf(o.target),
            ...from,
          }),
        )
      }
      break
    }
    case 'agency':
      if (sub === 'senders') return out(await call(config, 'GET', `/orgs/${seg(arg)}/senders`))
      if (sub === 'add') {
        const sender = (await call(config, 'POST', `/orgs/${seg(arg)}/senders`, {
          name: o.name,
          ...(o.title ? { title: o.title } : {}),
          ...(o.signature ? { signature: o.signature } : {}),
          ...(await signatureHtml(o['signature-html-file'])),
        })) as { id: string }
        if (!o.company) return out(sender)
        const company = (await call(
          config,
          'POST',
          `/orgs/${seg(arg)}/companies/${encodeURIComponent(o.company)}/people`,
          { senderId: sender.id },
        )) as { company: string }
        return out({ ...sender, company: company.company })
      }
      if (sub === 'remove')
        return out(await call(config, 'DELETE', `/orgs/${seg(arg)}/senders/${seg(pos[3])}`))
      if (sub === 'mailbox')
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/mailboxes/connect`, {
            provider: o.provider,
            senderId: o.sender,
            ...(o['daily-limit'] ? { dailyLimit: Number(o['daily-limit']) } : {}),
            ...(o['delay-min'] ? { delayMinSeconds: Number(o['delay-min']) } : {}),
            ...(o['delay-max'] ? { delayMaxSeconds: Number(o['delay-max']) } : {}),
            ...(o.warmed ? { warmed: true } : {}),
            ...(o['not-warmed'] ? { warmed: false } : {}),
          }),
        )
      if (sub === 'smtp' || sub === 'jmap')
        return addPasswordMailboxes(
          config,
          `/orgs/${seg(arg)}/mailboxes/${seg(sub)}`,
          need(o.file),
          {
            senderId: o.sender,
            ...mailboxLimits(o),
          },
        )
      // The agency's own domains and the mailboxes on them, for its own senders.
      if (sub === 'domains') return out(await call(config, 'GET', `/orgs/${seg(arg)}/domains`))
      if (sub === 'quote')
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/domains/quote`, {
            domains: pos.slice(3),
          }),
        )
      if (sub === 'closeouts')
        return out(
          await call(config, 'GET', `/orgs/${seg(arg)}/domains/closeouts?${closeoutQuery(o)}`),
        )
      if (sub === 'approve')
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/domains`, {
            domains: pos.slice(3),
            maxCents: Number(o['max-cents']),
            ...(o.closeout ? { closeout: true } : {}),
            ...(o.redirect ? { redirectTo: o.redirect } : {}),
            ...(o.platform ? { platform: o.platform } : {}),
            ...(o.tenant ? { tenant: o.tenant } : {}),
            ...(o.company ? { company: o.company } : {}),
          }),
        )
      if (sub === 'retry') {
        const name = (pos[3] ?? '').toLowerCase()
        const domains = (await call(config, 'GET', `/orgs/${seg(arg)}/domains`)) as {
          id: string
          domain: string
        }[]
        const found = domains.find((d) => d.domain.toLowerCase() === name)
        if (!found)
          throw new BhError(
            `${name || 'That'} is not one of ${arg}'s domains`,
            { hint: `bh agency domains ${arg}` },
            2,
          )
        return out(await call(config, 'POST', `/domains/${seg(found.id)}/retry`, {}))
      }
      if (sub === 'order') {
        const name = (pos[3] ?? '').toLowerCase()
        const domains = (await call(config, 'GET', `/orgs/${seg(arg)}/domains`)) as {
          id: string
          domain: string
        }[]
        const domain = domains.find((d) => d.domain === name)
        if (!domain)
          throw new BhError(`${name || 'That'} is not one of ${arg}'s domains`, {
            hint: `bh agency domains ${arg}`,
          })
        const mailboxes = o.file
          ? await readRows(o.file)
          : [
              {
                firstName: o['first-name'],
                lastName: o['last-name'],
                username: o.username,
              },
            ]
        return out(
          await call(config, 'POST', `/domains/${seg(domain.id)}/mailboxes`, {
            mailboxes,
            ...(o.sender ? { senderId: o.sender } : {}),
          }),
        )
      }
      if (sub === 'orders')
        return out(await call(config, 'GET', `/orgs/${seg(arg)}/mailbox-orders`))
      if (sub === 'linkedin')
        return out(
          await call(config, 'POST', `/orgs/${seg(arg)}/linkedin-accounts`, {
            unipileAccountId: pos[3],
            senderId: o.sender,
            ...(o['invite-limit'] ? { dailyInviteLimit: Number(o['invite-limit']) } : {}),
            ...(o['message-limit'] ? { dailyMessageLimit: Number(o['message-limit']) } : {}),
            ...yesNo('ramp', o.ramp),
            ...(o.workspace ? { workspace: o.workspace } : {}),
          }),
        )
      break
    case 'network':
      if (!sub) throw new BhError('Which organisation?', { hint: 'bh network belkins' }, 2)
      return out(await call(config, 'GET', `/orgs/${encodeURIComponent(sub)}/network`))
    case 'company':
      return company(config, sub, pos.slice(2), o)
    case 'commitment':
      if (!sub) return out(await call(config, 'GET', `/projects/${p()}/commitment`))
      if (sub === 'remove') return out(await call(config, 'DELETE', `/projects/${p()}/commitment`))
      if (sub === 'set') {
        if (!o.meetings || !o.months || !o.from)
          throw new BhError(
            'How many meetings, over how many months, from which month?',
            { hint: 'bh commitment set --meetings <n> --months <n> --from <YYYY-MM>' },
            2,
          )
        return out(
          await call(config, 'PUT', `/projects/${p()}/commitment`, {
            meetings: Number(o.meetings),
            months: Number(o.months),
            starts: o.from,
            ...(o.counts ? { counts: o.counts } : {}),
          }),
        )
      }
      break
    case 'goal':
      if (sub === 'remove')
        return out(await call(config, 'DELETE', `/projects/${p()}/goals/${seg(arg)}`))
      if (sub === 'done')
        return out(
          await call(config, 'PUT', `/projects/${p()}/goals/${seg(arg)}/done`, {
            done: Number(o.done),
          }),
        )
      if (sub === 'set')
        return out(
          await call(config, 'PUT', `/projects/${p()}/goals/${seg(arg)}`, {
            meetingsTarget: Number(o.target),
            ...(o.counts ? { counts: o.counts } : {}),
          }),
        )
      break
    case 'contact':
    case 'contacts':
      if (sub === 'upsert') return batch(`/projects/${p()}/contacts`)
      if (sub === 'duplicates')
        return out(await call(config, 'GET', `/projects/${p()}/contacts/duplicates`))
      if (sub === 'namesakes') {
        if (!arg || !pos[3] || !o.note)
          throw new BhError(
            'Which two contacts are two people, and how do you know?',
            {
              hint: 'bh contacts namesakes <id> <other-id> --note <why>; bh contacts duplicates lists pairs',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/namesakes`, {
            other: pos[3],
            note: o.note,
          }),
        )
      }
      if (sub === 'merge') {
        if (!arg || !pos[3])
          throw new BhError(
            'Which contact stays, and which goes?',
            {
              hint: 'bh contacts merge <keep-id> <drop-id> [--dry-run] [--stop <lead-id>]; bh contacts duplicates lists pairs',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/merge`, {
            drop: pos[3],
            dryRun: Boolean(o['dry-run']),
            ...(o.stop ? { stopLead: o.stop } : {}),
          }),
        )
      }
      if (sub === 'employer') {
        if (!arg)
          throw new BhError(
            'Which contact?',
            {
              hint: 'bh contacts employer <id> [--live] [--confirm --note <how you know>] [--same-person | --linkedin <their profile> | --clear-linkedin]',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/employer`, {
            ...(o.confirm ? { confirm: true } : {}),
            ...(o.unconfirm ? { unconfirm: true } : {}),
            ...(o['clear-linkedin'] ? { clearLinkedin: true } : {}),
            ...(o['same-person'] ? { samePerson: true } : {}),
            ...(o.linkedin ? { linkedinUrl: o.linkedin } : {}),
            ...(o.live ? { live: true } : {}),
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      }
      if (sub === 'archive') {
        const ids = pos.slice(2)
        if (!ids.length || !o.note)
          throw new BhError(
            'Which contacts, and why?',
            {
              hint: 'bh contacts archive <id> [<id>…] --note "asked to remove: two rows nobody can tell apart"',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/contacts/archive`, {
            ids,
            note: o.note,
            ...(o.undo ? { undo: true } : {}),
          }),
        )
      }
      if (sub === 'move') {
        if (!arg || !o.company)
          throw new BhError(
            'Which contact, and to which company?',
            { hint: 'bh contacts move <id> --company doordash.com [--note <t>]' },
            2,
          )
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/move`, {
            company: o.company,
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      }
      if (sub === 'rename') {
        if (!arg || (!o['first-name'] && !o['last-name']))
          throw new BhError(
            'Which contact, and which name?',
            { hint: 'bh contacts rename <id> --first-name Lillian --last-name Centeno' },
            2,
          )
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/name`, {
            ...(o['first-name'] ? { firstName: o['first-name'] } : {}),
            ...(o['last-name'] ? { lastName: o['last-name'] } : {}),
            ...(o.note ? { note: o.note } : {}),
          }),
        )
      }
      if (sub === 'depart') {
        if (!arg)
          throw new BhError('Which contact?', { hint: 'bh contacts depart <id> --reason <t>' }, 2)
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/depart`, {
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o.undo ? { undo: true } : {}),
          }),
        )
      }
      if (cmd === 'contact')
        throw new BhError(`Unknown command: ${pos.join(' ')}`, { hint: 'bh --help' }, 2)
      return out(
        await call(
          config,
          'GET',
          `/projects/${p()}/contacts?${new URLSearchParams({
            ...(o.q ? { q: o.q } : {}),
            ...(o.label ? { label: o.label } : {}),
          })}`,
        ),
      )
    case 'phones': {
      if (sub === 'add') {
        if (o.file) return batch(`/projects/${p()}/phones`)
        if (!arg || !o.number || !o.source)
          throw new BhError(
            'Which contact, which number, found where?',
            {
              hint: 'bh phones add <contact-id> --number +12015550100 --source apollo, or --file',
            },
            2,
          )
        return batch(`/projects/${p()}/phones`, [
          {
            contactId: arg,
            number: o.number,
            source: o.source,
            ...(o.kind ? { kind: o.kind } : {}),
            ...(o.confidence ? { confidence: o.confidence } : {}),
            ...(o.dnc ? { dnc: true } : {}),
            ...(o['dnc-reason'] ? { dncReason: o['dnc-reason'] } : {}),
            ...(o['dnc-note'] ? { dncNote: o['dnc-note'] } : {}),
          },
        ])
      }
      if (sub === 'set') {
        if (!arg) throw new BhError('Which number?', { hint: 'bh phones <contact-id>' }, 2)
        return out(
          await call(config, 'PATCH', `/phones/${seg(arg)}`, {
            ...(o.state ? { state: o.state } : {}),
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o.rank ? { rank: Number(o.rank) } : {}),
            ...(o.kind ? { kind: o.kind } : {}),
          }),
        )
      }
      if (!sub) throw new BhError('Whose numbers?', { hint: 'bh phones <contact-id>' }, 2)
      return out(await call(config, 'GET', `/contacts/${seg(sub)}/phones`))
    }
    case 'labels':
      return out(await call(config, 'GET', `/projects/${p()}/labels`))
    case 'label': {
      if (!arg)
        throw new BhError('Which label?', { hint: 'bh label add Partner --company acme.com' }, 2)
      if (sub === 'add' || sub === 'remove') {
        const { companies, contacts } = await labelTargets(o)
        const answers = []
        // In parts of LABEL_CHUNK, each list on its own: the engine takes that many of each.
        for (let i = 0; i < Math.max(companies.length, contacts.length); i += LABEL_CHUNK)
          answers.push(
            (await call(
              config,
              'POST',
              `/projects/${p()}/labels/${sub === 'add' ? 'apply' : 'remove'}`,
              {
                label: arg,
                companies: companies.slice(i, i + LABEL_CHUNK),
                contacts: contacts.slice(i, i + LABEL_CHUNK),
              },
            )) as LabelAnswer,
          )
        return out(mergeLabelAnswers(answers))
      }
      if (sub === 'create')
        return out(await call(config, 'POST', `/projects/${p()}/labels`, { name: arg }))
      if (sub === 'rename' || sub === 'delete') {
        const labels = (await call(config, 'GET', `/projects/${p()}/labels`)) as {
          id: string
          name: string
        }[]
        const found = labels.find((l) => l.name.toLowerCase() === arg.toLowerCase())
        if (!found)
          throw new BhError(
            `Project ${current!.slug} has no label named ${arg}`,
            { hint: 'bh labels lists them' },
            2,
          )
        if (sub === 'delete')
          return out(await call(config, 'DELETE', `/projects/${p()}/labels/${seg(found.id)}`))
        return out(
          await call(config, 'PATCH', `/projects/${p()}/labels/${seg(found.id)}`, { name: o.name }),
        )
      }
      break
    }
    case 'esp':
      return out(await call(config, 'GET', `/projects/${p()}/esp`))
    case 'dnc':
      if (!sub || sub === 'list') {
        // Every entry, a page at a time: a project's list can run past one page.
        const query = new URLSearchParams({
          ...(o.q ? { q: o.q } : {}),
          ...(o.kind ? { kind: o.kind } : {}),
          ...(o.reason ? { reason: o.reason } : {}),
          limit: String(DNC_PAGE),
        })
        const rows: unknown[] = []
        for (let offset = 0; ; offset += DNC_PAGE) {
          query.set('offset', String(offset))
          const page = (await call(config, 'GET', `/projects/${p()}/dnc?${query}`)) as unknown[]
          rows.push(...page)
          if (page.length < DNC_PAGE) break
        }
        return out(rows)
      }
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/dnc`, {
            kind: o.kind,
            value: o.value,
            reason: o.reason,
            ...(o.note ? { note: o.note } : {}),
            ...(o.company ? { company: o.company } : {}),
            ...(o['every-project'] ? { everyProject: true } : {}),
          }),
        )
      if (sub === 'remove')
        return out(
          await call(
            config,
            'DELETE',
            `/dnc/${seg(arg)}`,
            o.reason ? { why: o.reason } : undefined,
          ),
        )
      if (sub === 'sources') {
        if (!arg || arg === 'list')
          return out(await call(config, 'GET', `/projects/${p()}/dnc/sources`))
        const source = pos[3]
        if (!source)
          throw new BhError(
            'Whose list?',
            { hint: `bh dnc sources ${arg} <project slug> --project <this project>` },
            2,
          )
        if (arg === 'add')
          return out(
            await call(config, 'POST', `/projects/${p()}/dnc/sources`, {
              source,
              ...(o.note ? { note: o.note } : {}),
            }),
          )
        if (arg === 'remove')
          return out(await call(config, 'DELETE', `/projects/${p()}/dnc/sources/${seg(source)}`))
      }
      if (sub === 'import') {
        const rows = (await readDncCsv(need(arg ?? o.file))).map((r) => ({
          kind: r.kind,
          value: r.value,
          reason: r.reason ?? o.reason,
          ...(r.note || o.note ? { note: r.note ?? o.note } : {}),
          ...(r.company ? { company: r.company } : {}),
          ...(o['every-project'] ? { everyProject: true } : {}),
        }))
        if (rows.some((r) => !r.reason))
          throw new BhError(
            'Why may these not be written to?',
            { hint: 'pass --reason, or give the file a reason column' },
            2,
          )
        const answer = await sendRows(config, `/projects/${p()}/dnc/import`, rows, {
          rows: DNC_CHUNK,
          bytes: 2 * 1024 * 1024,
        })
        out(answer)
        const refused = refusedIn(answer)
        if (refused) {
          process.stderr.write(
            `refused: ${refused} ${refused === 1 ? 'row' : 'rows'}, see "invalid"\n`,
          )
          process.exitCode = 1
        }
        return
      }
      if (sub === 'check') {
        const values = o.file ? (await readDncCsv(o.file)).map((r) => r.value) : pos.slice(2)
        if (!values.length)
          throw new BhError(
            'Which addresses or domains?',
            {
              hint: 'bh dnc check ann@acme.com acme.com, or bh dnc check --file <csv>',
            },
            2,
          )
        const parts: string[][] = []
        for (let i = 0; i < values.length; i += DNC_CHUNK)
          parts.push(values.slice(i, i + DNC_CHUNK))
        const answers: unknown[] = []
        for (const part of parts)
          answers.push(await call(config, 'POST', `/projects/${p()}/dnc/check`, part))
        const answer = merge(answers)
        out(answer)
        // A value the engine could not read is not "not blocked": say so and fail (#1486).
        const invalid = (answer as { invalid?: unknown[] }).invalid?.length ?? 0
        if (invalid) {
          process.stderr.write(
            `not checked: ${invalid} ${invalid === 1 ? 'value' : 'values'}, see "invalid"\n`,
          )
          process.exitCode = 1
        }
        return
      }
      break
    case 'enroll':
      // One request, not chunks: a dry run and the persona cap answer for the batch as a whole.
      return out(
        await call(config, 'POST', `/strategies/${seg(sub)}/enroll`, {
          leads: await readRows(need(o.file)),
          dryRun: Boolean(o['dry-run']),
          ...(o['allow-namesakes'] ? { allowNamesakes: true } : {}),
          ...(o['allow-written-before'] ? { allowWrittenBefore: true } : {}),
          ...(o['allow-replied'] ? { allowReplied: true } : {}),
          ...(o['allow-completed'] ? { allowCompleted: true } : {}),
          ...(o['client-list'] ? { clientList: o['client-list'] } : {}),
        }),
      )
    case 'stand':
      // One person, or a file of them: sourcing stands fifty at a time, and fifty round trips is
      // the difference between a step and a wait.
      if (o.file) return batch(`/strategies/${seg(sub)}/contacts`)
      return out(
        await call(config, 'POST', `/strategies/${seg(sub)}/contacts`, {
          contactId: o.contact,
          status: o.status,
          ...(o.persona ? { personaId: o.persona } : {}),
          ...(o.reason ? { reason: o.reason } : {}),
        }),
      )
    case 'worked':
      return batch(`/strategies/${seg(sub)}/companies`)
    case 'copy':
      if (sub === 'queue') {
        const page = (limit: string | undefined, offset: string | undefined) =>
          call(
            config,
            'GET',
            `/strategies/${seg(arg)}/copy-queue?${new URLSearchParams({
              ...(limit ? { limit } : {}),
              ...(offset ? { offset } : {}),
            })}`,
          ) as Promise<unknown[]>
        if (!o.all) return out(await page(o.limit, o.offset))
        // Every message waiting for copy, a page of 200 at a time (belkins-home-plugin#204).
        const all: unknown[] = []
        for (let offset = Number(o.offset ?? 0); ; offset += 200) {
          const rows = await page('200', String(offset))
          all.push(...rows)
          if (rows.length < 200) break
        }
        return out(all)
      }
      // One request, not chunks: the engine writes all of the copy or none of it.
      if (sub === 'write') {
        const messages = await readRows(need(o.file))
        if (messages.length > COPY_WRITE_MAX)
          throw new BhError(
            `${messages.length} messages; bh copy write takes at most ${COPY_WRITE_MAX} at a time, all or none`,
            {
              hint: `Split the file into parts of ${COPY_WRITE_MAX} or fewer (by strategy, or keeping each lead's messages together) and write each`,
            },
            2,
          )
        const written = (await call(config, 'POST', '/copy', {
          messages,
          ...(o.replace ? { replace: true } : {}),
        }).catch((error: unknown) => {
          throw error instanceof BhError && error.unsure ? copyUnanswered(error, messages) : error
        })) as { withProblems?: number }
        out(written)
        if (written.withProblems)
          process.stderr.write(
            `written, with house problems on ${written.withProblems} ${written.withProblems === 1 ? 'message' : 'messages'}: see "messages" (bh copy check reports the same)\n`,
          )
        return
      }
      if (sub === 'clear') {
        const ids = pos.slice(2)
        if (!ids.length)
          throw new BhError(
            'Which message?',
            { hint: 'bh copy clear <message-id> [<message-id> …]' },
            2,
          )
        const answers = []
        for (const id of ids)
          answers.push(await call(config, 'POST', `/messages/${seg(id)}/clear-copy`, {}))
        return out(answers.length === 1 ? answers[0] : answers)
      }
      if (sub === 'approve') {
        if (!arg) throw new BhError('Which strategy?', { hint: 'bh copy approve <strategy-id>' }, 2)
        return out(await call(config, 'POST', `/strategies/${seg(arg)}/copy/approve`, {}))
      }
      if (sub === 'unlock') {
        if (!arg || !o.why)
          throw new BhError(
            'Which strategy, and why?',
            {
              hint: 'bh copy unlock <strategy-id> --why "<what changes and who asked>"; only on a person\'s own yes',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/copy/unlock`, { why: o.why }),
        )
      }
      if (sub === 'test') {
        if (!arg || !o.to)
          throw new BhError(
            'Which step, to which address?',
            { hint: 'bh copy test <message-id> --to you@company.com' },
            2,
          )
        return out(
          await call(config, 'POST', `/messages/${seg(arg)}/test`, {
            to: o.to,
          }),
        )
      }
      if (sub === 'samples') {
        if (!arg) throw new BhError('Which strategy?', { hint: 'bh copy samples <strategy-id>' }, 2)
        return out(await call(config, 'GET', `/strategies/${seg(arg)}/samples`))
      }
      if (sub === 'sample') {
        if (!arg)
          throw new BhError(
            'Which strategy?',
            {
              hint: 'bh copy sample <strategy-id> --file samples.json [--replace]',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/samples`, {
            samples: await readRows(need(o.file)),
            replace: Boolean(o.replace),
          }),
        )
      }
      if (sub === 'versions')
        return out(await call(config, 'GET', `/projects/${p()}/copy-versions`))
      if (sub === 'version')
        return out(
          await call(config, 'POST', `/projects/${p()}/copy-versions`, {
            versions: await readRows(need(o.file)),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      if (sub === 'sample-remove') {
        if (!arg || !pos[3])
          throw new BhError(
            'Which strategy, which sample?',
            { hint: 'bh copy sample-remove <strategy-id> <sample-id>' },
            2,
          )
        return out(await call(config, 'DELETE', `/strategies/${seg(arg)}/samples/${seg(pos[3])}`))
      }
      if (sub === 'check') {
        // A file over what the engine checks at once goes in parts, answered as one; colleagues
        // are then compared within each part and with copy already written, and each part carries
        // the rest of the file's subjects, so a thread's subject is the file's in every part.
        // Without a file, one step's draft for a person the strategy has not enrolled
        // (belkins-home-plugin#1163).
        const messages = o.file
          ? await readRows(o.file)
          : o.strategy || o.contact || o.position || o.plan
            ? [await draftToCheck(config, o)]
            : await readRows(need(o.file))
        const answers = []
        for (const body of copyCheckParts(messages, COPY_CHECK_MAX, COPY_CHECK_BYTES))
          answers.push(await call(config, 'POST', '/copy/check', body))
        const checked = merge(answers) as { withProblems: number }
        out(checked)
        if (messages.length > COPY_WRITE_MAX)
          process.stderr.write(
            `${messages.length} messages: bh copy write takes at most ${COPY_WRITE_MAX} at a time, so write them in parts\n`,
          )
        if (checked.withProblems) process.exitCode = 1
        return
      }
      break
    case 'providers':
      if (sub === 'price') {
        if (!arg || !o.usd)
          throw new BhError(
            'Which provider, at what price?',
            { hint: 'bh providers price bettercontact --usd 0.05 --from 2026-12-09' },
            2,
          )
        return out(
          await call(config, 'PUT', `/providers/${seg(arg)}/credit-price`, {
            usdPerCredit: Number(o.usd),
            ...(o.from ? { from: o.from } : {}),
          }),
        )
      }
      if (sub === 'caps') return out(await call(config, 'GET', `/projects/${p()}/provider-caps`))
      if (sub === 'cap') {
        if (!arg || !o.usd)
          throw new BhError(
            'Which provider, at what daily cap?',
            {
              hint: 'bh providers cap apollo --usd 800 --reason "the sourcing run the client approved"',
            },
            2,
          )
        const dailyUsd = o.usd === 'default' ? null : Number(o.usd)
        if (dailyUsd !== null && !(Number.isFinite(dailyUsd) && dailyUsd >= 0))
          throw new BhError(`${o.usd} is not an amount`, { hint: 'Dollars, or default' }, 2)
        return out(
          await call(config, 'PUT', `/projects/${p()}/provider-caps/${seg(arg)}`, {
            dailyUsd,
            ...(o.reason ? { reason: o.reason } : {}),
          }),
        )
      }
      return out(await call(config, 'GET', '/providers'))
    case 'setting': {
      if (sub === 'list' && o.key) return out(await call(config, 'GET', `/settings/${seg(o.key)}`))
      const on = o.on === undefined ? [`project:${p()}`] : await placesOf(o.on)
      if (sub === 'list' || sub === 'show') {
        if (on.length !== 1)
          throw new BhError(
            'One place at a time',
            { hint: 'bh setting list --key <key> names everywhere it is set' },
            2,
          )
        const query = `?on=${encodeURIComponent(on[0]!)}`
        if (sub === 'list') return out(await call(config, 'GET', `/settings${query}`))
        if (!arg)
          throw new BhError('Which setting?', { hint: 'bh setting list names every one' }, 2)
        return out(await call(config, 'GET', `/settings/${seg(arg)}${query}`))
      }
      if (sub === 'set' || sub === 'unset') {
        const value = pos[3]
        if (!arg || (sub === 'set') !== (value !== undefined))
          throw new BhError(
            sub === 'set' ? 'Which setting, and what value?' : 'Which setting, with no value?',
            {
              hint: `bh setting ${sub} <key>${sub === 'set' ? ' <value>' : ''} --on project:<slug>`,
            },
            2,
          )
        return out(
          await call(config, 'POST', '/settings', {
            key: arg,
            ...(sub === 'set' ? { value } : { unset: true }),
            on,
            ...(o.until ? { until: o.until } : {}),
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o.was !== undefined ? { was: o.was } : {}),
            ...(o['dry-run'] ? { dryRun: true } : {}),
          }),
        )
      }
      break
    }
    case 'waive': {
      if (!sub || sub === 'list') {
        const query = new URLSearchParams()
        if (o.guard) query.set('guard', o.guard)
        if (o.project) query.set('project', o.project)
        return out(await call(config, 'GET', `/waivers${query.size ? `?${query}` : ''}`))
      }
      const guard = sub === 'end' ? arg : sub
      if (!guard || !o.for)
        throw new BhError(
          'Which guard, and for what?',
          { hint: 'bh waive <guard> --for lead:<id> --until <yyyy-mm-dd> --reason "<why>"' },
          2,
        )
      const places = await placesOf(o.for)
      const rest = {
        guard,
        for: places,
        ...(o.reason ? { reason: o.reason } : {}),
        ...(o['dry-run'] ? { dryRun: true } : {}),
      }
      if (sub === 'end') return out(await call(config, 'POST', '/waivers/end', rest))
      if (!o.until || !o.reason)
        throw new BhError(
          'Until which day, and why?',
          { hint: '--until <yyyy-mm-dd> (or --until none, for good) --reason "<why>"' },
          2,
        )
      return out(
        await call(config, 'POST', '/waivers', {
          ...rest,
          until: o.until === 'none' ? null : o.until,
        }),
      )
    }
    case 'limits':
      if (sub === 'read') return out(await call(config, 'POST', '/limits/read', {}))
      if (sub === 'set') {
        if (!arg || !o.below)
          throw new BhError(
            'Which tool, below how much?',
            { hint: 'bh limits set apollo --below 1000   (or --below off)' },
            2,
          )
        return out(
          await call(config, 'PUT', `/limits/${seg(arg)}`, {
            alertBelow: o.below === 'off' ? null : Number(o.below),
          }),
        )
      }
      if (sub === 'reset') {
        if (!arg) throw new BhError('Which tool?', { hint: 'bh limits reset apollo' }, 2)
        return out(await call(config, 'DELETE', `/limits/${seg(arg)}`))
      }
      if (sub === 'renews') {
        if (!arg || !o.day)
          throw new BhError(
            'Which tool, renewing on which day of the month?',
            { hint: 'bh limits renews apollo --day 12   (or --day off)' },
            2,
          )
        return out(
          await call(config, 'PUT', `/limits/${seg(arg)}/renewal`, {
            day: o.day === 'off' ? null : Number(o.day),
          }),
        )
      }
      return out(await call(config, 'GET', '/limits'))
    case 'crm': {
      const crm = arg
      const base = () => `/projects/${p()}/crm/${seg(crm)}`
      if (!sub) return out(await call(config, 'GET', `/projects/${p()}/crm`))
      if (sub === 'export') {
        const query = new URLSearchParams()
        if (o.since) query.set('since', o.since)
        if (o.json) {
          const answer = await call(config, 'GET', `/projects/${p()}/activity?${query}`)
          if (!o.out) return out(answer)
          await writeFile(o.out, `${JSON.stringify(answer, null, 2)}\n`)
          return out({ written: o.out })
        }
        query.set('format', 'csv')
        if (o['per-person']) query.set('rows', 'people')
        const csv = await callText(config, `/projects/${p()}/activity?${query}`)
        if (!o.out) return void process.stdout.write(csv)
        await writeFile(o.out, csv)
        return out({ written: o.out })
      }
      if (sub === 'sync') {
        if (o.auto !== undefined) {
          if (o.auto !== 'on' && o.auto !== 'off')
            throw new BhError('On or off?', { hint: 'bh crm sync hubspot --auto on --confirm' }, 2)
          if (o.auto === 'on' && !o.confirm) {
            // A CRM that asks first: what would go where, and nothing switched on.
            const crms = (await call(config, 'GET', `/projects/${p()}/crm`)) as {
              provider: string
              label: string
              asksToWrite?: boolean
            }[]
            const asks = crms.find((c) => c.provider === crm && c.asksToWrite)
            if (asks) {
              const plan = (await call(config, 'POST', `${base()}/activity`, {
                dryRun: true,
              })) as object
              return out({
                ...plan,
                on: false,
                note: `Nothing is written and the sync is still off. Show the person what goes where (lands) and how much; once they agree: bh crm sync ${crm} --auto on --confirm --project ${current!.slug}`,
              })
            }
          }
          return out(
            await call(config, 'PUT', `${base()}/activity`, {
              auto: o.auto === 'on',
              ...(o.confirm ? { confirmed: true } : {}),
            }),
          )
        }
        const body = {
          ...(o.since ? { since: o.since } : {}),
          ...(o.limit ? { limit: Number(o.limit) } : {}),
          ...(o.people ? { people: Number(o.people) } : {}),
          ...(o.confirm ? { confirmed: true } : {}),
        }
        if (o['dry-run'])
          return out(
            await call(config, 'POST', `${base()}/activity`, {
              ...body,
              dryRun: true,
            }),
          )
        // Pass after pass until nothing is left: each writes up to its budget. A limit or a number
        // of people asked for bounds the run, not each pass: one pass, and it says what is left.
        const bounded = Boolean(o.limit || o.people)
        type Pass = {
          contacts: { found: number; created: number; updated?: number }
          accounts?: number
          created: number
          updated: number
          optOuts?: number
          failed: number
          errors: string[]
          more: boolean
          paused?: { until: string; reason: string } | null
          notes?: string[]
        }
        const total = {
          contacts: { found: 0, created: 0, updated: 0 },
          accounts: 0,
          created: 0,
          updated: 0,
          optOuts: 0,
          failed: 0,
          errors: [] as string[],
          notes: [] as string[],
          paused: null as Pass['paused'],
          passes: 0,
          more: false,
        }
        for (;;) {
          const r = (await call(config, 'POST', `${base()}/activity`, body)) as Pass
          total.passes++
          total.contacts.found += r.contacts.found
          total.contacts.created += r.contacts.created
          total.contacts.updated += r.contacts.updated ?? 0
          total.accounts += r.accounts ?? 0
          total.created += r.created
          total.updated += r.updated
          total.optOuts += r.optOuts ?? 0
          total.failed = r.failed
          total.errors = r.errors
          total.notes = r.notes ?? []
          // The CRM's day is spent: the connection waits, and so does this.
          total.paused = r.paused ?? null
          total.more = r.more
          if (!r.more || r.paused || bounded) break
          // Nothing taken this time: those at the front are refused, and the next pass would ask the same.
          const { found, created, updated = 0 } = r.contacts
          if (!(found + created + updated + r.created + r.updated + (r.optOuts ?? 0))) break
          process.stderr.write(`${total.created + total.updated} written so far…\n`)
        }
        return out(total)
      }
      if (sub === 'connect') {
        const path = base()
        if (Boolean(o.oauth) === Boolean(o['token-stdin'])) {
          // Which CRMs there are, what each one's key is called and whether our app is set up for it
          // are the engine's to say.
          const crms = (await call(config, 'GET', `/projects/${p()}/crm`)) as {
            provider: string
            label: string
            keyName?: string | null
            oauth: { available: boolean } | null
          }[]
          const known = crms.find((c) => c.provider === crm)
          if (!known)
            throw new BhError(
              `No CRM called ${crm}`,
              { hint: `One of: ${crms.map((c) => c.provider).join(', ')}` },
              2,
            )
          // A CRM with no key (Salesforce) says so as null; an engine before that says nothing.
          const key =
            known.keyName === null
              ? ''
              : `the client's ${known.label} ${known.keyName ?? 'key'}, piped in, never on the command line: op read '…' | bh crm connect ${crm} --token-stdin`
          const app = known.oauth?.available
            ? `bh crm connect ${crm} --oauth (an admin of the client's ${known.label} allows our app)`
            : ''
          throw new BhError(
            !key
              ? `${known.label} connects through our app`
              : o.oauth
                ? 'Our app or a key, not both'
                : app
                  ? 'Our app or a key?'
                  : 'Where is the key?',
            {
              hint:
                [app, key].filter(Boolean).join(', or ') ||
                `${known.label}'s app is not set up on this engine`,
            },
            2,
          )
        }
        if (o.oauth) {
          const link = (await call(
            config,
            'POST',
            `${path}/authorize`,
            o.host ? { host: o.host } : {},
          )) as {
            label?: string
            url: string
            installUrl?: string
            expiresInSeconds: number
          }
          const label = link.label ?? crm
          const opened = process.stdout.isTTY
          if (opened) openInBrowser(link.url)
          return out({
            provider: crm,
            ...link,
            note: `${link.installUrl ? `An admin of the client's ${label} installs our package first, once (installUrl). ` : ''}${opened ? 'Opened in the browser' : 'Open it in a browser'} as an admin of the client's ${label} account and allow the app; the browser says "${label} connected" when it is done. Not their admin: bh crm invite ${crm} makes a link to send them.`,
          })
        }
        const token = (await readText('-')).trim()
        return out(await call(config, 'POST', path, { token }))
      }
      if (sub === 'invite') {
        if (o.revoke !== undefined)
          return out(
            await call(config, 'POST', `/projects/${p()}/invites/${seg(o.revoke)}/revoke`, {}),
          )
        const made = (await call(config, 'POST', `${base()}/invites`, {})) as {
          id: string
          provider: string
          label?: string
          url: string
          expiresAt: string
        }
        const label = made.label ?? made.provider
        return out({
          ...made,
          note: `Send it to an admin of the client's ${label} account: it works once, until ${made.expiresAt}, and connects ${label} as you.`,
          revoke: `bh crm invite ${made.provider} --revoke ${made.id} --project ${current!.slug}`,
        })
      }
      if (sub === 'disconnect') return out(await call(config, 'DELETE', base()))
      if (sub === 'settings') {
        const change = o['body-file']
          ? await readInput(o['body-file'])
          : o.body
            ? JSON.parse(o.body)
            : undefined
        return out(
          await call(config, change === undefined ? 'GET' : 'PUT', `${base()}/settings`, change),
        )
      }
      if (sub === 'call') {
        const [, , , method, target] = pos
        if (!method || !target)
          throw new BhError(
            'Which call?',
            { hint: 'bh crm call pipedrive GET /api/v2/persons?limit=10' },
            2,
          )
        const url = new URL(target, 'https://crm.invalid')
        const raw = o['body-file']
          ? await readInput(o['body-file'])
          : o.body
            ? JSON.parse(o.body)
            : undefined
        return out(
          await call(config, 'POST', `${base()}/call`, {
            method,
            path: url.pathname,
            ...(url.search ? { query: Object.fromEntries(url.searchParams) } : {}),
            ...(raw === undefined ? {} : { body: raw }),
          }),
        )
      }
      if (sub === 'segments') return out(await call(config, 'GET', `${base()}/segments`))
      if (sub === 'stops') {
        const stop = o['body-file']
          ? await readInput(o['body-file'])
          : o.body
            ? JSON.parse(o.body)
            : undefined
        return out(
          await call(config, 'POST', `${base()}/stops`, {
            dryRun: Boolean(o['dry-run']),
            ...(stop === undefined ? {} : { stop }),
            ...(o.segment ? { segment: { id: o.segment } } : {}),
          }),
        )
      }
      if (sub === 'dnc' && o.auto !== undefined) {
        if (o.auto !== 'on' && o.auto !== 'off')
          throw new BhError('On or off?', { hint: `bh crm dnc ${crm} --auto on` }, 2)
        return out(
          await call(config, 'PUT', `${base()}/settings`, { dnc: { auto: o.auto === 'on' } }),
        )
      }
      if (sub === 'dnc')
        return out(
          await call(config, 'POST', `${base()}/dnc`, {
            // What is not named is as the connection is set.
            ...(o['no-emails'] ? { emails: false } : {}),
            ...(o['no-domains'] ? { domains: false } : {}),
            ...(o['no-phones'] ? { phones: false } : {}),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      break
    }
    case 'call': {
      const which = () =>
        new BhError(
          'Which call?',
          { hint: "bh call generect POST /search/database/companies/ --body '{…}'" },
          2,
        )
      if (!sub) throw which()
      if (sub === 'list') {
        // What else a call is made with finds none: no index holds it. Dropped, it would list calls
        // of every company as this one's, so it is refused.
        const other = Object.entries({
          strategy: o.strategy,
          segment: o.segment,
          search: o.search,
          company: o.company,
          contact: o.contact,
        }).find(([, v]) => v !== undefined)
        if (other)
          throw new BhError(
            `bh call list does not take --${other[0]}`,
            {
              hint: 'It takes --source, --provider, --path, --from, --to, --limit and --cursor; each call listed names its strategyId, segmentId, sourceId and searchId',
            },
            2,
          )
        const found = (await call(
          config,
          'GET',
          `/projects/${p()}/provider-calls?${new URLSearchParams({
            ...(o.source ? { source: o.source } : {}),
            ...(o.provider ? { provider: o.provider } : {}),
            ...(o.path ? { path: providerPath(o.path) } : {}),
            ...(o.from ? { from: o.from } : {}),
            ...(o.to ? { to: o.to } : {}),
            ...(o.limit ? { limit: o.limit } : {}),
            ...(o.cursor ? { cursor: o.cursor } : {}),
          })}`,
        )) as { calls: unknown[]; nextCursor: string | null }
        out(found)
        if (found.nextCursor)
          process.stderr.write(
            `# more, older: the same command with --cursor ${found.nextCursor}\n`,
          )
        return
      }
      const [, name, method, path] = pos
      if (name === 'show') return out(await call(config, 'GET', `/provider-calls/${seg(method)}`))
      if (!name || !method || path === undefined) throw which()
      const raw = o['body-file']
        ? await readInput(o['body-file'])
        : o.body
          ? JSON.parse(o.body)
          : undefined
      const refs = Object.fromEntries(
        (
          [
            ['strategyId', o.strategy],
            ['segmentId', o.segment],
            ['sourceId', o.source],
            ['searchId', o.search],
            ['companyId', o.company],
            ['contactId', o.contact],
          ] as const
        ).filter(([, v]) => v),
      )
      // The ledger's id for the call, chosen here: when no answer comes back (a timeout, a dropped
      // connection), the error names it, and bh call show reads the call once the engine made it
      // (#1758), so it is neither lost nor paid for twice.
      const callId = uuidv7()
      const answer = (await call(config, 'POST', `/providers/${seg(name)}/call`, {
        project: current ? decodeURIComponent(p()) : undefined,
        method,
        path: providerPath(path),
        callId,
        ...(raw === undefined ? {} : { body: raw }),
        ...(o.again ? { again: true } : {}),
        ...(o['allow-backlog'] ? { allowBacklog: true } : {}),
        ...(Object.keys(refs).length ? { refs } : {}),
      }).catch((error: unknown) => {
        throw error instanceof BhError && error.unsure ? callUnanswered(error, callId) : error
      })) as {
        callId: string | null
        status: number
        /** Null when the cost is not known; left out for someone who does not see the money. */
        costUsd?: number | null
        results: number | null
        credits: number | null
        creditsLeft: number | null
        deliveredLater?: boolean
        /** The most what comes later will add; its cost left out for who does not see the money. */
        pending?: { credits: number; costUsd?: number | null }
        cached?: { fetchedAt: string; callId: string | null }
        notice?: string
        body: unknown
      }
      const cost =
        answer.costUsd === undefined
          ? 'cost not shown'
          : answer.costUsd === null
            ? 'cost unknown'
            : `$${answer.costUsd.toFixed(4)}`
      const credits =
        answer.credits === null
          ? ''
          : ` · ${answer.credits} credits${answer.creditsLeft === null ? '' : ` (${answer.creditsLeft} left)`}`
      process.stderr.write(
        `# ${name} ${answer.status} · ${cost}${credits} · ${answer.results ?? '?'} results${answer.callId ? ` · call ${answer.callId}` : ''}\n`,
      )
      if (answer.cached)
        process.stderr.write(
          `# from the cache: bought ${answer.cached.fetchedAt}${answer.cached.callId ? ` by call ${answer.cached.callId}` : ' by another organisation'}; --again buys it anew\n`,
        )
      if (answer.deliveredLater)
        process.stderr.write(
          `# the rest arrives later, to the engine: bh call show ${answer.callId} lists it under deliveries\n`,
        )
      if (answer.pending)
        process.stderr.write(
          `# up to ${answer.pending.credits} credits more with it${answer.pending.costUsd == null ? '' : ` ($${answer.pending.costUsd.toFixed(4)})`}, not in the cost above: bh spend counts them under pending\n`,
        )
      if (answer.notice) process.stderr.write(`# ${answer.notice}\n`)
      // An answer that is not JSON (a CSV, a page) is printed as the provider sent it, not as a
      // JSON string of it.
      if (typeof answer.body === 'string')
        process.stdout.write(answer.body.endsWith('\n') ? answer.body : `${answer.body}\n`)
      else out(withNotice(answer.body, answer.notice))
      if (answer.status >= 400) process.exitCode = 1
      return
    }
    case 'cache': {
      const what = pos[2]
      if (sub === 'person' && what)
        return out(
          await call(config, 'GET', `/linkedin-cache/person?url=${encodeURIComponent(what)}`),
        )
      if (sub === 'company' && (what || o.domain))
        return out(
          await call(
            config,
            'GET',
            `/linkedin-cache/company?${what ? `url=${encodeURIComponent(what)}` : `domain=${encodeURIComponent(o.domain!)}`}`,
          ),
        )
      if (sub === 'people' && what)
        return out(
          await call(
            config,
            'GET',
            `/linkedin-cache/people?company=${encodeURIComponent(what)}${o.former ? '&former=true' : ''}`,
          ),
        )
      throw new BhError(
        'Which page?',
        {
          hint: 'bh cache person https://www.linkedin.com/in/<name> | cache company <url> | cache people <company-url>',
        },
        2,
      )
    }
    case 'hiring': {
      const body = async () =>
        o['body-file'] ? await readInput(o['body-file']) : o.body ? JSON.parse(o.body) : {}
      if (!sub) return out(await call(config, 'GET', '/hiring'))
      if (sub === 'companies' || sub === 'postings')
        return out(await call(config, 'POST', `/hiring/${seg(sub)}`, await body()))
      if (sub === 'boards' && pos[2] === 'add') {
        if (!o.file)
          throw new BhError(
            'Which boards?',
            {
              hint: 'bh hiring boards add --file boards.jsonl ({"ats":"lever","slug":"acme"} a line)',
            },
            2,
          )
        const rows = await readRows(o.file)
        const totals = { boards: 0, added: 0, known: 0 }
        for (let i = 0; i < rows.length; i += 5000) {
          const r = (await call(config, 'POST', '/hiring/boards', {
            boards: rows.slice(i, i + 5000),
            ...(o.source ? { source: o.source } : {}),
          })) as typeof totals
          totals.boards += r.boards
          totals.added += r.added
          totals.known += r.known
        }
        return out(totals)
      }
      if (sub === 'boards' && (o.domain || (pos[2] && pos[3])))
        return out(
          await call(
            config,
            'GET',
            `/hiring/boards?${o.domain ? `domain=${encodeURIComponent(o.domain)}` : `ats=${encodeURIComponent(pos[2]!)}&slug=${encodeURIComponent(pos[3]!)}`}`,
          ),
        )
      throw new BhError(
        'Which part of the job boards?',
        {
          hint: 'bh hiring | hiring companies --body-file q.json | hiring postings --body-file q.json | hiring boards --domain <d> | hiring boards add --file boards.jsonl',
        },
        2,
      )
    }
    case 'spend':
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/spend`, {
            provider: o.provider,
            operation: o.operation,
            costUsd: Number(o.usd),
            ...(o.note ? { note: o.note } : {}),
            ...(o.strategy ? { strategyId: o.strategy } : {}),
          }),
        )
      return out(
        await call(
          config,
          'GET',
          `/projects/${p()}/spend?${new URLSearchParams({ ...(o.from ? { from: o.from } : {}), ...(o.to ? { to: o.to } : {}) })}`,
        ),
      )
    case 'address':
      if (sub === 'check')
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/address-checks`, {
            address: o.address,
            ...(o.provider ? { provider: o.provider } : {}),
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o.again ? { again: true } : {}),
          }),
        )
      if (sub === 'checks')
        return out(await call(config, 'GET', `/contacts/${seg(arg)}/address-checks`))
      if (sub === 'collect')
        return out(await call(config, 'POST', `/projects/${p()}/address-checks/collect`, {}))
      if (sub === 'replace') {
        if (o.undo)
          return out(await call(config, 'POST', `/contacts/${seg(arg)}/unreplace-address`, {}))
        return out(
          await call(config, 'POST', `/contacts/${seg(arg)}/replace-address`, {
            address: o.address,
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o['confirmed-by-person'] ? { confirmedByPerson: true } : {}),
            ...(o['confirmed-by-person'] && o.note ? { note: o.note } : {}),
          }),
        )
      }
      break
    case 'reengage':
      return out(
        await call(
          config,
          'POST',
          `/thread-messages/${seg(sub)}/reengage`,
          o.on ? { on: o.on } : {},
        ),
      )
    case 'refer': {
      if (o.phone !== undefined && o.call === undefined)
        throw new BhError(
          'A colleague is kept by their number only from a call',
          { hint: 'bh refer --call <call-id> --phone <number> --first-name <n> --last-name <n>' },
          2,
        )
      const body = {
        ...(o.email !== undefined ? { email: o.email } : {}),
        ...(o['first-name'] ? { firstName: o['first-name'] } : {}),
        ...(o['last-name'] ? { lastName: o['last-name'] } : {}),
        ...(o.title ? { title: o.title } : {}),
        ...(o.linkedin ? { linkedinUrl: o.linkedin } : {}),
      }
      // A colleague named on a call (#1468): the call's id, as its task gives it.
      if (o.call !== undefined) {
        if (sub)
          throw new BhError(
            'Give a reply or a call, not both',
            { hint: 'bh refer <message-id> … or bh refer --call <call-id> …' },
            2,
          )
        // Nobody found an address (BH issue 1989): kept by their number, to be called.
        if (o.phone !== undefined)
          return out(
            await call(config, 'POST', `/calls/${seg(o.call)}/refer`, {
              ...body,
              phone: o.phone,
              ...(o.kind ? { phoneKind: o.kind } : {}),
              ...(o.searched ? { searched: o.searched } : {}),
              ...(o['another-person'] ? { anotherPerson: true } : {}),
            }),
          )
        return out(await call(config, 'POST', `/calls/${seg(o.call)}/refer`, body))
      }
      return out(
        await call(config, 'POST', `/thread-messages/${seg(sub)}/refer`, {
          ...body,
          // A reply whose writer was never a lead here (BH issue 1825): the strategy a person names.
          ...(o.strategy ? { strategyId: o.strategy } : {}),
        }),
      )
    }
    case 'inbox':
      if (sub === 'test-send')
        return out(
          await call(config, 'POST', '/inbox/test-send', {
            from: o.from,
            to: o.to,
            ...(o.subject ? { subject: o.subject } : {}),
            ...(o.body ? { body: o.body } : {}),
            ...(o.reply ? { reply: true } : {}),
          }),
        )
      if (sub === 'placement')
        return out(
          await call(
            config,
            'GET',
            `/inbox/placement?${new URLSearchParams({ mailbox: o.mailbox ?? '', messageId: o['message-id'] ?? '' })}`,
          ),
        )
      return out(await call(config, 'GET', `/projects/${p()}/inbox`))
    case 'threads': {
      const filters = new URLSearchParams({
        ...(o.status ? { status: o.status } : {}),
        ...(o.stage ? { stage: o.stage } : {}),
        ...(o.from ? { from: o.from } : {}),
        ...(o.lead ? { lead: o.lead } : {}),
        ...(o.since ? { since: o.since } : {}),
        ...(o.limit ? { limit: o.limit } : {}),
      })
      if (sub === 'close') {
        if (!o.note)
          throw new BhError(
            'Why do they need no answer?',
            {
              hint: 'bh threads close --from <our domain> --note "test mail between our mailboxes"',
            },
            2,
          )
        const ids = o.ids
          ? o.ids.split(',').map((s) => s.trim())
          : o.file
            ? (await readText(o.file)).split(/\s+/).filter(Boolean)
            : filters.size
              ? (
                  (await call(config, 'GET', `/projects/${p()}/threads?${filters.toString()}`)) as {
                    id: string
                    status: string
                  }[]
                )
                  .filter((t) => t.status !== 'closed')
                  .map((t) => t.id)
              : null
        if (!ids)
          throw new BhError(
            'Which conversations?',
            {
              hint: '--ids <id,…>, --file <ids.txt>, or filters such as --from <domain>',
            },
            2,
          )
        if (!ids.length) return out({ closed: 0, threads: [] })
        return out(
          await call(config, 'POST', `/projects/${p()}/threads/close`, {
            ids,
            note: o.note,
          }),
        )
      }
      if (sub === 'exclude') {
        const ids = o.ids
          ? o.ids.split(',').map((s) => s.trim())
          : o.file
            ? (await readText(o.file)).split(/\s+/).filter(Boolean)
            : null
        if (!ids?.length || !o.note)
          throw new BhError(
            'Which conversations, and why are they no part of the outreach?',
            { hint: 'bh threads exclude --ids <id,…> (or --file <ids.txt>) --note "<why>"' },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/threads/exclude`, { ids, note: o.note }),
        )
      }
      return out(await call(config, 'GET', `/projects/${p()}/threads?${filters.toString()}`))
    }
    case 'thread':
      if (sub === 'show')
        return readMany(config, o.file, pos.slice(2), 'threadId', 'bh thread show <thread-id>...')
      if (sub === 'forward') {
        if (!arg || !o.to)
          throw new BhError(
            'Which thread, and to whom?',
            {
              hint: 'bh thread forward <thread-id> --to <team address> [--messages <id,…>]',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/forward`, {
            to: o.to,
            ...(o.messages ? { messageIds: o.messages.split(',').map((s) => s.trim()) } : {}),
            ...(o.whole ? { whole: true } : {}),
            ...(o.subject ? { subject: o.subject } : {}),
            ...(o.meeting ? { meeting: true } : {}),
          }),
        )
      }
      if (sub === 'close') {
        if (!arg || !o.note)
          throw new BhError(
            'Which thread, and why does it need no answer?',
            {
              hint: 'bh thread close <thread-id> --note "<what happened instead: who was referred, what was launched>"',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/close`, {
            note: o.note,
          }),
        )
      }
      if (sub === 'reopen')
        return out(await call(config, 'POST', `/threads/${seg(arg)}/reopen`, {}))
      if (sub === 'exclude') {
        if (!arg || !o.note)
          throw new BhError(
            'Which thread, and why is it no part of the outreach?',
            { hint: 'bh thread exclude <thread-id> --note "<whose chat it is, or what it was>"' },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/threads/exclude`, {
            ids: [arg],
            note: o.note,
          }),
        )
      }
      if (sub === 'not-our-lead') {
        if (!arg)
          throw new BhError('Which thread?', { hint: 'bh thread not-our-lead <thread-id>' }, 2)
        return out(
          await call(
            config,
            'POST',
            `/threads/${seg(arg)}/not-our-lead`,
            o.note ? { note: o.note } : {},
          ),
        )
      }
      if (sub === 'include') {
        if (!arg) throw new BhError('Which thread?', { hint: 'bh thread include <thread-id>' }, 2)
        return out(await call(config, 'POST', `/threads/${seg(arg)}/include`, {}))
      }
      if (sub === 'review') {
        if (!arg) throw new BhError('Which thread?', { hint: 'bh thread review <thread-id>' }, 2)
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/review`, {
            ...(o.class ? { classification: o.class } : {}),
            ...(o.note ? { note: o.note } : {}),
            ...(o['follow-up'] ? { followUpOn: o['follow-up'] } : {}),
            ...(o.return ? { returnDate: o.return } : {}),
          }),
        )
      }
      if (sub === 'pause-colleagues') {
        if (!arg)
          throw new BhError(
            'Which thread?',
            {
              hint: 'bh thread pause-colleagues <thread-id>; bh thread <thread-id> lists them',
            },
            2,
          )
        return out(
          await call(
            config,
            'POST',
            `/threads/${seg(arg)}/pause-colleagues`,
            o.only ? { ids: o.only.split(',').map((s) => s.trim()) } : {},
          ),
        )
      }
      if (sub === 'attachments') {
        if (!arg)
          throw new BhError('Which message?', { hint: 'bh thread <thread-id> lists them' }, 2)
        return out(await call(config, 'GET', `/thread-messages/${seg(arg)}/attachments`))
      }
      if (sub === 'refetch') {
        if (!arg)
          throw new BhError('Which message?', { hint: 'bh thread <thread-id> lists them' }, 2)
        return out(await call(config, 'POST', `/thread-messages/${seg(arg)}/refetch`, {}))
      }
      if (sub === 'attachment') {
        const n = pos[3]
        if (!arg || !n)
          throw new BhError(
            'Which message, and which of its files?',
            {
              hint: 'bh thread attachments <message-id> lists them; then bh thread attachment <message-id> 1',
            },
            2,
          )
        const file = await callFile(config, `/thread-messages/${seg(arg)}/attachments/${seg(n)}`)
        // A folder of its own, never over a file already there (attachment.ts).
        const saved = o.out ?? attachmentPath(arg, n, file.name)
        await saveNew(saved, file.content)
        return out({ saved, type: file.type, bytes: file.content.length })
      }
      if (sub === 'stage') {
        const stage = pos[3]
        if (!arg || !stage)
          throw new BhError(
            'Which thread, and which stage?',
            {
              hint: 'bh thread stage <thread-id> opportunity|proposal|won|lost|none',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/deal-stage`, {
            stage: stage === 'none' ? null : stage,
          }),
        )
      }
      return out(await call(config, 'GET', `/threads/${seg(sub)}`))
    case 'triage':
      if (sub === 'undo')
        return out(await call(config, 'POST', `/thread-messages/${seg(arg)}/untriage`, {}))
      return out(
        await call(config, 'POST', `/thread-messages/${seg(sub)}/triage`, {
          ...(o.class ? { classification: o.class } : {}),
          ...(o.note ? { note: o.note } : {}),
          ...(o['follow-up'] ? { followUpOn: o['follow-up'] } : {}),
          ...(o.return ? { returnDate: o.return } : {}),
          ...(o.keep ? { keep: true } : {}),
        }),
      )
    case 'reply-templates':
      if (!sub)
        throw new BhError(
          'Which strategy?',
          {
            hint: 'bh reply-templates <strategy-id>; bh strategies lists them',
          },
          2,
        )
      return out(await call(config, 'GET', `/strategies/${seg(sub)}/reply-templates`))
    case 'reply-template':
      if (sub === 'approve') {
        if (!arg)
          throw new BhError(
            'Which strategy?',
            {
              hint: 'bh reply-template approve <strategy-id> --class … --body-file …',
            },
            2,
          )
        if (!o.class)
          throw new BhError(
            'Which kind of reply does it answer?',
            {
              hint: '--class interested, meeting or question (an answer), or out_of_office or referral (a first email to the colleague the reply names, with --subject)',
            },
            2,
          )
        const text = o['body-file'] ? await readText(o['body-file']) : o.body
        if (!text)
          throw new BhError('What does it say?', { hint: '--body <text> or --body-file <path>' }, 2)
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/reply-templates`, {
            classification: o.class,
            ...(o.subject ? { subject: o.subject } : {}),
            body: text,
            ...(o.cc !== undefined ? { cc: addresses(o.cc) } : {}),
          }),
        )
      }
      if (sub === 'archive') {
        if (!arg)
          throw new BhError(
            'Which template?',
            { hint: 'bh reply-templates <strategy-id> lists their ids' },
            2,
          )
        return out(await call(config, 'POST', `/reply-templates/${seg(arg)}/archive`, {}))
      }
      throw new BhError(
        'Which reply-template command?',
        { hint: 'bh reply-template approve|archive' },
        2,
      )
    case 'replies':
      return out(
        await call(
          config,
          'GET',
          `/projects/${p()}/replies?${new URLSearchParams(o.status ? { status: o.status } : {})}`,
        ),
      )
    case 'message':
      if (sub === 'send') {
        const usage =
          'bh message send --contact <id> --channel email|linkedin|linkedin_invite --body-file <path> [--dry-run]; or --file [{"contactId","channel","body"}]'
        if (Boolean(o.file) === Boolean(o.contact))
          throw new BhError(
            o.file ? 'A contact or a file, not both' : 'To whom?',
            { hint: usage },
            2,
          )
        if (o.contact && !o.channel) throw new BhError('On which channel?', { hint: usage }, 2)
        const body = o['body-file'] ? await readText(o['body-file']) : o.body
        const one = {
          ...(o.contact ? { contactId: o.contact } : {}),
          ...(o.channel ? { channel: o.channel } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(o.from ? { from: o.from } : {}),
          ...(o.to ? { to: o.to } : {}),
          ...(o.subject ? { subject: o.subject } : {}),
          ...(o.at ? { at: o.at } : {}),
          ...(o['new-thread'] ? { newThread: true } : {}),
          ...(o.note ? { note: o.note } : {}),
        }
        // A file's row says all of its message: a flag beside it would be read by none of them.
        if (o.file && Object.keys(one).length)
          throw new BhError(
            'With --file each row says its own message',
            { hint: 'Beside --file go only --draft and --dry-run' },
            2,
          )
        const rows = o.file ? await readRows(o.file) : [one]
        // What the engine takes in one request (contracts/src/message-send.ts, MESSAGES_AT_ONCE).
        if (rows.length > 200)
          throw new BhError(
            `${rows.length} messages; at most 200 at once`,
            { hint: 'Split the file' },
            2,
          )
        return out(
          await call(config, 'POST', '/contacts/messages', {
            rows,
            draft: Boolean(o.draft),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      break
    case 'reply':
      if (sub === 'draft' && o.contact) {
        // A first email to a lead we have no email thread with: it opens one.
        if (arg)
          throw new BhError(
            'A thread or a contact, not both',
            {
              hint: 'bh reply draft <thread-id> answers in it; --contact <id> writes first',
            },
            2,
          )
        if (!o.subject)
          throw new BhError(
            'What is its subject?',
            { hint: '--subject <s>: a first email has no "Re:"' },
            2,
          )
        return out(
          await call(config, 'POST', `/contacts/${seg(o.contact)}/threads`, {
            body: o['body-file'] ? await readText(o['body-file']) : need(o.body),
            subject: o.subject,
            ...(o.mailbox ? { mailbox: o.mailbox } : {}),
            ...(o.to ? { to: o.to } : {}),
            ...(o.note ? { note: o.note } : {}),
            ...(o['send-at'] ? { sendAt: o['send-at'] } : {}),
            ...(o['approve-by'] ? { approveBy: o['approve-by'] } : {}),
            ...(o.reviewer ? { reviewer: o.reviewer } : {}),
            ...copies(o),
            ...(await attached(o)),
            ...offered(o),
          }),
        )
      }
      if (sub === 'draft') {
        const text = o['body-file'] ? await readText(o['body-file']) : need(o.body)
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/replies`, {
            body: text,
            ...(o.note ? { note: o.note } : {}),
            ...(o['send-at'] ? { sendAt: o['send-at'] } : {}),
            ...(o['approve-by'] ? { approveBy: o['approve-by'] } : {}),
            ...(o.sender ? { senderId: o.sender } : {}),
            ...(o.mailbox ? { mailbox: o.mailbox } : {}),
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o.reviewer ? { reviewer: o.reviewer } : {}),
            ...(o.to ? { to: o.to } : {}),
            ...(o['in-reply-to'] ? { inReplyTo: o['in-reply-to'] } : {}),
            ...(o.replace ? { replace: true } : {}),
            ...copies(o),
            ...(o.subject !== undefined ? { subject: o.subject } : {}),
            ...(await attached(o)),
            ...offered(o),
          }),
        )
      }
      if (sub === 'approve')
        return out(
          await call(config, 'POST', `/replies/${seg(arg)}/approve`, {
            ...(o.body ? { body: o.body } : {}),
            ...copies(o),
            ...(o.subject !== undefined ? { subject: o.subject } : {}),
            ...times(o),
            ...(o['as-written'] ? { asWritten: true } : {}),
            ...(o['allow-dnc'] ? { allowDnc: dncOverride(o.reason) } : {}),
          }),
        )
      if (sub === 'retry')
        return out(
          await call(
            config,
            'POST',
            `/replies/${seg(arg)}/retry`,
            o['allow-dnc'] ? { allowDnc: dncOverride(o.reason) } : {},
          ),
        )
      if (sub === 'check') return out(await call(config, 'POST', `/replies/${seg(arg)}/check`, {}))
      if (sub === 'resend') {
        if (!o.mailbox)
          throw new BhError(
            'Which mailbox should it go from?',
            {
              hint: '--mailbox <address>: another of the project’s mailboxes (bh mailboxes)',
            },
            2,
          )
        if (!o.reason)
          throw new BhError(
            'Why is it sent again?',
            { hint: '--reason "the lead says it never arrived"' },
            2,
          )
        return out(
          await call(config, 'POST', `/replies/${seg(arg)}/resend`, {
            mailbox: o.mailbox,
            reason: o.reason,
            ...(o.subject ? { subject: o.subject } : {}),
            ...(o['send-at'] ? { sendAt: o['send-at'] } : {}),
            ...(o['approve-by'] ? { approveBy: o['approve-by'] } : {}),
            ...(o.reviewer ? { reviewer: o.reviewer } : {}),
          }),
        )
      }
      if (sub === 'reschedule') {
        const at = o['send-at']
        if (at === undefined)
          throw new BhError('When should it go?', { hint: '--send-at <iso>, or --send-at now' }, 2)
        return out(
          await call(config, 'POST', `/replies/${seg(arg)}/reschedule`, {
            sendAt: at === 'now' ? '' : at,
          }),
        )
      }
      if (sub === 'assign')
        return out(
          await call(config, 'POST', `/replies/${seg(arg)}/assign`, {
            reviewer: o.reviewer ?? o.to,
          }),
        )
      if (sub === 'discard')
        return out(await call(config, 'POST', `/replies/${seg(arg)}/discard`, {}))
      if (sub === 'unapprove')
        return out(await call(config, 'POST', `/replies/${seg(arg)}/unapprove`, {}))
      if (sub === 'revise') {
        const text = o['body-file'] ? await readText(o['body-file']) : need(o.body)
        return out(
          await call(config, 'POST', `/replies/${seg(arg)}/revise`, {
            body: text,
            ...(o.note ? { note: o.note } : {}),
            ...(o.to ? { to: o.to } : {}),
            ...(o['in-reply-to'] ? { inReplyTo: o['in-reply-to'] } : {}),
            ...copies(o),
            ...(o.subject !== undefined ? { subject: o.subject } : {}),
            ...times(o),
            ...(await attached(o)),
            // Left out, it keeps the times the draft holds; "" lets them go.
            ...(o.slots !== undefined
              ? {
                  slots: String(o.slots)
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
                  ...(o.calendar ? { calendarId: o.calendar } : {}),
                }
              : {}),
          }),
        )
      }
      if (sub === 'rewrite')
        return out(
          await call(config, 'POST', `/replies/${seg(arg)}/rewrite`, {
            ask: need(o.ask),
          }),
        )
      if (sub === 'ask' || sub === 'agent')
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/draft`, o.ask ? { ask: o.ask } : {}),
        )
      if (sub === 'versions') return out(await call(config, 'GET', `/replies/${seg(arg)}/versions`))
      break
    case 'preview':
      return out(await call(config, 'GET', `/messages/${seg(sub)}/preview`))
    case 'senders':
      return out(await call(config, 'GET', `/projects/${p()}/senders`))
    case 'sender':
      if (sub === 'move')
        return out(
          await call(config, 'POST', `/senders/${seg(arg)}/move`, {
            project: o.to,
          }),
        )
      if (sub === 'remove') return out(await call(config, 'DELETE', `/senders/${seg(arg)}`))
      if (sub === 'merge')
        return out(
          await call(config, 'POST', `/projects/${p()}/senders/${seg(arg)}/merge`, {
            into: o.into,
            ...(o['dry-run'] ? { dryRun: true } : {}),
          }),
        )
      if (sub === 'share')
        return out(
          await call(config, 'PUT', `/projects/${p()}/senders/${seg(arg)}`, {
            ...(o.title ? { title: o.title } : {}),
            ...(o.signature ? { signature: o.signature } : {}),
            ...(await signatureHtml(o['signature-html-file'])),
            ...(o['daily-share'] ? { dailyShare: Number(o['daily-share']) } : {}),
          }),
        )
      if (sub === 'unshare')
        return out(await call(config, 'DELETE', `/projects/${p()}/senders/${seg(arg)}`))
      if (sub === 'add')
        return out(
          await call(config, 'POST', `/projects/${p()}/senders`, {
            name: o.name,
            ...(o.title ? { title: o.title } : {}),
            ...(o.signature ? { signature: o.signature } : {}),
            ...(await signatureHtml(o['signature-html-file'])),
          }),
        )
      if (sub === 'update') {
        if (o.strategy) {
          // How they sign on one strategy (#1761): a brand of the client's that is not the project's.
          if (o.name !== undefined || o.title !== undefined)
            throw new BhError(
              'A strategy sets only how they sign',
              { hint: '--name and --title are the sender’s own: drop --strategy to change them' },
              2,
            )
          return out(
            await call(
              config,
              'PUT',
              `/strategies/${seg(o.strategy)}/senders/${seg(arg)}/signature`,
              {
                // Given empty, the strategy's goes and the project's or the sender's signs again.
                ...(o.signature !== undefined ? { signature: o.signature || null } : {}),
                ...(await signatureHtml(o['signature-html-file'])),
              },
            ),
          )
        }
        return out(
          await call(config, 'PATCH', `/senders/${seg(arg)}`, {
            ...(o.name ? { name: o.name } : {}),
            // Given empty, a title or a text signature goes: a sender who signs inside the copy (#1227).
            ...(o.title !== undefined ? { title: o.title || null } : {}),
            ...(o.signature !== undefined ? { signature: o.signature || null } : {}),
            ...(await signatureHtml(o['signature-html-file'])),
          }),
        )
      }
      if (sub === 'image')
        return out(
          await call(config, 'POST', `/senders/${seg(arg)}/images`, {
            data: (await readFile(need(pos[3]))).toString('base64'),
          }),
        )
      if (sub === 'images') return out(await call(config, 'GET', `/senders/${seg(arg)}/images`))
      if (sub === 'photo') {
        if (pos[3])
          return out(
            await call(config, 'PUT', `/senders/${seg(arg)}/photo`, {
              data: (await readFile(pos[3])).toString('base64'),
            }),
          )
        if (o.image || o.none)
          return out(
            await call(config, 'PUT', `/senders/${seg(arg)}/photo`, {
              imageId: o.none ? null : o.image,
            }),
          )
        return out(await call(config, 'GET', `/senders/${seg(arg)}/photo`))
      }
      if (sub === 'image-remove')
        return out(await call(config, 'DELETE', `/senders/${seg(arg)}/images/${seg(need(pos[3]))}`))
      if (sub === 'signature') {
        const signature = (await call(
          config,
          'GET',
          `/projects/${p()}/senders/${seg(arg)}/signature${o.strategy ? `?strategy=${encodeURIComponent(o.strategy)}` : ''}`,
        )) as {
          name: string
          text: string | null
          html: string | null
          rendered: string | null
        }
        if (o.out) {
          await writeFile(o.out, signaturePage(signature))
          return out({ ...signature, rendered: undefined, written: o.out })
        }
        return out({ ...signature, rendered: undefined })
      }
      break
    case 'leads': {
      const query = new URLSearchParams(
        Object.entries({
          q: o.q,
          strategy: o.strategy,
          state: o.state,
          label: o.label,
          limit: o.limit,
          offset: o.offset,
        }).filter((e): e is [string, string] => typeof e[1] === 'string'),
      ).toString()
      return out(await call(config, 'GET', `/projects/${p()}/leads${query ? `?${query}` : ''}`))
    }
    case 'lead':
      if (sub === 'show')
        return readMany(
          config,
          o.file,
          pos.slice(2),
          'enrollmentId',
          'bh lead show <enrollment-id>...',
        )
      if (sub === 'resume') return actOnLeads(config, o, pos.slice(2), 'resume')
      if (sub === 'pause')
        return actOnLeads(config, o, pos.slice(2), 'pause', {
          ...(o.until ? { until: o.until } : {}),
          ...(o.note ? { note: o.note } : {}),
        })
      if (sub === 'unpause') return actOnLeads(config, o, pos.slice(2), 'unpause')
      if (sub === 'stop') return actOnLeads(config, o, pos.slice(2), 'stop', { reason: o.reason })
      if (sub === 'move') {
        const to = {
          ...(o.mailbox ? { mailbox: o.mailbox } : {}),
          ...(o.sender ? { senderId: o.sender } : {}),
          ...(o.account ? { linkedinAccountId: o.account } : {}),
        }
        if (Object.keys(to).length !== 1)
          throw new BhError(
            'Name one place for the leads to go: --mailbox, --sender or --account',
            {
              hint: 'bh lead move <enrollment-id>... --mailbox <id|address>, --sender <id>, or --account <linkedin-account-id>',
            },
            2,
          )
        const enrollmentIds = await namedIds(
          o.file,
          pos.slice(2),
          'enrollmentId',
          'bh lead move <enrollment-id>... --mailbox <id|address>, or --file [{"enrollmentId"}] in place of the ids',
        )
        return outRows(
          await call(config, 'POST', '/enrollments/move', {
            enrollmentIds,
            ...to,
            ...(o.note ? { note: o.note } : {}),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'send') {
        const checked = Boolean(o.checked)
        if (isOne(o, pos.slice(2)))
          return out(await call(config, 'POST', `/messages/${seg(arg)}/send`, { checked }))
        const messageIds = await namedIds(
          o.file,
          pos.slice(2),
          'messageId',
          'bh lead send <message-id>... [--checked], or --file [{"messageId"}]; bh lead show <enrollment-id> lists the steps with their ids',
        )
        return outRows(
          await call(config, 'POST', '/messages/send', {
            messageIds,
            checked,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'invited') {
        const at = o.at ? { at: new Date(String(o.at)).toISOString() } : {}
        if (isOne(o, pos.slice(2))) {
          if (!arg)
            throw new BhError(
              'Which invitation step?',
              { hint: 'bh lead show <enrollment-id> lists the steps with their ids' },
              2,
            )
          return out(await call(config, 'POST', `/messages/${seg(arg)}/invited-by-hand`, at))
        }
        const steps = await namedRows(
          o.file,
          pos.slice(2),
          'messageId',
          'bh lead invited <message-id>... [--at <ISO time>], or --file [{"messageId","at"?}]; bh lead show <enrollment-id> lists the steps with their ids',
          ['at'],
        )
        return outRows(
          await call(config, 'POST', '/messages/invited-by-hand', {
            rows: steps.map(({ id, row }) => ({
              messageId: id,
              ...at,
              ...(row.at ? { at: row.at } : {}),
            })),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'linkedin') {
        const words = pos.slice(2)
        // The leads, then what they get; with a file of them, what they get alone.
        const kind = words.at(-1)
        const ids = words.slice(0, -1)
        if ((!ids.length && !o.file) || (kind !== 'invite' && kind !== 'message'))
          throw new BhError(
            'Which lead, and an invitation or a message?',
            {
              hint: 'bh lead linkedin <enrollment-id> invite [--note <text>], or message --text <text>; several ids share the text, or --file [{"enrollmentId","text"?}] in place of the ids',
            },
            2,
          )
        if (kind === 'invite' && o.text !== undefined)
          throw new BhError('An invitation takes a note (--note), not --text', {}, 2)
        if (kind === 'message' && o.note !== undefined)
          throw new BhError(
            'A message takes its text (--text); a note goes with an invitation',
            {},
            2,
          )
        const touch = {
          kind,
          text: (kind === 'invite' ? o.note : o.text) ?? null,
          linkedinAccountId: o.from ?? null,
          dryRun: Boolean(o['dry-run']),
        }
        if (!o.file && ids.length === 1)
          return out(
            await call(config, 'POST', `/enrollments/${seg(ids[0])}/linkedin-touch`, touch),
          )
        const leads = await namedRows(
          o.file,
          ids,
          'enrollmentId',
          `bh lead linkedin <enrollment-id>... ${kind}, or bh lead linkedin ${kind} --file [{"enrollmentId","text"?}]`,
          ['text'],
        )
        return outRows(
          await call(config, 'POST', '/enrollments/linkedin-touch', {
            ...touch,
            rows: leads.map(({ id, row }) => ({
              enrollmentId: id,
              ...(row.text === undefined ? {} : { text: row.text }),
            })),
          }),
        )
      }
      if (sub === 'restart') {
        // The leads already written to that wait on a paused or archived mailbox (the waiting task).
        if (o.mailbox) {
          if (o.file || pos.length > 2)
            throw new BhError(
              'Name the leads or a mailbox, not both',
              { hint: 'bh lead restart --mailbox <mailbox-id> [--strategy <id>] [--dry-run]' },
              2,
            )
          return out(
            await call(config, 'POST', '/enrollments/restart', {
              mailboxId: o.mailbox,
              ...(o.strategy ? { strategyId: o.strategy } : {}),
              dryRun: Boolean(o['dry-run']),
            }),
          )
        }
        const ids = await namedIds(
          o.file,
          pos.slice(2),
          'enrollmentId',
          'bh lead restart <enrollment-id>..., --file [{"enrollmentId"}], or --mailbox <mailbox-id>',
        )
        return out(
          await call(config, 'POST', '/enrollments/restart', {
            enrollmentIds: ids,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'channel-off' || sub === 'channel-on') {
        const off = sub === 'channel-off'
        const known = ['email', 'linkedin', 'call', 'telegram']
        const usage = `bh lead ${sub} <enrollment-id>... --channel ${known.join('|')}${off ? ' --note <why>' : ''}`
        const ids = await namedIds(
          o.file,
          pos.slice(2),
          'enrollmentId',
          `${usage}; or --file [{"enrollmentId"}] in place of the ids`,
        )
        const channels = String(o.channel ?? '')
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean)
        const unknown = channels.filter((c) => !known.includes(c))
        if (!channels.length || unknown.length)
          throw new BhError(
            unknown.length ? `No such channel: ${unknown.join(', ')}` : 'Which channel?',
            { hint: `${usage}; several with commas` },
            2,
          )
        if (off && (typeof o.note !== 'string' || !o.note.trim()))
          throw new BhError(
            'Why are they taken off the channel?',
            { hint: '--note "<why>": the lead and its history keep it' },
            2,
          )
        return out(
          await call(config, 'POST', '/enrollments/channels', {
            enrollmentIds: ids,
            ...(off ? { off: channels } : { on: channels }),
            ...(o.note ? { note: o.note } : {}),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'skip-invite') {
        const ids = await namedIds(
          o.file,
          pos.slice(2),
          'enrollmentId',
          'bh lead skip-invite <enrollment-id>... --note <why>, or --file [{"enrollmentId"}]',
        )
        if (!o.note || typeof o.note !== 'string' || !o.note.trim())
          throw new BhError(
            'Why is the invitation skipped?',
            { hint: '--note "<why>": the lead and its history keep it' },
            2,
          )
        return out(
          await call(config, 'POST', '/enrollments/skip-invite', {
            enrollmentIds: ids,
            note: o.note,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      break
    case 'step': {
      const words = pos.slice(2)
      const dryRun = Boolean(o['dry-run'])
      if (sub === 'move') {
        const usage =
          'bh step move <message-id>... --to <YYYY-MM-DD>, or --file [{"messageId","to","note"?}]'
        const steps = await namedRows(o.file, words, 'messageId', usage, ['to', 'note'])
        if (!o.to && !steps.every(({ row }) => row.to))
          throw new BhError('When do they go?', { hint: usage }, 2)
        const rows = steps.map(({ id, row }) => ({
          messageId: id,
          ...(row.to ? { to: row.to } : {}),
          ...(row.note ? { note: row.note } : {}),
        }))
        const to = o.to ? { to: o.to } : {}
        const only = Boolean(o.only)
        const note = o.note?.trim() ? { note: o.note } : {}
        return outRows(
          await call(config, 'POST', '/messages/move', { rows, ...note, ...to, only, dryRun }),
        )
      }
      if (sub === 'skip' || sub === 'reopen') {
        const usage =
          sub === 'skip'
            ? 'bh step skip <message-id>... --note <why>, or --file [{"messageId","note"}]'
            : 'bh step reopen <message-id>..., or --file [{"messageId"}]'
        const steps = await namedRows(
          o.file,
          words,
          'messageId',
          usage,
          sub === 'skip' ? ['note'] : [],
        )
        const note = o.note?.trim() ? { note: o.note } : {}
        if (sub === 'skip' && !note.note && !steps.every(({ row }) => row.note))
          throw new BhError('Why are they skipped?', { hint: usage }, 2)
        const rows = steps.map(({ id, row }) => ({
          messageId: id,
          ...(row.note ? { note: row.note } : {}),
        }))
        return outRows(await call(config, 'POST', `/messages/${sub}`, { rows, ...note, dryRun }))
      }
      if (sub === 'add') {
        const usage =
          'bh step add <enrollment-id>... --file {"channel":"email","delayDays":3}, or --file [{"enrollmentId","channel","delayDays"}]'
        if (!o.file) throw new BhError('Which step?', { hint: usage }, 2)
        if (!words.length) {
          // A row here is the step to add: the engine reads every field, and refuses one it does not know.
          const leads = await namedRows(o.file, [], 'enrollmentId', usage, 'all')
          const rows = leads.map(({ id, row: { id: _, ...step } }) => ({
            ...step,
            enrollmentId: id,
          }))
          return outRows(await call(config, 'POST', '/enrollments/steps', { rows, dryRun }))
        }
        const [step, ...more] = await readRows(o.file)
        if (!step || more.length)
          throw new BhError('The leads named get one step: a file of one', { hint: usage }, 2)
        return outRows(
          await call(config, 'POST', '/enrollments/steps', { enrollmentIds: words, step, dryRun }),
        )
      }
      break
    }
    case 'calendars':
      return out(await call(config, 'GET', `/projects/${p()}/calendars`))
    case 'calendar': {
      /** The rules of a calendar of our own, as flags. */
      const rules = {
        ...(o.timezone ? { timezone: o.timezone } : {}),
        ...(o.hours ? { hours: o.hours } : {}),
        ...(o.minutes ? { meetingMinutes: Number(o.minutes) } : {}),
        ...(o.buffer !== undefined ? { bufferMinutes: Number(o.buffer) } : {}),
        ...(o.notice !== undefined ? { noticeMinutes: Number(o.notice) } : {}),
        ...(o.cap !== undefined ? { dailyCap: o.cap === 'none' ? null : Number(o.cap) } : {}),
        ...(o.window ? { windowDays: Number(o.window) } : {}),
      }
      if (sub === 'connect' && (o.freebusy || o['hours-only'] || o.ics))
        return out(
          await call(
            config,
            'POST',
            `/projects/${p()}/calendars/${o.freebusy ? 'freebusy' : o.ics ? 'ics' : 'hours'}`,
            {
              senderId: o.sender,
              address: o.freebusy ?? o['hours-only'] ?? o.address,
              ...(o.ics ? { url: o.ics } : {}),
              ...rules,
            },
          ),
        )
      // Cal.com is no longer connected (decided 2026-12-21); the calendars already on it keep working.
      if (sub === 'connect')
        throw new BhError(
          'calendar connect takes --freebusy, --hours-only or --ics',
          {
            hint: 'A Google or Microsoft account signs in from the Senders screen, or by bh calendar invite',
          },
          2,
        )
      if (sub === 'add-external')
        return out(
          await call(config, 'POST', `/projects/${p()}/calendars/external`, {
            url: o.url,
            ...(o.sender ? { senderId: o.sender } : {}),
            ...(o.name ? { name: o.name } : {}),
            ...(o.minutes ? { meetingMinutes: Number(o.minutes) } : {}),
            ...(o.timezone ? { timezone: o.timezone } : {}),
          }),
        )
      if (sub === 'invite')
        return out(
          await call(config, 'POST', `/projects/${p()}/invites`, {
            channel: 'calendar',
            senderId: o.sender,
            ...(o.organize ? { organize: true } : {}),
          }),
        )
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/calendars/${seg(pos[2])}`, {
            ...(o.priority ? { priority: Number(o.priority) } : {}),
            ...(o.timezone ? { timezone: o.timezone } : {}),
            ...(o.owner ? { ownerName: o.owner } : {}),
            ...(o['event-type'] ? { eventType: o['event-type'] } : {}),
            ...(o.sender ? { senderId: o.sender } : {}),
            ...(o.name ? { name: o.name } : {}),
            ...(o['sales-email']
              ? {
                  salesEmail: o['sales-email'] === 'none' ? null : o['sales-email'],
                }
              : {}),
            ...(o.place ? { meetingPlace: o.place } : {}),
            ...(o.location ? { meetingLocation: o.location === 'none' ? null : o.location } : {}),
            ...(o.blackout ? { addBlackoutDates: list(o.blackout) } : {}),
            ...(o['clear-blackout']
              ? {
                  removeBlackoutDates:
                    o['clear-blackout'] === 'all' ? 'all' : list(o['clear-blackout']),
                }
              : {}),
            ...(o.shared
              ? {
                  shared:
                    o.shared === 'none'
                      ? []
                      : o.shared
                          .split(',')
                          .map((id) => id.trim())
                          .filter(Boolean),
                }
              : {}),
            ...rules,
          }),
        )
      if (sub === 'shared') {
        if (!arg) throw new BhError('Which calendar?', { hint: 'bh calendars' }, 2)
        return out(await call(config, 'GET', `/calendars/${seg(arg)}/shared`))
      }
      if (sub === 'archive')
        return out(await call(config, 'POST', `/calendars/${seg(arg)}/archive`, {}))
      break
    }
    case 'slots': {
      if (sub === 'link')
        return out(
          await call(
            config,
            'POST',
            `/threads/${seg(arg)}/booking-link`,
            o.calendar ? { calendarId: o.calendar } : {},
          ),
        )
      if (sub === 'release')
        return out(await call(config, 'POST', `/threads/${seg(arg)}/slots/release`, {}))
      if (sub === 'offer')
        return out(
          await call(config, 'POST', `/threads/${seg(arg)}/slots`, {
            slots: String(o.slots ?? '')
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean),
            ...(o.calendar ? { calendarId: o.calendar } : {}),
          }),
        )
      const q = new URLSearchParams({
        ...(o.days ? { days: o.days } : {}),
        ...(o.calendar ? { calendarId: o.calendar } : {}),
        ...(o.limit ? { limit: o.limit } : {}),
      })
      return out(await call(config, 'GET', `/projects/${p()}/slots${q.size ? `?${q}` : ''}`))
    }
    case 'registrar':
      if (sub === 'card') return out(await call(config, 'GET', '/registrar/card'))
      if (sub === 'card-fixed') return out(await call(config, 'POST', '/registrar/card-fixed', {}))
      break
    case 'meetbot': {
      if (!sub) return out(await call(config, 'GET', '/meetbot'))
      if (sub === 'login') return out(await meetbotLogin(config))
      if (sub === 'retry') return out(await call(config, 'POST', '/meetbot/retry', {}))
      if (sub === 'credentials') {
        if (!o.email) throw new BhError('Sign in as whom?', { hint: '--email <the organizer>' }, 2)
        const [password, totpSecret] = await readSecrets([
          `Password for ${o.email}: `,
          ...(o.totp ? ['Authenticator secret (the key under "Can\'t scan it?"): '] : []),
        ])
        if (!password) throw new BhError('No password given', {}, 2)
        return out(
          await call(config, 'PUT', '/meetbot/credentials', {
            email: o.email,
            password,
            ...(totpSecret ? { totpSecret } : {}),
          }),
        )
      }
      break
    }
    case 'conversions':
      return out(await conversions(config, p(), o.days, o.file))
    case 'meetings':
      return out(
        await call(config, 'GET', `/projects/${p()}/meetings${o.upcoming ? '?upcoming=true' : ''}`),
      )
    case 'meeting':
      if (sub === 'uncancel')
        return out(await call(config, 'POST', `/meetings/${seg(arg)}/uncancel`, {}))
      if (sub === 'void') {
        if (!o.reason) throw new BhError('Why was it a mistake?', { hint: '--reason <t>' }, 2)
        return out(
          await call(config, 'POST', `/meetings/${seg(arg)}/void`, {
            reason: o.reason,
          }),
        )
      }
      if (sub === 'settle') {
        const words = ['held', 'no_show', 'cancelled', 'moved', 'unsettled']
        const usage = `bh meeting settle <meeting-id>... ${words.join('|')} --reason <why>`
        const said = pos.slice(2)
        const is = said.pop()
        if (!is || !words.includes(is))
          throw new BhError('What did they come to?', { hint: `${usage} [--dry-run]` }, 2)
        const ids = o.file
          ? (await readRows(o.file)).map((r) =>
              typeof r === 'string' ? r : (r as { meetingId?: unknown }).meetingId,
            )
          : said
        if (!ids.length)
          throw new BhError(
            'Which meetings?',
            { hint: `${usage}; or --file [{"meetingId"}] in place of the ids` },
            2,
          )
        if (!o.reason)
          throw new BhError('How is it known?', { hint: `--reason <t>: the meeting keeps it` }, 2)
        return out(
          await call(config, 'POST', '/meetings/settle', {
            meetingIds: ids,
            is,
            reason: o.reason,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'transcript')
        return out(await call(config, 'GET', `/meetings/${seg(arg)}/record`))
      if (sub === 'book')
        return out(
          await call(config, 'POST', `/projects/${p()}/meetings`, {
            ...(o.thread ? { threadId: o.thread } : {}),
            ...(o.contact ? { contactId: o.contact } : {}),
            calendarId: o.calendar,
            at: o.at,
            ...(o['lead-timezone'] ? { leadTimezone: o['lead-timezone'] } : {}),
            ...(o.place ? { place: o.place } : {}),
            ...(o.location ? { location: o.location } : {}),
            ...(o['place-timezone'] ? { placeTimezone: o['place-timezone'] } : {}),
            ...(o['time-checked'] ? { timeChecked: true } : {}),
            ...(o.guest?.length ? { guests: o.guest } : {}),
            ...(o.description ? { description: o.description } : {}),
          }),
        )
      if (sub === 'record') {
        // A meeting is recorded with its time; one agreed but not yet set waits for it (#1391).
        if (!o.at)
          throw new BhError(
            'When is it? --at is required, --pending too: a meeting is recorded once its time is set',
            {
              hint: 'bh meeting record --thread <id> --through <where> --at 2026-12-09T15:00:00Z [--pending]; until the time is agreed: bh task open',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/meetings/record`, {
            ...(o.thread ? { threadId: o.thread } : {}),
            ...attendeeOf(o.contact),
            ...(o.sender ? { senderId: o.sender } : {}),
            ...(o.calendar ? { calendarId: o.calendar } : {}),
            ...(o.through ? { bookedThrough: o.through } : {}),
            ...(o.minutes ? { minutes: Number(o.minutes) } : {}),
            ...(o.notes ? { notes: o.notes } : {}),
            ...(o.pending ? { pending: true } : {}),
            ...(o['booked-at'] ? { bookedAt: o['booked-at'] } : {}),
            ...(o.channel ? { channel: o.channel } : {}),
            ...(o['join-url'] ? { joinUrl: o['join-url'] } : {}),
            ...(o['lead-timezone'] ? { leadTimezone: o['lead-timezone'] } : {}),
            ...(o.place ? { place: o.place } : {}),
            ...(o.location ? { location: o.location } : {}),
            ...(o['place-timezone'] ? { placeTimezone: o['place-timezone'] } : {}),
            ...(o['time-checked'] ? { timeChecked: true } : {}),
            at: o.at,
          }),
        )
      }
      if (sub === 'move')
        return out(
          await call(config, 'POST', `/meetings/${seg(arg)}/move`, {
            at: o.at,
            ...(o['join-url'] ? { joinUrl: o['join-url'] } : {}),
          }),
        )
      if (sub === 'cancel')
        return out(
          await call(
            config,
            'POST',
            `/meetings/${seg(arg)}/cancel`,
            o.reason ? { reason: o.reason } : {},
          ),
        )
      if (sub === 'retry') return out(await call(config, 'POST', `/meetings/${seg(arg)}/retry`, {}))
      if (sub === 'reinvite') {
        if (o.guest?.length && o['no-guests'])
          throw new BhError(
            'Guests or none, not both',
            { hint: '--guest <id|address>… | --no-guests' },
            2,
          )
        return out(
          await call(config, 'POST', `/meetings/${seg(arg)}/reinvite`, {
            ...(o.guest?.length ? { guests: o.guest } : o['no-guests'] ? { guests: [] } : {}),
            ...(o.description !== undefined ? { description: o.description } : {}),
          }),
        )
      }
      if (sub === 'place') {
        const place = pos[3]
        if (place !== 'video' && place !== 'in_person')
          throw new BhError(
            'Where? video or in_person',
            { hint: `bh meeting place ${arg ?? '<id>'} in_person --location "<address>"` },
            2,
          )
        return out(
          await call(config, 'PUT', `/meetings/${seg(arg)}/place`, {
            place,
            ...(o.location ? { location: o.location } : {}),
            ...(o['place-timezone'] ? { placeTimezone: o['place-timezone'] } : {}),
            ...(o['time-checked'] ? { timeChecked: true } : {}),
          }),
        )
      }
      if (sub === 'app') {
        if (arg === undefined) return out(await call(config, 'GET', `/projects/${p()}/meeting-app`))
        if (arg !== 'meet' && arg !== 'teams')
          throw new BhError('Meet or Teams?', { hint: 'bh meeting app teams' }, 2)
        return out(await call(config, 'PUT', `/projects/${p()}/meeting-app`, { app: arg }))
      }
      if (sub === 'recording') {
        if (arg === undefined)
          return out(await call(config, 'GET', `/projects/${p()}/meeting-recording`))
        if (arg !== 'on' && arg !== 'off')
          throw new BhError('On or off?', { hint: 'bh meeting recording off' }, 2)
        return out(
          await call(config, 'PUT', `/projects/${p()}/meeting-recording`, {
            recording: arg === 'on',
          }),
        )
      }
      if (sub === 'emails') {
        if (arg === undefined)
          return out(await call(config, 'GET', `/projects/${p()}/meeting-emails`))
        if (arg !== 'on' && arg !== 'off')
          throw new BhError('On or off?', { hint: 'bh meeting emails off' }, 2)
        return out(
          await call(config, 'PUT', `/projects/${p()}/meeting-emails`, { emails: arg === 'on' }),
        )
      }
      if (sub === 'reminders') {
        if (arg === undefined)
          return out(await call(config, 'GET', `/projects/${p()}/meeting-reminders`))
        if (arg !== 'on' && arg !== 'off')
          throw new BhError('On or off?', { hint: 'bh meeting reminders off' }, 2)
        return out(
          await call(config, 'PUT', `/projects/${p()}/meeting-reminders`, {
            reminders: arg === 'on',
          }),
        )
      }
      if (sub === 'text')
        return out(
          o.text === undefined && !o.file
            ? await call(config, 'GET', `/projects/${p()}/meeting-text`)
            : await call(config, 'PUT', `/projects/${p()}/meeting-text`, {
                text: o.file ? await readText(o.file) : o.text || null,
              }),
        )
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/meetings/${seg(arg)}`, {
            ...(o.status ? { status: o.status } : {}),
            ...(o['missed-by'] ? { noShowBy: o['missed-by'] } : {}),
            ...(o.outcome ? { outcome: o.outcome } : {}),
            ...(o.feedback ? { feedback: o.feedback } : {}),
            ...(o.notes ? { notes: o.notes } : {}),
            ...attendeeOf(o.contact),
            ...(o.prepare ? { prepare: o.prepare === 'none' ? null : o.prepare } : {}),
            ...(o.thread ? { threadId: o.thread } : {}),
            ...(o['lead-timezone'] ? { leadTimezone: o['lead-timezone'] } : {}),
            ...(o.invite ? { inviteUid: o.invite } : {}),
            ...(o['join-url'] ? { joinUrl: o['join-url'] } : {}),
            ...(o['invite-sent'] ? { inviteSent: true } : {}),
            // --at is when the invitation went with --invite-sent, else when the meeting took place.
            ...(o.at ? (o['invite-sent'] ? { inviteSentAt: o.at } : { at: o.at }) : {}),
            ...(o['booked-at'] ? { bookedAt: o['booked-at'] } : {}),
            ...(o.channel ? { channel: o.channel === 'none' ? null : o.channel } : {}),
            ...(o.minutes ? { minutes: Number(o.minutes) } : {}),
            ...(o.sender ? { senderId: o.sender } : {}),
            ...(o.place ? { place: o.place } : {}),
            ...(o.location ? { location: o.location } : {}),
            ...(o['place-timezone'] ? { placeTimezone: o['place-timezone'] } : {}),
            ...(o['time-checked'] ? { timeChecked: true } : {}),
          }),
        )
      break
    case 'mailboxes':
      if (sub === 'plan') {
        const q = new URLSearchParams({
          ...(o.strategy ? { strategy: String(o.strategy) } : {}),
          ...(o['per-day'] ? { perDay: String(Number(o['per-day'])) } : {}),
        })
        return out(
          await call(config, 'GET', `/projects/${p()}/mailbox-plan${q.size ? `?${q}` : ''}`),
        )
      }
      return out(await call(config, 'GET', `/projects/${p()}/mailboxes`))
    case 'domains':
      return out(await call(config, 'GET', `/projects/${p()}/domains`))
    case 'domain': {
      const names = pos.slice(2)
      if (sub === 'quote')
        return out(
          await call(config, 'POST', `/projects/${p()}/domains/quote`, {
            domains: names,
          }),
        )
      if (sub === 'closeouts')
        return out(
          await call(config, 'GET', `/projects/${p()}/domains/closeouts?${closeoutQuery(o)}`),
        )
      if (sub === 'approve')
        return out(
          await call(config, 'POST', `/projects/${p()}/domains`, {
            domains: names,
            maxCents: Number(o['max-cents']),
            ...(o.closeout ? { closeout: true } : {}),
            ...(o.redirect ? { redirectTo: o.redirect } : {}),
            ...(o.platform ? { platform: o.platform } : {}),
            ...(o.tenant ? { tenant: o.tenant } : {}),
          }),
        )
      if (sub === 'dkim')
        return out(
          await call(config, 'POST', `/domains/${await domainId(arg)}/dkim`, {
            record: o.record,
            ...(o.selector ? { selector: o.selector } : {}),
          }),
        )
      if (sub === 'external') {
        if (!arg)
          throw new BhError(
            'Which domain?',
            { hint: 'bh domain external acme.com --registrar GoDaddy --dns "the client"' },
            2,
          )
        const path = `/projects/${p()}/domains/${seg(arg.toLowerCase())}/external`
        if (o.remove) return out(await call(config, 'DELETE', path))
        const clear = (v: string | undefined) =>
          v === undefined ? undefined : v === 'none' ? null : v
        const renew = o['auto-renew']
        if (renew !== undefined && !['yes', 'no', 'unknown'].includes(renew))
          throw new BhError('--auto-renew takes yes, no or unknown', {}, 2)
        return out(
          await call(config, 'PUT', path, {
            registrar: clear(o.registrar),
            expiresAt: clear(o.expires),
            autoRenew:
              renew === undefined ? undefined : renew === 'unknown' ? null : renew === 'yes',
            dnsHeldBy: clear(o.dns),
          }),
        )
      }
      if (sub === 'registered') {
        if (!arg || !o.on || !o.reason)
          throw new BhError(
            arg ? 'When, and why?' : 'Which domain?',
            {
              hint: 'bh domain registered acme.co --on 2026-10-28 --reason "registry WHOIS: Creation Date"',
            },
            2,
          )
        if (!/^\d{4}-\d{2}-\d{2}$/.test(o.on))
          throw new BhError('--on takes a date, YYYY-MM-DD', {}, 2)
        return out(
          await call(
            config,
            'PUT',
            `/projects/${p()}/domains/${seg(arg.toLowerCase())}/registered`,
            { registeredAt: o.on, reason: o.reason },
          ),
        )
      }
      if (sub === 'release')
        return out(await call(config, 'POST', `/domains/${await domainId(arg)}/release`, {}))
      if (sub === 'transfer')
        return out(await call(config, 'POST', `/domains/${await domainId(arg)}/transfer`, {}))
      if (sub === 'retry')
        return out(await call(config, 'POST', `/domains/${await domainId(arg)}/retry`, {}))
      if (sub === 'reclaim') {
        const done = (await call(
          config,
          'POST',
          `/domains/${await domainId(arg)}/reclaim`,
          o.record ? { record: o.record } : {},
        )) as { form?: string }
        if (done.form && process.stdout.isTTY) openInBrowser(done.form)
        return out(done)
      }
      if (sub === 'platform') {
        const platform = pos[3]
        if (platform !== 'google' && platform !== 'microsoft')
          throw new BhError('Which platform?', { hint: `bh domain platform ${arg} microsoft` }, 2)
        return out(
          await call(config, 'POST', `/domains/${await domainId(arg)}/platform`, { platform }),
        )
      }
      if (sub === 'move') {
        if (!o.tenant)
          throw new BhError(
            'Move it where?',
            { hint: '--tenant <name|id> (bh tenants lists them)' },
            2,
          )
        return out(
          await call(config, 'POST', `/domains/${await domainId(arg)}/move`, {
            tenant: o.tenant,
            ...(o['with-mailboxes'] ? { withMailboxes: true } : {}),
            ...(o.confirm ? { confirm: true } : {}),
          }),
        )
      }
      if (sub === 'redirect') {
        const url = pos[3]
        if (!url)
          throw new BhError(
            'Where to?',
            {
              hint: 'bh domain redirect getacme.com https://acme.com, or none to remove it',
            },
            2,
          )
        return out(
          await call(config, 'PUT', `/domains/${await domainId(arg)}/redirect`, {
            url: url === 'none' ? null : url,
          }),
        )
      }
      if (sub === 'registrant') {
        const id = await domainId(arg)
        if (!o.file) return out(await call(config, 'GET', `/domains/${seg(id)}/registrant`))
        const contact = await readInput(o.file)
        if (!contact || typeof contact !== 'object' || Array.isArray(contact))
          throw new BhError(
            'The registrant is one JSON object',
            { hint: `bh domain registrant ${arg} shows the fields it takes` },
            2,
          )
        return out(
          await call(config, 'PUT', `/domains/${seg(id)}/registrant`, {
            ...contact,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'dmarc') {
        if (!o.policy && !o.record)
          throw new BhError(
            'Which policy?',
            {
              hint: `bh domain dmarc ${arg ?? '<name>'} --policy quarantine, or --record "v=DMARC1; p=quarantine; sp=quarantine"`,
            },
            2,
          )
        return out(
          await call(config, 'PUT', `/domains/${await domainId(arg)}/dmarc`, {
            policy: o.policy,
            record: o.record === 'none' ? null : o.record,
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'dns') {
        const id = await domainId(arg)
        const action = pos[3]
        if (!action) return out(await call(config, 'GET', `/domains/${seg(id)}/dns`))
        if (action === 'add')
          return out(
            await call(config, 'POST', `/domains/${seg(id)}/dns`, {
              type: o.type,
              host: o.host ?? '@',
              content: o.content,
              ...(o.ttl ? { ttl: Number(o.ttl) } : {}),
              ...(o.priority ? { priority: Number(o.priority) } : {}),
            }),
          )
        if (action === 'delete') {
          if (!pos[4])
            throw new BhError('Which record?', { hint: `bh domain dns ${arg} lists their ids` }, 2)
          return out(await call(config, 'DELETE', `/domains/${seg(id)}/dns/${seg(pos[4])}`))
        }
        throw new BhError(`bh domain dns has no ${action}`, { hint: 'add or delete' }, 2)
      }
      break
    }
    case 'tenants':
      if (sub === 'cleanup') return out(await call(config, 'GET', '/tenants/cleanup'))
      return out({
        google: await call(config, 'GET', '/tenants'),
        microsoft: await call(config, 'GET', '/microsoft-tenants'),
      })
    case 'tenant': {
      const room = {
        ...(o['max-domains'] ? { maxDomains: Number(o['max-domains']) } : {}),
        ...defaultPool(o['default-pool']),
        ...tenantRole(o.role),
      }
      const maxUsers = o['max-users'] ? { maxUsers: Number(o['max-users']) } : {}
      const seatUsd = o['seat-usd'] ? { seatUsd: Number(o['seat-usd']) } : {}
      if (o.provider === 'microsoft') {
        if (sub === 'add')
          return out(
            await call(config, 'POST', '/microsoft-tenants', {
              name: o.name,
              directoryId: o['tenant-id'],
              clientId: o['client-id'],
              key: await readText(need(o.key)),
              cert: await readText(need(o.cert)),
              ...(o['admin-email'] ? { adminEmail: o['admin-email'] } : {}),
              ...room,
            }),
          )
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        if (sub === 'seats')
          return out(await call(config, 'GET', `/microsoft-tenants/${seg(arg)}/seats`))
        if (sub === 'update')
          return out(
            await call(config, 'PATCH', `/microsoft-tenants/${seg(arg)}`, {
              ...(o.status ? { status: o.status } : {}),
              ...(o['admin-email'] ? { adminEmail: o['admin-email'] } : {}),
              ...room,
              ...seatUsd,
              ...pax8Subscription(o),
            }),
          )
        throw new BhError(
          `bh tenant ${sub} --provider microsoft is not a command`,
          { hint: 'add, seats or update' },
          2,
        )
      }
      const key = o.key ? JSON.parse(await readText(o.key)) : undefined
      if (sub === 'add') {
        const added = (await call(config, 'POST', '/tenants', {
          name: o.name,
          adminEmail: o['admin-email'],
          ...(o['key-from'] ? { keyFrom: o['key-from'] } : { key }),
          ...(typeof o.org === 'string' ? { organisation: o.org } : {}),
          ...room,
          ...maxUsers,
        })) as { id: string }
        // An agency's own tenant: its domains are taken in at once (docs/decisions/agency-tenants.md).
        if (typeof o.org !== 'string') return out(added)
        return out({
          ...added,
          domains: await call(config, 'POST', `/tenants/${seg(added.id)}/take`, {}),
        })
      }
      if (sub === 'take') {
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        return out(await call(config, 'POST', `/tenants/${seg(arg)}/take`, {}))
      }
      if (sub === 'delegate') {
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        return out(
          await call(
            config,
            'POST',
            `/tenants/${seg(arg)}/delegate`,
            o['dry-run'] ? { dryRun: true } : {},
          ),
        )
      }
      if (sub === 'console-login') {
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        return out(await consoleLogin(config, arg))
      }
      if (sub === 'users') {
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        return out(await call(config, 'GET', `/tenants/${seg(arg)}/users`))
      }
      if (sub === 'console-retry') {
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        return out(await call(config, 'POST', `/tenants/${seg(arg)}/console-retry`, {}))
      }
      if (sub === 'console-credentials') {
        if (!arg) throw new BhError('Which tenant?', { hint: 'bh tenants lists them' }, 2)
        if (o.remove)
          return out(await call(config, 'DELETE', `/tenants/${seg(arg)}/console-credentials`))
        if (!o.email)
          throw new BhError('Sign in as whom?', { hint: '--email <an admin of the tenant>' }, 2)
        const [password, totpSecret] = await readSecrets([
          `Password for ${o.email}: `,
          ...(o.totp ? ['Authenticator secret (the key under "Can\'t scan it?"): '] : []),
        ])
        if (!password) throw new BhError('No password given', {}, 2)
        return out(
          await call(config, 'PUT', `/tenants/${seg(arg)}/console-credentials`, {
            email: o.email,
            password,
            ...(totpSecret ? { totpSecret } : {}),
          }),
        )
      }
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/tenants/${seg(arg)}`, {
            ...(o.status ? { status: o.status } : {}),
            ...room,
            ...maxUsers,
            ...seatUsd,
            ...(o['admin-email'] ? { adminEmail: o['admin-email'] } : {}),
            ...(key ? { key } : {}),
          }),
        )
      break
    }
    case 'mailbox': {
      const limits = mailboxLimits(o)
      if (sub === 'connect')
        return out(
          await call(config, 'POST', `/projects/${p()}/mailboxes/connect`, {
            provider: o.provider,
            ...(o.sender ? { senderId: o.sender } : {}),
            ...limits,
            ...(o.paused ? { paused: true } : {}),
          }),
        )
      if (sub === 'reconnect') {
        if (!arg)
          throw new BhError('Which mailbox?', { hint: 'bh mailboxes lists them, with ids' }, 2)
        return out(await call(config, 'POST', `/mailboxes/${seg(arg)}/reconnect`, {}))
      }
      if (sub === 'approve') {
        if (!arg) throw new BhError('Which strategy?', { hint: 'bh copy approve <strategy-id>' }, 2)
        return out(await call(config, 'POST', `/strategies/${seg(arg)}/copy/approve`, {}))
      }
      if (sub === 'unlock') {
        if (!arg || !o.why)
          throw new BhError(
            'Which strategy, and why?',
            {
              hint: 'bh copy unlock <strategy-id> --why "<what changes and who asked>"; only on a person\'s own yes',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/strategies/${seg(arg)}/copy/unlock`, { why: o.why }),
        )
      }
      if (sub === 'test') {
        if (!arg || !o.to)
          throw new BhError(
            'Which mailbox, to which address?',
            {
              hint: 'bh mailbox test <mailbox-id> --to you@company.com [--subject <s>] [--body <b>]',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/mailboxes/${seg(arg)}/test`, {
            to: o.to,
            ...(o.subject ? { subject: o.subject } : {}),
            ...(o.body ? { body: o.body } : {}),
          }),
        )
      }
      if (sub === 'delete-user') {
        const refs = pos.slice(2)
        if (!refs.length)
          throw new BhError(
            'Which mailbox?',
            {
              hint: 'its id or address; bh tenants cleanup names the archived ones',
            },
            2,
          )
        // One at a time: a mailbox refused must not stop the rest.
        const users: unknown[] = []
        const refused: unknown[] = []
        for (const ref of refs) {
          try {
            users.push(
              await call(
                config,
                'POST',
                `/mailboxes/${seg(ref)}/tenant-user/delete`,
                o.confirm ? { confirm: true } : {},
              ),
            )
          } catch (error) {
            if (!(error instanceof BhError)) throw error
            refused.push({
              mailbox: ref,
              error: error.message,
              detail: error.payload,
            })
          }
        }
        out({ ...(o.confirm ? {} : { dryRun: true }), users, refused })
        if (refused.length) {
          process.stderr.write(`refused: ${refused.length} of ${refs.length}, see "refused"\n`)
          process.exitCode = 1
        }
        return
      }
      if (sub === 'import') {
        // One at a time: each token is tried against the provider, and one refused must not stop the rest.
        const rows = (await readRows(need(o.file))) as Record<string, unknown>[]
        const imported: unknown[] = []
        const refused: unknown[] = []
        for (const [row, one] of rows.entries()) {
          try {
            imported.push(
              await call(config, 'POST', `/projects/${p()}/mailboxes/import`, {
                ...one,
                ...limits,
                ...(o.paused ? { paused: true } : {}),
              }),
            )
          } catch (error) {
            if (!(error instanceof BhError)) throw error
            refused.push({
              row,
              sender: one.sender,
              error: error.message,
              detail: error.payload,
            })
          }
        }
        out({ imported, refused })
        if (refused.length) {
          process.stderr.write(`refused: ${refused.length} of ${rows.length}, see "refused"\n`)
          process.exitCode = 1
        }
        return
      }
      if (sub === 'smtp' || sub === 'jmap')
        return addPasswordMailboxes(
          config,
          `/projects/${p()}/mailboxes/${seg(sub)}`,
          need(o.file),
          limits,
        )
      if (sub === 'order') {
        const mailboxes = o.file
          ? await readRows(o.file)
          : [
              {
                firstName: o['first-name'],
                lastName: o['last-name'],
                username: o.username,
              },
            ]
        return out(
          await call(config, 'POST', `/domains/${await domainId(arg)}/mailboxes`, {
            mailboxes,
            ...(o.sender ? { senderId: o.sender } : {}),
          }),
        )
      }
      if (sub === 'orders') return out(await call(config, 'GET', `/projects/${p()}/mailbox-orders`))
      if (sub === 'retry' || sub === 'hold' || sub === 'cancel') {
        if (!arg)
          throw new BhError('Which order?', { hint: 'bh mailbox orders lists them, with ids' }, 2)
        return out(await call(config, 'POST', `/mailbox-orders/${seg(arg)}/${seg(sub)}`, {}))
      }
      if (sub === 'move')
        return out(
          await call(config, 'POST', `/mailboxes/${seg(arg)}/move`, {
            project:
              o.to ??
              (() => {
                throw new BhError('To which project?', { hint: '--to <project>' }, 2)
              })(),
            ...(o.sender ? { senderId: o.sender } : {}),
          }),
        )
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/mailboxes/${seg(arg)}`, {
            ...limits,
            ...(o['sending-days'] === undefined ? {} : { sendingDays: Number(o['sending-days']) }),
            ...(o.reason ? { reason: o.reason } : {}),
            ...(o.status ? { status: o.status } : {}),
            ...(o.sender ? { senderId: o.sender } : {}),
            ...(o.recipients
              ? {
                  recipientEsps: o.recipients === 'any' ? null : list(o.recipients),
                }
              : {}),
            ...(o.intake === undefined
              ? {}
              : o.intake === 'on' || o.intake === 'off'
                ? { intake: o.intake === 'on' }
                : (() => {
                    throw new BhError('--intake is on or off', { hint: '--intake off' }, 2)
                  })()),
          }),
        )
      break
    }
    case 'agent':
      if (sub === 'runs')
        return out(
          await call(
            config,
            'GET',
            `/projects/${p()}/agent-runs${o.limit ? `?limit=${Number(o.limit)}` : ''}`,
          ),
        )
      if (sub === 'show') return out(await call(config, 'GET', `/agent-runs/${seg(arg)}`))
      if (sub === 'stats')
        return out(
          await call(
            config,
            'GET',
            `/agent-runs/stats${o.hours ? `?hours=${Number(o.hours)}` : ''}`,
          ),
        )
      if (sub === 'run') return out(await call(config, 'POST', `/projects/${p()}/agent-runs`, {}))
      if (sub === 'cancel')
        return out(await call(config, 'POST', `/agent-runs/${seg(arg)}/cancel`, {}))
      if (sub === 'on' || sub === 'off')
        return out(
          await call(config, 'PUT', `/projects/${p()}/agent`, {
            enabled: sub === 'on',
          }),
        )
      break
    case 'placement': {
      if (!sub || sub === 'status')
        return out(
          await call(config, 'GET', `/placement${o.days ? `?days=${Number(o.days)}` : ''}`),
        )
      if (sub === 'seeds') return out(await call(config, 'GET', '/placement/seeds'))
      if (sub === 'detections') {
        if (!o.since || !o.until)
          throw new BhError(
            'Which interval?',
            {
              hint: 'Pass --since and --until as ISO timestamps with time zones, at most one hour apart',
            },
            2,
          )
        const q = new URLSearchParams({ since: o.since, until: o.until })
        if (o.watch) {
          const domain = o.domain?.trim()
          if (!domain || domain.includes('@'))
            throw new BhError('Which sending domain?', { hint: 'Pass --domain <sender-domain>' }, 2)
          q.set('watch', 'true')
          q.set('domain', domain)
        } else if (o.domain) {
          throw new BhError('Which tests?', { hint: 'Use --watch with --domain' }, 2)
        }
        return out(await call(config, 'GET', `/projects/${p()}/placement/detections?${q}`))
      }
      if (sub === 'google-reasons') {
        const domain = o.domain?.trim()
        if (!domain || domain.includes('@'))
          throw new BhError('Which sending domain?', { hint: 'Pass --domain <sender-domain>' }, 2)
        const { since, until } = o
        const zoned = /(?:Z|[+-]\d{2}:\d{2})$/
        const span = since && until ? Date.parse(until) - Date.parse(since) : 0
        if (
          !since ||
          !until ||
          !zoned.test(since) ||
          !zoned.test(until) ||
          !(span > 0 && span <= 48 * 3_600_000)
        )
          throw new BhError(
            'Which interval?',
            {
              hint: 'Pass --since and a later --until as ISO timestamps with time zones, up to 48 hours apart',
            },
            2,
          )
        const q = new URLSearchParams({ since, until, domain })
        if (o.watch) q.set('watch', 'true')
        return out(await call(config, 'GET', `/projects/${p()}/placement/google-reasons?${q}`))
      }
      if (sub === 'room')
        return out(
          await call(config, 'GET', `/placement/room${o.days ? `?days=${Number(o.days)}` : ''}`),
        )
      if (sub === 'grow') {
        if (!arg) return out(await call(config, 'GET', '/placement/growth'))
        if (o.off) return out(await call(config, 'DELETE', `/placement/growth/${seg(arg)}`))
        if (!o['max-seeds'])
          throw new BhError(
            'How many seeds at most?',
            {
              hint: `--max-seeds <n> lets the engine grow ${arg} to n seeds; --off stops it`,
            },
            2,
          )
        return out(
          await call(config, 'PUT', `/placement/growth/${seg(arg)}`, {
            max: Number(o['max-seeds']),
          }),
        )
      }
      if (sub === 'seed') {
        if (arg === 'connect') {
          if (!o.env)
            throw new BhError(
              'Which environment?',
              { hint: '--env google, m365, m365_defender or m365_proofpoint' },
              2,
            )
          return out(
            await call(config, 'POST', '/placement/seeds/connect', {
              environment: o.env,
            }),
          )
        }
        if (arg === 'add') {
          if (!pos[3])
            throw new BhError(
              'Which address?',
              { hint: 'A licensed mailbox of the seed tenant' },
              2,
            )
          if (!o.env)
            throw new BhError(
              'Which environment?',
              { hint: '--env google, m365, m365_defender or m365_proofpoint' },
              2,
            )
          return out(
            await call(config, 'POST', '/placement/seeds', {
              environment: o.env,
              address: pos[3],
            }),
          )
        }
        const status = {
          activate: 'active',
          suspect: 'suspect',
          archive: 'archived',
        }[arg ?? '']
        if (!status)
          throw new BhError(
            `bh placement seed has no ${arg ?? 'action'}`,
            { hint: 'connect, add, activate, suspect or archive' },
            2,
          )
        if (!pos[3]) throw new BhError('Which seed?', { hint: 'bh placement seeds lists them' }, 2)
        return out(
          await call(config, 'PATCH', `/placement/seeds/${seg(pos[3])}`, {
            status,
          }),
        )
      }
      if (sub === 'test') {
        if (!arg) throw new BhError('From which mailbox?', { hint: 'bh mailboxes lists them' }, 2)
        return out(
          await call(config, 'POST', '/placement/tests', {
            mailbox: arg,
            ...(o['per-environment'] ? { perEnvironment: Number(o['per-environment']) } : {}),
            ...(o.env ? { environments: list(o.env) } : {}),
          }),
        )
      }
      if (sub === 'cancel') {
        if (!arg) throw new BhError('Which test?', { hint: 'bh placement test prints its id' }, 2)
        return out(
          await call(
            config,
            'POST',
            `/placement/tests/${seg(arg)}/cancel`,
            o.env ? { environments: list(o.env) } : {},
          ),
        )
      }
      if (sub === 'show') {
        if (!arg) throw new BhError('Which test?', { hint: 'bh placement test prints its id' }, 2)
        return out(await call(config, 'GET', `/placement/tests/${seg(arg)}`))
      }
      if (sub === 'look') {
        if (!arg) throw new BhError('Which seed?', { hint: 'bh placement seeds lists them' }, 2)
        if (o.from) {
          const q = new URLSearchParams({
            seed: arg,
            from: String(o.from),
            ...(o.days ? { days: String(Number(o.days)) } : {}),
          })
          return out(await call(config, 'GET', `/placement/look?${q}`))
        }
        if (!o['message-id'])
          throw new BhError(
            'Which message?',
            {
              hint: '--message-id <Message-ID>; bh copy test prints it; or --from <address>',
            },
            2,
          )
        const q = new URLSearchParams({
          seed: arg,
          messageId: String(o['message-id']),
        })
        return out(await call(config, 'GET', `/placement/look?${q}`))
      }
      if (sub === 'digests') {
        if (!arg) throw new BhError('Which seed?', { hint: 'bh placement seeds lists them' }, 2)
        const q = new URLSearchParams({
          seed: arg,
          ...(o.days ? { days: String(Number(o.days)) } : {}),
          ...(o.all ? { all: 'true' } : {}),
        })
        return out(await call(config, 'GET', `/placement/digests?${q}`))
      }
      if (sub === 'mailbox' || sub === 'domain') {
        if (!arg)
          throw new BhError(
            sub === 'mailbox' ? 'Which mailbox?' : 'Which domain?',
            {
              hint: sub === 'mailbox' ? 'bh mailboxes lists them' : 'bh domains lists them',
            },
            2,
          )
        const q = new URLSearchParams({
          ...(o.days ? { days: String(Number(o.days)) } : {}),
          ...(o.limit ? { limit: String(Number(o.limit)) } : {}),
        })
        return out(
          await call(
            config,
            'GET',
            `/placement/${sub === 'mailbox' ? 'mailboxes' : 'domains'}/${encodeURIComponent(arg)}${q.size ? `?${q}` : ''}`,
          ),
        )
      }
      if (sub === 'codes') {
        if (arg === 'meanings') return out(await call(config, 'GET', '/placement/codes/meanings'))
        const q = new URLSearchParams({
          ...(o.days ? { days: String(Number(o.days)) } : {}),
          ...(o.env ? { environment: String(o.env) } : {}),
          ...(o.source ? { source: String(o.source) } : {}),
          ...(o.code ? { code: String(o.code) } : {}),
          ...(o.moved ? { moved: 'true' } : {}),
        })
        return out(await call(config, 'GET', `/placement/codes${q.size ? `?${q}` : ''}`))
      }
      if (sub === 'code') {
        const code = pos[3]
        if (!arg || !code)
          throw new BhError(
            'Which code?',
            { hint: 'bh placement code <source> <code>, e.g. sfs 2069299003' },
            2,
          )
        if (!o.meaning || !o.confidence)
          throw new BhError(
            'What does it mean, and how sure is it?',
            {
              hint: '--meaning <text> --confidence documented|inferred|unknown',
            },
            2,
          )
        return out(
          await call(
            config,
            'PUT',
            `/placement/codes/${encodeURIComponent(arg)}/${encodeURIComponent(code)}`,
            {
              meaning: String(o.meaning),
              confidence: String(o.confidence),
              ...(o.evidence ? { evidence: String(o.evidence) } : {}),
            },
          ),
        )
      }
      throw new BhError(
        `bh placement has no ${sub}`,
        {
          hint: 'status, seeds, seed, test, show, look, digests, mailbox, codes or code',
        },
        2,
      )
    }
    case 'egress': {
      if (!sub || sub === 'list') return out(await call(config, 'GET', '/egresses'))
      if (sub === 'add') {
        if (!arg || !o.ip || !o.proxy)
          throw new BhError(
            'Which host, address and proxy?',
            {
              hint: "bh egress add mta1.<domain> --ip <ipv4> --proxy - (then the proxy's URL, http://user:pass@<ipv4>:<port>)",
            },
            2,
          )
        return out(
          await call(config, 'POST', '/egresses', {
            hostName: arg,
            ipv4: String(o.ip),
            proxy: await secret(String(o.proxy), 'Proxy URL (http://user:pass@host:port): '),
            status: o.spare ? 'spare' : 'active',
            ...(o.region ? { region: String(o.region) } : {}),
            ...(o['for-seeds'] ? { forSeeds: true } : {}),
          }),
        )
      }
      // Kept for the next group of Microsoft seed tenants' answers, out of the spares.
      if (sub === 'seeds') {
        if (!arg)
          throw new BhError(
            'Which egress?',
            {
              hint: 'bh egress seeds <id> [off] (bh egress list prints the ids)',
            },
            2,
          )
        return out(
          await call(config, 'PATCH', `/egresses/${seg(arg)}`, {
            forSeeds: pos[3] !== 'off',
          }),
        )
      }
      if (sub === 'regions') return out(await call(config, 'GET', '/egresses/regions'))
      if (sub === 'region') {
        const region = pos[3]
        if (!arg || !region)
          throw new BhError(
            'Which egress, and which region?',
            {
              hint: 'bh egress region <id> us-east-1 (or none); bh egress list prints the ids',
            },
            2,
          )
        return out(
          await call(config, 'PATCH', `/egresses/${seg(arg)}`, {
            region: region === 'none' ? null : region,
          }),
        )
      }
      if (sub === 'quota') {
        const quota = Number(pos[3])
        if (!arg || !Number.isInteger(quota) || quota < 0)
          throw new BhError(
            'Which region, and how many addresses?',
            { hint: 'bh egress quota us-east-1 25' },
            2,
          )
        return out(
          await call(config, 'PUT', `/egresses/regions/${seg(arg)}`, {
            ipQuota: quota,
          }),
        )
      }
      const status = { active: 'active', spare: 'spare', retire: 'retired' }[sub]
      if (status) {
        if (!arg) throw new BhError('Which egress?', { hint: 'bh egress list prints the ids' }, 2)
        return out(await call(config, 'PATCH', `/egresses/${seg(arg)}`, { status }))
      }
      if (sub === 'assign') {
        if (!arg || [o.project, o.mailbox, o.company].filter(Boolean).length !== 1)
          throw new BhError(
            'Which egress, and for which project, company or mailbox?',
            {
              hint: 'bh egress assign <host name|none> --project <slug> | --company <name|id> | --mailbox <address>',
            },
            2,
          )
        return out(
          await call(config, 'POST', '/egresses/assign', {
            egress: arg === 'none' ? null : arg,
            ...(o.project
              ? { project: String(o.project) }
              : o.company
                ? { company: String(o.company) }
                : { mailbox: String(o.mailbox) }),
          }),
        )
      }
      throw new BhError(
        `bh egress has no ${sub}`,
        {
          hint: 'list, add, active, spare, retire, region, regions, quota or assign',
        },
        2,
      )
    }
    case 'notice': {
      // The engine's own notices: who gets each, where and when (docs/decisions/notices.md).
      if (!sub || sub === 'list') {
        const q = new URLSearchParams()
        if (o.strategy) q.set('strategy', o.strategy)
        else if (o.project || !o.person) {
          if (current && !current.several) q.set('project', current.slug)
        }
        if (o.person) q.set('person', o.person)
        return out(await call(config, 'GET', `/notices${q.size ? `?${q}` : ''}`))
      }
      if (!['mute', 'unmute', 'subscribe', 'route'].includes(sub)) break
      const kinds = pos.slice(2)
      const usage = `bh notice ${sub} <notice>... --project <slug,...> | --channel <#name> | --strategy <id,...> | --person <me|email>`
      if (!kinds.length)
        throw new BhError('Which notices?', { hint: `${usage}; bh notice list names them` }, 2)
      const said = (v: string | undefined) => (v ? list(v) : [])
      const named = Boolean(o.project || o.channel || o.strategy || o.person)
      return out(
        await call(config, 'POST', '/notices', {
          kinds,
          act: sub,
          // The project worked in, where nothing else says what it is set for.
          projects: named ? said(o.project) : [p()],
          channels: said(o.channel),
          strategies: said(o.strategy),
          people: said(o.person),
          ...(o.to === undefined ? {} : { to: o.to === 'default' ? null : o.to }),
          ...(o.after === undefined ? {} : { after: reminderWaits(o.after) }),
          ...(o.hours === undefined ? {} : { hours: noticeHours(o.hours) }),
          ...(o.reason ? { reason: o.reason } : {}),
          dryRun: Boolean(o['dry-run']),
        }),
      )
    }
    case 'review': {
      // The operator's weekly review and alerts in Slack (docs/decisions/tools.md).
      const org =
        sub === 'now' || sub === 'list' || sub === 'subscribe' || sub === 'unsubscribe'
          ? arg
          : undefined
      if (!org)
        throw new BhError(
          'Which organisation, and what?',
          { hint: 'bh review now belkins | list | subscribe | unsubscribe' },
          2,
        )
      const at = `/orgs/${encodeURIComponent(org)}/review`
      if (sub === 'list') return out(await call(config, 'GET', at))
      if (sub === 'now') return out(await call(config, 'POST', at, o.for ? { for: o.for } : {}))
      if (sub === 'unsubscribe')
        return out(
          await call(
            config,
            'DELETE',
            `${at}/recipients${o.email ? `?email=${encodeURIComponent(o.email)}` : ''}`,
          ),
        )
      const onOff = (name: 'reviews' | 'alerts', v: string | undefined) => {
        if (v === undefined) return {}
        if (v !== 'on' && v !== 'off')
          throw new BhError(`--${name} is on or off`, { hint: `--${name} off` }, 2)
        return { [name]: v === 'on' }
      }
      return out(
        await call(config, 'PUT', `${at}/recipients`, {
          ...(o.email ? { email: o.email } : {}),
          ...(o.timezone ? { timezone: o.timezone } : {}),
          ...onOff('reviews', o.reviews),
          ...onOff('alerts', o.alerts),
        }),
      )
    }
    case 'mail-health': {
      if (!sub) throw new BhError('Which organisation?', { hint: 'bh mail-health belkins' }, 2)
      const q = o.days ? `?days=${Number(o.days)}` : ''
      return out(await call(config, 'GET', `/orgs/${encodeURIComponent(sub)}/mail-health${q}`))
    }
    case 'benchmark': {
      if (!sub) throw new BhError('Which organisation?', { hint: 'bh benchmark belkins' }, 2)
      const q = o.days ? `?days=${Number(o.days)}` : ''
      return out(await call(config, 'GET', `/orgs/${encodeURIComponent(sub)}/benchmark${q}`))
    }
    case 'bounces': {
      if (!sub) throw new BhError('Which organisation?', { hint: 'bh bounces belkins' }, 2)
      const q = new URLSearchParams()
      if (o.days) q.set('days', String(Number(o.days)))
      if (o.project) q.set('project', String(o.project))
      const qs = q.size ? `?${q}` : ''
      return out(await call(config, 'GET', `/orgs/${encodeURIComponent(sub)}/bounces${qs}`))
    }
    case 'warmup':
      if (!sub || sub === 'status')
        return out(await call(config, 'GET', `/projects/${p()}/warmup?monitoring=true`))
      if (sub === 'review') {
        const side = pos[3]
        const action = pos[4]
        if (
          !arg ||
          (side !== 'google' && side !== 'microsoft') ||
          (action !== 'open' && action !== 'release') ||
          !o.reason ||
          !o.project ||
          pos.length !== 5
        )
          throw new BhError(
            'Which project, domain, side, action and reason?',
            {
              hint: 'bh warmup review <domain> <google|microsoft> <open|release> --reason "<why>" --project <slug>',
            },
            2,
          )
        return out(
          await call(config, 'PUT', `/projects/${p()}/warmup/review/${seg(arg)}`, {
            side,
            action,
            reason: o.reason,
          }),
        )
      }
      // What one sending domain's notes carry (#1338): all neutral, or the project's copy again.
      if (sub === 'notes') {
        const notes = pos[3]
        if (!arg || (notes !== 'neutral' && notes !== 'copy'))
          throw new BhError(
            'Which domain, and neutral or copy?',
            { hint: 'bh warmup notes slapshot.ai neutral --reason "<why>" --project <slug>' },
            2,
          )
        if (!o.reason) throw new BhError('Why?', { hint: '--reason "<why>": kept on the event' }, 2)
        return out(
          await call(config, 'PUT', `/projects/${p()}/warmup/notes/${seg(arg)}`, {
            notes,
            reason: o.reason,
          }),
        )
      }
      if (sub === 'seeds')
        return out(
          arg
            ? await call(config, 'POST', '/warmup/seeds', {
                adminEmail: arg,
                ...(o.count !== undefined ? { count: Number(o.count) } : {}),
                // A Microsoft 365 seed tenant: its app, as bh tenant add --provider microsoft takes it.
                ...(o.provider ? { provider: o.provider } : {}),
                ...(o.name ? { name: o.name } : {}),
                ...(o['tenant-id'] ? { directoryId: o['tenant-id'] } : {}),
                ...(o['client-id'] ? { clientId: o['client-id'] } : {}),
                ...(o.key ? { key: await readText(o.key) } : {}),
                ...(o.cert ? { cert: await readText(o.cert) } : {}),
                // The egress its answers leave through; none takes it away (they are then not sent).
                ...(o.egress ? { egress: o.egress === 'none' ? null : o.egress } : {}),
                ...pax8Subscription(o),
              })
            : await call(config, 'GET', '/warmup/seeds'),
        )
      // The ceiling on the seed organisations the engine orders by itself when the network is short.
      if (sub === 'grow') {
        if (o['max-microsoft'] !== undefined)
          return out(
            await call(config, 'PUT', '/microsoft-seeds/growth', {
              maxTenants: Number(o['max-microsoft']),
            }),
          )
        if (o['max-orgs'] === undefined)
          return out(
            (
              (await call(config, 'GET', '/warmup/seeds')) as {
                growth: unknown
              }
            ).growth,
          )
        return out(
          await call(config, 'PUT', '/warmup/growth', {
            maxOrgs: Number(o['max-orgs']),
          }),
        )
      }
      // One Google seed organisation of ours let go from the warm-up.
      if (sub === 'let-go') {
        if (!arg || o.reason === undefined)
          throw new BhError(
            'Which organisation, by its admin, and why?',
            { hint: 'bh warmup let-go <admin email> --reason <text>' },
            2,
          )
        return out(
          await call(config, 'POST', '/warmup/seeds/let-go', {
            adminEmail: arg,
            reason: String(o.reason),
          }),
        )
      }
      // The seed organisations' clients: one OAuth client no longer acts in all of them.
      if (sub === 'clients') {
        if (!arg) return out(await call(config, 'GET', '/warmup/clients'))
        if (arg === 'add') {
          const name = pos[3]
          if (!name || o.key === undefined)
            throw new BhError(
              'Which client, and its key?',
              { hint: 'bh warmup clients add <name> --key <file|->' },
              2,
            )
          return out(
            await call(config, 'POST', '/warmup/clients', {
              name,
              key: await readText(String(o.key)),
            }),
          )
        }
        if (arg === 'split')
          return out(
            await call(
              config,
              'POST',
              '/warmup/clients/split',
              o.share !== undefined ? { share: Number(o.share) } : {},
            ),
          )
        if (arg === 'move') {
          const org = pos[3]
          if (!org || (o.to === undefined && !o.cancel))
            throw new BhError(
              'Which organisation, and to which client?',
              { hint: 'bh warmup clients move <domain> --to <client> | --cancel' },
              2,
            )
          return out(
            await call(config, 'POST', '/warmup/clients/move', {
              org,
              to: o.cancel ? null : String(o.to),
            }),
          )
        }
        throw new BhError(
          `bh warmup clients ${arg} is not a command`,
          { hint: 'bh warmup clients [add|split|move]' },
          2,
        )
      }
      // Seeds in a browser (docs/decisions/seed-sso.md): the split, and where it stands.
      if (sub === 'browser') {
        if (!arg) return out(await call(config, 'GET', '/warmup/browser'))
        if (arg === 'split')
          return out(
            await call(config, 'POST', '/warmup/browser/split', {
              ...(o.share !== undefined ? { share: Number(o.share) } : {}),
              ...(o.redraw ? { redraw: true } : {}),
            }),
          )
        if (arg === 'outlook')
          return out(
            await call(
              config,
              'POST',
              '/warmup/browser/outlook',
              o.share !== undefined ? { share: Number(o.share) } : {},
            ),
          )
        if (arg === 'release') {
          const seed = pos[3]
          if (!seed)
            throw new BhError('Which seed?', { hint: 'bh warmup browser release <address>' }, 2)
          return out(await call(config, 'POST', '/warmup/browser/release', { seed }))
        }
        throw new BhError(
          `bh warmup browser ${arg} is not a command`,
          { hint: 'bh warmup browser [split|outlook|release]' },
          2,
        )
      }
      // The observer seeds, which only look: where the notes they took landed.
      if (sub === 'observers')
        return out(
          await call(
            config,
            'GET',
            `/warmup/observers${o.days !== undefined ? `?days=${encodeURIComponent(o.days)}` : ''}`,
          ),
        )
      // Sending seeds (docs/decisions/sending-seeds.md): seed organisations whose domain also sends
      // for projects while their seeds stay seeds.
      if (sub === 'sending-seeds') {
        if (!arg) return out(await call(config, 'GET', '/warmup/sending-seeds'))
        if (arg === 'enable' || arg === 'disable') {
          const domain = pos[3]
          if (!domain)
            throw new BhError(
              'Which seed organisation, by its domain?',
              { hint: `bh warmup sending-seeds ${arg} <domain>` },
              2,
            )
          return out(
            await call(
              config,
              'POST',
              arg === 'enable' ? '/warmup/sending-seeds' : '/warmup/sending-seeds/disable',
              arg === 'enable' && o.senders !== undefined
                ? { domain, senders: Number(o.senders) }
                : { domain },
            ),
          )
        }
        if (arg === 'assign' || arg === 'release') {
          const domain = pos[3]
          if (!domain || (arg === 'assign' && !o.project))
            throw new BhError(
              domain ? 'Which project?' : 'Which sending seed organisation, by its domain?',
              {
                hint:
                  arg === 'assign'
                    ? 'bh warmup sending-seeds assign <domain> --project <slug> [--redirect <url>]'
                    : 'bh warmup sending-seeds release <domain>',
              },
              2,
            )
          return out(
            await call(
              config,
              'POST',
              `/warmup/sending-seeds/${arg}`,
              arg === 'assign'
                ? { domain, project: o.project, ...(o.redirect ? { redirect: o.redirect } : {}) }
                : { domain },
            ),
          )
        }
        if (arg === 'give' || arg === 'take') {
          const usage =
            arg === 'give'
              ? 'bh warmup sending-seeds give <domain>... --org <slug> [--file <json|jsonl|->] [--dry-run]'
              : 'bh warmup sending-seeds take <domain>... [--file <json|jsonl|->] [--dry-run]'
          if (arg === 'give' && !o.org)
            throw new BhError('Which organisation, by its slug?', { hint: usage }, 2)
          // A row of `bh warmup sending-seeds` goes in as it came: its domain is all that is read.
          const domains = await namedIds(o.file, pos.slice(3), 'domain', usage, [
            'provider',
            'enabledAt',
            'enabledBy',
            'seeds',
            'sendersWanted',
            'mailboxes',
            'madeAt',
            'trouble',
            'organisation',
            'redirect',
            'redirectSetAt',
            'redirectTrouble',
          ])
          return out(
            await call(config, 'POST', `/warmup/sending-seeds/${arg}`, {
              domains,
              ...(arg === 'give' ? { organisation: o.org } : {}),
              dryRun: Boolean(o['dry-run']),
            }),
          )
        }
        throw new BhError(
          `bh warmup sending-seeds ${arg} is not a command`,
          {
            hint: 'bh warmup sending-seeds [enable|disable|give|take|assign|release] <domain>',
          },
          2,
        )
      }
      // A gentler ladder for new domains, tried on half of them beside the usual one.
      if (sub === 'ladder-trial') {
        if (!arg) return out(await call(config, 'GET', '/warmup/ladder-trials'))
        if (arg === 'start')
          return out(
            await call(
              config,
              'POST',
              '/warmup/ladder-trials',
              o['assign-days'] !== undefined ? { assignDays: Number(o['assign-days']) } : {},
            ),
          )
        if (arg === 'end')
          return out(
            await call(
              config,
              'POST',
              '/warmup/ladder-trials/end',
              o.reason ? { reason: o.reason } : {},
            ),
          )
        throw new BhError(
          `bh warmup ladder-trial ${arg} is not a command`,
          { hint: 'bh warmup ladder-trial [start|end]' },
          2,
        )
      }
      // A mailbox's day for leads behind Proofpoint and Mimecast, tried on half the mailboxes.
      if (sub === 'gateway-trial') {
        if (!arg) return out(await call(config, 'GET', '/sending/gateway-trials'))
        if (arg === 'start') return out(await call(config, 'POST', '/sending/gateway-trials', {}))
        if (arg === 'end')
          return out(
            await call(
              config,
              'POST',
              '/sending/gateway-trials/end',
              o.reason ? { reason: o.reason } : {},
            ),
          )
        throw new BhError(
          `bh warmup gateway-trial ${arg} is not a command`,
          { hint: 'bh warmup gateway-trial [start|end]' },
          2,
        )
      }
      // Warm-up is always on for every active mailbox, a metered organisation's too (2026-11-19).
      if (sub === 'on' || sub === 'off')
        throw new BhError(
          'Warm-up is always on for every active mailbox; it cannot be switched',
          {
            hint: 'bh warmup status shows each mailbox on the ladder; pause a mailbox with bh mailbox update <id> --status paused',
          },
          2,
        )
      break
    case 'telegram': {
      // A sender's own Telegram, linked in Unipile (docs/decisions/telegram.md).
      if (!sub) return out(await call(config, 'GET', `/projects/${p()}/telegram-accounts`))
      if (sub === 'connect') {
        if (!o.sender)
          throw new BhError('Whose Telegram?', { hint: '--sender <id>: bh senders' }, 2)
        const path = o.org
          ? `/orgs/${encodeURIComponent(o.org)}/telegram-accounts/connect`
          : `/projects/${p()}/telegram-accounts/connect`
        return out(await call(config, 'POST', path, { senderId: o.sender }))
      }
      if (sub === 'invite') {
        if (!o.sender)
          throw new BhError('Whose Telegram?', { hint: '--sender <id>: bh senders' }, 2)
        return out(
          await call(config, 'POST', `/projects/${p()}/invites`, {
            channel: 'telegram',
            senderId: o.sender,
          }),
        )
      }
      if (sub === 'set-aside') {
        if (!arg) throw new BhError('Which peer?', { hint: 'bh telegram peers <account-id>' }, 2)
        return out(
          await call(
            config,
            'POST',
            `/telegram-peers/${seg(arg)}/set-aside`,
            o.undo ? { undo: true } : {},
          ),
        )
      }
      if (sub === 'match' || sub === 'unmatch') {
        if (!arg) throw new BhError('Which peer?', { hint: 'bh telegram peers <account-id>' }, 2)
        if (!o.contact)
          throw new BhError(
            'Which contact?',
            { hint: '--contact <id>: bh lead show, bh contacts' },
            2,
          )
        return out(
          await call(config, 'POST', `/telegram-peers/${seg(arg)}/${seg(sub)}`, {
            contactId: o.contact,
          }),
        )
      }
      if (!arg) throw new BhError('Which account?', { hint: 'bh telegram lists their ids' }, 2)
      if (sub === 'peers') {
        if (o.refresh) await call(config, 'POST', `/telegram-accounts/${seg(arg)}/peers/read`, {})
        const q = new URLSearchParams({
          ...(o.search ? { search: String(o.search) } : {}),
          ...(o.unmatched ? { unmatched: 'true' } : {}),
          ...(o['set-aside'] ? { setAside: 'true' } : {}),
        })
        return out(await call(config, 'GET', `/telegram-accounts/${seg(arg)}/peers?${q}`))
      }
      if (sub === 'reconnect')
        return out(await call(config, 'POST', `/telegram-accounts/${seg(arg)}/reconnect`, {}))
      if (sub === 'update')
        return out(
          await call(config, 'PATCH', `/telegram-accounts/${seg(arg)}`, {
            ...(o['message-limit'] ? { dailyMessageLimit: Number(o['message-limit']) } : {}),
            ...(o['delay-min'] ? { delayMinSeconds: Number(o['delay-min']) } : {}),
            ...(o['delay-max'] ? { delayMaxSeconds: Number(o['delay-max']) } : {}),
            ...(o.status ? { status: o.status } : {}),
          }),
        )
      break
    }
    case 'linkedin': {
      const limits = {
        ...(o['invite-limit'] ? { dailyInviteLimit: Number(o['invite-limit']) } : {}),
        ...(o['message-limit'] ? { dailyMessageLimit: Number(o['message-limit']) } : {}),
      }
      if (!sub) return out(await call(config, 'GET', `/projects/${p()}/linkedin-accounts`))
      if (sub === 'cleanup') return out(await call(config, 'GET', '/linkedin/cleanup'))
      if (sub === 'available')
        return out(
          await call(
            config,
            'GET',
            `/linkedin/available${o.workspace ? `?${new URLSearchParams({ workspace: o.workspace })}` : ''}`,
          ),
        )
      if (sub === 'connect')
        return out(
          await call(config, 'POST', `/projects/${p()}/linkedin-accounts`, {
            unipileAccountId: arg,
            ...(o.sender ? { senderId: o.sender } : {}),
            ...limits,
            ...(o.workspace ? { workspace: o.workspace } : {}),
          }),
        )
      if (sub === 'invite')
        return out(
          await call(config, 'POST', `/projects/${p()}/invites`, {
            channel: 'linkedin',
            senderId: o.sender,
          }),
        )
      if (sub === 'pages')
        return out(await call(config, 'GET', `/linkedin-accounts/${seg(arg)}/pages`))
      if (sub === 'posts')
        return out(
          await call(
            config,
            'GET',
            `/projects/${p()}/linkedin-posts?${new URLSearchParams(o.status ? { status: o.status } : {})}`,
          ),
        )
      if (sub === 'post' && arg === 'cancel') {
        if (!pos[3])
          throw new BhError('Which post?', { hint: 'bh linkedin posts lists their ids' }, 2)
        return out(await call(config, 'POST', `/linkedin-posts/${seg(pos[3])}/cancel`, {}))
      }
      if (sub === 'post')
        return out(
          await call(config, 'POST', `/projects/${p()}/linkedin-posts`, {
            posts: await withImages(await readRows(need(o.file)), need(o.file)),
            dryRun: Boolean(o['dry-run']),
          }),
        )
      // Managed accounts (docs/decisions/linkedin-hub.md): made here on an agency sender, on an IP of
      // their own, signed in only through it.
      const account = () => {
        if (!arg) throw new BhError('Which account?', { hint: 'bh linkedin accounts <org>' }, 2)
        return `/linkedin-accounts/${seg(arg)}`
      }
      if (sub === 'accounts') {
        if (!arg)
          throw new BhError('Which organisation?', { hint: 'bh linkedin accounts belkins' }, 2)
        return out(await call(config, 'GET', `/orgs/${encodeURIComponent(arg)}/linkedin-accounts`))
      }
      if (sub === 'create') {
        if (!arg)
          throw new BhError(
            'Which organisation?',
            { hint: 'bh linkedin create belkins --sender <id>' },
            2,
          )
        if (!o.sender)
          throw new BhError('Whose account?', { hint: '--sender <id>: bh agency senders' }, 2)
        const signUp = o['sign-up']
          ? {
              signUp: {
                ...(o.first ? { firstName: o.first } : {}),
                ...(o.last ? { lastName: o.last } : {}),
                ...(o.email ? { email: o.email } : {}),
              },
            }
          : {}
        return out(
          await call(config, 'POST', `/orgs/${encodeURIComponent(arg)}/linkedin-accounts/managed`, {
            senderId: o.sender,
            ...(o.country ? { country: o.country } : {}),
            ...(o.owner ? { ownerId: o.owner } : {}),
            ...(o['invite-limit'] ? { dailyInviteLimit: Number(o['invite-limit']) } : {}),
            ...signUp,
          }),
        )
      }
      if (sub === 'show') return out(await call(config, 'GET', account()))
      if (sub === 'history') return out(await call(config, 'GET', `${account()}/events`))
      if (sub === 'requests') {
        if (o.day && !/^\d{4}-\d{2}-\d{2}$/.test(o.day))
          throw new BhError('--day is a UTC date', { hint: '--day 2026-11-17' }, 2)
        return out(
          await call(config, 'GET', `${account()}/requests${o.day ? `?day=${o.day}` : ''}`),
        )
      }
      if (sub === 'login') {
        const path = account()
        const [password, totpSecret] = await readSecrets([
          'LinkedIn password (empty keeps the stored one): ',
          ...(o.totp ? ['Authenticator key (the one under "Can\'t scan the QR code"): '] : []),
        ])
        return out(
          await call(config, 'PUT', `${path}/credentials`, {
            ...(o.username ? { username: o.username } : {}),
            ...(password ? { password } : {}),
            ...(totpSecret ? { totpSecret } : {}),
          }),
        )
      }
      if (sub === 'sign-in')
        return out(
          await call(config, 'POST', `${account()}/sign-in`, o.browser ? { using: 'browser' } : {}),
        )
      if (sub === 'checkpoint')
        return out(
          await call(config, 'POST', `${account()}/checkpoint`, {
            code: o.code ? String(o.code) : '',
          }),
        )
      if (sub === 'code') return out(await call(config, 'GET', `${account()}/code`))
      if (sub === 'password') return out(await call(config, 'GET', `${account()}/password`))
      if (sub === 'start')
        return out(
          await call(
            config,
            o.undo ? 'DELETE' : 'PUT',
            `${account()}/started`,
            o.undo ? undefined : {},
          ),
        )
      if (sub === 'welcome-done')
        return out(
          await call(
            config,
            o.undo ? 'DELETE' : 'PUT',
            `${account()}/welcome-done`,
            o.undo ? undefined : {},
          ),
        )
      if (sub === 'created' || sub === 'verified') {
        const path = `${account()}/${sub}`
        if (o.undo) return out(await call(config, 'DELETE', path))
        return out(
          await call(config, 'PUT', path, o.owner ? { ownerId: orNone(String(o.owner)) } : {}),
        )
      }
      if (sub === 'warmup') {
        const likes = o['likes-a-day']
        const comments = o['comments-a-day']
        const topics = o.topics
        const start = o.start
        const resume = o.invites
        if (start !== undefined && start !== 'now' && start !== 'default')
          throw new BhError(
            '--start is now or default',
            { hint: `bh linkedin warmup ${arg ?? '<id>'} --start now|default` },
            2,
          )
        if (resume !== undefined && resume !== 'resume' && resume !== 'now')
          throw new BhError(
            '--invites is now or resume',
            { hint: `bh linkedin warmup ${arg ?? '<id>'} --invites now|resume` },
            2,
          )
        const askInvites = async () => {
          if (resume === 'now') await call(config, 'POST', `${account()}/warm-invite`)
          if (resume === 'resume') await call(config, 'DELETE', `${account()}/warm-invites-pause`)
        }
        // Its network invitations' settings: a number, or default to drop a person's value.
        const inviteFlags = [
          ['aDay', 'invites-a-day', o['invites-a-day']],
          ['weekend', 'invites-weekend', o['invites-weekend']],
          ['weeks', 'invite-weeks', o['invite-weeks']],
          ['aWeek', 'invites-a-week', o['invites-a-week']],
          ['withdrawDays', 'invite-withdraw-days', o['invite-withdraw-days']],
          ['pauseBelow', 'invite-pause-below', o['invite-pause-below']],
        ] as const
        const invites: Record<string, number | null> = {}
        for (const [key, flag, v] of inviteFlags) {
          if (v === undefined) continue
          if (String(v) === 'default') invites[key] = null
          else if (/^\d+$/.test(String(v))) invites[key] = Number(v)
          else
            throw new BhError(
              `--${flag} is a whole number or default`,
              { hint: `bh linkedin warmup ${arg ?? '<id>'} --${flag} <n|default>` },
              2,
            )
        }
        const settings = Object.keys(invites).length > 0
        if (likes === undefined && comments === undefined && topics === undefined && !settings) {
          if (start === undefined && resume === undefined)
            return out(((await call(config, 'GET', account())) as { warmup: unknown }).warmup)
          if (start !== undefined)
            await call(config, start === 'now' ? 'PUT' : 'DELETE', `${account()}/warmup-start`)
          await askInvites()
          return out(((await call(config, 'GET', account())) as { warmup: unknown }).warmup)
        }
        if (start !== undefined)
          await call(config, start === 'now' ? 'PUT' : 'DELETE', `${account()}/warmup-start`)
        await askInvites()
        return out(
          await call(config, 'PUT', `${account()}/warmup`, {
            ...(settings ? { invites } : {}),
            ...(likes !== undefined
              ? {
                  likesADay: String(likes) === 'default' ? null : Number(likes),
                }
              : {}),
            ...(comments !== undefined ? { commentsADay: Number(comments) } : {}),
            ...(topics !== undefined
              ? {
                  topics: String(topics)
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean),
                }
              : {}),
          }),
        )
      }
      if (sub === 'through') {
        const to = (work: 'outreach' | 'warmup', value: unknown) => {
          if (value === undefined) return {}
          if (value !== 'unipile' && value !== 'browser')
            throw new BhError(
              `--${work} is unipile or browser`,
              { hint: `bh linkedin through ${arg ?? '<id>'} --${work} unipile|browser` },
              2,
            )
          return { [work]: value }
        }
        const set = { ...to('outreach', o.outreach), ...to('warmup', o.warmup) }
        if (Object.keys(set).length === 0)
          return out(((await call(config, 'GET', account())) as { through: unknown }).through)
        return out(
          ((await call(config, 'PUT', `${account()}/through`, set)) as { through: unknown })
            .through,
        )
      }
      if (sub === 'feed') return out(await call(config, 'GET', `${account()}/feed`))
      if (sub === 'comment') {
        if (!o.post)
          throw new BhError('Under which post?', { hint: `bh linkedin feed ${arg} lists them` }, 2)
        if (!o.text) throw new BhError('What does it say?', { hint: '--text "<comment>"' }, 2)
        return out(
          await call(config, 'POST', `${account()}/comments`, {
            postId: String(o.post),
            text: String(o.text),
            ...(o.url ? { url: String(o.url) } : {}),
            ...(o.author ? { author: String(o.author) } : {}),
          }),
        )
      }
      if (sub === 'chats') return out(await call(config, 'GET', `${account()}/chats`))
      if (sub === 'answer') {
        if (!o.chat)
          throw new BhError('In which chat?', { hint: `bh linkedin chats ${arg} lists them` }, 2)
        if (!o.text) throw new BhError('What does it say?', { hint: '--text "<answer>"' }, 2)
        return out(
          await call(config, 'POST', `${account()}/chat-answers`, {
            chatId: String(o.chat),
            text: String(o.text),
          }),
        )
      }
      if (sub === 'profile') {
        const path = `${account()}/profile`
        const act = pos[3]
        if (act === 'done')
          return out(
            await call(config, o.undo ? 'DELETE' : 'PUT', `${path}/done`, o.undo ? undefined : {}),
          )
        if (act === 'skip')
          return out(
            await call(
              config,
              o.undo ? 'DELETE' : 'PUT',
              `${path}/skipped`,
              o.undo ? undefined : {},
            ),
          )
        if (act === 'fill') {
          // Typed into LinkedIn's forms (clicks, the default) or sent as their Saves (calls).
          const by = o.by === undefined ? undefined : String(o.by)
          if (by !== undefined && by !== 'clicks' && by !== 'calls')
            throw new BhError(
              'By clicks or by calls?',
              { hint: `bh linkedin profile ${arg} fill --by clicks|calls` },
              2,
            )
          if (o['dry-run'] && by !== 'calls')
            throw new BhError(
              'A dry run is of the calls',
              { hint: `bh linkedin profile ${arg} fill --by calls --dry-run` },
              2,
            )
          return out(
            await call(config, 'POST', `${account()}/browser/fill`, {
              form: 'profile',
              ...(by ? { by } : {}),
              ...(o['dry-run'] ? { dryRun: true } : {}),
            }),
          )
        }
        if (act === 'suggest')
          return out(
            await call(
              config,
              'POST',
              `${path}/suggest`,
              o.facts !== undefined ? { facts: String(o.facts) } : {},
            ),
          )
        if (act !== undefined)
          throw new BhError(
            `bh linkedin profile has no ${act}`,
            { hint: `bh linkedin profile ${arg} [suggest|fill|done]` },
            2,
          )
        const file = typeof o.file === 'string' ? await readInput(o.file) : {}
        if (Array.isArray(file) || typeof file !== 'object' || file === null)
          throw new BhError(
            '--file holds one object',
            { hint: '{"headline","industry","about","skills","jobDescription","facts"}' },
            2,
          )
        const words: Record<string, unknown> = {
          ...file,
          ...(o.headline !== undefined ? { headline: String(o.headline) } : {}),
          ...(o.industry !== undefined ? { industry: String(o.industry) } : {}),
          ...(o.about !== undefined ? { about: String(o.about) } : {}),
          ...(o.facts !== undefined ? { facts: String(o.facts) } : {}),
          ...(o['job-description'] !== undefined
            ? { jobDescription: String(o['job-description']) }
            : {}),
          ...(o.skills !== undefined
            ? {
                skills: String(o.skills)
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean),
              }
            : {}),
        }
        if (Object.keys(words).length === 0) return out(await call(config, 'GET', path))
        return out(await call(config, 'PUT', path, words))
      }
      if (sub === 'profile-posts') {
        const path = `${account()}/profile-posts`
        const to = pos[3]
        if (to !== 'on' && to !== 'off')
          throw new BhError('On or off?', { hint: `bh linkedin profile-posts ${arg} on|off` }, 2)
        return out(
          await call(config, to === 'on' ? 'PUT' : 'DELETE', path, to === 'on' ? {} : undefined),
        )
      }
      if (sub === 'open') {
        account()
        return out(await linkedinOpen(config, arg!, o.chrome ? String(o.chrome) : undefined))
      }
      if (sub === 'browser')
        return out(
          o.close
            ? await call(config, 'DELETE', `${account()}/browser`)
            : await call(config, 'POST', `${account()}/browser`, {}),
        )
      // Calls from inside the page (docs/decisions/linkedin-hub.md): LinkedIn's own API, called from
      // the account's LinkedIn page in its remote browser; reads only, an organisation admin's.
      if (sub === 'call') {
        const path = pos[3]
        if (!path)
          throw new BhError(
            'Which path of LinkedIn’s API?',
            { hint: `bh linkedin call ${arg ?? '<id>'} /voyager/api/me [--goto /feed/]` },
            2,
          )
        return out(
          await call(config, 'POST', `${account()}/browser/call`, {
            path,
            ...(o.goto ? { goto: String(o.goto) } : {}),
          }),
        )
      }
      if (sub === 'look') {
        const looked = (await call(config, 'POST', `${account()}/browser/look`, {
          ...(o.page ? { page: String(o.page) } : {}),
          ...(o.press?.length ? { press: o.press.map(String) } : {}),
          ...(o['type-into'] || o.type
            ? {
                type: {
                  into: String(o['type-into'] ?? ''),
                  text: String(o.type ?? ''),
                },
              }
            : {}),
        })) as { aria: string; html: string } & Record<string, unknown>
        if (!o.out) return out(looked)
        await mkdir(o.out, { recursive: true })
        await writeFile(join(o.out, 'look.aria.yaml'), looked.aria)
        await writeFile(join(o.out, 'look.html'), looked.html)
        const { aria, html, ...rest } = looked
        return out({
          ...rest,
          aria: `${aria.length} characters`,
          html: `${html.length} characters`,
        })
      }
      if (sub === 'calls') {
        if (!o.page)
          throw new BhError(
            'Which LinkedIn page?',
            { hint: `bh linkedin calls ${arg ?? '<id>'} --page /messaging/` },
            2,
          )
        return out(
          await call(config, 'POST', `${account()}/browser/heard`, { page: String(o.page) }),
        )
      }
      if (sub === 'fill') {
        const form = FILL_FORMS.get(String(o.form))
        if (!form)
          throw new BhError(
            'Which form?',
            {
              hint: `bh linkedin fill ${arg ?? '<id>'} --form ${[...FILL_FORMS.keys()].join('|')}`,
            },
            2,
          )
        return out(await call(config, 'POST', `${account()}/browser/fill`, { form }))
      }
      if (sub === 'email-code')
        return out(await call(config, 'POST', `${account()}/browser/email-code`, {}))
      if (sub === 'id-check')
        return out(await call(config, 'POST', `${account()}/browser/verify`, {}))
      if (sub === 'email-link')
        return out(await call(config, 'POST', `${account()}/browser/email-link`, {}))
      if (sub === 'password-change')
        return out(await call(config, 'POST', `${account()}/browser/password`, {}))
      if (sub === 'devices')
        return out(await call(config, 'POST', `${account()}/browser/devices`, {}))
      if (sub === 'two-step')
        return out(await call(config, 'POST', `${account()}/browser/two-step`, {}))
      if (sub === 'phone-signed-out')
        return out(await call(config, 'PUT', `${account()}/phone-signed-out`, {}))
      if (sub === 'phone') {
        if (o['stop-renewal'])
          return out(await call(config, 'POST', `${account()}/phone/stop-renewal`, {}))
        if (!o.rent)
          throw new BhError(
            'Rent a number, or stop it renewing?',
            {
              hint: `bh linkedin phone ${arg ?? '<id>'} --rent: a US mobile number at TextVerified, renewing monthly; --stop-renewal: it ends with its paid month (bh linkedin show prints the one it has)`,
            },
            2,
          )
        return out(await call(config, 'POST', `${account()}/phone`, {}))
      }
      if (sub === 'phone-number' || sub === 'phone-code')
        return out(await call(config, 'POST', `${account()}/browser/${sub}`, {}))
      if (sub === 'texted-code') return out(await call(config, 'GET', `${account()}/texted-code`))
      if (sub === 'mail') {
        const query = new URLSearchParams()
        if (o.since) query.set('since', String(o.since))
        if (o.limit) query.set('limit', String(o.limit))
        if (o.whole) query.set('whole', 'true')
        return out(await call(config, 'GET', `${account()}/mail?${query}`))
      }
      if (sub === 'mailbox') {
        if (!o.workplace)
          throw new BhError(
            'Which mailbox?',
            {
              hint: 'bh linkedin mailbox <id> --workplace: the codes come from its person’s workplace mailbox',
            },
            2,
          )
        return out(
          await call(config, 'PUT', `${account()}/mailbox`, {
            workplace: true,
          }),
        )
      }
      if (sub === 'owner') {
        const who = pos[3]
        if (!who)
          throw new BhError('Given to whom?', { hint: 'bh linkedin owner <id> <user id|none>' }, 2)
        return out(
          await call(config, 'PUT', `${account()}/owner`, {
            ownerId: orNone(who),
          }),
        )
      }
      if (sub === 'archive')
        return out(await call(config, 'POST', `${account()}/archive${o.undo ? '/undo' : ''}`, {}))
      if (sub === 'verifier') {
        // The people who verify the accounts given to them: bh linkedin verifier <verb> <org> …
        const [verb, org, who] = [arg, pos[3], pos[4]]
        if (verb === 'give') {
          const id = pos[3]
          if (!id || !o.email)
            throw new BhError(
              'Which account, to whom?',
              {
                hint: 'bh linkedin verifier give <account id> --email <their own address> [--name <n>]',
              },
              2,
            )
          return out(
            await call(config, 'POST', `/linkedin-accounts/${seg(id)}/verifier`, {
              email: o.email,
              ...(o.name ? { name: o.name } : {}),
            }),
          )
        }
        if (verb === 'link') {
          const id = pos[3]
          if (!id || Boolean(o.email) === Boolean(o.verifier))
            throw new BhError(
              'Which account, for whom?',
              {
                hint: 'bh linkedin verifier link <account id> --email <their own address> | --verifier <user id> [--unlock]',
              },
              2,
            )
          return out(
            await call(config, 'POST', `/linkedin-accounts/${seg(id)}/verify-link`, {
              ...(o.email ? { email: o.email } : { verifierId: o.verifier }),
              ...(o.unlock ? { unlock: true } : {}),
            }),
          )
        }
        if (!org)
          throw new BhError('Which organisation?', { hint: 'bh linkedin verifier list belkins' }, 2)
        const base = `/orgs/${encodeURIComponent(org)}/linkedin-members`
        if (verb === 'list') return out(await call(config, 'GET', base))
        if (verb === 'invite') {
          if (!o.email || !o.name)
            throw new BhError(
              'Who?',
              { hint: 'bh linkedin verifier invite <org> --email <their own address> --name <n>' },
              2,
            )
          return out(await call(config, 'POST', base, { email: o.email, name: o.name }))
        }
        if (!who)
          throw new BhError('Which verifier?', { hint: `bh linkedin verifier list ${org}` }, 2)
        if (verb === 'resend') return out(await call(config, 'POST', `${base}/${who}/invite`, {}))
        if (verb === 'disable' || verb === 'enable')
          return out(
            await call(config, 'PATCH', `${base}/${who}`, {
              disabled: verb === 'disable',
            }),
          )
        throw new BhError(
          `No such verb: ${verb ?? ''}`,
          { hint: 'bh linkedin verifier list|invite|give|link|resend|disable|enable' },
          2,
        )
      }
      if (sub === 'update') {
        if (o.sender) {
          // A move to another sender of the project goes alone: it is refused once leads are on it.
          if (
            Object.keys(limits).length ||
            o.status ||
            o.reason ||
            o.ramp ||
            o['delay-min'] ||
            o['delay-max'] ||
            o['withdraw-after'] !== undefined
          )
            throw new BhError(
              '--sender goes alone',
              { hint: 'bh linkedin update <id> --sender <id>, then the other changes' },
              2,
            )
          return out(
            await call(config, 'PUT', `/linkedin-accounts/${seg(arg)}/sender`, {
              senderId: o.sender,
            }),
          )
        }
        return out(
          await call(config, 'PATCH', `/linkedin-accounts/${seg(arg)}`, {
            ...limits,
            ...(o['delay-min'] ? { delayMinSeconds: Number(o['delay-min']) } : {}),
            ...(o['delay-max'] ? { delayMaxSeconds: Number(o['delay-max']) } : {}),
            ...(o.status ? { status: o.status } : {}),
            ...(o.reason ? { reason: o.reason } : {}),
            ...yesNo('ramp', o.ramp),
            ...(o['withdraw-after'] !== undefined
              ? { withdrawAfterDays: withdrawAfter(o['withdraw-after']) }
              : {}),
          }),
        )
      }
      if (sub === 'settle-archived') {
        if (!arg) throw new BhError('Which LinkedIn account?', { hint: 'bh linkedin' }, 2)
        return out(
          await call(config, 'POST', `/linkedin-accounts/${seg(arg)}/archived-leads`, {
            dryRun: Boolean(o['dry-run']),
          }),
        )
      }
      if (sub === 'withdrawals') {
        const q = o.days !== undefined ? `?${new URLSearchParams({ days: String(o.days) })}` : ''
        if (arg)
          return out(await call(config, 'GET', `/linkedin-accounts/${seg(arg)}/withdrawals${q}`))
        const accounts = (await call(config, 'GET', `/projects/${p()}/linkedin-accounts`)) as {
          id: string
          status: string
        }[]
        const each = []
        for (const a of accounts.filter((a) => a.status !== 'archived'))
          each.push(await call(config, 'GET', `/linkedin-accounts/${seg(a.id)}/withdrawals${q}`))
        return out(each)
      }
      break
    }
    case 'proxy':
    case 'proxies': {
      // The pool of static ISP IPs managed LinkedIn accounts sign in from: the platform admin's.
      if (cmd === 'proxies' || !sub || sub === 'list')
        return out(await call(config, 'GET', '/linkedin-proxies'))
      if (sub === 'add') {
        // Each named as read below, so the options table sees them too.
        const given = {
          country: o.country,
          host: o.host,
          port: o.port,
          username: o.username,
          provider: o.provider,
        }
        for (const [flag, value] of Object.entries(given))
          if (!value)
            throw new BhError(
              `--${flag} is missing`,
              {
                hint: 'bh proxy add --country US --host <h> --port <n> --username <u> --provider <name>',
              },
              2,
            )
        const [password] = await readSecrets(['Proxy password: '])
        if (!password) throw new BhError('No password given', {}, 2)
        return out(
          await call(config, 'POST', '/linkedin-proxies', {
            country: o.country,
            host: o.host,
            port: Number(o.port),
            username: o.username,
            password,
            provider: o.provider,
            ...(o['paid-until'] ? { paidUntil: orNone(String(o['paid-until'])) } : {}),
            ...(o['usd-month'] ? { usdMonth: Number(o['usd-month']) } : {}),
          }),
        )
      }
      if (!arg) throw new BhError('Which proxy?', { hint: 'bh proxy list' }, 2)
      if (sub === 'update') {
        const login = o.username ? await readSecrets(['Proxy password: ']) : []
        return out(
          await call(config, 'PATCH', `/linkedin-proxies/${seg(arg)}`, {
            ...(o['paid-until'] ? { paidUntil: orNone(String(o['paid-until'])) } : {}),
            ...(o['usd-month'] ? { usdMonth: Number(o['usd-month']) } : {}),
            ...(o.username ? { username: o.username, password: login[0] } : {}),
          }),
        )
      }
      if (sub === 'check' || sub === 'retire' || sub === 'unretire')
        return out(await call(config, 'POST', `/linkedin-proxies/${seg(arg)}/${seg(sub)}`, {}))
      break
    }
    case 'oauth-client':
      if (sub === 'add')
        return out(
          await call(config, 'POST', '/saas/oauth-clients', {
            name: o.name,
            redirectUris: o.redirect ? list(String(o.redirect)) : [],
            ...(o.auth ? { authMethod: `client_secret_${String(o.auth)}` } : {}),
          }),
        )
      if (sub === 'list') return out(await call(config, 'GET', '/saas/oauth-clients'))
      if (sub === 'remove') {
        if (!arg) throw new BhError('Which client?', { hint: 'bh oauth-client list' }, 2)
        return out(await call(config, 'DELETE', `/saas/oauth-clients/${encodeURIComponent(arg)}`))
      }
      break
    case 'token':
      if (sub === 'create')
        return out(
          await call(config, 'POST', '/tokens', {
            name: o.name,
            ...(o.kind ? { kind: o.kind } : {}),
            ...(o.for ? { forEmail: o.for } : {}),
          }),
        )
      if (sub === 'list') return out(await call(config, 'GET', '/tokens'))
      if (sub === 'revoke') return out(await call(config, 'DELETE', `/tokens/${seg(arg)}`))
      if (sub === 'unrevoke')
        return out(await call(config, 'POST', `/tokens/${seg(arg)}/unrevoke`, {}))
      break
    case 'user':
      if (sub === 'add')
        return out(
          await call(config, 'POST', '/users', {
            email: o.email,
            name: o.name,
            isAdmin: Boolean(o.admin),
          }),
        )
      if (sub === 'set')
        return out(
          await call(config, 'PATCH', `/users/${seg(arg)}`, {
            ...(o.email ? { email: o.email } : {}),
            ...(o.name ? { name: o.name } : {}),
            ...(o.admin ? { isAdmin: true } : {}),
            ...(o['no-admin'] ? { isAdmin: false } : {}),
            ...(o.delivery ? { delivery: true } : {}),
            ...(o['no-delivery'] ? { delivery: false } : {}),
          }),
        )
      if (sub === 'disable' || sub === 'enable')
        return out(
          await call(config, 'PATCH', `/users/${seg(arg)}`, {
            disabled: sub === 'disable',
          }),
        )
      break
    case 'users':
      return out(await call(config, 'GET', '/users'))
    case 'platform':
      return out(await call(config, 'GET', '/platform'))
    case 'admins':
      return out(await call(config, 'GET', '/admins'))
    case 'admin': {
      if (sub === 'add') {
        if (!arg) throw new BhError('Whom?', { hint: 'bh admin add <email> [--name <n>]' }, 2)
        return out(
          await call(config, 'POST', '/admins', {
            email: arg,
            ...(o.name ? { name: o.name } : {}),
          }),
        )
      }
      if (sub === 'remove') {
        if (!arg) throw new BhError('Whom?', { hint: 'bh admin remove <user-id|email>' }, 2)
        let id = arg
        if (arg.includes('@')) {
          const admins = (await call(config, 'GET', '/admins')) as {
            id: string
            email: string
          }[]
          const found = admins.find((a) => a.email === arg.toLowerCase())
          if (!found) throw new BhError(`${arg} is not a platform admin`, { hint: 'bh admins' }, 2)
          id = found.id
        }
        return out(await call(config, 'DELETE', `/admins/${seg(id)}`))
      }
      break
    }
    case 'system-mail': {
      if (sub === 'domains') return out(await call(config, 'GET', '/system-mail/domains'))
      if (sub === 'domain') {
        const name = pos[3]
        if (!name)
          throw new BhError('Which domain?', { hint: 'bh system-mail domain add <name>' }, 2)
        if (arg === 'add')
          return out(
            await call(config, 'POST', '/system-mail/domains', {
              domain: name,
            }),
          )
        if (arg === 'verify')
          return out(
            await call(
              config,
              'POST',
              `/system-mail/domains/${encodeURIComponent(name)}/verify`,
              {},
            ),
          )
      }
      if (sub === 'send') {
        if (!o['body-file'])
          throw new BhError('Where is the body?', { hint: '--body-file <path>, or - for stdin' }, 2)
        return out(
          await call(config, 'POST', '/system-mail/send', {
            from: o.from,
            to: o.to ? list(o.to) : [],
            subject: o.subject,
            text: await readText(o['body-file']),
            ...(o['html-file'] ? { html: await readText(o['html-file']) } : {}),
            ...(o['reply-to'] ? { replyTo: o['reply-to'] } : {}),
            ...(o.project ? { project: o.project } : {}),
          }),
        )
      }
      break
    }
    case 'slack':
      if (sub === 'connect') {
        if (o.team && !current)
          throw new BhError(
            'Which project?',
            {
              hint: "--team picks the workspace of a project's page: bh slack connect --project <slug> --team <workspace>",
            },
            2,
          )
        return out(
          current
            ? await call(
                config,
                'POST',
                `/projects/${p()}/slack/connect`,
                o.team ? { team: o.team } : {},
              )
            : await call(config, 'POST', '/slack/connect', {}),
        )
      }
      if (sub === 'client-channel' && arg === 'create')
        return out(
          await call(config, 'POST', `/projects/${p()}/slack/client-channel/create`, {
            ...(o.name ? { name: o.name } : {}),
            ...(o.invite ? { invite: list(o.invite) } : {}),
          }),
        )
      if (sub === 'client-channel' && arg === 'briefs-only') {
        const to = pos[3]
        if (to !== 'on' && to !== 'off')
          throw new BhError(
            'On or off?',
            {
              hint: 'bh slack client-channel briefs-only <on|off> --project <slug>',
            },
            2,
          )
        return out(
          await call(config, 'POST', `/projects/${p()}/slack/client-channel/briefs-only`, {
            on: to === 'on',
          }),
        )
      }
      if (sub === 'channel' && o.client)
        return out(
          await call(config, 'POST', `/projects/${p()}/slack/client-channel`, {
            channel: arg === 'none' ? null : arg,
            ...(o.team ? { team: o.team } : {}),
          }),
        )
      if (sub === 'channel')
        return out(
          await call(config, 'POST', `/projects/${p()}/slack`, {
            channel: arg === 'none' ? null : arg,
            ...(o.team ? { team: o.team } : {}),
          }),
        )
      if (sub === 'disconnect')
        return out(await call(config, 'POST', '/slack/disconnect', o.team ? { team: o.team } : {}))
      // The caller's own Slack account, which their tasks and nudges reach (the web app's Me page).
      if (sub === 'link') return out(await call(config, 'POST', '/me/slack/connect', {}))
      if (sub === 'unlink') return out(await call(config, 'DELETE', '/me/slack'))
      // The post named: refused when left out, as any missing id is.
      const pointed = (value: string | undefined) => {
        if (!value?.trim()) throw new MissingArgument()
        return value
      }
      if (sub === 'delete')
        return out(await call(config, 'POST', '/slack/post/delete', { message: pointed(arg) }))
      if (sub === 'edit') {
        if (o['body-file'] === '-' && o['blocks-file'] === '-')
          throw new BhError(
            'Only one of --body-file and --blocks-file can read stdin',
            { hint: 'Write one of them to a file and pass its path' },
            2,
          )
        const blocks = o['blocks-file'] ? await readBlocks(o['blocks-file']) : undefined
        return out(
          await call(config, 'POST', '/slack/post/edit', {
            message: pointed(arg),
            text: o['body-file'] ? await readText(o['body-file']) : need(o.body),
            ...(blocks ? { blocks } : {}),
            ...(o.mention ? { mention: list(o.mention) } : {}),
          }),
        )
      }
      if (sub === 'post') {
        if (o['body-file'] === '-' && o['blocks-file'] === '-')
          throw new BhError(
            'Only one of --body-file and --blocks-file can read stdin',
            { hint: 'Write one of them to a file and pass its path' },
            2,
          )
        const text = o['body-file'] ? await readText(o['body-file']) : need(o.body)
        const blocks = o['blocks-file'] ? await readBlocks(o['blocks-file']) : undefined
        const message = {
          text,
          ...(blocks ? { blocks } : {}),
          ...(o.to ? { to: o.to } : {}),
          ...(o.thread ? { thread: o.thread } : {}),
          ...(o.mention ? { mention: list(o.mention) } : {}),
          ...(o.team ? { team: o.team } : {}),
        }
        // With no --to or --thread it is the project's channel. A channel named with --to still goes
        // under the current project when there is one: it is looked for in the workspace of the
        // project's channel, not only ours (#1358). A person or a thread needs no project.
        const channelTo =
          !!o.to && !(o.to.includes('@') && !o.to.trim().startsWith('#')) && !o.thread
        const underProject =
          o.project || (!o.to && !o.thread) || (channelTo && current && !current.several)
        return out(
          underProject
            ? await call(config, 'POST', `/projects/${p()}/slack/post`, message)
            : await call(config, 'POST', '/slack/post', message),
        )
      }
      return out(await call(config, 'GET', '/slack'))
  }
  throw new BhError(`Unknown command: ${pos.join(' ')}`, { hint: 'bh --help' }, 2)
}

// A reader that stops early (`| head`, PowerShell's `Select-Object -First`) closes the pipe under
// the answer: what it did not read was not wanted, so bh ends quietly rather than throw EPIPE with
// a stack trace and exit 255 (#1280). Any other failure to write stays the error it is.
let readerGone = false
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error
  readerGone = true
})

// Read beside the command, not before it: at most two seconds, a few times a day (freshness.ts).
// A training run reaches no network at all.
const freshness = isTraining((await loadConfig()).api) ? null : checkFreshness().catch(() => null)
try {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    throw error instanceof MissingArgument ? missingArgument(process.argv.slice(2)) : error
  })
} catch (error) {
  if (error instanceof BhError) {
    process.stderr.write(
      `${JSON.stringify({ request: error.message, ...(error.payload as object) }, null, 2)}\n`,
    )
    process.exitCode = error.exitCode
  } else {
    process.stderr.write(
      `${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`,
    )
    process.exitCode = 1
  }
}

// A flag or a command bh does not know (exit 2) is most often one a newer bh has: a hint or a skill
// from a newer plugin named it (#1202). Whether this bh is behind is asked then, not hours later.
const stale =
  (await freshness) ??
  (process.exitCode === 2 ? await checkFreshness({ always: true }).catch(() => null) : null)
if (stale) process.stderr.write(stale)

// Every answer is written out before bh ends, however slowly the pipe reads it: a pipe's writes are
// asynchronous on macOS, and an answer must never reach a parser cut short (belkins-home-plugin#75).
// bh never calls process.exit; this also makes a failed write end non-zero instead of silently.
await new Promise<void>((resolve) =>
  process.stdout.write('', (error) => {
    // A write's callback hears of a closed pipe before the stream's 'error' does: asked a turn later.
    setImmediate(() => {
      if (error && !readerGone) process.exitCode ||= 1
      resolve()
    })
  }),
)

/** `--signature-html-file`: the file's HTML, or null to clear it when the file is empty. */
async function signatureHtml(file: string | undefined) {
  if (!file) return {}
  const html = (await readText(file)).trim()
  return { signatureHtml: html || null }
}

/**
 * A page showing a signature as the lead will see it: the HTML, and the text beneath. A function
 * declaration: main runs at the top level above, before a `const` here would be initialised.
 */
function signaturePage(s: { name: string; text: string | null; rendered: string | null }) {
  const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!doctype html><meta charset="utf-8"><title>${escape(s.name)}</title>
<body style="font-family: Arial, sans-serif; font-size: 14px; max-width: 720px; margin: 32px auto">
<p>Hi Mia,</p><p>The message goes here.</p><br>
${s.rendered ?? '<p><i>No HTML signature: this sender signs in text only.</i></p>'}
<hr style="margin: 32px 0"><pre style="white-space: pre-wrap">${escape(s.text ?? '(no text signature)')}</pre>
</body>
`
}

/** `--daily-limit`, `--delay-min`, `--delay-max`, `--warmed` / `--not-warmed` as a mailbox's limits. */
function mailboxLimits(o: Record<string, unknown>) {
  return {
    ...(o['daily-limit'] ? { dailyLimit: Number(o['daily-limit']) } : {}),
    ...(o['delay-min'] ? { delayMinSeconds: Number(o['delay-min']) } : {}),
    ...(o['delay-max'] ? { delayMaxSeconds: Number(o['delay-max']) } : {}),
    ...(o.warmed ? { warmed: true } : o['not-warmed'] ? { warmed: false } : {}),
  }
}

/**
 * Password mailboxes, one at a time: each is logged in to before it is stored, and one refused
 * must not stop the rest. A refusal names the address only — never the password it came with.
 */
async function addPasswordMailboxes(
  config: BhConfig,
  path: string,
  file: string,
  extra: Record<string, unknown>,
) {
  const rows = (await readRows(file)) as Record<string, unknown>[]
  const added: unknown[] = []
  const refused: unknown[] = []
  for (const [row, one] of rows.entries()) {
    try {
      added.push(await call(config, 'POST', path, { ...one, ...extra }))
    } catch (error) {
      if (!(error instanceof BhError)) throw error
      refused.push({
        row,
        address: one.address,
        error: error.message,
        detail: error.payload,
      })
    }
  }
  out({ added, refused })
  if (refused.length) {
    process.stderr.write(`refused: ${refused.length} of ${rows.length}, see "refused"\n`)
    process.exitCode = 1
  }
}

/** A company's details from `--legal-name` and the rest, as Google and Pax8 are told them. */
function companyDetailsOf(values: Record<string, unknown>) {
  const o = values as Record<string, string | undefined>
  return {
    legalName: o['legal-name'],
    website: o.website,
    phone: o.phone,
    address: {
      lines: (o.address ?? '')
        .split(';')
        .map((line) => line.trim())
        .filter(Boolean),
      city: o.city,
      ...(o.region ? { region: o.region } : {}),
      ...(o['postal-code']?.trim() ? { postalCode: o['postal-code'] } : {}),
      country: o.country,
    },
    contact: {
      firstName: o.first,
      lastName: o.last,
      ...(o.email ? { email: o.email } : {}),
      ...(o['contact-phone'] ? { phone: o['contact-phone'] } : {}),
    },
  }
}
