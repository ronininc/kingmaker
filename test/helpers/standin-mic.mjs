// Loaded into the console with --import (every-way-in.mjs): a microphone at the one fixed place Kingmaker looks for its
// recorder, so a spoken sentence takes the real way in (key held, sound, the voice loop, the transcriber, the turn) on a
// computer with no microphone. The sound is one second of a loud tone; the stand-in transcriber in the throw-away app says
// what was "heard".
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';

const RECORDER = '/opt/homebrew/bin/sox', { existsSync } = fs, { spawn } = childProcess;
const tone = Buffer.from(Int16Array.from({ length: 16_000 }, (_, i) => Math.round(9000 * Math.sin(i / 8))).buffer);
fs.existsSync = (path) => path === RECORDER || existsSync(path);
childProcess.spawn = (command, ...rest) => {
  if (command !== RECORDER) return spawn(command, ...rest);
  const mic = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), pid: 0 });
  mic.kill = () => { setImmediate(() => mic.emit('exit', 0, null)); return true; };
  mic.stdout.write(tone);
  return mic;
};
syncBuiltinESMExports();
