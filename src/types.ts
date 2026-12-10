/**
 * Core types, statutory rule defaults, and mandatory legal notice for arbzg-de.
 */

export const LEGAL_BASIS_AS_OF = "2026-12-10" as const;

export const LEGAL_NOTICE =
  "Technische Berechnung nach den gesetzlichen Grundregeln des Arbeitszeitrechts (ArbZG, JArbSchG, MuSchG) auf Basis der übergebenen Daten. Keine Rechtsberatung und keine Prüfung des Einzelfalls. Tarifverträge, Betriebsvereinbarungen, behördliche Ausnahmen und Vertragsklauseln sind nicht berücksichtigt (siehe notChecked). Herausgeber: Software 1 GmbH (zeitstrom)." as const;

export const NOT_CHECKED: readonly string[] = [
  "Lage der Pausen innerhalb der Schicht (§ 4 S. 1 ArbZG: „im Voraus feststehend“) sowie Lage bei reiner Summenangabe ohne explizite Pausenintervalle",
  "Pausenlage nach § 11 Abs. 2 JArbSchG (frühestens 1 h nach Arbeitsbeginn, spätestens 1 h vor Arbeitsende, max. 4,5 h am Stück)",
  "Nachtarbeitnehmer-Ausgleich innerhalb eines Kalendermonats / von 4 Wochen (§ 6 Abs. 2 ArbZG)",
  "Ersatzruhetag unmittelbar im Anschluss an eine Ruhezeit (§ 11 Abs. 4 ArbZG)",
  "Schichtbetriebs-Vorverlegung der Sonn- und Feiertagsruhe (§ 9 Abs. 2, 3 ArbZG)",
  "24-Stunden-Werktags-Höchstgrenze bei zwei durch ≥ 11 h getrennten Diensten am selben Tag (§ 3 S. 2 ArbZG)",
  "Berufsschulzeiten (§ 9 JArbSchG), Altersgrenzen / Vollzeitschulpflicht (§§ 2, 5, 7 JArbSchG), Soll-Regel 2 freie Samstage (§ 16 Abs. 2 S. 2 JArbSchG) & Freistellung für Feiertagsarbeit Jugendlicher (§ 18 Abs. 3 JArbSchG)",
  "Mutterschutz-Schutzfristen (§ 3 MuSchG), Stillzeiten (§ 7 MuSchG), Beschäftigungsverbote (§§ 11–16 MuSchG), Alleinarbeit sowie ärztliches Zeugnis & behördliche Genehmigung für 20–22 Uhr (§ 28 MuSchG)",
  "Arbeit bei mehreren Arbeitgebern (§ 2 Abs. 1 ArbZG) & Aufzeichnungspflichten (§ 16 Abs. 2 ArbZG, BAG 1 ABR 22/21)",
  "Personen, für die das Arbeitszeitgesetz nicht gilt (§ 18 Abs. 1 ArbZG); für Jugendliche unter 18 Jahren gilt vorrangig das JArbSchG (§ 18 Abs. 2 ArbZG) – ArbZG-Regeln laufen zur Transparenz parallel mit",
  "Gemeindespezifische Fronleichnam-Ausnahmen in Sachsen (sorbische Gemeinden) und Thüringen (Eichsfeld), sofern nicht per customHolidays aktiviert",
  "Abweichende Tarifverträge, Betriebsvereinbarungen und behördliche Ausnahmen/Bewilligungen (z. B. §§ 7, 13, 14, 15 ArbZG, § 21a JArbSchG)",
];

export type GermanStateCode =
  | "DE"
  | "DE-BW"
  | "DE-BY"
  | "DE-BE"
  | "DE-BB"
  | "DE-HB"
  | "DE-HH"
  | "DE-HE"
  | "DE-MV"
  | "DE-NI"
  | "DE-NW"
  | "DE-RP"
  | "DE-SL"
  | "DE-SN"
  | "DE-ST"
  | "DE-SH"
  | "DE-TH";

export type ShortStateCode =
  | "BW"
  | "BY"
  | "BE"
  | "BB"
  | "HB"
  | "HH"
  | "HE"
  | "MV"
  | "NI"
  | "NW"
  | "RP"
  | "SL"
  | "SN"
  | "ST"
  | "SH"
  | "TH";

export type StateInput = GermanStateCode | ShortStateCode | null | undefined;

