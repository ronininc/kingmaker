// HOST side only. Selects one already authorized row without modifying the board.
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { rowHash } from './protocol.mjs';

export function requireExactBoardJob(boardPath,g) {
  const path=resolve(boardPath);
  if(realpathSync(path)!==path||!lstatSync(path).isFile())throw Error('BOARD_PATH_NOT_REGULAR');
  const db=new DatabaseSync(path,{readOnly:true});
  let row;
  try {
    row=db.prepare('SELECT id, project, scope, bucket, state FROM jobs WHERE id=?').get(g.jobId);
  } finally { db.close(); }
  if(!row||rowHash(row)!==g.rowSha256)throw Error('APPROVED_BOARD_ROW_CHANGED');
}
