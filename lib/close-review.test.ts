import assert from "node:assert/strict";
import test from "node:test";
import { closeReview, closeWindow, locateReview, reviewHref, reviewRows } from "./close-review";
import { uid } from "./testing/practice-db";

const period = "2026-12";
const target = { id: uid(101), transaction_date: "2026-12-27", is_removed: false };
const request = closeReview({ close: period, transaction: target.id }, period);

test("a deep link identifies one exact transaction, not the first row on the newest page", () => {
  const href = reviewHref(period, target.id);
  const url = new URL(href, "https://example.com");
  assert.equal(url.pathname, "/admin/financial-transactions");
  assert.deepEqual(closeReview(Object.fromEntries(url.searchParams), period), request);
  assert.equal(locateReview([{ ...target, id: uid(102) }, target], request), target);
  assert.equal(locateReview([target], { close: period }), null);
  assert.equal(reviewHref(period), "/admin/financial-transactions?close=2026-12");
});

test("removed, missing, malformed, or moved targets never fall back to a different transaction", () => {
  for (const change of [
    { is_removed: true },
    { id: uid(104) },
    { transaction_date: "2027-01-02" },
    { transaction_date: "2026-12-99" },
  ]) {
    assert.throws(() => locateReview([{ ...target, ...change }], request), /no longer available/);
  }
  for (const params of [
    { close: "2026-08" },
    { close: "2027-01" },
    { close: "2026-00" },
    { close: ["2026-12", "2026-10"] },
    { transaction: target.id },
    { close: period, transaction: "not-an-id" },
  ]) {
    assert.throws(() => closeReview(params, period));
  }
});

test("only adjacent weeks are fetched for cross-month transfer matching", () => {
  assert.deepEqual(closeWindow(period), { first: "2026-11-24", last: "2027-01-07" });
  assert.deepEqual(closeWindow("2028-02"), { first: "2028-01-25", last: "2028-03-07" });
  assert.throws(() => closeWindow("2026-13"));
});

test("stable pagination handles deep months, empty accounts, and lower API row caps", async () => {
  const data = Array.from({ length: 1201 }, (_, i) => ({ id: uid(i) }));
  const calls: number[] = [];
  assert.deepEqual(
    await reviewRows(async (start, end) => {
      assert.equal(end - start, 499);
      calls.push(start);
      return { error: null, data: data.slice(start, start + 300), count: data.length };
    }),
    data,
  );
  assert.deepEqual(calls, [0, 300, 600, 900, 1200]);
  assert.deepEqual(await reviewRows(async () => ({ error: null, data: [], count: 0 })), []);
});

test("unexpected gaps and unstable counts fail closed instead of presenting a partial month", async () => {
  for (const invalid of [
    { error: "busy" },
    { count: null },
    { count: NaN },
    { count: 0 },
    { count: 3 },
    { data: null },
    { data: [] },
    { data: [target] },
    { data: [{ id: "" }] },
  ]) {
    await assert.rejects(
      reviewRows(async (start) => ({
        error: null,
        count: 2,
        data: start ? [{ id: uid(105) }] : [target],
        ...(start ? invalid : {}),
      })),
      /closing month|Closing month/,
    );
  }
});
