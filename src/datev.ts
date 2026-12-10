/**
 * DATEV LODAS (ASCII Dok.-Nr. 1080789, LO17712/LO17771), DATEV Lohn und Gehalt (LuG,
 * Dok.-Nr. 9231985 / LN07946), and zeitstrom DATEV export validator.
 *
 * Covers zeitstrom's 10-column and legacy 3-column DATEV CSV formats plus full real-world
 * LODAS and Lohn und Gehalt payroll import checks.
 */

import { daysInMonth } from "./calendar.ts";
import { LEGAL_BASIS_AS_OF, LEGAL_NOTICE } from "./types.ts";

export type DatevDialect = "auto" | "zeitstrom" | "lodas" | "lug";
export type DatevIssueSeverity = "error" | "warning" | "info";
export type DatevValueUnit = "hours" | "days" | "amount" | "unknown";
export type DatevEncodingDetected = "ascii" | "utf-8" | "utf-8-bom" | "windows-1252" | "utf-16" | "string";

export interface DatevIssue {
  code: string;
  severity: DatevIssueSeverity;
  line: number | null;
  column: string | null;
  message: string;
  rawValue?: string;
}

export interface DatevParsedRow {
  line: number;
  personalnummer: string;
  canonicalPersonalnummer: string;
  lanr: string;
  canonicalLanr: string;
  anzahl: number | null;
  rawAnzahl: string;
  unit: DatevValueUnit;
  bsNr?: string;
  recordType?: string;
  date?: string;
  dayNumber?: number;
  kostenstelle?: string;
  kostentraeger?: string;
  nbPeriod?: string;
  period?: string;
  isDailyRow?: boolean;
}

export interface DatevValidationOptions {
  dialect?: DatevDialect;
  /** Expected Beraternummer|Mandantennummer (e.g. "12345|67890"). */
  expectedConfig?: string;
  /** Require Windows CRLF (`\r\n`) line endings (always enforced as error for LODAS per LO17771). */
  strictCrlf?: boolean;
  /** Optional map of Personalnummer -> expected regular working hours for cross-check. */
  expectedHoursByEmployee?: Record<string, number>;
  /** LANr representing regular working hours for cross-check (default "1000"). */
  regularHoursLanr?: string;
  /** Tolerance in hours when comparing exported regular hours against expectedHoursByEmployee (default 0.05). */
  crossCheckToleranceHours?: number;
  /** Detected encoding metadata when invoked via validateDatevBuffer. */
  encodingDetected?: DatevEncodingDetected;
}

export interface DatevValidationResult {
  tool: "arbzg-de";
  legalBasisAsOf: typeof LEGAL_BASIS_AS_OF;
  dialectDetected: "zeitstrom-10col" | "zeitstrom-3col" | "lodas" | "lug" | "unknown";
  encodingDetected: DatevEncodingDetected;
  valid: boolean;
  summary: {
    totalLines: number;
    dataRows: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
    employeesSeen: number;
    totalHoursByLanr: Record<string, number>;
    totalsByUnitAndLanr: {
      hours: Record<string, number>;
      days: Record<string, number>;
      amount: Record<string, number>;
      unknown: Record<string, number>;
    };
  };
  header: {
    advisorId: string | null;
    clientId: string | null;
    period: string | null;
    target: string | null;
    versionSst: string | null;
  };
  issues: readonly DatevIssue[];
  rows: readonly DatevParsedRow[];
  legalNotice: typeof LEGAL_NOTICE;
}

const KNOWN_ZEITSTROM_LANRS: Record<string, string> = {
  "1000": "Arbeitsstunden (Soll/Ist)",
  "1015": "Feiertagsstunden",
  "1500": "Nachtarbeit",
  "1501": "Nachtarbeit über Mitternacht",
  "1510": "Sonntagsarbeit",
  "1520": "Feiertagsarbeit",
  "1602": "Urlaubsstunden",
  "1652": "Krankheitsstunden",
  "8560": "Urlaubstage",
  "8570": "Krankheitstage",
};

const HOUR_LANRS = new Set(["1000", "1015", "1500", "1501", "1510", "1520", "1602", "1652"]);
const DAY_LANRS = new Set(["8560", "8570"]);

const GERMAN_DECIMAL_RE = /^-?\d+(?:,\d{1,4})?$/;
const US_DOT_DECIMAL_RE = /^-?\d+\.\d+$/;
const THOUSANDS_DOT_RE = /^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/;
const INTEGER_RE = /^\d+$/;
const PERIOD_MM_YYYY_RE = /^(0[1-9]|1[0-2])[/.](\d{4})$/;
const PERIOD_YYYY_MM_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const PERIOD_MMYYYY_RE = /^(0[1-9]|1[0-2])(\d{4})$/;
const DE_DATE_RE = /^(\d{2})\.(\d{2})\.(\d{4})$/;
const SLASH_DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPACT_DATE_RE = /^(\d{2})(\d{2})(\d{4})$/;
const EXCEL_ARTIFACT_RE = /^(?:#(?:REF|WERT|NAME\?|DIV\/0!|NV|N\/A|ZAHL!|BEZUG!)|=)/i;

function canonicalNumericId(raw: string, alphanumericAllowed = false): string {
  const trimmed = raw.trim();
  if (!alphanumericAllowed && INTEGER_RE.test(trimmed)) {
    return trimmed.replace(/^0+/, "") || "0";
  }
  return trimmed;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

interface ParsedDateToken {
  valid: boolean;
  iso: string | null;
  year?: number;
  month?: number;
  day?: number;
  formatMatched?: "TT.MM.JJJJ" | "TT/MM/JJJJ" | "JJJJ-MM-TT" | "TTMMJJJJ";
}

function parseDateToken(token: string, expectedFormat?: string): ParsedDateToken {
  const t = token.trim();
  let match: RegExpExecArray | null;
  let y = 0;
  let m = 0;
  let d = 0;
  let fmt: ParsedDateToken["formatMatched"];

  if ((match = DE_DATE_RE.exec(t))) {
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
    fmt = "TT.MM.JJJJ";
  } else if ((match = SLASH_DATE_RE.exec(t))) {
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
    fmt = "TT/MM/JJJJ";
  } else if ((match = ISO_DATE_RE.exec(t))) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
    fmt = "JJJJ-MM-TT";
  } else if ((match = COMPACT_DATE_RE.exec(t))) {
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
    fmt = "TTMMJJJJ";
  } else {
    return { valid: false, iso: null };
  }

  if (!isValidCalendarDate(y, m, d)) {
    return { valid: false, iso: null, formatMatched: fmt };
  }
  const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (expectedFormat) {
    const normExp = expectedFormat.trim().toUpperCase();
    if (
      (normExp === "TT.MM.JJJJ" || normExp === "TT/MM/JJJJ" || normExp === "JJJJ-MM-TT" || normExp === "TTMMJJJJ") &&
      fmt !== normExp
    ) {
      return { valid: false, iso, year: y, month: m, day: d, formatMatched: fmt };
    }
  }
  return { valid: true, iso, year: y, month: m, day: d, formatMatched: fmt };
}

function parsePeriod(raw: string): { year: number; month: number; normalized: string } | null {
  const t = raw.trim();
  let m: RegExpExecArray | null;
  if ((m = PERIOD_MM_YYYY_RE.exec(t))) {
    const month = Number(m[1]);
    const year = Number(m[2]);
    return { year, month, normalized: `${String(month).padStart(2, "0")}/${year}` };
  }
  if ((m = PERIOD_YYYY_MM_RE.exec(t))) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    return { year, month, normalized: `${String(month).padStart(2, "0")}/${year}` };
  }
  if ((m = PERIOD_MMYYYY_RE.exec(t))) {
    const month = Number(m[1]);
    const year = Number(m[2]);
    return { year, month, normalized: `${String(month).padStart(2, "0")}/${year}` };
  }
  return null;
}

function parseGermanNumber(
  raw: string,
  decimalChar = ",",
  allowGermanThousandsWithComma = false,
): {
  value: number | null;
  decimals: number;
  issue?: { code: string; message: string; severity: DatevIssueSeverity };
} {
  const val = raw.trim();
  if (!val) {
    return {
      value: null,
      decimals: 0,
      issue: { code: "datev-empty-amount", severity: "error", message: "Anzahl/Wertfeld ist leer." },
    };
  }
  if (EXCEL_ARTIFACT_RE.test(val)) {
    return {
      value: null,
      decimals: 0,
      issue: {
        code: "datev-excel-formula-artifact",
        severity: "error",
        message: `Excel-Formel oder Fehlerwert „${val}“ in Zahlenfeld erkannt.`,
      },
    };
  }
  if (decimalChar === ",") {
    if (allowGermanThousandsWithComma && /^-?\d{1,3}(?:\.\d{3})+,\d{1,4}$/.test(val)) {
      const normalized = val.replace(/\./g, "");
      const commaIdx = normalized.indexOf(",");
      const decimals = commaIdx === -1 ? 0 : normalized.length - commaIdx - 1;
      return { value: Number(normalized.replace(",", ".")), decimals };
    }
    if (THOUSANDS_DOT_RE.test(val)) {
      return {
        value: null,
        decimals: 0,
        issue: {
          code: "datev-thousands-separator",
          severity: "error",
          message: `Tausenderpunkt in Zahlenwert „${val}“ nicht erlaubt (DATEV erwartet Zahlen ohne Tausenderpunkt und mit Dezimalkomma).`,
        },
      };
    }
    if (US_DOT_DECIMAL_RE.test(val)) {
      return {
        value: null,
        decimals: 0,
        issue: {
          code: "datev-decimal-dot",
          severity: "error",
          message: `Dezimalpunkt in „${val}“ statt deutschem Dezimalkomma („${val.replace(".", ",")}“).`,
        },
      };
    }
    if (!GERMAN_DECIMAL_RE.test(val)) {
      return {
        value: null,
        decimals: 0,
        issue: {
          code: "datev-invalid-number",
          severity: "error",
          message: `Ungültiger Zahlenwert „${val}“ (erwartet Ganzzahl oder Dezimalkomma mit max. 4 Nachkommastellen).`,
        },
      };
    }
    const commaIdx = val.indexOf(",");
    const decimals = commaIdx === -1 ? 0 : val.length - commaIdx - 1;
    return { value: Number(val.replace(",", ".")), decimals };
  }

  // Alternate decimal separator configured via LODAS `Zahlenkomma=.`
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(val)) {
    return {
      value: null,
      decimals: 0,
      issue: {
        code: "datev-invalid-number",
        severity: "error",
        message: `Ungültiger Zahlenwert „${val}“ für konfiguriertes Dezimalzeichen „${decimalChar}“.`,
      },
    };
  }
  const dotIdx = val.indexOf(".");
  const decimals = dotIdx === -1 ? 0 : val.length - dotIdx - 1;
  return { value: Number(val), decimals };
}

function validateConfigString(config: string): { advisorId: string; clientId: string } | null {
  const parts = config.split("|");
  if (parts.length !== 2) return null;
  const a = parts[0]!.trim();
  const c = parts[1]!.trim();
  if (!INTEGER_RE.test(a) || !INTEGER_RE.test(c)) return null;
  return { advisorId: a, clientId: c };
}

interface SplitResult {
  fields: string[];
  unclosedQuote: boolean;
}

