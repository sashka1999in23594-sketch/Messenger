/**
 * Отпечаток среды для привязки сеанса: четыре коротких хэша (браузер, холст, видеокарта,
 * часовой пояс). Украденная cookie на другом компьютере не совпадёт — сервер закроет сеанс.
 */
async function short(text: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(h).slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function canvasMark(): string {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 40;
  const g = c.getContext('2d');
  if (!g) return '';
  g.font = '18px sans-serif';
  g.fillStyle = '#1d6fff';
  g.fillRect(4, 4, 60, 20);
  g.fillStyle = 'rgba(255,120,0,.7)';
  g.fillText('Sunnet ☀ жлЪ', 6, 24);
  return c.toDataURL();
}

function webglMark(): string {
  const g = document.createElement('canvas').getContext('webgl');
  if (!g) return '';
  const info = g.getExtension('WEBGL_debug_renderer_info');
  const mark = [info ? g.getParameter(info.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER), g.getParameter(g.MAX_TEXTURE_SIZE)].join('|');
  g.getExtension('WEBGL_lose_context')?.loseContext();
  return mark;
}

export async function environmentMark(): Promise<string> {
  // Номер версии браузера меняется при обновлениях — в отпечаток не входит
  const ua = navigator.userAgent.replace(/[\d.]+/g, '');
  return (await Promise.all([ua, canvasMark(), webglMark(), Intl.DateTimeFormat().resolvedOptions().timeZone].map(short))).join('.');
}
