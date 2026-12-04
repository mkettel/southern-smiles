import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isOwnerBankStat, OWNER_BANK_STAT_IDS } from "./owner-bank-stats";

test("only the two balance stats are managed, from the launch week", () => {
  for (const id of OWNER_BANK_STAT_IDS) {
    assert.equal(isOwnerBankStat(id, "2026-11-23"), false);
    assert.equal(isOwnerBankStat(id, "2026-11-30"), true);
  }
  assert.equal(isOwnerBankStat("55af1edc-0e44-4019-8f71-1fd7098e87e6", "2026-12-07"), false);
});

test("Friday schedule is 15:45 Phoenix / 22:45 UTC; morning job stays", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(config.crons.find((c: {path: string}) => c.path === "/api/cron/owner-bank-stats"), {
    path: "/api/cron/owner-bank-stats", schedule: "45 22 * * 5",
  });
  assert.equal(config.crons.find((c: {path: string}) => c.path === "/api/cron/financial-balances").schedule, "0 13 * * *");
});
