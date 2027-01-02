import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  projectMigrations,
  migrationSql,
  migrationHistory,
  validateHistory,
  type MigrationHistory,
} from "./migrations";

export const practice = "4410400a-84eb-4984-a7f9-68661bdb5213";
export const project = "tvlwsanjmlcbxeoazzmi";
export const sha = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");

// No table names, tenant IDs or SQL predicates come from command-line input.
const primary: Record<string, string> = {
  accounting_source_baselines: "source_sha256",
  financial_close_versions: "period,signed_at",
  financial_recurring_overrides: "stream_key",
  financial_loan_auto_postings: "schedule_entry_id",
  financial_loan_auto_rules: "loan_id",
  loan_close_reviews: "period,task",
  overhead_settings: "practice_id",
  owner_bank_snapshots: "week_start",
  supply_workspaces: "practice_id",
};
export const core = [
  "accounting_journal_entries",
  "accounting_journal_lines",
  "accounting_source_baselines",
  "accounting_transaction_links",
  "bill_vendors",
  "bills",
  "bookkeeping_accounts",
  "bookkeeping_auto_rules",
  "bookkeeping_vendor_rules",
  "cherry_financing_approvals",
  "financial_accounts",
  "financial_balance_snapshots",
  "financial_close_versions",
  "financial_connections",
  "financial_loan_auto_postings",
  "financial_loan_auto_rules",
  "financial_loan_payments",
  "financial_loan_schedule_entries",
  "financial_loans",
  "financial_recurring_overrides",
  "financial_transactions",
  "loan_close_reviews",
  "overhead_categories",
  "overhead_items",
  "overhead_settings",
  "owner_bank_snapshots",
  "supply_invoice_events",
  "supply_workspaces",
];
export const releaseTables = [
  "financial_recovery_events",
  "accounting_adjustments",
  "accounting_adjustment_events",
  "accounting_adjustment_files",
  "accounting_change_history",
  "accounting_payroll_runs",
  "accounting_lender_reviews",
  "accounting_close_resolutions",
  "accounting_fixed_assets",
  "accounting_invoice_files",
];
const roots = ["practices", "profiles"];
// New captures may not silently omit a deployed table. Archive readers must
// still understand the earlier schema during a real recovery.
export function requireReleaseScope(catalog: Catalog, beforeUpgrade = false) {
  const names = catalog.map((t) => t.name);
  tableList(names);
  const included = releaseTables.filter((name) => names.includes(name));
  if (included.length !== (beforeUpgrade ? 0 : releaseTables.length))
    throw Error("Unexpected finance release inventory");
  if (
    !beforeUpgrade &&
    !catalog.some(
      (t) =>
        t.name === "financial_recovery_events" &&
        ["key_sha256", "report_sha256"].every((key) => t.columns.some((c) => c.name === key)),
    )
  )
    throw Error("Incomplete receipt schema");
  if (
    !beforeUpgrade &&
    !catalog.some(
      (t) =>
        t.name === "accounting_close_resolutions" &&
        ["statement_id", "bank_item_id", "bank_amount_cents", "bank_date"].every((k) =>
          t.columns.some((c) => c.name === k),
        ),
    )
  )
    throw Error("Incomplete statement support schema");
}

// Check column drift before any connection rows are read by the host.
const connectionColumns = new Set([
  "id",
  "practice_id",
  "provider",
  "provider_item_id",
  "access_token_ciphertext",
  "institution_id",
  "institution_name",
  "status",
  "consent_expiration_time",
  "last_synced_at",
  "last_error",
  "created_by",
  "created_at",
  "updated_at",
  "transactions_cursor",
  "transactions_status",
  "transactions_last_synced_at",
  "transactions_last_error",
]);
export const redacted = "RECONNECT_REQUIRED_NO_SECRETS";
// Use an allowlist in SQL as well as a catalog check. A new field added
// between the anchor and a page read must never reach the backup host.
const safeConnection = `(select jsonb_object_agg(k, case
    when k='access_token_ciphertext' then to_jsonb('${redacted}'::text)
    when k='status' then to_jsonb('reconnect_required'::text)
    when k in ('transactions_cursor','last_error','transactions_last_error') then 'null'::jsonb
    else v end) from jsonb_each(to_jsonb(t)) as x(k,v)
    where k in (${[...connectionColumns].map((key) => "'" + key + "'").join(",")}))`;
