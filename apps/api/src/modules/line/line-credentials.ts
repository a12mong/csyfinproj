import { readSecret, removeSecret, saveSecret } from "../settings/index.js";

/**
 * Where the Channel Access Token and the Channel Secret in use come from. They
 * belong to one LINE channel, so they are saved, used and taken back together.
 *
 * - shop: typed in on the LINE settings page
 * - deploy: the shop has typed in nothing, so the server's environment counts
 * - none: neither has any
 * - unreadable: the shop's were saved, but can't be opened (lib/secret-box.ts). The
 *   deploy's do not step in: they may belong to another LINE account
 */
export type LineSource = "shop" | "deploy" | "none" | "unreadable";

export interface LineCredentials {
  source: LineSource;
  /** When the shop saved its own */
  savedAt: Date | null;
  token: string | null;
  secret: string | null;
}

const KEY = "line_credentials";

export function deployCredentials(): Pick<LineCredentials, "token" | "secret"> {
  return {
    token: process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || null,
    secret: process.env.LINE_CHANNEL_SECRET?.trim() || null,
  };
}

/** Looked up for every use, so that a change counts from the next message on */
export async function lineCredentials(): Promise<LineCredentials> {
  // The demo loader replays months of business: nobody may hear of it
  if (process.env.NODE_ENV === "demo") return { source: "none", savedAt: null, token: null, secret: null };

  const saved = await readSecret(KEY);
  if (!saved) {
    const deploy = deployCredentials();
    return { source: deploy.token || deploy.secret ? "deploy" : "none", savedAt: null, ...deploy };
  }
  if (saved.text === null) return { source: "unreadable", savedAt: saved.savedAt, token: null, secret: null };
  const { token, secret } = JSON.parse(saved.text) as { token: string; secret: string };
  return { source: "shop", savedAt: saved.savedAt, token, secret };
}

export const saveLineCredentials = (token: string, secret: string) => saveSecret(KEY, JSON.stringify({ token, secret }));

/** Back to those of the deploy */
export const forgetLineCredentials = () => removeSecret(KEY);
