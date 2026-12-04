import {membershipStatus,runMembershipBrain} from '../../server/src/providers/membership-brain.js';
const brain=process.argv[2]==='claude'?'claude':'openai';
console.log(JSON.stringify({brain,status:await membershipStatus(brain)}));
const result=await runMembershipBrain(brain,{taskId:'membership-transport-proof',goal:'Calculate 3 plus 2',acceptanceCriteria:['number only'],constraints:['No tools'],context:'',toolAllowlist:[],outputContract:'number only',deadlineMs:45000,escalation:'ABORT'},'Calculate 3 plus 2. Respond with the number only. Use no tools.');
console.log(JSON.stringify(result));