export const inventory = `select coalesce(json_agg(tablename order by tablename),'[]')::text as names
  from pg_tables where schemaname='public' and tablename ~
  '^(accounting_|bill|bookkeeping_|cherry_financing|financial_|loan_|overhead_|owner_bank|supply_|payroll_|fixed_asset|reconciliation_)'`;

export function tableList(names: string[]) {
  const unknown = names.filter((n) => !core.includes(n) && !releaseTables.includes(n));
  const missing = core.filter((n) => !names.includes(n));
  if (unknown.length || missing.length) throw Error("Finance table inventory changed; review coverage");
  return [...roots, ...core, ...releaseTables.filter((n) => names.includes(n))];
}

const inBooks = `exists(select 1 from public.financial_accounts a where a.practice_id='${practice}' and a.id=t.account_id and a.included_in_bookkeeping)`;
// Prior posted journals can refer to a bank which has since been deselected.
// Preserve the FK and only source items needed by the practice, not the
// excluded account's live balance, name, mask or unrelated activity.
const safeAccount = `case when t.included_in_bookkeeping then to_jsonb(t) else
   (select jsonb_object_agg(k,case
     when k in ('id','practice_id','connection_id','account_type','currency_code','created_at','updated_at','included_in_bookkeeping') then v
     when k in ('is_active','included_in_total') then 'false'::jsonb
     when k='name' then to_jsonb('Excluded account'::text)
     when k='provider_account_id' then to_jsonb('excluded:'||t.id::text)
     else 'null'::jsonb end)
   from jsonb_each(to_jsonb(t)) x(k,v)) end`;
function scope(name: string) {
  switch (name) {
    case "financial_balance_snapshots":
      return `t.practice_id='${practice}' and ${inBooks}`;
    case "financial_transactions":
      return `t.practice_id='${practice}' and (${inBooks} or t.id in (
        select l.financial_transaction_id from public.accounting_transaction_links l where l.practice_id='${practice}'
        union all select e.source_transaction_id from public.accounting_journal_entries e where e.practice_id='${practice}'
        union all select p.financial_transaction_id from public.financial_loan_payments p where p.practice_id='${practice}'
        union all select f.financial_transaction_id from public.financial_loan_auto_postings f
          join public.financial_loan_schedule_entries s on s.id=f.schedule_entry_id where s.practice_id='${practice}'))`;
    case "practices":
      return `t.id='${practice}'`;
    case "financial_loan_auto_postings":
      return `exists(select 1 from public.financial_loan_schedule_entries s
        where s.id=t.schedule_entry_id and s.practice_id='${practice}')`;
    case "owner_bank_snapshots":
      return `jsonb_array_length(t.account_balances)>0 and not exists(
        select 1 from jsonb_array_elements(t.account_balances) a where not exists(
          select 1 from public.financial_accounts f where f.practice_id='${practice}' and f.included_in_bookkeeping and f.id::text=a->>'account_id'))`;
    default:
      return `t.practice_id='${practice}'`;
  }
}

function sortKeys(name: string) {
  if (![...roots, ...core, ...releaseTables].includes(name)) throw Error("Unexpected table");
  return (primary[name] ?? "id")
    .split(",")
    .map((c) => "t." + c)
    .join(",");
}
// Only for the isolated database containing exactly the rows in the archive.
export function readbackSql(name: string) {
  const order = sortKeys(name);
  return `select coalesce(jsonb_agg(to_jsonb(t) order by ${order}),'[]'::jsonb)::text as body from public.${name} t`;
}
export function payloadSql(name: string) {
  const order = sortKeys(name);
  const fields =
    name === "profiles"
      ? "jsonb_build_object('id',t.id,'practice_id',t.practice_id)"
      : name === "practices"
        ? "jsonb_build_object('id',t.id)"
        : name === "financial_connections"
          ? safeConnection
          : name === "financial_accounts"
            ? safeAccount
            : "to_jsonb(t)";
  return `select '${name}' as name, count(*)::int as n,
    convert_to(coalesce(jsonb_agg(${fields} order by ${order}),'[]'::jsonb)::text,'UTF8') as payload
    from public.${name} t where ${scope(name)}`;
}

