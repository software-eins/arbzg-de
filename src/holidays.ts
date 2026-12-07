/**
 * Statutory German public holidays for all 16 Bundesländer (`DE-BW` .. `DE-TH`)
 * plus nationwide `DE` and regional Bavarian holidays (`Augsburger Hohes Friedensfest`,
 * `Mariä Himmelfahrt` in predominantly Catholic municipalities).
 *
 * Verified against the German holiday calendar (Python `holidays==0.68`, 2000–2040)
 * and zeitstrom's configurable regional/custom holiday IDs.
 */

import { addDays, easterSunday, formatDate, parseDate, weekday } from "./calendar.ts";
import type {
  GermanStateCode,
  HolidayConfig,
  ShortStateCode,
  StateInput,
  ZeitstromCustomHolidayId,
} from "./types.ts";

export interface HolidayEntry {
  date: string;
  name: string;
  scope: "nationwide" | "state" | "regional" | "custom";
  legal: boolean;
}

const VALID_SHORT_STATES = new Set<ShortStateCode>([
  "BW",
  "BY",
  "BE",
  "BB",
  "HB",
  "HH",
  "HE",
  "MV",
  "NI",
  "NW",
  "RP",
  "SL",
  "SN",
  "ST",
  "SH",
  "TH",
]);

export const STATE_NAMES: Record<GermanStateCode, string> = {
  DE: "Nur bundesweite Feiertage",
  "DE-BW": "Baden-Württemberg",
  "DE-BY": "Bayern",
  "DE-BE": "Berlin",
  "DE-BB": "Brandenburg",
  "DE-HB": "Bremen",
  "DE-HH": "Hamburg",
  "DE-HE": "Hessen",
  "DE-MV": "Mecklenburg-Vorpommern",
  "DE-NI": "Niedersachsen",
  "DE-NW": "Nordrhein-Westfalen",
  "DE-RP": "Rheinland-Pfalz",
  "DE-SL": "Saarland",
  "DE-SN": "Sachsen",
  "DE-ST": "Sachsen-Anhalt",
  "DE-SH": "Schleswig-Holstein",
  "DE-TH": "Thüringen",
};

const ZEITSTROM_CUSTOM_HOLIDAYS: Record<
  ZeitstromCustomHolidayId,
  { name: string; defaultLegal: boolean }
> = {
  "date-8-8": { name: "Augsburger Hohes Friedensfest", defaultLegal: true },
  "date-8-15": { name: "Mariä Himmelfahrt", defaultLegal: true },
  "date-12-24": { name: "Heiliger Abend", defaultLegal: false },
  "date-12-31": { name: "Silvester", defaultLegal: false },
  "easter-48-days-before": { name: "Rosenmontag", defaultLegal: false },
  "easter-47-days-before": { name: "Faschingsdienstag", defaultLegal: false },
};

export function normalizeStateCode(input: StateInput): GermanStateCode {
  if (!input) return "DE";
  const upper = input.trim().toUpperCase();
  if (upper === "DE") return "DE";
  const withoutPrefix = upper.startsWith("DE-") ? upper.slice(3) : upper;
  if (VALID_SHORT_STATES.has(withoutPrefix as ShortStateCode)) {
    return `DE-${withoutPrefix}` as GermanStateCode;
  }
  throw new Error(`Unsupported German state code: ${input}`);
}

export function extractShortState(state: GermanStateCode): ShortStateCode | null {
  return state === "DE" ? null : (state.slice(3) as ShortStateCode);
}

/** Buß- und Bettag: Wednesday before Nov 23 (between Nov 16 and Nov 22). */
export function repentanceDay(year: number): string {
  validateYear(year);
  const nov23 = formatDate(year, 11, 23);
  const wd = weekday(nov23); // Mon=0, Tue=1, Wed=2, Thu=3, Fri=4, Sat=5, Sun=6
  const delta = wd >= 3 ? wd - 2 : wd + 5;
  return addDays(nov23, -delta);
}

