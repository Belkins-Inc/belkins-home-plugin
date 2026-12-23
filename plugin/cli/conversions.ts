import { POSITIVE_CALLS } from './call-outcomes.ts'
import { BhError, call } from './client.ts'
import type { BhConfig } from './config.ts'
import { readRows } from './input.ts'
import { POSITIVE } from './reply-classes.ts'
import { withProjectId } from './sql.ts'

// Match inbox/our-side.ts, including domain.ts's free mail exceptions. Historical
// inbound copies from our side aren't a lead's interest, return or latest reply.
// The first positive is lifetime, before the window is applied. A later reply cannot
// re-enter a contact. A meeting must follow that positive, including before a move.
const query = (days: number) => `
with recursive staff as (
  select lower(u.email) as email, lower(split_part(u.email,'@',2)) as domain
    from users u join projects p on p.id = @project
   where u.kind = 'staff' and u.disabled_at is null
     and (exists (select 1 from project_members pm where pm.project_id = p.id and pm.user_id = u.id)
       or exists (select 1 from organisation_members om where om.organisation_id = p.organisation_id and om.user_id = u.id))
), inbound as (
  select t.contact_id,m.id,m.thread_id,m.sent_at,m.classification,m.follow_up_on
    from threads t join thread_messages m on m.thread_id = t.id
    join contacts c on c.id = t.contact_id and c.project_id = t.project_id
    join projects p on p.id = t.project_id
    cross join lateral (select lower(btrim(coalesce(m.from_address,''))) as addr) sender
    cross join lateral (select split_part(sender.addr,'@',2) as dom) host
   where t.project_id = @project and m.direction = 'in' and m.kind = 'reply'
     and (addr = '' or addr = lower(c.email) or not (
       exists (select 1 from mailboxes mb where mb.address = addr::citext)
       or exists (select 1 from calendars cal where cal.project_id = p.id and cal.archived_at is null and lower(cal.owner_email) = addr)
       or exists (select 1 from unnest(p.reply_cc || p.reply_bcc) own(address) where lower(own.address) = addr)
       or exists (select 1 from staff where email = addr)
       or (dom <> '' and dom not in (
             'gmail.com','googlemail.com','outlook.com','hotmail.com','hotmail.co.uk','live.com','live.co.uk',
             'msn.com','yahoo.com','yahoo.co.uk','ymail.com','icloud.com','me.com','mac.com','aol.com',
             'proton.me','protonmail.com','gmx.com','gmx.de','gmx.net','mail.com','yandex.com','yandex.ru',
             'zoho.com','fastmail.com','btinternet.com','sky.com')
         and dom <> lower(split_part(coalesce(c.email,''),'@',2))
         and not exists (select 1 from companies co where co.id = c.company_id
                           and lower(regexp_replace(coalesce(co.domain,''),'^www[.]','')) = dom)
         and exists (select 1 from staff where domain = dom))))
), positives as (
  select contact_id, sent_at as at, id, classification as reason, thread_id from inbound
   where classification in (${POSITIVE.map((c) => `'${c}'`).join(',')})
  union all
  select contact_id, placed_at, id, outcome, null::uuid from calls
   where project_id = @project and contact_id is not null
     and end_reason is distinct from 'CANCELLED_SIBLING_WON'
     and outcome in (${POSITIVE_CALLS.map((o) => `'${o}'`).join(',')})
), firsts as (
  select distinct on (contact_id) * from positives order by contact_id, at, id
), cohort as (
  select * from firsts where at between now() - interval '${days} days' and now()
), chain as (
  select m.id, m.contact_id, m.created_at as booked, m.rescheduled_from as prev,
         m.scheduled_at, m.minutes, m.status, m.outcome, 0 as depth
    from meetings m join cohort f on f.contact_id = m.contact_id
   where m.project_id = @project and m.status in ('scheduled','held','no_show')
     and m.voided_at is null
  union all
  select c.id,c.contact_id,m.created_at,m.rescheduled_from,c.scheduled_at,c.minutes,c.status,c.outcome,c.depth+1
    from chain c join meetings m on m.id = c.prev and m.contact_id = c.contact_id
   where m.project_id = @project and m.status = 'rescheduled' and c.depth < 50
), meetings_after as (
  select distinct on (id) * from chain order by id, depth desc
), progress as (
  select m.contact_id, min(m.booked) as booked,
         min(m.scheduled_at) filter (where m.status = 'held') as held,
         min(m.scheduled_at) filter (where m.status = 'held' and m.outcome in ('qualified','opportunity','won')) as qualified,
         bool_or(m.status = 'held' and m.outcome is null) as unrated,
         bool_or(m.status = 'scheduled' and m.scheduled_at + make_interval(mins => m.minutes) < now()) as check_attendance
    from meetings_after m join cohort f on f.contact_id = m.contact_id
   where m.booked >= f.at group by m.contact_id
)
select f.contact_id as "contactId", f.at as "positiveAt", f.reason, f.id as "sourceId",
       f.thread_id as "firstThreadId", t.id as "threadId", t.status as "threadStatus",
       c.company_id as "companyId", c.deal_stage as "dealStage", c.deal_stage_at as "dealStageAt",
       a.answered as "answeredAt", b.returned as "respondedAgainAt", latest.classification as "lastClass",
       latest.sent_at as "lastInboundAt", t.last_out_at as "lastOutboundAt", latest.follow_up_on as "followUpOn",
       draft.status as "replyStatus", task.id as "taskId", task.due_at as "dueAt",
       coalesce(task.assignee_id,draft.reviewer_id,s.owner_id,s.launched_by,t.assigned_to,
         (select user_id from project_members where project_id = @project and role = 'owner'
           order by created_at, user_id limit 1)) as "ownerId",
       p.booked as "bookedAt", p.held as "heldAt", p.qualified as "qualifiedAt",
       coalesce(p.unrated,false) as "needsVerdict", coalesce(p.check_attendance,false) as "checkAttendance"
  from cohort f join contacts c on c.id = f.contact_id and c.project_id = @project
  left join progress p on p.contact_id = f.contact_id
  left join lateral (
    select m.thread_id,m.classification,m.sent_at,m.follow_up_on
      from inbound m where m.contact_id = f.contact_id and m.sent_at >= f.at
     order by m.sent_at desc,m.id desc limit 1
  ) latest on true
  left join threads t on t.id = latest.thread_id and t.project_id = @project
  left join enrollments e on e.id = t.enrollment_id
  left join strategies s on s.id = e.strategy_id and s.project_id = @project
  left join lateral (
    select min(sent_at) as answered from thread_messages
     where thread_id = f.thread_id and direction = 'out' and kind in ('manual','reply') and sent_at > f.at
  ) a on true
  left join lateral (
    select min(sent_at) as returned from inbound
     where thread_id = f.thread_id and sent_at > a.answered
  ) b on true
  left join lateral (
    select status,reviewer_id from replies where thread_id = t.id and status in ('draft','approved','sending')
     order by created_at desc,id desc limit 1
  ) draft on true
  left join lateral (
    select id,assignee_id,due_at from tasks where project_id = @project and status = 'open'
     and (thread_id = t.id or meeting_id in (
       select id from meetings_after m where m.contact_id = f.contact_id and m.booked >= f.at
     ))
     order by due_at nulls last,created_at,id limit 1
  ) task on true
 order by task.due_at nulls last, f.at, f.contact_id`

