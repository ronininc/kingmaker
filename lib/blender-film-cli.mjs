// Explicit local owner command. No agent tools, host service, or network route.
import { constants } from 'node:fs';
import { open, realpath, stat, access } from 'node:fs/promises';
import { isAbsolute, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { produceFilm, requestFilmPause } from './film-production.mjs';
import { verifiedStudioBlender } from './blender-replication.mjs';

const help = [
  'kingmaker blender-film start --work-dir DIR --plan FILE',
  'kingmaker blender-film pause --work-dir DIR',
  'kingmaker blender-film resume --work-dir DIR --plan FILE --checkpoint FILE --sha256 DIGEST',
  'Use an owner-only work directory. Pauses finish the current shot; a frame in progress is never resumed.',
].join('\n');

async function ownerWorkDir(path) {
  if (!path || typeof process.getuid !== 'function') throw Error(help);
  const root = await realpath(path), st = await stat(root);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077) !== 0)
    throw Error('Use a work directory owned by you with no group or other access.');
  return root;
}

async function readPlan(path, root) {
  const exact = await realpath(isAbsolute(path) ? path : join(root,path));
  if (!exact.startsWith(root + sep)) throw Error('The local film plan must be inside its work directory.');
  const h = await open(exact, constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const s = await h.stat();
    if (!s.isFile() || s.uid !== process.getuid() || s.size < 2 || s.size > 256*1024)
      throw Error('The film plan must be an owner-held JSON file no larger than 256 KiB.');
    const b = Buffer.alloc(256*1024+1), {bytesRead} = await h.read(b,0,b.length,0);
    if (bytesRead !== s.size) throw Error('The film plan changed while reading.');
    return b.subarray(0,bytesRead).toString('utf8');
  } finally { await h.close(); }
}

export async function cmdBlenderFilm(args) {
  const [action,...params] = args;
  if (!action || action === '--help') { console.log(help); return 0; }
  const allowed = {
    start:['--work-dir','--plan'], pause:['--work-dir'],
    resume:['--work-dir','--plan','--checkpoint','--sha256'],
  }[action];
  if (!Array.isArray(allowed) || params.length !== 2*allowed.length) throw Error(help);
  const opts = {};
  for(let i=0;i<params.length;i+=2) {
    const f=params[i],v=params[i+1];
    if(!allowed.includes(f)||!v||Object.hasOwn(opts,f))throw Error(help);
    opts[f]=v;
  }
  const workDir = await ownerWorkDir(opts['--work-dir']);
  if (action === 'pause') { console.log(JSON.stringify(await requestFilmPause(workDir))); return 0; }
  const blender = await verifiedStudioBlender(workDir);
  // Installed Kingmaker resources, not PATH, arbitrary user binaries, or a new Blender listener.
  const ffmpeg = fileURLToPath(new URL('../../bin/ffmpeg', import.meta.url));
  const ffprobe = fileURLToPath(new URL('../../bin/ffprobe', import.meta.url));
  await Promise.all([access(ffmpeg,constants.X_OK),access(ffprobe,constants.X_OK)]);
  const plan = await readPlan(opts['--plan'], workDir);
  const resume = action === 'resume' ? {path:await realpath(opts['--checkpoint']),sha256:opts['--sha256']} : null;
  const result = await produceFilm({plan,workDir,tools:{blender,ffmpeg,ffprobe},resume,
    onProgress:step=>console.error(JSON.stringify(step))});
  if(result.status==='paused') {
    console.log(JSON.stringify({status:'paused',checkpoint:result.checkpoint,
      completedShots:result.record.jobs.length,inFrameResume:false}));
  } else {
    console.log(JSON.stringify({status:'completed',file:result.file,recordPath:result.recordPath,
      deliverable:result.record.deliverable,inFrameResume:false}));
  }
  return 0;
}
