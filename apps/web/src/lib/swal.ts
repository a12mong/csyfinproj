import type SwalType from "sweetalert2";
import type { SweetAlertOptions } from "sweetalert2";

// SweetAlert2 is about a quarter of what a page downloads before it can be used,
// and nothing on a page needs it until somebody presses something. So it comes
// by itself, shortly after the page is up.
let loading: Promise<typeof SwalType> | null = null;

function swal(): Promise<typeof SwalType> {
  loading ??= import("sweetalert2").then(
    (m) => m.default,
    (err) => {
      loading = null; // the line dropped: try again at the next press
      throw err;
    },
  );
  return loading;
}

if (typeof window !== "undefined") window.setTimeout(() => void swal().catch(() => {}), 1500);

// Titles always go through `titleText` (rendered as plain text). SweetAlert2
// renders `title` as HTML, and titles often contain user-entered names.
// Only the explicit `html` option of confirm() is rendered as HTML — callers
// must escape any user data they put there.

// ─── Base theme ──────────────────────────────────────────────────────────────

const theme: SweetAlertOptions = {
  confirmButtonColor: "#4f46e5", // primary-600
  cancelButtonColor: "#6b7280",  // gray-500
  buttonsStyling: true,
  customClass: {
    popup: "rounded-xl shadow-xl text-sm",
    title: "text-base font-semibold",
    confirmButton: "rounded-lg text-sm font-medium px-5 py-2.5",
    cancelButton: "rounded-lg text-sm font-medium px-5 py-2.5",
  },
};

const fire = async (options: SweetAlertOptions) => (await swal()).mixin(theme).fire(options);

// ─── Delete confirmation ──────────────────────────────────────────────────────

export async function confirmDelete(itemName = "รายการนี้"): Promise<boolean> {
  const result = await fire({
    titleText: "ยืนยันการลบ?",
    text: `"${itemName}" จะถูกลบอย่างถาวร`,
    icon: "warning",
    showCancelButton: true,
    confirmButtonText: "ลบ",
    cancelButtonText: "ยกเลิก",
    confirmButtonColor: "#dc2626", // red-600
    reverseButtons: true,
  });
  return result.isConfirmed;
}

// ─── Generic confirm ─────────────────────────────────────────────────────────

export async function confirm(options: {
  title: string;
  text?: string;
  html?: string;
  confirmText?: string;
  cancelText?: string;
  icon?: "warning" | "question" | "info";
}): Promise<boolean> {
  const result = await fire({
    titleText: options.title,
    text: options.text,
    html: options.html,
    icon: options.icon ?? "question",
    showCancelButton: true,
    confirmButtonText: options.confirmText ?? "ยืนยัน",
    cancelButtonText: options.cancelText ?? "ยกเลิก",
    reverseButtons: true,
    width: options.html ? "42em" : undefined,
  });
  return result.isConfirmed;
}

// ─── Success toast ────────────────────────────────────────────────────────────

export function toastSuccess(message: string): void {
  const options: SweetAlertOptions = {
    toast: true,
    position: "top-end",
    icon: "success",
    titleText: message,
    showConfirmButton: false,
    timer: 3000,
    timerProgressBar: true,
    customClass: {
      popup: "rounded-xl shadow-md text-sm",
    },
  };
  swal().then((s) => s.fire(options)).catch(() => {});
}

// ─── Error alert ─────────────────────────────────────────────────────────────

export function alertError(message: string): void {
  fire({
    titleText: "เกิดข้อผิดพลาด",
    text: message,
    icon: "error",
    confirmButtonText: "ตกลง",
  }).catch(() => window.alert(message)); // what went wrong is always told, even when the dialog can't be fetched
}

// ─── Info alert ──────────────────────────────────────────────────────────────

export function alertInfo(title: string, text?: string): void {
  fire({
    titleText: title,
    text,
    icon: "info",
    confirmButtonText: "ตกลง",
  }).catch(() => window.alert(text ? `${title}\n${text}` : title));
}

// ─── Amount prompt ───────────────────────────────────────────────────────────

/** Ask for a money amount. Resolves to the number, or null if cancelled. */
export async function promptAmount(options: {
  title: string;
  text?: string;
  confirmText?: string;
}): Promise<number | null> {
  const result = await fire({
    titleText: options.title,
    text: options.text,
    input: "number",
    inputAttributes: { min: "0.01", step: "0.01" },
    showCancelButton: true,
    confirmButtonText: options.confirmText ?? "ยืนยัน",
    cancelButtonText: "ยกเลิก",
    reverseButtons: true,
    inputValidator: (value) => {
      const n = Number(value);
      if (!value || !Number.isFinite(n) || n <= 0) return "กรุณาระบุยอดเงินที่มากกว่า 0";
      return null;
    },
  });
  if (!result.isConfirmed) return null;
  return Math.round(Number(result.value) * 100) / 100;
}

/** Ask why, before something is undone. Null = changed their mind. */
export async function promptReason(options: { title: string; text?: string; confirmText: string; placeholder?: string }): Promise<string | null> {
  const result = await fire({
    titleText: options.title,
    text: options.text,
    input: "text",
    inputPlaceholder: options.placeholder,
    inputAttributes: { maxlength: "500", "aria-label": "เหตุผล" },
    showCancelButton: true,
    confirmButtonText: options.confirmText,
    confirmButtonColor: "#dc2626", // red-600
    cancelButtonText: "กลับ",
    reverseButtons: true,
    inputValidator: (value) => (value.trim().length < 3 ? "กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร" : null),
  });
  return result.isConfirmed ? String(result.value).trim() : null;
}
