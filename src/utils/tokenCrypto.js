const crypto = require('crypto');

// Encrypts Twitch access/refresh tokens before they are stored in the database.
// AES-256-GCM with a random IV per value, key derived from ENCRYPTION_SECRET.
// Stored format: enc:v1:<iv>:<auth tag>:<ciphertext> (base64url).
// Values that don't start with the prefix are treated as legacy plaintext, so
// existing rows keep working until they are re-encrypted.

const PREFIX = 'enc:v1:';
let cachedKey; // undefined = not looked up yet, null = unavailable
let warnedNoKey = false;
let warnedBadDecrypt = false;

function getKey() {
  if (cachedKey !== undefined) return cachedKey;
  const secret = process.env.ENCRYPTION_SECRET;
  if (!secret) {
    cachedKey = null;
    return null;
  }
  cachedKey = Buffer.from(
    crypto.hkdfSync('sha256', secret, Buffer.alloc(0), 'twitch-giveaway-token-v1', 32)
  );
  return cachedKey;
}

function encryptionAvailable() {
  const available = !!getKey();
  if (!available && !warnedNoKey) {
    warnedNoKey = true;
    console.warn('⚠️ ENCRYPTION_SECRET is not set - Twitch tokens will be stored WITHOUT encryption.');
  }
  return available;
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function encryptToken(plain) {
  if (!plain || isEncrypted(plain)) return plain;
  if (!encryptionAvailable()) return plain; // never break login because a secret is missing
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + [iv, tag, ct].map(b => b.toString('base64url')).join(':');
}

// Returns the plaintext token, or null if an encrypted value can't be decrypted.
function decryptToken(value) {
  if (!value) return null;
  if (!isEncrypted(value)) return value; // legacy plaintext row
  const key = getKey();
  if (!key) {
    if (!warnedBadDecrypt) {
      warnedBadDecrypt = true;
      console.error('❌ Stored tokens are encrypted but ENCRYPTION_SECRET is not set.');
    }
    return null;
  }
  try {
    const [iv, tag, ct] = value.slice(PREFIX.length).split(':').map(p => Buffer.from(p, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch (err) {
    if (!warnedBadDecrypt) {
      warnedBadDecrypt = true;
      console.error('❌ Could not decrypt a stored token (wrong ENCRYPTION_SECRET?).');
    }
    return null;
  }
}

module.exports = { encryptToken, decryptToken, isEncrypted, encryptionAvailable, PREFIX };
