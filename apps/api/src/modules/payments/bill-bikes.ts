import type { Motorcycle, Sale } from "@prisma/client";
import { satang } from "../../lib/money.js";
import { baht, type Cell, type Column } from "../../lib/print-page.js";

// The motorcycles of a wholesale bill, one line each: on the bill and on its tax invoice.

type BikeOnBill = Pick<Sale, "totalPrice" | "discountAmount"> & {
  motorcycle: Pick<Motorcycle, "brand" | "model" | "color" | "chassisNumber" | "engineNumber">;
};

export const BIKE_COLUMNS: Column[] = [
  { label: "ที่", width: 10, align: "center" },
  { label: "รุ่นและสี", width: 79 },
  { label: "เลขตัวถัง", width: 36, code: true },
  { label: "เลขเครื่องยนต์", width: 33, code: true },
  { label: "ราคารวม VAT (บาท)", width: 32, align: "right" },
];

export const bikeRows = (sales: BikeOnBill[]): Cell[][] =>
  sales.map(({ motorcycle: m, totalPrice, discountAmount }, i) => [
    String(i + 1),
    `${m.brand} ${m.model} สี${m.color}`,
    m.chassisNumber,
    m.engineNumber ?? "-",
    baht((satang(totalPrice) - satang(discountAmount)) / 100),
  ]);
