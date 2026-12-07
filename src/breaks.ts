/**
 * Break calculations & § 4 ArbZG uninterrupted work checks.
 * Includes zeitstrom's staged automatic break deduction (`automaticBreakMinutes`).
 */

import { elapsedSeconds } from "./calendar.ts";
import type { InternalBlock, InternalDuty } from "./model.ts";
import { BREAK_GAP_SECONDS } from "./model.ts";

export type BreakCalculationMode = "breaks_always_subtracted" | "breaks_fairly_substracted";

/** Rule tuple: [thresholdHours, deductionMinutes, weekdayBitmask7] (Mon=0..Sun=6). */
export type AutomaticBreakRule = readonly [number | string, number | string | null, string];

export const SIX_HOURS_SECONDS = 6 * 3600;
export const NINE_HOURS_SECONDS = 9 * 3600;
export const BREAK_30_MIN_SECONDS = 30 * 60;
export const BREAK_45_MIN_SECONDS = 45 * 60;

export function requiredArbzgBreakSeconds(netSeconds: number): number {
  if (netSeconds > NINE_HOURS_SECONDS) return BREAK_45_MIN_SECONDS;
  if (netSeconds > SIX_HOURS_SECONDS) return BREAK_30_MIN_SECONDS;
  return 0;
}

export interface UninterruptedStretch {
  start: string;
  end: string;
  /** Actual net working seconds within this stretch (excluding <15 min non-working gaps). */
  workingSeconds: number;
  /** Elapsed wall-to-wall seconds of this stretch without a qualifying >=15 min break. */
  elapsedSeconds: number;
  shiftIds: readonly string[];
}

/**
 * Compute continuous working stretches inside a single block when explicit
 * `breakSegments` are supplied. Counts net working seconds (subtracting non-qualifying
 * <15 min pauses so net working time stays consistent with A03) and splits only on
 * qualifying >=15 min genuine interrupting breaks (§ 4 S. 2, 3 ArbZG).
 */
export function findUninterruptedStretchesOver6h(
  block: InternalBlock,
): Array<{ start: string; end: string; durationSeconds: number }> {
  if (!block.hasExplicitBreakSegments) {
    return [];
  }
  const stretches = findDutyUninterruptedStretchesOver6h({
    date: block.date,
    blocks: [block],
    start: block.start,
    end: block.end,
    startEpochSec: block.startEpochSec,
    endEpochSec: block.endEpochSec,
    intervals: [[block.start, block.end, block.startEpochSec, block.endEpochSec]],
    netSeconds: Math.max(0, block.endEpochSec - block.startEpochSec - block.totalBreakDeductionSeconds),
    breakSeconds: block.breakSeconds,
    spanSeconds: block.endEpochSec - block.startEpochSec,
    shiftIds: [block.shiftId],
    qualifyingPauseIntervals: block.qualifyingBreakIntervals,
    dutyBreakWarnings: block.breakSegmentWarnings,
  });
  return stretches.map((s) => ({
    start: s.start,
    end: s.end,
    durationSeconds: s.workingSeconds,
  }));
}

/**
 * Duty-level check for § 4 S. 3 ArbZG (no continuous work exceeding 6 hours without a
 * statutory break of at least 15 minutes).
 *
 * Only runs when break positions are observable:
 * - Any block in the duty specifies explicit `breakSegments` (including `[]`), OR
 * - No block in the duty has an unpositioned scalar break (`totalBreakDeductionSeconds > 0`),
 *   so either all breaks are observable gaps between blocks or total qualifying break is 0.
 */
