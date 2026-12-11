import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { issueCliKey, revokeCliKey } from '../cli-keys.js';
import { openDatabase, transaction } from '../db/database.js';
import { repoRoot } from '../db/seed.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  'data-dir': { type: 'string' }, 'player-id': { type: 'string' }, tank: { type: 'string', multiple: true }, label: { type: 'string' },
} });
const [action, file] = positionals;
if (!file || positionals.length !== 2 || (action !== 'issue' && action !== 'revoke')) {
  throw new Error('Usage: issue-cli-key <issue|revoke> <key-file> [--data-dir DIR] [--label NAME] [--player-id ID] [--tank ID ...]');
}
const db = openDatabase(resolve(values['data-dir'] ?? process.env.ARENA_DATA_DIR ?? join(repoRoot, 'arena-data')));
try {
  if (action === 'issue') {
    mkdirSync(dirname(resolve(file)), { recursive: true, mode: 0o700 });
    transaction(db, () => {
      const key = issueCliKey(db, { label: values.label ?? 'CLI', playerId: values['player-id'], allowedTankIds: values.tank });
      writeFileSync(file, key + '\n', { flag: 'wx', mode: 0o600 });
    });
    console.log('Issued key file', file);
  } else if (!revokeCliKey(db, readFileSync(file, 'utf8').trim())) {
    throw new Error('No active key matches this file');
  } else console.log('Revoked key file', file);
} finally { db.close(); }
