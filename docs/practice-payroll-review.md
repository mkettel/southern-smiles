# Southern Smiles: payroll at month-end

For a completed month, use Financial > Monthly close > Payroll. The Board does not log into RUN, call an ADP API, create employee pay, instruct a debit or file taxes.

1. In a signed-in RUN browser, open Payroll Liability and the payroll register for the complete month. Verify company, dates, check numbers, voids, adjustments and separate payrolls. Retain the reports with the private accounting workpapers. Include other payroll providers for transition months. For an already-paid manual check, check the original pay date and payroll history before including it once. An unresolved discrepancy belongs in review.
2. Use the aggregate cash requirements excerpt (including From and To dates) to fill funding totals locally, or enter verified amounts. Raw RUN text is not submitted. The optional SHA-256 identifies the pasted excerpt, not an entire PDF or a tax receipt. The source reference should be unique by payroll month. No employee details or credentials in notes. Confirm pay, tax, deductions, benefits, workers' compensation, fees and ending liability balances against source records. Funding and earnings can differ by period.
3. Gross = net direct pay earned + net checks already paid + employee tax withheld + employee deductions. Payroll tax credits less employer tax expense give the Board's inferred employee withholding, not an independent report. Compare each component to the source. A manual check already debited to wages at net should only need the missing accrual if the report supports it. Do not include a previously recorded wage again when it appears on a later provider run.
4. Match posted withdrawals to direct deposit payable, payroll taxes payable, benefits payable, service fees and workers' comp. Identical ADP EEPAY descriptions can refer to different purposes. ADP tax funding is not another expense. A bank match establishes funding, not agency receipt. Check remittance separately against the provider/agency record. Record outstanding items and follow-up in the review note, including any pre-Board residuals. Do not zero them to match the report.
5. Save evidence. Mismatches block sign-off. A fully explained positive payable stays provisional. If all cash and reported liabilities support a missing wages/tax accrual, a balanced noncash draft may be created. Check the preview in Adjustments, approve, then post. With missing benefit accounts or a required reduction, refer to the source and use a separately reviewed adjustment. Recheck the month after a change; evidence is append-only and prior signatures stay visible.

Starting in January 2027, a posted practice ADP tax debit must have one bank
link and one matching source, date, USD amount and bank account. Its only
offset is a debit to Payroll Taxes (Other Current Liabilities). A single
withdrawal may clear both opening and newly accrued taxes. Match the two
components against the provider report, without including either in wages
again. If a debit combines taxes with another kind of cost or has an
unexpected source, stop for review. Never change a description to force a
match. Provider updates can change the evidence; recheck the close.

Deployment: include the ledger guardrails, adjustments and practice close migrations first. Validate the scoped payroll migration in isolation. Check both the practice and household routes after release. For rollback disable write paths first; never drop review history or overwrite prior reconciliations.