const ident = z.string().regex(/^[a-z_][a-z0-9_]*$/);
const catalogSchema = z.array(
  z.object({
    name: ident,
    columns: z
      .array(
        z.object({ name: ident, type: z.string(), required: z.boolean(), default: z.string().nullable() }),
      )
      .min(1),
    constraints: z.array(z.object({ name: ident, kind: z.string(), definition: z.string() })),
    indexes: z.array(z.string()),
    policies: z.array(z.unknown()),
    triggers: z.array(z.string()),
    rls: z.boolean(),
    grants: z.array(z.string()),
  }),
);
export type Catalog = z.infer<typeof catalogSchema>;

function catalogQuery(names: string[]) {
  const list = names
    .filter((n) => !roots.includes(n))
    .map((n) => `'${n}'`)
    .join(",");
  // Preserve DDL, including the security configuration. Never execute production
  // trigger/routine bodies, grants or RLS policies during an offline drill.
  return `select jsonb_agg(jsonb_build_object('name', c.relname, 'rls',c.relrowsecurity,
    'columns',(select jsonb_agg(jsonb_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
      'required',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid)) order by a.attnum)
      from pg_attribute a left join pg_attrdef d on a.attrelid=d.adrelid and a.attnum=d.adnum
      where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),
    'constraints',coalesce((select jsonb_agg(jsonb_build_object('name',k.conname,'kind',k.contype,
      'definition',pg_get_constraintdef(k.oid)) order by k.conname) from pg_constraint k
      where k.conrelid=c.oid and k.contype in ('p','c','u','f','x')),'[]'),
    'indexes',coalesce((select jsonb_agg(pg_get_indexdef(i.indexrelid) order by i.indexrelid)
      from pg_index i where i.indrelid=c.oid and not exists(select from pg_constraint k
      where k.conindid=i.indexrelid and k.conrelid=c.oid)),'[]'),
    'policies',coalesce((select jsonb_agg(to_jsonb(p) order by p.policyname) from pg_policies p
      where p.tablename=c.relname and p.schemaname='public'),'[]'),
    'triggers',coalesce((select jsonb_agg(pg_get_triggerdef(t.oid) order by t.tgname)
      from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal),'[]'),
    'grants',coalesce(to_jsonb(c.relacl::text[]),'[]')) order by c.relname)::text as catalog,
    (select coalesce(jsonb_agg(jsonb_build_object('definition',pg_get_functiondef(p.oid),
      'grants',p.proacl::text[]) order by p.oid),'[]')::text from pg_proc p
      where p.pronamespace in ('public'::regnamespace,to_regnamespace('finance_private')) and p.prokind in ('f','p')
      and (p.proname ~ '(finance_|period_is_protected|financial|accounting|bookkeeping|journal|loan|fundbox|owner_bank|supply|adjustment|payroll|balance|transfer|close_period|is_admin|get_practice_id|post_named_card_pairs)'
       or p.pronamespace=to_regnamespace('finance_private')
       or p.oid in (select tgfoid from pg_trigger where tgrelid in
        (select oid from pg_class where relnamespace='public'::regnamespace and relname in (${list})) and not tgisinternal))) as routines,
    (select coalesce(jsonb_agg(jsonb_build_object('id',id,'status',status) order by id),'[]')::text
      from public.financial_connections where practice_id='${practice}') as connection_states,
    (${inventory}) as names,current_setting('server_version') as version,
    to_char(transaction_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as captured,
    pg_current_snapshot()::text as snapshot
    from pg_class c where c.relnamespace='public'::regnamespace and c.relname in (${list})`;
}