export function findDutyUninterruptedStretchesOver6h(duty: InternalDuty): UninterruptedStretch[] {
  const hasExplicit = duty.blocks.some((b) => b.hasExplicitBreakSegments);
  const hasScalarUnknownBreak = duty.blocks.some((b) => !b.hasExplicitBreakSegments && b.totalBreakDeductionSeconds > 0);
  if (!hasExplicit && hasScalarUnknownBreak) {
    return [];
  }

  // Extract atomic working pieces only from blocks whose break positions are observable.
  // A block with scalar breakMinutes > 0 and no breakSegments has an UNKNOWN break position,
  // so it acts as an unobservable barrier rather than fabricating an uninterrupted stretch.
  type Piece =
    | { kind: "work"; start: string; end: string; startEpoch: number; endEpoch: number; shiftId: string }
    | { kind: "opaque"; startEpoch: number; endEpoch: number };
  const pieces: Piece[] = [];

  for (const block of duty.blocks) {
    if (!block.hasExplicitBreakSegments) {
      if (block.endEpochSec <= block.startEpochSec) continue;
      if (block.totalBreakDeductionSeconds > 0) {
        pieces.push({ kind: "opaque", startEpoch: block.startEpochSec, endEpoch: block.endEpochSec });
      } else {
        pieces.push({
          kind: "work",
          start: block.start,
          end: block.end,
          startEpoch: block.startEpochSec,
          endEpoch: block.endEpochSec,
          shiftId: block.shiftId,
        });
      }
      continue;
    }
    let cursorStart = block.start;
    let cursorEpoch = block.startEpochSec;
    for (const br of block.qualifyingBreakIntervals) {
      if (br.startEpochSec > cursorEpoch) {
        pieces.push({
          kind: "work",
          start: cursorStart,
          end: br.start,
          startEpoch: cursorEpoch,
          endEpoch: br.startEpochSec,
          shiftId: block.shiftId,
        });
      }
      if (br.endEpochSec > cursorEpoch) {
        cursorStart = br.end;
        cursorEpoch = br.endEpochSec;
      }
    }
    if (block.endEpochSec > cursorEpoch) {
      pieces.push({
        kind: "work",
        start: cursorStart,
        end: block.end,
        startEpoch: cursorEpoch,
        endEpoch: block.endEpochSec,
        shiftId: block.shiftId,
      });
    }
  }

  if (pieces.length === 0) return [];
  pieces.sort((a, b) => (a.startEpoch !== b.startEpoch ? a.startEpoch - b.startEpoch : a.endEpoch - b.endEpoch));

  const stretches: UninterruptedStretch[] = [];
  let active = false;
  let curStart = "";
  let curStartEpoch = 0;
  let curEnd = "";
  let curEndEpoch = 0;
  let curWorkSec = 0;
  let curShifts = new Set<string>();

  const flush = () => {
    if (active && curWorkSec > SIX_HOURS_SECONDS) {
      stretches.push({
        start: curStart,
        end: curEnd,
        workingSeconds: curWorkSec,
        elapsedSeconds: elapsedSeconds(curStartEpoch, curEndEpoch),
        shiftIds: [...curShifts],
      });
    }
    active = false;
  };

  for (const next of pieces) {
    if (next.kind === "opaque") {
      flush();
      continue;
    }
    if (!active) {
      active = true;
      curStart = next.start;
      curStartEpoch = next.startEpoch;
      curEnd = next.end;
      curEndEpoch = next.endEpoch;
      curWorkSec = elapsedSeconds(curStartEpoch, curEndEpoch);
      curShifts = new Set([next.shiftId]);
      continue;
    }
    const gap = elapsedSeconds(curEndEpoch, next.startEpoch);
    if (gap >= BREAK_GAP_SECONDS) {
      flush();
      active = true;
      curStart = next.start;
      curStartEpoch = next.startEpoch;
      curEnd = next.end;
      curEndEpoch = next.endEpoch;
      curWorkSec = elapsedSeconds(curStartEpoch, curEndEpoch);
      curShifts = new Set([next.shiftId]);
    } else {
      if (next.endEpoch > curEndEpoch) {
        // Non-qualifying gaps < 15 min count as continuous working time under §§ 2, 4 S. 2, 3 ArbZG
        curWorkSec += elapsedSeconds(curEndEpoch, next.endEpoch);
        curEnd = next.end;
        curEndEpoch = next.endEpoch;
      }
      curShifts.add(next.shiftId);
    }
  }
  flush();

  return stretches;
}

/**
 * Resolve staged automatic break deduction thresholds active on `weekday` (0=Mon..6=Sun).
 * Ignores malformed null/NaN deductions so unreached/malformed later stages never poison earlier stages,
 * groups by numeric threshold, and takes the largest deduction per threshold.
 */
export function automaticBreakStages(
  rules: readonly AutomaticBreakRule[],
  weekday: number,
): Array<{ thresholdHours: number; deductionMinutes: number }> {
  const applicable: Array<{ threshold: number; deduction: number }> = [];
  for (const rule of rules) {
    if (rule[2]?.[weekday] !== "1") continue;
    const threshold = Number(rule[0]);
    if (!Number.isFinite(threshold)) continue;
    if (rule[1] === null || rule[1] === undefined) continue;
    const deduction = Number(rule[1]);
    if (!Number.isFinite(deduction)) continue;
    applicable.push({ threshold, deduction });
  }

  applicable.sort((a, b) => a.threshold - b.threshold);

  const grouped = new Map<number, number[]>();
  for (const item of applicable) {
    const bucket = grouped.get(item.threshold);
    if (bucket) bucket.push(item.deduction);
    else grouped.set(item.threshold, [item.deduction]);
  }

  const stages: Array<{ thresholdHours: number; deductionMinutes: number }> = [];
  for (const [thresholdHours, deductions] of grouped.entries()) {
    stages.push({ thresholdHours, deductionMinutes: Math.max(...deductions) });
  }
  return stages;
}

/**
 * Compute automatic break deduction minutes for staged rules (`breaks_always_subtracted`
 * or `breaks_fairly_substracted`).
 */
export function automaticBreakMinutes(
  rules: readonly AutomaticBreakRule[],
  calculation: BreakCalculationMode,
  weekday: number,
  workingSeconds: number,
  manualBreakSeconds = 0,
): number {
  const workingHours = workingSeconds / 3600;
  let minutes = 0;
  let previous = 0;

  for (const { thresholdHours, deductionMinutes } of automaticBreakStages(rules, weekday)) {
    if (workingHours <= thresholdHours) {
      break;
    }
    if (calculation === "breaks_always_subtracted") {
      minutes = deductionMinutes;
    } else if (calculation === "breaks_fairly_substracted") {
      const excess = (workingSeconds - thresholdHours * 3600 + manualBreakSeconds) / 60;
      minutes = Math.max(previous, Math.min(deductionMinutes, excess));
    }
    previous = deductionMinutes;
  }
  return minutes;
}

export function isManualBreak(
  breakMode: "enabled_never" | "enabled_always" | "enabled_15min" | "disabled",
  breakDurationSeconds: number,
): boolean {
  if (breakMode === "enabled_never") return false;
  if (breakMode === "enabled_always") return true;
  return breakDurationSeconds >= BREAK_GAP_SECONDS;
}
