export const categories = {
  manual: "Manual adjustment",
  depreciation: "Depreciation",
  amortization: "Amortization",
  loan: "Loan allocation",
  accrual: "Accrual",
  prepaid: "Prepaid expense",
  equity: "Owner equity",
  reversal: "Reversal",
};
export function parseCents(input: string) {
  const t = input.trim();
  if (!t) return 0;
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t)) throw Error("Use dollars with no more than two decimals.");
  const [whole, fraction = ""] = t.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
