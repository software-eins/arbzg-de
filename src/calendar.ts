/**
 * Pure date, ISO week, Easter, and Europe/Berlin elapsed-time arithmetic:
 * - Naive local datetimes are interpreted in `Europe/Berlin` with `fold=0`.
 * - Ambiguous autumn DST times (02:00..02:59) resolve to CEST (+02:00, first occurrence).
 * - Non-existent spring DST times (02:00..02:59) resolve via pre-switch offset CET (+01:00).
 * - All durations, rest periods, and night shares use elapsed UTC seconds.
 */

export const ONE_DAY_SECONDS = 86_400;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAIVE_DT_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const OFFSET_DT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?([Zz]|[+-]\d{2}:?\d{2})$/;

const WEEKDAYS_SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;
const MONTH_NAMES = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
] as const;

export interface ParsedDate {
  year: number;
  month: number;
  day: number;
}

export interface ParsedDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

/** Safe UTC ms for any Gregorian year (avoids JS Date.UTC 0..99 -> 1900..1999 quirk). */
function utcMillis(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, 0);
  return d.getTime();
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] ?? 30;
}

export function parseDate(value: string): ParsedDate {
  const match = DATE_RE.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid ISO date (expected YYYY-MM-DD): ${value}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new Error(`Out-of-range calendar date: ${value}`);
  }
  return { year, month, day };
}

export function formatDate(year: number, month: number, day: number): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/** Days since 1970-01-01 (proleptic Gregorian, UTC midnight). */
export function dateToDayNumber(dateStr: string): number {
  const { year, month, day } = parseDate(dateStr);
  return Math.floor(utcMillis(year, month, day) / 86_400_000);
}

export function dayNumberToDate(dayNum: number): string {
  const d = new Date(dayNum * 86_400_000);
  return formatDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(dateStr: string, deltaDays: number): string {
  return dayNumberToDate(dateToDayNumber(dateStr) + deltaDays);
}

export function daysBetween(firstDate: string, lastDate: string): number {
  return dateToDayNumber(lastDate) - dateToDayNumber(firstDate);
}

/** Mon = 0 .. Sun = 6 (matches Python `date.weekday()`). */
export function weekday(dateStr: string): number {
  const { year, month, day } = parseDate(dateStr);
  const jsDay = new Date(utcMillis(year, month, day)).getUTCDay(); // Sun=0..Sat=6
  return (jsDay + 6) % 7;
}

export function isSaturday(dateStr: string): boolean {
  return weekday(dateStr) === 5;
}

export function isSunday(dateStr: string): boolean {
  return weekday(dateStr) === 6;
}

export function isWorkday(dateStr: string, holidayLookup: (day: string) => string | null): boolean {
  return weekday(dateStr) < 6 && holidayLookup(dateStr) === null;
}

export function isoWeekBounds(dateStr: string): readonly [string, string] {
  const wd = weekday(dateStr);
  const monday = addDays(dateStr, -wd);
  const sunday = addDays(monday, 6);
  return [monday, sunday];
}

export function isoWeekId(dateStr: string): string {
  const [monday] = isoWeekBounds(dateStr);
  const thursday = addDays(monday, 3);
  const { year: isoYear } = parseDate(thursday);
  const jan4 = formatDate(isoYear, 1, 4);
  const [week1Monday] = isoWeekBounds(jan4);
  const weekNum = Math.floor(daysBetween(week1Monday, monday) / 7) + 1;
  return `${pad4(isoYear)}-W${pad2(weekNum)}`;
}

export function monthBounds(dateStr: string): readonly [string, string] {
  const { year, month } = parseDate(dateStr);
  return [formatDate(year, month, 1), formatDate(year, month, daysInMonth(year, month))];
}

export function monthId(dateStr: string): string {
  const { year, month } = parseDate(dateStr);
  return `${pad4(year)}-${pad2(month)}`;
}

export function yearBounds(year: number): readonly [string, string] {
  return [formatDate(year, 1, 1), formatDate(year, 12, 31)];
}

export function sundaysInYear(year: number): number {
  const jan1 = formatDate(year, 1, 1);
  const firstSundayOffset = (6 - weekday(jan1) + 7) % 7;
  const firstSunday = addDays(jan1, firstSundayOffset);
  return Math.floor(daysBetween(firstSunday, formatDate(year, 12, 31)) / 7) + 1;
}

/** Meeus/Jones/Butcher Gregorian Easter Sunday calculation. */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return formatDate(year, month, day);
}

