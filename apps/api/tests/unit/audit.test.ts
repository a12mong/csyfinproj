import { describe, expect, it } from "vitest";
import { describeAudit, maskForAudit } from "../../src/modules/audit/audit.service";

const ID = "b7da26b6-3213-437e-a92f-7c04b671c9fe";
const ok = (method: string, path: string, body?: unknown, data?: unknown) =>
  describeAudit({ method, segments: path.split("/"), body, data, statusCode: 200 });

describe("describeAudit", () => {
  it.each([
    ["cancel sale", "PATCH", `sales/${ID}`, { status: "cancelled", cancel_reason: "x" },
      { motorcycle: { brand: "Yamaha", model: "Fino", color: "แดง", chassisNumber: "CH1", engineNumber: "EN1" }, customer: { name: "ลูกค้าทดสอบ" } },
      "ยกเลิกรายการขาย · Yamaha Fino แดง CH1 EN1"],
    ["cancel contract", "PATCH", `contracts/${ID}`, { status: "cancelled" }, { contractNumber: "CTR-1" }, "ยกเลิกสัญญา · CTR-1"],
    ["other contract edit", "PATCH", `contracts/${ID}`, { notes: "x" }, { contractNumber: "CTR-1" }, "แก้ไขสัญญา · CTR-1"],
    ["schedule edit", "PUT", `contracts/${ID}/schedule`, { reason: "x" }, { contract_number: "CTR-1" }, "แก้ตารางค่างวด · CTR-1"],
    ["role rights", "PUT", `roles/${ID}/permissions`, { entries: [] }, undefined, "กำหนดสิทธิ์ของบทบาท"],
    ["stock up", "PATCH", `addons/${ID}`, { stock_delta: 1 }, { sku: "P-1", name: "ผ้าเบรก" }, "ปรับสต็อก +1 · P-1 ผ้าเบรก"],
    ["stock down", "PATCH", `addons/${ID}`, { stock_delta: -2 }, { sku: null, name: "ผ้าเบรก" }, "ปรับสต็อก -2 · ผ้าเบรก"],
    ["counted stock", "PATCH", `addons/${ID}`, { stock_qty: 5, expected_stock_qty: 2 }, undefined, "ตั้งสต็อกเป็น 5 (เดิม 2)"],
    ["goods received", "PATCH", `delivery-notes/${ID}`, { status: "verified" }, { note_number: "GRN-1" }, "ตรวจรับเข้าสต็อก · GRN-1"],
    ["new contract", "POST", "contracts", {}, { id: ID, contractNumber: "CTR-2" }, "สร้างสัญญา · CTR-2"],
    ["commission stated", "PUT", `sales/${ID}/commission`, { state: "known", amount: 1500 },
      { motorcycle: { brand: "Yamaha", model: "Fino", chassisNumber: "CH1" } }, "ระบุค่าคอมจากไฟแนนซ์ · Yamaha Fino CH1"],
    ["commissions of several bikes", "POST", "sales/commission-transfers", { received_total: 1500 }, { batch_id: ID }, "บันทึกเงินโอนค่าคอมหลายคัน"],
    ["new payment", "POST", "payments", {}, { contract: { contractNumber: "CTR-2" } }, "บันทึกการรับชำระ · CTR-2"],
    ["name only in what was sent", "DELETE", `roles/${ID}`, { name: "แคชเชียร์" }, undefined, "ลบบทบาท · แคชเชียร์"],
    ["setting", "PUT", "settings/wholesale_credit_days", { value: "45" }, { key: "wholesale_credit_days" }, "แก้ไขการตั้งค่า · วันเครดิตขายส่ง (วัน)"],
    ["LINE's token and secret", "PUT", "line-account", { channel_secret: "x" }, { source: "shop" }, "เปลี่ยน Channel Access Token / Channel Secret ของ LINE"],
    ["tax invoice adjusted", "POST", `tax-invoices/${ID}/adjustments`, { reason: "x" }, { invoice_number: "TX-1", customer: { name: "ลูกค้าทดสอบ" } },
      "ปรับยอดใบกำกับภาษีขาย · TX-1"],
    ["adjustment taken back", "POST", `tax-invoices/${ID}/adjustments/${ID}/reverse`, { reason: "x" }, { invoice_number: "TX-1" }, "ยกเลิกการปรับยอดใบกำกับภาษีขาย · TX-1"],
    ["category of adjustments", "PUT", `invoice-categories/${ID}`, { name: "x" }, { name: "ค่ารถบันทึกผิด" }, "แก้ไขหมวดการปรับยอดใบกำกับ · ค่ารถบันทึกผิด"],
    ["user switched off", "DELETE", `users/${ID}`, {}, { name: "พนักงาน หนึ่ง" }, "ปิดใช้งานผู้ใช้ · พนักงาน หนึ่ง"],
  ])("%s", (_, method, path, body, data, expected) => {
    expect(ok(method, path, body, data)).toBe(expected);
  });

  it("never names a customer", () => {
    const person = { name: "ลูกค้าทดสอบ", phone: "0800000000", id_card_number: "1000000000009" };
    expect(ok("POST", "customers", person, { id: ID, ...person })).toBe("สร้างลูกค้า");
    expect(ok("PATCH", `customers/${ID}`, person, person)).toBe("แก้ไขลูกค้า");
    expect(ok("POST", `customers/${ID}/anonymize`, {}, person)).toBe("ปกปิดข้อมูลลูกค้า");
  });

  it("never holds LINE's token and secret", () => {
    const masked = maskForAudit({ channel_access_token: "made-up-token", channel_secret: "made-up-secret" });
    expect(masked).toEqual({ channel_access_token: "[ซ่อน]", channel_secret: "[ซ่อน]" });
  });

  it("marks a failed call, also when the text is cut", () => {
    const call = { method: "PATCH", segments: ["contracts", ID], body: { status: "cancelled" }, statusCode: 409 };
    expect(describeAudit(call)).toBe("ยกเลิกสัญญา — ไม่สำเร็จ");
    const long = describeAudit({ method: "POST", segments: ["x".repeat(600)], statusCode: 404 });
    expect(long).toHaveLength(500);
    expect(long).toMatch(/— ไม่สำเร็จ$/);
  });

  it("keeps the path of a route it does not know", () => {
    expect(ok("POST", `contracts/${ID}/something-new`)).toBe("สร้าง/ดำเนินการ สัญญา (something-new)");
  });
});
