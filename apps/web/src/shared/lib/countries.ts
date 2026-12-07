/**
 * Коды стран для выбора при вводе номера телефона (регистрация, вход).
 * Список небольшой, но покрывает РФ, СНГ и основные страны. Значение в
 * выпадающем списке — код страны (RU), по нему берём телефонный код (+7).
 */
export interface Country {
  /** ISO-код страны — уникальный ключ выпадающего списка */
  code: string;
  flag: string;
  dial: string;
  name: string;
}

export const COUNTRIES: Country[] = [
  { code: 'RU', flag: '🇷🇺', dial: '+7', name: 'Россия' },
  { code: 'KZ', flag: '🇰🇿', dial: '+7', name: 'Казахстан' },
  { code: 'BY', flag: '🇧🇾', dial: '+375', name: 'Беларусь' },
  { code: 'UA', flag: '🇺🇦', dial: '+380', name: 'Украина' },
  { code: 'UZ', flag: '🇺🇿', dial: '+998', name: 'Узбекистан' },
  { code: 'KG', flag: '🇰🇬', dial: '+996', name: 'Киргизия' },
  { code: 'TJ', flag: '🇹🇯', dial: '+992', name: 'Таджикистан' },
  { code: 'TM', flag: '🇹🇲', dial: '+993', name: 'Туркменистан' },
  { code: 'AM', flag: '🇦🇲', dial: '+374', name: 'Армения' },
  { code: 'AZ', flag: '🇦🇿', dial: '+994', name: 'Азербайджан' },
  { code: 'GE', flag: '🇬🇪', dial: '+995', name: 'Грузия' },
  { code: 'MD', flag: '🇲🇩', dial: '+373', name: 'Молдова' },
  { code: 'TR', flag: '🇹🇷', dial: '+90', name: 'Турция' },
  { code: 'DE', flag: '🇩🇪', dial: '+49', name: 'Германия' },
  { code: 'FR', flag: '🇫🇷', dial: '+33', name: 'Франция' },
  { code: 'IT', flag: '🇮🇹', dial: '+39', name: 'Италия' },
  { code: 'ES', flag: '🇪🇸', dial: '+34', name: 'Испания' },
  { code: 'GB', flag: '🇬🇧', dial: '+44', name: 'Великобритания' },
  { code: 'PL', flag: '🇵🇱', dial: '+48', name: 'Польша' },
  { code: 'US', flag: '🇺🇸', dial: '+1', name: 'США' },
  { code: 'CA', flag: '🇨🇦', dial: '+1', name: 'Канада' },
  { code: 'CN', flag: '🇨🇳', dial: '+86', name: 'Китай' },
  { code: 'IN', flag: '🇮🇳', dial: '+91', name: 'Индия' },
  { code: 'AE', flag: '🇦🇪', dial: '+971', name: 'ОАЭ' },
  { code: 'IL', flag: '🇮🇱', dial: '+972', name: 'Израиль' },
  { code: 'RS', flag: '🇷🇸', dial: '+381', name: 'Сербия' },
  { code: 'TH', flag: '🇹🇭', dial: '+66', name: 'Таиланд' },
];

export const dialOf = (code: string): string => COUNTRIES.find((c) => c.code === code)?.dial ?? '+7';

/** Подставить код страны в начало номера, сохранив уже набранные цифры. */
export function withDial(current: string, dial: string): string {
  const rest = current.replace(/^\s*\+\d+\s*/, '').trimStart();
  return rest ? `${dial} ${rest}` : `${dial} `;
}
