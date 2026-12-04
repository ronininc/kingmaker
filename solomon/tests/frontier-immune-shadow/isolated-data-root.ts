// MUST be imported FIRST. storage/db.ts resolves its file path at module load, so the data-root
// override has to be in place before that module is evaluated (ES imports are hoisted). This shadow
// proof drives the real governed store + the real Kingmaker outbox; it must never touch the
// operator's governance store.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-frontier-immune-shadow-'));
