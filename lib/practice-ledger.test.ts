import test from "node:test";
import assert from "node:assert/strict";
import { practiceDb, pid, owner, uid } from "./testing/practice-db";

test("practice guard enforces the old and new period without blocking late feed data", async () => {
  const db = await practiceDb();
  const insert = (
    d: string,
    id = 20,
    p = pid,
  ) => `insert into accounting_journal_entries(id,practice_id,entry_date,description,source_type)
    values ('${uid(id)}','${p}','${d}','Example','manual')`;
  const pair = (
    month: string,
    id: number,
  ) => `insert into financial_transactions(id,practice_id,account_id,name,amount_cents,transaction_date)
    values ('${uid(id)}','${pid}','${uid(10)}','ONLINE PAYMENT TO PRACTICE CASH CARD XXXXXXXX2000',500,'${month}-03'),
      ('${uid(id + 1)}','${pid}','${uid(11)}','PAYMENT THANK YOU',-500,'${month}-03')`;
  try {
    await assert.rejects(db.exec(insert("2026-08-31")), /Protected period/);
    await assert.rejects(db.exec(insert("2026-11-01")), /Protected period/);
    await assert.rejects(db.exec(insert("2026-12-01")), /Incomplete posted journal/);
    await db.exec(insert("2026-11-01", 21, uid(1)));
    await db.exec(pair("2026-11", 30));
    await db.exec(pair("2026-12", 32));
    await db.exec(`update financial_transactions set name='PAYMENT RECEIVED' where id='${uid(31)}'`);
    await assert.rejects(
      db.exec(`update financial_transactions set review_status='reviewed',transaction_date='2026-12-02'
      where id='${uid(31)}'`),
      /Protected period/,
    );
    assert.deepEqual((await db.query(`select auto_post_named_card_payments('${pid}') n`)).rows, [{ n: 1 }]);
    assert.deepEqual(
      (
        await db.query(
          `select review_status s,count(*)::int n from financial_transactions group by s order by s`,
        )
      ).rows,
      [
        { s: "pending", n: 2 },
        { s: "reviewed", n: 2 },
      ],
    );
    await assert.rejects(
      db.exec(`update accounting_journal_entries set entry_date='2026-11-01' where practice_id='${pid}'`),
      /Protected period/,
    );
    await assert.rejects(
      db.exec(`update accounting_journal_lines set practice_id='${uid(1)}'`),
      /between practices/,
    );
    await assert.rejects(
      db.exec(`insert into accounting_journal_lines(practice_id,journal_entry_id,bookkeeping_account_id,debit_cents)
      select '${uid(1)}',id,'${uid(8)}',500 from accounting_journal_entries where practice_id='${pid}'`),
      /Mismatched/,
    );
    await assert.rejects(
      db.exec(
        `insert into financial_loan_payments values (gen_random_uuid(),'${pid}','${uid(35)}','2026-11-25',null)`,
      ),
      /Protected loan/,
    );
    for (const who of [uid(3), uid(4), uid(5)])
      await assert.rejects(
        db.exec(`
      insert into financial_close_versions values ('${pid}','2026-12','def','{}','Signed','${who}')`),
        /Invalid close signer/,
      );
    await db.exec(
      `insert into financial_close_versions values ('${pid}','2026-12','def','{}','Signed','${owner}')`,
    );
    await assert.rejects(db.exec("update accounting_journal_lines set memo='Overwrite'"), /Protected period/);
    await assert.rejects(
      db.exec("delete from accounting_journal_entries where practice_id='" + pid + "'"),
      /Protected period/,
    );
    await assert.rejects(
      db.exec("update financial_accounts set account_type='other' where id='" + uid(10) + "'"),
      /locked/,
    );
    assert.equal(
      (
        await db.query(
          "select * from accounting_change_history where operation='UPDATE' and prior is not null and result is not null",
        )
      ).rows.length,
      3,
    );
    assert.equal(
      (
        await db.query(
          "select * from accounting_change_history where relation_name='financial_close_versions' and actor_id='" +
            owner +
            "'",
        )
      ).rows.length,
      2,
    );
    await db.exec("set role service_role");
    await assert.rejects(db.exec("delete from accounting_change_history"), /permission denied/);
    await db.exec("set role authenticated");
    await assert.rejects(db.exec("select * from accounting_change_history"), /permission denied/);
  } finally {
    await db.close();
  }
});
