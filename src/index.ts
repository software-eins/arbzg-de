/**
 * arbzg-de — Deterministische technische Vorprüfung für deutsches Arbeitszeitrecht
 * (ArbZG, optional JArbSchG/MuSchG), alle 16 Bundesländer-Feiertage und
 * DATEV-LODAS/LuG/zeitstrom-Zeitexport-Validierung (Library, CLI & Local MCP).
 *
 * Herausgegeben von zeitstrom (Software 1 GmbH) · MIT-Lizenz.
 */

export {
  LEGAL_BASIS_AS_OF,
  LEGAL_NOTICE,
  NOT_CHECKED,
  DEFAULT_RULE_PARAMS,
  type AbsenceRangeInput,
  type ArbzgEvaluationInput,
  type ArbzgEvaluationResult,
  type AveragingPeriod,
  type Block,
  type BreakSegmentInput,
  type BreakSegmentWarning,
  type CustomHolidayInput,
  type Duty,
  type EvaluationSummary,
  type Finding,
  type GermanStateCode,
  type HolidayConfig,
  type NightPeriod,
  type ProtectionInput,
  type ReducedRestMode,
  type RuleDefinition,
  type RuleFamily,
  type RuleGroup,
  type RuleParams,
  type Severity,
  type ShortStateCode,
  type StateInput,
  type SundayHolidayWorkMode,
  type WorkBlockInput,
  type YouthAllowedMode,
  type YouthEarliestStart,
  type YouthLatestEnd,
  type YouthShiftLength,
  type ZeitstromCustomHolidayId,
} from "./types.ts";

export {
  addDays,
  berlinOffsetSecondsFold0,
  dayMonth,
  dayShort,
  daysBetween,
  daysInMonth,
  decimalDe,
  easterSunday,
  elapsedSeconds,
  hoursDecimal,
  isLeapYear,
  isSaturday,
  isSunday,
  isWorkday,
  isoWeekBounds,
  isoWeekId,
  minutesSpaced,
  monthBounds,
  monthId,
  normalizeDateTime,
  sundaysInYear,
  weekday,
  type NormalizedDateTime,
  type ParsedDate,
  type ParsedDateTime,
} from "./calendar.ts";

export {
  STATE_NAMES,
  createHolidayLookup,
  getCustomHolidayLabel,
  getGermanHolidaysForYear,
  normalizeStateCode,
  repentanceDay,
  type HolidayEntry,
} from "./holidays.ts";

export {
  BREAK_GAP_SECONDS,
  ageOn,
  buildTimeline,
  dutiesOf,
  exceedance,
  maternityOn,
  mergedIntervals,
  normalizeBlock,
  windowNetSeconds,
  youthOn,
  type InternalBlock,
  type InternalDuty,
  type MergedInterval,
  type PersonTimeline,
} from "./model.ts";

export {
  automaticBreakMinutes,
  automaticBreakStages,
  findDutyUninterruptedStretchesOver6h,
  findUninterruptedStretchesOver6h,
  isManualBreak,
  requiredArbzgBreakSeconds,
  type AutomaticBreakRule,
  type BreakCalculationMode,
  type UninterruptedStretch,
} from "./breaks.ts";

export {
  RULE_CATALOG,
  getRuleDefinition,
  renderRuleTitle,
} from "./rules/registry.ts";

export {
  arbzgAverage,
  averagingStart,
  evaluateArbzgRules,
  nightSeconds,
  openRestReductions,
  overlappingBlocks,
  substituteRestDays,
  zeroDurationBlocks,
  type AverageResult,
  type OpenRestReduction,
  type RestEntry,
  type SubstituteDayEntry,
} from "./rules/arbzg.ts";

export { evaluateJArbSchGRules } from "./rules/jarbschg.ts";
export { evaluateMuSchGRules } from "./rules/muschg.ts";
export { evaluateContractRules } from "./rules/contract.ts";

export {
  validateDatevBuffer,
  validateDatevExport,
  type DatevDialect,
  type DatevEncodingDetected,
  type DatevIssue,
  type DatevIssueSeverity,
  type DatevParsedRow,
  type DatevValidationOptions,
  type DatevValidationResult,
  type DatevValueUnit,
} from "./datev.ts";

export {
  PACKAGE_VERSION,
  evaluateArbzg,
  getGermanHolidays,
  getRulesCatalog,
} from "./evaluate.ts";

export { handleMcpMessage, startMcpServer } from "./mcp.ts";
