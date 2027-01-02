import { effectiveLedger, type Ledger } from "./finance-statements";
import { type FinanceInput } from "./finance-integrity";

export function feedForChart(input: FinanceInput, name: string, type: string) {
  const masks: string[] = name.match(/\b\d{4}\b/g) ?? [];
  const expected =
    type.toLowerCase() === "bank" ? "depository" : type.toLowerCase() === "credit card" ? "credit" : null;
  if (!expected) return null;
  const candidates = input.accounts.filter(
    (a) => a.included_in_bookkeeping && a.account_type === expected && a.mask && masks.includes(a.mask),
  );
  return candidates.length === 1 ? candidates[0] : null;
}

// Test both sides. One equal amount (or a matching merchant alone) is not
// enough evidence to label two payments across the cutover as one event.
export function cutoverCandidates(input: FinanceInput) {
  const { ledger, baseline } = effectiveLedger(input.ledger, input.sources);
  if (!baseline) return [];
  const day = (s: string) => Date.parse(s + "T00:00:00Z") / 86400000;
  const boundary = day(baseline.through);
  const chart = new Map(ledger.bookkeepingAccounts.map((a) => [a.id, a]));
  const grouped = new Map<string, Ledger["lines"]>();
  for (const l of ledger.lines) {
    const group = grouped.get(l.journal_entry_id) ?? [];
    group.push(l);
    grouped.set(l.journal_entry_id, group);
  }
  const pairs = ledger.entries
    .filter((e) => e.status === "posted" && Math.abs(day(e.entry_date) - boundary) <= 5)
    .flatMap((e) => {
      const rows = grouped.get(e.id);
      if (!rows || rows.length !== 2) return [];
      const legs = rows
        .map((l) => {
          const b = chart.get(l.bookkeeping_account_id ?? "");
          const a = b
            ? feedForChart(input, b.name, b.account_type)
            : input.accounts.find((a) => a.id === l.financial_account_id && a.included_in_bookkeeping);
          return { bank: a?.id, mask: a?.mask, amount: l.debit_cents - l.credit_cents };
        })
        .sort((a, b) => a.amount - b.amount);
      if (
        !legs[0].bank ||
        !legs[1].bank ||
        legs[0].bank === legs[1].bank ||
        legs[0].amount !== -legs[1].amount
      )
        return [];
      return [{ id: e.id, date: e.entry_date, legs, signature: JSON.stringify(legs) }];
    });
  return pairs
    .filter((p) => p.date <= baseline.through)
    .flatMap((earlier) =>
      pairs
        .filter(
          (p) =>
            p.date > baseline.through &&
            day(p.date) - day(earlier.date) <= 5 &&
            p.signature === earlier.signature,
        )
        .map((later) => ({
          oldId: earlier.id,
          newId: later.id,
          oldDate: earlier.date,
          newDate: later.date,
          fromMask: earlier.legs[0].mask,
          toMask: earlier.legs[1].mask,
          cents: earlier.legs[1].amount,
        })),
    )
    .sort((a, b) => a.oldId.localeCompare(b.oldId) || a.newId.localeCompare(b.newId));
}
