const DIGITS = ["", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
const PLACES = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"];

/** Below one million. `more`: something stands before it, so a last 1 reads เอ็ด */
function group(n: number, more: boolean): string {
  const digits = [...String(n)].map(Number);
  return digits
    .map((digit, i) => {
      const place = digits.length - 1 - i;
      if (digit === 0) return "";
      if (place === 1 && digit === 1) return "สิบ";
      if (place === 1 && digit === 2) return "ยี่สิบ";
      if (place === 0 && digit === 1 && (more || digits.length > 1)) return "เอ็ด";
      return DIGITS[digit]! + PLACES[place]!;
    })
    .join("");
}

function words(n: number, more = false): string {
  if (n < 1_000_000) return group(n, more);
  return `${words(Math.floor(n / 1_000_000), more)}ล้าน${group(n % 1_000_000, true)}`;
}

/** An amount as written out on Thai receipts: 10850.5 → หนึ่งหมื่นแปดร้อยห้าสิบบาทห้าสิบสตางค์ */
export function bahtText(amount: number): string {
  const satang = Math.round(Math.abs(amount) * 100);
  const [baht, rest] = [Math.floor(satang / 100), satang % 100];
  const text = [baht > 0 || rest === 0 ? `${baht === 0 ? "ศูนย์" : words(baht)}บาท` : "", rest > 0 ? `${words(rest)}สตางค์` : "ถ้วน"];
  return (amount < 0 && satang > 0 ? "ลบ" : "") + text.join("");
}
