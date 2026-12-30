import {
  conflict,
  created,
  type Ctx,
  id,
  invalid,
  need,
  notFound,
  nowIso,
  num,
  ownRow,
  projectOf,
  Refusal,
  type Route,
  str,
} from './training-http.ts'
import type { Domain, Mailbox, MailboxOrder, Sender } from './training-state.ts'

// Sending: senders and their signatures, the registrar's lookalike domains, mailbox orders and the
// mailboxes they make, the booking calendar and the LinkedIn account (apps/engine/src/modules/
// {senders,provisioning,mailboxes,calendars,linkedin}). Infrastructure is the scenario's: the
// registrar quotes its names at its price, an order is connected on the next tick.

const senderRow = (s: Sender) => ({
  id: s.id,
  name: s.name,
  title: s.title,
  signature: s.signature,
  signatureHtml: s.signatureHtml,
})

function senderOf(ctx: Ctx, senderId = ctx.params.id): Sender {
  const s = ctx.state.senders.find((x) => x.id === senderId)
  if (!s) throw notFound('That sender')
  return ownRow(ctx, s, 'That sender')
}

/** The HTML signature rules of senders/domain.ts that a training signature can meet. */
function checkSignatureHtml(ctx: Ctx, sender: Sender, html: string | null) {
  if (!html) return null
  const refuse = (problem: string) =>
    invalid(
      `The HTML signature is refused: ${problem}`,
      'Tables, inline styles, links and pictures uploaded with `bh sender image` only',
    )
  if (/<\s*script\b/i.test(html)) throw refuse('it holds a <script>')
  if (/\son[a-z]+\s*=/i.test(html)) throw refuse('it holds an event handler (onclick=…)')
  for (const m of html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']*)["']/gi)) {
    const src = m[1]!
    if (!/^cid:[0-9a-f-]{36}$/i.test(src))
      throw refuse(
        `a picture's src is "${src.slice(0, 80)}"; it must be cid:<image id> of an uploaded image`,
      )
    if (
      !ctx.state.images.some((i) => i.senderId === sender.id && `cid:${i.id}` === src.toLowerCase())
    )
      throw invalid(
        `The HTML signature names a picture this sender does not have: ${src.slice(4)}`,
        'Upload it with `bh sender image <sender-id> <file>` and use the src it answers',
      )
  }
  return html
}

/** An uploaded picture: its type read from its first bytes, as signatures.ts reads them. */
function picture(data: unknown, gifAllowed: boolean) {
  if (typeof data !== 'string') throw invalid('data: Invalid input: expected string')
  const bytes = Buffer.from(data, 'base64')
  const type =
    bytes[0] === 0x89 && bytes[1] === 0x50
      ? 'image/png'
      : bytes[0] === 0xff && bytes[1] === 0xd8
        ? 'image/jpeg'
        : bytes.subarray(0, 4).toString() === 'GIF8' && gifAllowed
          ? 'image/gif'
          : null
  if (!type)
    throw gifAllowed
      ? invalid('The picture is not a PNG, JPEG or GIF', 'Export it as PNG or JPEG')
      : invalid('The photo is not a JPEG or PNG', 'Export it as JPEG: a square headshot')
  if (bytes.length > 102_400)
    throw invalid(
      `The picture is ${Math.round(bytes.length / 1024)} KB; 100 KB at most`,
      'It goes inside every message: resize it to twice the size it shows at (a 100 px photo: 200 px) and save it as JPEG',
    )
  return { type, bytes: bytes.length, data: bytes.toString('base64') }
}

function addImage(ctx: Ctx, sender: Sender, data: unknown, gifAllowed = true) {
  const { type, bytes, data: base64 } = picture(data, gifAllowed)
  const image = {
    id: id(ctx),
    senderId: sender.id,
    contentType: type,
    bytes,
    data: base64,
    createdAt: nowIso(ctx),
  }
  ctx.state.images.push(image)
  return image
}

const imageRow = (i: Ctx['state']['images'][number]) => ({
  id: i.id,
  contentType: i.contentType,
  bytes: i.bytes,
  createdAt: i.createdAt,
  src: `cid:${i.id}`,
})

