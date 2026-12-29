import type { NotificationChannel, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { formatThaiDate, todayInBangkok } from "../../lib/dates.js";
import { httpError } from "../../lib/http-error.js";
import { LIVE_CONTRACT_STATUSES } from "../../lib/sale-receivables.js";
import { getShop } from "../../lib/shop.js";
import { overdueInstallment, remainingOf } from "../installments/index.js";
import { lineCredentials, lineFetch } from "../line/index.js";
import type { SendRemindersInput, GetLogsQuery, SendGreetingInput } from "./notifications.schemas.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";

const PAGE_SIZE = 20;

/** Messages come from the shop, not from the system */
const shopName = async () => (await getShop()).short_name;

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// --- Channel senders ---

/** null = sent, otherwise why it was not, in words for staff */
type SendResult = string | null;

const NO_GATEWAY = "ยังไม่ได้เชื่อมต่อผู้ให้บริการ";
const LINE_FAILED = "LINE ปฏิเสธหรือไม่ตอบรับข้อความ";

async function sendViaLine(lineId: string, message: string): Promise<SendResult> {
  const { source, token } = await lineCredentials();
  if (!token) {
    if (source === "unreadable") return "อ่านค่า LINE ที่บันทึกไว้ไม่ได้ ต้องใส่ใหม่ในหน้าตั้งค่า LINE";
    if (process.env.NODE_ENV === "production") {
      console.error("[LINE Notification] No Channel Access Token — message not sent");
      return "ยังไม่ได้ตั้งค่า LINE Channel Access Token";
    }
    console.warn("[LINE Notification] No Channel Access Token — using stub console log");
    console.log(`[LINE stub] → ${lineId}: ${message}`);
    return null;
  }

  try {
    const response = await lineFetch("/v2/bot/message/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: lineId,
        messages: [
          {
            type: "text",
            text: message,
          },
        ],
      }),
    });

    if (!response?.ok) {
      console.error(`[LINE Notification] Failed to send LINE push: ${response?.status} - ${await response?.text()}`);
      return LINE_FAILED;
    }

    console.log(`[LINE Notification] Successfully sent push message to ${lineId}`);
    return null;
  } catch (err) {
    console.error("[LINE Notification] Error sending LINE push message:", err);
    return LINE_FAILED;
  }
}

async function sendViaSms(): Promise<SendResult> {
  // TODO: integrate with SMS gateway when SMS_API_KEY is configured
  console.warn("[SMS] not sent: no gateway is connected");
  return NO_GATEWAY;
}

async function sendViaEmail(): Promise<SendResult> {
  // TODO: integrate with SMTP when SMTP_HOST/SMTP_USER/SMTP_PASS are configured
  console.warn("[Email] not sent: no mail server is connected");
  return NO_GATEWAY;
}

// --- Choosing a channel, sending and logging ---

const CHANNEL_NAMES: Record<NotificationChannel, string> = { line: "LINE", sms: "SMS", email: "อีเมล" };

interface Recipient {
  id: string;
  name: string;
  lineId: string | null;
  isLineLinked: boolean;
  phone: string;
  email: string | null;
}

/** Customers without a known phone are stored as "-" (old paper contracts, anonymized customers). */
const hasPhone = (phone: string) => /\d/.test(phone);

/**
 * The LINE user id to push to. A handle such as "@somchai" that staff typed in
 * is not one: only an account the customer linked themselves can get messages.
 */
const linkedLineId = (c: Recipient) => (c.isLineLinked && c.lineId?.startsWith("U") ? c.lineId : null);

/** The preferred channel when the customer has it, else the first of LINE → SMS → email; null when none. */
function resolveChannel(preferred: NotificationChannel | undefined, customer: Recipient): NotificationChannel | null {
  const available: NotificationChannel[] = [];
  if (linkedLineId(customer)) available.push("line");
  if (hasPhone(customer.phone)) available.push("sms");
  if (customer.email) available.push("email");
  return preferred && available.includes(preferred) ? preferred : available[0] ?? null;
}

