// Canonical form matches the server: 923xxxxxxxxx
export const normalizePhone = (input) => {
    let p = String(input).replace(/[\s\-()]/g, '').replace(/^\+/, '');
    if (!/^\d+$/.test(p)) return null;
    if (p.startsWith('03')) p = `92${p.slice(1)}`;
    return /^923\d{9}$/.test(p) ? p : null;
};