function photoAnswer(ctx: Ctx, sender: Sender) {
  const photo = ctx.state.images.find((i) => i.id === sender.photoId)
  return {
    id: sender.id,
    name: sender.name,
    photo: photo
      ? { id: photo.id, contentType: photo.contentType, bytes: photo.bytes, setAt: photo.createdAt }
      : null,
    mailboxes: ctx.state.mailboxes
      .filter((m) => m.senderId === sender.id && m.status !== 'archived')
      .map((m) => ({
        id: m.id,
        address: m.address,
        provider: 'google',
        state: photo ? 'shown' : null,
      })),
  }
}

/**
 * A domain's row as `bh domains` lists it, with the project that holds it and the mailboxes it
 * carries: its orders but the failed ones, against the five a domain is held to.
 */
const domainRow = (d: Domain, project: string, orders: readonly MailboxOrder[]) => ({
  id: d.id,
  domain: d.domain,
  project,
  status: d.status,
  registrar: 'porkbun',
  supplier: 'workspace',
  tenant: d.status === 'ready' ? 'lumen-freight' : null,
  purchase: 'new',
  costCents: d.costCents ?? d.maxCents,
  claimedAt: null,
  registeredAt: d.registeredAt,
  firstRegisteredAt: d.registeredAt,
  firstRegisteredFrom: null,
  expiresAt: d.registeredAt
    ? new Date(Date.parse(d.registeredAt) + 365 * 86_400_000).toISOString()
    : null,
  transferAskedAt: null,
  redirectTo: d.redirectTo,
  failure: null,
  spf: d.status === 'ready' ? true : null,
  dkim: d.status === 'ready' ? true : null,
  dmarc: d.status === 'ready' ? true : null,
  dmarcPolicy: d.status === 'ready' ? 'none' : null,
  // Only a domain we did not buy carries these (bh domain external); the training buys its own.
  externalRegistrar: null,
  externalAutoRenew: null,
  dnsHeldBy: null,
  mailboxes: orders.filter((o) => o.domainId === d.id && o.status !== 'failed').length,
  mailboxCap: 5,
})

const isSendingDomain = (d: string) =>
  d.length >= 4 &&
  !d.includes('@') &&
  d.split('.').length >= 2 &&
  d.split('.').every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))

function quote(ctx: Ctx, raw: string) {
  const domain = raw.trim().toLowerCase()
  if (!isSendingDomain(domain)) return { domain, error: 'That is not a domain we could send from' }
  const held = ctx.state.domains.find((d) => d.domain === domain)
  if (held) return { domain, available: false, error: `${domain} is already ${held.status}` }
  const available = ctx.sc.registrar.available.includes(domain)
  return {
    domain,
    available,
    totalCents: available ? ctx.sc.registrar.cents : null,
    renewsCents: available ? ctx.sc.registrar.cents : null,
    premium: false,
  }
}

