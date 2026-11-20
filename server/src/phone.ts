// Canonical form: 923xxxxxxxxx. Accepts 03xxxxxxxxx, 923xxxxxxxxx, +923xxxxxxxxx.
export function normalizePhone(input: string): string | null {
  let p = input.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  if (!/^\d+$/.test(p)) return null;
  if (p.startsWith('03')) p = `92${p.slice(1)}`;
  return /^923\d{9}$/.test(p) ? p : null;
}
