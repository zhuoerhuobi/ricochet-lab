import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@ricochet/runtime';
import { ApiError } from './errors.js';

export const AVATAR_LIMIT = 2 * 1024 * 1024;
export const avatarFile = /^[a-f0-9]{64}\.(png|jpg|webp)$/;
export const avatarUrl = (hash: string | null, ext: string | null) => hash && ext ? '/avatars/' + hash + '.' + ext : null;

export class Blobs {
  readonly avatars: string;
  readonly strategies: string;
  constructor(dataDir: string) {
    this.avatars = join(dataDir, 'blobs', 'avatars');
    this.strategies = join(dataDir, 'blobs', 'strategies');
    for (const dir of [this.avatars, this.strategies]) mkdirSync(dir, { recursive: true });
  }
  private save(dir: string, ext: string, data: Buffer | string) {
    const hash = sha256Hex(data);
    const dest = join(dir, hash + '.' + ext);
    if (!existsSync(dest)) {
      const tmp = join(dir, '.upload-' + randomUUID());
      try { writeFileSync(tmp, data, { flag: 'wx' }); renameSync(tmp, dest); }
      finally { rmSync(tmp, { force: true }); }
    }
    return { hash, ext };
  }
  avatar(data: unknown, mime?: string) {
    if (!Buffer.isBuffer(data)) throw new ApiError(415, 'INVALID_IMAGE', 'Expected raw PNG, JPEG or WebP bytes');
    if (data.length > AVATAR_LIMIT) throw new ApiError(413, 'IMAGE_TOO_LARGE', 'Avatar exceeds 2 MiB');
    const ext = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png'
      : data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'jpg'
      : data.subarray(0, 4).equals(Buffer.from('RIFF')) && data.subarray(8, 12).equals(Buffer.from('WEBP')) ? 'webp' : null;
    if (!ext || (mime && mime !== 'application/octet-stream' && mime !== 'image/' + (ext === 'jpg' ? 'jpeg' : ext))) {
      throw new ApiError(415, 'INVALID_IMAGE', 'Image signature must match PNG, JPEG or WebP');
    }
    return this.save(this.avatars, ext, data);
  }
  strategy(source: string) { return this.save(this.strategies, 'mjs', source).hash; }
  source(hash: string) { return readFileSync(join(this.strategies, hash + '.mjs'), 'utf8'); }
}