function lastSundayOfMonth(year: number, month: number): number {
  const lastDay = daysInMonth(year, month);
  const wd = weekday(formatDate(year, month, lastDay)); // Mon=0..Sun=6
  const back = (wd + 1) % 7; // Sun=6 -> 0, Mon=0 -> 1, Sat=5 -> 6
  return lastDay - back;
}

function dstBoundsForYear(year: number): { springMonth: number; springDay: number; autumnMonth: number; autumnDay: number } {
  if (year === 1980) {
    // 1980 German DST started 1st Sunday of April (1980-04-06) and ended last Sunday of September (1980-09-28)
    return { springMonth: 4, springDay: 6, autumnMonth: 9, autumnDay: lastSundayOfMonth(1980, 9) };
  }
  const autumnMonth = year >= 1996 ? 10 : 9;
  return {
    springMonth: 3,
    springDay: lastSundayOfMonth(year, 3),
    autumnMonth,
    autumnDay: lastSundayOfMonth(year, autumnMonth),
  };
}

/**
 * Europe/Berlin UTC offset in seconds with `fold=0` semantics for naive local times.
 * Matches Python `zoneinfo.ZoneInfo("Europe/Berlin")` (`fold=0`) for EU DST rules (1980+).
 */
export function berlinOffsetSecondsFold0(year: number, month: number, day: number, hour: number): number {
  if (year < 1980) {
    return 3600;
  }
  const { springMonth, springDay, autumnMonth, autumnDay } = dstBoundsForYear(year);
  if (month > springMonth && month < autumnMonth) {
    return 7200;
  }
  if (month === springMonth) {
    if (day > springDay || (day === springDay && hour >= 3)) {
      return 7200;
    }
    return 3600;
  }
  if (month === autumnMonth) {
    if (day < autumnDay || (day === autumnDay && hour < 3)) {
      return 7200;
    }
    return 3600;
  }
  return 3600;
}

function parseOffsetSeconds(token: string, raw: string): number {
  if (token === "Z" || token === "z") return 0;
  const sign = token.startsWith("-") ? -1 : 1;
  const digits = token.slice(1).replace(":", "");
  const hours = Number(digits.slice(0, 2));
  const mins = Number(digits.slice(2, 4));
  if (hours > 23 || mins > 59) {
    throw new Error(`Invalid timezone offset in datetime: ${raw}`);
  }
  return sign * (hours * 3600 + mins * 60);
}

function epochSecondsToBerlinNaive(epochSec: number): ParsedDateTime {
  const approxDate = new Date(epochSec * 1000);
  const y = approxDate.getUTCFullYear();
  let offset = 3600;
  if (y >= 1980) {
    const { springMonth, springDay, autumnMonth, autumnDay } = dstBoundsForYear(y);
    const springUtc = Math.floor(utcMillis(y, springMonth, springDay, 1, 0, 0) / 1000);
    const autumnUtc = Math.floor(utcMillis(y, autumnMonth, autumnDay, 1, 0, 0) / 1000);
    if (epochSec >= springUtc && epochSec < autumnUtc) {
      offset = 7200;
    }
  }
  const local = new Date((epochSec + offset) * 1000);
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
    second: local.getUTCSeconds(),
  };
}

export interface NormalizedDateTime {
  /** Normalized naive Europe/Berlin ISO string `YYYY-MM-DDTHH:mm:ss` (for formatting & context). */
  naiveIso: string;
  /** Local Europe/Berlin date `YYYY-MM-DD`. */
  localDate: string;
  /** UTC epoch seconds (with `fold=0` for naive timestamps, or exact instant for offset-aware timestamps). */
  epochSec: number;
}

