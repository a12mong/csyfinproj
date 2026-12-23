import { describe, it, expect } from "vitest";
import { discountedUnitCost, documentTotals, gregorianDate } from "../../src/modules/grn/document-math";
import { mergeReadings, parseDocumentText, withoutThaiFields } from "../../src/modules/grn/document-parser";

// Quantities, prices and amounts follow a real parts invoice; every number that
// identifies someone or something is made up.
const PARTS: Array<[part: string, name: string, qty: number, price: number, discount: number | "**", amount: string]> = [
  ["90000-00001", "น๊อต", 4, 45.79, 35, "119.04"],
  ["T01-H0001-00", "ฝาครอบแบตเตอรี่", 1, 149.53, 35, "97.19"],
  ["T01-F0002-00", "ฝาครอบด้านหน้า", 1, 142.99, 35, "92.94"],
  ["T01-H0003-01", "ชุดไฟเลี้ยว(CLEAR)", 1, 439.25, 35, "285.51"],
  ["90000-00004", "แคลมป์", 1, 32.71, 35, "21.26"],
  ["90000-00005", "สกรู", 10, 10.28, 35, "66.80"],
  ["90000-00006", "น๊อตสปริง", 10, 7.7, "**", "77.00"],
  ["T01-F0007-10", "โลโก้", 2, 198.13, 35, "257.56"],
  ["T02-E0008-10", "ฝาปิด ฝาครอบ", 1, 30.84, 35, "20.05"],
  ["90000-000J9", "โอริง", 1, 6.54, 35, "4.25"],
];

const partsText = `
บริษัท ไทยยามาฮ่ามอเตอร์ จำกัด สาขาที่ 00099
เลขประจำตัวผู้เสียภาษีอากร 1111111111111 เลขที่ NO. 123456789
รหัส CODE 9999999 PICKING SLIP NO. 7654321 วันที่ DATE 10/07/2026
ผู้ซื้อ BUYER ผู้ส่งของ FAST CARRIER(THAILAND)
เลขประจำตัวผู้เสียภาษีอากร 2222222222222
วันครบกำหนดชำระเงิน 10/08/26
NET30
PART No. PART NAME QTY UNIT PRICE AMOUNT
-----No : 5555555 DATE : 09/07/2026
${PARTS.map(([p, n, q, u, d, a]) => `${p} ${n} ${q} ${u.toFixed(2)} ${d} ${a}`).join("\n")}
รวมเงิน Total Amount 1,041.60
ภาษีมูลค่าเพิ่ม VAT. 7.00 % 72.91
รวมทั้งสิ้น Grand Total 1,114.51
`;

const bikeText = `
รถจักรยานยนต์ยามาฮ่า ใบกำกับภาษี
บริษัท ไทยยามาฮ่ามอเตอร์ จำกัด สำนักงานใหญ่ เลขที่
วันที่ No. 7654321
06 กรกฎาคม 2569
เลขประจำตัวผู้เสียภาษี 1111111111111
ผู้ซื้อ ร้านทดสอบ ผู้สั่ง : 9999999 สำนักงานใหญ่
เลขประจำตัวผู้เสียภาษีอากร 2222222222222 07 กรกฎาคม 2569
Seq. Model Version Code Color Frame No. / Engine No. Unit Amount
1 TEST155 : Electric/Disc/CW T1V900 010C น้ำเงิน TESTFRAME00000001/T3S6E-0000001 1 84,100.00
รวมเงิน Total Amount 84,100.00
ภาษีมูลค่าเพิ่ม VAT. 7.00 % 5,887.00
รวมเงินทั้งสิ้น Grand Total 89,987.00
เลขที่ใบสั่งซื้อ T10507
วันที่สั่ง 06 กรกฎาคม 2569
`;

describe("Supplier document maths", () => {
  it("rounds the discounted unit price before multiplying, like the supplier", () => {
    for (const [, , qty, price, discount, amount] of PARTS) {
      const unit = discountedUnitCost(price, discount === "**" ? 0 : discount);
      expect((unit * qty).toFixed(2)).toBe(amount);
    }
  });

  it("reproduces the totals of both documents", () => {
    const items = PARTS.map(([, , quantity, price, d]) => ({
      quantity,
      unitCost: discountedUnitCost(price, d === "**" ? 0 : d),
    }));
    expect(documentTotals(items, 7)).toEqual({ subtotal: 1041.6, vatAmount: 72.91, grandTotal: 1114.51 });
    expect(documentTotals([{ quantity: 1, unitCost: 84100 }], 7)).toEqual({
      subtotal: 84100,
      vatAmount: 5887,
      grandTotal: 89987,
    });
  });

  it("converts Buddhist years", () => {
    expect(gregorianDate("2569-07-06")).toBe("2026-07-06");
    expect(gregorianDate("2026-07-06")).toBe("2026-07-06");
  });
});

