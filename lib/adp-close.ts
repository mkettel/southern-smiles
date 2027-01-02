type Debit = { name: string; transaction_date: string; amount_cents: number; pending: boolean | null };

export const isAdpTaxFunding = (text: string) => /\bADP\s+(?:PAYROLL\s+)?TAX(?:ES)?\b/i.test(text);
export const holdAdpFunding = (text: string) => isAdpTaxFunding(text) || /\bADP\s+EEPAY\b/i.test(text);

export function payrollRows(rows: Debit[], period: string) {
  return rows.filter(r => r.transaction_date.startsWith(period + "-") && /\bADP\b/i.test(r.name))
    .map(r => ({
      date: r.transaction_date, cents: r.amount_cents,
      kind: r.pending || r.amount_cents <= 0 || /revers|return|refund/i.test(r.name) ? "Review"
        : /\bADP PAYROLL FEES\b/i.test(r.name) ? "Service fees"
        : isAdpTaxFunding(r.name) ? "Taxes"
        : /\bADP EEPAY\/GARNWC\b/i.test(r.name) ? "Payroll or insurance" : "Review",
    }));
}

export function reconcileAdp(period: string, rows: ReturnType<typeof payrollRows>, text: string) {
  const report = text.replace(/\s+/g, " ");
  const dates = [...report.matchAll(/(\d{2})\/\d{2}\/(\d{4})\s*-\s*Payroll\s+\d+/gi)];
  if (dates.length !== 2 || dates.some(m => m[2]+"-"+m[1] !== period))
    return {error: "Include the From and To payroll dates for the selected month."} as const;

  // Read cash requirements only, never repeat the subtotals in the detail section.
  function amount(label: string, optional = false) {
    const found = report.split(new RegExp(label + "\\b", "i"));
    if (optional && found.length === 1) return 0;
    if (found.length !== 2) return NaN;
    const value = found[1].match(/^[^$]{0,240}\$\s*(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?!\d)/);
    if (!value || /Debit for|Total Cash Required|[-(]\s*\$/i.test(value[0])) return NaN;
    return Number(value[1].replaceAll(",", "")) * 100 + Number(value[2]);
  }
  const net = amount("Debit for FSDD"), taxes = amount("Debit for Taxes");
  const insurance = amount("Debit for Pay-by-Pay", true), total = amount("Total Cash Required");
  if (!Number.isSafeInteger(total) || total <= 0 || net + taxes + insurance !== total)
    return {error: "Incomplete or additional ADP funding items. Review the Payroll Liability report."} as const;
  const split = report.match(/\bTotal Taxes ([\d,]+\.\d{2}) ([\d,]+\.\d{2}) ([\d,]+\.\d{2})\b/i);
  const cents = (s:string) => Number(s.replace(/[,.]/g,""));
  const taxSplit = split && cents(split[1]) + cents(split[2]) === taxes && cents(split[3]) === taxes
    ? {withheld:cents(split[1]), employer:cents(split[2])} : null;
  const sum = (kind: string) => rows.reduce((n,r) => n + (r.kind === kind ? r.cents : 0), 0);
  const combined = sum("Payroll or insurance");
  const candidates = rows.filter(r => r.kind === "Payroll or insurance" && r.cents === insurance);
  const matched = !rows.some(r => r.kind === "Review") && sum("Taxes") === taxes &&
    combined === net + insurance && (!insurance || candidates.length === 1);
  return {matched, net, taxes, insurance, total, taxSplit, fees: sum("Service fees"),
    taxDelta: sum("Taxes") - taxes, payDelta: combined - net - insurance,
    items: rows.map(r => ({...r, kind: matched && r.kind === "Payroll or insurance"
      ? r === candidates[0] ? "Pay-by-Pay" : "Direct deposit" : r.kind}))};
}