function splitDelimitedLine(line: string, delimiter = ";", quoteChar = '"'): SplitResult {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoteChar && ch === quoteChar) {
      if (inQuotes && line[i + 1] === quoteChar) {
        current += quoteChar;
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return { fields, unclosedQuote: inQuotes };
}

function normalizeHeaderToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/#(bwd|psd|std)$/i, "")
    .replace(/[\s.-]+/g, "_");
}

function isPnrHeader(tok: string): boolean {
  return (
    tok === "pnr" ||
    tok === "pnr_betriebliche" ||
    tok === "personalnummer" ||
    tok === "persnr" ||
    tok === "pers_nr" ||
    tok === "pers_nr_" ||
    tok === "mitarbeiternummer"
  );
}

function isLanrHeader(tok: string): boolean {
  return tok === "la_eigene" || tok === "la" || tok === "lohnart" || tok === "lanr" || tok === "la_nr" || tok === "la_nr_" || tok === "lohnartennummer";
}

function isHoursHeader(tok: string): boolean {
  return (
    tok === "stunden" ||
    tok === "arbeitsstunden" ||
    tok === "std" ||
    tok === "stunden_pro_tag" ||
    tok === "std_pro_tag" ||
    tok === "ist_stunden" ||
    tok === "iststunden" ||
    tok === "arbeitszeit_std"
  );
}

function isDaysHeader(tok: string): boolean {
  return tok === "tage" || tok === "urlaubstage" || tok === "krankheitstage" || tok === "arbeitstage" || tok === "kalendertage";
}

function isAmountHeader(tok: string): boolean {
  return tok === "betrag" || tok === "euro" || tok === "eur";
}

function isGenericValueHeader(tok: string): boolean {
  return (
    tok === "bs_wert_butab" ||
    tok === "bs_wert_butab_ges" ||
    tok === "wert" ||
    tok === "anzahl" ||
    tok === "menge"
  );
}

function isFullDateHeader(tok: string): boolean {
  return (
    tok === "datum" ||
    tok === "datum_von" ||
    tok === "datum_bis" ||
    tok === "buchungsdatum" ||
    tok === "buchungstag" ||
    tok === "arbeitstag" ||
    tok === "kalendertag" ||
    tok === "abrechnung_zeitraum"
  );
}

function isDayNumberHeader(tok: string): boolean {
  return tok === "tagnr" || tok === "tag_nr" || tok === "tag" || tok === "datum_tt";
}

function isPeriodHeader(tok: string): boolean {
  return tok === "abrmonat" || tok === "abrechnungsmonat" || tok === "bearbeitungsmonat" || tok === "monat";
}

function isKstHeader(tok: string): boolean {
  return tok === "kostenstelle" || tok === "kst" || tok === "kost1";
}

function isKtrHeader(tok: string): boolean {
  return tok === "kostentraeger" || tok === "kostenträger" || tok === "ktr" || tok === "kost2";
}

function isBsNrHeader(tok: string): boolean {
  return tok === "bs_nr" || tok === "bs" || tok === "bearbeitungsschluessel" || tok === "bearbeitungsschlüssel";
}

function isNbPeriodHeader(tok: string): boolean {
  return tok === "nb_datum_mm" || tok === "nachberechnungsmonat" || tok === "nb_monat";
}

function detectDialect(
  rawLines: readonly string[],
  requested: DatevDialect,
): DatevValidationResult["dialectDetected"] {
  if (requested === "lodas") return "lodas";
  if (requested === "lug") return "lug";

  const nonEmpty = rawLines.map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("*"));
  if (nonEmpty.length === 0) return "unknown";

  if (
    nonEmpty.some(
      (l) => /^\[Allgemein\]/i.test(l) || /^Ziel\s*=\s*LODAS/i.test(l) || /^\[Bewegungsdaten\]/i.test(l),
    )
  ) {
    return "lodas";
  }

  const firstParts = splitDelimitedLine(nonEmpty[0]!, ";").fields;
  const secondParts = nonEmpty.length > 1 ? splitDelimitedLine(nonEmpty[1]!, ";").fields : [];
  const normFirst = firstParts.map(normalizeHeaderToken);

  if (requested === "zeitstrom") {
    if (
      firstParts.length === 3 &&
      (PERIOD_MM_YYYY_RE.test((firstParts[2] ?? "").trim()) ||
        /^\d{1,2}\/\d{4}$/.test((firstParts[2] ?? "").trim()) ||
        secondParts.length === 10)
    ) {
      return "zeitstrom-10col";
    }
    if (firstParts.length === 10 && firstParts[0]!.trim() === "" && firstParts[2]!.trim() === "") {
      return "zeitstrom-10col";
    }
    return "zeitstrom-3col";
  }

  // Auto-detect
  const hasLugHeader =
    normFirst.some(isPnrHeader) &&
    (normFirst.some(isLanrHeader) ||
      normFirst.some(isHoursHeader) ||
      normFirst.some(isDaysHeader) ||
      normFirst.some(isAmountHeader) ||
      normFirst.some(isGenericValueHeader));

  if (hasLugHeader) {
    return "lug";
  }

  if (
    firstParts.length === 3 &&
    INTEGER_RE.test(firstParts[0]!.trim()) &&
    INTEGER_RE.test(firstParts[1]!.trim()) &&
    parsePeriod(firstParts[2]!.trim()) !== null &&
    secondParts.length >= 5 &&
    secondParts[0]!.trim() !== ""
  ) {
    // Official DATEV LuG Vorlaufzeile format (Berater;Mandant;MM/YYYY + non-empty PNr in col 0)
    return "lug";
  }

  if (
    firstParts.length === 3 &&
    ((INTEGER_RE.test(firstParts[0]!.trim()) &&
      INTEGER_RE.test(firstParts[1]!.trim()) &&
      PERIOD_MM_YYYY_RE.test(firstParts[2]!.trim())) ||
      (secondParts.length === 10 && secondParts[0]!.trim() === "") ||
      /^\d{1,2}\/\d{4}$/.test((firstParts[2] ?? "").trim()))
  ) {
    return "zeitstrom-10col";
  }

  if (firstParts.length === 10 && firstParts[0]!.trim() === "" && firstParts[2]!.trim() === "") {
    return "zeitstrom-10col";
  }

  if (firstParts.length === 3) {
    return "zeitstrom-3col";
  }
  if (firstParts.length >= 4) {
    return "lug";
  }
  return "unknown";
}

/**
 * Decode raw bytes (detecting UTF-8 BOM, UTF-16 BOM, ASCII, UTF-8, or ANSI/Windows-1252)
 * and run full DATEV validation with byte-level encoding checks.
 */
export function validateDatevBuffer(
  bytes: Uint8Array,
  options: DatevValidationOptions = {},
): DatevValidationResult {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    const decoder = new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be");
    const decoded = decoder.decode(bytes);
    const res = validateDatevExport(decoded, { ...options, encodingDetected: "utf-16" });
    const extraIssue: DatevIssue = {
      code: "datev-utf16-encoding",
      severity: "error",
      line: 1,
      column: null,
      message: "UTF-16-Kodierung erkannt – DATEV erwartet ANSI (Windows-1252) oder UTF-8 (ohne UTF-16).",
    };
    return buildDatevResult(
      res.dialectDetected,
      "utf-16",
      [extraIssue, ...res.issues],
      res.rows,
      res.header,
      res.summary.totalLines,
    );
  }

  let encodingDetected: DatevEncodingDetected = "ascii";
  let text: string;
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let hasHighByte = false;
  for (let i = hasUtf8Bom ? 3 : 0; i < bytes.length; i++) {
    if (bytes[i]! >= 0x80) {
      hasHighByte = true;
      break;
    }
  }

  if (!hasHighByte && !hasUtf8Bom) {
    encodingDetected = "ascii";
    text = new TextDecoder("ascii").decode(bytes);
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      encodingDetected = hasUtf8Bom ? "utf-8-bom" : "utf-8";
    } catch {
      text = new TextDecoder("windows-1252").decode(bytes);
      encodingDetected = "windows-1252";
    }
  }

  return validateDatevExport(text, { ...options, encodingDetected });
}

const VALID_DATEV_DIALECTS = new Set<DatevDialect>(["auto", "zeitstrom", "lodas", "lug"]);

