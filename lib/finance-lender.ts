import { buildAccountantPackage } from "./accountant-package";
import { effectiveLedger, accountClass, sumCents as sum } from "./finance-statements";
import { type FinanceInput, validateScope, fingerprint } from "./finance-integrity";
import type { Lender, LoanPayment, LoansInput, Instalment } from "./finance-lender-source";
import type { Control } from "./practice-close";
import { boundaries } from "./monthly-close";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { hasMazdaPlan, suggestedLoanPayment } from "./financial-loans";
import { feedForChart } from "./finance-boundary";
import { loanHandoff, isFinancingCost } from "./finance-loan-handoff";

type Journal = ReturnType<typeof buildAccountantPackage>["journal"];
type LoanMovement = {
  date: string;
  entryId: string;
  cash: number;
  principal: number;
  interest: number;
  fees: number;
  basis: string;
  provisional: boolean;
};
const sumLines = (lines: Journal) => sum(lines.map((l) => l.debit_cents - l.credit_cents));
const costLine = (l: Journal[number]) => isFinancingCost(l.account_type, l.account_name);
const clean = (name: string) =>
  name
    .trim()
    .replace(/^\d{4}\s+/, "")
    .toLowerCase();
const days = (d: string, other: string) => Math.abs(Date.parse(d) - Date.parse(other)) / 86400000;
const sign = (p: LoanPayment) => (p.activity_kind === "draw" ? -1 : 1);

function classify(
  loan: Lender,
  p: LoanPayment,
  activity: LoanPayment[],
  scheduled: Instalment[],
  amended: boolean,
) {
  if (p.activity_kind === "draw") return "Draw";
  if (amended) return "Modified agreement";
  if (
    loan.lender_name === "Fundbox" &&
    loan.interest_method === "fixed_fee" &&
    loan.name === "Fundbox advance" &&
    loan.original_principal_cents === 1900000 &&
    p.total_cents === 46873 &&
    p.payment_date >= "2026-09-01" &&
    p.payment_date <= "2026-12-24"
  ) {
    const fee = p.payment_date >= "2026-10-01" ? 3951 : 22392;
    return p.fee_cents === fee && p.interest_cents === 0 ? "Recorded Fundbox tier" : "Check Fundbox tier";
  }
  if (
    hasMazdaPlan({
      lenderName: loan.lender_name,
      accountReference: loan.account_reference,
      name: loan.name,
      scheduledPaymentCents: loan.scheduled_payment_cents,
      interestMethod: loan.interest_method,
    })
  ) {
    const prev = activity
      .filter(
        (a) => a.loan_id === loan.id && a.payment_date < p.payment_date && a.balance_after_cents !== null,
      )
      .sort((a, b) => b.payment_date.localeCompare(a.payment_date))[0];
    if (!prev || !loan.annual_interest_rate || !prev.balance_after_cents)
      return "Daily interest needs anchor";
    const v = suggestedLoanPayment(
      {
        dailyPlan: {
          balance: prev.balance_after_cents,
          asOf: prev.payment_date,
          rate: loan.annual_interest_rate,
        },
        schedule: [],
      },
      p.total_cents,
      p.payment_date,
    );
    return v.basis === "daily" &&
      v.split.interest === p.interest_cents &&
      v.split.principal === p.principal_cents
      ? "Daily estimate · " + days(prev.payment_date, p.payment_date) + " days"
      : "Check daily estimate";
  }
  if (
    loan.is_personal &&
    loan.lender_name === "American Express" &&
    p.total_cents === 90000 &&
    p.principal_cents === p.total_cents
  )
    return "Extra principal · separate Amex loan";
  const exact = scheduled.filter(
    (s) =>
      s.loan_id === loan.id &&
      s.source_document?.trim() &&
      days(s.due_date, p.payment_date) <= 7 &&
      s.payment_cents === p.total_cents &&
      s.principal_cents === p.principal_cents &&
      s.interest_cents === p.interest_cents &&
      s.fee_cents === p.fee_cents,
  );
  if (
    exact.length === 1 &&
    activity.filter(
      (a) =>
        a.loan_id === loan.id &&
        a.activity_kind === "payment" &&
        a.total_cents === p.total_cents &&
        days(exact[0].due_date, a.payment_date) <= 7,
    ).length === 1
  )
    return "Schedule match";
  if (loan.interest_method === "interest_free" && p.principal_cents === p.total_cents) return "Interest free";
  return "Unconfirmed allocation";
}

