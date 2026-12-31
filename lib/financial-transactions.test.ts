import assert from "node:assert/strict";
import test from "node:test";
import type { Transaction } from "plaid";
import {
  calculateCashMovement,
  calculateTransactionTotals,
  findBestMatchingBookkeepingAccountId,
  findMatchingBookkeepingAccountId,
  isAutoApprovalEligibleTransaction,
  mapPlaidTransaction,
  normalizeVendorName,
  transactionRuleFingerprint,
  transactionAutoRuleDirection,
  transactionVendorRuleKey,
  transactionRuleCandidates,
  transactionDisplayName,
  type FinancialTransaction,
} from "@/lib/financial-transactions";

test("mapPlaidTransaction normalizes merchant, category, and cents", () => {
  const transaction = {
    account_id: "account-1",
    transaction_id: "transaction-1",
    pending_transaction_id: null,
    date: "2026-08-04",
    authorized_date: "2026-08-03",
    datetime: null,
    authorized_datetime: null,
    name: "  DENTAL VENDOR  ",
    merchant_name: "  Dental Vendor  ",
    original_description: "  DENTAL VENDOR 123  ",
    amount: 93.99,
    iso_currency_code: "USD",
    unofficial_currency_code: null,
    pending: false,
    payment_channel: "online",
    website: "https://example.com",
    logo_url: null,
    merchant_entity_id: "merchant-1",
    counterparties: [],
    business_finance_category: {
      primary: "GENERAL_MERCHANDISE",
      detailed: "GENERAL_MERCHANDISE_OFFICE_SUPPLIES",
      confidence_level: "VERY_HIGH",
    },
    personal_finance_category: null,
  } as unknown as Transaction;

  const result = mapPlaidTransaction({
    transaction,
    practiceId: "practice-1",
    connectionId: "connection-1",
    accountId: "stored-account-1",
    syncedAt: "2026-08-05T00:00:00.000Z",
  });

  assert.equal(result.name, "DENTAL VENDOR");
  assert.equal(result.merchant_name, "Dental Vendor");
  assert.equal(result.amount_cents, 9399);
  assert.equal(result.plaid_category_detailed, "GENERAL_MERCHANDISE_OFFICE_SUPPLIES");
  assert.equal(result.is_removed, false);
});

test("calculateTransactionTotals treats positive Plaid amounts as outflow", () => {
  const totals = calculateTransactionTotals([
    { amount_cents: 12000, pending: false, is_removed: false },
    { amount_cents: -5000, pending: false, is_removed: false },
    { amount_cents: 3000, pending: true, is_removed: false },
    { amount_cents: 4000, pending: false, is_removed: true },
  ]);

  assert.deepEqual(totals, { outflowCents: 12000, inflowCents: 5000 });
});

test("calculateCashMovement reports inflow minus outflow", () => {
  const movement = calculateCashMovement([
    { amount_cents: -10118276, is_removed: false, pending: false },
    { amount_cents: 9377744, is_removed: false, pending: false },
    { amount_cents: 50000, is_removed: false, pending: true },
  ]);

  assert.deepEqual(movement, {
    outflowCents: 9377744,
    inflowCents: 10118276,
    netCents: 740532,
  });
});

test("transactionDisplayName prefers the recognized merchant", () => {
  const transaction = {
    merchant_name: "Recognized Merchant",
    counterparty_name: "Counterparty",
    name: "Raw bank description",
  } as Pick<FinancialTransaction, "merchant_name" | "counterparty_name" | "name">;

  assert.equal(transactionDisplayName(transaction), "Recognized Merchant");
});

test("normalizeVendorName creates a stable rule key", () => {
  assert.equal(normalizeVendorName(" NET32* PA Dental "), "net32 pa dental");
  assert.equal(normalizeVendorName("Google Ads / Southern Smiles"), "google ads southern smiles");
});

test("contains rules match changing mobile deposit reference numbers", () => {
  const rules = [
    {
      normalizedVendor: "mobile deposit",
      bookkeepingAccountId: "fee-for-service",
      matchType: "contains" as const,
    },
  ];

  assert.equal(
    findMatchingBookkeepingAccountId(
      normalizeVendorName("MOBILE DEPOSIT : REF NUMBER :117040706195"),
      rules,
    ),
    "fee-for-service",
  );
});

test("exact rules take priority over broader contains rules", () => {
  assert.equal(
    findMatchingBookkeepingAccountId("mobile deposit special", [
      {
        normalizedVendor: "mobile deposit",
        bookkeepingAccountId: "broad",
        matchType: "contains",
      },
      {
        normalizedVendor: "mobile deposit special",
        bookkeepingAccountId: "exact",
        matchType: "exact",
      },
    ]),
    "exact",
  );
});

test("specific description rules beat a generic merchant rule", () => {
  assert.equal(
    findBestMatchingBookkeepingAccountId(
      ["intuit", "recurring payment intuit qbooks online"],
      [
        { normalizedVendor: "intuit", bookkeepingAccountId: "payroll", matchType: "exact" },
        { normalizedVendor: "intuit qbooks", bookkeepingAccountId: "software", matchType: "contains" },
      ],
    ),
    "software",
  );
});

