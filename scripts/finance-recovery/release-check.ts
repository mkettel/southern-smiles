import { z } from "zod";
import { dbRead, releaseTables } from "./source";

// Static catalog checks only. Nothing from the command line becomes SQL.
const ledgerTables = [
  "accounting_journal_entries",
  "accounting_journal_lines",
  "accounting_transaction_links",
  "financial_transactions",
  "financial_close_versions",
  "bookkeeping_accounts",
  "financial_loans",
  "financial_loan_payments",
  "loan_close_reviews",
  "accounting_source_baselines",
  "financial_accounts",
  "financial_balance_snapshots",
  "financial_loan_schedule_entries",
  "financial_loan_auto_rules",
  "bookkeeping_auto_rules",
  "bookkeeping_vendor_rules",
  "accounting_adjustments",
  "accounting_close_resolutions",
  "accounting_fixed_assets",
  "accounting_lender_reviews",
  "accounting_payroll_runs",
];
const trigger = (table: string, name: string, handler: string, events: number, deferred = false) =>
  [table, name, handler.includes(".") ? handler : "public." + handler, events, deferred] as const;
// pg_trigger.tgtype: row=1, before=2, insert=4, delete=8, update=16.
const all = 1 | 4 | 8 | 16,
  insert = 1 | 4,
  update = 1 | 16,
  before = 2;