export function validateDatevExport(
  content: string,
  options: DatevValidationOptions = {},
): DatevValidationResult {
  const issues: DatevIssue[] = [];
  const rows: DatevParsedRow[] = [];
  const requestedDialect = options.dialect ?? "auto";
  if (!VALID_DATEV_DIALECTS.has(requestedDialect)) {
    throw new Error(
      `Ungültiger DATEV-Dialekt „${String(requestedDialect)}“ (erlaubt: auto, zeitstrom, lodas, lug).`,
    );
  }
  const encodingDetected: DatevEncodingDetected = options.encodingDetected ?? "string";

  let working = content;
  const hadBom = working.startsWith("\uFEFF");
  if (hadBom) {
    working = working.slice(1);
  }

  if (working.includes("\u0000")) {
    issues.push({
      code: "datev-null-byte",
      severity: "error",
      line: null,
      column: null,
      message: "Datei enthält NUL-Bytes (\\0) – ungültige Binär- oder UTF-16-Kodierung.",
    });
  }

  if (working.includes("\uFFFD")) {
    issues.push({
      code: "datev-encoding-replacement-char",
      severity: "error",
      line: null,
      column: null,
      message: "Ungültige Zeichenkodierung (Unicode-Ersetzungszeichen U+FFFD erkannt) – Datei vermutlich ANSI/Windows-1252 statt UTF-8.",
    });
  }

  if (working.trim().length === 0) {
    issues.push({
      code: "datev-empty-file",
      severity: "error",
      line: null,
      column: null,
      message: "DATEV-Exportdatei ist leer.",
    });
    return buildDatevResult(
      "unknown",
      encodingDetected,
      issues,
      rows,
      { advisorId: null, clientId: null, period: null, target: null, versionSst: null },
      0,
    );
  }

  const hasCrlf = working.includes("\r\n");
  const withoutCrlf = working.replace(/\r\n/g, "");
  const hasBareLf = withoutCrlf.includes("\n");
  const hasBareCr = withoutCrlf.includes("\r");

  const rawLines = working.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  while (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const dialect = detectDialect(rawLines, requestedDialect);

  // BOM severity: error in LODAS (LO17712), warning elsewhere
  if (hadBom) {
    issues.push({
      code: "datev-utf8-bom",
      severity: dialect === "lodas" ? "error" : "warning",
      line: 1,
      column: null,
      message:
        dialect === "lodas"
          ? "UTF-8 BOM vor [Allgemein] erkannt – führt in DATEV LODAS zum Importabbruch (LO17712)."
          : "UTF-8 BOM erkannt – einige ältere DATEV-ASCII-Importe erwarten reines UTF-8 oder ANSI/Windows-1252 ohne BOM.",
    });
  }

  // Warn on non-ASCII UTF-8 without BOM in LODAS (Mojibake risk because LODAS expects ANSI CP1252)
  if (dialect === "lodas" && encodingDetected === "utf-8") {
    issues.push({
      code: "lodas-utf8-non-ascii-warning",
      severity: "warning",
      line: null,
      column: null,
      message: "Nicht-ASCII-Zeichen in UTF-8-Kodierung erkannt – DATEV LODAS erwartet standardmäßig ANSI (Windows-1252), sonst entstehen Umlautfehler.",
    });
  }

  // Line ending checks (LODAS mandates CRLF per LO17771!)
  if ((hasCrlf && (hasBareLf || hasBareCr)) || (hasBareLf && hasBareCr)) {
    issues.push({
      code: "datev-mixed-line-endings",
      severity: dialect === "lodas" ? "error" : "warning",
      line: null,
      column: null,
      message:
        dialect === "lodas"
          ? "Gemischte Zeilenumbrüche erkannt – DATEV LODAS erfordert durchgehend Windows-CRLF (\\r\\n, LO17771)."
          : "Gemischte Zeilenumbrüche (CRLF/LF/CR) erkannt.",
    });
  } else if (dialect === "lodas" && !hasCrlf && (hasBareLf || hasBareCr)) {
    issues.push({
      code: "datev-missing-crlf",
      severity: "error",
      line: null,
      column: null,
      message: "Zeilenumbrüche sind LF/CR statt Windows-CRLF (\\r\\n) – führt in DATEV LODAS zum Importabbruch (LO17771).",
    });
  } else if (options.strictCrlf && !hasCrlf && (hasBareLf || hasBareCr)) {
    issues.push({
      code: "datev-missing-crlf",
      severity: "warning",
      line: null,
      column: null,
      message: "Zeilenumbrüche sind LF/CR statt DATEV-Standard CRLF (\\r\\n).",
    });
  }

  const headerInfo: {
    advisorId: string | null;
    clientId: string | null;
    period: string | null;
    target: string | null;
    versionSst: string | null;
  } = {
    advisorId: null,
    clientId: null,
    period: null,
    target: null,
    versionSst: null,
  };

  if (options.expectedConfig) {
    const parsedConfig = validateConfigString(options.expectedConfig);
    if (!parsedConfig) {
      issues.push({
        code: "datev-invalid-config",
        severity: "error",
        line: null,
        column: null,
        message: `Ungültige DATEV-Konfiguration „${options.expectedConfig}“ (erwartet Steuerberaternummer|Mandantennummer als Ganzzahlen).`,
      });
    }
  }

  if (dialect === "zeitstrom-10col") {
    validateZeitstrom10Col(rawLines, issues, rows, headerInfo, options);
  } else if (dialect === "zeitstrom-3col") {
    validateZeitstrom3Col(rawLines, issues, rows);
  } else if (dialect === "lodas") {
    validateLodasAscii(rawLines, issues, rows, headerInfo, options);
  } else if (dialect === "lug") {
    validateLugCsv(rawLines, issues, rows, headerInfo, options);
  } else {
    issues.push({
      code: "datev-unknown-format",
      severity: "error",
      line: 1,
      column: null,
      message: "Dateiformat konnte weder als zeitstrom-DATEV noch als LODAS-ASCII oder LuG-CSV erkannt werden.",
    });
  }

  if (rows.length === 0 && dialect !== "unknown" && !issues.some((i) => i.code === "datev-wrong-delimiter")) {
    issues.push({
      code: "datev-no-data-rows",
      severity: "warning",
      line: null,
      column: null,
      message: "Exportdatei enthält keine Bewegungsdatenzeilen (0 Datensätze).",
    });
  }

  // Plausibility, per-row period-bounds, aggregated monthly limits & cross-checks
  const parsedHeaderPeriod = headerInfo.period ? parsePeriod(headerInfo.period) : null;

  const seenKeys = new Map<string, number>();
  const regularLanr = canonicalNumericId(options.regularHoursLanr ?? "1000");
  const regularHoursByEmp = new Map<string, number>();
  const monthlyHourSumByEmp = new Map<string, { sum: number; lastLine: number; lanr: string; maxHours: number }>();
  const monthlyDaySumByEmp = new Map<string, { sum: number; lastLine: number; lanr: string; maxDays: number }>();

  for (const row of rows) {
    const parsedNbPeriod = row.nbPeriod ? parsePeriod(row.nbPeriod) : null;
    const rowPeriod = parsedNbPeriod ?? (row.period ? parsePeriod(row.period) : parsedHeaderPeriod);
    const rowMaxDays = rowPeriod ? daysInMonth(rowPeriod.year, rowPeriod.month) : 31;
    const rowMaxHours = rowMaxDays * 24;
    const periodKey = parsedNbPeriod
      ? `nb:${parsedNbPeriod.normalized}`
      : (rowPeriod?.normalized ?? "");

    // Period consistency & TagNr bounds MUST run even for value-less calendar absence rows (e.g. LuG GR)
    if (rowPeriod && row.date && !row.nbPeriod) {
      const parsedRowDate = parseDateToken(row.date);
      if (
        parsedRowDate.valid &&
        (parsedRowDate.year !== rowPeriod.year || parsedRowDate.month !== rowPeriod.month)
      ) {
        issues.push({
          code: "datev-date-outside-period",
          severity: "warning",
          line: row.line,
          column: "Datum",
          message: `Datum „${row.date}“ liegt außerhalb des Abrechnungsmonats ${rowPeriod.normalized}.`,
          rawValue: row.date,
        });
      }
    }

    if (row.dayNumber !== undefined && (row.dayNumber < 1 || row.dayNumber > rowMaxDays)) {
      issues.push({
        code: "datev-invalid-day-number",
        severity: "error",
        line: row.line,
        column: "TagNr",
        message: `Ungültige TagNr „${row.dayNumber}“ (erwartet 1–${rowMaxDays}${rowPeriod ? ` für ${rowPeriod.normalized}` : ""}).`,
        rawValue: String(row.dayNumber),
      });
    }

    if (row.anzahl === null) continue;

    // Duplicate check includes KST, KTR, recordType, bsNr, nbPeriod, period, date/dayNumber
    const dupKey = [
      row.canonicalPersonalnummer,
      row.canonicalLanr,
      row.bsNr ?? "",
      row.recordType ?? "",
      periodKey,
      row.date ?? (row.dayNumber !== undefined ? `D${row.dayNumber}` : ""),
      row.kostenstelle ?? "",
      row.kostentraeger ?? "",
      row.nbPeriod ?? "",
    ].join("|");
    const prevLine = seenKeys.get(dupKey);
    if (prevLine !== undefined) {
      issues.push({
        code: "datev-duplicate-entry",
        severity: "warning",
        line: row.line,
        column: "LANr",
        message: `Doppelter Eintrag für Personalnummer ${row.personalnummer}, LANr ${row.lanr || "(ohne)"} (bereits in Zeile ${prevLine}).`,
      });
    } else {
      seenKeys.set(dupKey, row.line);
    }

    if (row.anzahl === 0) {
      issues.push({
        code: "datev-zero-count",
        severity: "warning",
        line: row.line,
        column: "Anzahl",
        message: `Wert 0,00 in Zeile ${row.line} (zeitstrom und DATEV lassen Nullbuchungen typischerweise weg).`,
        rawValue: row.rawAnzahl,
      });
    } else if (row.anzahl < 0) {
      issues.push({
        code: "datev-negative-count",
        severity: "warning",
        line: row.line,
        column: "Anzahl",
        message: `Negativer Wert (${row.rawAnzahl}) für Personalnummer ${row.personalnummer}, LANr ${row.lanr || "(ohne)"} – Storno/Korrektur prüfen.`,
        rawValue: row.rawAnzahl,
      });
    }

    if (row.unit === "hours") {
      // Single-day check (> 25 h max on autumn DST day):
      // Always applies on `TagNr` rows and explicit daily columns (e.g. LODAS Kalendarium `stunden_pro_tag#bwd`).
      // On `Datum` rows in LuG, avoid false positives on monthly summary exports stamping 1st/last day of month.
      let isDailyRow = Boolean(row.isDailyRow) || row.dayNumber !== undefined;
      if (!isDailyRow && row.date && dialect !== "lodas") {
        const parsedD = parseDateToken(row.date);
        if (parsedD.valid && parsedD.year && parsedD.month && parsedD.day) {
          const lastDom = daysInMonth(parsedD.year, parsedD.month);
          const isMonthBoundaryDate = parsedD.day === 1 || parsedD.day === lastDom;
          if (!isMonthBoundaryDate) {
            isDailyRow = true;
          }
        }
      }
      if (isDailyRow && Math.abs(row.anzahl) > 25) {
        issues.push({
          code: "datev-impossible-daily-hours",
          severity: "error",
          line: row.line,
          column: "Anzahl",
          message: `Unmögliche Tagesstunden (${row.rawAnzahl} h > 25 h) für Personalnummer ${row.personalnummer} in Zeile ${row.line}.`,
          rawValue: row.rawAnzahl,
        });
      }

      if (Math.abs(row.anzahl) > rowMaxHours) {
        issues.push({
          code: "datev-impossible-monthly-hours",
          severity: "error",
          line: row.line,
          column: "Anzahl",
          message: `Unmögliche Monatsstunden (${row.rawAnzahl} h > ${rowMaxHours} h max. im Monat) für Personalnummer ${row.personalnummer}, LANr ${row.lanr}.`,
          rawValue: row.rawAnzahl,
        });
      }

      const empKey = `${row.canonicalPersonalnummer}|${row.canonicalLanr}|${periodKey}`;
      const cur = monthlyHourSumByEmp.get(empKey);
      monthlyHourSumByEmp.set(empKey, {
        sum: (cur?.sum ?? 0) + row.anzahl,
        lastLine: row.line,
        lanr: row.canonicalLanr,
        maxHours: rowMaxHours,
      });
    }

    if (row.unit === "days") {
      if (Math.abs(row.anzahl) > rowMaxDays) {
        issues.push({
          code: "datev-impossible-days",
          severity: "error",
          line: row.line,
          column: "Anzahl",
          message: `Unmögliche Anzahl Tage (${row.rawAnzahl} > ${rowMaxDays}) für Personalnummer ${row.personalnummer}.`,
          rawValue: row.rawAnzahl,
        });
      }
      const empDayKey = `${row.canonicalPersonalnummer}|${row.canonicalLanr || row.bsNr || "days"}|${periodKey}`;
      const cur = monthlyDaySumByEmp.get(empDayKey);
      monthlyDaySumByEmp.set(empDayKey, {
        sum: (cur?.sum ?? 0) + row.anzahl,
        lastLine: row.line,
        lanr: row.canonicalLanr || row.bsNr || "days",
        maxDays: rowMaxDays,
      });
    }

    if (row.canonicalLanr === regularLanr && row.unit !== "amount" && row.unit !== "days") {
      regularHoursByEmp.set(
        row.canonicalPersonalnummer,
        (regularHoursByEmp.get(row.canonicalPersonalnummer) ?? 0) + row.anzahl,
      );
    }
  }

  // Aggregated monthly checks per employee+LANr+period (catches multi-cost-center splits summing > maxHours or > 260h!)
  for (const [key, agg] of monthlyHourSumByEmp.entries()) {
    const [emp] = key.split("|");
    if (Math.abs(agg.sum) > agg.maxHours) {
      const alreadyFlaggedRow = issues.some(
        (i) => i.code === "datev-impossible-monthly-hours" && i.line === agg.lastLine,
      );
      if (!alreadyFlaggedRow) {
        issues.push({
          code: "datev-impossible-monthly-hours",
          severity: "error",
          line: agg.lastLine,
          column: "Anzahl",
          message: `Summierte Monatsstunden (${agg.sum.toFixed(2).replace(".", ",")} h > ${agg.maxHours} h) für Personalnummer ${emp}, LANr ${agg.lanr}.`,
        });
      }
    } else if (agg.sum > 260 && agg.lanr === regularLanr) {
      issues.push({
        code: "datev-arbzg-plausibility-hours",
        severity: "warning",
        line: agg.lastLine,
        column: "Anzahl",
        message: `Hohe Monatsarbeitszeit (${agg.sum.toFixed(2).replace(".", ",")} h > 260 h) bei Personalnummer ${emp} – ArbZG-Höchstgrenze (§ 3 ArbZG) prüfen.`,
      });
    }
  }

  for (const [key, agg] of monthlyDaySumByEmp.entries()) {
    const [emp] = key.split("|");
    if (Math.abs(agg.sum) > agg.maxDays) {
      const alreadyFlagged = issues.some((i) => i.code === "datev-impossible-days" && i.line === agg.lastLine);
      if (!alreadyFlagged) {
        issues.push({
          code: "datev-impossible-days",
          severity: "error",
          line: agg.lastLine,
          column: "Anzahl",
          message: `Summierte Anzahl Tage (${agg.sum.toFixed(2).replace(".", ",")} > ${agg.maxDays}) für Personalnummer ${emp}.`,
        });
      }
    }
  }

  // Cross-check against expected hours per employee (canonicalizing leading zeros & rejecting non-numeric targets!)
  if (options.expectedHoursByEmployee) {
    const tol = options.crossCheckToleranceHours ?? 0.05;
    const expectedCanonical = new Map<string, { rawPnr: string; hours: number }>();
    for (const [pnr, hrs] of Object.entries(options.expectedHoursByEmployee)) {
      if (typeof hrs !== "number" || !Number.isFinite(hrs) || hrs < 0) {
        issues.push({
          code: "datev-invalid-expected-hours",
          severity: "error",
          line: null,
          column: "Anzahl",
          message: `Ungültige Sollstunden-Angabe für Personalnummer ${pnr}: „${String(hrs)}“ (erwartet endliche Zahl >= 0).`,
          rawValue: String(hrs),
        });
        continue;
      }
      const canonKey = canonicalNumericId(pnr);
      const existing = expectedCanonical.get(canonKey);
      if (existing !== undefined) {
        if (Math.abs(existing.hours - hrs) > 1e-9) {
          issues.push({
            code: "datev-conflicting-expected-hours",
            severity: "error",
            line: null,
            column: "Personalnummer",
            message: `Widersprüchliche Sollstunden für Personalnummer „${existing.rawPnr}“ (${existing.hours}) und „${pnr}“ (${hrs}) nach Kanonisierung auf „${canonKey}“.`,
            rawValue: `${existing.rawPnr}=${existing.hours}, ${pnr}=${hrs}`,
          });
        }
        continue;
      }
      expectedCanonical.set(canonKey, { rawPnr: pnr, hours: hrs });
    }
    for (const [canonPnr, { rawPnr, hours: expectedHours }] of expectedCanonical.entries()) {
      const exported = regularHoursByEmp.get(canonPnr);
      if (exported === undefined) {
        issues.push({
          code: "datev-crosscheck-missing-employee",
          severity: "error",
          line: null,
          column: "Personalnummer",
          message: `Personalnummer ${rawPnr} fehlt in den exportierten LANr-${regularLanr}-Arbeitsstunden (erwartet ${expectedHours.toFixed(2).replace(".", ",")} h).`,
        });
      } else if (Math.abs(exported - expectedHours) > tol) {
        issues.push({
          code: "datev-crosscheck-hours-mismatch",
          severity: "error",
          line: null,
          column: "Anzahl",
          message: `Stundenabweichung für Personalnummer ${rawPnr}: DATEV LANr ${regularLanr} = ${exported.toFixed(2).replace(".", ",")} h vs. ArbZG-Auswertung = ${expectedHours.toFixed(2).replace(".", ",")} h.`,
        });
      }
    }
    for (const [canonPnr, exported] of regularHoursByEmp.entries()) {
      if (!expectedCanonical.has(canonPnr)) {
        issues.push({
          code: "datev-crosscheck-unexpected-employee",
          severity: "warning",
          line: null,
          column: "Personalnummer",
          message: `Personalnummer ${canonPnr} (${exported.toFixed(2).replace(".", ",")} h) ist im DATEV-Export enthalten, aber nicht in der erwarteten Mitarbeiterliste.`,
        });
      }
    }
  }

  return buildDatevResult(dialect, encodingDetected, issues, rows, headerInfo, rawLines.length);
}

interface MovementValidationOpts {
  lineNum: number;
  pnrRaw: string;
  lanrRaw: string;
  anzahlRaw: string;
  unitHint?: DatevValueUnit;
  decimalChar?: string;
  alphanumericPnrAllowed?: boolean;
  lanrOptional?: boolean;
  lanrForbidden?: boolean;
  anzahlOptional?: boolean;
  allowGermanThousandsWithComma?: boolean;
  isDailyRow?: boolean;
  bsNr?: string;
  recordType?: string;
  dateStr?: string;
  dayNumber?: number;
  kostenstelle?: string;
  kostentraeger?: string;
  nbPeriod?: string;
  period?: string;
}

function inferUnit(lanrCanon: string, unitHint?: DatevValueUnit, bsNr?: string): DatevValueUnit {
  if (unitHint && unitHint !== "unknown") return unitHint;
  const bsCanon = bsNr ? canonicalNumericId(bsNr) : undefined;
  if (bsCanon === "2") return "amount";
  if (bsCanon === "71" || bsCanon === "72") return "days";
  if (bsCanon === "1") return "hours";
  if (HOUR_LANRS.has(lanrCanon)) return "hours";
  if (DAY_LANRS.has(lanrCanon)) return "days";
  return "unknown";
}

function validateMovementCommon(
  opts: MovementValidationOpts,
  issues: DatevIssue[],
  rows: DatevParsedRow[],
): void {
  const { lineNum } = opts;
  const pnr = opts.pnrRaw.trim();
  const lanr = opts.lanrRaw.trim();
  const rawAnzahl = opts.anzahlRaw.trim();
  const alphaAllowed = Boolean(opts.alphanumericPnrAllowed);

  if (!pnr) {
    issues.push({
      code: "datev-missing-personalnummer",
      severity: "error",
      line: lineNum,
      column: "Personalnummer",
      message: "Personalnummer fehlt.",
    });
  } else if (alphaAllowed) {
    if (pnr.length > 15 || /[\r\n;]/.test(pnr)) {
      issues.push({
        code: "datev-invalid-personalnummer",
        severity: "error",
        line: lineNum,
        column: "Personalnummer",
        message: `Ungültige betriebliche Personalnummer „${pnr}“ (max. 15 Zeichen).`,
        rawValue: pnr,
      });
    }
  } else {
    const numPnr = INTEGER_RE.test(pnr) ? Number(pnr) : Number.NaN;
    if (!INTEGER_RE.test(pnr) || numPnr < 1 || numPnr > 99999) {
      issues.push({
        code: "datev-invalid-personalnummer",
        severity: "error",
        line: lineNum,
        column: "Personalnummer",
        message: `Ungültige Personalnummer „${pnr}“ (DATEV erwartet 1–5 Ziffern im Bereich 1–99999; für alphanumerische Nummern BetrieblichePNrVerwenden=Ja setzen).`,
        rawValue: pnr,
      });
    }
  }

  const canonLanr = canonicalNumericId(lanr);
  if (opts.lanrForbidden) {
    if (lanr) {
      issues.push({
        code: "lodas-lanr-forbidden-for-bs-nr",
        severity: "error",
        line: lineNum,
        column: "LANr",
        message: `Lohnartennummer „${lanr}“ darf bei Bearbeitungsschlüssel bs_nr=${opts.bsNr} (Urlaubs-/Krankheitstage) nicht gefüllt sein.`,
        rawValue: lanr,
      });
    }
  } else if (!lanr) {
    if (!opts.lanrOptional) {
      issues.push({
        code: "datev-missing-lanr",
        severity: "error",
        line: lineNum,
        column: "LANr",
        message: "Lohnartennummer (LANr) fehlt.",
      });
    }
  } else if (!INTEGER_RE.test(lanr) || Number(lanr) < 1 || Number(lanr) > 9999) {
    issues.push({
      code: "datev-invalid-lanr",
      severity: "error",
      line: lineNum,
      column: "LANr",
      message: `Ungültige Lohnartennummer (LANr) „${lanr}“ (erwartet 1–9999).`,
      rawValue: lanr,
    });
  } else if (Number(lanr) >= 9800) {
    issues.push({
      code: "datev-reserved-lanr-range",
      severity: "warning",
      line: lineNum,
      column: "LANr",
      message: `Lohnartennummer „${lanr}“ liegt im DATEV-Systembereich 9800–9999 – Mandanten-Lohnartenplan prüfen.`,
      rawValue: lanr,
    });
  } else if (!KNOWN_ZEITSTROM_LANRS[canonLanr]) {
    issues.push({
      code: "datev-custom-lanr-info",
      severity: "info",
      line: lineNum,
      column: "LANr",
      message: `Individuelle/mandanteneigene LANr „${lanr}“ (gültig im Mandanten-Lohnartenplan prüfen).`,
      rawValue: lanr,
    });
  }

  let parsedValue: number | null = null;
  if (rawAnzahl || !opts.anzahlOptional) {
    const parsedNum = parseGermanNumber(
      rawAnzahl,
      opts.decimalChar ?? ",",
      Boolean(opts.allowGermanThousandsWithComma),
    );
    parsedValue = parsedNum.value;
    if (parsedNum.issue) {
      issues.push({
        ...parsedNum.issue,
        line: lineNum,
        column: "Anzahl",
        rawValue: rawAnzahl,
      });
    } else if (parsedNum.decimals > 2) {
      issues.push({
        code: "datev-excessive-decimals",
        severity: "warning",
        line: lineNum,
        column: "Anzahl",
        message: `Mehr als 2 Nachkommastellen in „${rawAnzahl}“ – mögliche Rundungsdifferenzen beim DATEV-Import.`,
        rawValue: rawAnzahl,
      });
    }
  }

  const unit = inferUnit(canonLanr, opts.unitHint, opts.bsNr);
  rows.push({
    line: lineNum,
    personalnummer: pnr,
    canonicalPersonalnummer: canonicalNumericId(pnr, alphaAllowed),
    lanr,
    canonicalLanr: lanr ? canonLanr : "",
    anzahl: parsedValue,
    rawAnzahl,
    unit,
    ...(opts.bsNr ? { bsNr: opts.bsNr } : {}),
    ...(opts.recordType ? { recordType: opts.recordType } : {}),
    ...(opts.dateStr ? { date: opts.dateStr } : {}),
    ...(opts.dayNumber !== undefined ? { dayNumber: opts.dayNumber } : {}),
    ...(opts.kostenstelle ? { kostenstelle: opts.kostenstelle } : {}),
    ...(opts.kostentraeger ? { kostentraeger: opts.kostentraeger } : {}),
    ...(opts.nbPeriod ? { nbPeriod: opts.nbPeriod } : {}),
    ...(opts.period ? { period: opts.period } : {}),
    ...(opts.isDailyRow ? { isDailyRow: true } : {}),
  });
}

function validateAdvisorAndClient(
  lineNum: number,
  advisor: string,
  client: string,
  issues: DatevIssue[],
  expectedConfig?: string,
): void {
  const advNum = INTEGER_RE.test(advisor) ? Number(advisor) : Number.NaN;
  if (!INTEGER_RE.test(advisor) || advNum < 1000 || advNum > 9999999) {
    issues.push({
      code: "datev-invalid-advisor-id",
      severity: "error",
      line: lineNum,
      column: "Beraternummer",
      message: `Ungültige Steuerberaternummer „${advisor}“ (DATEV erwartet 4–7 Ziffern, 1000–9999999).`,
      rawValue: advisor,
    });
  }
  const cliNum = INTEGER_RE.test(client) ? Number(client) : Number.NaN;
  if (!INTEGER_RE.test(client) || cliNum < 1 || cliNum > 99999) {
    issues.push({
      code: "datev-invalid-client-id",
      severity: "error",
      line: lineNum,
      column: "Mandantennummer",
      message: `Ungültige Mandantennummer „${client}“ (DATEV erwartet 1–5 Ziffern, 1–99999).`,
      rawValue: client,
    });
  }
  if (expectedConfig) {
    const cfg = validateConfigString(expectedConfig);
    if (
      cfg &&
      (canonicalNumericId(cfg.advisorId) !== canonicalNumericId(advisor) ||
        canonicalNumericId(cfg.clientId) !== canonicalNumericId(client))
    ) {
      issues.push({
        code: "datev-config-mismatch",
        severity: "error",
        line: lineNum,
        column: null,
        message: `Kopfzeile (${advisor}|${client}) stimmt nicht mit erwarteter Konfiguration (${cfg.advisorId}|${cfg.clientId}) überein.`,
      });
    }
  }
}

function validateZeitstrom10Col(
  lines: readonly string[],
  issues: DatevIssue[],
  rows: DatevParsedRow[],
  headerInfo: { advisorId: string | null; clientId: string | null; period: string | null; target: string | null; versionSst: string | null },
  options: DatevValidationOptions,
): void {
  const firstIdx = lines.findIndex((l) => l.trim().length > 0 && !l.trim().startsWith("*"));
  if (firstIdx === -1) return;
  const first = lines[firstIdx]!;
  if (!first.includes(";") && first.includes(",")) {
    issues.push({
      code: "datev-wrong-delimiter",
      severity: "error",
      line: firstIdx + 1,
      column: null,
      message: "Komma- statt Semikolon-Trennzeichen erkannt (DATEV erwartet „;“).",
    });
    return;
  }

  const hSplit = splitDelimitedLine(first, ";");
  if (hSplit.unclosedQuote) {
    issues.push({
      code: "datev-unclosed-quote",
      severity: "error",
      line: firstIdx + 1,
      column: null,
      message: "Nicht geschlossener Stringbegrenzer in Kopfzeile.",
    });
  }
  const hFields = hSplit.fields;
  if (hFields.length !== 3) {
    issues.push({
      code: "datev-zeitstrom-header-columns",
      severity: "error",
      line: firstIdx + 1,
      column: null,
      message: `zeitstrom-DATEV-Kopfzeile muss genau 3 Felder enthalten (Beraternummer;Mandantennummer;MM/YYYY), gefunden: ${hFields.length}.`,
    });
  } else {
    const advisor = hFields[0]!.trim();
    const client = hFields[1]!.trim();
    const period = hFields[2]!.trim();
    headerInfo.advisorId = advisor || null;
    headerInfo.clientId = client || null;
    headerInfo.period = period || null;

    validateAdvisorAndClient(firstIdx + 1, advisor, client, issues, options.expectedConfig);
    if (!/^(0[1-9]|1[0-2])\/\d{4}$/.test(period)) {
      issues.push({
        code: "datev-invalid-period",
        severity: "error",
        line: firstIdx + 1,
        column: "Abrechnungsmonat",
        message: `Ungültiger Abrechnungsmonat „${period}“ (erwartet MM/YYYY).`,
        rawValue: period,
      });
    }
  }

  for (let i = firstIdx + 1; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i]!;
    if (!raw.trim()) {
      issues.push({
        code: "datev-blank-line",
        severity: "warning",
        line: lineNum,
        column: null,
        message: `Leerzeile in Zeile ${lineNum}.`,
      });
      continue;
    }
    const split = splitDelimitedLine(raw, ";");
    if (split.unclosedQuote) {
      issues.push({
        code: "datev-unclosed-quote",
        severity: "error",
        line: lineNum,
        column: null,
        message: `Nicht geschlossener Stringbegrenzer in Zeile ${lineNum}.`,
      });
      continue;
    }
    const cols = split.fields;
    if (cols.length !== 10) {
      issues.push({
        code: "datev-column-count-mismatch",
        severity: "error",
        line: lineNum,
        column: null,
        message: `zeitstrom-DATEV-Datenzeile muss genau 10 Semikolon-Spalten haben, gefunden: ${cols.length}.`,
      });
      continue;
    }
    validateMovementCommon(
      {
        lineNum,
        pnrRaw: cols[1]!,
        lanrRaw: cols[3]!,
        anzahlRaw: cols[5]!,
      },
      issues,
      rows,
    );
  }
}

