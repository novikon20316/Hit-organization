// src/services/serverSecret.ts
//
// Server-only HMAC keys, same scheme as evaluationSignature.ts's signing key:
// an env var wins if set (so the key can live in Secret Manager); otherwise a
// random 32-byte key is generated once and kept in systemSecrets/{name}, a
// collection no firestore.rules match exposes to clients. Cached per process.

import crypto from 'crypto';
import { db } from '../config/firebase.js';

const cache = new Map<string, Buffer>();

export async function getServerSecret(name: string, envVar: string): Promise<Buffer> {
  const cached = cache.get(name);
  if (cached) return cached;
  const fromEnv = process.env[envVar];
  if (fromEnv) {
    const key = Buffer.from(fromEnv, 'utf8');
    cache.set(name, key);
    return key;
  }
  const ref = db.collection('systemSecrets').doc(name);
  // Transaction so two instances racing on first use agree on one key.
  const hex = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.data()?.key;
    if (typeof existing === 'string' && existing.length >= 64) return existing;
    const generated = crypto.randomBytes(32).toString('hex');
    tx.set(ref, { key: generated, createdAt: new Date().toISOString() });
    return generated;
  });
  const key = Buffer.from(hex, 'hex');
  cache.set(name, key);
  return key;
}

export async function serverHmac(name: string, envVar: string, value: string): Promise<string> {
  return crypto.createHmac('sha256', await getServerSecret(name, envVar)).update(value).digest('hex');
}