export function normalizeDateTime(value: string): NormalizedDateTime {
  const trimmed = value.trim();
  const naive = NAIVE_DT_RE.exec(trimmed);
  if (naive) {
    const year = Number(naive[1]);
    const month = Number(naive[2]);
    const day = Number(naive[3]);
    const hour = Number(naive[4]);
    const minute = Number(naive[5]);
    const second = Number(naive[6] ?? "0");
    validateDateTimeComponents(year, month, day, hour, minute, second, value);
    const utcWall = Math.floor(utcMillis(year, month, day, hour, minute, second) / 1000);
    const offset = berlinOffsetSecondsFold0(year, month, day, hour);
    const epochSec = utcWall - offset;
    const naiveIso = `${formatDate(year, month, day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
    return { naiveIso, localDate: formatDate(year, month, day), epochSec };
  }

  const aware = OFFSET_DT_RE.exec(trimmed);
  if (aware) {
    const year = Number(aware[1]);
    const month = Number(aware[2]);
    const day = Number(aware[3]);
    const hour = Number(aware[4]);
    const minute = Number(aware[5]);
    const second = Number(aware[6] ?? "0");
    validateDateTimeComponents(year, month, day, hour, minute, second, value);
    const offsetSec = parseOffsetSeconds(aware[7]!, value);
    const epochSec = Math.floor(utcMillis(year, month, day, hour, minute, second) / 1000) - offsetSec;
    const local = epochSecondsToBerlinNaive(epochSec);
    const localDate = formatDate(local.year, local.month, local.day);
    const naiveIso = `${localDate}T${pad2(local.hour)}:${pad2(local.minute)}:${pad2(local.second)}`;
    return { naiveIso, localDate, epochSec };
  }

  throw new Error(`Invalid ISO datetime: ${value}`);
}

function validateDateTimeComponents(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  raw: string,
): void {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new Error(`Out-of-range datetime: ${raw}`);
  }
}

export function naiveCombine(dateStr: string, hour: number, minute = 0, second = 0): NormalizedDateTime {
  return normalizeDateTime(`${dateStr}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`);
}

export function elapsedSeconds(startEpochSec: number, endEpochSec: number): number {
  return endEpochSec - startEpochSec;
}

export function epochToBerlinDate(epochSec: number): string {
  const local = epochSecondsToBerlinNaive(epochSec);
  return formatDate(local.year, local.month, local.day);
}

// -- German display formatters ---------------------------------------------------------------------

export function roundHalfUp(value: number): number {
  if (value >= 0) return Math.floor(value + 0.5);
  return -Math.floor(-value + 0.5);
}

export function decimalDe(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const sign = value < 0 ? "-" : "";
  const scaled = Math.floor(Math.abs(value) * 100 + 0.5 + 1e-12);
  const whole = Math.floor(scaled / 100);
  const frac = scaled % 100;
  if (frac === 0) return `${sign}${whole}`;
  const fracStr = String(frac).padStart(2, "0").replace(/0+$/, "");
  return `${sign}${whole},${fracStr}`;
}

export function hoursDecimal(seconds: number): string {
  const safe = Math.round(seconds);
  const sign = safe < 0 ? "-" : "";
  const absSec = Math.abs(safe);
  const hundredths = Math.floor((absSec * 100 + 1800) / 3600);
  return `${sign}${decimalDe(hundredths / 100)} h`;
}

export function minutesSpaced(seconds: number): string {
  return `${roundHalfUp(seconds / 60)} min`;
}

export function dayShort(dateStr: string): string {
  const { month, day } = parseDate(dateStr);
  return `${WEEKDAYS_SHORT[weekday(dateStr)]} ${pad2(day)}.${pad2(month)}.`;
}

export function dayMonth(dateStr: string): string {
  const { month, day } = parseDate(dateStr);
  return `${pad2(day)}.${pad2(month)}.`;
}

export function monthName(dateOrMonthStr: string): string {
  const parts = dateOrMonthStr.slice(0, 7).split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  return `${MONTH_NAMES[month - 1] ?? ""} ${year}`;
}

export function clock(naiveIso: string): string {
  return naiveIso.slice(11, 16);
}

export function namesJoined(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} und ${names[names.length - 1]}`;
}
