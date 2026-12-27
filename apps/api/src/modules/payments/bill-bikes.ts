import type { Sale } from "@prisma/client";
import { BIKE_LABELS, bikeCells, type BikeFields } from "../../lib/bike.js";
import { satang } from "../../lib/money.js";
import { baht, type Cell, type Column } from "../../lib/print-page.js";

// The motorcycles of a wholesale bill, one line each: on the bill and on its tax invoice.

type BikeOnBill = Pick<Sale, "totalPrice" | "discountAmount"> & {
  motorcycle: BikeFields;
};

export const BIKE_COLUMNS: Column[] = [
  { label: "ที่", width: 10, align: "center" },
  { label: BIKE_LABELS[0], width: 55 },
  { label: BIKE_LABELS[1], width: 24 },
  { label: BIKE_LABELS[2], width: 37, code: true },
  { label: BIKE_LABELS[3], width: 32, code: true },
  { label: "ราคารวม VAT (บาท)", width: 32, align: "right" },
];

export const bikeRows = (sales: BikeOnBill[]): Cell[][] =>
  sales.map(({ motorcycle: m, totalPrice, discountAmount }, i) => [
    String(i + 1),
    ...bikeCells(m),
    baht((satang(totalPrice) - satang(discountAmount)) / 100),
  ]);