const gates = [
  ...ledgerTables.map((t) => trigger(t, "practice_ledger_gate", "guard_practice_ledger", all)),
  ...["accounting_journal_entries", "accounting_journal_lines", "accounting_transaction_links"].map((t) =>
    trigger(t, "immutable_adjustment", "finance_keep_adjustment", before | all),
  ),
  trigger(
    "accounting_journal_entries",
    "practice_journal_complete",
    "check_practice_journal",
    insert | update,
    true,
  ),
  trigger("accounting_journal_lines", "practice_journal_move", "check_practice_journal", update, true),
  trigger("financial_close_versions", "verified_signature", "finance_guard_signature", before | insert),
  trigger("accounting_journal_lines", "tax_funding_line", "finance_tax_funding_guard", all, true),
  trigger(
    "accounting_journal_entries",
    "tax_funding_entry",
    "finance_tax_funding_guard",
    insert | update,
    true,
  ),
  trigger("accounting_transaction_links", "tax_funding_link", "finance_tax_funding_guard", all, true),
  trigger("financial_loan_payments", "check_amended_schedule", "finance_amended_schedule", before | insert),
  trigger(
    "accounting_invoice_files",
    "protect_original_invoice_file",
    "finance_private.check_invoice_file",
    before | all,
  ),
  trigger(
    "supply_invoice_events",
    "protect_original_invoice_metadata",
    "finance_private.check_invoice_file",
    before | update,
  ),
  trigger("financial_connections", "practice_feed_gate", "finance_private.track_feed_status", all),
  ...["financial_accounts", "financial_transactions"].map((t) =>
    trigger(t, "practice_feed_owner", "finance_private.check_feed_owner", insert | update),
  ),
];
const endpoints = [
  ["adjustment_transition", "uuid, uuid, bigint, uuid, text, jsonb"],
  ["save_close", "uuid, uuid, bigint, text, text, jsonb"],
  ["bank_line", "uuid, uuid, bigint, text, jsonb"],
  ["payroll_review", "uuid, uuid, bigint, text, jsonb"],
  ["lender_review", "uuid, uuid, bigint, text, jsonb"],
  ["record_asset", "uuid, uuid, bigint, jsonb"],
].flatMap(([name, signature]) => [
  ["public", "finance_" + name, signature, false],
  ["finance_private", name, signature, true],
]);
function values(rows: readonly (readonly (string | number | boolean)[])[]) {
  return rows
    .map(
      (row) =>
        "(" +
        row
          .map((value) =>
            typeof value === "string" ? "'" + value.replaceAll("'", "''") + "'" : String(value),
          )
          .join(",") +
        ")",
    )
    .join(",\n");
}
const appendable = new Set([
  "accounting_invoice_files",
  "financial_recovery_events",
  "accounting_change_history",
]);
const columns = [
  ["financial_recovery_events", "key_sha256"],
  ["financial_recovery_events", "report_sha256"],
  ...["statement_id", "bank_item_id", "bank_date", "bank_amount_cents"].map((c) => [
    "accounting_close_resolutions",
    c,
  ]),
];
export const releaseCheckSql = `
with relations(tab,append_allowed) as (values ${values(releaseTables.map((t) => [t, appendable.has(t)]))}),
gates(tab,name,handler,events,deferred) as (values ${values(gates)}),
endpoints(ns,name,args,definer) as (values ${values(endpoints)}),
fields(tab,name) as (values ${values(columns)}),
objects as (select oid,relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'),
checks as (
select 'table:'||r.tab as item,c.oid is not null as present,
 (c.relrowsecurity
 and not has_table_privilege('anon',c.oid,'select,insert,update,delete,truncate')
 and not has_table_privilege('authenticated',c.oid,'select,insert,update,delete,truncate')
 and not has_table_privilege('service_role',c.oid,'update,delete,truncate')
 and has_table_privilege('service_role',c.oid,'select')
 and has_table_privilege('service_role',c.oid,'insert')=r.append_allowed) as valid
from relations r left join objects c on c.relname=r.tab
union all
select 'column:'||f.tab||'.'||f.name,a.attnum is not null,a.attnum is not null
from fields f left join objects c on c.relname=f.tab
left join pg_attribute a on a.attrelid=c.oid and a.attname=f.name and not a.attisdropped
union all
select 'trigger:'||g.tab||'.'||g.name,t.oid is not null,
 (t.tgenabled in ('O','A') and t.tgtype=g.events and t.tginitdeferred=g.deferred and t.tgdeferrable=g.deferred
 and n.nspname||'.'||p.proname=g.handler)
from gates g left join objects c on c.relname=g.tab
left join pg_trigger t on t.tgrelid=c.oid and t.tgname=g.name and not t.tgisinternal
left join pg_proc p on p.oid=t.tgfoid left join pg_namespace n on n.oid=p.pronamespace
union all
select 'function:'||e.ns||'.'||e.name,p.oid is not null,
 (p.prosecdef=e.definer and p.proconfig && array['search_path=""','search_path=']::text[]
 and has_function_privilege('service_role',p.oid,'execute')
 and not has_function_privilege('anon',p.oid,'execute')
 and not has_function_privilege('authenticated',p.oid,'execute'))
from endpoints e left join pg_namespace n on n.nspname=e.ns
left join pg_proc p on p.pronamespace=n.oid and p.proname=e.name and oidvectortypes(p.proargtypes)=e.args
union all
select 'schema:finance_private',n.oid is not null,
 (has_schema_privilege('service_role',n.oid,'usage')
 and not has_schema_privilege('anon',n.oid,'usage,create')
 and not has_schema_privilege('authenticated',n.oid,'usage,create'))
from (values ('finance_private')) x(name) left join pg_namespace n on n.nspname=x.name
)
select item,present,coalesce(valid,false) as valid from checks order by item`;
const count = releaseTables.length + columns.length + gates.length + endpoints.length + 1;
export function releaseStatus(input: unknown) {
  const rows = z
    .array(z.object({ item: z.string(), present: z.boolean(), valid: z.boolean() }))
    .length(count)
    .parse(input);
  if (new Set(rows.map((r) => r.item)).size !== count) throw Error("Ambiguous release inventory");
  const missing = rows.filter((r) => !r.present).map((r) => r.item);
  const invalid = rows.filter((r) => r.present && !r.valid).map((r) => r.item);
  const status =
    missing.length === count
      ? "not installed"
      : missing.length || invalid.length
        ? "incomplete"
        : "installed";
  return { status, checks: count, missing, invalid };
}
// The two overrides depend on exact existing implementations. The migration
// registry alone cannot establish their bodies or inherited grants.
export function matcherCheckSql(phase: "prior" | "upgraded") {
  const [auto, pair] =
    phase === "prior"
      ? [
          "44f9af84a4fe15c4dcad065c50f7cc75a74ce097f7744cf0c4f01ee7c7875c26",
          "c7a3bd73fd13f42a15a989a0d9a1982d88d8c5a1ec67626450ea49e71e30e4ef",
        ]
      : [
          "5011885a7582a3ba311897d901a26cec19ff14a92f6ef1113f36480a8c191cab",
          "2262f6e6ffb78e1fff715c1ec09faf4fdb7e22787fd701004a68e455a4792996",
        ];
  return `select count(*)=2 and count(distinct name)=2 and count(*) filter(where
  definer is false and language='plpgsql' and config='{search_path=public}'
  and parameters='p_practice_id uuid' and returns='integer' and not anon and not browser and service
  and checksum=case name when 'auto_post_named_card_payments' then '${auto}' else '${pair}' end)=2 as matches
 from (select p.proname as name, encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') as checksum, p.prosecdef as definer, (select lanname from pg_language where oid=p.prolang) as language,
p.proconfig::text as config, pg_get_function_identity_arguments(p.oid) as parameters,
pg_get_function_result(p.oid) as returns, has_function_privilege('anon',p.oid,'execute') as anon,has_function_privilege('authenticated',p.oid,'execute') as browser,has_function_privilege('service_role',p.oid,'execute') as service from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('post_named_card_pairs','auto_post_named_card_payments') order by p.proname) m`;
}
if (process.argv[1]?.endsWith("/release-check.ts")) {
  try {
    const result = releaseStatus(dbRead(releaseCheckSql));
    const phase = result.status === "not installed" ? "prior" : "upgraded";
    const matchers = dbRead(matcherCheckSql(phase))[0]?.matches === true;
    console.log(
      JSON.stringify(
        result.status === "not installed"
          ? { status: result.status, checks: result.checks, matchers }
          : { ...result, matchers },
        null,
        2,
      ),
    );
    process.exitCode = result.status === "installed" && matchers ? 0 : 2;
  } catch {
    console.error("Cannot verify release inventory. Do not rely on these controls.");
    process.exitCode = 1;
  }
}
