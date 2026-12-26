/**
 * Loading demo data deletes what is there. It may only ever happen on the dev
 * instance or on a developer's own machine, so every sign must point there.
 */

const LOCAL = new Set(["localhost", "127.0.0.1"]);

function hostOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    return "";
  }
}

/** dev.example.com or shop-dev.example.com, but not devices.example.com */
const isDevHost = (host: string) => LOCAL.has(host) || /(^|[.-])dev([.-]|$)/.test(host);

/** Why this environment must not be touched, or null when it is a dev one. */
export function refusal(env: NodeJS.ProcessEnv): string | null {
  if (env["DEMO_DATA_TARGET"] !== "dev") return "DEMO_DATA_TARGET is not dev";

  const sites = (env["CORS_ORIGIN"] ?? "").split(",").map((s) => hostOf(s.trim()));
  if (sites.length === 0 || !sites.every(isDevHost)) return "CORS_ORIGIN is not the address of a dev site";

  // The database container of the same compose project, or this machine; never a shared server
  const database = hostOf(env["DATABASE_URL"] ?? "");
  if (database !== "db" && !LOCAL.has(database)) return "DATABASE_URL is not the database of this instance";
  return null;
}
