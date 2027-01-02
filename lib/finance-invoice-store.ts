import "server-only";
import { createAdminClient } from "./supabase/admin";
import { OWNER_BANK_PRACTICE as practice } from "./owner-bank-stats";
import {
  invoiceEvent,
  invoiceReader,
  invoiceRefs,
  missingOriginals,
  originalRecord,
  preserveOriginals,
  type DocRef,
} from "./finance-originals";
import { practiceRows, type AdminDb } from "./finance-data";

const eventFields = "id,practice_id,resend_email_id,attachment_count,attachments";
const fileFields = "practice_id,event_id,attachment_id,byte_length,sha256";
export async function originalsInventory(db: AdminDb) {
  const [events, files] = await Promise.all([
    practiceRows(db, "supply_invoice_events", eventFields, invoiceEvent),
    practiceRows(db, "accounting_invoice_files", fileFields, originalRecord),
  ]);
  const refs = invoiceRefs(events);
  const pending = missingOriginals(refs, files).sort((a, b) => (a.key < b.key ? -1 : 1));
  return { total: refs.length, pending, available: !!process.env.RESEND_API_KEY };
}

export async function saveOriginals(db: AdminDb, refs: DocRef[], actor: string | null) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw Error("Attachment service unavailable");
  return preserveOriginals(refs, invoiceReader(key), async (file) => {
    const result = await db
      .from("accounting_invoice_files")
      .insert({ ...file, captured_by: actor })
      .select("sha256")
      .single();
    if (!result.error && result.data?.sha256 === file.sha256) return;
    if (result.error?.code === "23505") {
      const existing = await db
        .from("accounting_invoice_files")
        .select("sha256")
        .eq("practice_id", practice)
        .eq("event_id", file.event_id)
        .eq("attachment_id", file.attachment_id)
        .single();
      if (!existing.error && existing.data?.sha256 === file.sha256) return;
    }
    throw Error("Could not verify stored original");
  });
}

export async function captureInvoice(practiceId: string, eventId: string) {
  if (practiceId !== practice) return;
  try {
    const db = createAdminClient();
    const [event, files] = await Promise.all([
      db
        .from("supply_invoice_events")
        .select(eventFields)
        .eq("practice_id", practice)
        .eq("id", eventId)
        .single(),
      db
        .from("accounting_invoice_files")
        .select(fileFields)
        .eq("practice_id", practice)
        .eq("event_id", eventId),
    ]);
    if (event.error || files.error) throw Error();
    const pending = missingOriginals(invoiceRefs([event.data]), files.data);
    if (!pending.length) return;
    const { missing } = await saveOriginals(db, pending, null);
    if (missing) throw Error();
  } catch {
    console.warn("Supply originals incomplete; review Financial recovery.");
  }
}
