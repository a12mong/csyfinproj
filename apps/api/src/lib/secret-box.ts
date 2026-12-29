import crypto from "crypto";

// Secrets that people type into the system, such as LINE's, are kept in the
// database under AES-256-GCM. The key is made from the server's JWT_SECRET, so
// there is nothing more to set up on the server, and a copy of the database alone
// opens nothing. With another JWT_SECRET what was saved before can't be opened
// any more: open() says so with null, and the secret has to be typed in again.

const VERSION = "v1.";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function key(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not set");
  return Buffer.from(crypto.hkdfSync("sha256", secret, "", "csyfinproj: secrets in system_settings", 32));
}

/** `name` is what the secret is for. It opens under the same name only */
export function seal(text: string, name: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(name));
  const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return VERSION + Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** Null when it can't be opened: another key, another name, or changed on the way */
export function open(sealed: string, name: string): string | null {
  if (!sealed.startsWith(VERSION)) return null;
  const bytes = Buffer.from(sealed.slice(VERSION.length), "base64url");
  if (bytes.length < IV_BYTES + TAG_BYTES) return null;
  const tag = bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const decipher = crypto
    .createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
    .setAAD(Buffer.from(name))
    .setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
