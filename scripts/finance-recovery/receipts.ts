import { createPublicKey } from "node:crypto";
import { z } from "zod";
import { recoveryEvent } from "../../lib/finance-recovery";
import { practice, project, sha } from "./source";

// Derive the same public ID from a backup host's SPKI or a recovery host's
// PKCS8 input. Never send the PEM, payment information, or raw error payloads.
export function recoveryKeyId(pem: string) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw Error("Unsupported recovery key");
  return sha(key.export({ type: "spki", format: "der" }));
}
export const receiptSchema = recoveryEvent.extend({ id: z.uuid() });
export async function publishReceipt(input: unknown, send: typeof fetch = fetch) {
  const token = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!token || process.env.FINANCE_PUBLISH_RECEIPT !== "yes") throw Error("No receipt destination");
  const receipt = receiptSchema.parse(input);
  // JSON parsed with zod strips all unlisted fields including the local checks.
  const response = await send("https://" + project + ".supabase.co/rest/v1/financial_recovery_events", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { apikey: token, Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ ...receipt, practice_id: practice }),
  });
  if (!response.ok) throw Error("Receipt failed");
}
