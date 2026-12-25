// A small mail server for tests: STARTTLS and a login, as the sign-in's mailer asks for them (lib/onboarding-mailer.mjs),
// and it keeps the mails it gets. Its certificate is made here with openssl; `env` is what turns the sign-in's mail on.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';

export async function mailStandIn() {
  const dir = mkdtempSync(join(tmpdir(), 'km-mail-')), at = (name) => join(dir, name), user = 'kingmaker', pass = 'a test login';
  writeFileSync(at('cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nbasicConstraints=critical,CA:true\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', at('cnf'), '-keyout', at('key.pem'), '-out', at('cert.pem')], { stdio: 'pipe' });
  const tls = { isServer: true, key: readFileSync(at('key.pem')), cert: readFileSync(at('cert.pem')) }, mails = [], open = new Set();
  const talk = (socket, secure) => {
    let rest = '', mail = null, login = null;
    const say = (line) => socket.write(`${line}\r\n`);
    const heard = (line) => {
      if (mail !== null) { if (line === '.') { mails.push(mail); mail = null; say('250 kept'); } else mail += `${line}\n`; }
      else if (login) { login.push(Buffer.from(line, 'base64').toString()); if (login.length < 2) say('334 UGFzc3dvcmQ6'); else { say(login[0] === user && login[1] === pass ? '235 in' : '535 no'); login = null; } }
      else if (line === 'STARTTLS') { socket.off('data', read); say('220 go on'); talk(new TLSSocket(socket, tls), true); }
      else if (line === 'AUTH LOGIN' && secure) { login = []; say('334 VXNlcm5hbWU6'); }
      else if (line === 'DATA') { mail = ''; say('354 go on'); }
      else say(line === 'QUIT' ? '221 bye' : '250 yes');
    };
    const read = (chunk) => { const lines = (rest + chunk).split('\r\n'); rest = lines.pop(); lines.forEach(heard); };
    open.add(socket); socket.on('data', read); socket.on('error', () => {}); socket.on('close', () => open.delete(socket));
    if (!secure) say('220 stand-in');
  };
  const server = createServer((socket) => talk(socket, false));
  await new Promise((up) => server.listen(0, '127.0.0.1', up));
  return {
    mails,
    env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.address().port), SMTP_USER: user, SMTP_PASS: pass, ONBOARDING_EMAIL_FROM: 'Kingmaker <kingmaker@example.com>', NODE_EXTRA_CA_CERTS: at('cert.pem') },
    close: () => new Promise((done) => { server.close(() => done()); open.forEach((s) => s.destroy()); rmSync(dir, { recursive: true, force: true }); }),
  };
}