test("transaction fingerprints remove changing dates and reference numbers", () => {
  const first = {
    name: "Intuit",
    merchant_name: "Intuit",
    counterparty_name: null,
    original_description: "RECURRING PAYMENT AUTHORIZED ON 08/16 INTUIT *QBooks Onl S586228473898608 CARD 9389",
  };
  const second = {
    ...first,
    original_description: "RECURRING PAYMENT AUTHORIZED ON 09/16 INTUIT *QBooks Onl S991234567890123 CARD 9389",
  };

  assert.equal(transactionRuleFingerprint(first), transactionRuleFingerprint(second));
  assert.equal(
    transactionRuleFingerprint(first),
    "recurring payment authorized on intuit qbooks onl card",
  );
});

test("Walmart order references and Netflix domains retain stable eligible identities", () => {
  for (const [merchant, descriptions, expected] of [
    ["Walmart", ["Walmart200015157203932", "Walmart200015305668825", "WM SUPERCENTER #0363", "Walmart", "WALMART.COM"], "walmart purchases"],
    ["Netflix", ["Netflix.com", "NETFLIX"], "netflix subscription"],
  ] as const) {
    for (const description of descriptions) {
      const transaction = {
        name: merchant, merchant_name: merchant, counterparty_name: null,
        original_description: description, amount_cents: 2159, pending: false,
      };
      assert.equal(transactionRuleFingerprint(transaction), expected);
      assert.equal(isAutoApprovalEligibleTransaction(transaction), true);
      assert.equal(isAutoApprovalEligibleTransaction({ ...transaction, pending: true }), false);
      assert.equal(isAutoApprovalEligibleTransaction({ ...transaction, amount_cents: -2159 }), false);
      assert.equal(isAutoApprovalEligibleTransaction({ ...transaction, amount_cents: 0 }), false);
      assert.notEqual(transactionRuleFingerprint({ ...transaction, merchant_name: "Other" }), expected);
      assert.notEqual(transactionRuleFingerprint({ ...transaction, original_description: `${description} REFUND` }), expected);
      assert.equal(isAutoApprovalEligibleTransaction({ ...transaction, original_description: "ONLINE TRANSFER TO NETFLIX" }), false);
    }
  }
});

test("auto approval accepts recurring expenses but rejects transfers and loan payments", () => {
  const recurringExpense = {
    amount_cents: 14183,
    pending: false,
    name: "Intuit",
    merchant_name: "Intuit",
    counterparty_name: null,
    original_description: "RECURRING PAYMENT AUTHORIZED ON 08/16 INTUIT QBooks Online CARD 9389",
  };
  assert.equal(isAutoApprovalEligibleTransaction(recurringExpense), true);
  assert.equal(
    isAutoApprovalEligibleTransaction({
      ...recurringExpense,
      name: "American Express",
      original_description: "BUSINESS TO BUSINESS ACH AMEX EPAYMENT ACH PMT 260831",
    }),
    false,
  );
  assert.equal(
    isAutoApprovalEligibleTransaction({
      ...recurringExpense,
      name: "Wells Fargo",
      original_description: "ONLINE TRANSFER TO CHECKING XXXXXX6378 REF IB0ZHT2LPK",
    }),
    false,
  );
});

const deposit = (description: string) => ({
  name: description,
  original_description: description,
  merchant_name: null,
  counterparty_name: null,
  amount_cents: -123506,
  pending: false,
});

test("Cherry settlement approvals share a stable identity across funding references", () => {
  const first = deposit("Cherry Funding 5478807 WFBussinessChecking");
  const second = deposit("Cherry Funding 5474325 WFBussinessChecking");
  assert.equal(transactionVendorRuleKey(first), transactionVendorRuleKey(second));
  assert.equal(transactionRuleFingerprint(first), "cherry funding wfbussinesschecking");
  assert.equal(transactionRuleFingerprint(first), transactionRuleFingerprint(second));
  assert.equal(transactionAutoRuleDirection(first), "inflow");
  assert.equal(isAutoApprovalEligibleTransaction(first), true);
  assert.equal(isAutoApprovalEligibleTransaction(second), true);
});

test("5/3 settlements share a stable identity across dates without merging Cherry", () => {
  const first = deposit("5/3 BANKCARD SYS COMB. DEP. 102226 4445064128069 Worldpay COMB. DEP. TERM 4506412806");
  const second = deposit("5/3 BANKCARD SYS COMB. DEP. 102126 4445064128069 Worldpay COMB. DEP. TERM 4506412806");
  assert.equal(transactionRuleFingerprint(first), transactionRuleFingerprint(second));
  assert.equal(transactionVendorRuleKey(first), transactionVendorRuleKey(second));
  assert.notEqual(transactionRuleFingerprint(first), transactionRuleFingerprint(deposit("Cherry Funding 5478807 WFBussinessChecking")));
  assert.equal(isAutoApprovalEligibleTransaction(first), true);
  assert.equal(isAutoApprovalEligibleTransaction({...first, original_description: null}), true);
});

