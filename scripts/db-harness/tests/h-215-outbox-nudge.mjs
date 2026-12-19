#!/usr/bin/env node
// 215 · a mail somebody waits for starts the mail job at once. Local throwaway database, rolled back. cron and net do not
// exist there: a stand-in cron.job table holds a command that notes each call, as net.http_post queues one.
//   node scripts/db-harness/harness.mjs apply supabase/migrations/215_outbox_nudge.sql   (its VERIFY needs cron.job; the apply itself does not)
//   node scripts/db-harness/tests/h-215-outbox-nudge.mjs
import { randomUUID } from 'node:crypto';
import { inRollback } from '../lib.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

await inRollback(async (tx) => {
  const q = async (sql, p) => (await tx.query(sql, p)).rows;
  await q(`create schema if not exists cron`);
  await q(`create table if not exists cron.job (jobname text, command text, active boolean)`);
  await q(`create table public._h215_calls (at timestamptz default clock_timestamp())`);
  await q(`delete from cron.job`);
  await q(`insert into cron.job values ('outbox-send-worker', 'insert into public._h215_calls default values', true), ('other-job', 'select 1/0', true)`);
  const queue = (key, more = '') => tx.attempt(`select public.enqueue_notification(null, $1, $2, '{}'::jsonb, $3${more})`, [key, `${randomUUID()}@harness.test`, randomUUID()]);
  // Each case is its own "transaction": the once-per-transaction mark is taken back, the calls counted from zero.
  const calls = async (work) => { await q(`select set_config('sahakarlekha.outbox_nudged', '', true)`); await q('delete from public._h215_calls'); const r = await work(); return { r, n: (await q('select count(*)::int n from public._h215_calls'))[0].n }; };
  const rows = async () => (await q('select count(*)::int n from public.notification_outbox'))[0].n;

  for (const k of ['email_verify', 'user_invite', 'firm_society_invite', 'firm_staff_invite']) { const { r, n } = await calls(() => queue(k)); ok(`${k}: the mail job is started at once`, r.ok && n === 1, `${n} ${r.error?.message ?? ''}`); }
  for (const k of ['weekly_digest', 'compliance_due', 'role_changed', 'fy_unlocked']) { const { r, n } = await calls(() => queue(k)); ok(`${k}: waits for the usual run`, r.ok && n === 0, String(n)); }
  let c = await calls(async () => { for (let i = 0; i < 5; i++) await queue('user_invite'); }); ok('five mails in one transaction: one call', c.n === 1, String(c.n));
  c = await calls(() => queue('user_invite', `, 'hi', now() + interval '1 hour'`)); ok('a mail for later: no call', c.r.ok && c.n === 0, String(c.n));
  c = await calls(async () => { const key = randomUUID(), p = ['user_invite', 'same@harness.test', key]; await q(`select public.enqueue_notification(null, $1, $2, '{}', $3)`, p); await q(`select set_config('sahakarlekha.outbox_nudged', '', true)`); await q(`select public.enqueue_notification(null, $1, $2, '{}', $3)`, p); });
  ok('the same mail queued twice: one row, one call', c.n === 1, String(c.n));
  c = await calls(async () => { await tx.query('savepoint s'); await queue('user_invite'); await tx.query('rollback to savepoint s'); }); ok('taken back: no call remains', c.n === 0, String(c.n));

  console.log('Nothing here can stop the mail from being queued');
  await q(`update cron.job set active = false where jobname = 'outbox-send-worker'`);
  let before = await rows(); c = await calls(() => queue('user_invite')); ok('job switched off: queued, no call', c.n === 0 && (await rows()) === before + 1);
  await q(`update cron.job set active = true, command = 'select secret_abc from nowhere' where jobname = 'outbox-send-worker'`);
  before = await rows(); c = await calls(() => queue('user_invite')); ok('a broken command: queued all the same', c.r.ok && c.n === 0 && (await rows()) === before + 1, c.r.error?.message);
  await q(`delete from cron.job`); before = await rows(); c = await calls(() => queue('user_invite')); ok('no such job: queued', c.r.ok && (await rows()) === before + 1);
  await q(`drop schema cron cascade`); before = await rows(); c = await calls(() => queue('user_invite')); ok('no cron at all: queued', c.r.ok && (await rows()) === before + 1, c.r.error?.message);
  for (const role of ['anon', 'authenticated']) { await tx.query(`set local role ${role}`); const r = await tx.attempt('select public._outbox_nudge()'); await tx.asOwner(); ok(`${role} cannot call it`, !r.ok); }
});
console.log(`215 outbox nudge: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
