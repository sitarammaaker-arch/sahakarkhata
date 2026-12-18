# Migration 211 (Firm Workspace, phase 1): security review

Reviewed 2026-12-19 against `supabase/schema/production-schema.txt` (production, up to migration 210) and the production
definitions of the 14 functions whose stored text differs from the repository's.

## The surface, recounted

| | Count |
|---|---|
| RLS policies on public tables | 460 |
| … that decide the tenant through `get_current_society_id` / `current_user_society_ids` | 422 |
| … that do not | 38 |
| `storage.objects` policies (7 of 8 use `current_user_society_ids`; 1 is the member portal's own photo) | 8 |
| public functions | 217 |

The 38 others: 20 RESTRICTIVE branch policies (they only narrow), 9 that need `is_society_admin` / `is_society_user_manager`,
1 that shows a login its own `society_users` row, and 8 public or platform-admin ones (blog views, catalog, error log,
feedback, leads, platform admins). None can open a society to a firm.

## The 18 functions that look the user up by email, and the token hook

"No row" means: a firm user has no row in `society_users`, so the lookup finds nothing.

| Function | What a firm user gets | Changed in 211 |
|---|---|---|
| `get_current_society_id` | The open society, only through the gate; otherwise nothing or an error | **Yes**: gate added after the unchanged lookup |
| `current_user_society_ids` | Same | **Yes**: same |
| `get_current_user_role` | NULL (no row). No policy and no function uses it | No |
| `is_society_admin` | false (no row) | No |
| `is_society_user_manager` | false (no row) | No |
| `app_add_society_user` | Refused: needs `is_society_user_manager` | No |
| `app_reset_society_user_password` | Refused: needs `is_society_admin` | No |
| `app_update_society_user_email` | Refused: needs `is_society_admin`. A society admin cannot move a user onto a firm's email (trigger) | No |
| `app_register_admin` | Not callable from the app; `register_society` uses it and it refuses an email that already has a login | No |
| `app_set_my_password` | Changes only the caller's own password; needed for "forgot password" | No |
| `approve_voucher` | Refused: accountant and auditor are not approver roles (`not_an_approver` / `role_cannot_write`) | No |
| `reject_voucher` | Refused, same rule | No |
| `save_pending_voucher` | Writing link: works in the open society. The maker is recorded by email from the token. Audit link: refused | No |
| `merge_accounts` | Refused: needs `jwt_can_delete` (admin / secretary) | No |
| `sync_account_opening_event` | Refused when it would change an opening balance (`firm_opening_refused`) | **Yes**: one line |
| `audit_log_stamp_actor` | Stamps the firm user's name and firm. Before, the name sent by the browser would have been kept | **Yes** |
| `request_email_verification` | `not_staff`; nothing is sent. The banner is hidden for firm users | No |
| `tg_notify_fy_unlock` | Cannot fire: it needs a change to `society_settings`, which is admin-only. It mails society admins only | No |
| `custom_access_token_hook` | `firm_user`, always `mfa_pending` until this session passes 2FA, and a society + role only while the link is live. Never `admin` | **Yes**: own block, see below |

### The token hook, because every login depends on it
- The society lookup is unchanged and runs first. The firm block runs only when it found no active society user.
- The firm block has its own exception handler. With the firm tables deliberately broken, a society login still got the
  same token, and a firm login got no role and no society (tested).
- The "a firm always owes 2FA" rule is decided inside the hook, not in `_mfa_enrolled()`. An error there would have marked
  every login as owing a code and locked out every society.

### Other functions a client can call without a tenant check (pre-existing)
`posting_service_on`, `voucher_docs_limit_bytes` and `voucher_docs_used_bytes` answer for any society id a signed-in user
passes: a yes/no and two sizes, no names or books. Not changed here.

## Proof: plan section 5

`scripts/db-harness/tests/h-211-firm-workspace.mjs`, run on a throwaway local database: 151 passed, 0 failed.

| # | Check | Result |
|---|---|---|
| 1 | Every tenant table (128), society not linked | 0 rows read, updated, deleted or inserted |
| 2 | Same, second society linked but not open | 0 rows. Inside the open society the firm reads exactly what its accountant reads |
| 3 | Two tabs: voucher, sale, purchase, direct row, update, read; three token / tab combinations | All refused with an error; no row written anywhere |
| 4 | Link ended, staff access removed, user or firm switched off, 2FA session gone, with the SAME token | Refused at once |
| 5 | Audit link: every table and three posting calls. Either link: 17 admin actions | Refused |
| 6 | Switch off | Firm refused at once; the society's accountant unaffected |
| 7 | 8 kinds of society login, 1,057 results before and after 211; 20,000 vouchers | Identical; same speed |
| 8 | This document | |

Also: apply, apply again, undo, apply again leaves no difference in the schema description.

## What this does not prove
- The database was rebuilt from the committed snapshot with synthetic rows, not from a production backup. The comparison
  with production showed 5 differences, all formatting of the same expression. Views and the `pay_*` schemas are not in the
  snapshot; `pay_*` is not reachable through the API and takes its tenant from `get_current_society_id`.
- The browser check used a small local stand-in for the API, not Supabase itself.
- That Supabase Storage passes `x-society-id` on to the policies has not been seen on a real project. If it does not, a firm
  user cannot open bills or photos; nothing leaks.
- The Edge Function refusals were checked by reading and by a static test, not by calling deployed functions.

## Rules for later migrations
- A new table with `society_id` must call `select public._firm_guard_table('<table>');`, or a firm could delete its rows.
- Whoever rewrites the two helpers or the token hook must keep the firm gate.

`npm run test:firm-workspace` fails on either.