/** The mailbox plan for the scenario's volume: what the canon says to buy. */
function mailboxPlan(ctx: Ctx) {
  const plan = ctx.sc.mailboxPlan
  const perDay = num({ v: Number(ctx.query.get('perDay') ?? 60) }, 'v') ?? 60
  const have = ctx.state.mailboxes.filter(
    (m) => m.projectId === projectOf(ctx).id && m.status === 'active',
  ).length
  const google = Math.max(0, plan.domains * plan.perDomain - have)
  const side = { gmail: 0, outlook: 0, gateway: 0, other: 0, unknown: 0 }
  const hostHave = (n: number) => ({
    mailboxes: n,
    perDay: n * plan.perMailbox,
    agedPerDay: 0,
    held: 0,
    heldToward: { google: { mailboxes: 0, perDay: 0 }, microsoft: { mailboxes: 0, perDay: 0 } },
  })
  return {
    strategyId: ctx.query.get('strategy'),
    leads: { waiting: side, pool: { ...side, other: 20 } },
    pairings: {
      gmail: { hosts: ['microsoft', 'google'], spill: true },
      outlook: { hosts: ['google', 'microsoft'], spill: true },
      gateway: { hosts: ['google'], spill: false },
      other: { hosts: ['google', 'microsoft'], spill: true },
    },
    perDay,
    perMailbox: plan.perMailbox,
    shares: { gmail: 0, outlook: 0, gateway: 0, other: 100 },
    need: { google: perDay, microsoft: 0, agedGoogle: 0 },
    have: { google: hostHave(have), microsoft: hostHave(0) },
    buy: { google, agedGoogle: 0, microsoft: 0 },
    beyondNeed: { google: 0, microsoft: 0 },
    bySide: {
      gmail: { perDay: 0, first: 0, down: 0, waits: 0 },
      outlook: { perDay: 0, first: 0, down: 0, waits: 0 },
      gateway: { perDay: 0, first: 0, down: 0, waits: 0 },
      other: { perDay, first: 0, down: 0, waits: have ? 0 : perDay },
    },
    downTable: 0,
    waits: have ? 0 : perDay,
    gatewayWaits: 0,
    // The scenario has no sending seed's domain, the one kind with a whole-day cap.
    youngDomains: {
      outreachCap: 100,
      untilDays: null,
      domains: 0,
      mailboxes: 0,
      capped: { google: 0, microsoft: 0 },
      grows: [],
    },
    beyondNeedMailboxes: { google: [], microsoft: [] },
  }
}

function approveDomains(ctx: Ctx) {
  const p = projectOf(ctx)
  const names = Array.isArray(ctx.body.domains) ? (ctx.body.domains as string[]) : []
  if (!names.length) throw invalid('domains: Too small: expected array to have >=1 items')
  const maxCents = ctx.body.maxCents
  if (typeof maxCents !== 'number' || !Number.isInteger(maxCents) || maxCents < 1)
    throw invalid(
      `maxCents: Invalid input: expected number, received ${maxCents === null ? 'null' : typeof maxCents}`,
    )
  const approved: { id: string; domain: string }[] = []
  for (const raw of names) {
    const domain = raw.trim().toLowerCase()
    if (!isSendingDomain(domain)) throw invalid(`${raw} is not a domain we could send from`)
    const held = ctx.state.domains.find((d) => d.domain === domain)
    if (held) throw conflict(`${domain} is already ${held.status}`, 'Look at it with bh domains')
    if (!ctx.sc.registrar.available.includes(domain))
      throw conflict(`${domain} is not available`, 'Pick another name')
  }
  for (const raw of names) {
    const d: Domain = {
      id: id(ctx),
      projectId: p.id,
      createdAt: nowIso(ctx),
      domain: raw.trim().toLowerCase(),
      status: 'approved',
      costCents: null,
      maxCents,
      redirectTo: str(ctx.body, 'redirectTo') ?? null,
      approvedDay: ctx.state.day,
      registeredAt: null,
    }
    ctx.state.domains.push(d)
    approved.push({ id: d.id, domain: d.domain })
  }
  // No tenant or company is named: the project's domains go into the tenant made for it.
  return { approved, note: 'The engine buys these on its next pass' }
}

