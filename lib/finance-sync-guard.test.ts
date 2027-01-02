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
test("deselected bank details are excluded while a journal reference and audit revisions survive", async () => {
  const db = await practiceDb();
  try {
    const capture = async (table: string) => {
      const result = await db.query<{ body: string }>(
        "select convert_from(payload,'UTF8') as body from (" + payloadSql(table) + ") x",
      );
      return JSON.parse(result.rows[0].body);
    };
    const changes = async () =>
      (await db.query("select relation_name,prior,result from accounting_change_history")).rows;
    await db.exec(`
   alter table financial_loan_payments add column financial_transaction_id uuid;
   create table financial_loan_auto_postings(schedule_entry_id uuid,financial_transaction_id uuid);
   create table owner_bank_snapshots(week_start date,account_balances jsonb);
   update financial_accounts set included_in_bookkeeping=false, name='Private account' where id='${uid(11)}';
  `);
    const revision = (await changes()).length;
    await db.exec(`
   update financial_accounts set mask='8800' where id='${uid(11)}';
   insert into financial_transactions(id,practice_id,account_id,name,transaction_date) values
     ('${uid(85)}','${pid}','${uid(11)}','Previously booked','2026-12-02'),
     ('${uid(86)}','${pid}','${uid(11)}','Private purchase','2026-12-04');
   insert into financial_balance_snapshots values ('${uid(87)}','${pid}','${uid(11)}',7654321);
  `);
    assert.equal((await changes()).length, revision);
    await db.exec(`
   insert into financial_transactions(id,practice_id,account_id,name,transaction_date) values
     ('${uid(84)}','${pid}','${uid(10)}','Business','2026-12-02');
   insert into financial_balance_snapshots values ('${uid(88)}','${pid}','${uid(10)}',123);
   insert into accounting_journal_entries(id,practice_id,entry_date,description,source_transaction_id,source_type,status)
     values ('${uid(89)}','${pid}','2026-12-02','Historical void','${uid(85)}','bank_transaction','voided');
   insert into owner_bank_snapshots values
     ('2026-12-01','[{"account_id":"${uid(11)}"}]'), ('2026-12-08','[{"account_id":"${uid(10)}"}]');
  `);
    assert.deepEqual(
      (await capture("financial_transactions")).map((t: { id: string }) => t.id),
      [uid(84), uid(85)],
    );
    assert.equal((await capture("financial_balance_snapshots")).length, 1);
    assert.equal((await capture("owner_bank_snapshots")).length, 1);
    const stub = (await capture("financial_accounts"))[1];
    assert.equal(stub.name, "Excluded account");
    assert.equal(stub.mask, null);
    const linkedRevision = (await changes()).length;
    await db.exec(`update financial_transactions set name='Private details' where id='${uid(85)}'`);
    const log = await changes();
    assert.equal(log.length, linkedRevision + 1);
    assert.doesNotMatch(JSON.stringify(log), /Private|7654321|8800/);
    await db.exec(
      `update financial_accounts set included_in_bookkeeping=true, name='Reconnected', mask='1200' where id='${uid(11)}'`,
    );
    const renewed = await changes();
    assert.equal(renewed.length, log.length + 1);
    assert.doesNotMatch(JSON.stringify(renewed), /Private|7654321|8800/);
    assert.equal((await capture("financial_balance_snapshots")).length, 2);
  } finally {
    await db.close();
  }
});
