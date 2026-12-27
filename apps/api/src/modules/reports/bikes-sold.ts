import type { Prisma } from "@prisma/client";
import { BIKE_FIELDS, type BikeFields } from "../../lib/bike.js";
import { prisma } from "../../lib/prisma.js";
import { satang } from "../finance/money.js";
import { asMoments, count, dayAfter, dayOf } from "./format.js";
import { bikeInvoices, WHOLESALE_DOCUMENTS } from "./stock-events.js";

const KIND = { cash: "เงินสด", installment: "ผ่อนกับร้าน", finance_company: "ไฟแนนซ์", wholesale: "ขายส่ง" } as const;

const saleInclude = {
  motorcycle: { select: { ...BIKE_FIELDS, costPrice: true, costVat: true } },
  wholesaleBill: WHOLESALE_DOCUMENTS,
  taxInvoices: {
    select: { invoiceNumber: true, type: true },
    orderBy: [{ issuedAt: "asc" }, { invoiceNumber: "asc" }],
  },
  contractSales: {
    select: {
      contract: {
        select: {
          contractNumber: true,
          status: true,
          totalAmount: true,
          contractSales: { select: { sale: { select: { financeAmount: true } } } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  },
} satisfies Prisma.SaleInclude;
type Sale = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

export interface SoldBike {
  day: Date;
  /** Contract, or the bill of a wholesale */
  contract: string | null;
  bike: BikeFields;
  invoice: string | null;
  kind: string;
  /** Everything the customer pays for it, VAT included; on hire purchase with the interest */
  price: number;
  /** On the day: the down payment, all of it, or, on a wholesale bill, nothing */
  paid: number;
  /** Price less cost, both including VAT. Null while the cost is not known */
  profit: number | null;
}

const contractOf = ({ contractSales }: Sale) =>
  (contractSales.find((cs) => cs.contract.status !== "cancelled") ?? contractSales[0])?.contract ?? null;

/** What the installments of the sale add up to. A contract over several sales is shared by what each one owes. */
function installmentsOf(sale: Sale): number | null {
  const contract = contractOf(sale);
  if (!contract) return null;
  const owed = contract.contractSales.map((cs) => satang(cs.sale.financeAmount));
  const all = owed.reduce((a, b) => a + b, 0);
  const share = owed.length > 1 && all > 0 ? satang(sale.financeAmount) / all : 1;
  return Math.round(satang(contract.totalAmount) * share);
}

function describe(sale: Sale): SoldBike {
  const cashPrice = satang(sale.totalPrice) - satang(sale.discountAmount);
  const installments = sale.paymentMethod === "installment" ? installmentsOf(sale) : null;
  const price = installments === null ? cashPrice : satang(sale.downPayment) + installments;
  const { costPrice, costVat } = sale.motorcycle;
  const cost = satang(costPrice) + satang(costVat);
  return {
    day: sale.saleDate,
    contract: contractOf(sale)?.contractNumber ?? sale.wholesaleBill?.billNumber ?? null,
    bike: sale.motorcycle,
    invoice: bikeInvoices(sale)[0] ?? null,
    kind: KIND[sale.paymentMethod],
    price: price / 100,
    paid: (sale.paymentMethod === "cash" ? cashPrice : satang(sale.downPayment)) / 100,
    profit: cost > 0 ? (price - cost) / 100 : null,
  };
}

/**
 * The motorcycles sold on a day, and those sold earlier that came back on it. A
 * sale cancelled later stays on the day it was made; its profit comes off on the
 * day it came back, as on the shop's sheet.
 */
export async function bikesSold(day: Date, seesCost: boolean) {
  const [made, cancelled] = await Promise.all([
    prisma.sale.findMany({ where: { saleDate: day }, include: saleInclude, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.sale.findMany({
      where: { saleDate: { lt: day }, cancelledAt: asMoments({ start: day, end: dayAfter(day) }) },
      include: saleInclude,
      orderBy: [{ cancelledAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const kept = made.filter((s) => !s.cancelledAt || dayOf(s.cancelledAt) > day);

  const checks: string[] = [];
  const all = [...kept, ...cancelled];
  const say = (sales: Sale[], text: string) => {
    if (sales.length > 0) checks.push(`รถ ${count(sales.length)} คัน${text}`);
  };
  say(
    kept.filter((s) => s.paymentMethod === "installment" && !contractOf(s)),
    "ขายผ่อนแต่ยังไม่มีสัญญา ราคาขายจึงยังเป็นราคาเงินสด ไม่รวมดอกเบี้ย"
  );
  if (seesCost) {
    say(all.filter((s) => describe(s).profit === null), "ยังไม่มีราคาทุน จึงไม่ได้รวมในกำไร");
    say(
      all.filter((s) => describe(s).profit !== null && s.motorcycle.costVat == null),
      "ไม่ได้บันทึกภาษีซื้อ กำไรจึงคิดจากทุนก่อน VAT และสูงกว่าจริง"
    );
  }
  return { sold: kept.map(describe), returned: cancelled.map(describe), checks };
}
