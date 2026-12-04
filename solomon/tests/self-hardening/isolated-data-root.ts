// storage/db.ts resolves its file path at MODULE LOAD (`const DB_PATH = join(getSqliteDir(), …)`),
// so the data-root override has to be in place before that module is evaluated — setting it in
// the proof's own body is too late, because ES imports are hoisted above it. Importing this
// module FIRST is what guarantees the ordering. The live-path sections of this proof drive the
// real codegen engine and the real Kingmaker outbox, and must not read or write the operator's
// governance store.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-self-hardening-'));
