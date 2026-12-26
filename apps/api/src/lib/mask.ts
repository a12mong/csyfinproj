// Personal data shown to people who may not see all of it (PDPA).

export function maskIdCard(id: string): string {
  if (!id || id.length < 6) return "*".repeat(id?.length ?? 0);
  return id.slice(0, 2) + "*".repeat(id.length - 5) + id.slice(-3);
}

export function maskPhone(phone: string): string {
  const digits = phone ?? "";
  if (digits.length < 5) return "*".repeat(digits.length);
  return digits.slice(0, 3) + "***" + digits.slice(-3);
}

export function maskEmail(email: string): string {
  const [local, domain] = (email ?? "").split("@");
  if (!domain) return "***";
  return (local ?? "").slice(0, 2) + "***@" + domain;
}
