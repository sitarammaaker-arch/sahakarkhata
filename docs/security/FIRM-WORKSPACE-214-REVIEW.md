# Migration 214 (Firm Workspace, phase 3): security review

Reviewed 2026-12-19. Builds on [211](FIRM-WORKSPACE-211-REVIEW.md) and [212](FIRM-WORKSPACE-212-REVIEW.md). 214 gives a firm
a summary of its societies and lets the firm owner manage staff. The gate of 211 (which society may be read or written) is
not touched.

## The summary crosses societies on purpose
`firm_society_overview()` is the one place where a firm login reads more than the open society. It returns, for each live
link the caller may open: name, kind, role, last entry day, entries this month, waiting approvals, open objections, plan and
its end date. No amount, narration, account or person. It needs 2FA passed in this session and the switch on. A staff user
gets only the societies the owner gave them.

## Staff

| Action | Who | Limits |
|---|---|---|
| Invite, invite again, withdraw | Firm owner, 2FA done, switch on | 10 staff with waiting invitations; 3 mails a day per address, 20 per firm. Counted in `firm_log`, so withdrawing does not reset the count |
| Give or take a society | Same | Only live links of the owner's own firm |
| Switch off, on | Same | Off ends every open session at once |
| Start 2FA over | Same | See below |
| Accept an invitation | Whoever holds the token from the mail | 7 days, one use |

- Every owner action finds its target through `_firm_staff_of()`: same firm, role staff. It never finds an owner, so an owner
  cannot be switched off or reset from the app. No function sets a role.
- Nothing is written to `firm_users` before the invited person accepts. A firm cannot occupy somebody's address.
- The token is in the mail only. `firm_staff_invites` keeps its hash; `notification_outbox` has no policy for clients.
- An address with any login on the site is refused. As with 212, this tells the owner that the address is in use.

## 2FA reset
The owner may reset a staff user's 2FA (founder 2026-12-19). It removes the authenticator and recovery codes and ends the
sessions. `firm_mfa_enroll` then accepts a new authenticator only in a login made after the reset (`auth.sessions.created_at`),
so a browser still signed in on the lost phone cannot set up its own. The password is still needed.

## Functions that were replaced

| Function | Change |
|---|---|
| `firm_mfa_enroll` (211) | The check above. Same answer as before for a user who was never reset |
| `claim_outbox` (212) | `firm_staff_invite` may go to an address that is not proved yet |

## Proof

| Test | Result |
|---|---|
| `h-211-firm-workspace.mjs`, with 212 and 214 in place | 151 passed |
| `h-212-firm-links.mjs`, with 214 in place | 113 passed |
| `h-214-firm-staff.mjs` | 75 passed |
| Apply, apply again, undo, undo again, apply | The schema dump is the same each time |
| Summary with 50,000 vouchers in one society | under 50 ms on the local database |

The screens were run in a browser against the same local database: summary, invitation, first 2FA, giving societies, 2FA
reset, the old session refused, the new login accepted.

## What this does not prove or prevent
- An owner can invite a second address of their own as "staff". It gives them nothing they did not have.
- Whoever controls a staff user's mailbox can reset the password. With a 2FA reset at the same time they get in. The screen
  tells the owner to speak to the person first.
- The invitation mail was rendered in a test, not sent.
- The database was rebuilt from the committed schema snapshot, not from a production backup.