function orderMailboxes(ctx: Ctx) {
  const d = ownRow(
    ctx,
    ctx.state.domains.find((x) => x.id === ctx.params.id),
    'That domain',
  )
  if (!['approved', 'buying', 'registered', 'attaching', 'ready'].includes(d.status))
    throw conflict(
      `${d.domain} is ${d.status}; mailboxes go only on a domain we bought or are buying`,
      'Approve buying a new domain for them',
    )
  const rows = Array.isArray(ctx.body.mailboxes)
    ? (ctx.body.mailboxes as Record<string, unknown>[])
    : []
  if (!rows.length) throw invalid('mailboxes: Too small: expected array to have >=1 items')
  const senderId = str(ctx.body, 'senderId')
  if (senderId && !ctx.state.senders.some((s) => s.id === senderId && s.projectId === d.projectId))
    throw invalid(`That sender is not on ${d.domain}'s project`, 'bh senders lists them')
  rows.forEach((r, i) => {
    const u = String(r.username ?? '')
    if (!/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(u) || u.length < 2 || u.length > 40)
      throw invalid(
        `mailboxes.${i}.username: "${u}" is not a mailbox username: 2 to 40 characters, lowercase letters and digits with a single . _ or - between`,
      )
  })
  const already = ctx.state.mailboxOrders.filter(
    (o) => o.domainId === d.id && o.status !== 'failed',
  )
  if (already.length + rows.length > 5)
    throw conflict(
      `A domain carries at most 5 mailboxes, and ${d.domain} has ${already.length}`,
      'Buy another domain for the rest',
    )
  const ordered = rows.map((r) => {
    const username = String(r.username)
    if (already.some((o) => o.username === username))
      throw conflict(`${username}@${d.domain} is already ordered`)
    const order = {
      id: id(ctx),
      projectId: d.projectId,
      createdAt: nowIso(ctx),
      domainId: d.id,
      username,
      first: String(r.firstName ?? ''),
      last: String(r.lastName ?? ''),
      senderId: senderId ?? ctx.state.senders.find((s) => s.projectId === d.projectId)?.id ?? null,
      status: 'ordered',
      mailboxId: null,
      settledAt: null,
    }
    ctx.state.mailboxOrders.push(order)
    return { id: order.id, username, address: `${username}@${d.domain}` }
  })
  return {
    ordered,
    undoUntil: nowIso(ctx, 1),
    note:
      d.status === 'ready'
        ? 'The engine makes these on its first pass a minute from now; cancelled before then, one leaves nothing behind'
        : `The engine makes these once ${d.domain} is verified in its tenant and carries DKIM`,
  }
}

export function mailboxRow(ctx: Ctx, m: Mailbox) {
  const sender = ctx.state.senders.find((s) => s.id === m.senderId)
  const sentToday = ctx.state.messages.filter(
    (x) =>
      x.direction === 'out' &&
      x.from === m.address &&
      x.sentAt.slice(0, 10) === nowIso(ctx).slice(0, 10),
  ).length
  return {
    id: m.id,
    address: m.address,
    provider: 'google',
    status: m.status,
    statusChangedAt: m.statusChangedAt,
    sender: sender?.name ?? '',
    senderId: m.senderId,
    agency: false,
    shared: false,
    dailyLimit: m.dailyLimit,
    delayMinSeconds: 60,
    delayMaxSeconds: 300,
    warmed: true,
    sendingDays: Math.max(0, ctx.state.day - 3),
    placementState: 'unknown',
    seedsGoogle: 'unknown',
    seedsMicrosoft: 'unknown',
    outreachHeldAt: null,
    outreachHeldSides: [],
    outreachHeldWhy: null,
    recipientEsps: null,
    // A Google mailbox is in no Microsoft tenant: never held with one.
    tenantHold: null,
    intake: true,
    disconnectedReason: m.disconnectedReason,
    tenantUser: null,
    warning: null,
    warningAt: null,
    probedAt: null,
    reads: m.status === 'active' ? 'push' : null,
    pollingWhy: null,
    spf: true,
    dkim: true,
    dmarc: true,
    sentToday,
    outreachBudget: m.status === 'active' ? Math.max(0, 30 - sentToday) : 0,
    warmupBudget: 4,
    ladderDay: null,
    domainAgeDays: null,
    intakeLeft: m.status === 'active' ? 30 : 0,
  }
}

function calendarRow(ctx: Ctx, c: Ctx['state']['calendars'][number]) {
  const sender = ctx.state.senders.find((s) => s.id === c.senderId)
  return {
    id: c.id,
    provider: 'external',
    name: c.name,
    senderId: c.senderId,
    sender: sender?.name ?? null,
    ownerName: null,
    ownerEmail: null,
    salesEmail: null,
    meetingPlace: 'video',
    meetingLocation: null,
    sharedCalendars: null,
    timezone: c.timezone,
    eventType: null,
    bookingUrl: c.bookingUrl,
    meetingMinutes: c.meetingMinutes,
    priority: 1,
    syncedAt: null,
    disconnectedReason: null,
    disconnectedAt: null,
    state: 'active',
  }
}

