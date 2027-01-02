"""Synthetic end-to-end rehearsal. Keys are temporary and are never stored."""
import json
import subprocess
import unittest
from pathlib import Path
import test_inventory
from inventory import verify, write_new, digest, read_regular


class Rehearsal(unittest.TestCase):
    def test_restore_and_verify(self):
        fixture=test_inventory.ArchiveTests("test_init_never_overwrites_or_accepts_blank_inventory")
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.fixture()
        root=fixture.root
        original=verify(root)
        write_new(root/"manifest.json",original)
        checksum=digest(read_regular(root/"manifest.json"))
        private_parent=root.parent
        result=subprocess.run(["node","--import","tsx","-e", """
const crypto = require("node:crypto");
const {sealRecords,recoverRecords} = require("./scripts/finance-retirement/vault");
const [root,destination,restore,digest] = process.argv.slice(1);
const pair=crypto.generateKeyPairSync("rsa",{modulusLength:3072,
 publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
(async()=>{
 const packed=await sealRecords(root,destination,digest,pair.publicKey);
 const restored=await recoverRecords(destination,restore,packed.index_sha256,pair.privateKey);
 console.log(JSON.stringify(restored));
})().catch(()=>{process.exitCode=1});
""",str(root),str(private_parent/"sealed"),str(private_parent/"recovered"),checksum],
            cwd=Path(__file__).resolve().parents[2],capture_output=True,timeout=60,check=True)
        received=json.loads(result.stdout)
        self.assertEqual(received["manifest_sha256"],checksum)
        self.assertEqual(received["files"],len(original["inventory"])+2)
        restored=private_parent/"recovered"
        self.assertEqual(verify(restored,restored/"manifest.json"),original)


if __name__ == "__main__":
    unittest.main()