describe("Supplier document parser", () => {
  it("reads a parts invoice", () => {
    const doc = parseDocumentText(partsText);
    expect(doc).toMatchObject({
      document_type: "parts",
      supplier_name: "บริษัท ไทยยามาฮ่ามอเตอร์ จำกัด",
      supplier_tax_id: "1111111111111",
      supplier_branch: "00099",
      supplier_account_code: "9999999",
      supplier_doc_number: "123456789",
      document_date: "2026-07-10",
      due_date: "2026-08-10",
      payment_terms: "NET30",
      order_number: "5555555",
      order_date: "2026-07-09",
      picking_slip_number: "7654321",
      carrier: "FAST CARRIER(THAILAND)",
      vat_rate: 7,
      document_total: 1114.51,
      bikes: [],
    });
    expect(doc.parts).toEqual(
      PARTS.map(([part_number, description, quantity, list_price, d, amount]) => ({
        part_number,
        description,
        quantity,
        list_price,
        discount_percent: d === "**" ? 0 : d,
        amount: Number(amount),
        check: [],
      }))
    );
  });

  it("reads a motorcycle invoice with Buddhist dates", () => {
    const doc = parseDocumentText(bikeText);
    expect(doc).toMatchObject({
      document_type: "motorcycle",
      supplier_tax_id: "1111111111111",
      supplier_branch: "สำนักงานใหญ่",
      supplier_doc_number: "7654321",
      document_date: "2026-07-06",
      due_date: "2026-07-07",
      order_number: "T10507",
      order_date: "2026-07-06",
      document_total: 89987,
      parts: [],
    });
    expect(doc.bikes).toHaveLength(1);
    expect(doc.bikes[0]).toMatchObject({
      description: "TEST155 : Electric/Disc/CW",
      model_version: "T1V900",
      model_code: "010C",
      color: "น้ำเงิน",
      chassis_number: "TESTFRAME00000001",
      engine_number: "T3S6E-0000001",
      unit_cost: 84100,
    });
  });

  it("accepts rows pasted from a spreadsheet", () => {
    const doc = parseDocumentText("90000-00005\tสกรู\t10\t10.28\t35\t66.80");
    expect(doc.parts[0]).toMatchObject({ quantity: 10, list_price: 10.28, discount_percent: 35, check: [] });
  });

  it("repairs misread numbers only when the line then adds up", () => {
    const [lostPoint, wrongDiscount, lostQuantity, hopeless] = parseDocumentText(
      [
        "90000-00001 น๊อต 4 4579 | 35 119.04", // decimal point lost
        "90000-00002 น๊อต 4 45.79 | 36 119.04", // 35 read as 36
        "90000-00006 น๊อตสปริง | (0 770 | ” 77.00", // quantity and point lost
        "90000-00003 น๊อต 4 45.70 | 35 119.04", // wrong price: no reading adds up
      ].join("\n")
    ).parts;
    expect(lostPoint).toMatchObject({ quantity: 4, list_price: 45.79, discount_percent: 35, check: [] });
    expect(wrongDiscount).toMatchObject({ quantity: 4, list_price: 45.79, discount_percent: 35, check: [] });
    expect(lostQuantity).toMatchObject({ quantity: 10, list_price: 7.7, discount_percent: 0, check: ["quantity"] });
    expect(hopeless!.check).toContain("amount");
  });

  it("does not offer a grand total that disagrees with the rest", () => {
    const wrong = partsText.replace("1,041.60", "1,047.60").replace("1,114.51", "4,114.51");
    expect(parseDocumentText(wrong).document_total).toBeNull();
  });

  it("closes the gaps photo reading leaves between Thai letters", () => {
    const doc = parseDocumentText("90000-00005 ส ก ร ู เก ล ี ย ว 10 10.28 | 35 66.80");
    expect(doc.parts[0]!.description).toBe("สกรูเกลียว");
  });

  it("marks what several readings disagree on", () => {
    const a = parseDocumentText(partsText);
    const b = parseDocumentText(partsText.replace("90000-000J9", "90000-00049"));
    const merged = mergeReadings([a, a, b]);
    expect(merged.parts[9]).toMatchObject({ part_number: "90000-000J9", check: ["part_number"] });
    expect(merged.parts[0]!.check).toEqual([]);

    const bike = parseDocumentText(bikeText);
    const other = withoutThaiFields(parseDocumentText(bikeText.replace("T1V900", "T1V9OO").replace("NO. ", "")));
    expect(mergeReadings([bike, other]).bikes[0]).toMatchObject({ model_version: "T1V900", color: "น้ำเงิน" });
    // Frame and engine numbers always need a look
    expect(mergeReadings([bike, bike]).bikes[0]!.check).toEqual(
      expect.arrayContaining(["chassis_number", "engine_number"])
    );
  });
});
