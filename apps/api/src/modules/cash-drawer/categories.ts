import type { CashDirection } from "@prisma/client";

export interface CashCategory {
  key: string;
  label: string;
  direction: CashDirection;
  /** The label alone doesn't say what it was: staff must write it */
  needsDescription?: true;
  /** Cash that only changes place, neither earned nor spent */
  transferOnly?: true;
  /** A customer's own money going out: made on the deposits page only, and no expense of the shop */
  fromDeposits?: true;
}

export const PARTS_SALES = "parts_sales";
export const BANK_DEPOSIT = "bank_deposit";

/** The lines of the shop's daily sheet. What customers pay comes from the payments, not from here. */
export const CASH_CATEGORIES: CashCategory[] = [
  { key: PARTS_SALES, label: "ยอดขายอะไหล่ (รวมทั้งวัน)", direction: "cash_in" },
  { key: "registration_insurance", label: "ค่าทะเบียน ประกันภัย", direction: "cash_in" },
  { key: "old_motorcycle_payment", label: "รับชำระเครื่องเก่า", direction: "cash_in" },
  { key: "interest_income", label: "ดอกเบี้ยรับ", direction: "cash_in" },
  { key: "outstanding_cash", label: "รับชำระค้างสด", direction: "cash_in" },
  { key: "other_income", label: "รายได้เบ็ดเตล็ด", direction: "cash_in", needsDescription: true },
  { key: "cash_added", label: "เติมเงินเข้าเก๊ะ", direction: "cash_in", transferOnly: true },

  { key: "food", label: "ค่าอาหาร", direction: "cash_out" },
  { key: "transport", label: "ค่าขนส่ง", direction: "cash_out" },
  { key: "fuel", label: "ค่าน้ำมัน", direction: "cash_out" },
  { key: "registration", label: "จ่ายค่าจดทะเบียน", direction: "cash_out" },
  { key: "stamp_duty", label: "อากรแสตมป์ แสตมป์", direction: "cash_out" },
  { key: "broker_fee", label: "ค่านายหน้า", direction: "cash_out" },
  { key: "salary", label: "เงินเดือน", direction: "cash_out" },
  { key: "used_motorcycle", label: "ค่าซื้อรถเก่า", direction: "cash_out" },
  { key: "other_expense", label: "รายจ่ายเบ็ดเตล็ด", direction: "cash_out", needsDescription: true },
  { key: "customer_refund", label: "คืนเงินลูกค้า", direction: "cash_out", needsDescription: true },
  { key: "deposit_refund", label: "คืนเงินมัดจำ/เงินฝาก", direction: "cash_out", fromDeposits: true },
  { key: "held_fee_paid", label: "จ่ายค่าโอนเล่มแทนลูกค้า", direction: "cash_out", fromDeposits: true },
  { key: BANK_DEPOSIT, label: "นำเงินเข้าธนาคาร", direction: "cash_out", transferOnly: true },
];

const byKey = new Map(CASH_CATEGORIES.map((c) => [c.key, c]));

export const categoryOf = (key: string): CashCategory | undefined => byKey.get(key);
