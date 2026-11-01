import type { Customer } from './checkout';

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function aesKey(keyB64: string | undefined, usage: KeyUsage): Promise<CryptoKey> {
  const raw = keyB64 ? fromB64(keyB64) : new Uint8Array(0);
  if (raw.byteLength !== 32) throw new Error('CUSTOMER_DATA_KEY must be 32 bytes, base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage]);
}

/** Encrypts customer details. The order id is bound in as associated data. */
export async function sealCustomer(customer: Customer, orderId: string, keyB64: string | undefined): Promise<string> {
  const key = await aesKey(keyB64, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(orderId) },
    key,
    enc.encode(JSON.stringify(customer)),
  );
  return `v1.${toB64(iv)}.${toB64(new Uint8Array(data))}`;
}

export async function openCustomer(sealed: string, orderId: string, keyB64: string | undefined): Promise<Customer> {
  const [version, iv, data] = sealed.split('.');
  if (version !== 'v1' || !iv || !data) throw new Error('unknown_cipher_format');
  const key = await aesKey(keyB64, 'decrypt');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(iv), additionalData: enc.encode(orderId) },
    key,
    fromB64(data),
  );
  return JSON.parse(dec.decode(plain)) as Customer;
}

export async function hmacHex(secret: string | undefined, value: string): Promise<string> {
  if (!secret || secret.length < 16) throw new Error('PHONE_HASH_SECRET is missing or too short');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(value)));
}

export async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(value)));
}
