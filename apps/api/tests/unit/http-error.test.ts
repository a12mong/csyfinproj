import { describe, expect, it, vi } from "vitest";
import type { Response } from "express";
import { fromDatabaseText, httpError, parsePaging, sendError } from "../../src/lib/http-error";
import { esc } from "../../src/lib/html";
import { applyResponsePolicy } from "../../src/middleware/response-policy";

function answer(err: unknown) {
  const res = { status: 0, body: undefined as unknown };
  sendError(
    { status: (s: number) => ((res.status = s), { json: (b: unknown) => (res.body = b) }) } as unknown as Response,
    err
  );
  return [res.status, (res.body as { error: string }).error];
}
const prismaError = (code: string, target?: unknown) =>
  Object.assign(new Error("Invalid `prisma.x.create()` invocation"), { code, meta: { target } });

describe("sendError", () => {
  it("passes on errors meant for the user", () => {
    expect(answer(httpError(409, "รถคันนี้ถูกขายไปแล้ว"))).toEqual([409, "รถคันนี้ถูกขายไปแล้ว"]);
  });

  it("names what is duplicated", () => {
    expect(answer(prismaError("P2002", "motorcycles_chassis_number_key"))).toEqual([409, "ข้อมูลซ้ำ: เลขตัวถัง"]);
    expect(answer(prismaError("P2002", ["email"]))).toEqual([409, "ข้อมูลซ้ำ: อีเมล"]);
    expect(answer(prismaError("P2002", "roles_name_key"))).toEqual([409, "ข้อมูลซ้ำ: ชื่อบทบาท"]);
    expect(answer(prismaError("P2002", "something_else"))).toEqual([409, "ข้อมูลซ้ำ"]);
  });

  it("answers 400 for values the database refuses", () => {
    for (const code of ["P2000", "P2020"]) expect(answer(prismaError(code))[0]).toBe(400);
    expect(answer(Object.assign(new Error("x"), { name: "PrismaClientValidationError" }))[0]).toBe(400);
  });

  it("tells what to do about the known database errors, and logs their code", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const raw = (text: string) => Object.assign(new Error(`Raw query failed. ${text}`), { code: "P2010" });
    const busy = [409, "มีผู้อื่นทำรายการเดียวกันอยู่ กรุณาลองใหม่อีกครั้ง"];
    expect(answer(prismaError("P2034"))).toEqual(busy);
    expect(answer(raw("Code: `1213`. Message: `Deadlock found when trying to get lock`"))).toEqual(busy);
    expect(answer(prismaError("P2028"))).toEqual([503, "ระบบกำลังทำงานหนัก กรุณาลองใหม่"]);
    expect(answer(prismaError("P2025"))).toEqual([404, "ไม่พบข้อมูล"]);
    expect(answer(prismaError("P2003"))).toEqual([409, "ข้อมูลนี้ถูกอ้างถึงอยู่ หรืออ้างถึงข้อมูลที่ไม่มีแล้ว"]);
    expect(answer(prismaError("P2000"))[0]).toBe(400);
    expect(warn).toHaveBeenCalledTimes(6);
    expect(warn.mock.calls[0]![0]).toContain("P2034");
    warn.mockRestore();

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(answer(raw("Code: `1064`. Message: `You have an error in your SQL syntax`"))[0]).toBe(500);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("hides everything else", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(answer(new TypeError("cannot read x of undefined"))).toEqual([500, "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่"]);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("fromDatabaseText", () => {
  it("recognises database text and leaves other text alone", () => {
    const unique = "\nInvalid `prisma.motorcycle.create()` invocation:\n\n\nUnique constraint failed on the constraint: `motorcycles_engine_number_key`";
    expect(fromDatabaseText(unique)).toEqual({ status: 409, message: "ข้อมูลซ้ำ: เลขเครื่องยนต์" });
    expect(fromDatabaseText("The provided value for the column is too long for the column's type. Column: name")?.status).toBe(400);
    expect(fromDatabaseText("Invalid `prisma.sale.findMany()` invocation: server has gone away")?.status).toBe(500);
    expect(fromDatabaseText("LINE API token is not configured")).toBeNull();
  });
});

describe("parsePaging", () => {
  it("fills in defaults and refuses values out of range", () => {
    expect(parsePaging({})).toEqual({ page: 1, limit: 20, skip: 0 });
    expect(parsePaging({ page: "3", limit: "50" })).toEqual({ page: 3, limit: 50, skip: 100 });
    for (const bad of [{ page: "-1" }, { page: "0" }, { page: "x" }, { page: "1.5" }, { limit: "0" }, { limit: "101" }]) {
      expect(() => parsePaging(bad)).toThrow("หน้าหรือจำนวนต่อหน้าไม่ถูกต้อง");
    }
  });
});

describe("esc", () => {
  it("makes text safe inside HTML", () => {
    expect(esc(`<img src="x" onerror='a()'> & co`)).toBe("&lt;img src=&quot;x&quot; onerror=&#39;a()&#39;&gt; &amp; co");
    expect(esc(null)).toBe("");
    expect(esc(0)).toBe("0");
  });
});

describe("applyResponsePolicy", () => {
  const body = {
    data: [{ id: "1", costPrice: "10", sellingPrice: "20", customer: { idCardNumber: "1234567890123", lineLinkCode: "ABC" } }],
  };

  it("removes and masks at any depth", () => {
    expect(applyResponsePolicy(body, { maskPii: true, hideCost: true })).toEqual({
      data: [{ id: "1", sellingPrice: "20", customer: { idCardNumber: "12********123" } }],
    });
  });

  it("never sends the LINE link code, and leaves the rest to users with the rights", () => {
    expect(applyResponsePolicy(body, { maskPii: false, hideCost: false })).toEqual({
      data: [{ id: "1", costPrice: "10", sellingPrice: "20", customer: { idCardNumber: "1234567890123" } }],
    });
  });
});
