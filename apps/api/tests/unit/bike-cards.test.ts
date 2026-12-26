import { describe, expect, it } from "vitest";
import { nearCard, type Card } from "../../src/modules/bike-cards/match";

const card = (modelVersion: string): Card => ({ id: modelVersion, modelVersion, brand: "Yamaha", model: "TESTER 125" });
const cards = [card("XY1200"), card("XY1300"), card("ZS5500")];

describe("the item card a photo may have been misread from", () => {
  it("differs by one character that looks alike", () => {
    expect(nearCard(cards, "XYI200")?.id).toBe("XY1200");
    expect(nearCard(cards, "XY12O0")?.id).toBe("XY1200");
    expect(nearCard(cards, "Z55500")?.id).toBe("ZS5500");
  });

  it("is not another model whose SKU differs by a digit", () => {
    expect(nearCard(cards, "XY1400")).toBeNull();
    expect(nearCard(cards, "XYI2O0")).toBeNull();
    expect(nearCard(cards, "XY120")).toBeNull();
    expect(nearCard(cards, null)).toBeNull();
  });

  it("is never picked from two that fit", () => {
    expect(nearCard([card("XY1200"), card("XYL200")], "XYI200")).toBeNull();
  });
});
