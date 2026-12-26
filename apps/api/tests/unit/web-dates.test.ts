import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { daysOf, readDate, shiftDay, shiftMonth, tidyDate } from "../../../web/src/lib/calendar";
import { formatDate, formatDateTime, formatMonth } from "../../../web/src/lib/format";
import { formatThaiDate, formatThaiMonth } from "../../src/lib/dates";

const WEB = join(__dirname, "../../../web/src");

/** What stands in the field after typing these keys one by one */
const typed = (keys: string) => [...keys].reduce((text, key) => tidyDate(text + key), "");

describe("Dates in the web app", () => {
  it("shows them as the papers do", () => {
    for (const moment of ["2026-01-05", "2026-12-31T16:59:59.000Z", "2026-12-31T17:00:00.000Z"]) {
      expect(formatDate(moment)).toBe(formatThaiDate(moment));
    }
    expect(formatDate("2026-12-31T17:00:00.000Z")).toBe("01/01/2027");
    expect(formatDateTime("2026-12-31T17:05:09.000Z")).toBe("01/01/2027 00:05");
    expect(formatDateTime("2026-12-31T17:05:09.000Z", { seconds: true })).toBe("01/01/2027 00:05:09");
    expect(formatMonth("2026-12")).toBe(formatThaiMonth("2026-12-01"));
    expect([formatDate(null), formatDateTime(undefined)]).toEqual(["—", "—"]);
  });

  it("puts in the slashes a phone's number pad does not have, and leaves typed ones", () => {
    expect(typed("26122026")).toBe("26/12/2026");
    expect(typed("26/12/2026")).toBe("26/12/2026");
    expect(typed("5/3/2026")).toBe("5/3/2026");
    expect(typed("5.3.2569")).toBe("5/3/2569");
    expect(typed("๒๖๑๒๒๕๖๙")).toBe("26/12/2569");
    expect(typed("261220269")).toBe("26/12/2026");
    expect(tidyDate("2026-12-26")).toBe("26/12/2026");
    // Taking the last figure away must not bring the slash back
    expect([tidyDate("26/"), tidyDate("26"), tidyDate("/")]).toEqual(["26/", "26", ""]);
    // A figure taken out of the middle leaves the rest where it is
    expect(tidyDate("2/12/2026")).toBe("2/12/2026");
  });

  it("reads CE and Buddhist years, and no date that does not exist", () => {
    expect(readDate("26/12/2026")).toBe("2026-12-26");
    expect(readDate("26/12/2569")).toBe("2026-12-26");
    expect(readDate("29/2/2567")).toBe("2024-02-29");
    // Two figures may be the beginning of a year, until the field is left
    expect([readDate("5/3/26"), readDate("5/3/26", true), readDate("5/3/69", true)]).toEqual([null, "2026-03-05", "2026-03-05"]);
    for (const bad of ["", "26/12", "26/12/202", "30/02/2026", "29/2/2026", "12/26/2026", "26/12/0026", "26/12/2300"]) {
      expect([bad, readDate(bad, true)]).toEqual([bad, null]);
    }
  });

  it("lays out a month from Sunday", () => {
    const { before, days } = daysOf("2026-12");
    expect([before, days.length, days[0], days.at(-1)]).toEqual([2, 31, "2026-12-01", "2026-12-31"]);
    expect(daysOf("2024-02").days.at(-1)).toBe("2024-02-29");
    expect([shiftDay("2026-12-31", 1), shiftMonth("2026-01", -1), shiftMonth("2026-12", 1)]).toEqual(["2027-01-01", "2025-12", "2027-01"]);
  });

  it("has no native date input and no date written past the helpers", () => {
    const files = readdirSync(WEB, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
    const wrong = files.filter((name) =>
      /type[=:]\s*["'](date|month|week|datetime-local)["']|toLocaleDateString|dateStyle|\+ 543/.test(readFileSync(join(WEB, name), "utf8"))
    );
    expect(wrong).toEqual([]);
  });
});