function validateZeitstrom3Col(lines: readonly string[], issues: DatevIssue[], rows: DatevParsedRow[]): void {
  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i]!;
    if (!raw.trim() || raw.trim().startsWith("*")) continue;
    const split = splitDelimitedLine(raw, ";");
    if (split.unclosedQuote) {
      issues.push({
        code: "datev-unclosed-quote",
        severity: "error",
        line: lineNum,
        column: null,
        message: `Nicht geschlossener Stringbegrenzer in Zeile ${lineNum}.`,
      });
      continue;
    }
    const cols = split.fields;
    if (cols.length !== 3) {
      issues.push({
        code: "datev-column-count-mismatch",
        severity: "error",
        line: lineNum,
        column: null,
        message: `3-Spalten-DATEV-Zeile muss genau 3 Felder haben (Personalnummer;LANr;Anzahl), gefunden: ${cols.length}.`,
      });
      continue;
    }
    validateMovementCommon(
      {
        lineNum,
        pnrRaw: cols[0]!,
        lanrRaw: cols[1]!,
        anzahlRaw: cols[2]!,
      },
      issues,
      rows,
    );
  }
}

interface LodasRecordSchema {
  satzNr: string | null;
  tableName: string | null;
  fields: string[];
  hasTrailingEmpty: boolean;
}

