# Migration 212 (Firm Workspace, phase 2): security review

Reviewed 2026-12-19. Builds on [211](FIRM-WORKSPACE-211-REVIEW.md). 212 lets a society link and remove a firm, and lets a
firm set up a new society whose office-bearer becomes the Admin.

## Who can make a link

| Way in | Who | What proves it |
|---|---|---|
| `society_firm_link(code, kind, consent version)` | An active Admin, 2FA done, for the society that Admin is signed in to | `_firm_society_admin()`. No society id is taken from the caller |
| `society_invite_accept(token, …, keep firm)` | The office-bearer of a society the firm set up | A 192-bit token sent only to that email. A firm's own session is refused even with the token |
| `firm_create_society(…)` | A firm owner, 2FA done, switch on | Makes only a NEW society, with a 30-day setup link, not an approved one |
| `firm_admin_link(…)` (211) | Us, in the SQL Editor | No API role can call it |

There is no search by society name or firm name. A wrong firm code is counted: after 10 in an hour, even a right one is refused.

## The exception to 211's opening-balance block

`_firm_in_setup(society)` is the only thing that opens it. All of these must hold on that very request:
- 211's whole gate: firm token, 2FA in this session, switch on, live link, token = session = tab.
- The link still carries `setup_until`, and that time has not come.
- The society has no user at all.

The moment the office-bearer joins, or the time passes, the same token is refused. Nothing else opens in the window: delete,
FY lock, settings, users and a longer window were tried and refused.

After the window the link's role is `viewer`. One table, `audit_objections`, lets any role of a society write, so a trigger
refuses a view-only firm there.

## The invitation token
- No function returns it. The invitation keeps its hash only.
- It sits in `notification_outbox` until the mail is sent. That table has no policy, so no client can read it. The society's
  email log shows no payload.
- 7 days, one use. A new invitation kills the earlier link and takes back an earlier mail that was not sent yet.
- At most 3 mails a day per society, and at most 5 societies waiting per firm. Names with a link, `<`, `>` or a line break are refused.

## Functions of 211 and 143 that were replaced

| Function | Change |
|---|---|
| `_firm_session_society`, `firm_open_society` | The role comes from `_firm_link_role()`. Same answer as before for every link without `setup_until` |
| `_firm_refuse_opening`, `sync_account_opening_event` | The setup exception |
| `firm_my_status` | Says whether the open society is in setup, so the page can be shown |
| `claim_outbox` | The invitation may go to an address that is not proved yet, like `user_invite` |

The token hook and the two society helpers are not touched, so a society login gets what it got before.

## Proof

| Test | Result |
|---|---|
| `h-211-firm-workspace.mjs`, all checks of plan section 5, with 212 in place | 151 passed |
| `h-212-firm-links.mjs`, the new paths | 113 passed |
| Apply, apply again, undo, undo again, apply | The schema description is the same each time |

`h-212` includes: ten kinds of caller that are not the society's Admin (a firm with a forged admin role among them); every
tenant table against a view-only firm; removal with the same token; the token searched for in everything the firm can read.

The screens were run in a browser against a small local stand-in for Supabase: link, set up a society, opening balances,
invitation, removal.

## What this does not prove or prevent
- **A firm can name its own second email as the office-bearer** and so become Admin of a society it made itself. Software
  cannot tell who reads an email. It cannot reach an existing society this way. The pilot terms must forbid it.
- `bearer_email` tells a firm that an email cannot be invited, which usually means it has a login. Registration already
  tells this to anyone. The firm is known to us and signed in with 2FA.
- The mail itself was rendered in a test, not sent.
- The consent wording is `draft-1` and has not been checked by a CA or lawyer.
- The database was rebuilt from the committed schema snapshot, not from a production backup.

## Rules for later migrations
Those of 211, and: anything that decides what a firm may do must ask `_firm_link_role()`, not `firm_society_links.kind`.
