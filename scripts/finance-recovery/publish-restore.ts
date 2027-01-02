import { readFileSync, statSync } from "node:fs";
import { publishReceipt, receiptSchema } from "./receipts";
import { sha } from "./source";

// Never run this publisher in the isolated environment with a private key.
// Transfer only a trusted aggregate restore receipt to the backup host.
export function verifiedReceipt(body: Buffer, pin: string) {
  if (!/^[a-f0-9]{64}$/.test(pin) || sha(body) !== pin) throw Error("Untrusted receipt");
  const report = JSON.parse(body.toString("utf8"));
  const receipt = receiptSchema.parse(report);
  if (
    receipt.kind !== "restore" ||
    (receipt.outcome !== "failed" &&
      (!report.checks || !receipt.key_sha256 || receipt.report_sha256 !== sha(JSON.stringify(report.checks))))
  )
    throw Error("Invalid restore report");
  return receipt;
}
if (process.argv[1]?.endsWith("/publish-restore.ts")) {
  Promise.resolve()
    .then(async () => {
      const filename = process.argv[2];
      if (!filename || statSync(filename).size > 128 * 1024) throw Error();
      const receipt = verifiedReceipt(readFileSync(filename), process.env.FINANCE_RECEIPT_SHA256 ?? "");
      await publishReceipt(receipt);
      console.log("Restore receipt recorded");
    })
    .catch(() => {
      console.error("Restore receipt not recorded");
      process.exitCode = 1;
    });
}