const KNOWN_LODAS_PREFIX_RE = /^u_lod_(?:bwd|psd|mnd|knd|fir)_/;
const KNOWN_LODAS_BWD_TABLES = new Set([
  "u_lod_bwd_buchung_standard",
  "u_lod_bwd_buchung_nb",
  "u_lod_bwd_buchung_nachber",
  "u_lod_bwd_buchung_sofort",
  "u_lod_bwd_buchung_kalendarium",
  "u_lod_bwd_kalendarium",
  "u_lod_bwd_fehlzeit",
  "u_lod_bwd_fehlzeiten",
  "u_lod_bwd_zeitwirtschaft",
  "u_lod_bwd_arbeitszeit",
  "u_lod_bwd_lohnart",
  "u_lod_bwd_festbezug",
  "u_lod_bwd_nettobezug",
  "u_lod_bwd_baulohn",
  "u_lod_bwd_kug",
  "u_lod_bwd_urlaub",
]);

function stripTrailingEmptyField(fields: string[]): { fields: string[]; hadTrailing: boolean } {
  if (fields.length > 0 && fields[fields.length - 1] === "") {
    return { fields: fields.slice(0, -1), hadTrailing: true };
  }
  return { fields, hadTrailing: false };
}

function alignLodasRowColumns(rawFields: string[], expectedLen: number): string[] {
  if (rawFields.length === expectedLen + 1 && rawFields[rawFields.length - 1] === "") {
    return rawFields.slice(0, -1);
  }
  return rawFields;
}

