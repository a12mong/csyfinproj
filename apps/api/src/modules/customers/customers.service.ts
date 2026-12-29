import { randomInt } from "crypto";
import type { CustomerType, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { formatThaiDate, todayInBangkok } from "../../lib/dates.js";
import { httpError } from "../../lib/http-error.js";
import { LIVE_CONTRACT_STATUSES } from "../../lib/sale-receivables.js";
import { SECURE_UPLOAD_DIR } from "../../lib/upload.js";
import { isOverdueInstallment, LIVE_SALE_STATUSES, sumRemaining } from "../installments/index.js";
import { sumOf } from "../../lib/money.js";
import { lateFeeDebts } from "../late-fees/index.js";
import path from "path";
import fs from "fs";
import type { CreateCustomerInput, UpdateCustomerInput } from "./customers.schemas.js";

const NOT_FOUND = "ไม่พบลูกค้า";
const DUPLICATE_ID = "มีลูกค้าที่ใช้เลขบัตรประชาชนนี้อยู่แล้ว";

/** Refuse an ID card number that another customer already has. */
async function assertIdCardFree(idCardNumber: string, exceptId?: string) {
  const existing = await prisma.customer.findUnique({ where: { idCardNumber }, select: { id: true } });
  if (existing && existing.id !== exceptId) throw httpError(409, DUPLICATE_ID);
}

export async function createCustomer(input: CreateCustomerInput) {
  await assertIdCardFree(input.id_card_number);

  const customer = await prisma.customer.create({
    data: {
      name: input.name,
      phone: input.phone,
      idCardNumber: input.id_card_number,
      email: input.email || null,
      lineId: input.line_id || null,
      address: input.address || null,
      ...(input.type && { type: input.type }),
      taxBranch: input.tax_branch || null,
      ...(input.consent_accepted && { consentAcceptedAt: new Date() }),
    },
  });

  return { data: customer };
}

/** Customers whose phone contains the digits, however it was typed: 081-555-0001 or 081 555 0001. */
async function idsByPhoneDigits(digits: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM customers WHERE REPLACE(REPLACE(phone, '-', ''), ' ', '') LIKE ${`%${digits}%`}`;
  return rows.map((r) => r.id);
}

export async function listCustomers(options: {
  search?: string;
  types?: CustomerType[];
  page: number;
  limit: number;
  /** Without it, an ID card number is only found when typed in full, or it could be guessed bit by bit */
  canViewPii: boolean;
}) {
  const { page, limit } = options;
  const search = options.search?.trim();
  const where: Prisma.CustomerWhereInput = {};

  if (search) {
    const matches: Prisma.CustomerWhereInput[] = [
      { name: { contains: search } },
      { phone: { contains: search } },
    ];
    const digits = search.replace(/[\s-]/g, "");
    if (/^\d{4,}$/.test(digits)) matches.push({ id: { in: await idsByPhoneDigits(digits) } });
    if (options.canViewPii) matches.push({ idCardNumber: { contains: /^\d+$/.test(digits) ? digits : search } });
    else if (/^\d{13}$/.test(digits)) matches.push({ idCardNumber: digits });
    where.OR = matches;
  }

  if (options.types?.length) where.type = { in: options.types };

  const [data, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    }),
    prisma.customer.count({ where }),
  ]);

  return { data, total, page };
}

export async function getCustomerDetail(id: string) {
  const customer = await prisma.customer.findUnique({ where: { id } });
  if (!customer) throw httpError(404, NOT_FOUND);

  const contracts = await prisma.contract.findMany({
    where: { customerId: id },
    select: { id: true, contractNumber: true, status: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
  const live = contracts.filter((c) => LIVE_CONTRACT_STATUSES.includes(c.status)).map((c) => c.id);
  const owedFields = { contractId: true, status: true, dueDate: true, amountDue: true, amountPaid: true } as const;
  // Installments hang off a contract; old ones can hang off a sale alone. Asked for one by
  // one: with both in one question the database reads every installment of the shop
  const [ofContracts, ofSales, lateFees] = await Promise.all([
    live.length > 0 ? prisma.installment.findMany({ where: { contractId: { in: live } }, select: owedFields }) : [],
    prisma.installment.findMany({
      where: { contractId: null, sale: { customerId: id, status: { in: LIVE_SALE_STATUSES } } },
      select: owedFields,
    }),
    lateFeeDebts(live),
  ]);
  const installments = [...ofContracts, ...ofSales];

  const today = todayInBangkok();
  const totalDebt = sumRemaining(installments);
  const paidAmount = sumOf(installments, (i) => i.amountPaid);
  const overdueCount = installments.filter((i) => isOverdueInstallment(i, today)).length;

  return {
    data: {
      ...customer,
      total_debt: totalDebt,
      paid_amount: paidAmount,
      overdue_count: overdueCount,
      totalDebt,
      paidAmount,
      overdueCount,
      // Not part of total_debt, which is installments only
      late_fee_debt: sumOf([...lateFees.values()], (d) => d.outstanding),
      contracts: contracts.map((c) => ({
        id: c.id,
        contract_number: c.contractNumber,
        status: c.status,
        // 0 once closed or cancelled: nothing is owed on it any more
        balance: sumRemaining(installments.filter((i) => i.contractId === c.id)),
        late_fee_outstanding: lateFees.get(c.id)?.outstanding ?? 0,
      })),
    },
  };
}

export async function updateCustomer(id: string, input: UpdateCustomerInput, canViewPii: boolean) {
  const customer = await prisma.customer.findUnique({ where: { id } });
  if (!customer) throw httpError(404, NOT_FOUND);

  if (input.id_card_number !== undefined) {
    // Refused even when nothing changes: the answer must not tell whether a guess was right
    if (!canViewPii) throw httpError(403, "ไม่มีสิทธิ์แก้ไขเลขบัตรประชาชน");
    await assertIdCardFree(input.id_card_number, id);
  }
  if (input.type && input.type !== customer.type && !canViewPii) {
    throw httpError(403, "ไม่มีสิทธิ์เปลี่ยนประเภทลูกค้า");
  }
  const lineId = input.line_id === undefined ? undefined : input.line_id || null;
  if (lineId !== undefined && customer.isLineLinked && lineId !== customer.lineId) {
    throw httpError(409, "ลูกค้าเชื่อมบัญชี LINE อยู่ กรุณายกเลิกการเชื่อมต่อก่อนแก้ไข LINE ID");
  }

  const updated = await prisma.customer.update({
    where: { id },
    // undefined = leave as it is, null = cleared
    data: {
      name: input.name,
      phone: input.phone,
      email: input.email === undefined ? undefined : input.email || null,
      address: input.address === undefined ? undefined : input.address || null,
      lineId,
      idCardNumber: input.id_card_number,
      type: input.type,
      taxBranch: input.tax_branch === undefined ? undefined : input.tax_branch || null,
      // The day consent was first given
      ...(input.consent_accepted && !customer.consentAcceptedAt && { consentAcceptedAt: new Date() }),
    },
  });

  return { data: updated };
}

// ─── Identity document files ──────────────────────────────────────────────────

/** Name of the blurred copy kept beside every document picture. */
export const blurredName = (filename: string) => `blur-${filename}.jpg`;

/** Delete document pictures and their blurred copies. Best effort. */
export function removeDocumentFiles(filenames: Array<string | null | undefined>): void {
  for (const filename of filenames) {
    if (!filename) continue;
    for (const name of [filename, blurredName(filename)]) {
      try {
        fs.rmSync(path.join(SECURE_UPLOAD_DIR, path.basename(name)), { force: true });
      } catch (err) {
        console.error(`[Customers] Could not delete document file ${name}:`, err);
      }
    }
  }
}

/** Point the customer at newly uploaded pictures and delete the ones they replace. */
export async function replaceDocuments(
  id: string,
  files: { idCardImagePath?: string; idCardSelfiePath?: string }
) {
  const previous = await prisma.customer.findUnique({
    where: { id },
    select: { idCardImagePath: true, idCardSelfiePath: true },
  });
  if (!previous) throw httpError(404, NOT_FOUND);
  await prisma.customer.update({ where: { id }, data: files });
  removeDocumentFiles([
    files.idCardImagePath && previous.idCardImagePath,
    files.idCardSelfiePath && previous.idCardSelfiePath,
  ]);
}

// ─── LINE linking ─────────────────────────────────────────────────────────────

/**
 * Look up a customer for the public LIFF link page. The customer id alone is
 * not enough (it appears in URLs): the caller must also present the customer's
 * current, unexpired link code that staff generated.
 */
export async function findCustomerByLinkCode(id: string, code: string | undefined) {
  const invalid = () => httpError(403, "ลิงก์หมดอายุหรือไม่ถูกต้อง กรุณาขอลิงก์ใหม่จากร้าน");
  if (!code || !code.trim()) throw invalid();

  const customer = await prisma.customer.findFirst({
    where: {
      id,
      lineLinkCode: code.trim().toUpperCase(),
      lineLinkCodeExpiresAt: { gt: new Date() },
    },
  });
  if (!customer) throw invalid();
  return customer;
}

/**
 * When LINE_LOGIN_CHANNEL_ID is configured, check the LIFF ID token with LINE
 * and make sure it belongs to the LINE user being linked.
 */
async function assertLiffIdTokenMatches(idToken: string | undefined, lineId: string) {
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;
  if (!channelId) return;
  if (!idToken) {
    throw httpError(400, "กรุณาเปิดลิงก์นี้ในแอป LINE");
  }
  const res = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
  });
  const body = (await res.json().catch(() => ({}))) as { sub?: string };
  if (!res.ok || body.sub !== lineId) {
    throw httpError(403, "ยืนยันบัญชี LINE ไม่สำเร็จ");
  }
}

/** Slips are matched by LINE account, so one account can belong to only one customer. */
async function isLinkedToAnother(lineId: string, customerId: string): Promise<boolean> {
  const other = await prisma.customer.findFirst({
    where: { lineId, isLineLinked: true, id: { not: customerId } },
    select: { id: true },
  });
  return other !== null;
}

export async function linkCustomerLine(
  id: string,
  lineId: string,
  options: { code?: string; idToken?: string; linePictureUrl?: string }
) {
  const customer = await findCustomerByLinkCode(id, options.code);
  await assertLiffIdTokenMatches(options.idToken, lineId);
  if (await isLinkedToAnother(lineId, customer.id)) {
    throw httpError(409, "บัญชี LINE นี้เชื่อมกับลูกค้ารายอื่นแล้ว");
  }

  // Only succeed if the code is still the one we checked (single use)
  const result = await prisma.customer.updateMany({
    where: { id: customer.id, lineLinkCode: customer.lineLinkCode },
    data: {
      lineId,
      isLineLinked: true,
      linePictureUrl: options.linePictureUrl || null,
      lineLinkCode: null,
      lineLinkCodeExpiresAt: null,
    },
  });
  if (result.count !== 1) {
    throw httpError(409, "ลิงก์นี้ถูกใช้ไปแล้ว");
  }

  return { data: { success: true } };
}

// Unambiguous alphabet (no 0/O/1/I/L) for link codes typed or scanned by customers
const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LINK_CODE_LENGTH = 6;
const LINK_CODE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function randomLinkCode(): string {
  let code = "";
  for (let i = 0; i < LINK_CODE_LENGTH; i++) {
    // The code is the only thing guarding the public link page, so use a CSPRNG
    code += LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * The customer's LINE link code. The customer sends it to the LINE OA chat; the
 * webhook matches it and binds their LINE userId to this record — no LINE Login
 * required. A code that still works is given again, because the customer may
 * already hold it; `renew` replaces it.
 */
export async function getLineLinkCode(id: string, { renew = false }: { renew?: boolean } = {}) {
  const replaceable: Prisma.CustomerWhereInput = renew
    ? { id }
    : {
        id,
        OR: [
          { lineLinkCode: null },
          { lineLinkCodeExpiresAt: null },
          { lineLinkCodeExpiresAt: { lte: new Date() } },
        ],
      };

  // Retry on the (unlikely) unique-collision
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      // Changes nothing when there is a working code, also when two screens ask at once
      await prisma.customer.updateMany({
        where: replaceable,
        data: {
          lineLinkCode: randomLinkCode(),
          lineLinkCodeExpiresAt: new Date(Date.now() + LINK_CODE_TTL_MS),
        },
      });
      const customer = await prisma.customer.findUnique({
        where: { id },
        select: { lineLinkCode: true, lineLinkCodeExpiresAt: true },
      });
      if (!customer) throw httpError(404, NOT_FOUND);
      return { data: { code: customer.lineLinkCode, expires_at: customer.lineLinkCodeExpiresAt } };
    } catch (err: unknown) {
      const e = err as { code?: string };
      if (e.code !== "P2002") throw err; // P2002 = unique violation → retry
    }
  }
  throw httpError(500, "สร้างรหัสเชื่อมต่อไม่สำเร็จ กรุณาลองใหม่");
}

/**
 * Match a link code sent into the LINE OA chat and bind the sender's LINE
 * userId to the customer record. Returns the customer, or null if the code is
 * unknown/expired or the LINE account already belongs to another customer.
 */
export async function linkCustomerByCode(code: string, lineUserId: string, linePictureUrl?: string) {
  const customer = await prisma.customer.findFirst({
    where: {
      lineLinkCode: code.toUpperCase(),
      lineLinkCodeExpiresAt: { gt: new Date() },
    },
  });
  if (!customer) return null;
  if (await isLinkedToAnother(lineUserId, customer.id)) {
    console.warn(`[LINE] Not linked to customer ${customer.id}: the LINE account belongs to another customer`);
    return null;
  }

  const updated = await prisma.customer.update({
    where: { id: customer.id },
    data: {
      lineId: lineUserId,
      isLineLinked: true,
      linePictureUrl: linePictureUrl || null,
      lineLinkCode: null,
      lineLinkCodeExpiresAt: null,
    },
  });
  return updated;
}

/**
 * PDPA right-to-erasure: anonymize a customer record. Financial records
 * (sales/contracts/payments) are preserved; personal identifiers are wiped.
 * Blocked while the customer has activity within the configured lock period.
 */
export async function anonymizeCustomer(id: string, lockYears: number) {
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      sales: { orderBy: { saleDate: "desc" }, take: 1, select: { saleDate: true } },
      contracts: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
      deposits: { orderBy: [{ closedAt: "asc" }, { updatedAt: "desc" }], select: { closedAt: true, updatedAt: true } },
      wholesaleBills: { where: { status: "open" }, take: 1, select: { billNumber: true } },
      promotionFees: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
  if (!customer) {
    throw httpError(404, NOT_FOUND);
  }
  if (customer.anonymizedAt) {
    throw httpError(422, "ลูกค้ารายนี้ถูกปกปิดข้อมูลไปแล้ว");
  }

  if (customer.wholesaleBills[0]) {
    throw httpError(422, `ลูกค้ารายนี้ยังมีบิลขายส่งค้างชำระ (${customer.wholesaleBills[0].billNumber})`);
  }
  if (customer.deposits.some((d) => !d.closedAt)) {
    throw httpError(422, "ร้านยังถือเงินมัดจำหรือเงินฝากของลูกค้ารายนี้อยู่ ต้องคืนหรือปิดก่อน");
  }

  const lastActivity = [
    customer.sales[0]?.saleDate,
    customer.contracts[0]?.createdAt,
    ...customer.deposits.map((d) => d.updatedAt),
    customer.promotionFees[0]?.createdAt,
    customer.createdAt,
  ]
    .filter(Boolean)
    .map((d) => new Date(d as Date).getTime())
    .reduce((a, b) => Math.max(a, b), 0);

  const lockMs = lockYears * 365 * 24 * 60 * 60 * 1000;
  const unlockDate = new Date(lastActivity + lockMs);
  if (Date.now() < unlockDate.getTime()) {
    throw httpError(422, `ยังลบไม่ได้ตามนโยบายเก็บข้อมูล ${lockYears} ปี — ลบได้หลัง ${formatThaiDate(unlockDate)}`);
  }

  const updated = await prisma.customer.update({
    where: { id },
    data: {
      name: "ลูกค้าถูกปกปิดข้อมูล",
      phone: "-",
      email: null,
      address: null,
      lineId: null,
      isLineLinked: false,
      linePictureUrl: null,
      lineLinkCode: null,
      lineLinkCodeExpiresAt: null,
      // idCardNumber is unique+required — replace with a non-identifying placeholder
      idCardNumber: `ANON${Date.now().toString().slice(-9)}`,
      idCardImagePath: null,
      idCardSelfiePath: null,
      anonymizedAt: new Date(),
    },
  });

  removeDocumentFiles([customer.idCardImagePath, customer.idCardSelfiePath]);

  return { data: updated };
}

export async function unlinkCustomerLine(id: string) {
  const customer = await prisma.customer.findUnique({
    where: { id },
  });

  if (!customer) {
    throw httpError(404, NOT_FOUND);
  }

  const updated = await prisma.customer.update({
    where: { id },
    data: {
      lineId: null,
      isLineLinked: false,
      linePictureUrl: null,
    },
  });

  return { data: updated };
}
