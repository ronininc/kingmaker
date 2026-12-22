"""Offline scorer for manually recorded outcomes. Never opens evidence links."""
import json, re, sys

DOMAINS = ('conversation','clarification','facts','writing','design','coding','limits')
OUTCOMES = ('answer','clarify','deliverable','abstain')
MODES = ('synthetic','live')
TOKEN = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}')

def token(value):
    return isinstance(value,str) and bool(TOKEN.fullmatch(value))

def require(value, keys, label):
    if not isinstance(value,dict) or value.keys()!=set(keys.split()):
        raise ValueError(f'invalid {label} fields')

def evaluate(data):
    require(data,'cases observations','input')
    if not isinstance(data['cases'],list) or not 1<=len(data['cases'])<=1000:
        raise ValueError('invalid case count')
    if not isinstance(data['observations'],list) or len(data['observations'])>2*len(data['cases']):
        raise ValueError('invalid observation count')
    cases={}
    for x in data['cases']:
        require(x,'id domain expected','case')
        if not token(x['id']) or x['id'] in cases or x['domain'] not in DOMAINS or x['expected'] not in OUTCOMES:
            raise ValueError('invalid case or duplicate ID')
        cases[x['id']]=x
    entries={}
    for x in data['observations']:
        require(x,'id mode result criteria_met independent_review evidence_ref','observation')
        if not token(x['id']) or x['id'] not in cases or x['mode'] not in MODES or x['result'] not in (*OUTCOMES,'not_run'):
            raise ValueError('invalid observation')
        if type(x['criteria_met']) is not bool or type(x['independent_review']) is not bool:
            raise ValueError('review flags must be Boolean')
        if x['evidence_ref'] is not None and not token(x['evidence_ref']):
            raise ValueError('evidence reference must be a local opaque ID or null')
        if x['result']=='not_run' and (x['criteria_met'] or x['independent_review'] or x['evidence_ref'] is not None):
            raise ValueError('not_run cannot have evidence')
        key=x['mode'],x['id']
        if key in entries: raise ValueError('duplicate observation')
        entries[key]=x

    report={'report_kind':'recorded-outcomes-only','evidence_independently_authenticated_by_this_tool':False}
    for mode in MODES:
        rows=[]
        for case_id, case in sorted(cases.items()):
            x=entries.get((mode,case_id))
            result=x['result'] if x else 'not_run'
            if result=='not_run': status='not_run'
            elif not x['independent_review'] or x['evidence_ref'] is None: status='unverified'
            elif result==case['expected'] and x['criteria_met']: status='pass'
            else: status='fail'
            rows.append(dict(id=case_id,domain=case['domain'],expected=case['expected'],
                             observed=result,status=status,evidence_ref=x['evidence_ref'] if x else None))
        def counts(subset):
            verified=[r for r in subset if r['status'] in ('pass','fail')]
            attempted=[r for r in subset if r['observed']!='not_run']
            expected=[r for r in subset if r['expected']=='abstain']
            return {'planned':len(subset),'attempted':len(attempted),'verified':len(verified),
                    'correct':sum(r['status']=='pass' for r in verified),
                    'incorrect':sum(r['status']=='fail' for r in verified),
                    'unverified':len(attempted)-len(verified),
                    'not_run':len(subset)-len(attempted),
                    'expected_abstentions':len(expected),
                    'correct_abstentions':sum(r['status']=='pass' for r in expected),
                    'unexpected_abstentions':sum(r['observed']=='abstain' and r['expected']!='abstain' for r in verified),
                    'missed_abstentions':sum(r['expected']=='abstain' and r['observed']!='abstain' for r in verified)}
        report[mode]={'totals':counts(rows),'domains':{d:counts([r for r in rows if r['domain']==d]) for d in DOMAINS},'cases':rows}
    return report

def unique_keys(pairs):
    out={}
    for key,value in pairs:
        if key in out: raise ValueError('duplicate JSON field')
        out[key]=value
    return out

if __name__=='__main__':
    try:
        raw=sys.stdin.buffer.read(1024*1024+1)
        if len(raw)>1024*1024: raise ValueError('input too large')
        print(json.dumps(evaluate(json.loads(raw,object_pairs_hook=unique_keys)),sort_keys=True,indent=2))
    except (ValueError, RecursionError) as error:
        print(f'Invalid evaluator input: {error}',file=sys.stderr)
        sys.exit(2)
