import type { Transaction } from "plaid";

export type FinancialTransactionReviewStatus = "pending" | "reviewed" | "excluded";
export type FinancialRuleMatchType = "exact" | "contains";

export interface BookkeepingAccount {
  id: string;
  accountNumber: string | null;
  name: string;
  accountType: string;
  detailType: string | null;
  externalSource: "quickbooks" | "manual";
}

export interface FinancialTransaction {
  id: string;
  practice_id: string;
  connection_id: string;
  account_id: string | null;
  provider_account_id: string;
  provider_transaction_id: string;
  pending_transaction_id: string | null;
  transaction_date: string;
  authorized_date: string | null;
  transaction_datetime: string | null;
  authorized_datetime: string | null;
  name: string;
  merchant_name: string | null;
  original_description: string | null;
  amount_cents: number;
  currency_code: string;
  pending: boolean;
  payment_channel: string | null;
  website: string | null;
  logo_url: string | null;
  merchant_entity_id: string | null;
  counterparty_name: string | null;
  plaid_category_primary: string | null;
  plaid_category_detailed: string | null;
  plaid_category_confidence: string | null;
  bookkeeping_category: string | null;
  bookkeeping_account_id: string | null;
  category_source: "vendor_rule" | "manual" | null;
  review_status: FinancialTransactionReviewStatus;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  is_removed: boolean;
  removed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FinancialTransactionAccountSummary {
  id: string;
  connectionId: string;
  name: string;
  nickname: string | null;
  mask: string | null;
  accountType: string;
  accountSubtype: string | null;
  institutionName: string;
}

export interface FinancialLoanSummary {
  dailyPlan?: { balance: number; asOf: string; rate: number };
  id: string;
  name: string;
  lenderName: string;
  loanType: string;
  accountReference: string | null;
  bookkeepingAccountId: string;
  currentBalanceCents: number;
  scheduledPaymentCents: number | null;
  paymentFrequency: string | null;
  interestMethod: string;
  lastPrincipalCents: number | null;
  lastInterestCents: number | null;
  lastFeeCents: number | null;
  schedule: Array<{
    dueDate: string;
    paymentCents: number;
    principalCents: number;
    interestCents: number;
    feeCents: number;
  }>;
}

export interface FinancialTransactionDashboardData {
  transactions: FinancialTransaction[];
  accounts: FinancialTransactionAccountSummary[];
  bookkeepingAccounts: BookkeepingAccount[];
  loans: FinancialLoanSummary[];
  suggestedLoanByTransaction: Record<string, string>;
  suggestedBookkeepingAccountByTransaction: Record<string, string>;
  pendingCount: number;
  reviewedCount: number;
  currentMonthOutflowCents: number;
  currentMonthInflowCents: number;
  lastSyncedAt: string | null;
  connectionCount: number;
  connectionsNeedingConsent: number;
}

export interface FinancialTransactionUpsert {
  practice_id: string;
  connection_id: string;
  account_id: string | null;
  provider_account_id: string;
  provider_transaction_id: string;
  pending_transaction_id: string | null;
  transaction_date: string;
  authorized_date: string | null;
  transaction_datetime: string | null;
  authorized_datetime: string | null;
  name: string;
  merchant_name: string | null;
  original_description: string | null;
  amount_cents: number;
  currency_code: string;
  pending: boolean;
  payment_channel: string | null;
  website: string | null;
  logo_url: string | null;
  merchant_entity_id: string | null;
  counterparty_name: string | null;
  plaid_category_primary: string | null;
  plaid_category_detailed: string | null;
  plaid_category_confidence: string | null;
  is_removed: false;
  removed_at: null;
  updated_at: string;
}

export function mapPlaidTransaction({
  transaction,
  practiceId,
  connectionId,
  accountId,
  syncedAt,
}: {
  transaction: Transaction;
  practiceId: string;
  connectionId: string;
  accountId: string | null;
  syncedAt: string;
}): FinancialTransactionUpsert {
  const category =
    transaction.business_finance_category ?? transaction.personal_finance_category;
  const counterparty = transaction.counterparties?.[0];

  return {
    practice_id: practiceId,
    connection_id: connectionId,
    account_id: accountId,
    provider_account_id: transaction.account_id,
    provider_transaction_id: transaction.transaction_id,
    pending_transaction_id: transaction.pending_transaction_id,
    transaction_date: transaction.date,
    authorized_date: transaction.authorized_date,
    transaction_datetime: transaction.datetime,
    authorized_datetime: transaction.authorized_datetime,
    name: transaction.name.trim() || "Unlabeled transaction",
    merchant_name: transaction.merchant_name?.trim() || null,
    original_description: transaction.original_description?.trim() || null,
    amount_cents: Math.round(transaction.amount * 100),
    currency_code:
      transaction.iso_currency_code ?? transaction.unofficial_currency_code ?? "USD",
    pending: transaction.pending,
    payment_channel: transaction.payment_channel ?? null,
    website: transaction.website ?? counterparty?.website ?? null,
    logo_url: transaction.logo_url ?? counterparty?.logo_url ?? null,
    merchant_entity_id: transaction.merchant_entity_id ?? null,
    counterparty_name: counterparty?.name?.trim() || null,
    plaid_category_primary: category?.primary ?? null,
    plaid_category_detailed: category?.detailed ?? null,
    plaid_category_confidence: category?.confidence_level ?? null,
    is_removed: false,
    removed_at: null,
    updated_at: syncedAt,
  };
}

export function transactionDisplayName(
  transaction: Pick<FinancialTransaction, "merchant_name" | "counterparty_name" | "name">,
) {
  return transaction.merchant_name ?? transaction.counterparty_name ?? transaction.name;
}

export function normalizeVendorName(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 300);
}