interface Delivery {
  success: boolean;
  /** Channels the message really went out on */
  channels: NotificationChannel[];
  attemptedChannels: NotificationChannel[];
  /** Why it was not sent; null when it was */
  error: string | null;
}

async function deliver(
  customer: Recipient,
  message: string,
  options: { preferred?: NotificationChannel; installmentId?: string } = {}
): Promise<Delivery> {
  const channel = resolveChannel(options.preferred, customer);
  if (!channel) {
    return { success: false, channels: [], attemptedChannels: [], error: "ลูกค้าไม่มีช่องทางติดต่อ" };
  }

  const failure =
    channel === "line"
      ? await sendViaLine(linkedLineId(customer)!, message)
      : channel === "sms"
        ? await sendViaSms()
        : await sendViaEmail();

  await prisma.notificationLog.create({
    data: {
      customerId: customer.id,
      installmentId: options.installmentId,
      channel,
      message,
      status: failure ? "failed" : "sent",
      sentAt: failure ? null : new Date(),
    },
  });

  return {
    success: !failure,
    channels: failure ? [] : [channel],
    attemptedChannels: [channel],
    error: failure && `${CHANNEL_NAMES[channel]}: ${failure}`,
  };
}

// --- Installment reminders ---

const reminderInclude = {
  contract: { include: { customer: true } },
  sale: { include: { customer: true, motorcycle: { select: { brand: true, model: true } } } },
} satisfies Prisma.InstallmentInclude;

type RemindableInstallment = Prisma.InstallmentGetPayload<{ include: typeof reminderInclude }>;

function reminderMessage(inst: RemindableInstallment, customerName: string, shop: string): string {
  const reference = inst.contract
    ? `สัญญาเลขที่ ${inst.contract.contractNumber}`
    : `การซื้อรถ ${inst.sale?.motorcycle.brand ?? ""} ${inst.sale?.motorcycle.model ?? ""}`.trim();
  const what = `เรียนคุณ ${customerName} ${reference} งวดที่ ${inst.installmentNumber}`;
  const amount = `${baht(remainingOf(inst))} บาท`;
  const dueDate = formatThaiDate(inst.dueDate);
  // Nobody is in arrears before the due date
  return inst.dueDate > todayInBangkok()
    ? `แจ้งเตือนค่างวดที่จะถึงกำหนด: ${what} จำนวนเงิน ${amount} จะครบกำหนดชำระวันที่ ${dueDate} — ${shop}`
    : `แจ้งยอดค้างชำระ: ${what} ยอดค้างชำระ ${amount} ครบกำหนดชำระวันที่ ${dueDate} หากชำระแล้วขออภัยมา ณ ที่นี้ — ${shop}`;
}

async function remind(inst: RemindableInstallment, preferred?: NotificationChannel): Promise<Delivery> {
  const customer = inst.contract?.customer ?? inst.sale?.customer;
  if (!customer) throw httpError(404, "ไม่พบลูกค้าของงวดนี้");
  return deliver(customer, reminderMessage(inst, customer.name, await shopName()), { preferred, installmentId: inst.id });
}

export async function sendInstallmentReminder(installmentId: string, preferredChannel?: NotificationChannel) {
  const installment = await prisma.installment.findUnique({
    where: { id: installmentId },
    include: reminderInclude,
  });
  if (!installment) throw httpError(404, "ไม่พบงวดนี้");

  if (installment.contract && !LIVE_CONTRACT_STATUSES.includes(installment.contract.status)) {
    throw httpError(409, "สัญญานี้ไม่อยู่ระหว่างผ่อน");
  }
  if (!installment.contract && installment.sale && !["active", "defaulted"].includes(installment.sale.status)) {
    throw httpError(409, "รายการขายนี้ไม่อยู่ระหว่างผ่อน");
  }
  if (installment.status === "paid" || remainingOf(installment) <= 0) {
    throw httpError(409, "งวดนี้ชำระครบแล้ว");
  }

  return remind(installment, preferredChannel);
}

