export type Recurrence = 'once' | 'weekly' | 'monthly' | 'quarterly' | 'semiannual' | 'yearly';
export type Visibility = 'private' | 'group';
export interface Group { id: string; name: string; currency: string; created_by: string; created_at: string }
export interface Member { id: string; user_id: string | null; name: string; role: 'owner' | 'manager' | 'member'; status: 'invited' | 'active' | 'inactive'; joined_at?: string; left_at?: string }
export interface Share { member_id: string; amount_cents: number }
export interface ScheduledInstallment { id: string; date: string; amount_cents: number }
export interface MembershipPeriod { member_id: string; joined_at: string; left_at: string | null }
export interface Entry {
  id: string; owner_member_id: string; kind: 'income' | 'expense'; scope: 'personal' | 'shared';
  title: string; category: string; notes: string; visibility: Visibility; amount_cents: number;
  date: string; recurrence: Recurrence; end_date: string | null; installment_count: number;
  shares: Share[]; allocation_mode?: 'selected' | 'all'; reference?: string; payment_schedule?: ScheduledInstallment[]; archive_reason?: 'manual' | 'paid'; archived_at: string | null; version: number; created_at: string;
}
export interface PlanItem extends Entry { updated_at: string }
export interface Payment { id: string; entry_id: string; occurrence_id?: string; member_id: string; amount_cents: number; date: string; period: string; created_at: string; voided_at?: string | null }
export interface Settlement { id: string; from_member_id: string; to_member_id: string; amount_cents: number; date: string; created_at: string; voided_at?: string | null; debt_ref?: string | null; recorded_by?: string }
/** Rest eines Monats je Mitglied. Positiv: kommt in den Folgemonat, negativ: wird dort abgezogen. */
export interface MonthClosing { id: string; member_id: string; month: string; rest_cents: number; contribution_id?: string | null; created_at: string }
export interface Debt { id: string; debtor_member_id: string | null; debtor_name: string | null; creditor_member_id: string | null; creditor_name: string | null; amount_cents: number; date: string; due_date: string | null; reason: string; notes: string; visibility: 'group' | 'private'; linked_entry_id: string | null; archived_at: string | null; version: number; created_at: string; created_by: string }
export interface Offset { id: string; member_a: string; member_b: string; amount_cents: number; date: string; items: { ref: string; amount_cents: number }[]; created_by: string; created_at: string; voided_at: string | null }
export interface DebtPayment { id: string; debt_ref: string; amount_cents: number; date: string; recorded_by: string; created_at: string; voided_at: string | null }
export interface GoalMonthlyPlan { mode: 'equal' | 'custom'; member_ids: string[]; monthly_amounts: Share[] }
export interface Goal { id: string; name: string; target_cents: number; due_date: string | null; monthly_plan?: GoalMonthlyPlan | null; linked_entry_id?: string | null; cycle_period?: string | null; carryover_cents?: number; cycle_finished?: boolean; archived_at: string | null; version: number }
export interface Contribution { id: string; goal_id: string; member_id: string; amount_cents: number; date: string; type?: 'monthly' | 'special'; cycle_period?: string | null; created_at: string; voided_at?: string | null }
export interface Activity { id: string; actor_member_id: string; action: string; entity_id: string | null; created_at: string; changed_fields?: string[] }
export interface Invite { id: string; member_id: string; expires_at: string; used_at: string | null; revoked_at: string | null }
export interface Snapshot { group: Group; me: string; members: Member[]; membership_periods?: MembershipPeriod[]; entries: Entry[]; plan_items?: PlanItem[]; payments: Payment[]; settlements: Settlement[]; goals: Goal[]; contributions: Contribution[]; activity: Activity[]; invites: Invite[]; revision: number; debts?: Debt[]; offsets?: Offset[]; debt_payments?: DebtPayment[]; month_closings?: MonthClosing[] }
export interface GroupSummary extends Group { role: Member['role']; member_id: string }
export interface Occurrence { entry_id: string; occurrence_id?: string; period: string; date: string; amount_cents: number; shares: Share[]; installment: number; installment_count: number }
export interface MemberBudget { member_id: string; income: number; expenses: number; shared: number; reserved: number; planned_remaining: number; cashflow: number; balance: number }
export interface MonthSummary { month: string; income: number; expenses: number; reserved: number; planned_remaining: number; cashflow: number; members: MemberBudget[]; occurrences: Occurrence[] }
export interface Transfer { from_member_id: string; to_member_id: string; amount_cents: number }
