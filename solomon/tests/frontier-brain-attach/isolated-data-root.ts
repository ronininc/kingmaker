// MUST be imported FIRST. storage/db.ts resolves its file path at module load, so the data-root
// override has to be in place before that module is evaluated (ES imports are hoisted).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-frontier-brain-attach-'));