function addExternalCalendar(ctx: Ctx) {
  const p = projectOf(ctx)
  const raw = need(ctx.body, 'url')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw invalid('That is not a booking page', 'An https link, as the lead would open it')
  }
  if (url.protocol !== 'https:' || !url.hostname.includes('.'))
    throw invalid('That is not a booking page', 'An https link, as the lead would open it')
  url.hash = ''
  const bookingUrl = url.toString().replace(/\/(?=$|\?)/, '')
  if (ctx.state.calendars.some((c) => c.projectId === p.id && c.bookingUrl === bookingUrl))
    throw conflict(
      'That link is already one of the project’s calendars',
      'bh calendar update <existing id>',
    )
  const senderId = str(ctx.body, 'senderId') ?? null
  if (senderId && !ctx.state.senders.some((s) => s.id === senderId && s.projectId === p.id))
    throw notFound("That sender (it must be one of the project's)")
  const minutes = num(ctx.body, 'meetingMinutes') ?? 30
  const c = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    name: str(ctx.body, 'name') ?? url.hostname.replace(/^www\./, ''),
    bookingUrl,
    senderId,
    timezone: str(ctx.body, 'timezone') ?? p.timezone,
    meetingMinutes: minutes,
  }
  ctx.state.calendars.push(c)
  return created({
    id: c.id,
    name: c.name,
    bookingUrl,
    senderId,
    timezone: c.timezone,
    meetingMinutes: minutes,
    priority: 1,
    provider: 'external',
    state: 'active',
  })
}

function linkedinRow(ctx: Ctx, a: Ctx['state']['linkedinAccounts'][number]) {
  const sender = ctx.state.senders.find((s) => s.id === a.senderId)
  const today = nowIso(ctx).slice(0, 10)
  const sentToday = (channel: string) =>
    ctx.state.messages.filter(
      (m) =>
        m.direction === 'out' &&
        m.from === a.profileUrl &&
        m.kind === 'step' &&
        m.channel === 'linkedin' &&
        m.sentAt.slice(0, 10) === today &&
        (channel === 'invite') === m.body.startsWith('[invitation'),
    ).length
  return {
    id: a.id,
    unipileAccountId: a.unipileAccountId,
    profileUrl: a.profileUrl,
    premium: false,
    proxyCountry: 'US',
    status: a.status,
    sender: sender?.name ?? a.name,
    senderId: a.senderId,
    agency: false,
    shared: false,
    dailyInviteLimit: a.dailyInviteLimit,
    dailyMessageLimit: a.dailyMessageLimit,
    withdrawAfterDays: 30,
    readAt: nowIso(ctx),
    readError: null,
    messageWaitingSince: null,
    readingWaits: null,
    disconnectedReason: null,
    statusChangedAt: a.createdAt,
    profilePosts: false,
    limitedUntil: null,
    limitedReason: null,
    notesOffUntil: null,
    invitesLimitedUntil: null,
    invitesToday: sentToday('invite'),
    messagesToday: sentToday('message'),
  }
}