export type AveragingPeriod = "24w" | "6m" | "12m";
export type NightPeriod = "23-06" | "22-05";
export type ReducedRestMode = "disabled" | "enabled";
export type SundayHolidayWorkMode = "warn" | "exception";
export type YouthLatestEnd = "20" | "21" | "22" | "23";
export type YouthEarliestStart = "6" | "5" | "4";
export type YouthAllowedMode = "forbidden" | "allowed";
export type YouthShiftLength = "10" | "11";

export type Severity = "blocker" | "warning" | "hint";
export type RuleFamily = "arbzg" | "jarbschg" | "muschg" | "contract" | "plan" | "datev";
export type RuleGroup = "statutory-limits" | "conflicts" | "contract" | "datev";

export interface RuleParams {
  restPeriodHours: number;
  reducedRestPeriod: ReducedRestMode;
  maxDailyHours: number;
  maxWeeklyHoursAverage: number;
  arbzgAveragingPeriod: AveragingPeriod;
  nightPeriod: NightPeriod;
  sundayHolidayWork: SundayHolidayWorkMode;
  youthLatestEnd: YouthLatestEnd;
  youthEarliestStart: YouthEarliestStart;
  youthSaturday: YouthAllowedMode;
  youthSundayHoliday: YouthAllowedMode;
  youthShiftLength: YouthShiftLength;
  maxWeeklyHours: number | null;
  maxShiftsPerWeek: number | null;
  maxMonthlyHours: readonly ["warning" | "block", number] | null;
  minShiftDurationHours: number | null;
  /**
   * Optional break under-tolerance in seconds.
   * Strict statutory ArbZG planning parity uses 0; zeitstrom monthly report
   * InsufficientBreakCheck uses 30 s rounding tolerance.
   */
  breakToleranceSeconds: number;
}

export const DEFAULT_RULE_PARAMS: RuleParams = {
  restPeriodHours: 11,
  reducedRestPeriod: "disabled",
  maxDailyHours: 10,
  maxWeeklyHoursAverage: 48,
  arbzgAveragingPeriod: "24w",
  nightPeriod: "23-06",
  sundayHolidayWork: "warn",
  youthLatestEnd: "20",
  youthEarliestStart: "6",
  youthSaturday: "forbidden",
  youthSundayHoliday: "forbidden",
  youthShiftLength: "10",
  maxWeeklyHours: null,
  maxShiftsPerWeek: null,
  maxMonthlyHours: null,
  minShiftDurationHours: null,
  breakToleranceSeconds: 0,
};

export interface BreakSegmentInput {
  start: string;
  end: string;
}

export interface WorkBlockInput {
  /** ISO-8601 local datetime in Europe/Berlin (or offset-aware ISO string). */
  start: string;
  /** ISO-8601 local datetime in Europe/Berlin (or offset-aware ISO string). */
  end: string;
  /** Explicit break seconds within the block (alternative: breakMinutes or breakSegments). */
  breakSeconds?: number;
  /** Explicit break minutes within the block. */
  breakMinutes?: number;
  /** Explicit break segments inside [start, end]; only genuine interrupting segments >= 15 min count under § 4 ArbZG. */
  breakSegments?: readonly BreakSegmentInput[];
  /** Assignment day YYYY-MM-DD (defaults to local date of start in Europe/Berlin). */
  date?: string;
  /** Optional identifier of the shift/entry. */
  shiftId?: string;
  /** Display name of the shift (default: "Schicht"). */
  name?: string;
}

export interface BreakSegmentWarning {
  shiftId?: string;
  start: string;
  end: string;
  durationSeconds: number;
  reason: "under-15-minutes" | "outside-block" | "invalid-range" | "at-shift-boundary";
}

export interface Block {
  start: string;
  end: string;
  startEpochSec: number;
  endEpochSec: number;
  breakSeconds: number;
  ignoredBreakSeconds: number;
  breakSegmentWarnings: readonly BreakSegmentWarning[];
  hasExplicitBreakSegments: boolean;
  date: string;
  shiftId: string;
  name: string;
}

export interface Duty {
  date: string;
  blocks: readonly Block[];
  start: string;
  end: string;
  startEpochSec: number;
  endEpochSec: number;
  intervals: readonly (readonly [string, string, number, number])[];
  netSeconds: number;
  breakSeconds: number;
  spanSeconds: number;
  shiftIds: readonly string[];
}

export interface ProtectionInput {
  kind: "youth" | "maternity";
  birthDate?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  consentNight20To22From?: string | null;
  consentNight20To22To?: string | null;
  consentSundayHolidayFrom?: string | null;
  consentSundayHolidayTo?: string | null;
}

