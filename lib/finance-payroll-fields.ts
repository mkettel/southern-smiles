export const payrollFields = {
  gross: "Gross wages",
  withheld: "Employee tax withheld",
  employer: "Employer payroll taxes",
  employeeBenefits: "Employee deductions",
  employerBenefits: "Employer benefits accrued",
  direct: "Net direct deposits earned",
  paper: "Manual checks already paid (net)",
  directPaid: "Direct deposits funded",
  taxesPaid: "Taxes funded, including prior periods",
  benefitsPaid: "Benefit liabilities paid",
  comp: "ADP Pay-by-Pay premium",
  fees: "Payroll service fees",
  taxesDue: "Closing payroll taxes payable",
  netDue: "Closing direct deposit payable",
  benefitsDue: "Closing benefits payable",
} as const;
export type PayrollKey = keyof typeof payrollFields;
export type PayrollTotals = Record<PayrollKey, number>;
export const payKeys = Object.keys(payrollFields) as PayrollKey[];
export const payGroups = [
  ["Earnings and deductions", payKeys.slice(0, 7)],
  ["Bank funding", payKeys.slice(7, 12)],
  ["Carried balances", payKeys.slice(12)],
] as const;
