/**
 * High-level evaluator combining ArbZG, optional/auto JArbSchG & MuSchG,
 * contract bands, and overlap/anomaly checks with deterministic sorting & mandatory legal notice.
 */

import { epochToBerlinDate } from "./calendar.ts";
import { getGermanHolidaysForYear, normalizeStateCode } from "./holidays.ts";
import { buildTimeline } from "./model.ts";
import { evaluateArbzgRules } from "./rules/arbzg.ts";
import { evaluateContractRules } from "./rules/contract.ts";
import { evaluateJArbSchGRules } from "./rules/jarbschg.ts";
import { evaluateMuSchGRules } from "./rules/muschg.ts";
import { RULE_CATALOG } from "./rules/registry.ts";
import type {
  ArbzgEvaluationInput,
  ArbzgEvaluationResult,
  Finding,
  HolidayConfig,
  RuleDefinition,
} from "./types.ts";
import { LEGAL_BASIS_AS_OF, LEGAL_NOTICE, NOT_CHECKED } from "./types.ts";
import { PACKAGE_VERSION } from "./version.ts";

export { PACKAGE_VERSION };

function assertOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(`Invalid boolean option \`${field}\`: expected true or false, got ${JSON.stringify(value)}.`);
  }
  return value;
}

const SEVERITY_RANK: Record<Finding["severity"], number> = {
  blocker: 0,
  warning: 1,
  hint: 2,
};

function inferWindow(
  input: ArbzgEvaluationInput,
  blocks: readonly { date: string; start: string; end: string; endEpochSec: number; isZeroDuration: boolean }[],
): readonly [string, string] {
  if (input.window) {
    return [input.window.from.trim(), input.window.to.trim()];
  }
  if (blocks.length === 0) {
    return ["1970-01-01", "1970-01-01"];
  }
  let minDay = blocks[0]!.date;
  let maxDay = blocks[0]!.date;
  for (const b of blocks) {
    const startDate = b.start.slice(0, 10);
    const endDate = b.isZeroDuration ? b.end.slice(0, 10) : epochToBerlinDate(b.endEpochSec - 1);
    if (b.date < minDay) minDay = b.date;
    if (startDate < minDay) minDay = startDate;
    if (b.date > maxDay) maxDay = b.date;
    if (endDate > maxDay) maxDay = endDate;
  }
  return [minDay, maxDay];
}

export function evaluateArbzg(input: ArbzgEvaluationInput): ArbzgEvaluationResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid evaluation input: object with `blocks` array is required.");
  }
  assertOptionalBoolean(input.augsburgerFriedensfest, "augsburgerFriedensfest");
  assertOptionalBoolean(input.mariaHimmelfahrt, "mariaHimmelfahrt");
  assertOptionalBoolean(input.includeJArbSchG, "includeJArbSchG");
  assertOptionalBoolean(input.includeMuSchG, "includeMuSchG");
  assertOptionalBoolean(input.includeContract, "includeContract");
  assertOptionalBoolean(input.checkUninterruptedSixHours, "checkUninterruptedSixHours");
  assertOptionalBoolean(input.assumeOpenBoundaries, "assumeOpenBoundaries");

  const timeline = buildTimeline(input);
  const window = inferWindow(input, timeline.allBlocksRaw);
  const state = normalizeStateCode(input.state);

  const findings: Finding[] = [
    ...evaluateArbzgRules(timeline, window, {
      ...(input.checkUninterruptedSixHours !== undefined
        ? { checkUninterruptedSixHours: input.checkUninterruptedSixHours }
        : {}),
    }),
  ];

  // Auto-enable JArbSchG / MuSchG when matching protection rows exist unless caller explicitly sets false
  const hasYouth = timeline.protections.some((p) => p.kind === "youth");
  const hasMaternity = timeline.protections.some((p) => p.kind === "maternity");
  const runJArbSchG = input.includeJArbSchG ?? hasYouth;
  const runMuSchG = input.includeMuSchG ?? hasMaternity;

  if (runJArbSchG) {
    findings.push(...evaluateJArbSchGRules(timeline, window));
  }
  if (runMuSchG) {
    findings.push(...evaluateMuSchGRules(timeline, window));
  }
  if (input.includeContract !== false) {
    findings.push(...evaluateContractRules(timeline, window));
  }

  findings.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    const dateA = a.date ?? "";
    const dateB = b.date ?? "";
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    if (a.code !== b.code) return a.code.localeCompare(b.code);
    return (a.subjectShiftId ?? "").localeCompare(b.subjectShiftId ?? "");
  });

  const byCode: Record<string, number> = {};
  let blockers = 0;
  let warnings = 0;
  let hints = 0;
  for (const f of findings) {
    byCode[f.code] = (byCode[f.code] ?? 0) + 1;
    if (f.severity === "blocker") blockers++;
    else if (f.severity === "warning") warnings++;
    else hints++;
  }

  // Collect break warnings from duty-resolved blocks (so multi-block internal boundary breaks promoted in buildDuty
  // do not emit stale `at-shift-boundary` warnings) plus any zero-duration raw blocks.
  const dutyResolved =
    timeline.timelineSpan !== null
      ? timeline.dutiesDated(timeline.timelineSpan[0], timeline.timelineSpan[1])
      : [];
  const breakWarnings = [
    ...dutyResolved.flatMap((d) => d.dutyBreakWarnings),
    ...timeline.allBlocksRaw.filter((b) => b.isZeroDuration).flatMap((b) => b.breakSegmentWarnings),
  ];

  const noStatutoryLimitHit = blockers === 0 && warnings === 0;

  return {
    tool: "arbzg-de",
    version: PACKAGE_VERSION,
    legalBasisAsOf: LEGAL_BASIS_AS_OF,
    country: timeline.country,
    state,
    window: { from: window[0], to: window[1] },
    summary: {
      totalFindings: findings.length,
      blockers,
      warnings,
      hints,
      byCode,
      noStatutoryLimitHit,
      compliantTechnicalPrecheck: noStatutoryLimitHit,
    },
    findings,
    breakWarnings,
    notChecked: NOT_CHECKED,
    legalNotice: LEGAL_NOTICE,
  };
}

export function getRulesCatalog(): {
  tool: "arbzg-de";
  version: string;
  legalBasisAsOf: typeof LEGAL_BASIS_AS_OF;
  rules: readonly RuleDefinition[];
  notChecked: readonly string[];
  legalNotice: typeof LEGAL_NOTICE;
} {
  return {
    tool: "arbzg-de",
    version: PACKAGE_VERSION,
    legalBasisAsOf: LEGAL_BASIS_AS_OF,
    rules: RULE_CATALOG,
    notChecked: NOT_CHECKED,
    legalNotice: LEGAL_NOTICE,
  };
}

export function getGermanHolidays(year: number, config: HolidayConfig = {}) {
  return {
    tool: "arbzg-de" as const,
    version: PACKAGE_VERSION,
    legalBasisAsOf: LEGAL_BASIS_AS_OF,
    year,
    state: normalizeStateCode(config.state),
    holidays: getGermanHolidaysForYear(year, config),
    legalNotice: LEGAL_NOTICE,
  };
}