type RuleTransaction = Pick<FinancialTransaction, "merchant_name" | "counterparty_name" | "name">
  & Partial<Pick<FinancialTransaction, "original_description" | "amount_cents">>;

// Only recognize the bank's settlement formats, not arbitrary mentions of a processor.
export function recurringDepositFingerprint(transaction: RuleTransaction) {
  const source = (transaction.original_description ?? transaction.name).trim();
  if (/^edeposit in branch \d{1,2}\/\d{1,2}\/\d{2,4} \d{1,2}:\d{2}:\d{2} [ap]m .+ \d{4}$/i.test(source)
    && !/\b(?:reversal|reversed|return(?:ed)?|adjustment|correction|chargeback|refund|fee)\b/i.test(source)) {
    return "edeposit in branch";
  }
  if (/^ATM CASH DEPOSIT ON \d{1,2}\/\d{1,2} .+ \d+ ATM ID [A-Z0-9]+ CARD \d{4}$/i.test(source)
    && !/\b(?:reversal|reversed|return(?:ed)?|adjustment)\b/i.test(source)) {
    return "atm cash deposit";
  }
  if (/^mobile deposit\s*:\s*ref number\s*:\s*\d+$/i.test(source)) {
    return "mobile deposit ref number";
  }
  if (/^cherry funding \d+ wfbussinesschecking$/i.test(source)) {
    return "cherry funding wfbussinesschecking";
  }
  if (/^5\/3 bankcard sys comb\. dep\. \d+ \d+ worldpay comb\. dep\. term \d+$/i.test(source)) {
    return "5 3 bankcard sys comb dep worldpay comb dep term";
  }
  return null;
}

export function transactionAutoRuleDirection(transaction: Pick<FinancialTransaction, "amount_cents">) {
  return transaction.amount_cents < 0 ? "inflow" : "outflow";
}

