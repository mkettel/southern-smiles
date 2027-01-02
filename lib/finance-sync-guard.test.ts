import { test } from "node:test";
import assert from "node:assert/strict";
import { migration, owner, pid, practiceDb, uid } from "./testing/practice-db";
import { payloadSql, redacted } from "../scripts/finance-recovery/source";
import { release } from "../scripts/finance-recovery/rehearse";
import { releaseCheckSql, releaseStatus } from "../scripts/finance-recovery/release-check";

test("release checks reject a partial roll-out, changed grants, disabled guards and a missing evidence column", async () => {
  const db = await practiceDb();
  try {
    const read = async () => releaseStatus((await db.query(releaseCheckSql)).rows);
    assert.equal((await read()).status, "incomplete");
    await db.exec(`create table supply_invoice_events (id uuid primary key);
       alter table financial_transactions add column connection_id uuid;`);
    for (const file of release) {
      if (!file.includes("_practice_ledger_guardrails")) await db.exec(migration(file.slice(0, -4)));
    }
    const ready = await read();
    assert.deepEqual(ready.invalid, []);
    assert.deepEqual(ready.missing, []);
    assert.equal(ready.status, "installed");
    await db.exec(`begin;
      alter table financial_connections disable trigger practice_feed_gate;
      grant update on accounting_adjustments to service_role;
      grant execute on function public.finance_bank_line(uuid,uuid,bigint,text,jsonb) to authenticated;
      alter table accounting_payroll_runs disable row level security;
      alter table accounting_close_resolutions rename column bank_date to renamed;`);
    const broken = await read();
    assert.deepEqual(broken.invalid, [
      "function:public.finance_bank_line",
      "table:accounting_adjustments",
      "table:accounting_payroll_runs",
      "trigger:financial_connections.practice_feed_gate",
    ]);
    assert.deepEqual(broken.missing, ["column:accounting_close_resolutions.bank_date"]);
    assert.equal(broken.status, "incomplete");
    await db.exec("rollback");
    assert.equal((await read()).status, "installed");
    assert.throws(() => releaseStatus([]));
  } finally {
    await db.close();
  }
});

async function setup() {
  const db = await practiceDb();
  try {
    await db.exec(`
      alter table financial_connections
        add column status text default 'active',add column transactions_status text default 'ready',
        add column transactions_last_synced_at timestamptz default now(),
        add column transactions_cursor text default 'test-cursor',
        add column access_token_ciphertext text default 'test-secret',
        add column transactions_last_error text default 'test-error',
        add column last_error text default 'test-error', add column unexpected text default 'test-unknown';
      alter table financial_transactions add column connection_id uuid;
      ${migration("20270102064350_practice_adjustments")}
      ${migration("20270102082412_practice_feed_guard")}
      grant insert,update,delete on financial_connections,financial_accounts,financial_transactions to service_role;
      set role service_role;
      insert into financial_connections(id,practice_id) values ('${uid(20)}','${pid}'),('${uid(21)}','${uid(1)}');
    `);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
test("sync readiness invalidates a pending close without copying provider credentials, cursors or errors", async () => {
  const db = await setup();
  try {
    const current = async () =>
      (await db.query<{ n: number }>("select count(*)::int n from accounting_change_history")).rows[0].n;
    const start = await current();
    const sign = () => db.query("select finance_assert_revision($1,$2,$3)", [pid, owner, start]);
    await sign();
    await db.exec(`update financial_connections set transactions_cursor='test-cursor-2', access_token_ciphertext='test-secret-2',
        last_error='test-error-2', transactions_last_error='test-error-3';
        update financial_connections set transactions_status='error' where practice_id='${uid(1)}'`);
    await sign();
    assert.equal(await current(), start);
    await db.exec(`update financial_connections set transactions_status='error' where id='${uid(20)}'`);
    await assert.rejects(sign(), (err: { code?: string }) => err.code === "P7002");
    await db.exec(
      `update financial_connections set transactions_last_synced_at=now()+interval '1 hour' where id='${uid(20)}';`,
    );
    assert.equal(await current(), start + 2);
    const history = await db.query<{
      prior: object | null;
      result: object | null;
      operation: string;
    }>(`select prior,result,operation
        from accounting_change_history where relation_name='financial_connections' order by changed_at`);
    assert.deepEqual(
      history.rows.map((r) => r.operation),
      ["INSERT", "UPDATE", "UPDATE"],
    );
    assert.equal(history.rows[0].prior, null);
    for (const row of history.rows) {
      for (const value of [row.prior, row.result]) {
        if (value !== null)
          assert.deepEqual(Object.keys(value).sort(), [
            "id",
            "status",
            "transactions_last_synced_at",
            "transactions_status",
          ]);
      }
    }
    assert.doesNotMatch(JSON.stringify(history.rows), /test-(secret|cursor|error|unknown)/);
    const rows = (
      await db.query<{ body: string }>(
        `select convert_from(payload,'UTF8') as body from (${payloadSql("financial_connections")}) x`,
      )
    ).rows;
    const snapshot = JSON.parse(rows[0].body);
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0].id, uid(20));
    assert.equal(snapshot[0].status, "reconnect_required");
    assert.equal(snapshot[0].access_token_ciphertext, redacted);
    assert.equal(snapshot[0].transactions_cursor, null);
    assert.equal(snapshot[0].transactions_last_error, null);
    assert.equal(snapshot[0].last_error, null);
    assert(!("unexpected" in snapshot[0]));
    assert.doesNotMatch(rows[0].body, /test-(secret|cursor|error|unknown)/);
    await db.exec(`delete from financial_connections where id='${uid(20)}'`);
    assert.equal(await current(), start + 3);
  } finally {
    await db.close();
  }
});
test("a practice bank and a household connection cannot be combined in either direction", async () => {
  const db = await setup();
  try {
    await assert.rejects(
      db.exec(`update financial_connections set practice_id='${uid(1)}' where id='${uid(20)}'`),
      /between practices/,
    );
    for (const [tenant, conn, bank] of [
      [pid, uid(21), uid(10)],
      [uid(1), uid(20), uid(12)],
    ]) {
      await assert.rejects(
        db.exec(`update financial_accounts set connection_id='${conn}' where id='${bank}'`),
        /Mismatched bank/,
      );
      await assert.rejects(
        db.exec(`insert into financial_transactions(id,practice_id,connection_id,account_id)
        values ('${uid(24)}','${tenant}','${conn}','${bank}')`),
        /Mismatched bank/,
      );
    }
    await db.exec(`update financial_accounts set connection_id='${uid(20)}' where id='${uid(10)}';
        update financial_accounts set connection_id='${uid(21)}' where id='${uid(12)}';
        insert into financial_transactions(id,practice_id,connection_id,account_id)
        values ('${uid(24)}','${pid}','${uid(20)}','${uid(10)}')`);
    assert.equal(
      (await db.query("select * from accounting_change_history where relation_name='financial_accounts'"))
        .rows.length,
      1,
    );
  } finally {
    await db.close();
  }
});
