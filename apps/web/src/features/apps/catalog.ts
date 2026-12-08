/** Каталог сервисов. how: web — официальная веб-версия; api — интеграция с чатами в работе. */
export interface CatalogApp {
  id: string;
  name: string;
  cat: string;
  desc: string;
  url: string;
  how: 'web' | 'api' | 'sunnet';
  pop: number;
  tags: string;
  color: [string, string];
}

export const CATEGORIES: { id: string; label: string }[] = [
  { id: 'chat', label: 'Общение' },
  { id: 'social', label: 'Соцсети' },
  { id: 'video', label: 'Видео' },
];

// Только сервисы, которые в РФ открываются здесь без VPN: мессенджеры, соцсети и YouTube.
// Больше в каталоге ничего нет — так просил владелец.
export const CATALOG: CatalogApp[] = [
  { id: 'telegram', name: 'Telegram', cat: 'chat', desc: 'Мессенджер — чаты прямо в Sunnet', url: 'https://web.telegram.org', how: 'api', pop: 99, tags: 'телеграм чаты', color: ['#4aa3ff', '#2f78f0'] },
  { id: 'whatsapp', name: 'WhatsApp', cat: 'chat', desc: 'Мессенджер — чаты прямо в Sunnet', url: 'https://web.whatsapp.com', how: 'api', pop: 98, tags: 'ватсап вотсап', color: ['#3fc84f', '#1faa3a'] },
  { id: 'max', name: 'MAX', cat: 'chat', desc: 'Российский мессенджер', url: 'https://max.ru', how: 'web', pop: 95, tags: 'макс мах', color: ['#4aa3ff', '#2f78f0'] },
  { id: 'discord', name: 'Discord', cat: 'chat', desc: 'Серверы и голосовые каналы', url: 'https://discord.com/app', how: 'web', pop: 90, tags: 'дискорд', color: ['#7b8cff', '#5865f2'] },
  { id: 'instagram', name: 'Instagram', cat: 'social', desc: 'Фото, истории и Reels', url: 'https://www.instagram.com', how: 'web', pop: 97, tags: 'инстаграм инста', color: ['#ff7aa8', '#e23a7a'] },
  { id: 'x', name: 'X (Twitter)', cat: 'social', desc: 'Лента и новости', url: 'https://x.com', how: 'web', pop: 88, tags: 'твиттер x икс', color: ['#2a2a2e', '#000000'] },
  { id: 'facebook', name: 'Facebook', cat: 'social', desc: 'Соцсеть', url: 'https://www.facebook.com', how: 'web', pop: 80, tags: 'фейсбук фб', color: ['#4a8cff', '#1877f2'] },
  { id: 'tiktok', name: 'TikTok', cat: 'social', desc: 'Короткие видео', url: 'https://www.tiktok.com', how: 'web', pop: 92, tags: 'тикток', color: ['#2a2a2e', '#000000'] },
  { id: 'youtube', name: 'YouTube', cat: 'video', desc: 'Видео и трансляции', url: 'https://www.youtube.com', how: 'web', pop: 95, tags: 'ютуб', color: ['#ff6a5c', '#ff0000'] },
];
