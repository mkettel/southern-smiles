import unittest
from compare import trial_balance,comparison, PRACTICE

TRIAL = b'''"Sample Practice, LLC",,
Trial Balance,,
"As of Dec 31, 2026",,
,Debit,Credit
Deposits,"$1,000.01",
Services,,"$1,000.01"
Total,"$1,000.01","$1,000.01"
Cash Basis Friday January 8,,
'''


class TrialTests(unittest.TestCase):
    def setUp(self):
        self.trial=trial_balance(TRIAL,"Cash","Sample Practice, LLC")
        self.bridge={"practice":PRACTICE,"version":1,"as_of":"2026-12-31","opening":"2027-01-01",
          "records":[dict(key="a",name="Deposits",kind="asset",december=100001,january=100001,raw=100001),
                     dict(key="b",name="Services",kind="income",december=-100001,january=0,raw=-100001),
                     dict(key="c",name="Retained earnings",kind="equity",december=0,january=-100001,raw=0)],
          "openingCandidates":[]}
        self.trial["Retained earnings"]=0

    def test_exact_tie(self):
        result=comparison(self.bridge,self.trial,{})
        self.assertEqual(result["blockers"],0)
        self.assertFalse(result["cancellation_authorized"])

    def test_balanced_difference_not_hidden(self):
        self.trial.update(Deposits=100000,Services=-100000)
        result=comparison(self.bridge,self.trial,{})
        self.assertEqual(result["blockers"],2)
        self.assertEqual([r["difference"] for r in result["differences"]],[1,-1])
        self.bridge["openingCandidates"]=["double"]
        self.assertEqual(comparison(self.bridge,self.trial,{})["blockers"],3)

    def test_crosswalk_must_cover_each_account_and_document_grouping(self):
        a=self.bridge["records"][0]
        b=dict(a,key="z",december=2000,raw=2000,january=2000)
        a.update(december=98001,raw=98001,january=98001)
        self.bridge["records"].append(b)
        self.assertTrue(comparison(self.bridge,self.trial,{})["unmapped"])
        rules={k:{"target":"Deposits","evidence":"Verified chart split"} for k in ("a","z")}
        self.assertEqual(comparison(self.bridge,self.trial,rules)["blockers"],0)
        rules["z"]["evidence"]=""
        with self.assertRaises(ValueError):
            comparison(self.bridge,self.trial,rules)

    def test_incomplete_or_unsuitable_source(self):
        for old,new in [(b"Cash",b"Accrual"),(b"2026",b"2025"),(b"Total",b""),(b"Services",b"Deposits"),
                        (b"Sample Practice",b"Other"),(b"1,000.01",b"1,000.012"),(b"1,000.01",b"1,001.01")]:
            with self.assertRaises(ValueError):
                trial_balance(TRIAL.replace(old,new,1),"Cash","Sample Practice, LLC")
        self.bridge["practice"]="household"
        with self.assertRaises(ValueError):
            comparison(self.bridge,self.trial,{})
