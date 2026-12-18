// A society never loses its last active admin, and a one-admin society can undo its own year lock (2026-12-18:
// a live society's only admin locked the year, could not unlock it, then switched off their own login).
// The SQL itself is exercised against a real Postgres by scripts/db-harness/tests/h-209-last-admin.mjs.
// Run: node scripts/test-last-admin-guard.mjs
import { readFileSync } from 'node:fs';
import { removesLastAdmin, isLastAdminRefusal } from '../src/lib/lastAdmin.ts';
import { unlockAction, canApproveUnlock } from '../src/lib/dualControlUnlock.ts';
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };

const A = { id: 'a', role: 'admin', isActive: true }, B = { id: 'b', role: 'admin', isActive: true };
const off = { role: 'admin', isActive: false };
ok(removesLastAdmin([A], 'a', off), 'only admin: switching off is refused');
ok(removesLastAdmin([A], 'a', { role: 'viewer', isActive: true }), 'only admin: demotion is refused');
ok(removesLastAdmin([A, { ...B, isActive: false }], 'a', off), 'an inactive second admin does not count');
ok(removesLastAdmin([A, { id: 's', role: 'secretary', isActive: true }], 'a', off), 'a secretary does not count');
ok(!removesLastAdmin([A, B], 'a', off), 'two active admins: allowed');
ok(!removesLastAdmin([A], 'a', { role: 'admin', isActive: true }), 'editing the name of the only admin: allowed');
ok(!removesLastAdmin([A, { id: 'v', role: 'viewer', isActive: true }], 'v', { role: 'viewer', isActive: false }), 'switching off a viewer: allowed');
ok(!removesLastAdmin([{ ...A, isActive: false }], 'a', { role: 'viewer', isActive: false }), 'an already inactive admin is not the last one');
ok(isLastAdminRefusal('last_admin: the only active admin…') && !isLastAdminRefusal('network') && !isLastAdminRefusal(undefined), 'server refusal recognised');

ok(unlockAction({ locked: true, activeAdmins: 1 }, 'a') === 'self', 'one admin → may unlock alone');
ok(unlockAction({ locked: true, requestedBy: 'a', activeAdmins: 1 }, 'a') === 'self', 'one admin with an old request → not stuck waiting');
ok(unlockAction({ locked: true, requestedBy: 'a', activeAdmins: 2 }, 'a') === 'awaiting', 'two admins → still needs the other');
ok(unlockAction({ locked: true, requestedBy: 'a' }, 'a') === 'awaiting', 'count unknown → the two-admin flow');
ok(unlockAction({ locked: false, activeAdmins: 1 }, 'a') === 'none' && !canApproveUnlock({ locked: true, requestedBy: 'a', activeAdmins: 1 }, 'a'), 'unlocked → none; "self" is not an approval');

const um = read('src/pages/UserManagement.tsx');
const save = um.slice(um.indexOf('const handleSave = async'), um.indexOf('const toggleActive = async'));
const toggle = um.slice(um.indexOf('const toggleActive = async'), um.indexOf('const handleResetMfa'));
ok(save.indexOf('removesLastAdmin(') > 0 && save.indexOf('removesLastAdmin(') < save.indexOf('app_update_society_user_email'), 'edit: checked before the email change is sent');
ok(toggle.indexOf('removesLastAdmin(') > 0 && toggle.indexOf('removesLastAdmin(') < toggle.indexOf('apply(newVal)'), 'switch: checked before the screen changes');
ok(toggle.indexOf('await confirmAction(') > 0 && toggle.indexOf('await confirmAction(') < toggle.indexOf('apply(newVal)'), 'switching off your own login asks first');
ok(toggle.indexOf('apply(!newVal)') < toggle.indexOf('if (lastAdmin)'), 'a server refusal puts the switch back, then explains');

const ss = read('src/pages/SocietySetup.tsx');
const self = ss.slice(ss.indexOf('const handleSelfUnlock'), ss.indexOf('const handleRequestUnlock'));
ok(self.indexOf("rpc('unlock_fy_single_admin'") > 0 && self.indexOf("rpc('unlock_fy_single_admin'") < self.indexOf('updateSociety('), 'the screen unlocks only after the server did');

const sql = read('supabase/migrations/209_last_admin_guard.sql');
ok(/before update or delete on public\.society_users\s+for each row when \(current_user = 'authenticated'\)/.test(sql), 'trigger fires for app logins only');
ok(/if v_admins <> 1 then raise exception 'unlock_fy:second_admin_exists'/.test(sql) && /insert into public\.audit_log/.test(sql), 'server re-counts the admins and records the reason');
ok(/revoke execute on function public\.unlock_fy_single_admin\(text\) from public, anon;/.test(sql), 'not callable without a login');

console.log(`last-admin guard: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
