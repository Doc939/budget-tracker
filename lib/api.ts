import type { SupabaseClient } from '@supabase/supabase-js';
import type { GroupSummary, Snapshot } from './types';
export type Action = 'list_groups' | 'create_group' | 'get_group' | 'invite_member' | 'accept_invite' | 'revoke_invite' | 'update_member' | 'leave_group' | 'update_group' | 'save_entry' | 'archive_entry' | 'save_plan_item' | 'archive_plan_item' | 'activate_plan_item' | 'add_payment' | 'void_payment' | 'add_settlement' | 'void_settlement' | 'save_goal' | 'archive_goal' | 'add_contribution' | 'void_contribution' | 'save_debt' | 'archive_debt' | 'add_debt_payment' | 'void_debt_payment' | 'add_offset' | 'void_offset' | 'close_month' | 'void_month_closing' | 'delete_entry' | 'restore_entry';
export async function rpc<T = Snapshot>(client: SupabaseClient, action: Action, payload: Record<string, unknown> = {}): Promise<T> {
  // The ID belongs to the logical HTTP request, and remains in its body during
  // transport retries. Callers explicitly retrying an operation can supply it too.
  const idempotentMutation = action === 'add_payment' || action === 'add_settlement' || action === 'add_contribution' || action === 'save_plan_item' || action === 'archive_plan_item' || action === 'activate_plan_item' || action === 'save_debt' || action === 'add_debt_payment' || action === 'add_offset' || action === 'close_month';
  const requestPayload = idempotentMutation && !Object.hasOwn(payload, 'request_id') ? { ...payload, request_id: globalThis.crypto.randomUUID() } : payload;
  const { data, error } = await client.rpc('budget_rpc', { p_action: action, p_payload: requestPayload });
  if (error) throw new Error(error.message);
  return data as T;
}
export const listGroups = (client: SupabaseClient) => rpc<GroupSummary[]>(client, 'list_groups');
export const getGroup = (client: SupabaseClient, group_id: string) => rpc<Snapshot>(client, 'get_group', { group_id });
