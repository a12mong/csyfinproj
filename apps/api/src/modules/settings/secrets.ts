import { httpError } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { open, seal } from "../../lib/secret-box.js";

/**
 * Settings that nobody may read again once they are saved. They are not in
 * SETTING_KEYS, so GET and PUT /settings know nothing of them, and the database
 * holds them sealed.
 */
export type SecretKey = "line_credentials";

/** What fits into system_settings.value */
const MAX_SEALED = 500;

export interface SavedSecret {
  /** Null when it can't be opened any more: the server's JWT_SECRET is another one now */
  text: string | null;
  savedAt: Date;
}

export async function readSecret(key: SecretKey): Promise<SavedSecret | null> {
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  if (!row) return null;
  const text = open(row.value, key);
  if (text === null) console.error(`[Settings] ${key} can't be opened. Was JWT_SECRET changed? It has to be entered again`);
  return { text, savedAt: row.updatedAt };
}

export async function saveSecret(key: SecretKey, text: string): Promise<void> {
  const value = seal(text, key);
  if (value.length > MAX_SEALED) throw httpError(400, "ค่าที่ใส่ยาวเกินไป");
  await prisma.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function removeSecret(key: SecretKey): Promise<void> {
  await prisma.systemSetting.deleteMany({ where: { key } });
}
