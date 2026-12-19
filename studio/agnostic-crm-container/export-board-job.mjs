// HOST side only. No changes to original board, job ownership or receipts.
import { requireExactBoardJob } from './read-board-job.mjs';
import { checkedGrant, loadJSON, tenantAuthority, stdinJSON } from './protocol.mjs';
try {
  const [, , boardPath, authorityPath]=process.argv;
  if(!boardPath||!authorityPath)throw Error('BOARD_AND_AUTHORITY_REQUIRED');
  const auth=tenantAuthority(loadJSON(authorityPath)), packet=await stdinJSON();
  const g=checkedGrant(packet,auth);
  requireExactBoardJob(boardPath,g);
  // Only the signed job envelope crosses the container boundary.
  process.stdout.write(JSON.stringify(packet)+'\n');
} catch {
  console.error('Board intake refused or unavailable.');
  process.exitCode=1;
}