const digest = z.object({
  name: ident,
  n: z.number().int().nonnegative(),
  bytes: z.number().int().positive(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});
type Digest = z.infer<typeof digest>;
const connectionSchema = z.array(
  z
    .object({ id: z.uuid(), status: z.enum(["active", "reconnect_required", "error", "disconnected"]) })
    .strict(),
);
export type Source = {
  migrations?: MigrationHistory;
  connectionStates?: z.output<typeof connectionSchema>;
  captured: string;
  snapshot: string;
  version: string;
  catalog: Catalog;
  routines: string;
  manifest: Digest[];
  data: Record<string, string>;
};
type Reader = (sql: string) => Record<string, unknown>[];
export const dbRead: Reader = (sql) => {
  const cli = process.env.SUPABASE_CLI || "supabase";
  try {
    const result = execFileSync(
      cli,
      ["db", "query", "--read-only", "--remote=" + project, "-o", "json", sql],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 120000,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: "1" },
      },
    );
    return z.object({ rows: z.array(z.record(z.string(), z.unknown())) }).parse(JSON.parse(result)).rows;
  } catch (e) {
    // No raw rows, credentials or database error payloads in runner logs.
    const err = e as { stderr?: string; code?: string };
    const code = err.stderr?.match(/(?:SQLSTATE |status )(\w{3,5})/i)?.[1] ?? err.code ?? "unavailable";
    throw Error("Read-only snapshot request failed: " + code);
  }
};

export function verifySource(s: Source) {
  if (s.migrations !== undefined) validateHistory(s.migrations);
  const schema = catalogSchema.parse(s.catalog);
  const tables = tableList(schema.map((t) => t.name));
  if (
    new Set(schema.map((t) => t.name)).size !== tables.length - roots.length ||
    schema.length !== tables.length - roots.length ||
    Object.keys(s.data).length !== tables.length ||
    s.manifest.length !== tables.length
  )
    throw Error("Incomplete inventory");
  for (const name of tables) {
    const part = digest.parse(s.manifest.find((d) => d.name === name));
    const file = s.data[name];
    if (typeof file !== "string" || Buffer.byteLength(file) !== part.bytes || sha(file) !== part.hash)
      throw Error("Source checksum mismatch: " + name);
    const rows = JSON.parse(file);
    if (!Array.isArray(rows) || rows.length !== part.n) throw Error("Missing rows: " + name);
    for (const row of rows) {
      if (
        name === "practices"
          ? row.id !== practice
          : !["financial_loan_auto_postings", "owner_bank_snapshots"].includes(name) &&
            row.practice_id !== practice
      )
        throw Error("Practice boundary failed: " + name);
      if (
        name === "financial_connections" &&
        (row.access_token_ciphertext !== redacted ||
          row.transactions_cursor !== null ||
          row.status !== "reconnect_required")
      )
        throw Error("Unsafe connection");
    }
  }
  if (s.manifest.find((d) => d.name === "practices")?.n !== 1) throw Error("Missing practice");
  if (s.connectionStates) {
    const states = connectionSchema.parse(s.connectionStates);
    const ids = JSON.parse(s.data.financial_connections).map((c: { id: string }) => c.id);
    if (states.length !== ids.length || states.some((c, i) => c.id !== ids[i]))
      throw Error("Incomplete connection status evidence");
  }
  for (const file of JSON.parse(s.data.accounting_adjustment_files ?? "[]")) {
    if (sha(Buffer.from(file.pdf_base64, "base64")) !== file.sha256)
      throw Error("Adjustment evidence checksum mismatch");
  }
  const accounts = new Set(JSON.parse(s.data.financial_accounts).map((a: { id: string }) => a.id));
  for (const row of JSON.parse(s.data.owner_bank_snapshots)) {
    if (
      !Array.isArray(row.account_balances) ||
      !row.account_balances.length ||
      row.account_balances.some((a: { account_id: string }) => !accounts.has(a.account_id))
    )
      throw Error("Cross-practice snapshot");
  }
  const schedules = new Set(
    JSON.parse(s.data.financial_loan_schedule_entries).map((a: { id: string }) => a.id),
  );
  const transactions = new Set(JSON.parse(s.data.financial_transactions).map((a: { id: string }) => a.id));
  for (const row of JSON.parse(s.data.financial_loan_auto_postings)) {
    if (!schedules.has(row.schedule_entry_id) || !transactions.has(row.financial_transaction_id))
      throw Error("Invalid loan parent");
  }
}