function connectLinkedin(ctx: Ctx) {
  const p = projectOf(ctx)
  const unipileAccountId = need(ctx.body, 'unipileAccountId')
  const known = ctx.sc.linkedin.find((l) => l.unipileAccountId === unipileAccountId)
  if (!known)
    throw new Refusal(
      404,
      'not_found',
      'No LinkedIn account with that id in Unipile',
      'bh linkedin available',
    )
  if (ctx.state.linkedinAccounts.some((a) => a.unipileAccountId === unipileAccountId))
    throw conflict('That LinkedIn account is already attached')
  let senderId = str(ctx.body, 'senderId')
  if (senderId && !ctx.state.senders.some((s) => s.id === senderId && s.projectId === p.id))
    throw notFound('That sender')
  if (!senderId) {
    let sender = ctx.state.senders.find((s) => s.projectId === p.id && s.name === known.name)
    if (!sender) {
      sender = {
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx),
        name: known.name,
        title: null,
        signature: null,
        signatureHtml: null,
        photoId: null,
      }
      ctx.state.senders.push(sender)
    }
    senderId = sender.id
  }
  const invites = num(ctx.body, 'dailyInviteLimit') ?? 15
  const messages = num(ctx.body, 'dailyMessageLimit') ?? 40
  const account = {
    id: id(ctx),
    projectId: p.id,
    createdAt: nowIso(ctx),
    unipileAccountId,
    name: known.name,
    profileUrl: known.profileUrl,
    senderId,
    status: 'active',
    dailyInviteLimit: invites,
    dailyMessageLimit: messages,
  }
  ctx.state.linkedinAccounts.push(account)
  return { id: account.id, senderId, profileUrl: known.profileUrl, name: known.name }
}

function updateLinkedin(ctx: Ctx) {
  const a = ctx.state.linkedinAccounts.find((x) => x.id === ctx.params.id)
  if (!a)
    throw conflict(
      'That LinkedIn account does not exist, or is not signed in',
      'A disconnected account is signed in again first: POST /linkedin-accounts/:id/reconnect, or bh linkedin sign-in <id> for a managed one',
    )
  const invites = num(ctx.body, 'dailyInviteLimit')
  const messages = num(ctx.body, 'dailyMessageLimit')
  if (invites !== undefined) {
    if (!Number.isInteger(invites) || invites < 1 || invites > 100)
      throw invalid('dailyInviteLimit: Too big: expected number to be <=100')
    a.dailyInviteLimit = invites
  }
  if (messages !== undefined) a.dailyMessageLimit = messages
  if (str(ctx.body, 'status')) a.status = str(ctx.body, 'status')!
  return {
    id: a.id,
    status: a.status,
    dailyInviteLimit: a.dailyInviteLimit,
    dailyMessageLimit: a.dailyMessageLimit,
    inviteRampFrom: null,
    withdrawAfterDays: 30,
  }
}