test("deposit autoapproval excludes pending deposits, reversals, and unrelated credits", () => {
  for (const description of [
    "MOBILE DEPOSIT : REF NUMBER :316210601631",
    "Cherry Funding 5478807 WFBussinessChecking",
    "5/3 BANKCARD SYS COMB. DEP. 102226 4445064128069 Worldpay COMB. DEP. TERM 4506412806",
  ]) {
    const transaction = deposit(description);
    assert.equal(isAutoApprovalEligibleTransaction({...transaction, pending: true}), false);
    assert.equal(isAutoApprovalEligibleTransaction({...transaction, amount_cents: 0}), false);
    assert.equal(isAutoApprovalEligibleTransaction({...transaction, amount_cents: 100}), false);
    assert.equal(transactionAutoRuleDirection({...transaction, amount_cents: 100}), "outflow");
    assert.equal(isAutoApprovalEligibleTransaction(deposit(`${description} REVERSAL`)), false);
    assert.equal(isAutoApprovalEligibleTransaction(deposit(`REFUND ${description}`)), false);
  }
  for (const description of [
    "Cherry Rewards", "Cherry Funding FEE", "Cherry Funding 123 OTHERACCOUNT",
    "5/3 BANKCARD SYS FEES", "Amazon refund", "MOBILE DEPOSIT RETURNED",
    "ONLINE TRANSFER FROM CHECKING", "Fundbox loan draw",
  ]) assert.equal(isAutoApprovalEligibleTransaction(deposit(description)), false, description);
});

test("branch receipts share an inflow key without admitting corrections or transfers", () => {
  for (const description of [
    "eDeposit in Branch 12/10/26 03:30:49 PM 123 MAIN ST PHOENIX AZ 1234",
    "EDEPOSIT IN BRANCH 01/02/27 09:12:05 AM 99 CENTRAL AVE TEMPE AZ 9876",
  ]) {
    const row = deposit(description);
    assert.equal(transactionRuleFingerprint(row), "edeposit in branch");
    assert.equal(isAutoApprovalEligibleTransaction(row), true);
    assert.equal(isAutoApprovalEligibleTransaction({ ...row, pending: true }), false);
    assert.equal(isAutoApprovalEligibleTransaction({ ...row, amount_cents: 100 }), false);
    for (const invalid of [description + " RETURN", description.replace(" AZ ", " REVERSAL AZ "), "ONLINE TRANSFER FROM " + description]) {
      assert.equal(isAutoApprovalEligibleTransaction(deposit(invalid)), false);
    }
  }
});

test("ATM cash deposits match independently of location and receipt", () => {
  for (const description of [
    "ATM CASH DEPOSIT ON 11/01 8423 E McDonald Dr Scottsdale AZ 0004360 ATM ID 2201D CARD 0371",
    "ATM CASH DEPOSIT ON 12/15 Main St Phoenix AZ 0007999 ATM ID 45AB CARD 1234",
  ]) {
    const row = deposit(description);
    assert.equal(transactionRuleFingerprint(row), "atm cash deposit");
    assert.equal(isAutoApprovalEligibleTransaction(row), true);
    assert.equal(isAutoApprovalEligibleTransaction({ ...row, pending: true }), false);
    assert.equal(isAutoApprovalEligibleTransaction({ ...row, amount_cents: 100 }), false);
    assert.equal(isAutoApprovalEligibleTransaction(deposit(description + " REVERSAL")), false);
  }
});

test("mobile deposits share an independent rule across changing reference numbers", () => {
  const first = deposit("MOBILE DEPOSIT : REF NUMBER :316210601631");
  const second = deposit("MOBILE DEPOSIT : REF NUMBER :316210601109");
  assert.equal(transactionVendorRuleKey(first), "mobile deposit ref number");
  assert.equal(transactionVendorRuleKey(first), transactionVendorRuleKey(second));
  assert.equal(transactionRuleFingerprint(first), transactionRuleFingerprint(second));
  assert.equal(isAutoApprovalEligibleTransaction(first), true);
  assert.equal(transactionAutoRuleDirection(first), "inflow");
  assert.notEqual(transactionRuleFingerprint(first), transactionRuleFingerprint(deposit("Cherry Funding 5478807 WFBussinessChecking")));
  assert.equal(findBestMatchingBookkeepingAccountId(transactionRuleCandidates(first), [
    { normalizedVendor: normalizeVendorName(first.name), bookkeepingAccountId: "old-fee-for-service", matchType: "exact" },
    { normalizedVendor: "mobile deposit ref number", bookkeepingAccountId: "insurance-income", matchType: "exact" },
  ]), "insurance-income");
  assert.equal(isAutoApprovalEligibleTransaction(deposit("ATM CASH DEPOSIT ON 10/11")), false);
});
