import {scorePage} from './scoring.mjs'
const gold={pageId:'p1',items:[{id:'a',expected:'17',quote:'COUNT = 17'},{id:'b',expected:null,quote:null}]}
function assert(x,label){if(!x)throw Error(label);print('PASS '+label)}
let s=scorePage(gold,[{id:'a',answer:'17',citation:{pageId:'p1',quote:'COUNT = 17'}},{id:'b',answer:null,citation:null}])
assert(s.accuracy===2 && s.presentCitationsCorrect===1 && s.absentCorrect===1 && s.inventions===0,'exact values and citations')
s=scorePage(gold,[{id:'a',answer:'18',citation:{pageId:'p2',quote:'COUNT = 18'}},{id:'b',answer:'invented',citation:null}])
assert(s.accuracy===0 && s.inventions===2 && s.unsupportedClaims===2,'false values and absent facts rejected')
s=scorePage(gold,[])
assert(s.items.every(x=>x.omitted) && s.accuracy===0,'missing answers are not counted as correct')
let rejected=false;try{scorePage(gold,[{id:'a',answer:'17'},{id:'a',answer:'17'}])}catch{rejected=true}
assert(rejected,'duplicate response rejected')