function validateLodasAscii(
  lines: readonly string[],
  issues: DatevIssue[],
  rows: DatevParsedRow[],
  headerInfo: { advisorId: string | null; clientId: string | null; period: string | null; target: string | null; versionSst: string | null },
  options: DatevValidationOptions,
): void {
  let section: "none" | "allgemein" | "satzbeschreibung" | "bewegungsdaten" | "other" = "none";
  let hasAllgemein = false;
  let hasSatzbeschreibung = false;
  let hasBewegungsdaten = false;
  let hasTargetLodas = false;
  let delimiter = ";";
  let decimalChar = ",";
  let quoteChar = "'";
  let commentChar = "*";
  let dateFormat: string | undefined;
  let alphanumericPnrAllowed = false;

  const satzSchemas = new Map<string, LodasRecordSchema>();
  let fallbackSchema: LodasRecordSchema | null = null;
  let fallbackExpectedCols: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("*") || (commentChar && trimmed.startsWith(commentChar))) continue;

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const secName = trimmed.slice(1, -1).trim().toLowerCase();
      if (secName === "allgemein") {
        if (hasBewegungsdaten) {
          issues.push({
            code: "lodas-section-order",
            severity: "error",
            line: lineNum,
            column: null,
            message: "[Allgemein] muss vor [Bewegungsdaten] stehen.",
          });
        }
        section = "allgemein";
        hasAllgemein = true;
      } else if (secName === "satzbeschreibung") {
        if (hasBewegungsdaten) {
          issues.push({
            code: "lodas-section-order",
            severity: "error",
            line: lineNum,
            column: null,
            message: "[Satzbeschreibung] muss vor [Bewegungsdaten] stehen.",
          });
        }
        section = "satzbeschreibung";
        hasSatzbeschreibung = true;
      } else if (secName === "bewegungsdaten") {
        section = "bewegungsdaten";
        hasBewegungsdaten = true;
      } else {
        section = "other";
      }
      continue;
    }

    if (section === "allgemein") {
      const eq = trimmed.indexOf("=");
      if (eq === -1) {
        issues.push({
          code: "lodas-invalid-allgemein-line",
          severity: "error",
          line: lineNum,
          column: null,
          message: `Ungültige Zeile in [Allgemein] (erwartet Schlüssel=Wert): „${trimmed}“.`,
        });
        continue;
      }
      const key = trimmed.slice(0, eq).trim().toLowerCase();
      const val = trimmed.slice(eq + 1).trim();
      if (key === "ziel") {
        headerInfo.target = val;
        if (val.toUpperCase() === "LODAS") {
          hasTargetLodas = true;
        } else {
          issues.push({
            code: "lodas-unexpected-target",
            severity: "error",
            line: lineNum,
            column: "Ziel",
            message: `LODAS-Ziel ungültig: „${val}“ (erwartet „LODAS“).`,
            rawValue: val,
          });
        }
      } else if (key === "version_sst" || key === "version") {
        headerInfo.versionSst = val;
      } else if (key === "beraternr" || key === "beraternummer") {
        headerInfo.advisorId = val;
        const advNum = INTEGER_RE.test(val) ? Number(val) : Number.NaN;
        if (!INTEGER_RE.test(val) || advNum < 1000 || advNum > 9999999) {
          issues.push({
            code: "datev-invalid-advisor-id",
            severity: "error",
            line: lineNum,
            column: "BeraterNr",
            message: `Ungültige Beraternummer „${val}“ (erwartet 4–7 Ziffern, 1000–9999999).`,
            rawValue: val,
          });
        }
      } else if (key === "mandantennr" || key === "mandantennummer") {
        headerInfo.clientId = val;
        const cliNum = INTEGER_RE.test(val) ? Number(val) : Number.NaN;
        if (!INTEGER_RE.test(val) || cliNum < 1 || cliNum > 99999) {
          issues.push({
            code: "datev-invalid-client-id",
            severity: "error",
            line: lineNum,
            column: "MandantenNr",
            message: `Ungültige Mandantennummer „${val}“ (erwartet 1–5 Ziffern, 1–99999).`,
            rawValue: val,
          });
        }
      } else if (key === "abrmonat" || key === "abrechnungsmonat" || key === "bearbeitungsmonat") {
        headerInfo.period = val;
        if (!parsePeriod(val)) {
          issues.push({
            code: "datev-invalid-period",
            severity: "error",
            line: lineNum,
            column: key,
            message: `Ungültiger Abrechnungs-/Bearbeitungsmonat „${val}“ (erwartet MM/JJJJ, MM.JJJJ, MMJJJJ oder JJJJ-MM).`,
            rawValue: val,
          });
        }
      } else if (key === "feldtrennzeichen" && val.length === 1) {
        delimiter = val;
      } else if (key === "zahlenkomma" && (val === "," || val === ".")) {
        decimalChar = val;
      } else if (key === "stringbegrenzer" && val.length <= 1) {
        quoteChar = val;
      } else if (key === "kommentarzeichen" && val.length === 1) {
        commentChar = val;
      } else if (key === "datumsformat") {
        dateFormat = val.toUpperCase();
      } else if (key === "betrieblichepnrverwenden") {
        alphanumericPnrAllowed = val.toLowerCase() === "ja" || val === "1" || val.toLowerCase() === "true";
      }
      continue;
    }

    if (section === "satzbeschreibung") {
      const split = splitDelimitedLine(trimmed, delimiter, quoteChar);
      const { fields: cleanFields, hadTrailing } = stripTrailingEmptyField(split.fields);
      if (cleanFields.length >= 3 && INTEGER_RE.test(cleanFields[0]!.trim()) && /^u_lod_/i.test(cleanFields[1]!.trim())) {
        const satzNr = cleanFields[0]!.trim();
        const tableName = cleanFields[1]!.trim().toLowerCase();
        const schemaFields = cleanFields.slice(2).map(normalizeHeaderToken);
        if (
          !KNOWN_LODAS_PREFIX_RE.test(tableName) ||
          (tableName.startsWith("u_lod_bwd_") && !KNOWN_LODAS_BWD_TABLES.has(tableName))
        ) {
          issues.push({
            code: "lodas-unknown-table-name",
            severity: "warning",
            line: lineNum,
            column: "Tabellenname",
            message: `Unbekannter LODAS-Tabellenname „${tableName}“ in [Satzbeschreibung] – Schreibweise gegen DATEV Schnittstellenhandbuch Dok. 1080789 prüfen.`,
            rawValue: tableName,
          });
        }
        satzSchemas.set(satzNr, {
          satzNr,
          tableName,
          fields: schemaFields,
          hasTrailingEmpty: hadTrailing,
        });
      } else if (cleanFields.length >= 3) {
        fallbackSchema = {
          satzNr: null,
          tableName: null,
          fields: cleanFields.map(normalizeHeaderToken),
          hasTrailingEmpty: hadTrailing,
        };
      }
      continue;
    }

    if (section === "bewegungsdaten") {
      const split = splitDelimitedLine(rawLine.trim(), delimiter, quoteChar);
      if (split.unclosedQuote) {
        issues.push({
          code: "datev-unclosed-quote",
          severity: "error",
          line: lineNum,
          column: null,
          message: `Nicht geschlossener Stringbegrenzer (${quoteChar}) in [Bewegungsdaten] Zeile ${lineNum}.`,
        });
        continue;
      }
      const rawCols = split.fields;

      if (satzSchemas.size > 0) {
        const satzNr = (rawCols[0] ?? "").trim();
        const schema = satzSchemas.get(satzNr);
        if (!schema) {
          issues.push({
            code: "lodas-unknown-record-type",
            severity: "error",
            line: lineNum,
            column: "Satznummer",
            message: `Unbekannte Satznummer „${satzNr}“ in [Bewegungsdaten] (nicht in [Satzbeschreibung] definiert).`,
            rawValue: satzNr,
          });
          continue;
        }
        const expectedLen = 1 + schema.fields.length;
        const cols = alignLodasRowColumns(rawCols, expectedLen);
        if (cols.length !== expectedLen) {
          issues.push({
            code: "datev-column-count-mismatch",
            severity: "error",
            line: lineNum,
            column: null,
            message: `Satzart ${satzNr} (${schema.tableName}): erwartet ${expectedLen} Felder, gefunden ${cols.length}.`,
          });
          continue;
        }
        const dataVals = cols.slice(1);
        validateLodasMappedRow(
          lineNum,
          schema.fields,
          dataVals,
          {
            satzNr,
            tableName: schema.tableName,
            dateFormat,
            decimalChar,
            alphanumericPnrAllowed,
          },
          issues,
          rows,
        );
      } else if (fallbackSchema) {
        const cols = alignLodasRowColumns(rawCols, fallbackSchema.fields.length);
        if (cols.length !== fallbackSchema.fields.length) {
          issues.push({
            code: "datev-column-count-mismatch",
            severity: "error",
            line: lineNum,
            column: null,
            message: `Inkonsistente Spaltenanzahl in [Bewegungsdaten]: erwartet ${fallbackSchema.fields.length} gemäß [Satzbeschreibung], gefunden ${cols.length}.`,
          });
          continue;
        }
        validateLodasMappedRow(
          lineNum,
          fallbackSchema.fields,
          cols,
          {
            satzNr: null,
            tableName: null,
            dateFormat,
            decimalChar,
            alphanumericPnrAllowed,
          },
          issues,
          rows,
        );
      } else {
        const { fields: cols } = stripTrailingEmptyField(rawCols);
        // Headerless fallback
        if (fallbackExpectedCols === null) fallbackExpectedCols = cols.length;
        else if (cols.length !== fallbackExpectedCols) {
          issues.push({
            code: "datev-column-count-mismatch",
            severity: "error",
            line: lineNum,
            column: null,
            message: `Inkonsistente Spaltenanzahl in [Bewegungsdaten]: erwartet ${fallbackExpectedCols}, gefunden ${cols.length}.`,
          });
          continue;
        }
        if (cols.length < 3) {
          issues.push({
            code: "lodas-too-few-columns",
            severity: "error",
            line: lineNum,
            column: null,
            message: `Zu wenige Spalten in [Bewegungsdaten] (${cols.length} < 3).`,
          });
          continue;
        }
        let pnrIdx = 0;
        let lanrIdx = 1;
        let valIdx = 2;
        let dateStr: string | undefined;
        if (cols.length >= 4 && parseDateToken(cols[0]!).valid) {
          dateStr = cols[0]!.trim();
          pnrIdx = 1;
          lanrIdx = 2;
          valIdx = 3;
        }
        validateMovementCommon(
          {
            lineNum,
            pnrRaw: cols[pnrIdx]!,
            lanrRaw: cols[lanrIdx]!,
            anzahlRaw: cols[valIdx]!,
            decimalChar,
            alphanumericPnrAllowed,
            ...(dateStr ? { dateStr } : {}),
          },
          issues,
          rows,
        );
      }
    }
  }

  if (!hasAllgemein) {
    issues.push({
      code: "lodas-missing-allgemein",
      severity: "error",
      line: null,
      column: null,
      message: "LODAS-ASCII-Datei enthält keinen [Allgemein]-Abschnitt.",
    });
  } else {
    if (!hasTargetLodas && !issues.some((i) => i.code === "lodas-unexpected-target")) {
      issues.push({
        code: "lodas-missing-target",
        severity: "error",
        line: null,
        column: "Ziel",
        message: "Pflichtangabe „Ziel=LODAS“ fehlt im Abschnitt [Allgemein] (führt in LODAS zu LO17712).",
      });
    }
    if (!headerInfo.advisorId) {
      issues.push({
        code: "lodas-missing-advisor-id",
        severity: "error",
        line: null,
        column: "BeraterNr",
        message: "Pflichtangabe „BeraterNr“ fehlt im Abschnitt [Allgemein] (DATEV Schnittstellenhandbuch Fach 2).",
      });
    }
    if (!headerInfo.clientId) {
      issues.push({
        code: "lodas-missing-client-id",
        severity: "error",
        line: null,
        column: "MandantenNr",
        message: "Pflichtangabe „MandantenNr“ fehlt im Abschnitt [Allgemein] (DATEV Schnittstellenhandbuch Fach 2).",
      });
    }
  }

  if (!hasSatzbeschreibung) {
    issues.push({
      code: "lodas-missing-satzbeschreibung",
      severity: "error",
      line: null,
      column: null,
      message: "LODAS-ASCII-Datei enthält keinen [Satzbeschreibung]-Abschnitt (Pflicht für Bewegungsdaten-Importe).",
    });
  } else if (satzSchemas.size === 0 && fallbackSchema === null) {
    issues.push({
      code: "lodas-empty-satzbeschreibung",
      severity: "error",
      line: null,
      column: null,
      message: "Abschnitt [Satzbeschreibung] enthält keine gültige Satzdefinition (z. B. 1;u_lod_bwd_buchung_standard;pnr#bwd;...).",
    });
  }

  if (!hasBewegungsdaten) {
    issues.push({
      code: "lodas-missing-bewegungsdaten",
      severity: "error",
      line: null,
      column: null,
      message: "LODAS-ASCII-Datei enthält keinen [Bewegungsdaten]-Abschnitt.",
    });
  }

  // Verify expectedConfig against LODAS [Allgemein] BeraterNr / MandantenNr — NEVER silently skip when missing!
  if (options.expectedConfig) {
    const cfg = validateConfigString(options.expectedConfig);
    if (cfg) {
      if (
        !headerInfo.advisorId ||
        !headerInfo.clientId ||
        canonicalNumericId(cfg.advisorId) !== canonicalNumericId(headerInfo.advisorId) ||
        canonicalNumericId(cfg.clientId) !== canonicalNumericId(headerInfo.clientId)
      ) {
        issues.push({
          code: "datev-config-mismatch",
          severity: "error",
          line: null,
          column: null,
          message: `LODAS-Kopf (${headerInfo.advisorId ?? "fehlt"}|${headerInfo.clientId ?? "fehlt"}) stimmt nicht mit erwarteter Konfiguration (${cfg.advisorId}|${cfg.clientId}) überein.`,
        });
      }
    }
  }
}

