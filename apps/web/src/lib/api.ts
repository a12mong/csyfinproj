import { getUser, removeUser } from "./auth";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1";

/** What the API adds to a refused form: messages per field. */
export interface ApiErrorDetails {
  formErrors?: string[];
  fieldErrors?: Record<string, string[] | undefined>;
  [key: string]: unknown;
}

/** Error thrown by apiFetch; carries the HTTP status code. */
export class ApiError extends Error {
  status: number;
  details?: ApiErrorDetails;
  constructor(message: string, status: number, details?: ApiErrorDetails) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

const FIELD_LABELS: Record<string, string> = {
  name: "ชื่อ",
  phone: "เบอร์โทร",
  email: "อีเมล",
  address: "ที่อยู่",
  username: "ชื่อผู้ใช้",
  password: "รหัสผ่าน",
  id_card_number: "เลขบัตรประชาชน",
  chassis_number: "เลขตัวถัง",
  engine_number: "เลขเครื่องยนต์",
  model: "รุ่น",
  color: "สี",
  year: "ปี",
  sku: "รหัสสินค้า",
  price: "ราคา",
  cost_price: "ราคาทุน",
  selling_price: "ราคาขาย",
  stock_qty: "จำนวนในสต็อก",
  amount: "จำนวนเงิน",
  late_fee_amount: "ค่าปรับ",
  payment_date: "วันที่ชำระ",
  payment_channel: "ช่องทางชำระ",
  total_price: "ราคาขาย",
  discount_amount: "ส่วนลด",
  down_payment: "เงินดาวน์",
  commission_amount: "ค่าคอมมิชชัน",
  withheld_tax: "ภาษีหัก ณ ที่จ่าย",
  transfer_fee: "ฝากค่าโอนเล่ม",
  finance_company_name: "บริษัทไฟแนนซ์",
  start_date: "วันที่เริ่มสัญญา",
  first_due_date: "วันครบกำหนดงวดแรก",
  interest_rate: "อัตราดอกเบี้ย",
  num_installments: "จำนวนงวด",
  total_principal: "ยอดจัด",
  supplier_name: "ผู้ขาย",
  received_date: "วันที่รับสินค้า",
  invoice_number: "เลขที่ใบกำกับภาษี",
  invoice_date: "วันที่ในใบกำกับภาษี",
  due_date: "วันครบกำหนดชำระ",
  supplier_doc_number: "เลขที่ใบส่งของ",
  expected_count: "จำนวนคันบนใบส่งของ",
  vat_rate: "อัตรา VAT",
  notes: "หมายเหตุ",
  lines: "รายการ",
  counted: "ยอดที่นับได้",
  reason: "เหตุผล",
  date: "วันที่",
};

const isThai = (text: string) => /[ก-๙]/.test(text);

/** A form refusal says only "Validation failed": name the first field instead. */
function errorMessage(message: string, status: number, details?: ApiErrorDetails): string {
  if (status !== 400 || isThai(message)) return message;
  const [field, messages] = Object.entries(details?.fieldErrors ?? {}).find(([, m]) => m?.length) ?? [];
  if (field) {
    const text = messages!.find(isThai) ?? "ข้อมูลไม่ถูกต้อง";
    return `${FIELD_LABELS[field] ?? field}: ${text}`;
  }
  return details?.formErrors?.find(isThai) ?? message;
}

// Pages that work without a sign-in
const PUBLIC_PATHS = ["/login", "/customers/link-line", "/privacy-policy", "/terms-of-use"];

/** The session ended: forget the user and what was cached for them, and ask to sign in again. */
function endSession(): void {
  if (typeof window === "undefined") return;
  const path = window.location.pathname;
  if (PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) return;
  // Already signed out: a late answer to an earlier request needs no message
  if (!getUser()) return;
  removeUser();
  sessionStorage.clear();
  window.location.assign("/login?expired=1");
}

/**
 * What to say when no answer came: the connection is down, or the server is
 * starting again. Something that was being saved may have been saved all the same.
 */
export function noAnswerMessage(method = "GET"): string {
  return method === "GET"
    ? "ติดต่อระบบไม่ได้ กรุณารอสักครู่แล้วลองใหม่"
    : "ติดต่อระบบไม่ได้ กรุณาตรวจก่อนว่ารายการนี้บันทึกไปแล้วหรือยัง แล้วค่อยลองใหม่";
}

/** The web server in front answers with these while the API is starting again */
const NO_ANSWER = [502, 503, 504];

/** The error for a response that is not ok, with the end of the session handled. */
export async function apiErrorFrom(res: Response, method?: string): Promise<ApiError> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; details?: ApiErrorDetails };
  if (res.status === 401) endSession();
  const message =
    body.error ||
    (NO_ANSWER.includes(res.status) ? noAnswerMessage(method) : res.statusText) ||
    "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่";
  return new ApiError(errorMessage(message, res.status, body.details), res.status, body.details);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, { ...options, credentials: "include" });
  } catch (err) {
    // Called off by the page itself
    if (options.signal?.aborted) throw err;
    throw new ApiError(noAnswerMessage(options.method), 0);
  }
  if (!res.ok) throw await apiErrorFrom(res, options.method);
  return res.json();
}

/** POST a form that carries a file: apiFetch always sends JSON. */
export function postForm<T>(path: string, form: FormData): Promise<T> {
  return request<T>(path, { method: "POST", body: form });
}

/**
 * POST a form that can carry a slip. The API reads the same fields from JSON, or
 * with a slip from the part `data` of a multipart body.
 */
export async function postWithSlip<T>(path: string, data: unknown, slip: File | null): Promise<T> {
  if (!slip) return apiFetch<T>(path, { method: "POST", body: JSON.stringify(data) });
  const form = new FormData();
  form.append("data", JSON.stringify(data));
  form.append("slip_image", slip);
  return postForm<T>(path, form);
}

export function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  return request<T>(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });
}
