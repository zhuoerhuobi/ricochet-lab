import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA } from './paths.mjs';
import { InputError } from './tanks.mjs';

const keyFile = join(DATA, '.owner-key');

async function signingKey() {
  try { return await readFile(keyFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(DATA, { recursive: true });
  const draft = keyFile + '-' + randomUUID(), key = randomBytes(32);
  try {
    await writeFile(draft, key, { mode: 0o600, flag: 'wx' });
    await link(draft, keyFile);
    return key;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return readFile(keyFile);
  } finally { await rm(draft, { force: true }); }
}

export async function ownerSigner() {
  const key = await signingKey();
  return (resource, id) => createHmac('sha256', key).update(resource + '/' + id).digest('base64url');
}

export async function requireOwner(request, resource, id) {
  const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
  if (token) {
    const expected = (await ownerSigner())(resource, id);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(token))) return;
  }
  throw new InputError('需要创建者的操作凭证', 403);
}
