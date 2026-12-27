import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, postForm } from "../../../web/src/lib/api";

const WEB = join(__dirname, "../../../web/src");

const answer = (status: number, body: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));
const errorOf = (request: Promise<unknown>) => request.then(() => null, (err: unknown) => err as ApiError);

describe("Requests of the web app", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("say in Thai that the system didn't answer, while the API starts again", async () => {
    answer(502, "<html>Bad gateway</html>");
    const reading = await errorOf(apiFetch("/sales"));
    expect(reading).toBeInstanceOf(ApiError);
    expect(reading).toMatchObject({ status: 502, message: "ติดต่อระบบไม่ได้ กรุณารอสักครู่แล้วลองใหม่" });
  });

  it("warn that something may have been saved when the answer to it is lost", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const saving = [apiFetch("/sales", { method: "POST", body: "{}" }), postForm("/payments", new FormData())];
    for (const err of await Promise.all(saving.map(errorOf))) {
      expect(err).toMatchObject({ status: 0 });
      expect(err?.message).toContain("ตรวจก่อนว่ารายการนี้บันทึกไปแล้วหรือยัง");
    }
  });

  it("keep what the API says, and a request the page called off stays that", async () => {
    answer(409, JSON.stringify({ error: "รายการนี้อนุมัติไปแล้ว" }));
    expect(await errorOf(apiFetch("/payments/1"))).toMatchObject({ status: 409, message: "รายการนี้อนุมัติไปแล้ว" });

    const abort = new AbortController();
    abort.abort();
    const calledOff = new DOMException("aborted", "AbortError");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(calledOff)));
    expect(await errorOf(apiFetch("/sales", { signal: abort.signal }))).toBe(calledOff);
  });

  it("send JSON as JSON, and leave the type of a form with a file to the browser", async () => {
    answer(200, "{}");
    await apiFetch("/sales");
    await postForm("/payments", new FormData());
    const [json, form] = vi.mocked(fetch).mock.calls.map(([, init]) => init);
    expect(json).toMatchObject({ credentials: "include", headers: { "Content-Type": "application/json" } });
    expect(form).toMatchObject({ credentials: "include", method: "POST" });
    expect(form?.headers).toBeUndefined();
  });

  it("all go through lib/api.ts, which knows when the session has ended", () => {
    const files = readdirSync(WEB, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
    const own = files.filter((name) => /(?<![\w.])fetch\(/.test(readFileSync(join(WEB, name), "utf8")));
    expect(own.sort()).toEqual(
      [
        // Asks the web server itself which environment this is
        join("components", "DashboardLayout.tsx"),
        join("lib", "api.ts"),
        // Goes to postForm together with the receiving screens
        join("lib", "bikeReceiving.ts"),
      ].sort()
    );
  });
});
