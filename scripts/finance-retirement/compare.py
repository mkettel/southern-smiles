"""Tie a verified final practice trial to the Board. Read-only; no journal API."""
from __future__ import annotations

import argparse
import csv
from decimal import Decimal
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from inventory import PRACTICE, check, digest, json_bytes, parse, private_directory, read_regular, verify, write_new

SUBJECT = "2026/trial-balance/"


def money(cell):
    value = cell.strip()
    if not value:
        return 0
    check(re.fullmatch(r"\$?(?:\d{1,3}(?:,\d{3})+|\d{1,14})(?:\.\d{1,2})?", value))
    cents = int(Decimal(value.lstrip("$").replace(",", ""))*100)
    check(0 <= cents <= 9007199254740991)
    return cents


def trial_balance(raw, basis, company_name):
    """Only flat QB debit/credit CSV with explicit period and total controls."""
    check(basis in ("Cash", "Accrual"))
    rows = [[c.strip() for c in row] for row in csv.reader(io.StringIO(raw.decode("utf-8-sig"),
            newline=""), strict=True) if any(c.strip() for c in row)]
    check(len(rows) >= 6)
    first = [v for row in rows[:4] for v in row if v]
    check(len(company_name.strip()) >= 4 and first[:2] in (
        [company_name, "Trial Balance"], ["Trial Balance", company_name]))
    check(any(v in ("As of December 31, 2026", "As of Dec 31, 2026", "As of 12/31/2026",
                    "January-December 2026", "January - December 2026") for v in first))
    methods = set(re.findall(r"\b(Cash|Accrual) Basis\b", "\n".join(" ".join(r) for r in rows)))
    check(methods == {basis}, "Incompatible or missing basis")
    heads = [n for n, row in enumerate(rows) if len(row) == 3 and
             row[0].lower() in ("", "account", "account full name", "distribution account")
             and [v.lower() for v in row[1:]] == ["debit", "credit"]]
    check(len(heads) == 1 and 3 <= heads[0] <= 5)
    totals = [n for n, row in enumerate(rows) if row[0].lower() == "total"]
    check(len(totals) == 1 and totals[0] > heads[0] + 1)
    end = totals[0]
    check(all("Basis" in " ".join(row) and len([v for v in row if v]) == 1 for row in rows[end+1:]))
    values, debits, credits = {}, 0, 0
    for row in rows[heads[0]+1:end]:
        check(len(row) == 3 and row[0] and any(row[1:]) and not row[0].lower().startswith("total "))
        name, d, c = row[0], money(row[1]), money(row[2])
        check(not (d and c) and name not in values)
        values[name] = d-c
        debits += d
        credits += c
    check(len(rows[end]) == 3 and debits > 0 and debits == credits == money(rows[end][1]) == money(rows[end][2]))
    return values


def comparison(bridge, trial, rules):
    check(bridge["practice"] == PRACTICE and bridge["version"] == 1 and
          bridge["as_of"] == "2026-12-31" and bridge["opening"] == "2027-01-01")
    check(sum(trial.values()) == 0 and trial)
    books = {r["key"]: r for r in bridge["records"]}
    check(len(books) == len(bridge["records"]) and books and set(rules).issubset(books))
    for key in ("december", "january", "raw"):
        check(all(type(row[key]) is int for row in books.values()) and sum(row[key] for row in books.values()) == 0)
    names = {}
    for r in books.values():
        names[r["name"]] = names.get(r["name"], 0) + 1
    grouped = {label: [] for label in trial}
    unmapped = []
    for key, row in books.items():
        if key in rules:
            rule = rules[key]
            label = rule["target"]
            check(label in trial and isinstance(rule["evidence"], str) and len(rule["evidence"].strip()) >= 5)
        elif row["name"] in trial and names[row["name"]] == 1:
            label = row["name"]
        else:
            unmapped.append(row)
            continue
        grouped[label].append(row)
    differences, ambiguous = [], []
    for name, source_rows in grouped.items():
        if len(source_rows) > 1 and (not all(r["key"] in rules for r in source_rows)
                                    or len({r["kind"] for r in source_rows}) > 1):
            ambiguous.append(name)
        board = sum(r["december"] for r in source_rows)
        delta = board-trial[name]
        if delta or not source_rows:
            differences.append({"account": name, "source": trial[name], "board": board,
                                "difference": delta, "keys": [r["key"] for r in source_rows]})
    problems = len(unmapped)+len(differences)+len(ambiguous)+len(bridge["openingCandidates"])
    return {"unmapped": unmapped, "ambiguous": ambiguous, "differences": differences,
            "board": bridge, "final_trial": trial, "mapping": rules,
            "blockers": problems, "cancellation_authorized": False}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("report", help="Reviewed CSV path, relative to records/")
    parser.add_argument("--basis", required=True, choices=["Cash", "Accrual"])
    parser.add_argument("--crosswalk", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    root = args.root
    private_directory(root)
    manifest = verify(root)
    # Permit the comparison while unrelated years or attachment exports are still pending.
    scope_data = read_regular(root / "scope.json")
    check(digest(scope_data) == manifest["scope_sha256"])
    scope = parse(scope_data)
    check(scope["refresh_after_final_2026_close"] is True and args.report.startswith(SUBJECT)
          and args.report in manifest["inventory"] and args.report.lower().endswith(".csv"))
    check(not any(i.startswith("2026/trial-balance:") for i in manifest["issues"]))
    trial_group = scope["groups"]["2026/trial-balance"]
    check(trial_group["state"] == "exported" and any(f["path"] == args.report for f in trial_group["files"]))
    raw = read_regular(root / "records" / args.report)
    trial_sha = digest(raw)
    check(trial_sha == manifest["inventory"][args.report]["sha256"])
    trial = trial_balance(raw, args.basis, scope["company_name"])
    rules = {}
    if args.crosswalk:
        private_directory(args.crosswalk.parent)
        mapping = parse(read_regular(args.crosswalk))
        check(mapping["trial_sha256"] == trial_sha and mapping["practice"] == PRACTICE)
        rules = mapping["accounts"]
    run = subprocess.run(["node","--import","tsx","scripts/finance-retirement/opening.ts","--private-pipe"],
                         cwd=Path(__file__).resolve().parents[2],capture_output=True,timeout=600,check=True)
    bridge = parse(run.stdout)
    result = comparison(bridge, trial, rules)
    result.update(basis=args.basis, trial_sha256=trial_sha, archive_gaps=len(manifest["issues"]),
                  source_scope_sha256=manifest["scope_sha256"], board_basis="as recorded; confirm comparability")
    key = digest(json_bytes(result))
    path = root / ("cutover-" + key[:16] + ".json")
    if path.exists():
        check(read_regular(path) == json_bytes(result))
    else:
        write_new(path, result)
    print(json.dumps({"board_rows":len(bridge["records"]), "trial_rows":len(trial),
                      "blockers":result["blockers"],"archive_gaps":result["archive_gaps"],
                      "comparison_sha256":key, "cancellation_authorized":False}))
    return 2 if result["blockers"] or result["archive_gaps"] else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print("Comparison could not be verified:", type(error).__name__, file=sys.stderr)
        sys.exit(1)
