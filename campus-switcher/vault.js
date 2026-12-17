const encode = new TextEncoder();
const decode = new TextDecoder();
const ITERATIONS = 600000;

let cachedMaterial = null;
let cachedKeyPromise = null;

const bytesToBase64 = bytes => {
  if (bytes.length <= 8192) return btoa(String.fromCharCode(...bytes));
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
};

const base64ToBytes = value => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const random = length => bytesToBase64(crypto.getRandomValues(new Uint8Array(length)));

async function derive(passphrase, salt) {
  const secret = await crypto.subtle.importKey('raw', encode.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {name: 'PBKDF2', salt: base64ToBytes(salt), iterations: ITERATIONS, hash: 'SHA-256'},
    secret, 256,
  );
  return bytesToBase64(new Uint8Array(bits));
}

function aesKey(material) {
  if (cachedMaterial === material && cachedKeyPromise) {
    return cachedKeyPromise;
  }
  const promise = crypto.subtle
    .importKey('raw', base64ToBytes(material), 'AES-GCM', false, ['encrypt', 'decrypt'])
    .catch(error => {
      if (cachedKeyPromise === promise) {
        cachedMaterial = null;
        cachedKeyPromise = null;
      }
      throw error;
    });
  cachedMaterial = material;
  cachedKeyPromise = promise;
  return promise;
}

export function clearKeyCache() {
  cachedMaterial = null;
  cachedKeyPromise = null;
}

export async function openVault(vault, material) {
  const key = await aesKey(material);
  const plain = await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv: base64ToBytes(vault.iv)}, key, base64ToBytes(vault.payload),
  );
  return JSON.parse(decode.decode(plain));
}

export async function sealVault(salt, material, accounts) {
  const iv = random(12);
  const key = await aesKey(material);
  const plain = encode.encode(JSON.stringify(accounts));
  const encrypted = await crypto.subtle.encrypt({name: 'AES-GCM', iv: base64ToBytes(iv)}, key, plain);
  return {version: 1, salt, iv, payload: bytesToBase64(new Uint8Array(encrypted))};
}

export async function unlockVault(passphrase, existingVault) {
  const salt = existingVault?.salt ?? random(16);
  const material = await derive(passphrase, salt);
  if (!existingVault) {
    return {vault: await sealVault(salt, material, []), material, accounts: []};
  }
  let accounts;
  try {
    accounts = await openVault(existingVault, material);
  } catch {
    clearKeyCache();
    throw new Error('解锁口令错误，或本地保险库已损坏。');
  }
  return {vault: existingVault, material, accounts};
}