type Contact = {
  contactId: string
  positiveAt: string
  answeredAt: string | null
  respondedAgainAt: string | null
  bookedAt: string | null
  heldAt: string | null
  qualifiedAt: string | null
  ownerId: string | null
  needsVerdict: boolean
  checkAttendance: boolean
}

// The agency's receipts live outside Home. Match evidence locally, without uploading it
// or assuming that a won deal, a metered wallet payment or a missing record proves settlement.
function receiptsFor(projectId: string, contacts: Contact[], input: unknown[]) {
  const cohort = new Map(contacts.map((c) => [c.contactId, Date.parse(c.positiveAt)]))
  const ids = new Set<string>()
  const first = new Map<string, string>()
  for (const [i, value] of input.entries()) {
    const r = value as Record<string, unknown> | null
    const { contactId, receiptId, paidAt } = r ?? {}
    if (
      r?.projectId !== projectId ||
      r.status !== 'paid' ||
      typeof contactId !== 'string' ||
      !cohort.has(contactId) ||
      typeof receiptId !== 'string' ||
      !receiptId.trim() ||
      ids.has(receiptId.trim()) ||
      typeof paidAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(paidAt) ||
      !Number.isFinite(Date.parse(paidAt)) ||
      new Date(paidAt).toISOString().slice(0, 10) !== paidAt.slice(0, 10) ||
      Date.parse(paidAt) <= cohort.get(contactId)! ||
      Date.parse(paidAt) > Date.now()
    ) {
      throw new BhError(
        `Invalid receipt on row ${i + 1}`,
        {
          hint: 'Use one paid receipt per unique receiptId, with this projectId, a contactId in the cohort and a UTC paidAt after the positive.',
        },
        2,
      )
    }
    ids.add(receiptId.trim())
    const previous = first.get(contactId)
    if (!previous || Date.parse(paidAt) < Date.parse(previous)) first.set(contactId, paidAt)
  }
  return first
}

export async function conversions(config: BhConfig, project: string, window = '30', file?: string) {
  const days = Number(window)
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new BhError('Invalid window', { hint: '--days 1 to 365' }, 2)
  const { id } = (await call(config, 'GET', `/projects/${project}`)) as { id: string }
  const { rows, truncated } = (await call(config, 'POST', '/sql', {
    query: withProjectId(query(days), id),
    limit: 1000,
  })) as { rows: Contact[]; truncated: boolean }
  if (truncated)
    throw new BhError(
      'More than 1,000 contacts',
      { hint: 'Choose a shorter window with --days' },
      2,
    )
  const paid = file === undefined ? null : receiptsFor(id, rows, await readRows(file))
  return {
    projectId: id,
    days,
    totals: {
      positive: rows.length,
      answered: rows.filter((c) => c.answeredAt).length,
      respondedAgain: rows.filter((c) => c.respondedAgainAt).length,
      booked: rows.filter((c) => c.bookedAt).length,
      held: rows.filter((c) => c.heldAt).length,
      qualified: rows.filter((c) => c.qualifiedAt).length,
      paid: paid?.size ?? null,
      needsVerdict: rows.filter((c) => c.needsVerdict).length,
      checkAttendance: rows.filter((c) => c.checkAttendance).length,
      unassigned: rows.filter((c) => !c.ownerId).length,
    },
    contacts: rows.map((c) => ({ ...c, paidAt: paid?.get(c.contactId) ?? null })),
  }
}
