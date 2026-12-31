export function closeTasks(period: string) {
  const month = Number(period.slice(-2));
  const tasks = {
    bank: "Reconcile bank and card statements, including off-schedule payments",
    splits: "Review principal, fees and interest; document provisional splits and missing evidence",
    quarter: "Compare lender balances and investigate material discrepancies",
    year: "Obtain annual payment histories and reconcile principal, interest and fees before tax filing",
  };
  return Object.entries(tasks).filter(([key]) => key === "quarter" ? month % 3 === 0 : key !== "year" || month === 12);
}
