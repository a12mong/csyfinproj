import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { discountedUnitCost, gregorianDate, priceDocument, shareVat, splitVat } from "../../src/modules/grn/document-math";
import { knownColor, mergeReadings, parseDocumentText, settleModels, withoutThaiFields } from "../../src/modules/grn/document-parser";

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

  const partLines = PARTS.map(([, , quantity, price, d]) => ({
    quantity,
    price: discountedUnitCost(price, d === "**" ? 0 : d),
  }));
  const beforeVat = { vatRate: 7, includesVat: false };
  const withVat = { vatRate: 7, includesVat: true };
  const sum = (values: number[]) => Number(values.reduce((a, b) => a + b, 0).toFixed(2));

  it("reproduces the totals of both documents", () => {
    const parts = priceDocument({ lines: partLines, ...beforeVat });
    expect(parts.totals).toEqual({ subtotal: 1041.6, vat: 72.91, total: 1114.51 });
    expect(parts.lines.map((l) => l.amount.toFixed(2))).toEqual(PARTS.map((p) => p[5]));
    expect(sum(parts.lines.map((l) => l.vat))).toBe(72.91);
    expect(sum(parts.lines.map((l) => l.total))).toBe(1114.51);
    expect(priceDocument({ lines: [{ price: 84100, quantity: 1 }], ...beforeVat }).totals).toEqual({
      subtotal: 84100,
      vat: 5887,
      total: 89987,
    });
  });

  it("takes VAT out of prices typed with it", () => {
    const bike = priceDocument({ lines: [{ price: 89987, quantity: 1 }], ...withVat });
    expect(bike.totals).toEqual({ subtotal: 84100, vat: 5887, total: 89987 });
    expect(bike.lines[0]).toEqual({ unitCost: 84100, unitVat: 5887, amount: 84100, vat: 5887, total: 89987 });
    expect(splitVat(100, 7, true)).toEqual({ beforeVat: 93.46, vat: 6.54, includingVat: 100 });
    expect(splitVat(100, 7, true, 6.55)).toEqual({ beforeVat: 93.45, vat: 6.55, includingVat: 100 });
  });

  it("keeps the VAT printed on the paper instead of the calculated one", () => {
    const paper = { subtotal: 1041.6, vat: 72.92, total: 1114.52 };
    const typed = priceDocument({ lines: partLines, ...beforeVat, paper });
    expect(typed).toMatchObject({ totals: paper, inconsistent: false, differs: false });
    expect(sum(typed.lines.map((l) => l.vat))).toBe(72.92);
    expect(typed.calculated.vat).toBe(72.91);

    // Only the VAT typed: the other two follow from it
    const lines = [{ price: 89987, quantity: 1 }];
    expect(priceDocument({ lines: partLines, ...beforeVat, paper: { vat: 72.92 } }).totals).toEqual(paper);
    expect(priceDocument({ lines, ...withVat, paper: { vat: 5887.01 } }).totals).toEqual({
      subtotal: 84099.99,
      vat: 5887.01,
      total: 89987,
    });
  });

  it("reports figures that don't add up or don't fit the goods", () => {
    const check = (paper: object) => {
      const { inconsistent, differs } = priceDocument({ lines: partLines, ...beforeVat, paper });
      return { inconsistent, differs };
    };
    expect(check({ subtotal: 1041.6, vat: 72.91, total: 1114.5 }).inconsistent).toBe(true);
    expect(check({ subtotal: 1041.5 })).toEqual({ inconsistent: false, differs: true });
    expect(check({ total: 1110 })).toEqual({ inconsistent: false, differs: true });
    expect(check({ vat: 80 })).toEqual({ inconsistent: false, differs: true });
    expect(check({ total: 1114.51 })).toEqual({ inconsistent: false, differs: false });
  });

  it("puts a rounding gap on the VAT when only one total was typed", () => {
    const parts = priceDocument({ lines: [{ price: 100.05, quantity: 1 }], ...beforeVat, paper: { total: 107.06 } });
    expect(parts).toMatchObject({ totals: { subtotal: 100.05, vat: 7.01, total: 107.06 }, differs: false });
    // Calculated 875.91 + 61.31
    const typed = priceDocument({ lines: [{ price: 937.22, quantity: 1 }], ...withVat, paper: { subtotal: 875.9 } });
    expect(typed).toMatchObject({ totals: { subtotal: 875.9, vat: 61.32, total: 937.22 }, differs: false });

    // More than a baht is no rounding
    const far = priceDocument({ lines: [{ price: 100, quantity: 1 }], ...beforeVat, paper: { total: 108.01 } });
    expect(far.differs).toBe(true);
    // Without VAT there is none to round
    const noVat = { vatRate: 0, includesVat: false };
    const total = priceDocument({ lines: [{ price: 100, quantity: 1 }], ...noVat, paper: { total: 100.5 } });
    expect(total).toMatchObject({ totals: { subtotal: 100.5, vat: 0, total: 100.5 }, differs: true });
  });

  it("gives lines their own VAT when the paper is for other goods", () => {
    const { lines, totals } = priceDocument({
      lines: [{ price: 100, quantity: 1 }],
      ...beforeVat,
      paper: { subtotal: 200, vat: 14, total: 214 },
    });
    expect(lines[0]).toMatchObject({ amount: 100, vat: 7, total: 107 });
    expect(totals).toEqual({ subtotal: 200, vat: 14, total: 214 });
  });

  it("shares VAT over lines to the last satang", () => {
    expect(shareVat(0.1, [1, 1, 1])).toEqual([0.04, 0.03, 0.03]);
    expect(shareVat(5, [0, 0])).toEqual([0, 0]);
    expect(shareVat(7, [100, 0])).toEqual([7, 0]);
  });

  it("is the same file in the web app", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../../../web/src/lib/document-math.ts")).toBe(read("../../src/modules/grn/document-math.ts"));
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
      document_subtotal: 1041.6,
      document_vat: 72.91,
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
      document_subtotal: 84100,
      document_vat: 5887,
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

  it("keeps every bike that one of the readings saw, and lets them correct each other", () => {
    const frames = [1, 2, 3, 4, 5].map((n) => `MLETS12311123456${n}`);
    const reading = (...numbers: string[]) => parseDocumentText(numbers.map((f) => `TESTER125 TS1200 010A ${f} 1`).join("\n"));
    const [a, b, c, d, e] = frames as [string, string, string, string, string];
    const merged = mergeReadings([
      reading(a, b, d, e), // lost a line
      reading(a, c.replace("123111", "128111"), d, e), // lost another, and misread one
      reading(b, c, d.replace("TS", "T5"), e),
      reading(a, b, c, d),
      reading(a, `${b.slice(1)}7`, c), // out of step: the first letter is missing
    ]);
    expect(merged.bikes.map((bike) => bike.chassis_number)).toEqual(frames);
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

  it("reads a delivery note, which has a product code and no names or prices", () => {
    const note = parseDocumentText(`
ผู้ขายสินค้า Trip No TL99120001
บริษัท ไทยยามาฮ่ามอเตอร์ จำกัด (สำนักงานใหญ่) 3PL: Trip No 990000000000001
วันที่ 17/12/2026
ใบแจ้งรายการขนส่งสินค้า (Delivery Noted)
ลำดับ ใบสั่งขาย เลขที่ใบสั่งซื้อ แบบ/รุ่น สี หมายเลขตัวถัง หมายเลขเครื่อง
(No) (SI & Line) (Customer Order) (Product Code) (Color) (Frame No) (Engine No)
1 99122337-0002 00999999/T99999 TS1200010C เทา MLETS123111234567 T35NE-012345
2 99122337-0001 00999999/T99999 | TS1200010D นําตาล MLETS123111234568 | T35NE-012346 /
`);
    expect(note).toMatchObject({
      delivery_note: true,
      document_type: "motorcycle",
      supplier_doc_number: "TL99120001",
      document_date: "2026-12-17",
    });
    expect(note.bikes).toMatchObject([
      { description: "", model_version: "TS1200", model_code: "010C", color: "เทา", chassis_number: "MLETS123111234567", engine_number: "T35NE-012345" },
      { description: "", model_version: "TS1200", model_code: "010D", color: "น้ำตาล", chassis_number: "MLETS123111234568", engine_number: "T35NE-012346" },
    ]);
    expect(parseDocumentText(bikeText).delivery_note).toBeNull();

    // On a photo the company's name is often illegible, but the form is known by its job number
    const worn = parseDocumentText("Trip No TL99120001\n(Product Code) (Frame No)\n1 99122337-0002 TS1200010C MLETS123111234567 T35NE-012345");
    expect(worn.supplier_name).toBe(note.supplier_name);
    expect(note.supplier_name).toBe("บริษัท ไทยยามาฮ่ามอเตอร์ จำกัด");
  });

  it("knows the names of colours, however badly they were read", () => {
    for (const [read, color] of [
      ["ดํา", "ดำ"], ["ค่า", "ดำ"], ["แตง", "แดง"], ["นําตาล", "น้ำตาล"], ["ชาว - เทา", "ขาว-เทา"], ["ด้า - สัม", "ดำ-ส้ม"], ["ฟ้า", "ฟ้า"], ["ขาวน้ำเงิน", "ขาว-น้ำเงิน"],
    ]) expect(knownColor(read!)).toBe(color);
    expect(knownColor("กซี")).toBeNull();
    expect(knownColor("ยเทาย")).toBeNull();
    expect(knownColor("ยเทาย", 2)).toBe("เทา");
  });

  it("corrects the lines of one model with each other, but keeps an SKU that is surely another", () => {
    const bike = (n: number, model_version: string | null, engine_number: string, more = {}) => ({
      ...parseDocumentText(`MLETS12311123456${n} 1`).bikes[0]!,
      model_version,
      model_code: "010A",
      color: "ดำ",
      engine_number,
      ...more,
    });
    const bikes = [
      bike(1, "TA6300", "E3T9E-012341"),
      bike(2, "TAG300", "EST9E-012342"), // 6 looks like G, and 3 like S
      bike(3, "TA6300", "E3ST9E-0123437", { model_code: "108A", color: null }), // a tick mark behind it
      bike(4, "TA6500", "E3T9E-012344"),
      bike(5, null, "", { model_code: null }),
    ];
    const settled = settleModels(bikes, () => true);
    expect(settled.map((b) => b.model_version)).toEqual(["TA6300", "TA6300", "TA6300", "TA6500", "TA6300"]);
    expect(settled.map((b) => b.engine_number)).toEqual(["E3T9E-012341", "E3T9E-012342", "E3T9E-012343", "E3T9E-012344", ""]);
    expect(settled[4]!.model_code).toBe("010A");
    // In a PDF with text nothing is misread
    expect(settleModels(bikes).map((b) => [b.model_version, b.engine_number])).toEqual([
      ...bikes.slice(0, 4).map((b) => [b.model_version, b.engine_number]),
      ["TA6300", ""],
    ]);
  });

  it("gives a line that is hard to read the start of the other frame numbers", () => {
    const reading = (...numbers: string[]) => parseDocumentText(numbers.map((f) => `${f} 1`).join("\n"));
    const merged = mergeReadings([
      reading("MLETS123111234567", "MLETS123111234568"),
      reading("MLUTS123111234567", "MLETS123111234568"),
      reading("MLUTS123111234567", "MLETS123111234568"),
      reading("MLUTS123111234567", "MLETS123111234568"),
      reading("MLETS123111234568", "MLETS123111234569"),
    ]);
    expect(merged.bikes.map((b) => b.chassis_number)).toEqual(["MLETS123111234567", "MLETS123111234568", "MLETS123111234569"]);
  });
});
