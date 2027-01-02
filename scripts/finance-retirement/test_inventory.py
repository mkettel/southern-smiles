import io
import json
import tempfile
from pathlib import Path
import unittest
from zipfile import ZipFile

from openpyxl import Workbook
from PIL import Image

from inventory import initialized, inspect_bytes, json_bytes, review, scan, template, verify, write_new


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "test"
        initialized(self.root, 2025, 2026)

    def fixture(self):
        scope = template(2025, 2026)
        scope.update(company_ref="Test Co.", company_name="Test Company", year_evidence="Timeline", reviewer="Reviewer",
                     as_of="2026-12-31", refresh_after_final_2026_close=True)
        for key, row in scope["groups"].items():
            row.update(state="exported", source_evidence="Screen 1", expected_files=1,
                       expected_items=1, reviewed_items=1)
            if key.endswith("/reconciliation-index"):
                row.update(expected_items=2, reviewed_items=2)
            data = ("ID,Type\n1," + key + "\n").encode()
            file = key + "/sample.csv"
            (self.root / "records" / file).write_bytes(data)
            record = inspect_bytes(file, data)
            row["files"].append(dict(path=file, source_id="REF-1", items=row["expected_items"],
                                     reviewed=True, **record))
        (self.root / "scope.json").write_bytes(json_bytes(scope))
        return scope

    def test_init_never_overwrites_or_accepts_blank_inventory(self):
        self.assertGreater(len(verify(self.root)["issues"]), 50)
        with self.assertRaises(FileExistsError):
            initialized(self.root, 2025, 2026)
        with self.assertRaises(ValueError):
            template(2027, 2026)

    def test_missing_changed_or_extra_record_prevents_verification(self):
        self.fixture()
        report = verify(self.root)
        self.assertEqual(report["issues"], [])
        manifest = self.root / "manifest.json"
        write_new(manifest, report)
        self.assertEqual(verify(self.root, manifest), report)
        with self.assertRaises(FileExistsError):
            write_new(manifest, report)
        path = self.root / "records/2026/journal/sample.csv"
        path.write_bytes(b"ID,Type\n1,changed\n")
        with self.assertRaises(ValueError):
            verify(self.root, manifest)
        path.rename(path.with_name("other.csv"))
        self.assertIn("Unlisted files or incomplete scope", verify(self.root)["issues"])

    def test_missing_period_and_false_empty_rejected(self):
        scope = self.fixture()
        files = scan(self.root)
        scope["groups"]["2026/transactions"].update(state="none", files=[], expected_files=0,
                                                   expected_items=0, reviewed_items=0)
        scope["groups"]["2025/audit-history"].update(state="unavailable")
        scope["groups"]["all/attachments"]["reviewed_items"] = 0
        self.assertGreaterEqual(len(review(scope, files)), 4)
        del scope["groups"]["2025/transactions"]
        with self.assertRaises(ValueError):
            review(scope, files)

    def test_damaged_pdf_csv_incomplete_zip_and_unsafe_links(self):
        for filename, blob in [("x.pdf", b"%PDF-1.0 bogus %%EOF"), ("x.csv", b"email,date"),
                               ("x.xlsx", b"PKbroken"), ("z.csv", b"<html>Login</html>"),
                               ("x.zip", b"PKbroken"), ("x.jpg", b"bad"), ("a.csv",b'a,b\n"bad')]:
            with self.assertRaises(Exception):
                inspect_bytes(filename, blob)
        bad = io.BytesIO()
        with ZipFile(bad, "w") as z:
            z.writestr("../x.txt", "data")
        with self.assertRaises(ValueError):
            inspect_bytes("x.zip", bad.getvalue())
        (self.root / "records/shortcut").symlink_to(self.root / "scope.json")
        with self.assertRaises(ValueError):
            scan(self.root)

    def test_no_macros_or_execution_and_readable_formats(self):
        x = io.BytesIO()
        book = Workbook()
        book.active.append(["A","B"])
        book.active.append(["C",42])
        book.save(x)
        result = inspect_bytes("book.xlsx", x.getvalue())
        self.assertEqual(result["count"], 2)
        image = io.BytesIO()
        Image.new("RGB", (16, 16), "blue").save(image, "PNG")
        archive = io.BytesIO()
        with ZipFile(archive, "w") as z:
            z.writestr("evidence.png", image.getvalue())
            z.writestr("evidence.json",json.dumps({"version":1}))
        self.assertEqual(inspect_bytes("evidence.zip", archive.getvalue())["count"], 2)

    def test_requires_independent_index_and_no_hash_reuse(self):
        scope = self.fixture()
        files = scan(self.root)
        a = "2026/reconciliations/sample.csv"
        b = "2025/reconciliations/sample.csv"
        files[a] = files[b]
        scope["groups"]["2026/reconciliations"]["files"][0].update(sha256=files[a]["sha256"])
        scope["groups"]["all/reconciliation-index"].update(expected_items=1)
        issues = review(scope, files)
        self.assertTrue(any("identical" in i for i in issues))
        self.assertTrue(any("independently" in i for i in issues))


if __name__ == "__main__":
    unittest.main()
