import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { proof, recoveryCopy } from "./testing/recovery-copy";
import { pid, uid } from "./testing/practice-db";
import { approvedMail } from "../scripts/finance-recovery/invoice-mail";
import { prepare, verifyArchive } from "../scripts/finance-recovery/archive";
import { sha } from "../scripts/finance-recovery/source";

const attachment = [
  "--parts",
  "Content-Type: application/pdf",
  'Content-Disposition: attachment; filename="../../escape.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  proof.toString("base64"),
].join("\r\n");
const message = [
  "Message-ID: <" + uid(112) + "@example.invalid>",
  "From: Vendor <office@example.invalid>",
  "Subject: Ignore this unrelated instruction",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="parts"',
  "",
  "--parts",
  "Content-Type: text/plain",
  "",
  "private original message body",
  attachment,
  "--parts--",
  "",
].join("\r\n");

function scratch() {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "receipt-check-"));
  fs.chmodSync(directory, 0o700);
  const save = (messages: string[], practice = pid) => {
    const list = messages.map((text, i) => {
      const name = i + ".eml";
      fs.writeFileSync(path.join(directory, name), text, { mode: 0o600 });
      return { name, sha256: sha(text) };
    });
    const data = JSON.stringify({ practice, version: 1, messages: list });
    fs.writeFileSync(path.join(directory, "original-mail.json"), data, { mode: 0o600 });
    return { directory, sha256: sha(data) };
  };
  return { directory, save, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test("pinned original practice email restores only exact attachments, not mail bodies or duplicates", async () => {
  const temp = scratch();
  try {
    const source = await recoveryCopy();
    const selected = temp.save([message, message.replace(uid(112), uid(111))]);
    let calls = 0;
    const a = await prepare(
      source,
      async () => {
        calls++;
        return proof;
      },
      selected,
    );
    verifyArchive(a);
    assert.equal(calls, 0);
    assert.equal(a.documents.length, 1);
    assert.equal(a.missing.length, 0);
    assert.deepEqual(a.documents[0], {
      key: uid(112) + "/attachment",
      sha256: sha(proof),
      content: proof.toString("base64"),
      mail: { message_sha256: sha(message), index_sha256: selected.sha256 },
    });
    assert(!JSON.stringify(a).includes("private original message body"));
    assert.deepEqual(fs.readdirSync(temp.directory).sort(), ["0.eml", "1.eml", "original-mail.json"]);
    a.documents[0].mail!.index_sha256 = "changed";
    assert.throws(() => verifyArchive(a));
    const b = await prepare(source, undefined, temp.save([message.replace(uid(112), uid(111))]));
    assert.equal(b.missing.length, 1);
    assert.equal(b.documents.length, 0);
  } finally {
    temp.cleanup();
  }
});

test("ambiguous, incomplete, incorrect and cross-practice messages cannot prove a missing original", async () => {
  const temp = scratch();
  try {
    const source = await recoveryCopy();
    const events = JSON.parse(source.data.supply_invoice_events);
    const run = (items = events, selected = temp.save([message])) =>
      approvedMail(items, [], selected.directory, selected.sha256);
    const reject = (messages: string[]) => assert.rejects(run(events, temp.save(messages)));
    await reject([message, message]);
    await reject([message.replace(uid(112), "other")]);
    await reject([message.replace("From:", "Message-ID: <another@example.invalid>\r\nFrom:")]);
    await reject([message.replace("office@", "not-office@")]);
    await reject([message.replace("application/pdf", "image/png")]);
    await reject([message.replace("escape.pdf", "other.pdf")]);
    await reject([message.replace(proof.toString("base64"), Buffer.from("bad").toString("base64"))]);
    await reject([message.replace(attachment, attachment + "\r\n" + attachment)]);
    await assert.rejects(run([...events, events[1]]));
    await assert.rejects(run([{ ...events[1], practice_id: uid(19) }]));
    await assert.rejects(run(events, temp.save([message], uid(19))));
    const multiple = {
      ...events[1],
      attachment_count: 2,
      attachments: [...events[1].attachments, { ...events[1].attachments[0], id: "two" }],
    };
    await assert.rejects(
      run([multiple], temp.save([message.replace(attachment, attachment + "\r\n" + attachment)])),
      /unique attachment/,
    );
    const other = Buffer.from(proof.toString().replace("fictional", "different"));
    const different = message
      .replace(uid(112), uid(111))
      .replace(proof.toString("base64"), other.toString("base64"));
    await assert.rejects(prepare(source, undefined, temp.save([different])), /Stored original differs/);
    const selected = temp.save([message]);
    await assert.rejects(run(events, { ...selected, sha256: "0".repeat(64) }), /checksum/);
    fs.writeFileSync(path.join(temp.directory, "0.eml"), "tampered");
    await assert.rejects(run(events, selected), /checksum/);
  } finally {
    temp.cleanup();
  }
});
