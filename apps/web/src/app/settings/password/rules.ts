/** Same rules as the API, plus the repeated entry. Null when the new password can be sent. */
export function newPasswordError(password: string, repeat: string): string | null {
  if (password.length < 8) return "รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร";
  if (password.trim() === "") return "รหัสผ่านต้องไม่เป็นช่องว่างทั้งหมด";
  if (password !== repeat) return "รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน";
  return null;
}