export const sendingRoutes: Route[] = [
  // Senders and signatures
  [
    'POST',
    '/projects/:slug/senders',
    (ctx) => {
      const p = projectOf(ctx)
      const sender: Sender = {
        id: id(ctx),
        projectId: p.id,
        createdAt: nowIso(ctx),
        name: need(ctx.body, 'name'),
        title: str(ctx.body, 'title') ?? null,
        signature: str(ctx.body, 'signature') ?? null,
        signatureHtml: null,
        photoId: null,
      }
      sender.signatureHtml = checkSignatureHtml(ctx, sender, str(ctx.body, 'signatureHtml') ?? null)
      ctx.state.senders.push(sender)
      return senderRow(sender)
    },
  ],
  [
    'GET',
    '/projects/:slug/senders',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.senders
        .filter((s) => s.projectId === p.id)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((s) => ({ ...senderRow(s), agency: false, dailyShare: null, since: null }))
    },
  ],
  [
    'PATCH',
    '/senders/:id',
    (ctx) => {
      const s = senderOf(ctx)
      const keys = ['name', 'title', 'signature', 'signatureHtml'].filter(
        (k) => ctx.body[k] !== undefined,
      )
      if (!keys.length)
        throw invalid(
          'Nothing to change on that sender',
          'Give --name, --title, --signature or --signature-html-file',
        )
      if (str(ctx.body, 'name')) s.name = str(ctx.body, 'name')!
      if (ctx.body.title !== undefined) s.title = str(ctx.body, 'title') ?? null
      if (ctx.body.signature !== undefined) s.signature = str(ctx.body, 'signature') ?? null
      if (ctx.body.signatureHtml !== undefined)
        s.signatureHtml = checkSignatureHtml(ctx, s, str(ctx.body, 'signatureHtml') ?? null)
      return senderRow(s)
    },
  ],
  ['POST', '/senders/:id/images', (ctx) => imageRow(addImage(ctx, senderOf(ctx), ctx.body.data))],
  [
    'GET',
    '/senders/:id/images',
    (ctx) => ctx.state.images.filter((i) => i.senderId === ctx.params.id).map(imageRow),
  ],
  [
    'DELETE',
    '/senders/:id/images/:image',
    (ctx) => {
      const s = senderOf(ctx)
      const i = ctx.state.images.findIndex((x) => x.id === ctx.params.image && x.senderId === s.id)
      if (i < 0) throw notFound('That picture')
      if (s.signatureHtml?.includes(`cid:${ctx.params.image}`))
        throw conflict(
          'A signature still shows that picture',
          'Take it out of the HTML signature first',
        )
      if (s.photoId === ctx.params.image)
        throw conflict(
          'That picture is the sender’s photo',
          'Set another with `bh sender photo <sender-id> <file>` first',
        )
      ctx.state.images.splice(i, 1)
      return { id: ctx.params.image }
    },
  ],
  ['GET', '/senders/:id/photo', (ctx) => photoAnswer(ctx, senderOf(ctx))],
  [
    'PUT',
    '/senders/:id/photo',
    (ctx) => {
      const s = senderOf(ctx)
      if ('data' in ctx.body) s.photoId = addImage(ctx, s, ctx.body.data, false).id
      else if (ctx.body.imageId === null) s.photoId = null
      else {
        const image = ctx.state.images.find((i) => i.id === ctx.body.imageId && i.senderId === s.id)
        if (!image) throw notFound('That picture of this sender')
        if (image.contentType === 'image/gif')
          throw invalid(
            'That picture is a GIF; an account photo is a JPEG or PNG',
            'Upload the photo as JPEG with `bh sender photo <sender-id> <file.jpg>`',
          )
        s.photoId = image.id
      }
      return photoAnswer(ctx, s)
    },
  ],
  [
    'GET',
    '/projects/:slug/senders/:id/signature',
    (ctx) => {
      const s = senderOf(ctx)
      // The pictures go inline, as the engine renders them, so the preview shows the photo.
      const rendered = s.signatureHtml
        ? s.signatureHtml.replace(/cid:([0-9a-f-]{36})/gi, (src, image: string) => {
            const i = ctx.state.images.find(
              (x) => x.id === image.toLowerCase() && x.senderId === s.id,
            )
            return i?.data ? `data:${i.contentType};base64,${i.data}` : src
          })
        : null
      return { name: s.name, text: s.signature, html: s.signatureHtml, rendered }
    },
  ],

  // Domains and mailboxes
  ['GET', '/projects/:slug/mailbox-plan', mailboxPlan],
  [
    'POST',
    '/projects/:slug/domains/quote',
    (ctx) => {
      projectOf(ctx)
      const names = Array.isArray(ctx.body.domains) ? (ctx.body.domains as string[]) : []
      if (!names.length || names.length > 10)
        throw invalid('domains: Too small: expected array to have >=1 items')
      const plan = mailboxPlan(ctx)
      return {
        registrar: 'porkbun',
        balanceCents: 50_000,
        quotes: names.map((n) => quote(ctx, n)),
        mailboxPlan: {
          shares: plan.shares,
          perDay: plan.perDay,
          need: plan.need,
          have: {
            google: { mailboxes: plan.have.google.mailboxes, perDay: plan.have.google.perDay },
            microsoft: { mailboxes: 0, perDay: 0 },
          },
          buy: plan.buy,
          beyondNeed: plan.beyondNeed,
          gatewayWaits: 0,
        },
      }
    },
  ],
  ['POST', '/projects/:slug/domains', approveDomains],
  [
    'GET',
    '/projects/:slug/domains',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.domains
        .filter((d) => d.projectId === p.id)
        .sort((a, b) => a.domain.localeCompare(b.domain))
        .map((d) => domainRow(d, p.slug, ctx.state.mailboxOrders))
    },
  ],
  ['POST', '/domains/:id/mailboxes', orderMailboxes],
  [
    'GET',
    '/projects/:slug/mailbox-orders',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.mailboxOrders
        .filter((o) => o.projectId === p.id)
        .map((o) => {
          const d = ctx.state.domains.find((x) => x.id === o.domainId)!
          const m = ctx.state.mailboxes.find((x) => x.id === o.mailboxId)
          return {
            id: o.id,
            domain: d.domain,
            username: o.username,
            senderId: o.senderId,
            status: m && m.status !== 'active' ? m.status : o.status,
            mailboxStatus: m?.status ?? null,
            disconnectedReason: m?.disconnectedReason ?? null,
            failure: null,
            waiting:
              o.status === 'ordered' && d.status !== 'ready'
                ? `${d.domain} is ${d.status}: its mailboxes are made once it is ready in its tenant`
                : null,
            attempts: o.status === 'connected' ? 1 : 0,
            mailboxId: o.mailboxId,
            createdAt: o.createdAt,
            settledAt: o.settledAt,
          }
        })
    },
  ],
  [
    'GET',
    '/projects/:slug/mailboxes',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.mailboxes
        .filter((m) => m.projectId === p.id)
        .sort((a, b) => a.address.localeCompare(b.address))
        .map((m) => mailboxRow(ctx, m))
    },
  ],
  [
    'POST',
    '/mailboxes/:id/reconnect',
    (ctx) => {
      const m = ownRow(
        ctx,
        ctx.state.mailboxes.find((x) => x.id === ctx.params.id),
        'That mailbox',
      )
      if (m.status !== 'disconnected')
        throw conflict(`${m.address} is ${m.status}, not disconnected`)
      // One of our own Google tenant's seats: retried at once, as the engine does.
      m.status = 'active'
      m.disconnectedReason = null
      m.statusChangedAt = nowIso(ctx)
      for (const e of ctx.state.enrollments)
        if (e.mailboxId === m.id && e.stuck === 'mailbox_disconnected') e.stuck = null
      for (const t of ctx.state.tasks)
        if (t.status === 'open' && t.kind === 'mailbox' && t.title.endsWith(m.address)) {
          t.status = 'done'
          t.closedAt = nowIso(ctx)
          t.closeNote = 'reconnected'
        }
      return { id: m.id, address: m.address, status: m.status, retried: true }
    },
  ],
  [
    'GET',
    '/tenants',
    (ctx) => [
      {
        name:
          ctx.state.projects.find((p) => p.slug === ctx.sc.client.slug)?.slug ?? ctx.sc.client.slug,
        status: 'active',
        defaultPool: false,
        maxDomains: 10,
        domains: ctx.state.domains.length,
        maxUsers: 30,
        users: ctx.state.mailboxes.length,
        ordered: ctx.state.mailboxOrders.filter((o) => o.status === 'ordered').length,
        reserved: 0,
        free: 30 - ctx.state.mailboxes.length,
        fullAt: null,
      },
    ],
  ],
  ['GET', '/microsoft-tenants', () => []],

  // Calendars
  ['POST', '/projects/:slug/calendars/external', addExternalCalendar],
  [
    'GET',
    '/projects/:slug/calendars',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.calendars.filter((c) => c.projectId === p.id).map((c) => calendarRow(ctx, c))
    },
  ],
  ['GET', '/projects/:slug/slots', (ctx) => (projectOf(ctx), [])],

  // LinkedIn
  [
    'GET',
    '/linkedin/available',
    (ctx) =>
      ctx.sc.linkedin
        .filter(
          (l) => !ctx.state.linkedinAccounts.some((a) => a.unipileAccountId === l.unipileAccountId),
        )
        .map((l) => ({ unipileAccountId: l.unipileAccountId, name: l.name, status: 'OK' })),
  ],
  ['POST', '/projects/:slug/linkedin-accounts', connectLinkedin],
  ['PATCH', '/linkedin-accounts/:id', updateLinkedin],
  [
    'GET',
    '/projects/:slug/linkedin-accounts',
    (ctx) => {
      const p = projectOf(ctx)
      return ctx.state.linkedinAccounts
        .filter((a) => a.projectId === p.id)
        .map((a) => linkedinRow(ctx, a))
    },
  ],
]
