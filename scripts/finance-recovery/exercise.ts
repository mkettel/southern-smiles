import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  evidencePdf,
  previewAdjustment,
  reverseLines,
  versionOf,
  type Draft,
} from "../../lib/finance-adjustments";
import { effectiveLedger, statements, type SourceBaseline } from "../../lib/finance-statements";
import { fingerprint } from "../../lib/finance-integrity";
import { practice, payloadSql } from "./source";
import { readLedger } from "./snapshot-input";

async function refuse(db: PGlite, code: string, attempt: () => Promise<unknown>) {
  await db.exec("savepoint denial");
  let blocked = false;
  try {
    await attempt();
  } catch (error) {
    if ((error as { code?: string }).code !== code) throw error;
    blocked = true;
  } finally {
    await db.exec("rollback to savepoint denial; release savepoint denial");
  }
  if (!blocked) throw Error("Expected a refusal");
}

// Only used on the throwaway PGlite instance inside restore(). No remote
// client, no captured function bodies, and no commit path, even on success.
export async function exerciseRelease(
  db: PGlite,
  sources: SourceBaseline[],
  today: string,
  progress: (step: string) => void,
) {
  if (!(db instanceof PGlite)) throw Error("Isolated database required");
  const actor = randomUUID();
  const revision = async () =>
    (
      await db.query<{ n: number }>(
        "select count(*)::int n from public.accounting_change_history where practice_id=$1",
        [practice],
      )
    ).rows[0].n;
  const ledger = async () => {
    const copy: Record<string, string> = {};
    for (const name of [
      "accounting_journal_entries",
      "accounting_journal_lines",
      "bookkeeping_accounts",
      "financial_accounts",
    ]) {
      const query = "select convert_from(payload,'UTF8') as body from (" + payloadSql(name) + ") t";
      copy[name] = (await db.query<{ body: string }>(query)).rows[0].body;
    }
    return readLedger(copy);
  };
  const change = async (d: Draft, command: string, payload: object, expected?: number, who = actor) =>
    db.query("select public.finance_adjustment_transition($1,$2,$3,$4,$5,$6)", [
      practice,
      who,
      expected ?? (await revision()),
      d.id,
      command,
      JSON.stringify(payload),
    ]);
  const start = await revision();
  await db.exec("begin");
  try {
    progress("temporary role and journal defaults");
    // Restore intentionally never executes captured defaults. Supply only
    // these literal project defaults for inserts during the rollback probe.
    await db.exec(`
      alter table public.accounting_journal_entries alter column status set default 'posted',
        alter column posted_at set default now(),alter column created_at set default now(),
        alter column updated_at set default now();
      alter table public.accounting_journal_lines alter column id set default gen_random_uuid(),
        alter column created_at set default now();`);
    await db.query("insert into public.profiles(id,practice_id,role,is_active) values($1,$2,'admin',true)", [
      actor,
      practice,
    ]);
    await db.exec("set local role service_role");
    const original = await ledger();
    const chart = original.bookkeepingAccounts.filter((a) => a.is_active);
    const expense = chart.find((a) => a.account_type === "Expenses");
    const offset = chart.find((a) =>
      ["Fixed Assets", "Other Current Liabilities", "Long Term Liabilities"].includes(a.account_type),
    );
    if (!expense || !offset) throw Error("Missing chart accounts");
    const month = (
      await db.query<{ period: string }>(
        "select period from public.financial_close_versions where practice_id=$1 and period>='2026-09' order by period desc limit 1",
        [practice],
      )
    ).rows[0]?.period;
    if (!month) throw Error("Need a signed month");
    const draft: Draft = {
      id: randomUUID(),
      practice_id: practice,
      reference: "Rehearsal-" + randomUUID(),
      category: "manual",
      reason: "Synthetic rehearsal; roll back only",
      effective_date: month + "-01",
      reverses_id: null,
      lines: [
        { account: expense.id, debit: 1, credit: 0 },
        { account: offset.id, debit: 0, credit: 1 },
      ],
    };
    progress("denied role, actor and revision");
    await db.exec("set local role authenticated");
    await refuse(db, "42501", () => change(draft, "draft", draft, start));
    await db.exec("set local role service_role");
    await refuse(db, "P0001", () => change(draft, "draft", draft, start, randomUUID()));
    await refuse(db, "P7002", () => change(draft, "draft", draft, start + 1));
    if ((await revision()) !== start) throw Error("Unexpected audit writes");
    const run = async (entry: Draft) => {
      const preview = previewAdjustment(await ledger(), sources, entry, today);
      const note = "Rollback probe";
      const body = { fingerprint: preview.fingerprint, note, snapshot: preview };
      const reference = await revision();
      const document = evidencePdf("synthetic.pdf", Buffer.from("%PDF-1.7\nsynthetic fixture\n%%EOF"));
      await change(entry, "draft", { ...entry, document });
      await refuse(db, "P7002", () => change(entry, "approve", body, reference));
      await refuse(db, "P0001", () => change(entry, "post", body));
      await change(entry, "approve", { fingerprint: preview.fingerprint, note });
      await change(entry, "post", body);
      await db.exec("set constraints all immediate;set constraints all deferred");
      await refuse(db, "P0001", () => change(entry, "post", body));
      const saved = versionOf(
        statements(effectiveLedger(await ledger(), sources), preview.after.from, preview.after.through),
      );
      if (fingerprint(saved) !== fingerprint(preview.after)) throw Error("Posting and preview differ");
      const event = (
        await db.query<{ ok: boolean }>(
          `
        select e.snapshot=$1::jsonb and e.fingerprint=$2 and f.sha256=$3 as ok
        from public.accounting_adjustment_events e join public.accounting_adjustment_files f
        on e.adjustment_id=f.adjustment_id and e.practice_id=f.practice_id
        where e.practice_id=$4 and e.adjustment_id=$5 and e.actor_id=$6 and e.action='post'`,
          [JSON.stringify(preview), preview.fingerprint, document.sha256, practice, entry.id, actor],
        )
      ).rows;
      if (event.length !== 1 || !event[0].ok) throw Error("Missing adjustment evidence");
      return preview;
    };
    progress("approved adjustment and statement parity");
    const first = await run(draft);
    if (first.after.profit.net !== first.before.profit.net - 1) throw Error("Unexpected effect");
    await refuse(db, "P0001", () =>
      db.query("update public.accounting_journal_entries set memo='forbidden' where id=$1", [draft.id]),
    );
    progress("reversal, statement parity and actor attribution");
    const reversal = await run({
      ...draft,
      id: randomUUID(),
      category: "reversal",
      reference: "Undo-" + draft.reference,
      reverses_id: draft.id,
      lines: reverseLines(draft),
    });
    const after = reversal.after,
      before = first.before;
    if (
      fingerprint([before.balance, before.profit]) !== fingerprint([after.balance, after.profit]) ||
      before.journalHash === after.journalHash
    )
      throw Error("Reversal did not preserve a distinct journal history");
    const audit = (
      await db.query<{ n: number; anonymous: number }>(
        `
      select count(*)::int n,count(*) filter(where actor_id is distinct from $2)::int anonymous
      from public.accounting_change_history where practice_id=$1 and transaction_ref=pg_current_xact_id()::text`,
        [practice, actor],
      )
    ).rows[0];
    if (audit.n < 14 || audit.anonymous) throw Error("Adjustment history incomplete");
  } finally {
    await db.exec("rollback");
  }
  if ((await revision()) !== start) throw Error("Probe escaped rollback");
}
