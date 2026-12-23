import { confirm } from "@/lib/swal";

const digitsOf = (text: string) => text.replace(/\D/g, "");

/** Last digit of a 13-digit Thai ID card number is a checksum of the first twelve. */
export function idCardChecksumOk(id: string): boolean {
  if (!/^\d{13}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(id[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(id[12]);
}

/**
 * Ask about a typed ID card number whose last digit doesn't fit. True when there is
 * nothing to ask or the user confirms: old customers may really have such a number stored.
 */
export async function confirmIdCard(typed: string): Promise<boolean> {
  const id = digitsOf(typed);
  if (id.length !== 13 || idCardChecksumOk(id)) return true;
  return confirm({
    title: "เลขบัตรประชาชนอาจพิมพ์ผิด",
    text: `หลักสุดท้ายของเลข ${typed.trim()} ไม่ตรงสูตรตรวจเลขบัตร กรุณาเทียบกับบัตรอีกครั้ง`,
    confirmText: "ตรวจแล้ว บันทึกเลขนี้",
    cancelText: "กลับไปแก้",
    icon: "warning",
  });
}
