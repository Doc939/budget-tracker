# Sakinly Budget – Backend contract

Authoritative implementation: `lib/types.ts`, `lib/domain.ts`, `db/schema.sql`. All amounts are **integer cents**, all user-entered dates `YYYY-MM-DD`, accounting periods `YYYY-MM`. EUR only. The browser gets public connection configuration from `/api/config`; no privileged backend key is necessary.

## RPC

`rpc<T>(supabaseClient, action, payload)` wraps `public.budget_rpc(p_action,p_payload)` and throws translated database messages. Supabase Auth supplies `auth.uid()`. The database checks current active membership on every request, including direct calls which bypass the UI.

Unless specified, payload includes `group_id`, mutation returns the **redacted Snapshot** defined in `lib/types.ts`. Financial changes lock the group's row; stale entry/goal versions fail rather than overwriting someone else's work. Private detail redaction happens in the database, before network delivery and export.

| Action | Additional payload | Result / rule |
| --- | --- | --- |
| `list_groups` | none | `GroupSummary[]` for actor's active groups |
| `create_group` | `name, member_name, currency:'EUR'` | Snapshot; creator becomes owner |
| `get_group` | none | Snapshot |
| `update_group` | `name` | Owner only |
| `invite_member` | `name` or existing unclaimed `member_id` | `{snapshot,token}`; owner only; raw token returned once |
| `accept_invite` | `token` (no group_id) | Snapshot; one claim only; authenticated user cannot occupy a second slot in the same group |
| `revoke_invite` | `invite_id` | Owner only |
| `update_member` | `member_id,name?,status?,role?` | Own name; only owner can activate/deactivate members or assign/remove the `manager` role on active non-owner members; no reassignment of user IDs |
| `leave_group` | none | `{left:true}`; owner cannot leave |
| save_entry | entry:{id?,version?,target_member_id?,kind,scope,title,category,notes,visibility,amount_cents,date,recurrence,end_date?,installment_count,allocation_mode?,shares} | target_member_id is allowed only when an owner/manager creates a new personal entry for an active group member; DB assigns and preserves owner_member_id. Owners/managers may edit another member's personal entry without reassigning it; private entries preserve their description and visibility server-side. Owners/managers may edit shared expenses and shares. Shared entries remain group-visible expenses.
| `archive_entry` | `entry_id,version` | Creator, or owner/manager for shared; recurring templates stop after current month; once/instalment obligations and history remain |
| `delete_entry` | `entry_id,version` | Creator, or owner/manager for shared; only without active payments or links, and not for recurring entries or instalment plans that started before the current month |
| `restore_entry` | `entry_id` | Brings back a deleted entry or undoes an archive that has not taken effect yet |
| `close_month` | `month,rest_cents,goal_id?` | Actor's own month; carries the rest over, or books it as one contribution to the goal. Replaces an earlier closing of the same month |
| `void_month_closing` | `closing_id` | Own closing only; also voids its contribution |
| `add_payment` | `entry_id,amount_cents,date,period` | Actor's payment to supplier / receipt of income; bounded by period outstanding; no recording on behalf of someone else |
| `void_payment` | `id` or `payment_id` | Original payer only; retained with `voided_at` |
| `add_settlement` | `to_member_id,amount_cents,date` | Actor pays another member; this is not supplier payment. With `from_member_id` set, the actor confirms money they received; `to_member_id` must then be the actor |
| `void_settlement` | `id` or `settlement_id` | Original sender, or the member who recorded it |
| `save_goal` | `goal:{id?,version?,name,target_cents,due_date?,monthly_plan?,linked_entry_id?,cycle_period?}` | Shared goal; recurring reserve plans link to one active recurring shared expense. The server derives the next unpaid cycle, amount and due date. |
| `archive_goal` | `goal_id,version?` | Preserves contributions |
| `add_contribution` | `goal_id,amount_cents,date,type?,cycle_period?` | Actor's reservation; linked plans require the current cycle token and accept monthly contributions only from selected members. Sonderzahlungen may be entered by any active member. |
| `void_contribution` | `id` or `contribution_id` | Original contributor only |

