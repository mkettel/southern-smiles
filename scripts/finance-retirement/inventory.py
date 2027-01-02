"""Offline evidence inventory. No sign-in, vendor calls or posting capability."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import logging
import os
from datetime import date
from pathlib import Path
import re
import stat
import sys
from zipfile import ZipFile
import warnings

PRACTICE = "4410400a-84eb-4984-a7f9-68661bdb5213"
ANNUAL = (
    "profit-loss", "balance-sheet", "trial-balance", "general-ledger", "journal",
    "transactions", "cash-flow", "bank-registers", "card-registers", "reconciliations",
    "audit-history", "payroll", "tax-forms", "contractors", "receivables",
    "payables", "assets", "owner-equity", "adjustments", "loans", "uncategorized",
)
GLOBAL = (
    "company-info", "accounts", "customers", "vendors", "employees", "products-services",
    "classes-locations", "recurring-templates", "automation-rules", "unposted-bank-feed",
    "invoices", "bills", "receipts", "payments", "estimates", "credits-refunds",
    "attachment-index", "attachments", "reconciliation-index", "custom-reports",
    "budget", "opening-balances", "voids-deletions", "native-exports", "additional-records",
)
LIMIT = 256 * 1024 * 1024
MAX_ROWS = 2_000_000
MAX_CELLS = 20_000_000
VERSION = 1


def check(condition, message="Invalid evidence"):
    if not condition:
        raise ValueError(message)


def private_directory(root: Path):
    check(root.is_absolute() and root.resolve(strict=True) == root, "Use a real absolute path")
    check(root != Path.cwd() and not root.is_relative_to(Path.cwd()), "Keep evidence outside the repo")
    info = root.stat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
          "Private directory required")


def digest(blob: bytes):
    return hashlib.sha256(blob).hexdigest()


def json_bytes(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def unique(pairs):
    result = {}
    for k, v in pairs:
        check(k not in result, "Duplicate key")
        result[k] = v
    return result


def parse(data):
    return json.loads(data, object_pairs_hook=unique)


def read_regular(path: Path):
    st = path.lstat()
    check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == os.getuid()
          and 0 < st.st_size <= LIMIT, "Missing, unsafe or oversized file")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        check(os.path.samestat(st, os.fstat(fd)))
        data = stream.read(LIMIT + 1)
        check(len(data) == st.st_size)
        return data


def write_new(path: Path, value):
    payload = json_bytes(value)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as out:
        out.write(payload)
        out.flush()
        os.fsync(fd)


def check_path(name):
    check(isinstance(name, str) and 0 < len(name) <= 768 and not name.startswith("/")
          and not re.search(r"[\x00-\x1f\\:]", name)
          and all(p not in ("", ".", "..") for p in name.split("/")), "Invalid archive name")


def check_zip(archive):
    members = [m for m in archive.infolist() if not m.is_dir()]
    check(0 < len(members) <= 20000 and sum(m.file_size for m in members) <= LIMIT, "Archive size")
    seen = set()
    for item in members:
        check_path(item.filename)
        check(item.filename.casefold() not in seen and not item.flag_bits & 1
              and not stat.S_ISLNK(item.external_attr >> 16), "Unsafe or duplicate ZIP member")
        seen.add(item.filename.casefold())
    return members


def check_sheet(data):
    from openpyxl import load_workbook
    with ZipFile(io.BytesIO(data)) as z:
        for item in check_zip(z):
            raw = z.read(item)
            check("vbaproject" not in item.filename.lower(), "Macro-enabled file")
            if item.filename.lower().endswith((".xml", ".rels")):
                check(b"<!doctype" not in raw.lower().replace(b"\0", b"")
                      and b"<!entity" not in raw.lower().replace(b"\0", b""), "Unsafe XML")
    book = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    try:
        counts = []
        cells = 0
        for sheet in book.worksheets:
            rows = 0
            check((sheet.max_column or 0) <= 4096 and (sheet.max_row or 0) <= MAX_ROWS)
            sheet.reset_dimensions()
            for row in sheet.iter_rows():
                cells += len(row)
                check(cells <= MAX_CELLS and len(row) <= 4096)
                check(all(c.data_type != "e" for c in row), "Spreadsheet cell error")
                if any(c.value is not None and str(c.value).strip() for c in row):
                    rows += 1
            counts.append(rows)
        check(sum(counts), "Empty workbook")
        return "rows", sum(counts), counts
    finally:
        book.close()


def inspect_bytes(name: str, data: bytes, depth=0):
    check_path(name)
    check(0 < len(data) <= LIMIT, "Empty or oversized record")
    ext = Path(name).suffix.lower()
    metadata = {"sha256": digest(data), "bytes": len(data)}
    detail = None
    if ext == ".csv":
        text = data.decode("utf-8-sig", "strict")
        check("\x00" not in text and not text.lstrip().lower().startswith(("<html", "<!doctype", "<script")),
              "Not a CSV")
        rows = 0
        width = 0
        for row in csv.reader(io.StringIO(text, newline=""), strict=True):
            if any(c.strip() for c in row):
                width = max(width, len(row))
                rows += 1
                check(rows <= MAX_ROWS and width <= 4096)
        check(width >= 2 and rows >= 2, "CSV has no data")
        unit, count = "rows", rows
    elif ext == ".xlsx":
        unit, count, detail = check_sheet(data)
    elif ext == ".pdf":
        import pypdfium2 as pdf
        check(data[:1024].find(b"%PDF-") >= 0 and b"%%EOF" in data[-2048:], "Unfinished PDF")
        doc = pdf.PdfDocument(data)
        try:
            count = len(doc)
            check(0 < count <= 10000)
            visible = False
            for i in range(count):
                page = doc[i]
                try:
                    w, h = page.get_size()
                    check(0 < w <= 20000 and 0 < h <= 20000)
                    bitmap = page.render(scale=min(1, 512 / max(w, h)), grayscale=True)
                    try:
                        low, high = bitmap.to_pil().convert("L").getextrema()
                        visible |= high > low
                    finally:
                        bitmap.close()
                finally:
                    page.close()
            check(visible, "Blank PDF")
            unit = "pages"
        finally:
            doc.close()
    elif ext in (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp", ".gif", ".bmp"):
        from PIL import Image
        with Image.open(io.BytesIO(data)) as image:
            image.verify()
        with Image.open(io.BytesIO(data)) as image:
            count = getattr(image, "n_frames", 1)
            check(0 < count <= 1000)
            for n in range(count):
                image.seek(n)
                check(image.width * image.height <= 80_000_000)
                image.load()
            unit = "frames"
    elif ext == ".zip":
        check(depth == 0, "Nested archive needs independent extraction")
        detail = []
        with ZipFile(io.BytesIO(data)) as z:
            for item in check_zip(z):
                detail.append({"name": item.filename, **inspect_bytes(item.filename, z.read(item), depth+1)})
        unit, count = "files", len(detail)
    elif ext in (".json", ".txt", ".iif", ".qbo", ".ofx"):
        text = data.decode("utf-8-sig", "strict").strip()
        check(text and "\x00" not in text and not text.lower().startswith(("<html", "<!doctype html")))
        if ext == ".json":
            check(parse(text))
        if ext in (".qbo", ".ofx"):
            check("<OFX>" in text.upper())
        unit, count = "lines", len(text.splitlines())
    else:
        raise ValueError("Unknown format; needs manual review")
    return {**metadata, "unit": unit, "count": count, "detail": detail}


def groups(first, last):
    check(type(first) is int and type(last) is int and 1900 <= first <= 2026 <= last <= date.today().year)
    return [f"all/{name}" for name in GLOBAL] + [
        f"{year}/{name}" for year in range(first, last + 1) for name in ANNUAL
    ]


def template(first, last):
    return {
        "version": VERSION, "practice": PRACTICE, "first": first, "last": last,
        "company_ref": "", "company_name": "", "year_evidence": "", "as_of": "", "reviewer": "",
        "refresh_after_final_2026_close": False,
        "groups": {key: {"state": "pending", "source_evidence": "", "expected_files": None,
                          "expected_items": None, "reviewed_items": None, "files": []}
                   for key in groups(first, last)},
    }


def initialized(root: Path, first: int, last: int):
    plan = template(first, last)
    check(root.is_absolute() and root.parent.resolve(strict=True) == root.parent)
    check(not root.is_relative_to(Path.cwd()))
    root.mkdir(mode=0o700, exist_ok=False)
    private_directory(root)
    for name in plan["groups"]:
        (root / "records" / name).mkdir(parents=True, mode=0o700)
    write_new(root / "scope.json", plan)


def scan(root: Path):
    private_directory(root)
    records = root / "records"
    check(records.is_dir() and not records.is_symlink())
    result = {}
    seen = set()
    def walk(parent):
        for path in sorted(parent.iterdir()):
            check(not path.is_symlink(), "Links are not accepted")
            if path.is_dir():
                walk(path)
                continue
            name = path.relative_to(records).as_posix()
            check_path(name)
            check(name.casefold() not in seen, "Duplicate file")
            seen.add(name.casefold())
            data = read_regular(path)
            try:
                result[name] = inspect_bytes(name, data)
            except Exception:
                result[name] = {"sha256": digest(data), "bytes": len(data), "error": "needs independent review"}
    walk(records)
    return result


def text_ok(value):
    return isinstance(value, str) and len(value.strip()) >= 4


def review(scope, files):
    expected = set(groups(scope["first"], scope["last"]))
    check(scope["practice"] == PRACTICE and scope["version"] == VERSION)
    check(expected == set(scope["groups"]), "Coverage matrix was changed")
    issues = []
    if not all(text_ok(scope.get(k)) for k in ("company_ref", "company_name", "year_evidence", "reviewer")):
        issues.append("Confirm company, first and last available years and reviewer")
    try:
        as_of = date.fromisoformat(scope["as_of"])
        check(date(2026, 12, 31) <= as_of <= date.today() and scope["last"] <= as_of.year)
    except (TypeError, ValueError, KeyError):
        issues.append("Missing or invalid cutoff")
    if scope["refresh_after_final_2026_close"] is not True:
        issues.append("Refresh required after final handoff")
    covered, seen_hashes, seen_ids = set(), set(), set()
    for key, row in sorted(scope["groups"].items()):
        if row["state"] == "unavailable":
            issues.append(key + ": unavailable, preserve request and limitation")
            continue
        if not text_ok(row.get("source_evidence")):
            issues.append(key + ": missing source comparison")
            continue
        qty = row["expected_items"]
        if (type(qty) is not int or qty < 0 or type(row["reviewed_items"]) is not int or
                qty != row["reviewed_items"] or type(row["expected_files"]) is not int or
                row["expected_files"] != len(row["files"])):
            issues.append(key + ": source and export counts differ")
            continue
        required = key in ("all/company-info", "all/accounts", "all/reconciliation-index") or (
            key.startswith("2026/") and key.split("/")[1] in
            ("profit-loss", "balance-sheet", "trial-balance", "general-ledger", "journal", "transactions",
             "audit-history", "reconciliations"))
        if not required and row["state"] == "none" and not qty and not row["files"]:
            continue
        if row["state"] != "exported" or qty == 0 or not row["files"]:
            issues.append(key + ": not exported")
            continue
        matched = 0
        for ref in row["files"]:
            path, source_id = ref["path"], ref["source_id"]
            if (not text_ok(source_id) or not path.startswith(key + "/") or path not in files or
                    path in covered or (key, source_id) in seen_ids):
                issues.append(key + ": missing, duplicated or misfiled record")
                continue
            covered.add(path)
            seen_ids.add((key, source_id))
            f = files[path]
            if ("error" in f or f["sha256"] != ref["sha256"] or f["unit"] != ref["unit"] or
                    f["count"] != ref["count"] or ref.get("reviewed") is not True or
                    type(ref["items"]) is not int or ref["items"] < 0):
                issues.append(key + ": unreadable, altered or unreviewed")
                continue
            if f["sha256"] in seen_hashes and not text_ok(ref.get("duplicate_reason")):
                issues.append(key + ": identical content needs explanation")
            seen_hashes.add(f["sha256"])
            matched += ref["items"]
        if matched != qty:
            issues.append(key + ": incomplete item count")
    for index, section in [("attachment-index","attachments"),("reconciliation-index","reconciliations")]:
        expected_items = scope["groups"]["all/" + index]["expected_items"]
        counts = [row["expected_items"] for key,row in scope["groups"].items() if key.endswith("/"+section)]
        if not all(type(n) is int for n in counts) or expected_items != sum(counts):
            issues.append(index + ": independently enumerated total does not match")
    if covered != set(files):
        issues.append("Unlisted files or incomplete scope")
    return issues


def verify(root, frozen=None):
    inventory = scan(root)
    scope_bytes = read_regular(root / "scope.json")
    scope = parse(scope_bytes)
    issues = review(scope, inventory)
    report = {"version": VERSION, "practice": PRACTICE, "scope_sha256": digest(scope_bytes),
              "inventory": inventory, "issues": sorted(issues)}
    if frozen is not None:
        check(report == parse(read_regular(frozen)), "Files or scope changed after verification")
    return report


def main():
    parser = argparse.ArgumentParser(description="Private, offline QuickBooks evidence verification")
    parser.add_argument("operation", choices=("init", "scan", "freeze", "verify"))
    parser.add_argument("root", type=Path)
    parser.add_argument("--first", type=int)
    parser.add_argument("--last", type=int)
    args = parser.parse_args()
    os.umask(0o077)
    root = args.root
    if args.operation == "init":
        initialized(root, args.first, args.last)
        print("Private checklist started; inventory and export still required.")
        return 0
    manifest = root / "manifest.json"
    if args.operation == "scan":
        report = verify(root)
        draft = root / ("review-" + digest(json_bytes(report))[:16] + ".json")
        if draft.exists():
            check(read_regular(draft) == json_bytes(report), "Scan history mismatch")
        else:
            write_new(draft, report)
    else:
        report = verify(root, manifest if args.operation == "verify" else None)
        if not report["issues"] and args.operation == "freeze":
            write_new(manifest, report)
    print(json.dumps({"files": len(report["inventory"]), "blockers": len(report["issues"]),
                      "manifest_sha256": digest(json_bytes(report)), "cancellation_authorized": False}))
    return 2 if report["issues"] else 0


if __name__ == "__main__":
    from PIL import Image
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    warnings.filterwarnings("ignore", message="Workbook contains no default style.*", category=UserWarning)
    logging.disable(logging.CRITICAL)
    try:
        sys.exit(main())
    except Exception as error:
        print("No verification completed:", type(error).__name__, file=sys.stderr)
        sys.exit(1)
