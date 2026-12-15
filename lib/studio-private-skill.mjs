// First-party local CLI. Reads one explicit owner envelope on stdin; does not handle private keys.
import { privateSkillConsole } from './private-skill-console.mjs';
const [, , state, action] = process.argv;
if (!state || !['mint','prepare','invoke'].includes(action)) {
  console.error('Usage: node lib/studio-private-skill.mjs <Kingmaker state> mint|prepare|invoke < signed-envelope.json');
  process.exitCode=2;
} else {
  try {
    const input=[];
    let size=0;
    for await (const chunk of process.stdin) {
      size+=chunk.length;
      if(size>32768)throw Error('PRIVATE_OWNER_ENVELOPE_TOO_LARGE');
      input.push(chunk);
    }
    const {grant,signature,envelope,approval}=JSON.parse(Buffer.concat(input));
    const api=privateSkillConsole(state);
    const result=action==='mint' ? api.mint(grant,signature,envelope) :
      await api.invoke(grant,signature,approval,{prepare:action==='prepare'});
    console.log(JSON.stringify(result));
  } catch {
    console.error('Private skill request refused or unavailable.');
    process.exitCode=1;
  }
}
