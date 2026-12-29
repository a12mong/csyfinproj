import { afterEach, describe, expect, it, vi } from "vitest";
import { open, seal } from "../../src/lib/secret-box";

const TEXT = JSON.stringify({ token: "made-up-token", secret: "made-up-secret" });

afterEach(() => vi.unstubAllEnvs());

describe("Secrets in the database", () => {
  it("open again, and never look the same twice", () => {
    const [a, b] = [seal(TEXT, "line"), seal(TEXT, "line")];
    expect(a).not.toBe(b);
    expect([open(a, "line"), open(b, "line")]).toEqual([TEXT, TEXT]);
    for (const part of ["made-up", Buffer.from("made-up-token").toString("base64url").slice(0, 12)]) expect(a).not.toContain(part);
  });

  it("stay shut for another server key", () => {
    const sealed = seal(TEXT, "line");
    vi.stubEnv("JWT_SECRET", "another-key-for-unit-tests-000000000");
    expect(open(sealed, "line")).toBeNull();
  });

  it("stay shut under another name, or when something was changed", () => {
    const sealed = seal(TEXT, "line");
    expect(open(sealed, "mail")).toBeNull();
    const bytes = Buffer.from(sealed.slice(3), "base64url");
    for (const at of [0, 15, bytes.length - 1]) {
      const other = Buffer.from(bytes);
      other[at]! ^= 1;
      expect(open(`v1.${other.toString("base64url")}`, "line")).toBeNull();
    }
    for (const junk of ["", "v1.", "v1.AAAA", TEXT, sealed.slice(0, -8)]) expect(open(junk, "line")).toBeNull();
  });

  it("have room for the longest token in system_settings", () => {
    const longest = JSON.stringify({ token: "x".repeat(280), secret: "x".repeat(32) });
    expect(seal(longest, "line_credentials").length).toBeLessThanOrEqual(500);
  });
});
