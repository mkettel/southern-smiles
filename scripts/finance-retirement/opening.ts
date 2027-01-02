import { capture } from "../finance-recovery/source";
import { readFinanceInput } from "../finance-recovery/audit";
import { inspectLedger, fingerprint, type FinanceInput } from "../../lib/finance-integrity";
import { accountClass, sumCents } from "../../lib/finance-statements";
import { OWNER_BANK_PRACTICE } from "../../lib/owner-bank-stats";

export function openingBridge(input: FinanceInput) {
  if (input.ledger.practiceId !== OWNER_BANK_PRACTICE) throw Error("Practice only");
  const dec = inspectLedger(input, "2026-01-01", "2026-12-31");
  const jan = inspectLedger(input, "2027-01-01", "2027-01-01");
  if (!jan.rollover || !dec.report.baseline) throw Error("Unverified opening");
  const first = new Map(jan.report.extract.account_activity.map((a) => [a.account_key, a]));
  let rolled = 0,
    prior = 0;
  const records = dec.report.extract.account_activity.map((a) => {
    const next = first.get(a.account_key);
    if (!next || next.opening_net_cents !== a.closing_net_cents) throw Error("Opening missing or changed");
    first.delete(a.account_key);
    const kind = accountClass(a.account_type);
    const nominal = kind === "income" || kind === "expense";
    if (nominal) {
      prior = sumCents([prior, a.opening_net_cents]);
      rolled = sumCents([rolled, a.period_debit_cents, -a.period_credit_cents]);
    }
    return {
      key: a.account_key,
      name: a.account_name,
      kind,
      raw: a.closing_net_cents,
      december: nominal ? a.period_debit_cents - a.period_credit_cents : a.closing_net_cents,
      january: nominal ? 0 : next.opening_net_cents,
    };
  });
  if ([...first.values()].some((a) => a.opening_net_cents !== 0)) throw Error("Extra opening balance");
  if (
    -prior !== dec.report.balance.carriedEarnings ||
    -rolled !== dec.report.profit.net ||
    sumCents([prior, rolled]) !== -jan.rollover.carried
  )
    throw Error("Unverified earnings");
  if (prior || rolled)
    records.push({
      key: "earnings:carried",
      name: "Retained earnings",
      kind: "equity",
      raw: 0,
      december: prior,
      january: sumCents([prior, rolled]),
    });
  if (
    ["raw", "december", "january"].some((k) =>
      sumCents(records.map((r) => r[k as "raw" | "december" | "january"])),
    )
  )
    throw Error("Unbalanced bridge");
  const openingCandidates = input.ledger.entries
    .filter(
      (e) =>
        e.entry_date === "2027-01-01" &&
        e.status === "posted" &&
        (e.source_type === "opening_balance" ||
          /\b(?:opening balance|carry ?forward|balance forward|beginning balance)\b/i.test(
            [e.memo, e.description].join(" "),
          )),
    )
    .map((e) => e.id);
  const details = {
    version: 1,
    practice: OWNER_BANK_PRACTICE,
    as_of: "2026-12-31",
    opening: "2027-01-01",
    recordedNet: dec.report.profit.net,
    records,
    openingCandidates,
    baseline: dec.report.baseline.source,
  };
  return { ...details, sha256: fingerprint(details) };
}

// Private, machine-readable pipe to the comparison CLI. Never print the chart
// or account balances to a terminal. A fresh point-in-time read, not an import.
if (process.argv[1]?.endsWith("/opening.ts")) {
  if (process.stdout.isTTY || process.argv[2] !== "--private-pipe") throw Error("Use the comparison command");
  try {
    process.stdout.write(JSON.stringify(openingBridge(readFinanceInput(capture().data))));
  } catch {
    console.error("No verified practice opening");
    process.exitCode = 1;
  }
}