export function anchorSql(names: string[], files?: MigrationHistory["project"]) {
  // A single MVCC snapshot fixes every table hash and count, plus the catalog.
  // Large results travel in smaller requests but must match that exact instant.
  return `with parts as (${names.map(payloadSql).join(" union all ")})
    select meta.*, ${files ? "(" + migrationSql(files) + ") as migration_history," : ""}
      not exists(select 1 from public.financial_transactions t where t.practice_id='${practice}'
        and not exists(select 1 from public.financial_accounts a where a.practice_id=t.practice_id and a.id=t.account_id)) as assigned_bank_items,
      (select n from parts where name='owner_bank_snapshots') =
      (select count(*) from public.owner_bank_snapshots) as owner_snapshots_scoped,
      (select json_agg(json_build_object('name',name,'n',n,'bytes',octet_length(payload),
      'hash',encode(sha256(payload),'hex')) order by name)::text from parts) as manifest
      from (${catalogQuery(names)}) meta`;
}
export function parseAnchor(names: string[], anchor: Record<string, unknown>) {
  if (anchor.assigned_bank_items !== true) throw Error("Unassigned bank activity");
  if (anchor.owner_snapshots_scoped !== true) throw Error("Unassigned owner bank snapshots");
  if (tableList(JSON.parse(String(anchor.names))).join(",") !== names.join(","))
    throw Error("Concurrent migration");
  const manifest = z.array(digest).parse(JSON.parse(String(anchor.manifest)));
  const meta = {
    captured: z.string().datetime({ offset: true }).parse(anchor.captured),
    version: z.string().parse(anchor.version),
    snapshot: z.string().parse(anchor.snapshot),
    catalog: catalogSchema.parse(JSON.parse(String(anchor.catalog))),
    routines: z.string().parse(anchor.routines),
    connectionStates: connectionSchema.parse(JSON.parse(String(anchor.connection_states))),
  };

  const connections = meta.catalog.find((t) => t.name === "financial_connections");
  if (!connections || connections.columns.some((c) => !connectionColumns.has(c.name)))
    throw Error("Review new connection fields before capture");
  return { ...meta, manifest };
}

export function capture(read: Reader = dbRead): Source {
  const names = tableList(JSON.parse(String(read(inventory)[0]?.names)));
  const projectFiles = projectMigrations();
  const [anchor] = read(anchorSql(names, projectFiles));
  const migrations = migrationHistory(projectFiles, JSON.parse(String(anchor.migration_history)));
  const meta = parseAnchor(names, anchor);
  const { manifest } = meta;
  const data: Record<string, string> = {};
  const limit = 2_000_000;
  let queries: string[] = [],
    budget = 0;
  const chunks = new Map<string, Buffer[]>();
  function flush() {
    if (!queries.length) return;
    const records = read(queries.join(" union all "));
    if (records.length !== queries.length) throw Error("Truncated payload");
    for (const row of records) {
      const name = ident.parse(row.name);
      const dest = chunks.get(name) ?? [];
      const i = z.number().int().nonnegative().parse(row.i);
      if (dest[i]) throw Error("Duplicate payload");
      dest[i] = Buffer.from(z.string().parse(row.block), "base64");
      chunks.set(name, dest);
    }
    queries = [];
    budget = 0;
  }
  for (const { name, bytes } of manifest) {
    for (let start = 0; start < bytes; start += limit) {
      const size = Math.min(limit, bytes - start);
      if (budget + size > limit) flush();
      queries.push(`select name,${start / limit}::integer as i,encode(substring(payload from ${start + 1} for ${size}),'base64') as block
        from (${payloadSql(name)}) value`);
      budget += size;
    }
  }
  flush();
  for (const [name, parts] of chunks) data[name] = Buffer.concat(parts).toString("utf8");
  const snapshot: Source = { ...meta, data, migrations };
  verifySource(snapshot);
  return snapshot;
}