For shared entries, `allocation_mode:'selected'` stores fixed `shares:[{member_id,amount_cents}]` which must sum exactly to the expense total. New selected allocations require active members; an unchanged historical allocation can retain inactive members during descriptive edits. Zero-cent remainder shares are valid. Equal/percentage splits are translated into exact cents by `splitEqual` / `splitWeighted` before saving. Legacy entries without a mode are treated as selected. `allocation_mode:'all'` stores no fixed shares and divides every occurrence equally among members whose recorded membership period includes that occurrence's due date. A new member joins these allocations starting with due dates on or after `joined_at`; leaving or rejoining preserves earlier periods. The Snapshot includes the private group's `membership_periods` for this calculation. Paid entries and recurring/instalment series started in a previous Berlin budget month permit descriptive/privacy edits, but lock economic fields to preserve historical calculations. To alter a future recurring amount, archive the old template after the current month and create the replacement starting next month. The group owner can maintain shared expenses after their creator leaves; personal entries remain assigned to their owner; owner/manager edits do not reveal private details.

Only the group owner can promote an active member to `manager` or remove that role. A manager can create a personal income or expense for an active group member by sending `target_member_id`; the resulting entry belongs to that member and activity still records the acting manager. Managers may edit another member's personal entries and manage shared expenses and their shares. For a private personal entry, the server preserves title, category, notes, visibility, kind and owner; the manager can edit financial and schedule fields without seeing private details. Managers cannot invite members, change group settings, roles or statuses, or record/cancel another member's payments. Private title/category/notes redaction is unchanged: a manager does not receive another member's private details in the returned Snapshot.

Invitation URLs use `/#invite=TOKEN` so the token is not in request URLs/server logs. Never persist raw tokens or include them in activity. Database stores only a SHA256 hash; expiration seven days; reissue revokes previous unused links; row locks make concurrent claims mutually exclusive. The link identifies a named slot, rather than a verified email recipient: anyone possessing the unclaimed link can claim it. After joining, use the account login (email/password) for other devices.

## Financial request replay protection

`add_payment`, `add_settlement` and `add_contribution` accept a UUID `request_id`. The app's `lib/api.ts` creates one when the caller has not supplied it; transport retries of that request keep the same body. An explicit retry through a new `rpc(...)` call must pass the original UUID to identify the same logical operation. A deliberately new booking uses a new UUID. The UI also blocks synchronous double clicks.

Linked reserve plans are allowed only for active recurring shared expenses without installments. A contribution is tagged with its current invoice `cycle_period`. A partial payment keeps the cycle open; the payment that fully settles it advances the plan to the next unpaid recurrence in the same transaction. Surplus reserve carries forward. Stale contribution forms are rejected. Payments and contributions from a prior cycle cannot be voided after the plan has moved forward, so the cycle cannot silently point at the wrong bill or lose its carryover.

`budget_private.financial_requests` stores a receipt scoped to `(group_id, actor_id, request_id)`, containing a SHA256 hash of the action and canonical JSONB payload excluding `request_id`. It stores no raw request body or invitation token. The group row lock serializes duplicate checks and financial writes. A successful replay with the same action/payload returns a fresh, permission-checked, redacted Snapshot without creating another payment, settlement or contribution. Reusing the ID for different data fails. Failed writes roll back their receipt; membership is checked before replay handling, so a deactivated member cannot use a receipt to regain access.

Legacy direct calls without `request_id` remain accepted and receive a new server-side UUID; they do not provide logical replay protection across separately submitted calls. Integrators must supply/reuse their UUID for that guarantee. Setup patch: `db/financial-idempotency.sql`, applied migration `budget_financial_idempotency`; regression cases `db/idempotency-tests.sql`. The test file's presence is not itself evidence of a successful run; actual results belong in the Vault status.

## Money rules

