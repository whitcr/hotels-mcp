import { array, localized, number, object, unwrap } from "./mapper.helpers.js";

/** Words that describe the kind of place or the request, not which hotel it is. */
const RAW_GENERIC = ["готель", "готелю", "готеля", "готелі", "отель", "отеля", "отелю", "hotel", "спа", "spa", "в", "у", "на", "in", "the"];

const TRANSLIT: Record<string, string> = {
  a: "а", b: "б", c: "к", d: "д", e: "е", f: "ф", g: "г", h: "х", i: "и", j: "й", k: "к", l: "л", m: "м",
  n: "н", o: "о", p: "п", q: "к", r: "р", s: "с", t: "т", u: "у", v: "в", w: "в", x: "кс", y: "и", z: "з",
};

/** One alphabet for Ukrainian, Russian and Latin spellings, without quotes and punctuation. */
export function normalizeName(value: string): string {
  return value.toLowerCase()
    .replace(/ё/g, "е").replace(/ґ/g, "г").replace(/[іїы]/g, "и").replace(/є/g, "е").replace(/э/g, "е").replace(/ъ|ь|'|’|ʼ/g, "")
    .replace(/[a-z]/g, letter => TRANSLIT[letter] ?? letter)
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const GENERIC = new Set(RAW_GENERIC.map(normalizeName));

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length]!;
}

function tokenMatches(query: string, word: string): boolean {
  if (query === word) return true;
  if (query.length >= 4 && (word.startsWith(query) || query.startsWith(word) && word.length >= 4)) return true;
  const allowed = query.length >= 8 ? 2 : query.length >= 5 ? 1 : 0;
  return allowed > 0 && distance(query, word) <= allowed;
}

/** 0..1: how well a hotel name answers what the customer typed. 0 means it does not. */
export function nameScore(query: string, name: string): number {
  const wanted = normalizeName(query).split(" ").filter(Boolean);
  const meaningful = wanted.filter(word => !GENERIC.has(word));
  const tokens = meaningful.length ? meaningful : wanted;
  if (!tokens.length) return 0;
  const own = normalizeName(name);
  if (own === tokens.join(" ")) return 1;
  const words = own.split(" ").filter(Boolean);
  if (!tokens.every(token => words.some(word => tokenMatches(token, word)))) return 0;
  // A short exact name beats a long name that merely contains the words.
  return Math.max(0.5, 0.95 - Math.max(0, words.length - tokens.length) * 0.08);
}

export interface NamedHotel {
  id: number;
  name: string;
  propertyType?: string;
  cityId?: number;
  city?: string;
  address?: string;
  stars?: number;
  record: Record<string, unknown>;
}

/** Hotels of one city from the legacy hotel-info payload whose names fit the query, best first. */
export function matchHotelsByName(payload: unknown, query: string, language: string, limit = 5): { total: number; matches: NamedHotel[] } {
  const items = array(unwrap(payload));
  const matches: Array<NamedHotel & { score: number }> = [];
  for (const item of items) {
    const record = object(item);
    if (!record) continue;
    const id = number(record.hotel_id ?? record.id ?? record._id);
    const name = localized(record.hotel_name ?? record.name, language);
    if (id === undefined || !name) continue;
    const score = nameScore(query, name);
    if (score <= 0) continue;
    matches.push({
      score, id, name, record,
      propertyType: localized(record.hotel_type_name ?? record.hotel_type, language),
      cityId: number(record.city_id ?? record.cityId),
      city: localized(record.city_name ?? record.city, language),
      address: localized(record.address, language),
      stars: number(record.class ?? record.stars),
    });
  }
  matches.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
  return { total: items.length, matches: matches.slice(0, limit).map(({ score: _score, ...hotel }) => hotel) };
}