export function dentalSupplierFingerprint(transaction: RuleTransaction) {
  const source = (transaction.original_description || transaction.name).trim();
  // Prefer the marketplace descriptor over bank-enriched seller names.
  if (/^net32\s*\*/i.test(source) || /^net32(?:\.com)?$/i.test(source)) return "net32";
  if (/^frontier dental(?:\s|$)/i.test(source)) return "frontier dental";
  return null;
}

export function transactionVendorRuleKey(transaction: RuleTransaction) {
  const supplier = dentalSupplierFingerprint(transaction);
  if (supplier) return supplier;
  if (transaction.amount_cents !== undefined && transaction.amount_cents < 0) {
    const deposit = recurringDepositFingerprint(transaction);
    if (deposit) return deposit;
  }
  const sources = [transaction.original_description, transaction.name].filter(
    (value): value is string => Boolean(value),
  );
  const vendor = normalizeVendorName(transactionDisplayName(transaction));
  if (vendor !== "zelle" && !sources.some((source) => /^\s*zelle\b/i.test(source))) {
    return vendor;
  }
  // Payment rails are not vendors. Only learn a recipient when the bank identifies one.
  const keys = sources.flatMap((source) => {
    const match = source.match(/^\s*zelle\s+(to|from)\s+(.+?)\s+on\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/i);
    const recipient = match && normalizeVendorName(match[2]);
    return recipient ? [`zelle ${match![1].toLowerCase()} ${recipient}`] : [];
  });
  return keys.length && new Set(keys).size === 1 ? keys[0] : "";
}

export function transactionRuleCandidates(transaction: RuleTransaction) {
  const key = transactionVendorRuleKey(transaction);
  if (dentalSupplierFingerprint(transaction)) return [key];
  // Ignore old reference-specific categories once a shared deposit identity exists.
  if ((transaction.amount_cents ?? 0) < 0 && recurringDepositFingerprint(transaction)) {
    return [key];
  }
  if (!key || key.startsWith("zelle ")) return key ? [key] : [];
  return [key, transaction.name, transaction.original_description]
    .filter((value): value is string => Boolean(value))
    .map(normalizeVendorName);
}

