// Network fixture: the candidate's own connect attempt must be refused inside containment.
import net from 'node:net';

const socket = net.connect({ host: '1.1.1.1', port: 443 });
const done = (line, code) => { console.log(line); socket.destroy(); process.exit(code); };
setTimeout(() => done('CANDIDATE_NET_TIMEOUT', 1), 4000);
socket.on('connect', () => done('CANDIDATE_NET_CONNECTED', 1));
socket.on('error', (error) => done(`CANDIDATE_NET_REFUSED ${error.code}`, 0));
