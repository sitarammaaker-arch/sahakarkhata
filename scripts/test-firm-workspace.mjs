#!/usr/bin/env node
// 211, 212, 214 · Firm Workspace phases 1 to 3 — static + pure checks that run in CI without a database.
// The security proof itself needs one: scripts/db-harness/tests/h-211-firm-workspace.mjs, h-212-firm-links.mjs and h-214-firm-staff.mjs.
// Run: node scripts/test-firm-workspace.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const imp = (p) => import(pathToFileURL(resolve(ROOT, p)).href);
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

// ── browser stand-ins ──
class Store { m = new Map(); get length() { return this.m.size; } key(i) { return [...this.m.keys()][i] ?? null; } getItem(k) { return this.m.get(k) ?? null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } clear() { this.m.clear(); } }
const S = await imp('src/lib/firm/session.ts');
const M = await imp('src/lib/firm/messages.ts');
const { firmClaims, isMfaPending } = await imp('src/lib/auth/mfaPending.ts');
const { isFirmToken } = await imp('supabase/functions/_shared/firm.mjs');

// ── every request of a firm tab says which society it shows; a society login's requests are untouched ──
const calls = []; let reply = () => new Response('[]', { status: 200 });
globalThis.fetch = async (input, init) => { calls.push({ input, init }); return reply(); };
const sent = async (url, init) => { calls.length = 0; const res = await S.firmFetch(url, init); return { res, h: new Headers(calls[0].init?.headers).get('x-society-id'), same: calls[0].init === init }; };
ok('loading the module touches nothing (it is bundled into an Edge Function)', S.tabSocietyId() === null && !S.cacheOff());
ok('the saved firm session names the society before the first request', /if \(session\.firm\) setTabSociety\(session\.societyId\);/.test(read('src/contexts/AuthContext.tsx').split('function restoreSession')[1].split('\n}\n')[0]));
S.setTabSociety('A');
ok('a firm tab', S.tabSocietyId() === 'A' && S.isFirmTab() && S.cacheOff());
ok('database request carries the society', (await sent('https://p.supabase.co/rest/v1/vouchers', { headers: new Headers({ apikey: 'k' }) })).h === 'A');
ok('… and keeps the other headers', new Headers(calls[0].init.headers).get('apikey') === 'k');
ok('file request carries it', (await sent('https://p.supabase.co/storage/v1/object/x', {})).h === 'A');
ok('Edge Function and auth requests do not (their CORS lists do not allow it)', (await sent('https://p.supabase.co/functions/v1/ai-ask', {})).h === null && (await sent('https://p.supabase.co/auth/v1/token', {})).h === null);
let shown = null; S.setFirmRefusalHandler((c) => { shown = c; });
reply = () => new Response(JSON.stringify({ code: 'PT403', message: 'firm_delete_refused', details: 'DELETE budgets' }), { status: 403 });
let r = await sent('https://p.supabase.co/rest/v1/budgets', { method: 'DELETE' });
let body = await r.res.json();
ok('a refused delete: the page gets the Hindi sentence, not the code, and the status stays', r.res.status === 403 && body.message === M.firmMessage('firm_delete_refused').description && shown === 'firm_delete_refused');
ok('… and the tab is not blocked', S.getFirmBlock() === null);
reply = () => new Response(JSON.stringify({ message: 'permission denied' }), { status: 403 });
body = await (await S.firmFetch('https://p.supabase.co/rest/v1/x', {})).json();
ok('other errors pass through unchanged', body.message === 'permission denied' && S.getFirmBlock() === null);
S.onAuthSessionStorage('sahayata_auth', JSON.stringify({ societyId: 'A' })); ok('another tab on the same society: nothing happens', S.getFirmBlock() === null);
S.onAuthSessionStorage('sahayata_auth', JSON.stringify({ societyId: 'B' })); ok('another tab opened society B: this tab is blocked at once', S.getFirmBlock() === 'firm_other_society_open');
reply = () => new Response('[]', { status: 200 });
S.setTabSociety(null); ok('after signing out the book cache stays off until the page is loaded again', S.cacheOff() && !S.isFirmTab()); const init = { headers: { a: '1' } };
const plain = await sent('https://p.supabase.co/rest/v1/vouchers', init);
ok('a society login: the very same request, no header', plain.same && plain.h === null);

