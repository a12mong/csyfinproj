// Money is added up in satang, whole numbers, so that no satang is lost or made up.

export const satang = (n: unknown) => Math.round(Number(n ?? 0) * 100);

export function sumOf<T>(rows: readonly T[], pick: (row: T) => unknown): number {
  return rows.reduce((sum, row) => sum + satang(pick(row)), 0) / 100;
}
