import qrcode from 'qrcode-generator';

export const challengeUrl = (origin: string, id: string) =>
  new URL('/challenge/' + encodeURIComponent(id), origin).href;
export function recoveryUrl(origin: string, token: string) {
  const url = new URL('/workshop', origin);
  url.searchParams.set('recover', token);
  return url.href;
}
export function recoveryToken(input: string): string {
  const value = input.trim();
  if (/^[\w-]+$/.test(value)) return value;
  try {
    const url = new URL(value, 'https://arena.invalid');
    const token = url.searchParams.get('recover');
    if (/^https?:$/.test(url.protocol) && url.pathname === '/workshop' && token && /^[\w-]+$/.test(token))
      return token;
  } catch {
    /* Show the same actionable message for each malformed link. */
  }
  throw new Error('请粘贴完整的恢复链接或恢复码。');
}
const escapeXml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
export function qrPoster(url: string, title: string, privateCard = false) {
  const qr = qrcode(0, 'M');
  qr.addData(new URL(url).href);
  qr.make();
  const n = qr.getModuleCount(),
    unit = Math.floor(240 / (n + 8));
  const size = (n + 8) * unit,
    left = (320 - size) / 2;
  let dots = '';
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (qr.isDark(y, x)) dots += 'M' + x + ' ' + y + 'h1v1h-1z';
    }
  const label = Array.from(title).slice(0, 16).join('');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="390" viewBox="0 0 320 390">' +
    '<rect width="320" height="390" rx="6" fill="#1f241d"/><g font-family="sans-serif">' +
    '<text x="22" y="32" fill="#e3fa75" font-size="14" font-weight="bold">RICOCHET LAB</text>' +
    '<text x="22" y="65" fill="#f5f3df" font-size="17">' +
    escapeXml(label) +
    '</text>' +
    '<rect x="' +
    left +
    '" y="86" width="' +
    size +
    '" height="' +
    size +
    '" fill="white"/>' +
    '<path transform="translate(' +
    (left + 4 * unit) +
    ' ' +
    (86 + 4 * unit) +
    ') scale(' +
    unit +
    ')" fill="#111510" shape-rendering="crispEdges" d="' +
    dots +
    '"/>' +
    '<text x="22" y="356" fill="#f5f3df" font-size="14">' +
    (privateCard ? '私人备份 · 请勿转发' : '扫描名片，进入好友挑战') +
    '</text><text x="22" y="376" fill="#adb3a3" font-size="10">' +
    (privateCard ? 'PILOT RECOVERY' : 'FRIEND CHALLENGE') +
    '</text></g></svg>';
  return { svg, dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) };
}
export async function posterPng(dataUrl: string): Promise<Blob> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.width * 3;
  canvas.height = img.height * 3;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('此设备无法生成 PNG，请下载 SVG。');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG 导出失败'))), 'image/png'),
  );
}
export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
