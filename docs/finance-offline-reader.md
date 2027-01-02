# Detached financial recovery reader

Use this in addition to the [recovery runbook](financial-recovery.md).
This is for the practice only. A reader is **not a backup**. It contains
programs and engine assets, no keys, reports, records or passwords. It runs
on a separately provisioned trusted Node runtime; it is not a system image.
Keep the tested runtime, this guide, the four reader files and trusted hashes
available independently of the app before depending on them. Never run
unverified code from a recovered archive. Physical isolation still matters.

## Build and prove the kit

From the reviewed checkout, with a clean install of the locked dependencies,
choose a new directory under a private 0700 non-Git directory. Use a local
POSIX filesystem with synchronous writes. No executable bit is needed.

```sh
node --import tsx scripts/finance-recovery/build-kit.ts "$KIT"
```

The command writes recover.mjs, pglite.wasm, pglite.data and licenses.txt.
It accepts only the bundled practice logic, a small dependency allowlist
and native runtime libraries. The compiled engine obtains its file flags
from node:fs constants without using private Node bindings. The reader
checks the exact engine and license files before starting a database.
Do not change or prune these files. Rebuild after reporting or recovery
logic changes and keep the previous matching kit for archived periods.

Record the printed reader SHA-256 as an independent trust anchor, not in
the same directory. Review it on a separate trusted channel. To demonstrate
the detached reader using a **throwaway** key, set FINANCE_DRILL_READER
to the absolute recover.mjs path and FINANCE_READER_SHA256 to that trusted
digest in the drill environment. Run the normal drill. It checks the script
before running, supplies the one-use key through a pipe, allows only the
four files and temporary ciphertext for reading, and compares the resulting
report digest, document counts and missing file count. The second process
has no network, child process, file write, app credentials or npm requirement.
It uses the same accounting logic: this is an independent runtime test,
not an independent audit opinion. No permanent key is needed or tested here.

## Check a retained archive

On the disconnected, trusted host, use a clean environment and a compatible
Node runtime (tested with 25.9.0 on macOS). Use canonical absolute paths,
no wildcards, commas, symlinks, hard links or shared directories. Keep
directories 0700 and files 0600. Independently compare the exact bytes of
recover.mjs to the trusted reader digest **before running any command from
the kit**. Use the backup's trusted archive digest, not a hash supplied by
an untrusted storage location. Treat a mismatch as a stop condition.

```sh
shasum -a 256 "$KIT/recover.mjs"
shasum -a 256 "$ARCHIVE"
```

The following is a Bash operator example. Set NODE to the trusted absolute
runtime path. KEY_SOURCE represents an existing approved secure key pipe;
use the password manager's offline export, never a key in a variable,
argument, temporary file, environment, log or chat. No credentials for the
Board, production database, bank, payroll system or mailbox are needed.

```bash
reader=(env -i FINANCE_READER_SHA256="$READER_PIN" FINANCE_EXPECTED_SHA256="$ARCHIVE_PIN"
        "$NODE" --permission "--allow-fs-read=$KIT" "--allow-fs-read=$ARCHIVE")
KEY_SOURCE | "${reader[@]}" "$KIT/recover.mjs" check "$ARCHIVE"
```

The check does not permit file writes. Compare report_sha256, tables, rows
and documents with the independently retained backup receipt. Exit 0 is a
verified logical reconstruction. Exit 2 means missing evidence: do not
certify recovery. Exit 1 or any unexpected output means stop. All temporary
data stays in the local process; use a protected, disconnected machine.

## Optional receipt or explicitly approved incident extraction

Use a separate empty private directory OUT outside Git, never inside the kit.
Run from a different directory. Directory guards need read permission to
check for .git at each ancestor; abort if the location is a working copy.
Never grant general read, write, network, subprocess or add-on privileges.

```bash
guards=()
d="$OUT"
while true; do
  marker="${d%/}/.git"
  if [[ -e "$marker" || -L "$marker" ]]; then exit 1; fi
  guards+=("--allow-fs-read=$marker")
  [[ "$d" == / ]] && break
  d="$(dirname "$d")"
done
write=("${guards[@]}" "--allow-fs-read=$OUT" "--allow-fs-write=$OUT")
KEY_SOURCE | "${reader[@]}" "${write[@]}" "$KIT/recover.mjs" restore "$ARCHIVE" "$OUT"
```

This last command saves one aggregate JSON receipt only. Verify the receipt
hash independently before any separately authorized publication. No keys
leave the recovery environment. An incomplete receipt is not a successful test.

**Only after separate approval** to extract plaintext to a protected volume,
use a new OUT, reconstruct its guards above and run these commands. The
records directory must not exist. Save the printed inventory SHA-256
independently and use it as INVENTORY_PIN for the second process.

```bash
KEY_SOURCE | "${reader[@]}" "${write[@]}" "$KIT/recover.mjs" extract "$ARCHIVE" "$OUT/records" --private-plaintext
env -i FINANCE_READER_SHA256="$READER_PIN" FINANCE_INVENTORY_SHA256="$INVENTORY_PIN" \
  "$NODE" --permission "--allow-fs-read=$KIT" "--allow-fs-read=$OUT/records" "${guards[@]}" \
  "$KIT/recover.mjs" verify "$OUT/records"
```

Check receipt and inventory as described under offline incident extraction
in the recovery runbook. A logical restore never provisions a site, restores
sign-in credentials, connects bank feeds, runs migrations, posts journals,
or changes production. Keep plaintext protected even on failure.