/** Remind everyone with an overdue installment. One message per installment. */
export async function sendReminders(input: SendRemindersInput) {
  const overdue = await prisma.installment.findMany({
    where: {
      AND: [
        overdueInstallment(),
        input.customer_id
          ? { OR: [{ contract: { customerId: input.customer_id } }, { contractId: null, sale: { customerId: input.customer_id } }] }
          : {},
      ],
    },
    include: reminderInclude,
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
  });

  let sent = 0;
  const failures = new Map<string, number>();
  for (const installment of overdue) {
    const result = await remind(installment, input.channel);
    if (result.success) sent++;
    else failures.set(result.error!, (failures.get(result.error!) ?? 0) + 1);
  }

  return {
    data: {
      sent,
      failed: overdue.length - sent,
      failures: [...failures].map(([reason, count]) => ({ reason, count })),
    },
  };
}

// --- Notification logs ---

export async function getNotificationLogs(query: GetLogsQuery) {
  const where = {
    ...(query.customer_id ? { customerId: query.customer_id } : {}),
    ...(query.channel ? { channel: query.channel } : {}),
  };

  const [total, data] = await Promise.all([
    prisma.notificationLog.count({ where }),
    prisma.notificationLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        customer: { select: { id: true, name: true, phone: true } },
      },
    }),
  ]);

  return { data, total, page: query.page, pageSize: PAGE_SIZE };
}

// --- Greeting and receipt ---

export async function sendGreetingMessage(input: SendGreetingInput) {
  const customer = await prisma.customer.findUnique({
    where: { id: input.customer_id },
  });

  if (!customer) throw httpError(404, "ไม่พบลูกค้า");
  if (!linkedLineId(customer)) throw httpError(400, "ลูกค้ายังไม่ได้เชื่อมบัญชี LINE");

  const message = `สวัสดีคุณ ${customer.name}! ขอบคุณที่เชื่อมต่อบัญชี LINE กับ${await shopName()} ยินดีที่ได้ให้บริการครับ 🏍️`;
  const result = await deliver(customer, message, { preferred: "line" });
  if (!result.success) throw httpError(502, `ส่งข้อความไม่สำเร็จ (${result.error})`);

  return { success: true, message: "ส่งข้อความทักทายแล้ว" };
}

/** The receipt sent when a payment is approved, to whoever the tax invoice is made out to. */
export async function sendPaymentConfirmation(paymentId: string) {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      contract: { include: { customer: true } },
      installment: { include: reminderInclude },
      sale: { include: { customer: true, motorcycle: { select: { brand: true, model: true } } } },
      taxInvoices: { include: { customer: true }, orderBy: { createdAt: "desc" }, take: 1 },
      ...RECEIPT_OF_PAYMENT,
    },
  });
  if (!payment) return;

  const invoice = payment.taxInvoices[0];
  const receipt = receiptOf(payment);
  const contract = payment.contract ?? payment.installment?.contract;
  const sale = payment.sale ?? payment.installment?.sale;
  const customer = invoice?.customer ?? contract?.customer ?? sale?.customer;
  if (!customer) return;

  // As on the papers: with a receipt of its own, the tax invoice is no second one
  const invoiceNumber = invoice ? `เลขที่ ${invoice.invoiceNumber}` : "";
  const document = receipt
    ? `ใบเสร็จรับเงินเลขที่ ${receipt.receipt_number} ใบกำกับภาษี${invoiceNumber}`
    : `ใบเสร็จรับเงิน/ใบกำกับภาษี${invoiceNumber}`;
  const reference = contract
    ? `สัญญาเลขที่ ${contract.contractNumber}${payment.installment ? ` งวดที่ ${payment.installment.installmentNumber}` : ""}`
    : `การซื้อรถ ${sale?.motorcycle.brand ?? ""} ${sale?.motorcycle.model ?? ""}`.trim();

  const message =
    `${document}: เรียนคุณ ${customer.name} ` +
    `ร้านได้รับชำระเงินสำหรับ${reference} จำนวนเงิน ${baht(Number(payment.amount))} บาท ` +
    `วันที่ ${formatThaiDate(payment.paymentDate)} เรียบร้อยแล้ว ขอบคุณที่ใช้บริการครับ 🏍️ — ${await shopName()}`;

  await deliver(customer, message, { preferred: "line" });
}