export interface HolidayConfig {
  /** German state code ("DE", "DE-BY", "BY", ...) or null/undefined for nationwide only. */
  state?: StateInput;
  /** Enable Augsburger Hohes Friedensfest (08.08., Stadt Augsburg, Art. 1 Abs. 2 BayFTG). */
  augsburgerFriedensfest?: boolean;
  /** Enable Mariä Himmelfahrt (15.08.) in Bavarian municipalities with predominantly Catholic population. */
  mariaHimmelfahrt?: boolean;
  /** Additional statutory/custom holiday entries. */
  customHolidays?: readonly CustomHolidayInput[];
}

export type ZeitstromCustomHolidayId =
  | "date-8-8"
  | "date-8-15"
  | "date-12-24"
  | "date-12-31"
  | "easter-48-days-before"
  | "easter-47-days-before";

export type CustomHolidayInput =
  | { date: string; name: string; legal?: boolean }
  | { id: ZeitstromCustomHolidayId; legal?: boolean };

export interface AbsenceRangeInput {
  from: string;
  to: string;
}

export interface ArbzgEvaluationInput {
  employeeId?: string;
  employeeName?: string;
  /** ISO country code; ArbZG/JArbSchG/MuSchG rules apply only for "DE" (default "DE"). */
  country?: string;
  state?: StateInput;
  augsburgerFriedensfest?: boolean;
  mariaHimmelfahrt?: boolean;
  customHolidays?: readonly CustomHolidayInput[];
  blocks: readonly WorkBlockInput[];
  absences?: readonly AbsenceRangeInput[];
  protections?: readonly ProtectionInput[];
  /** Known ISO week Mondays YYYY-MM-DD (if omitted, boundaries are bounded to the provided data span unless assumeOpenBoundaries is true). */
  knownWeeks?: readonly string[];
  /**
   * Shift-planner parity mode: assume the timeline has complete knowledge outside the provided blocks
   * (open rest before first duty & free days before/after timeline). Default: false (safe standalone mode).
   */
  assumeOpenBoundaries?: boolean;
  /** Reference workday seconds per weekday (0=Mon..6=Sun) for J02 holiday credits. */
  referenceSecondsByWeekday?: readonly number[];
  contractWeeklyHours?: number | null;
  params?: Partial<RuleParams>;
  window?: { from: string; to: string };
  /** Include JArbSchG rules (J01–J10). Defaults to true when a youth protection is present, otherwise false. */
  includeJArbSchG?: boolean;
  /** Include MuSchG rules (M01–M06). Defaults to true when a maternity protection is present, otherwise false. */
  includeMuSchG?: boolean;
  /** Include optional contract band rules (C01–C05) when configured (default: true). */
  includeContract?: boolean;
  /** Check >6 h uninterrupted working stretch when explicit breakSegments or split blocks with <15 min gaps exist (default: true). */
  checkUninterruptedSixHours?: boolean;
}

export interface Finding {
  ref: string;
  code: string;
  title: string;
  norm: string | null;
  family: RuleFamily;
  group: RuleGroup;
  severity: Severity;
  date: string | null;
  personId: string;
  shiftIds: readonly string[];
  subjectShiftId: string | null;
  windowId: string | null;
  intrinsic: boolean;
  context: Record<string, string | number | boolean | null>;
  details: string;
}

export interface RuleDefinition {
  ref: string;
  code: string;
  title: string;
  norm: string | null;
  family: RuleFamily;
  group: RuleGroup;
  severity: Severity;
  canBeIntrinsic: boolean;
  suppressible: boolean;
  protected: boolean;
  horizon: string;
  parameters: readonly (keyof RuleParams)[];
  contextKeys: readonly string[];
  description: string;
}

export interface EvaluationSummary {
  totalFindings: number;
  blockers: number;
  warnings: number;
  hints: number;
  byCode: Record<string, number>;
  /** True when neither blockers nor warnings were triggered for the provided data. */
  noStatutoryLimitHit: boolean;
  /** @deprecated Backwards-compatible alias for `noStatutoryLimitHit` (kept in 0.1.x). */
  compliantTechnicalPrecheck: boolean;
}

export interface ArbzgEvaluationResult {
  tool: "arbzg-de";
  version: string;
  legalBasisAsOf: typeof LEGAL_BASIS_AS_OF;
  country: string;
  state: GermanStateCode;
  window: { from: string; to: string };
  summary: EvaluationSummary;
  findings: readonly Finding[];
  breakWarnings: readonly BreakSegmentWarning[];
  notChecked: readonly string[];
  legalNotice: typeof LEGAL_NOTICE;
}