- **Plan**: monthly expected income − personal costs − assigned shared costs − that month's recorded goal reservations. Group expenses include each shared invoice once; per-member shares are a decomposition, not extra entries.
- **Cashflow**: actually recorded income receipts − own supplier payments − outgoing settlements + incoming settlements, filtered by payment date month. It is a change in cash, **not a bank balance**; no opening balance is claimed. Goal reservations are shown separately, because reserving money is not an external payment.
- **Debt**: supplier-funded part of a shared occurrence is distributed proportionally to the agreed shares using deterministic cent rounding. Balance = own supplier payments − own funded cost share + outgoing settlements − incoming settlements. Sum of all member balances is always zero. Positive means the member is owed money.
- Partial example: 90 € / three people, A pays 30 € to supplier → A +20 €, B −10 €, C −10 €; 60 € remains owed to supplier. When A pays all 90 €, balances become +60/−30/−30. A reimbursement to A reduces only member debt; it never pays the supplier invoice again.
- **Installments**: `amount_cents` is the total obligation, `installment_count>1` schedules monthly parts from `date`; `recurrence` must be `once`. Quotient/remainder totals are exact. Per-member installments are allocated successively from each member's remaining total shares, preserving both each invoice installment total and each member's original total commitment. Overall invoice and installment are never both charged to a month.
- Monthly/yearly due dates anchor to the original day; month end clamps to the last valid day and restores the original day in later months. End date inclusive. Instalments use their count rather than a separate end date. Archiving never erases a once/instalment obligation or its future payment schedule; it only stops endless monthly/yearly templates from the following month.
- An inactive member retains old entries, shares and balances. Personal endless monthly/yearly templates stop after the current Europe/Berlin budget month on departure/deactivation; reactivation does not silently restart them. Once/instalment obligations and agreed shared contracts remain. No new shared allocation may add an inactive member. Deactivation blocks access immediately, regardless of JWT expiry. Data is archived/voided rather than deleted.
- `visibility:'private'` hides title, category, notes and reference from other regular members; group owner and managers see and may edit these details (D05 revised 2026-12-01), while amount, type, date/schedule and member remain visible. Shared expense titles are shared. Activity includes actor, time, entity ID, action and safe `changed_fields` names, never historical private description values or raw invitation tokens.

## Domain helpers

`calculateMonth(snapshot,month) -> MonthSummary`; `occurrencesForMonth(entry,month,membershipPeriods?) -> Occurrence[]`; `entryOutstanding(snapshot,entry,period?) -> cents`; `occurrencePaid(snapshot,entryId,period)`; `memberBalances(snapshot) -> Record<memberId,cents>`; `settlementSuggestions(snapshot) -> Transfer[]`; `parseMoney(string)`, `formatMoney(cents,currency?)`, `currentMonth()`, `splitEqual(total,memberIds)`, `splitWeighted(total,[{member_id,weight}])`.

`entryOutstanding` without period returns full remaining obligation for installment/once entries; for endless recurring costs it returns current-month outstanding, not an invented total lifetime liability. All monthly summaries include inactive members' historical commitments.

## Storage and limits

Private relational groups, members and invitations enforce unique identity/claims. Group financial JSONB aggregate is transactional and locked during writes, intentionally simple for household scale. RLS enabled on every table; no direct table grants; only authenticated RPC access. Private definer dispatcher has fixed empty search path, independent `auth.uid()` validation and explicit access checks. Public RPC is invoker. No service-role key in client or application code.

Per actor 20 owned groups; group 50 member slots, 10,000 entry records, 20 MB aggregate; at most 20 invite issuances per hour/group; activity retains latest 1,000 generic action events. Entries/transactions and historical financial data are never silently trimmed. For larger scale, migrate transaction arrays into indexed normalized tables preserving the RPC contract.

Verification: financial regression cases in `lib/domain.test.ts`; DB auth/privilege/isolation/privacy tests in `db/security-tests.sql` use synthetic accounts in `BEGIN/ROLLBACK`, no passwords or real user data. These files describe checks, not a claim that checks have run.