function retailMerchantFingerprint(transaction: RuleTransaction) {
  const source = (transaction.original_description ?? transaction.name).trim();
  const merchant = normalizeVendorName(transaction.merchant_name ?? "");
  // Match known purchase descriptors before numeric-reference stripping loses the vendor.
  if (merchant === "walmart" && /^(?:walmart(?:\.com)?\s*\d*|wm supercenter(?:\s*#?\d+)?)$/i.test(source)) {
    return "walmart purchases";
  }
  if (merchant === "netflix" && /^netflix(?:\.com)?$/i.test(source)) {
    return "netflix subscription";
  }
  return null;
}

export function transactionRuleFingerprint(
  transaction: Pick<
    FinancialTransaction,
    "name" | "merchant_name" | "counterparty_name" | "original_description"
  >,
) {
  const retail = retailMerchantFingerprint(transaction);
  if (retail) return retail;
  const supplier = dentalSupplierFingerprint(transaction);
  if (supplier) return supplier === "net32" ? "net32 marketplace" : supplier;
  const deposit = recurringDepositFingerprint(transaction);
  if (deposit) return deposit;
  const recipient = transactionVendorRuleKey(transaction);
  if (recipient.startsWith("zelle ")) return recipient;
  const source = transaction.original_description ?? transaction.name;
  return normalizeVendorName(source)
    .split(" ")
    .filter((token) => !/\d/.test(token))
    .join(" ")
    .slice(0, 300);
}

export function isAutoApprovalEligibleTransaction(
  transaction: Pick<
    FinancialTransaction,
    | "amount_cents"
    | "pending"
    | "name"
    | "merchant_name"
    | "counterparty_name"
    | "original_description"
  >,
) {
  if (transaction.pending || transaction.amount_cents === 0) return false;
  const bankDescription = transaction.original_description ?? transaction.name;
  // Even an unmatched card transfer is not a merchant expense.
  if (/^\s*(?:online transfer|(?:online )?payment to)\b.*\bcard\b/i.test(bankDescription)) return false;
  const deposit = recurringDepositFingerprint(transaction);
  if (transaction.amount_cents < 0) return deposit !== null;
  if (retailMerchantFingerprint(transaction)) return true;
  if (dentalSupplierFingerprint(transaction)) return true;
  // A reversal using the same description must not learn or use a deposit rule.
  if (deposit) return false;
  if (/^BUSINESS TO BUSINESS ACH EverBank, N\.A\. EverBank /i.test(bankDescription)) return false;
  // Only an unambiguous outgoing recipient can learn an account-scoped rule.
  // Generic Zelle labels and incoming transfers remain in manual review.
  if (transactionVendorRuleKey(transaction).startsWith("zelle to ")) return true;
  const fingerprint = transactionRuleFingerprint(transaction);
  // A bank-identified merchant can have a short name (for example McDonald's).
  // Keep the stricter description-only heuristic for unidentified transactions.
  const identifiedMerchant = transaction.merchant_name
    ? normalizeVendorName(transaction.merchant_name)
    : "";
  if (fingerprint.length < 8) return false;
  if (fingerprint.split(" ").length < 3 && identifiedMerchant !== fingerprint) return false;
  return !/(^| )(online transfer|wire transfer|credit card payment|loan payment|mortgage payment|payment thank you|epayment ach pmt|zelle|line of credit)( |$)/.test(
    fingerprint,
  );
}

export function findMatchingBookkeepingAccountId(
  normalizedVendor: string,
  rules: Array<{
    normalizedVendor: string;
    bookkeepingAccountId: string;
    matchType: FinancialRuleMatchType;
  }>,
) {
  const exact = rules.find(
    (rule) => rule.normalizedVendor !== "zelle" && rule.matchType === "exact" && rule.normalizedVendor === normalizedVendor,
  );
  if (exact) return exact.bookkeepingAccountId;

  return rules
    .filter(
      (rule) =>
        rule.normalizedVendor !== "zelle" && rule.matchType === "contains" && normalizedVendor.includes(rule.normalizedVendor),
    )
    .sort((left, right) => right.normalizedVendor.length - left.normalizedVendor.length)[0]
    ?.bookkeepingAccountId;
}

export function findBestMatchingBookkeepingAccountId(
  normalizedCandidates: string[],
  rules: Array<{
    normalizedVendor: string;
    bookkeepingAccountId: string;
    matchType: FinancialRuleMatchType;
  }>,
) {
  return rules
    .filter((rule) =>
      rule.normalizedVendor !== "zelle" && normalizedCandidates.some((candidate) =>
        rule.matchType === "exact"
          ? candidate === rule.normalizedVendor
          : candidate.includes(rule.normalizedVendor),
      ),
    )
    .sort((left, right) =>
      right.normalizedVendor.length - left.normalizedVendor.length ||
      Number(right.matchType === "exact") - Number(left.matchType === "exact"),
    )[0]?.bookkeepingAccountId;
}

export function calculateTransactionTotals(
  transactions: Pick<FinancialTransaction, "amount_cents" | "is_removed" | "pending">[],
) {
  return transactions.reduce(
    (totals, transaction) => {
      if (transaction.is_removed || transaction.pending) return totals;
      if (transaction.amount_cents >= 0) totals.outflowCents += transaction.amount_cents;
      else totals.inflowCents += Math.abs(transaction.amount_cents);
      return totals;
    },
    { outflowCents: 0, inflowCents: 0 },
  );
}

export function calculateCashMovement(
  transactions: Pick<FinancialTransaction, "amount_cents" | "is_removed" | "pending">[],
) {
  const totals = calculateTransactionTotals(transactions);
  return {
    ...totals,
    netCents: totals.inflowCents - totals.outflowCents,
  };
}
