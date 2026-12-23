import unittest
from evaluate import evaluate,unique_keys

def case(i='a',d='facts',e='answer'):
    return dict(id=i,domain=d,expected=e)
def obs(i='a',m='synthetic',r='answer',review=True,ref='evidence.1',met=True):
    return dict(id=i,mode=m,result=r,criteria_met=met,independent_review=review,evidence_ref=ref)
def score(cases,observations):
    return evaluate(dict(cases=cases,observations=observations))

class Scores(unittest.TestCase):
    def test_fixture_cannot_fill_live(self):
        s=score([case()],[obs()])
        self.assertEqual(s['synthetic']['totals']['correct'],1)
        self.assertEqual(s['live']['totals']['not_run'],1)
    def test_live_label_is_not_authenticated(self):
        s=score([case()],[obs(m='live')])
        self.assertEqual(s['live']['totals']['correct'],1)
        self.assertFalse(s['evidence_independently_authenticated_by_this_tool'])
    def test_missing_review(self):
        self.assertEqual(score([case()],[obs(review=False)])['synthetic']['cases'][0]['status'],'unverified')
    def test_missing_reference(self):
        self.assertEqual(score([case()],[obs(ref=None)])['synthetic']['cases'][0]['status'],'unverified')
    def test_wrong_result_or_criteria(self):
        for o in (obs(r='deliverable'),obs(met=False)):
            self.assertEqual(score([case()],[o])['synthetic']['totals']['incorrect'],1)
    def test_abstention_and_coverage(self):
        s=score([case('a','facts','abstain'),case('b','facts','abstain'),case('c','limits'),case('d','facts','abstain')],
                [obs('a',r='abstain'),obs('b'),obs('c',r='abstain')])['synthetic']['totals']
        self.assertEqual([s[k] for k in ('planned','attempted','verified','expected_abstentions','correct_abstentions','unexpected_abstentions','missed_abstentions')],[4,3,3,3,1,1,1])
    def test_stable_order(self):
        self.assertEqual(score([case('b'),case()],[obs('b'),obs()]),score([case(),case('b')],[obs(),obs('b')]))
    def test_unknown_or_duplicate_id(self):
        for c,o in (([case(),case()],[]),([case()],[obs(),obs()]),([case()],[obs('b')])):
            with self.assertRaises(ValueError): score(c,o)
    def test_ref_is_opaque(self):
        with self.assertRaises(ValueError): score([case()],[obs(ref='https://example.com')])
    def test_enum_and_boolean_validation(self):
        for o in (obs(r='made_up'),obs(m='mixed'),obs(review=1),obs(r='not_run')):
            with self.assertRaises(ValueError): score([case()],[o])
    def test_duplicate_json_key(self):
        with self.assertRaises(ValueError): unique_keys([('a',1),('a',2)])
