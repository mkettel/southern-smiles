import { z } from "zod";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";
import { sumCents, type statements } from "./finance-statements";
import { parseCents } from "./adjustment-fields";

const dollars = z.number().int().nonnegative().max(99999999999999);
export const assetSource = z.object({
  asset_code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9._/-]{0,63}$/),
  asset_name: z.string().trim().min(2).max(140),
  ledger_key: z.string().startsWith("bookkeeping:").max(160),
  as_of: z.iso.date(),
  in_service: z.iso.date(),
  disposed_on: z.iso.date().nullable(),
  cost_cents: dollars.positive(),
  accumulated_cents: dollars,
  ytd_expense_cents: dollars,
  method: z.string().trim().min(2).max(100),
  reference: z.string().trim().min(5).max(240),
});
export const assetRecord = assetSource.extend({
  id: z.uuid(),
  practice_id: z.literal(OWNER_BANK_PRACTICE),
  created_at: z.string().datetime({ offset: true }),
});
export type AssetRecord = z.infer<typeof assetRecord>;
export function parseAsset(form: FormData) {
  const read = (key: string) => String(form.get(key) ?? "").trim();
  const currency = (key: string) => {
    if (!read(key)) throw Error("Enter all three amounts, including zeros");
    return parseCents(read(key));
  };
  const v = assetSource.parse({
    ...Object.fromEntries(form),
    disposed_on: read("disposed_on") || null,
    cost_cents: currency("cost"),
    accumulated_cents: currency("accumulated"),
    ytd_expense_cents: currency("ytd"),
  });
  if (
    v.in_service > v.as_of ||
    (v.disposed_on && (v.disposed_on < v.in_service || v.disposed_on > v.as_of)) ||
    v.cost_cents < v.accumulated_cents ||
    v.accumulated_cents < v.ytd_expense_cents
  )
    throw Error("Invalid service dates or depreciation");
  return v;
}
export const isContra = (name: string) => /accumulated|depreciation|amortization/i.test(name);
export function assetWorkpaper(
  records: AssetRecord[],
  report: ReturnType<typeof statements>,
  depreciationYtd: number,
) {
  const versions = assetRecord
    .array()
    .parse(records)
    .filter((a) => a.as_of <= report.through)
    .sort(
      (a, b) =>
        a.as_of.localeCompare(b.as_of) ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id),
    );
  const latest = [...new Map(versions.map((a) => [a.asset_code, a])).values()].sort((a, b) =>
    a.asset_code.localeCompare(b.asset_code),
  );
  const active = latest.filter((a) => !a.disposed_on);
  const fixed = report.extract.account_activity.filter(
    (a) => a.account_type.toLowerCase() === "fixed assets",
  );
  const costs = fixed.filter((a) => !isContra(a.account_name));
  const gross = sumCents(costs.map((a) => a.closing_net_cents));
  const accumulated =
    -sumCents(fixed.filter((a) => isContra(a.account_name)).map((a) => a.closing_net_cents)) || 0;
  const stale = latest.filter((a) => !a.disposed_on && a.as_of !== report.through);
  const annual = latest.filter(
    (a) =>
      a.as_of.slice(0, 4) === report.through.slice(0, 4) &&
      (!a.disposed_on || a.disposed_on.slice(0, 4) === report.through.slice(0, 4)),
  );
  const differences = [
    ...new Set([...costs.map((a) => a.account_key), ...active.map((a) => a.ledger_key)]),
  ].map((key) => {
    const a = costs.find((c) => c.account_key === key);
    const listed = sumCents(active.filter((s) => s.ledger_key === key).map((s) => s.cost_cents));
    return {
      key,
      name: a?.account_name ?? "No posted balance",
      listed,
      ledger: a?.closing_net_cents ?? 0,
      delta: sumCents([a?.closing_net_cents ?? 0, -listed]),
    };
  });
  const totals = [
    { name: "Acquisition cost", ledger: gross, listed: sumCents(active.map((a) => a.cost_cents)) },
    {
      name: "Accumulated depreciation",
      ledger: accumulated,
      listed: sumCents(active.map((a) => a.accumulated_cents)),
    },
    {
      name: "YTD depreciation",
      ledger: depreciationYtd,
      listed: sumCents(annual.map((a) => a.ytd_expense_cents)),
    },
  ];
  const status = !latest.length
    ? "Register not supplied"
    : stale.length
      ? "Refresh asset values"
      : totals.some((t) => t.ledger !== t.listed) || differences.some((a) => a.delta !== 0)
        ? "Register and journal differ"
        : "Amounts agree";
  return { versions, latest, differences, totals, status, stale: stale.length };
}