function validateYear(year: number): void {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) {
    throw new Error(`Unsupported year (expected integer 1900..2200): ${String(year)}`);
  }
}

function addEntry(
  map: Map<string, HolidayEntry>,
  date: string,
  name: string,
  scope: HolidayEntry["scope"],
  legal = true,
): void {
  if (!map.has(date)) {
    map.set(date, { date, name, scope, legal });
  }
}

export function getGermanHolidaysForYear(year: number, config: HolidayConfig = {}): HolidayEntry[] {
  validateYear(year);
  const stateCode = normalizeStateCode(config.state);
  const short = extractShortState(stateCode);
  const map = new Map<string, HolidayEntry>();
  const easter = easterSunday(year);

  // 1. Bundesweite Feiertage (alle Bundesländer)
  addEntry(map, formatDate(year, 1, 1), "Neujahr", "nationwide");
  addEntry(map, addDays(easter, -2), "Karfreitag", "nationwide");
  addEntry(map, addDays(easter, 1), "Ostermontag", "nationwide");
  addEntry(map, formatDate(year, 5, 1), "Erster Mai", "nationwide");
  addEntry(map, addDays(easter, 39), "Christi Himmelfahrt", "nationwide");
  addEntry(map, addDays(easter, 50), "Pfingstmontag", "nationwide");
  addEntry(map, formatDate(year, 10, 3), "Tag der Deutschen Einheit", "nationwide");
  if (year === 2017) {
    // 500. Reformationsjubiläum war einmalig bundesweit gesetzlicher Feiertag
    addEntry(map, formatDate(year, 10, 31), "Reformationstag", "nationwide");
  }
  addEntry(map, formatDate(year, 12, 25), "Erster Weihnachtstag", "nationwide");
  addEntry(map, formatDate(year, 12, 26), "Zweiter Weihnachtstag", "nationwide");

  // 2. Bundesland-spezifische gesetzliche Feiertage (Parität mit `holidays==0.68`, ab 2017+)
  if (short === "BW" || short === "BY" || short === "ST") {
    addEntry(map, formatDate(year, 1, 6), "Heilige Drei Könige", "state");
  }
  if (short === "BE" && year >= 2019) {
    addEntry(map, formatDate(year, 3, 8), "Internationaler Frauentag", "state");
  }
  if (short === "MV" && year >= 2023) {
    addEntry(map, formatDate(year, 3, 8), "Internationaler Frauentag", "state");
  }
  if (short === "BE") {
    if (year === 2020) {
      addEntry(
        map,
        formatDate(2020, 5, 8),
        "75. Jahrestag der Befreiung vom Nationalsozialismus und der Beendigung des Zweiten Weltkriegs in Europa",
        "state",
      );
    } else if (year === 2025) {
      addEntry(
        map,
        formatDate(2025, 5, 8),
        "80. Jahrestag der Befreiung vom Nationalsozialismus und der Beendigung des Zweiten Weltkriegs in Europa",
        "state",
      );
    } else if (year === 2028) {
      addEntry(map, formatDate(2028, 6, 17), "75. Jahrestag des Aufstandes vom 17. Juni 1953", "state");
    }
  }
  if (short === "BB") {
    addEntry(map, easter, "Ostersonntag", "state");
    addEntry(map, addDays(easter, 49), "Pfingstsonntag", "state");
  }
  if (short === "BW" || short === "BY" || short === "HE" || short === "NW" || short === "RP" || short === "SL") {
    addEntry(map, addDays(easter, 60), "Fronleichnam", "state");
  }
  if (short === "SL") {
    addEntry(map, formatDate(year, 8, 15), "Mariä Himmelfahrt", "state");
  }
  if (short === "TH" && year >= 2019) {
    addEntry(map, formatDate(year, 9, 20), "Weltkindertag", "state");
  }
  if (
    short === "BB" ||
    short === "MV" ||
    short === "SN" ||
    short === "ST" ||
    short === "TH" ||
    ((short === "HB" || short === "HH" || short === "NI" || short === "SH") && year >= 2018)
  ) {
    addEntry(map, formatDate(year, 10, 31), "Reformationstag", "state");
  }
  if (short === "BW" || short === "BY" || short === "NW" || short === "RP" || short === "SL") {
    addEntry(map, formatDate(year, 11, 1), "Allerheiligen", "state");
  }
  if (short === "SN") {
    addEntry(map, repentanceDay(year), "Buß- und Bettag", "state");
  }

  // 3. Regionale Feiertage Bayern (Art. 1 BayFTG)
  if (config.augsburgerFriedensfest && (short === "BY" || short === null)) {
    addEntry(map, formatDate(year, 8, 8), "Augsburger Hohes Friedensfest", "regional");
  }
  if (config.mariaHimmelfahrt && (short === "BY" || short === null)) {
    addEntry(map, formatDate(year, 8, 15), "Mariä Himmelfahrt", "regional");
  }

  // 4. Optionale individuelle Feiertage (wie zeitstrom `custom_holidays`)
  for (const item of config.customHolidays ?? []) {
    if ("id" in item) {
      const def = ZEITSTROM_CUSTOM_HOLIDAYS[item.id];
      if (!def) {
        throw new Error(`Unsupported custom holiday id: ${String(item.id)}`);
      }
      const legal = item.legal ?? def.defaultLegal;
      if (item.id === "date-8-8") addEntry(map, formatDate(year, 8, 8), def.name, "custom", legal);
      if (item.id === "date-8-15") addEntry(map, formatDate(year, 8, 15), def.name, "custom", legal);
      if (item.id === "date-12-24") addEntry(map, formatDate(year, 12, 24), def.name, "custom", legal);
      if (item.id === "date-12-31") addEntry(map, formatDate(year, 12, 31), def.name, "custom", legal);
      if (item.id === "easter-48-days-before") addEntry(map, addDays(easter, -48), def.name, "custom", legal);
      if (item.id === "easter-47-days-before") addEntry(map, addDays(easter, -47), def.name, "custom", legal);
    } else {
      const trimmedDate = item.date.trim();
      const parsed = parseDate(trimmedDate);
      if (parsed.year === year) {
        addEntry(map, trimmedDate, item.name.trim() || "Benutzerdefinierter Feiertag", "custom", item.legal ?? true);
      }
    }
  }

  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function createHolidayLookup(
  config: HolidayConfig = {},
  options: { legalOnly?: boolean } = {},
): (dateStr: string) => string | null {
  // Eagerly validate state & customHolidays so invalid configs fail fast even on empty timelines
  normalizeStateCode(config.state);
  for (const item of config.customHolidays ?? []) {
    if ("id" in item) {
      if (!ZEITSTROM_CUSTOM_HOLIDAYS[item.id]) {
        throw new Error(`Unsupported custom holiday id: ${String(item.id)}`);
      }
    } else {
      parseDate(item.date.trim());
    }
  }

  const legalOnly = options.legalOnly ?? true;
  const cache = new Map<number, Map<string, HolidayEntry>>();

  function yearMap(year: number): Map<string, HolidayEntry> {
    let entryMap = cache.get(year);
    if (!entryMap) {
      entryMap = new Map(getGermanHolidaysForYear(year, config).map((entry) => [entry.date, entry]));
      cache.set(year, entryMap);
    }
    return entryMap;
  }

  return (dateStr: string): string | null => {
    const { year } = parseDate(dateStr);
    const hit = yearMap(year).get(dateStr);
    if (!hit) return null;
    if (legalOnly && !hit.legal) return null;
    return hit.name;
  };
}

export function getCustomHolidayLabel(id: ZeitstromCustomHolidayId): string {
  const def = ZEITSTROM_CUSTOM_HOLIDAYS[id];
  if (!def) {
    throw new Error(`Unsupported custom holiday id: ${String(id)}`);
  }
  return def.name;
}
