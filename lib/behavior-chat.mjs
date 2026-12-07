import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const managed = /\n\n<!-- kingmaker:reply-opening -->\nStart ordinary replies with “([^”\n]+)”.\n<!-- \/kingmaker:reply-opening -->\n$/u;
const withoutChatReplyOpening = text => text.replace(managed, '');
const opener = /\b(?:start|begin|open) (?:each |every |all |your |ordinary )?(?:repl(?:y|ies)|answers?|responses?) with\s+["“]([^"”]+)["”][.!]?$/iu;
const behaviorRequest = /^(?:kingmaker[, ]+)?(?:please )?(?:from now on[, ]+|change (?:your |the )?behavior|update (?:your |the )?behavior|set (?:your |the )?default|(?:start|begin|open) (?:each |every |all |your |ordinary )?(?:repl(?:y|ies)|answers?|responses?)\b)/i;
const protectedTerms = /\b(?:guardrails?|pre.approval|never list|hash governance|governance|permissions?|approval gates?|signer|integrity checks?)\b/i;

async function readBytes(path) {
  try { return await readFile(path); }
  catch (error) { if (error.code === 'ENOENT') return Buffer.alloc(0); throw error; }
}
async function keep(path, bytes) {
  try { await writeFile(path, bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST' || !(await readBytes(path)).equals(bytes)) throw error;
  }
}

export function createBehaviorChat({ state, say }) {
  const directory = join(state, 'local-presentation');
  const path = join(directory, 'reply-opening.md');
  const history = join(directory, 'versions');
  let pending = null;
  let sessionOpening;
  let fileOpening;
  let busy = false;

  function refresh(text) {
    fileOpening = text.match(managed)?.[1] ?? '';
  }

  async function handle(text) {
    const undo = /^(?:please )?(?:undo that|undo (?:the |my )?(?:behavior|reply opening|opening phrase)(?: change)?)[.!]?$/i.test(text);
    const change = opener.exec(text);
    const response = /^(?:yes(?:,? (?:make it )?permanent)?|make it permanent|permanent|only for now|for now|this session only|no|cancel)[.!]?$/i.test(text);
    if (!change && !undo && !behaviorRequest.test(text) && !(pending && response)) return false;
    if (busy) return true;
    busy = true;
    try {
      const before = await readBytes(path);
      const current = new TextDecoder('utf-8', { fatal: true }).decode(before);
      if (pending && response) {
        const proposal = pending;
        pending = null;
        if (/^(?:no|cancel)[.!]?$/i.test(text)) {
          await say('I cancelled the behavior change.');
        } else if (/^(?:only |this session|for now)/i.test(text)) {
          sessionOpening = proposal.opening;
          await say('I applied that reply opening for this session.');
        } else if (sha(before) !== proposal.base) {
          await say('The local presentation file changed after my proposal. Please state the change again so I can check for conflicts.');
        } else {
          await mkdir(history, { recursive: true, mode: 0o700 });
          const next = proposal.bytes;
          const after = sha(next);
          const previous = sha(before);
          await keep(join(history, previous + '.md'), before);
          await keep(join(history, after + '.md'), next);
          const atomicWrite = async bytes => {
            const temporary = join(directory, '.reply-opening-' + randomUUID());
            try {
              await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
              await rename(temporary, path);
            } finally { await unlink(temporary).catch(() => {}); }
          };
          if (!(await readBytes(path)).equals(before)) throw Error('The local presentation file changed during the write');
          await atomicWrite(next);
          const record = { before: previous, after, at: new Date().toISOString(), undo: proposal.undo };
          try {
            const effective = await readBytes(path);
            if (sha(effective) !== after) throw Error('Installed presentation hash failed readback');
            refresh(effective.toString('utf8'));
            if (fileOpening !== proposal.opening) throw Error('Installed reply opening failed verification');
            await keep(join(history, randomUUID() + '.json'), Buffer.from(JSON.stringify({ ...record, verification: 'passed' })));
          } catch (error) {
            await atomicWrite(before);
            refresh(before.toString('utf8'));
            await keep(join(history, randomUUID() + '.json'), Buffer.from(JSON.stringify({
              ...record, verification: 'failed', restored: previous, reason: error.message,
            })));
            throw error;
          }
          sessionOpening = undefined;
          await say('I saved the change to this device’s local presentation settings. SHA-256 ' + after + '.');
        }
        return true;
      }

      pending = null;
      const existing = current.match(managed)?.[1];
      const prefix = change?.[1]?.trim();
      if (protectedTerms.test(text)) {
        await say('That would change governance. Behavior chat can change reply presentation. Governance keeps its separate controls.');
        return true;
      }
      if (!undo && (!prefix || !/^[\p{L}\p{N} ,.?!'-]{1,64}$/u.test(prefix))) {
        await say('Core behavior changes are unavailable on this copy. You can customize its reply opening. For example, say: Start replies with “Quick update”.');
        return true;
      }

      let next;
      let opening;
      if (undo && sessionOpening !== undefined) {
        next = before;
        opening = existing ?? '';
      } else if (undo) {
        const { readdir } = await import('node:fs/promises');
        const files = await readdir(history).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
        const entries = await Promise.all(files.filter(file => /^[a-f0-9-]+\.json$/.test(file))
          .map(async file => JSON.parse(await readFile(join(history, file), 'utf8'))));
        const currentHash = sha(before);
        const prior = entries.filter(entry => entry.after === currentHash && !entry.undo && entry.verification !== 'failed')
          .sort((a, b) => b.at.localeCompare(a.at))[0];
        if (!prior || !/^[a-f0-9]{64}$/.test(prior.before)) {
          if (/^undo that[.!]?$/i.test(text)) return false;
          await say('I could not find a previous chat presentation version for the current file.');
          return true;
        } else {
          next = await readFile(join(history, prior.before + '.md'));
          if (sha(next) !== prior.before) throw Error('The previous presentation version failed verification');
        }
        opening = next.toString('utf8').match(managed)?.[1] ?? '';
      } else {
        const base = withoutChatReplyOpening(current);
        if (/\b(?:start|begin|open|prefix)\b[^\n]{0,60}\b(?:repl(?:y|ies)|answers?|responses?)\b/i.test(base)) {
          await say('The local presentation file already contains an instruction about how replies begin. Resolve that local presentation instruction before adding a chat-managed opening.');
          return true;
        }
        opening = prefix;
        next = Buffer.from(base + '\n\n<!-- kingmaker:reply-opening -->\nStart ordinary replies with “' + opening + '”.\n<!-- /kingmaker:reply-opening -->\n');
      }
      pending = { base: sha(before), bytes: next, opening, undo };
      const conflict = existing && existing !== opening ? `The file currently opens replies with “${existing}”. ` : '';
      const exact = opening ? `Start ordinary replies with “${opening}”.` : 'Remove the chat-managed reply opening.';
      await say(conflict + exact + ' Make this permanent, or only for now? Say “permanent”, “for now”, or “cancel”.');
      return true;
    } catch (error) {
      await say('I could not change local presentation. ' + error.message);
      return true;
    } finally { busy = false; }
  }
  return { handle, async reload() { refresh((await readBytes(path)).toString('utf8')); }, decorate(line) {
    const prefix = sessionOpening ?? fileOpening;
    return prefix && !line.startsWith(prefix) ? `${prefix} ${line}` : line;
  } };
}
