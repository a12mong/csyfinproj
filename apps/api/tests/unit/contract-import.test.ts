import { describe, expect, it } from "vitest";
import { buildTemplate } from "../../src/modules/contract-import/template";
import { parseWorkbook } from "../../src/modules/contract-import/parse";
import { splitInterest } from "../../src/modules/contract-import/plan";
import { parseDate, parseMoney } from "../../src/modules/contract-import/values";

describe("Contract import: reading the workbook", () => {
  it("reads dates and money the way people type them", () => {
    const iso = (v: unknown) => {
      const p = parseDate(v);
      return p.ok ? p.value?.toISOString().slice(0, 10) ?? null : p.message;
    };
    for (const typed of ["5/3/2568", "5/3/68", "05-03-2025", "5 มี.ค. 68", "5 มีนาคม 2568", "๕/๓/๒๕๖๘", new Date(Date.UTC(1968, 2, 5)), new Date(Date.UTC(2568, 2, 5)), 45721, "45721"]) {
      expect(iso(typed)).toBe("2025-03-05");
    }
    expect(iso("")).toBeNull();
    expect(iso("31/2/2568")).toContain("ไม่มีวันที่");
    expect(iso("มีนา")).toContain("อ่านวันที่");
    expect(parseMoney("1,820.00 บาท")).toEqual({ ok: true, value: 182000 });
    expect(parseMoney("12.345").ok).toBe(false);
    const parts = splitInterest([182000, 182000, 100000], 100001);
    expect(parts.reduce((s, p) => s + p.interest, 0)).toBe(100001);
  });

  it("treats an unfilled template as empty and never reads the example sheet", async () => {
    await expect(parseWorkbook(await buildTemplate())).rejects.toThrow("ยังไม่มีข้อมูล");
  });
});