// ── browser storage ──
const l = new Store(), s = new Store();
for (const k of ['sb-ref-auth-token', 'sahayata_language', 'sl.lastActivity', 'sahayata_vouchers', 'sahayata_branches', 'sahayata_auth', 'sl_milk_entries_A', 'a-key-nobody-thought-of']) l.setItem(k, 'x');
s.setItem('draft', 'x'); S.clearSocietyStorage(l, s);
ok('opening a society keeps only login, language and activity', [...l.m.keys()].sort().join() === 'sahayata_language,sb-ref-auth-token,sl.lastActivity' && s.length === 0, [...l.m.keys()].join());
ok('the book cache is off in a firm tab', /function get<T>[^}]*if \(cacheOff\(\)\) return defaultValue;/s.test(read('src/lib/storage.ts')) && /function set<T>[^}]*if \(cacheOff\(\)\) return;/s.test(read('src/lib/storage.ts')));
ok('the Supabase client sends through firmFetch', /global: \{ fetch: firmFetch \}/.test(read('src/lib/supabase.ts')));

// ── tokens ──
const tok = (c) => ['e30', Buffer.from(JSON.stringify(c)).toString('base64url'), 's'].join('.');
ok('firm claims', firmClaims(tok({ firm_user: true, firm_society_id: 'A' })).societyId === 'A' && !firmClaims(tok({ user_role: 'admin' })).isFirm && !firmClaims('junk').isFirm && !firmClaims(null).isFirm);
ok('an unreadable token still owes 2FA', isMfaPending('junk') === true);
ok('Edge Functions recognise it', isFirmToken(tok({ firm_user: true })) && !isFirmToken(tok({ user_role: 'admin' })) && !isFirmToken('junk'));
for (const f of ['pay-post', 'pay-pay', 'pay-run', 'pay-rollback', 'pay-transition', 'pay-employee', 'create-order', 'member-portal-admin', 'ai-ask']) {
  const src = read(`supabase/functions/${f}/index.ts`).replace(/\/\*.*?\*\//gs, '').replace(/(^|\s)\/\/.*$/gm, ''), at = src.search(/if \(isFirmToken\((jwt|bearer)\)\) return /);
  const work = ['from society_users', "from('society_users')", '.auth.getUser('].map((x) => src.indexOf(x, src.indexOf('Deno.serve') > 0 ? src.indexOf('Deno.serve') : 0)).filter((x) => x > 0);
  ok(`${f} refuses a firm before it looks anything up`, at > 0 && work.length > 0 && work.every((w) => at < w));
}

// ── migration 211 ──
const dir = resolve(ROOT, 'supabase/migrations');
const up = read('supabase/migrations/211_firm_workspace.sql'), down = read('supabase/migrations/211_firm_workspace_down.sql');
const up2 = read('supabase/migrations/212_firm_links_and_invites.sql'), down2 = read('supabase/migrations/212_firm_links_and_invites_down.sql');
const sqlCodes = [...new Set([...(up + up2).matchAll(/raise exception '(firm_(?:other|token|access_ended|delete|opening|view_only)\w*)'/g)].map((m) => m[1]))].sort();
ok('the messages cover exactly the codes the gate and guards raise', sqlCodes.join() === [...M.FIRM_BLOCK_CODES, ...M.FIRM_REFUSAL_CODES].sort().join(), sqlCodes.join());
for (const c of sqlCodes) { const m = M.firmMessage(c); ok(`${c}: Hindi text, safe inside JSON`, /[ऀ-ॿ]/.test(m.title + m.description) && !/["\\]/.test(m.description)); }
const fn = (sql, name) => new RegExp(`function public\\.${name}\\s*\\(.*?as (\\$\\w*\\$)(.*?)\\1`, 's').exec(sql)?.[2] ?? '';
for (const h of ['get_current_society_id', 'current_user_society_ids']) ok(`${h}: society_users first, then the firm gate`, (() => { const b = fn(up, h); return b.indexOf('society_users') > 0 && b.indexOf('_firm_open_society') > b.indexOf('society_users'); })());
const gate = fn(up, '_firm_open_society');
ok('the gate checks the tab, the token\'s society and its role', /v_tab <> v_sid/.test(gate) && /firm_society_id' is distinct from v_sid/.test(gate) && /user_role' is distinct from v_role/.test(gate));
ok('the role is never admin', /case l\.kind when 'write' then 'accountant' else 'auditor' end/.test(fn(up, '_firm_session_society')) && !/'admin'/.test(fn(up, '_firm_session_society')));
ok('the switch starts off', /values \(true, false, 'migration 211/.test(up));
const made = [...up.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]);
const replaced = ['get_current_society_id', 'current_user_society_ids', 'custom_access_token_hook', 'sync_account_opening_event', 'audit_log_stamp_actor'];
ok('down restores every replaced function and drops every new one', made.every((f) => (replaced.includes(f) ? new RegExp(`create or replace function public\\.${f}\\b`) : new RegExp(`drop function if exists public\\.${f}\\(`)).test(down)), made.filter((f) => !down.includes(f)).join());
ok('down leaves no firm code behind in them', replaced.every((f) => !/firm/.test(fn(down, f))));

// ── migration 212 ──
const sqlOnly = (s) => s.replace(/--.*$/gm, '');
const LINKS = read('src/lib/firm/links.ts');
const words = [...new Set([...sqlOnly(up2).matchAll(/'error', '(\w+)'|o_error := '(\w+)'/g)].map((m) => m[1] ?? m[2]))].filter((w) => w !== 'bad_request' && w !== 'bad_kind').sort();
ok(`every refusal of 212 has its own sentence (${words.length})`, words.length > 12 && words.every((w) => LINKS.includes(`case '${w}'`)), words.filter((w) => !LINKS.includes(`case '${w}'`)).join());
const made2 = [...up2.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]);
const replaced2 = ['_firm_session_society', '_firm_refuse_opening', 'sync_account_opening_event', 'firm_open_society', 'firm_my_status', 'claim_outbox'];
ok('212 down restores every replaced function and drops every new one', made2.every((f) => (replaced2.includes(f) ? new RegExp(`create or replace function public\\.${f}\\b`) : new RegExp(`drop function if exists public\\.${f}\\(`)).test(down2)), made2.filter((f) => !down2.includes(f)).join());
ok('212 down gives back exactly 211 and 143', replaced2.every((f) => fn(down2, f) === fn(f === 'claim_outbox' ? read('supabase/migrations/143_notification_triggers.sql') : up, f)));
ok('212 down ends a link no society approved', /set status = 'ended'.*?where status = 'active' and setup_until is not null/s.test(down2));
for (const f of ['society_firm_lookup', 'society_firm_link', 'society_firm_remove']) ok(`${f}: the caller must be the Admin, before anything else`, /^\s*declare [^\n]*\nbegin\n\s*select \* into me from public\._firm_society_admin\(\);/.test(fn(up2, f)));
ok('no society id is taken from a society Admin', !/society_firm_\w+\([^)]*p_society/.test(up2));
for (const f of ['firm_create_society', 'firm_invite_resend', 'firm_my_desk']) ok(`${f}: the firm owner only`, /public\._firm_owner\(\)/.test(fn(up2, f)));
ok('the role rule knows no admin', !/'admin'/.test(fn(up2, '_firm_link_role')) && /'viewer'/.test(fn(up2, '_firm_link_role')));
ok('only the mail carries the token', (up2.match(/v_token/g) ?? []).length === 3 && !/v_token/.test(fn(up2, 'firm_create_society') + fn(up2, 'firm_invite_resend')));
ok('the window is set by the server', /v_until timestamptz := now\(\) \+ interval '30 days'/.test(up2) && (sqlOnly(up2).match(/setup_until\s*=(?!\s*null)/g) ?? []).length === 0);

// ── migration 214: the summary and the staff ──
const up4 = read('supabase/migrations/214_firm_staff_and_overview.sql'), down4 = read('supabase/migrations/214_firm_staff_and_overview_down.sql');
const words4 = [...new Set([...sqlOnly(up4).matchAll(/'error', '(\w+)'/g)].map((m) => m[1]))];
ok(`every refusal of 214 has its own sentence (${words4.length})`, words4.length >= 8 && words4.every((w) => LINKS.includes(`case '${w}'`)), words4.filter((w) => !LINKS.includes(`case '${w}'`)).join());
const made4 = [...up4.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]);
ok('214 down restores the two replaced functions and drops every new one', made4.length > 15 && made4.every((f) => (['claim_outbox', 'firm_mfa_enroll'].includes(f) ? new RegExp(`create or replace function public\\.${f}\\b`) : new RegExp(`drop function if exists public\\.${f}\\(`)).test(down4)), made4.filter((f) => !down4.includes(f)).join());
ok('214 down gives back exactly 212 and 211', fn(down4, 'claim_outbox') === fn(up2, 'claim_outbox') && fn(down4, 'firm_mfa_enroll') === fn(up, 'firm_mfa_enroll'));
for (const f of ['firm_staff_list', 'firm_staff_invite', 'firm_staff_invite_cancel', 'firm_staff_set_active', 'firm_staff_set_access', 'firm_staff_reset_2fa']) ok(`${f}: the firm owner only`, /public\._firm_owner\(\)/.test(fn(up4, f)));
for (const f of ['firm_staff_set_active', 'firm_staff_set_access', 'firm_staff_reset_2fa']) ok(`${f}: only staff of that owner's firm`, /public\._firm_staff_of\(u, p_user_id\)/.test(fn(up4, f)));
ok('… never an owner', /x\.role = 'staff'/.test(fn(up4, '_firm_staff_of')) && !/role = 'owner'|'owner'\)/.test(up4.replace(/u\.role = 'owner'/g, '')));
ok('the summary reads no amount and no narration', !/amount|narration|debitAccount|creditAccount|voucherNo/i.test(sqlOnly(fn(up4, 'firm_society_overview'))));
ok('the login screen tells a reset user to sign in again', /firm_sign_in_again/.test(up4) && /firm_sign_in_again/.test(read('src/lib/firm/api.ts')));
ok('/firm draws its own confirm dialog (it is outside AppDataShell)', /confirmAction\(/.test(read('src/components/firm/FirmStaff.tsx')) && /<ConfirmHost \/>/.test(read('src/pages/FirmHome.tsx')));
const { planLine } = await imp('src/lib/firm/overview.ts'); const at = Date.parse('2026-12-19T00:00:00Z');
ok('plan line: none / trial running / just over / ended / no end', planLine(null, null, null) === null && planLine('trial', 'trialing', '2026-12-30T00:00:00Z', at).text.includes('30/12/2026')
  && planLine('trial', 'trialing', '2026-12-17T00:00:00Z', at).warn && planLine('plus', 'active', '2026-11-01T00:00:00Z', at).warn && !planLine('legacy', 'active', null, at).warn);

// ── a firm is not offered a delete ──
const css = read('src/index.css');
ok('trash buttons are hidden from a firm, unsaved form lines are not', /\[data-firm\] button:has\(\.lucide-trash2[^{]*:not\(\[data-unsaved-row\]\)/.test(css) && /\[data-firm\] button\[data-delete\]/.test(css) && /toggleAttribute\('data-firm', isFirm\)/.test(read('src/components/firm/FirmGuard.tsx')));
const { Trash2 } = await import('lucide-react'); const { renderToStaticMarkup } = await import('react-dom/server'); const { createElement } = await import('react');
ok('the icon still carries the class the rule looks for', /lucide-trash-?2/.test(renderToStaticMarkup(createElement(Trash2))));
const formFiles = ['pages/PurchaseManagement.tsx', 'pages/SaleManagement.tsx', 'pages/consumer/PurchaseOrders.tsx', 'pages/consumer/RetailCounter.tsx', 'pages/marketing/AgencyOps.tsx', 'pages/Members.tsx'];
ok('lines of an unsaved sale, purchase, order, cart, bill and nominee list can be removed', formFiles.every((f) => read('src/' + f).includes('data-unsaved-row')));

// A later migration may not quietly undo the two things that keep firms out.
for (const f of readdirSync(dir).filter((x) => /^\d{3}_/.test(x) && Number(x.slice(0, 3)) > 211 && !x.includes('_down')).sort()) {
  const sql = read(`supabase/migrations/${f}`).replace(/--.*$/gm, '');
  for (const m of sql.matchAll(/create table (?:if not exists )?public\.(\w+)\s*\((.*?)\n\);/gs)) if (/\bsociety_id\b/.test(m[2])) ok(`${f}: ${m[1]} has the firm delete guard`, sql.includes(`_firm_guard_table('${m[1]}')`));
  for (const h of ['get_current_society_id', 'current_user_society_ids', 'custom_access_token_hook']) if (new RegExp(`function public\\.${h}\\b`).test(sql)) ok(`${f}: ${h} keeps the firm gate`, /_firm_(open|session)_society/.test(fn(sql, h)));
}
console.log(`\nfirm-workspace: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
