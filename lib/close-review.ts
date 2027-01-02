import { z } from "zod";
import { boundaries } from "./monthly-close";

const month = z.string().regex(/^20\d\d-(0[1-9]|1[012])$/);
const query = z.object({ close: month, transaction: z.uuid().optional() });

export function closeReview(input: unknown, latest: string) {
  const value = query.parse(input);
  if (value.close < "2026-09" || value.close > latest) throw Error("Not a Board month");
  return value;
}
export function reviewHref(period: string, id?: string) {
  const params = query.parse({ close: period, transaction: id });
  const url = new URLSearchParams({ close: params.close });
  if (params.transaction) url.set("transaction", params.transaction);
  return "/admin/financial-transactions?" + url.toString();
}
export function closeWindow(period: string) {
  const { first, closing } = boundaries(period);
  const offset = (date: string, n: number) =>
    new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10);
  // The existing manual transfer candidate search allows seven calendar days.
  return { first: offset(first, -7), last: offset(closing, 7) };
}
export async function reviewRows<T extends { id: string }>(
  read: (
    first: number,
    last: number,
  ) => PromiseLike<{ data: T[] | null; error: unknown; count: number | null }>,
) {
  const rows: T[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  do {
    const page = await read(rows.length, rows.length + 499);
    if (
      page.error ||
      !page.data ||
      page.count === null ||
      !Number.isSafeInteger(page.count) ||
      page.count < 0 ||
      (total !== undefined && page.count !== total)
    )
      throw Error("Incomplete closing month");
    total = page.count;
    for (const row of page.data) {
      if (!row.id || ids.has(row.id)) throw Error("Closing month changed");
      ids.add(row.id);
      rows.push(row);
    }
    if (rows.length > total || (!page.data.length && rows.length < total))
      throw Error("Truncated closing month");
  } while (rows.length < total);
  return rows;
}
export function locateReview<T extends { id: string; transaction_date: string; is_removed: boolean }>(
  rows: T[],
  request: z.output<typeof query>,
) {
  if (!request.transaction) return null;
  const target = rows.find(
    (t) =>
      t.id === request.transaction &&
      t.transaction_date.startsWith(request.close + "-") &&
      z.iso.date().safeParse(t.transaction_date).success &&
      !t.is_removed,
  );
  if (!target) throw Error("The requested transaction is no longer available in this month");
  return target;
}
