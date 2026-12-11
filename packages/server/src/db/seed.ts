import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { sha256Hex } from '@ricochet/runtime';
import { appendVersion, type Catalog } from '../catalog.js';
import { now, one, transaction } from './database.js';

export const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const builtins = [
  ['practice-easy', '简单陪练', 'bots/easy.mjs', 'easy', null],
  ['practice-medium', '中等陪练', 'bots/medium.mjs', 'medium', null],
  ['practice-hard', '困难陪练', 'bots/hard.mjs', 'hard', null],
  ['gpt-astra', 'GPT Astra', 'agents/gpt-astra.mjs', null, 'openai'],
  ['gpt-sol', 'GPT Sol', 'agents/gpt-sol.mjs', null, 'openai'],
  ['gemini-carbon', 'Gemini Carbon', 'agents/gemini-carbon.mjs', null, 'gemini'],
  ['gemini-neon', 'Gemini Neon', 'agents/gemini-neon.mjs', null, 'gemini'],
] as const;

export function seed({ db, blobs }: Catalog) {
  transaction(db, () => {
    db.prepare("INSERT OR IGNORE INTO seasons(id,name,status) VALUES('season-0','季前测试赛','upcoming')").run();
    for (const [id, name, path, difficulty, brand] of builtins) {
      const bytes = readFileSync(join(repoRoot, path)), hash = sha256Hex(bytes), time = now();
      const avatar = brand ? blobs.avatar(readFileSync(join(repoRoot, 'packages/web/public/brand', brand + '.png'))) : null;
      db.prepare(`INSERT OR IGNORE INTO tanks(id,name,is_builtin,builtin_module_path,difficulty,avatar_hash,avatar_ext,created_at,updated_at)
        VALUES(?,?,1,?,?,?,?,?,?)`).run(id, name, path, difficulty, avatar?.hash ?? null, avatar?.ext ?? null, time, time);
      const current = one<{ sha256: string; runtime: string }>(db,
        'SELECT sha256,runtime FROM strategy_versions WHERE id=(SELECT current_version_id FROM tanks WHERE id=?)', id);
      if (!current || (current.runtime === 'module' && current.sha256 !== hash)) appendVersion(db, id, hash, bytes.length, 'module', null);
    }
  });
}
