import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { badRequest } from '../server/http.js';
import { LLM_PROVIDERS } from '../shared/llm.js';
import type { KeyValues } from '../shared/key-file.js';

/**
 * The file that carries a person's integration keys to another account or server, encrypted with a passphrase they choose
 * (scrypt, AES-256-GCM). The version fixes the cost of scrypt: a number read from the file could make the server work for hours.
 */
const TYPE = 'blackbird-integration-keys';
export interface KeyFile { type: typeof TYPE; version: 1; exportedAt: string; salt: string; iv: string; tag: string; data: string }

const derive = (passphrase: string, salt: Buffer): Promise<Buffer> => new Promise((resolve, reject) => {
  scrypt(passphrase.normalize('NFKC'), salt, 32, { N: 65_536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k)));
});

export async function sealKeys(values: KeyValues, passphrase: string): Promise<KeyFile> {
  const salt = randomBytes(16), iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', await derive(passphrase, salt), iv);
  c.setAAD(Buffer.from(`${TYPE}:1`));
  const data = Buffer.concat([c.update(JSON.stringify(values), 'utf8'), c.final()]);
  return { type: TYPE, version: 1, exportedAt: new Date().toISOString(), salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export async function openKeys(file: unknown, passphrase: string): Promise<KeyValues> {
  const f = (typeof file === 'object' && file !== null ? file : {}) as Record<string, unknown>;
  if (f.type !== TYPE) throw badRequest('not_a_key_file', 'This is not a key file of Blackbird Studio.');
  if (f.version !== 1) throw badRequest('key_file_version', 'This key file comes from a newer version of the app.');
  const bytes = (k: string) => Buffer.from(typeof f[k] === 'string' ? f[k] : '', 'base64');
  const salt = bytes('salt'), iv = bytes('iv'), tag = bytes('tag');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw badRequest('key_file_damaged', 'The key file is damaged.');
  const k = await derive(passphrase, salt);
  try {
    const d = createDecipheriv('aes-256-gcm', k, iv);
    d.setAAD(Buffer.from(`${TYPE}:1`));
    d.setAuthTag(tag);
    return clean(JSON.parse(Buffer.concat([d.update(bytes('data')), d.final()]).toString('utf8')));
  } catch {
    throw badRequest('key_file_closed', 'The passphrase is wrong, or the file is damaged.');
  }
}

/** Only the known fields, as texts of a sensible length. Each is checked again when it is saved. */
function clean(v: any): KeyValues {
  const pick = (from: any, names: readonly string[]) => {
    const out = Object.fromEntries(names.flatMap((n) => (typeof from?.[n] === 'string' && from[n].trim() && from[n].length <= 500 ? [[n, from[n].trim()]] : [])));
    return Object.keys(out).length ? out : undefined;
  };
  const elevenlabs = pick(v?.elevenlabs, ['apiUrl', 'key']), github = pick(v?.github, ['repo', 'branch', 'token']), ai = pick(v?.ai, LLM_PROVIDERS.map((p) => p.id));
  return { ...(elevenlabs ? { elevenlabs } : {}), ...(github ? { github } : {}), ...(ai ? { ai } : {}) };
}