function validateLodasMappedRow(
  lineNum: number,
  fields: readonly string[],
  vals: readonly string[],
  ctx: {
    satzNr: string | null;
    tableName: string | null;
    dateFormat?: string | undefined;
    decimalChar: string;
    alphanumericPnrAllowed: boolean;
  },
  issues: DatevIssue[],
  rows: DatevParsedRow[],
): void {
  const pnrIdx = fields.findIndex(isPnrHeader);
  const lanrIdx = fields.findIndex(isLanrHeader);
  const bsIdx = fields.findIndex(isBsNrHeader);
  const kstIdx = fields.findIndex(isKstHeader);
  const ktrIdx = fields.findIndex(isKtrHeader);
  const nbIdx = fields.findIndex(isNbPeriodHeader);
  const dateIdx = fields.findIndex(isFullDateHeader);
  const dayNumIdx = fields.findIndex(isDayNumberHeader);

  const hoursIdx = fields.findIndex(isHoursHeader);
  const daysIdx = fields.findIndex(isDaysHeader);
  const amountIdx = fields.findIndex(isAmountHeader);
  const genericIdx = fields.findIndex(isGenericValueHeader);

  // Pick active value column + unit hint
  let valRaw = "";
  let unitHint: DatevValueUnit = "unknown";
  let activeFieldName = "";
  const valueCandidates: Array<{ idx: number; unit: DatevValueUnit }> = (
    [
      { idx: hoursIdx, unit: "hours" as const },
      { idx: daysIdx, unit: "days" as const },
      { idx: amountIdx, unit: "amount" as const },
      { idx: genericIdx, unit: "unknown" as const },
    ] satisfies Array<{ idx: number; unit: DatevValueUnit }>
  ).filter((c) => c.idx !== -1);

  const filledCandidates = valueCandidates.filter((c) => (vals[c.idx] ?? "").trim().length > 0);
  if (filledCandidates.length > 0) {
    const primary = filledCandidates[0]!;
    valRaw = vals[primary.idx]!;
    unitHint = primary.unit;
    activeFieldName = fields[primary.idx] ?? "";
    // Validate any secondary filled value columns so unparseable values never slip through silently
    for (let k = 1; k < filledCandidates.length; k++) {
      const sec = filledCandidates[k]!;
      const secRaw = vals[sec.idx]!;
      const secParsed = parseGermanNumber(secRaw, ctx.decimalChar);
      if (secParsed.issue) {
        issues.push({
          ...secParsed.issue,
          line: lineNum,
          column: fields[sec.idx] ?? "Wert",
          rawValue: secRaw,
        });
      }
    }
  } else if (valueCandidates.length > 0) {
    valRaw = vals[valueCandidates[0]!.idx] ?? "";
    unitHint = valueCandidates[0]!.unit;
    activeFieldName = fields[valueCandidates[0]!.idx] ?? "";
  }

  const isDailyRow =
    unitHint === "hours" &&
    (/stunden_pro_tag|std_tag|tagesstunden/i.test(activeFieldName) ||
      Boolean(ctx.tableName?.includes("kalendarium")));

  let dateStr: string | undefined;
  if (dateIdx !== -1 && (vals[dateIdx] ?? "").trim()) {
    const rawDate = vals[dateIdx]!.trim();
    const parsed = parseDateToken(rawDate, ctx.dateFormat);
    if (!parsed.valid) {
      issues.push({
        code: parsed.iso && ctx.dateFormat ? "datev-date-format-mismatch" : "datev-invalid-date",
        severity: "error",
        line: lineNum,
        column: fields[dateIdx] ?? "Datum",
        message:
          parsed.iso && ctx.dateFormat
            ? `Datum „${rawDate}“ widerspricht konfiguriertem Datumsformat ${ctx.dateFormat}.`
            : `Ungültiges Kalenderdatum „${rawDate}“.`,
        rawValue: rawDate,
      });
    } else {
      dateStr = rawDate;
      // In LODAS, `abrechnung_zeitraum` must be the 1st of the month (01.MM.JJJJ)
      if (fields[dateIdx] === "abrechnung_zeitraum" && parsed.day !== 1) {
        issues.push({
          code: "lodas-period-date-not-first",
          severity: "warning",
          line: lineNum,
          column: "abrechnung_zeitraum",
          message: `abrechnung_zeitraum „${rawDate}“ ist nicht der 1. des Monats (LODAS erwartet den Monatsersten).`,
          rawValue: rawDate,
        });
      }
    }
  }

  let dayNumber: number | undefined;
  if (dayNumIdx !== -1 && (vals[dayNumIdx] ?? "").trim()) {
    const rawDay = vals[dayNumIdx]!.trim();
    if (!INTEGER_RE.test(rawDay)) {
      issues.push({
        code: "datev-invalid-day-number",
        severity: "error",
        line: lineNum,
        column: "TagNr",
        message: `Ungültige TagNr „${rawDay}“.`,
        rawValue: rawDay,
      });
    } else {
      dayNumber = Number(rawDay);
    }
  }

  const bsNrRaw = bsIdx !== -1 ? (vals[bsIdx] ?? "").trim() : undefined;
  const bsNrCanon = bsNrRaw ? canonicalNumericId(bsNrRaw) : undefined;
  const lanrForbidden = bsNrCanon === "71" || bsNrCanon === "72";
  const lanrOptional = ctx.tableName?.includes("fehlzeit") || false;
  const nbPeriod = nbIdx !== -1 ? (vals[nbIdx] ?? "").trim() || undefined : undefined;
  if (nbPeriod && !parsePeriod(nbPeriod) && !parseDateToken(nbPeriod, ctx.dateFormat).valid) {
    issues.push({
      code: "datev-invalid-period",
      severity: "error",
      line: lineNum,
      column: fields[nbIdx] ?? "nb_datum_mm",
      message: `Ungültiger Nachberechnungsmonat „${nbPeriod}“ (erwartet MM/JJJJ, MM.JJJJ, MMJJJJ oder JJJJ-MM).`,
      rawValue: nbPeriod,
    });
  }

  validateMovementCommon(
    {
      lineNum,
      pnrRaw: pnrIdx !== -1 ? (vals[pnrIdx] ?? "") : "",
      lanrRaw: lanrIdx !== -1 ? (vals[lanrIdx] ?? "") : "",
      anzahlRaw: valRaw,
      unitHint,
      decimalChar: ctx.decimalChar,
      alphanumericPnrAllowed: ctx.alphanumericPnrAllowed,
      lanrForbidden,
      lanrOptional,
      ...(bsNrCanon ? { bsNr: bsNrCanon } : {}),
      ...(ctx.satzNr ? { recordType: ctx.satzNr } : {}),
      ...(dateStr ? { dateStr } : {}),
      ...(dayNumber !== undefined ? { dayNumber } : {}),
      ...(kstIdx !== -1 && vals[kstIdx]?.trim() ? { kostenstelle: vals[kstIdx]!.trim() } : {}),
      ...(ktrIdx !== -1 && vals[ktrIdx]?.trim() ? { kostentraeger: vals[ktrIdx]!.trim() } : {}),
      ...(nbPeriod ? { nbPeriod } : {}),
      ...(isDailyRow ? { isDailyRow: true } : {}),
    },
    issues,
    rows,
  );
}

