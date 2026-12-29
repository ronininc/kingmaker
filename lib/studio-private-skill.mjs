// First-party local CLI. Reads one explicit owner envelope on stdin; does not handle private keys.
import { privateSkillConsole } from './private-skill-console.mjs';
const args = process.argv.slice(2);
let openBotUiSession;
for (let i = 2; i < args.length; i++) {
  if (args[i] === '--openbot-ui-session' && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--'))
    openBotUiSession = args[++i];
}
const [state, action] = args;
if (!state || !['mint','prepare','invoke'].includes(action)) {
  console.error('Usage: node lib/studio-private-skill.mjs <Kingmaker state> mint|prepare|invoke [--openbot-ui-session <id>] < signed-envelope.json');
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
    const {grant,signature,envelope,approval,openBotUiSession:fromEnvelope}=JSON.parse(Buffer.concat(input));
    const api=privateSkillConsole(state);
    const result=action==='mint' ? api.mint(grant,signature,envelope) :
      await api.invoke(grant,signature,approval,{prepare:action==='prepare',
        ...((openBotUiSession ?? fromEnvelope)!==undefined ? {openBotUiSession:openBotUiSession ?? fromEnvelope} : {})});
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error?.message==='OPENBOT_UI_SESSION_INVALID' ? 'OPENBOT_UI_SESSION_INVALID' : 'Private skill request refused or unavailable.');
    process.exitCode=1;
  }
}
