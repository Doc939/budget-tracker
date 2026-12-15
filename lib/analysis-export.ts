import { calculateMonth, currentMonth, freeMoney } from './domain';
import type { Member, Snapshot } from './types';

type MemberMonth = {
  person: string;
  plannedIncomeCents: number;
  plannedPersonalExpensesCents: number;
  plannedSharedExpenseShareCents: number;
  recordedReserveContributionsCents: number;
  plannedRemainingCents: number;
  carriedOverFromPreviousMonthCents: number;
  closingRestCents: number | null;
  recordedIncomeReceiptsCents: number;
  recordedSupplierPaymentsCents: number;
  recordedSettlementsSentCents: number;
  recordedSettlementsReceivedCents: number;
  recordedNetCashflowCents: number;
};

type AnalysisMonth = {
  month: string;
  household: {
    plannedIncomeCents: number;
    plannedExpensesCents: number;
    recordedReserveContributionsCents: number;
    plannedRemainingCents: number;
    recordedNetCashflowCents: number;
  };
  members: MemberMonth[];
};

const shiftMonth = (month: string, offset: number) => {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 15)).toISOString().slice(0, 7);
};

const memberLabel = (member?: Member) => {
  return member?.name?.trim() || 'Ehemaliges Mitglied';
};

export function buildAnalysisExport(snapshot: Snapshot, asOfMonth = currentMonth()) {
  const historyCutoff = shiftMonth(asOfMonth, -59);
  const datedItems = [
    ...snapshot.entries.map(item => item.date),
    ...snapshot.payments.filter(item => !item.voided_at).map(item => item.date),
    ...snapshot.settlements.filter(item => !item.voided_at).map(item => item.date),
    ...snapshot.contributions.filter(item => !item.voided_at).map(item => item.date),
  ];
  const earliestMonth = datedItems.map(date => date.slice(0, 7)).filter(month => /^\d{4}-\d{2}$/.test(month)).sort()[0] || asOfMonth;
  const fromMonth = earliestMonth < historyCutoff ? historyCutoff : earliestMonth < asOfMonth ? earliestMonth : asOfMonth;
  const throughMonth = shiftMonth(asOfMonth, 12);
  const historyTruncated = earliestMonth < historyCutoff;
  const entryById = new Map(snapshot.entries.map(entry => [entry.id, entry] as const));
  const memberById = new Map(snapshot.members.map(member => [member.id, member] as const));
  const monthRows: AnalysisMonth[] = [];

  for (let month = fromMonth; month <= throughMonth; month = shiftMonth(month, 1)) {
    const summary = calculateMonth(snapshot, month);
    const payments = snapshot.payments.filter(payment => payment.date.startsWith(month) && !payment.voided_at);
    const settlements = snapshot.settlements.filter(settlement => settlement.date.startsWith(month) && !settlement.voided_at);
    const contributions = snapshot.contributions.filter(contribution => contribution.date.startsWith(month) && !contribution.voided_at);
    const members = summary.members.map(budget => {
      const memberPayments = payments.filter(payment => payment.member_id === budget.member_id);
      const memberSettlements = settlements.filter(settlement => settlement.from_member_id === budget.member_id || settlement.to_member_id === budget.member_id);
      const memberContributions = contributions.filter(contribution => contribution.member_id === budget.member_id);
      const incomeReceiptsCents = memberPayments.filter(payment => entryById.get(payment.entry_id)?.kind === 'income').reduce((sum, payment) => sum + payment.amount_cents, 0);
      const supplierPaymentsCents = memberPayments.filter(payment => entryById.get(payment.entry_id)?.kind === 'expense').reduce((sum, payment) => sum + payment.amount_cents, 0);
      const settlementsSentCents = memberSettlements.filter(settlement => settlement.from_member_id === budget.member_id).reduce((sum, settlement) => sum + settlement.amount_cents, 0);
      const settlementsReceivedCents = memberSettlements.filter(settlement => settlement.to_member_id === budget.member_id).reduce((sum, settlement) => sum + settlement.amount_cents, 0);

      return {
        person: memberLabel(memberById.get(budget.member_id)),
        plannedIncomeCents: budget.income,
        plannedPersonalExpensesCents: budget.expenses,
        plannedSharedExpenseShareCents: budget.shared,
        recordedReserveContributionsCents: memberContributions.reduce((sum, contribution) => sum + contribution.amount_cents, 0),
        plannedRemainingCents: budget.planned_remaining,
        carriedOverFromPreviousMonthCents: freeMoney(snapshot, month, budget.member_id, summary).carry,
        closingRestCents: freeMoney(snapshot, month, budget.member_id, summary).closing?.rest_cents ?? null,
        recordedIncomeReceiptsCents: incomeReceiptsCents,
        recordedSupplierPaymentsCents: supplierPaymentsCents,
        recordedSettlementsSentCents: settlementsSentCents,
        recordedSettlementsReceivedCents: settlementsReceivedCents,
        recordedNetCashflowCents: budget.cashflow,
      };
    });

    monthRows.push({
      month,
      household: {
        plannedIncomeCents: summary.income,
        plannedExpensesCents: summary.expenses,
        recordedReserveContributionsCents: summary.reserved,
        plannedRemainingCents: summary.planned_remaining,
        recordedNetCashflowCents: summary.cashflow,
      },
      members,
    });
  }

  const currentSummary = calculateMonth(snapshot, asOfMonth);
  return {
    format: 'budget-tracker-analysis-v1',
    generatedAt: new Date().toISOString(),
    currency: snapshot.group.currency,
    range: { fromMonth, throughMonth, historyTruncated },
    definitions: {
      plannedAmounts: 'Monatliche Fälligkeiten aus den gespeicherten Einnahmen, Ausgaben und Wiederholungen.',
      plannedRemaining: 'Geplante Einnahmen minus persönliche und gemeinsame Ausgabenanteile und erfasste Rücklagenbeiträge.',
      monthClosing: 'Übertrag aus dem Vormonat und selbst eingetragener Rest; in plannedRemaining nicht enthalten.',
      recordedNetCashflow: 'Erfasste Einnahmen, Anbieterzahlungen und interne Ausgleiche; kein Bankkontostand.',
      sharedBalance: 'Aktueller interner Saldo aus gemeinsamen Anbieterzahlungen und Ausgleichen; positiver Betrag bedeutet Guthaben.',
      privacy: 'Enthält Monatsbeträge und Mitgliedsanzeigenamen. Keine Buchungstitel, Kategorien, Notizen, Eintrags-IDs, Gruppen-IDs oder Kontodaten. Wird nur heruntergeladen und nicht automatisch übertragen.',
    },
    currentSharedBalances: currentSummary.members.map(budget => ({
      person: memberLabel(memberById.get(budget.member_id)),
      balanceCents: budget.balance,
    })),
    months: monthRows,
  };
}