function validateLugCsv(
  lines: readonly string[],
  issues: DatevIssue[],
  rows: DatevParsedRow[],
  headerInfo: { advisorId: string | null; clientId: string | null; period: string | null; target: string | null; versionSst: string | null },
  options: DatevValidationOptions,
): void {
  const firstIdx = lines.findIndex((l) => l.trim().length > 0 && !l.trim().startsWith("*"));
  if (firstIdx === -1) return;
  const firstLine = lines[firstIdx]!;
  if (!firstLine.includes(";") && firstLine.includes(",")) {
    issues.push({
      code: "datev-wrong-delimiter",
      severity: "error",
      line: firstIdx + 1,
      column: null,
      message: "Komma- statt Semikolon-Trennzeichen erkannt (DATEV LuG erwartet „;“).",
    });
    return;
  }

  const firstSplit = splitDelimitedLine(firstLine, ";");
  const firstRawFields = firstSplit.fields;

  // Support official DATEV LuG Vorlaufzeile format (Dok. 9231985, e.g. `128588;53700;05/2020`
  // followed by movement rows like `47511;3;1;1000;6,20;0,80;;;;Prod4567;BXK3494;`)
  const isVorlaufHeader =
    firstRawFields.length === 3 &&
    INTEGER_RE.test(firstRawFields[0]!.trim()) &&
    INTEGER_RE.test(firstRawFields[1]!.trim()) &&
    parsePeriod(firstRawFields[2]!.trim()) !== null;

  if (isVorlaufHeader) {
    const advisor = firstRawFields[0]!.trim();
    const client = firstRawFields[1]!.trim();
    const period = firstRawFields[2]!.trim();
    headerInfo.advisorId = advisor;
    headerInfo.clientId = client;
    headerInfo.period = period;
    validateAdvisorAndClient(firstIdx + 1, advisor, client, issues, options.expectedConfig);

    // Official DATEV LuG Standard-ASCII-Schnittstelle (Dok. 9231985):
    // Positional fields:
    //   [0] Personalnummer
    //   [1] TagNr (1..31, optional for monthly rows)
    //   [2] Kalender-/Ausfallschlüssel (e.g. 1, F, U, K, GR, BR, ME — optional; makes LANr optional)
    //   [3] Lohnart (LANr)
    //   [4] Stunden | [5] Tage | [6] Betrag/Wert | [7] Faktor/Stundensatz | [8] Zuschlag
    //   [9] Kostenstelle | [10] Kostenträger
    // Trailing empty optional fields may be omitted (3..12 columns).
    for (let i = firstIdx + 1; i < lines.length; i++) {
      const lineNum = i + 1;
      const raw = lines[i]!;
      if (!raw.trim() || raw.trim().startsWith("*")) continue;
      const split = splitDelimitedLine(raw, ";");
      if (split.unclosedQuote) {
        issues.push({
          code: "datev-unclosed-quote",
          severity: "error",
          line: lineNum,
          column: null,
          message: `Nicht geschlossener Stringbegrenzer in LuG-Zeile ${lineNum}.`,
        });
        continue;
      }
      const { fields: cols } = stripTrailingEmptyField(split.fields);
      if (cols.length < 3 || cols.length > 12) {
        issues.push({
          code: cols.length < 3 ? "lug-too-few-columns" : "datev-column-count-mismatch",
          severity: "error",
          line: lineNum,
          column: null,
          message: `LuG-Standard-Bewegungszeile erwartet 3–12 Felder gemäß DATEV Dok. 9231985, gefunden: ${cols.length}.`,
        });
        continue;
      }
      const rawTag = (cols[1] ?? "").trim();
      let dayNumber: number | undefined;
      if (rawTag && INTEGER_RE.test(rawTag)) {
        dayNumber = Number(rawTag);
      } else if (rawTag) {
        issues.push({
          code: "datev-invalid-day-number",
          severity: "error",
          line: lineNum,
          column: "TagNr",
          message: `Ungültige TagNr/Satzkennzahl „${rawTag}“ in LuG-Zeile ${lineNum}.`,
          rawValue: rawTag,
        });
      }

      const calendarKey = (cols[2] ?? "").trim();
      const lanrRaw = (cols[3] ?? "").trim();
      const hoursRaw = (cols[4] ?? "").trim();
      const daysRaw = (cols[5] ?? "").trim();
      const amountRaw = (cols[6] ?? "").trim();

      const valueChoices: Array<{ idx: number; raw: string; unit: DatevValueUnit }> = [
        { idx: 4, raw: hoursRaw, unit: "hours" },
        { idx: 5, raw: daysRaw, unit: "days" },
        { idx: 6, raw: amountRaw, unit: "amount" },
      ];
      const filledValues = valueChoices.filter((v) => v.raw.length > 0);
      const isPureCalendarAbsence = filledValues.length === 0 && calendarKey.length > 0;
      const primaryVal = filledValues[0];

      // Validate all other filled numeric columns (cols 4..8 excluding primary)
      const primaryIdx = primaryVal?.idx ?? -1;
      for (const extraIdx of [4, 5, 6, 7, 8]) {
        if (extraIdx === primaryIdx) continue;
        const extraRaw = (cols[extraIdx] ?? "").trim();
        if (extraRaw) {
          const parsedExtra = parseGermanNumber(extraRaw, ",", true);
          if (parsedExtra.issue) {
            issues.push({
              ...parsedExtra.issue,
              line: lineNum,
              column: `Spalte_${extraIdx + 1}`,
              rawValue: extraRaw,
            });
          }
        }
      }

      const kst = (cols[9] ?? "").trim() || undefined;
      const ktr = (cols[10] ?? "").trim() || undefined;
      validateMovementCommon(
        {
          lineNum,
          pnrRaw: cols[0] ?? "",
          lanrRaw,
          anzahlRaw: primaryVal?.raw ?? "",
          unitHint: primaryVal?.unit ?? "unknown",
          lanrOptional: calendarKey.length > 0,
          anzahlOptional: isPureCalendarAbsence,
          allowGermanThousandsWithComma: true,
          period,
          ...(dayNumber !== undefined ? { dayNumber } : {}),
          ...(kst ? { kostenstelle: kst } : {}),
          ...(ktr ? { kostentraeger: ktr } : {}),
        },
        issues,
        rows,
      );
    }
    return;
  }

  const { fields: strippedFirstRaw, hadTrailing: headerHadTrailing } = stripTrailingEmptyField(firstRawFields);
  const firstColsTrimmed = (headerHadTrailing ? strippedFirstRaw : firstRawFields).map(normalizeHeaderToken);
  const expectedCols = firstColsTrimmed.length;
  if (expectedCols < 3) {
    issues.push({
      code: "lug-too-few-columns",
      severity: "error",
      line: firstIdx + 1,
      column: null,
      message: `LuG-Bewegungsdaten benötigen mindestens 3 Semikolon-Spalten, gefunden: ${expectedCols}.`,
    });
    return;
  }

  const hasHeader =
    firstColsTrimmed.some(isPnrHeader) ||
    firstColsTrimmed.some(isLanrHeader) ||
    firstColsTrimmed.some(isHoursHeader) ||
    firstColsTrimmed.some(isAmountHeader);

  let pnrIdx = 0;
  let lanrIdx = 1;
  let hoursIdx = -1;
  let daysIdx = -1;
  let amountIdx = -1;
  let genericValIdx = 2;
  let dateIdx = -1;
  let dayNumIdx = -1;
  let periodIdx = -1;
  let kstIdx = -1;
  let ktrIdx = -1;

  if (hasHeader) {
    pnrIdx = firstColsTrimmed.findIndex(isPnrHeader);
    lanrIdx = firstColsTrimmed.findIndex(isLanrHeader);
    hoursIdx = firstColsTrimmed.findIndex(isHoursHeader);
    daysIdx = firstColsTrimmed.findIndex(isDaysHeader);
    amountIdx = firstColsTrimmed.findIndex(isAmountHeader);
    genericValIdx = firstColsTrimmed.findIndex(isGenericValueHeader);
    dateIdx = firstColsTrimmed.findIndex(isFullDateHeader);
    dayNumIdx = firstColsTrimmed.findIndex(isDayNumberHeader);
    periodIdx = firstColsTrimmed.findIndex(isPeriodHeader);
    kstIdx = firstColsTrimmed.findIndex(isKstHeader);
    ktrIdx = firstColsTrimmed.findIndex(isKtrHeader);

    const hasAnyValueCol = hoursIdx !== -1 || daysIdx !== -1 || amountIdx !== -1 || genericValIdx !== -1;
    if (pnrIdx === -1 || lanrIdx === -1 || !hasAnyValueCol) {
      issues.push({
        code: "lug-missing-required-header",
        severity: "error",
        line: firstIdx + 1,
        column: null,
        message: "LuG-Kopfzeile muss Personalnummer, Lohnart/LANr und mindestens eine Wertspalte (Stunden, Tage, Betrag, Anzahl oder Wert) enthalten.",
      });
      return;
    }
  }

  const startIndex = hasHeader ? firstIdx + 1 : firstIdx;
  for (let i = startIndex; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i]!;
    if (!raw.trim() || raw.trim().startsWith("*")) continue;
    const split = splitDelimitedLine(raw, ";");
    if (split.unclosedQuote) {
      issues.push({
        code: "datev-unclosed-quote",
        severity: "error",
        line: lineNum,
        column: null,
        message: `Nicht geschlossener Stringbegrenzer in LuG-Zeile ${lineNum}.`,
      });
      continue;
    }
    const rawCols = split.fields;
    const cols =
      rawCols.length === expectedCols + 1 && rawCols[rawCols.length - 1] === ""
        ? rawCols.slice(0, -1)
        : rawCols;
    if (cols.length !== expectedCols) {
      issues.push({
        code: "datev-column-count-mismatch",
        severity: "error",
        line: lineNum,
        column: null,
        message: `Spaltenanzahl (${cols.length}) weicht von Kopfzeile (${expectedCols}) ab.`,
      });
      continue;
    }

    let dateStr: string | undefined;
    if (dateIdx !== -1 && (cols[dateIdx] ?? "").trim()) {
      dateStr = cols[dateIdx]!.trim();
      if (!parseDateToken(dateStr).valid) {
        issues.push({
          code: "datev-invalid-date",
          severity: "error",
          line: lineNum,
          column: "Datum",
          message: `Ungültiges Datum „${dateStr}“ in LuG-Zeile ${lineNum}.`,
          rawValue: dateStr,
        });
      }
    }

    let dayNumber: number | undefined;
    if (dayNumIdx !== -1 && (cols[dayNumIdx] ?? "").trim()) {
      const rawDay = cols[dayNumIdx]!.trim();
      if (!INTEGER_RE.test(rawDay)) {
        issues.push({
          code: "datev-invalid-day-number",
          severity: "error",
          line: lineNum,
          column: "TagNr",
          message: `Ungültige TagNr „${rawDay}“ in LuG-Zeile ${lineNum}.`,
          rawValue: rawDay,
        });
      } else {
        dayNumber = Number(rawDay);
      }
    }

    let rowPeriodStr: string | undefined;
    if (periodIdx !== -1 && (cols[periodIdx] ?? "").trim()) {
      const rawP = cols[periodIdx]!.trim();
      if (!parsePeriod(rawP)) {
        issues.push({
          code: "datev-invalid-period",
          severity: "error",
          line: lineNum,
          column: "Abrechnungsmonat",
          message: `Ungültiger Abrechnungsmonat „${rawP}“ in LuG-Zeile ${lineNum}.`,
          rawValue: rawP,
        });
      } else {
        rowPeriodStr = rawP;
        if (!headerInfo.period) {
          headerInfo.period = rawP;
        }
      }
    }

    // Resolve value column among Stunden / Tage / Betrag / Wert — AND validate every other filled value column!
    const valueCandidates: Array<{ idx: number; unit: DatevValueUnit }> = (
      [
        { idx: hoursIdx, unit: "hours" as const },
        { idx: daysIdx, unit: "days" as const },
        { idx: amountIdx, unit: "amount" as const },
        { idx: genericValIdx, unit: "unknown" as const },
      ] satisfies Array<{ idx: number; unit: DatevValueUnit }>
    ).filter((c) => c.idx !== -1);

    const filled = valueCandidates.filter((c) => (cols[c.idx] ?? "").trim().length > 0);
    const chosen = filled[0] ?? valueCandidates[0]!;
    for (let k = 1; k < filled.length; k++) {
      const sec = filled[k]!;
      const secRaw = cols[sec.idx] ?? "";
      const secParsed = parseGermanNumber(secRaw, ",");
      if (secParsed.issue) {
        issues.push({
          ...secParsed.issue,
          line: lineNum,
          column: firstColsTrimmed[sec.idx] ?? "Wert",
          rawValue: secRaw,
        });
      }
    }

    validateMovementCommon(
      {
        lineNum,
        pnrRaw: cols[pnrIdx]!,
        lanrRaw: cols[lanrIdx]!,
        anzahlRaw: cols[chosen.idx] ?? "",
        unitHint: chosen.unit,
        ...(rowPeriodStr ? { period: rowPeriodStr } : {}),
        ...(dateStr ? { dateStr } : {}),
        ...(dayNumber !== undefined ? { dayNumber } : {}),
        ...(kstIdx !== -1 && cols[kstIdx]?.trim() ? { kostenstelle: cols[kstIdx]!.trim() } : {}),
        ...(ktrIdx !== -1 && cols[ktrIdx]?.trim() ? { kostentraeger: cols[ktrIdx]!.trim() } : {}),
      },
      issues,
      rows,
    );
  }
}

function buildDatevResult(
  dialectDetected: DatevValidationResult["dialectDetected"],
  encodingDetected: DatevEncodingDetected,
  issues: readonly DatevIssue[],
  rows: readonly DatevParsedRow[],
  header: {
    advisorId: string | null;
    clientId: string | null;
    period: string | null;
    target: string | null;
    versionSst: string | null;
  },
  totalLines: number,
): DatevValidationResult {
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  const infoCount = issues.filter((i) => i.severity === "info").length;
  const employees = new Set(rows.map((r) => r.canonicalPersonalnummer).filter(Boolean));

  const totalHoursByLanr: Record<string, number> = {};
  const totalsByUnitAndLanr = {
    hours: {} as Record<string, number>,
    days: {} as Record<string, number>,
    amount: {} as Record<string, number>,
    unknown: {} as Record<string, number>,
  };

  for (const row of rows) {
    if (row.anzahl === null) continue;
    const key = row.canonicalLanr || (row.bsNr ? `bs:${row.bsNr}` : "none");
    const bucket = totalsByUnitAndLanr[row.unit];
    bucket[key] = Math.round(((bucket[key] ?? 0) + row.anzahl) * 10000) / 10000;
    if (row.unit === "hours" || row.unit === "unknown") {
      totalHoursByLanr[key] = Math.round(((totalHoursByLanr[key] ?? 0) + row.anzahl) * 10000) / 10000;
    }
  }

  return {
    tool: "arbzg-de",
    legalBasisAsOf: LEGAL_BASIS_AS_OF,
    dialectDetected,
    encodingDetected,
    valid: errorCount === 0,
    summary: {
      totalLines,
      dataRows: rows.length,
      errorCount,
      warningCount,
      infoCount,
      employeesSeen: employees.size,
      totalHoursByLanr,
      totalsByUnitAndLanr,
    },
    header,
    issues,
    rows,
    legalNotice: LEGAL_NOTICE,
  };
}
