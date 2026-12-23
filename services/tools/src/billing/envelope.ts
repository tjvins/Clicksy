/**
 * Envelope encryption for secrets kept in the Config Durable Object (Razorpay keys): each value is sealed with a fresh
 * AES-256-GCM data key, and that key is sealed with the `CONFIG_MASTER_KEY` Worker secret, so storage alone never
 * reveals a secret and the master key never sits next to the data
 */

export type Sealed = { wrappedKey: string; wrapIv: string; iv: string; data: string };

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function importMasterKey(masterKeyBase64: string): Promise<CryptoKey> {
  const raw = fromBase64(masterKeyBase64);
  if (raw.length !== 32) throw new Error(`CONFIG_MASTER_KEY must be 32 bytes in base64, got ${raw.length} bytes`);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(plaintext: string, masterKeyBase64: string): Promise<Sealed> {
  const master = await importMasterKey(masterKeyBase64);
  const dataKey = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"]);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)));
  const wrappedKey = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: wrapIv }, master, dataKey));
  return { wrappedKey: toBase64(wrappedKey), wrapIv: toBase64(wrapIv), iv: toBase64(iv), data: toBase64(data) };
}

export async function open(sealed: Sealed, masterKeyBase64: string): Promise<string> {
  const master = await importMasterKey(masterKeyBase64);
  const dataKey = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.wrapIv) }, master, fromBase64(sealed.wrappedKey));
  const key = await crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.iv) }, key, fromBase64(sealed.data));
  return new TextDecoder().decode(plain);
}
