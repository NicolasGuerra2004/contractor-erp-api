export function parsePositiveInt(term: string): number | null {
  if (!/^\d+$/.test(term)) return null;
  const value = Number(term);
  return value >= 1 && value <= 2147483647 ? value : null;
}