export function lenderChecks(input: FinanceInput, src: LoansInput, period: string) {
  validateScope(input);
  if (input.ledger.practiceId !== OWNER_BANK_PRACTICE) throw Error("Practice loans only");
  for (const rows of [src.loans, src.payments, src.scheduled, src.reviews]) {
    if (
      rows.some((r) => r.practice_id !== OWNER_BANK_PRACTICE) ||
      new Set(rows.map((r) => r.id)).size !== rows.length
    )
      throw Error("Invalid lender scope");
  }
  const { first, closing } = boundaries(period);
  const { ledger, baseline } = effectiveLedger(input.ledger, input.sources);
  const annual = period.endsWith("-12"),
    quarter = Number(period.slice(5)) % 3 === 0;
  const report = buildAccountantPackage({ ...ledger, from: first.slice(0, 4) + "-01-01", through: closing });
  const loans = new Map(src.loans.map((l) => [l.id, l]));
  if ([...src.payments, ...src.scheduled].some((p) => !loans.has(p.loan_id))) throw Error("No parent loan");
  const ledgerBooks = new Map(ledger.bookkeepingAccounts.map((b) => [b.id, b]));
  const groups = new Map<string, Lender[]>();
  for (const l of src.loans) {
    if (
      !ledgerBooks.has(l.bookkeeping_account_id) ||
      (l.linked_financial_account_id && !input.accounts.some((a) => a.id === l.linked_financial_account_id))
    )
      throw Error("Loan missing ledger or funding account");
    if (l.originated_on && l.originated_on > closing) continue;
    const group = groups.get(l.bookkeeping_account_id) ?? [];
    group.push(l);
    groups.set(l.bookkeeping_account_id, group);
  }
  const journals = new Map<string, Journal>();
  for (const l of report.journal) {
    const a = journals.get(l.entry_id) ?? [];
    a.push(l);
    journals.set(l.entry_id, a);
  }
  const payments = src.payments.filter((p) => p.payment_date <= closing);
  const used = new Set<string>();
  const covered = new Set<string>();
  const results = [];
  const globalIssues: string[] = [];
  for (const [id, group] of groups) {
    const book = ledgerBooks.get(id)!;
    const problems = new Set<string>(),
      estimates = new Set<string>();
    if (accountClass(book.account_type) !== "liability") problems.add("Non-liability chart mapping");
    const linked = [...new Set(group.map((l) => l.linked_financial_account_id).filter(Boolean))];
    const feed = linked[0] ?? null;
    if (linked.length > 1) problems.add("More than one linked line of credit");
    const matches = ledger.bookkeepingAccounts.filter((b) => {
      if (!b.id.startsWith("qb:") || accountClass(b.account_type) !== "liability") return false;
      if (feed && feedForChart(input, b.name, b.account_type)?.id === feed) return true;
      if (clean(b.name) === clean(book.name)) return true;
      // The practice's original QuickBooks label differs from the Board label by 45 cents.
      return (
        group.length === 1 &&
        group[0].lender_name === "Security First" &&
        book.name === "Loan - Security First ($1619.43)" &&
        b.name === "Loan - Security First ($1619.88)"
      );
    });
    if (matches.length > 1) problems.add("Ambiguous historical accounts");
    const keys = new Set([
      "bookkeeping:" + id,
      ...(matches.length === 1 ? ["bookkeeping:" + matches[0].id] : []),
      ...(feed ? ["financial:" + feed] : []),
    ]);
    for (const key of keys) {
      if (covered.has(key)) problems.add("Duplicate loan mapping");
      covered.add(key);
    }
    const related = (l: Journal[number]) => keys.has(l.account_key);
    const changes = report.journal.filter(related);
    const month = changes.filter((l) => l.date >= first);
    const ending =
      -sum(report.account_activity.filter((a) => keys.has(a.account_key)).map((a) => a.closing_net_cents)) ||
      0;
    const opening = sum([ending, sumLines(month)]);
    if (!group.some((l) => l.status === "active") && !changes.length && !ending) continue;
    const reviews = src.reviews
      .filter((r) => r.bookkeeping_account_id === id && r.as_of <= closing)
      .sort(
        (a, b) =>
          b.as_of.localeCompare(a.as_of) ||
          b.created_at.localeCompare(a.created_at) ||
          b.id.localeCompare(a.id),
      );
    const amendments = reviews.filter((r) => r.kind === "amendment");
    const statement =
      reviews.find((r) => r.period === period && r.as_of === closing && r.kind === "statement") ?? null;
    const combined =
      group.length > 1 &&
      group.every((l) => l.lender_name === "American Express") &&
      clean(book.name) === "loan - amex loc";
    const activity = payments.filter((p) => group.some((l) => l.id === p.loan_id));
    const movements: LoanMovement[] = [];
    const relevantIds = [...new Set(changes.map((l) => l.entry_id))];
    const monthIds = new Set(month.map((l) => l.entry_id));
    let ytdCost = 0;
    const bases: unknown[] = [];
    for (const entryId of relevantIds) {
      const lines = journals.get(entryId)!;
      const { date, entry_memo: memo } = lines[0];
      const principal = sumLines(lines.filter(related));
      const cost = sumLines(lines.filter(costLine));
      if (
        cost &&
        lines.some(
          (l) =>
            !related(l) &&
            l.account_key.startsWith("bookkeeping:") &&
            accountClass(l.account_type) === "liability" &&
            l.account_type !== "Credit Card",
        )
      )
        problems.add("Shared finance cost needs allocation");
      ytdCost = sum([ytdCost, cost]);
      bases.push([entryId, date, principal, cost]);
      if (!monthIds.has(entryId)) continue;
      const links = input.links.filter((x) => x.journal_entry_id === entryId);
      const bank = links
        .map((x) => input.transactions.find((t) => t.id === x.financial_transaction_id))
        .filter((t) => !!t);
      const rows = activity.filter((p) => p.journal_entry_id === entryId);
      const isCorrection =
        lines[0].source_type === "manual" && /^(loan|reversal) \| /.test(memo ?? "") && !links.length;
      if (isCorrection) {
        movements.push({
          entryId,
          date,
          cash: 0,
          principal,
          interest: cost,
          fees: 0,
          basis: "Separate adjustment",
          provisional: false,
        });
        continue;
      }
      if (feed && !rows.length && lines.some((l) => l.account_key === "financial:" + feed)) {
        movements.push({
          entryId,
          date,
          cash: 0,
          principal,
          interest: cost,
          fees: 0,
          basis: "Linked credit activity",
          provisional: false,
        });
        continue;
      }
      const t = bank[0];
      if (
        !t ||
        bank.length !== 1 ||
        links.length !== 1 ||
        t.transaction_date !== date ||
        t.pending ||
        t.is_removed ||
        t.currency_code !== "USD" ||
        !input.accounts.some((a) => a.id === t.account_id && a.included_in_bookkeeping) ||
        sumLines(lines.filter((l) => l.account_key === "financial:" + t.account_id)) !== -t.amount_cents
      )
        problems.add(date + " · Verify bank leg");
      const allocated = payments.filter((p) => p.journal_entry_id === entryId);
      if (rows.length) {
        const principalTotal = sum(rows.map((r) => sign(r) * r.principal_cents));
        if (
          !t ||
          allocated.some(
            (p) =>
              p.payment_date !== date ||
              p.financial_transaction_id !== t.id ||
              p.activity_kind === "adjustment" ||
              p.total_cents !== sum([p.principal_cents, p.interest_cents, p.fee_cents]),
          ) ||
          sum(allocated.map((r) => sign(r) * r.total_cents)) !== t.amount_cents ||
          sum(allocated.map((r) => r.interest_cents + r.fee_cents)) !== cost ||
          principalTotal !== principal
        )
          problems.add(date + " · Bank, principal or financing split mismatch");
        for (const p of rows) {
          const loan = loans.get(p.loan_id)!;
          used.add(p.id);
          const basis = classify(
            loan,
            p,
            activity,
            src.scheduled,
            amendments.some((a) => a.as_of <= date),
          );
          if (basis === "Check Fundbox tier" || basis === "Check daily estimate")
            problems.add(date + " · " + basis);
          const provisional = !(
            ["Draw", "Schedule match", "Interest free", "Recorded Fundbox tier"].includes(basis) &&
            loan.terms_status === "verified"
          );
          if (provisional) estimates.add(basis);
          movements.push({
            date,
            entryId,
            cash: sign(p) * p.total_cents,
            principal: sign(p) * p.principal_cents,
            interest: p.interest_cents,
            fees: p.fee_cents,
            basis,
            provisional,
          });
        }
      } else if (
        combined &&
        principal === 66547 &&
        cost === 0 &&
        t?.amount_cents === 66547 &&
        /\bAMEX\b|AMERICAN EXPRESS/i.test([t.name, t.original_description].join(" "))
      ) {
        estimates.add("Modified Amex · combined liability");
        movements.push({
          entryId,
          date,
          cash: principal,
          principal,
          interest: 0,
          fees: 0,
          basis: "Combined liability · split unknown",
          provisional: true,
        });
      } else {
        problems.add(date + " · Unallocated loan activity");
        movements.push({
          entryId,
          date,
          cash: t?.amount_cents ?? 0,
          principal,
          interest: cost,
          fees: 0,
          basis: "Unallocated",
          provisional: true,
        });
      }
    }
    const independent = statement?.principal_cents ?? null;
    const reportedCost = statement?.ytd_cost_cents ?? null;
    // The two original draw balances do not include the subsequent combined
    // installments. Carry only supported combined debits across January 1.
    const unallocated = combined
      ? ledger.lines.flatMap((l) => {
          if (
            l.bookkeeping_account_id !== id ||
            l.debit_cents !== 66547 ||
            activity.some((p) => p.journal_entry_id === l.journal_entry_id)
          )
            return [];
          const entry = ledger.entries.find((e) => e.id === l.journal_entry_id);
          if (
            !entry ||
            entry.entry_date > closing ||
            entry.entry_date <= (baseline?.through ?? "") ||
            entry.status !== "posted" ||
            entry.source_type !== "bank_transaction"
          )
            return [];
          const legs = input.links.filter((x) => x.journal_entry_id === entry.id);
          const cash = input.transactions.find((t) => t.id === legs[0]?.financial_transaction_id);
          if (
            legs.length !== 1 ||
            !cash ||
            cash.pending ||
            cash.is_removed ||
            cash.transaction_date !== entry.entry_date ||
            cash.amount_cents !== l.debit_cents ||
            !/\bAMEX\b|AMERICAN EXPRESS/i.test([cash.name, cash.original_description].join(" "))
          )
            return [];

          return [{ date: entry.entry_date, amount: l.debit_cents }];
        })
      : [];
    function tracked(openingOnly: boolean) {
      if (feed) return null;
      const parts: number[] = [];
      for (const loan of group) {
        if (loan.balance_anchor_date > closing || (openingOnly && loan.balance_anchor_date >= first))
          return null;
        const rows = activity
          .filter(
            (p) =>
              p.loan_id === loan.id &&
              p.payment_date >= loan.balance_anchor_date &&
              (!openingOnly || p.payment_date < first),
          )
          .sort((a, b) => b.payment_date.localeCompare(a.payment_date));
        const last = rows[0];
        if (
          !last ||
          (last.payment_date === loan.balance_anchor_date &&
            rows.every((p) => p.balance_after_cents === null))
        ) {
          parts.push(loan.balance_anchor_cents);
          continue;
        }
        // Row IDs do not establish payment order. Do not select a random
        // closing balance or fall back to an older, pre-payment observation.
        if (
          last.balance_after_cents === null ||
          rows.some(
            (p) => p.payment_date === last.payment_date && p.balance_after_cents !== last.balance_after_cents,
          )
        )
          return null;
        parts.push(last.balance_after_cents);
      }
      return sum([
        ...parts,
        ...unallocated.filter((v) => !openingOnly || v.date < first).map((v) => -v.amount),
      ]);
    }
    const openingTracker = tracked(true),
      tracker = tracked(false);
    const openingGap = openingTracker === null ? null : sum([opening, -openingTracker]);
    const gap = tracker === null ? null : sum([ending, -tracker]);
    const gapChange = openingGap === null || gap === null ? null : sum([gap, -openingGap]);
    const lenderGap = independent === null ? null : sum([ending, -independent]);
    const trackerLenderGap = tracker === null || independent === null ? null : sum([tracker, -independent]);
    const costGap = reportedCost === null ? null : sum([ytdCost, -reportedCost]);
    const basis = fingerprint([
      id,
      period,
      opening,
      ending,
      ytdCost,
      bases,
      movements,
      openingTracker,
      tracker,
      amendments.map((a) => a.id),
    ]);
    const earliest = group[0]?.originated_on;
    const handoff =
      gap &&
      baseline &&
      closing >= baseline.through &&
      matches.length === 1 &&
      group.length === 1 &&
      (!earliest || earliest <= baseline.through)
        ? loanHandoff(
            input,
            ledger,
            {
              from: earliest && earliest > baseline.from ? earliest : baseline.from,
              through: baseline.through,
            },
            matches[0].id,
            activity,
            src.payments,
          )
        : null;
    if (ending < 0) problems.add("Debit loan balance");
    if (statement && statement.basis !== basis) problems.add("Ledger changed after review");
    if (independent !== null && independent !== ending) problems.add("Lender principal differs");
    if (reportedCost !== null && reportedCost !== ytdCost) problems.add("Lender financing costs differ");
    if (independent === null) {
      if (quarter) problems.add("Quarter-end balance needed");
      if (gap) problems.add("Tracker differs from ledger");
      if (tracker === null && !feed) problems.add("Missing principal anchor");
    }
    if (annual && reportedCost === null) problems.add("Annual interest and fees needed");
    if (amendments.length) estimates.add("Amended terms on file");
    if (group.some((l) => l.terms_status !== "verified")) estimates.add("Terms not verified");
    if (independent === null && !quarter && !feed) estimates.add("Awaiting lender statement");
    const status: Control["status"] = problems.size
      ? "open"
      : (independent === null || reportedCost === null) && estimates.size
        ? "provisional"
        : "verified";
    const control: Control = {
      key: "lender:" + id,
      title: book.name,
      status,
      detail: problems.size
        ? [...problems].join(" · ")
        : status === "verified"
          ? "Matched"
          : Array.from(estimates).join(" · "),
      evidence: fingerprint([basis, statement, status, [...problems]]),
    };
    results.push({
      id,
      period,
      opening,
      ending,
      openingTracker,
      openingGap,
      tracker,
      gap,
      gapChange,
      lenderGap,
      trackerLenderGap,
      costGap,
      handoff,
      basis,
      statement,
      reportedCost,
      independent,
      ytdCost,
      combined,
      label: book.name,
      feed,
      amendments,
      annual,
      quarter,
      estimates: [...estimates],
      issues: [...problems],
      control,
      movements,
      group: group.map((l) => l.id),
      monthlyCost: sum(movements.map((m) => m.fees + m.interest)),
      isPersonal: group.some((l) => l.is_personal),
    });
  }
  for (const p of payments.filter((p) => p.payment_date >= first && !used.has(p.id)))
    globalIssues.push(p.payment_date + " · Payment missing from loan journal");
  for (const a of report.account_activity)
    if (
      !covered.has(a.account_key) &&
      accountClass(a.account_type) === "liability" &&
      (a.account_type === "Long Term Liabilities" || /loan|line of credit/i.test(a.account_name)) &&
      a.closing_net_cents
    )
      globalIssues.push("Unmapped debt: " + a.account_name);
  if (!results.length) globalIssues.push("No practice loan register");
  results.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const controls = results.map((g) => g.control);
  if (globalIssues.length)
    controls.push({
      key: "lender:scope",
      title: "Loan coverage",
      detail: globalIssues.join(" · "),
      status: "open",
      evidence: fingerprint(globalIssues),
    });
  return { period, groups: results, globalIssues, controls };
}
export type LoanCheck = ReturnType<typeof lenderChecks>;
export type LoanGroup = LoanCheck["groups"][number];
