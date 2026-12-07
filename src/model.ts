/**
 * Pure value types, input validation, and timeline structures for arbzg-de.
 */

import {
  addDays,
  elapsedSeconds,
  epochToBerlinDate,
  isoWeekBounds,
  normalizeDateTime,
  parseDate,
  weekday,
} from "./calendar.ts";
import { createHolidayLookup } from "./holidays.ts";
import type {
  ArbzgEvaluationInput,
  AveragingPeriod,
  Block,
  BreakSegmentInput,
  BreakSegmentWarning,
  Duty,
  NightPeriod,
  ProtectionInput,
  ReducedRestMode,
  RuleParams,
  SundayHolidayWorkMode,
  WorkBlockInput,
  YouthAllowedMode,
  YouthEarliestStart,
  YouthLatestEnd,
  YouthShiftLength,
} from "./types.ts";
import { DEFAULT_RULE_PARAMS } from "./types.ts";

export const BREAK_GAP_SECONDS = 15 * 60; // § 4 S. 2 ArbZG: >= 15 min counts as break

const VALID_AVERAGING = new Set<AveragingPeriod>(["24w", "6m", "12m"]);
const VALID_NIGHT_PERIOD = new Set<NightPeriod>(["23-06", "22-05"]);
const VALID_REDUCED_REST = new Set<ReducedRestMode>(["disabled", "enabled"]);
const VALID_SUNDAY_WORK = new Set<SundayHolidayWorkMode>(["warn", "exception"]);
const VALID_YOUTH_LATEST = new Set<YouthLatestEnd>(["20", "21", "22", "23"]);
const VALID_YOUTH_EARLIEST = new Set<YouthEarliestStart>(["6", "5", "4"]);
const VALID_YOUTH_ALLOWED = new Set<YouthAllowedMode>(["forbidden", "allowed"]);
const VALID_YOUTH_SHIFT_LEN = new Set<YouthShiftLength>(["10", "11"]);

export interface MergedInterval {
  start: string;
  end: string;
  startEpochSec: number;
  endEpochSec: number;
}

function mergeRawSegments(
  segments: readonly { start: string; end: string; startEpochSec: number; endEpochSec: number }[],
): MergedInterval[] {
  const sorted = [...segments].sort((a, b) =>
    a.startEpochSec !== b.startEpochSec
      ? a.startEpochSec - b.startEpochSec
      : a.endEpochSec - b.endEpochSec,
  );
  const merged: MergedInterval[] = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && item.startEpochSec <= last.endEpochSec) {
      if (item.endEpochSec > last.endEpochSec) {
        last.endEpochSec = item.endEpochSec;
        last.end = item.end;
      }
    } else {
      merged.push({
        start: item.start,
        end: item.end,
        startEpochSec: item.startEpochSec,
        endEpochSec: item.endEpochSec,
      });
    }
  }
  return merged;
}

function resolveBreakSegments(
  shiftId: string,
  blockStartEpoch: number,
  blockEndEpoch: number,
  segments: readonly BreakSegmentInput[],
): {
  qualifyingBreakSeconds: number;
  totalDeductedSeconds: number;
  ignoredBreakSeconds: number;
  warnings: BreakSegmentWarning[];
  invalidWarnings: BreakSegmentWarning[];
  mergedRaw: MergedInterval[];
  mergedQualifying: MergedInterval[];
  allDeducted: MergedInterval[];
  boundaryCandidates: MergedInterval[];
} {
  const invalidWarnings: BreakSegmentWarning[] = [];
  const warnings: BreakSegmentWarning[] = [];
  const validIntervals: { start: string; end: string; startEpochSec: number; endEpochSec: number }[] = [];

  for (const seg of segments) {
    const normStart = normalizeDateTime(seg.start);
    const normEnd = normalizeDateTime(seg.end);
    if (normEnd.epochSec <= normStart.epochSec) {
      const w: BreakSegmentWarning = {
        shiftId,
        start: normStart.naiveIso,
        end: normEnd.naiveIso,
        durationSeconds: 0,
        reason: "invalid-range",
      };
      invalidWarnings.push(w);
      warnings.push(w);
      continue;
    }
    if (normStart.epochSec < blockStartEpoch || normEnd.epochSec > blockEndEpoch) {
      const w: BreakSegmentWarning = {
        shiftId,
        start: normStart.naiveIso,
        end: normEnd.naiveIso,
        durationSeconds: normEnd.epochSec - normStart.epochSec,
        reason: "outside-block",
      };
      invalidWarnings.push(w);
      warnings.push(w);
      continue;
    }
    validIntervals.push({
      start: normStart.naiveIso,
      end: normEnd.naiveIso,
      startEpochSec: normStart.epochSec,
      endEpochSec: normEnd.epochSec,
    });
  }

  const merged = mergeRawSegments(validIntervals);
  let qualifyingBreakSeconds = 0;
  let ignoredBreakSeconds = 0;
  const mergedQualifying: MergedInterval[] = [];
  const boundaryCandidates: MergedInterval[] = [];

  for (const iv of merged) {
    const dur = iv.endEpochSec - iv.startEpochSec;
    if (iv.startEpochSec <= blockStartEpoch || iv.endEpochSec >= blockEndEpoch) {
      ignoredBreakSeconds += dur;
      if (dur >= BREAK_GAP_SECONDS) {
        boundaryCandidates.push(iv);
      }
      warnings.push({
        shiftId,
        start: iv.start,
        end: iv.end,
        durationSeconds: dur,
        reason: "at-shift-boundary",
      });
      continue;
    }
    if (dur >= BREAK_GAP_SECONDS) {
      qualifyingBreakSeconds += dur;
      mergedQualifying.push(iv);
    } else {
      ignoredBreakSeconds += dur;
      warnings.push({
        shiftId,
        start: iv.start,
        end: iv.end,
        durationSeconds: dur,
        reason: "under-15-minutes",
      });
    }
  }

  return {
    qualifyingBreakSeconds,
    totalDeductedSeconds: qualifyingBreakSeconds,
    ignoredBreakSeconds,
    warnings,
    invalidWarnings,
    mergedRaw: merged,
    mergedQualifying,
    allDeducted: mergedQualifying,
    boundaryCandidates,
  };
}

export function normalizeBlock(input: WorkBlockInput, index: number): Block & {
  totalBreakDeductionSeconds: number;
  rawBreakIntervals: readonly MergedInterval[];
  invalidBreakWarnings: readonly BreakSegmentWarning[];
  qualifyingBreakIntervals: readonly MergedInterval[];
  allDeductedBreakIntervals: readonly MergedInterval[];
  boundaryCandidateIntervals: readonly MergedInterval[];
  trailingGapIsQualifyingBreak: boolean;
  isZeroDuration: boolean;
} {
  const normStart = normalizeDateTime(input.start);
  const normEnd = normalizeDateTime(input.end);
  if (normEnd.epochSec < normStart.epochSec) {
    throw new Error(`Block end (${input.end}) is before start (${input.start})`);
  }
  const blockElapsed = elapsedSeconds(normStart.epochSec, normEnd.epochSec);
  const isZeroDuration = blockElapsed === 0;
  const date = input.date !== undefined ? (parseDate(input.date.trim()), input.date.trim()) : normStart.localDate;
  const name = input.name?.trim() || "Schicht";
  const shiftId =
    input.shiftId?.trim() ||
    `${name}-${date.replace(/-/g, "")}-${normStart.naiveIso.slice(11, 16).replace(":", "")}-${index}`;

  if (input.breakSegments !== undefined) {
    const resolved = resolveBreakSegments(shiftId, normStart.epochSec, normEnd.epochSec, input.breakSegments);
    return {
      start: normStart.naiveIso,
      end: normEnd.naiveIso,
      startEpochSec: normStart.epochSec,
      endEpochSec: normEnd.epochSec,
      breakSeconds: resolved.qualifyingBreakSeconds,
      totalBreakDeductionSeconds: resolved.totalDeductedSeconds,
      ignoredBreakSeconds: resolved.ignoredBreakSeconds,
      breakSegmentWarnings: resolved.warnings,
      invalidBreakWarnings: resolved.invalidWarnings,
      hasExplicitBreakSegments: true,
      rawBreakIntervals: resolved.mergedRaw,
      qualifyingBreakIntervals: resolved.mergedQualifying,
      allDeductedBreakIntervals: resolved.allDeducted,
      boundaryCandidateIntervals: resolved.boundaryCandidates,
      trailingGapIsQualifyingBreak: false,
      isZeroDuration,
      date,
      shiftId,
      name,
    };
  }

  let rawBreak = 0;
  if (input.breakSeconds !== undefined) {
    if (!Number.isFinite(input.breakSeconds) || input.breakSeconds < 0) {
      throw new Error(`Invalid breakSeconds (${String(input.breakSeconds)}) on shift ${shiftId}`);
    }
    rawBreak = Math.round(input.breakSeconds);
  } else if (input.breakMinutes !== undefined) {
    if (!Number.isFinite(input.breakMinutes) || input.breakMinutes < 0) {
      throw new Error(`Invalid breakMinutes (${String(input.breakMinutes)}) on shift ${shiftId}`);
    }
    rawBreak = Math.round(input.breakMinutes * 60);
  }

  if (rawBreak > blockElapsed) {
    throw new Error(
      `Break duration (${rawBreak} s) exceeds block duration (${blockElapsed} s) on shift ${shiftId}`,
    );
  }

  // § 4 S. 2 ArbZG: breaks under 15 minutes (< 900 s) cannot satisfy statutory break requirements.
  const qualifyingBreak = rawBreak >= BREAK_GAP_SECONDS ? rawBreak : 0;
  const ignoredBreak = rawBreak > 0 && rawBreak < BREAK_GAP_SECONDS ? rawBreak : 0;
  const warnings: BreakSegmentWarning[] =
    ignoredBreak > 0
      ? [
          {
            shiftId,
            start: normStart.naiveIso,
            end: normEnd.naiveIso,
            durationSeconds: ignoredBreak,
            reason: "under-15-minutes",
          },
        ]
      : [];

  return {
    start: normStart.naiveIso,
    end: normEnd.naiveIso,
    startEpochSec: normStart.epochSec,
    endEpochSec: normEnd.epochSec,
    breakSeconds: qualifyingBreak,
    // Only qualifying statutory breaks (>= 15 min) deduct from ArbZG working time (§§ 2, 4 ArbZG).
    totalBreakDeductionSeconds: qualifyingBreak,
    ignoredBreakSeconds: ignoredBreak,
    breakSegmentWarnings: warnings,
    invalidBreakWarnings: warnings,
    hasExplicitBreakSegments: false,
    rawBreakIntervals: [],
    qualifyingBreakIntervals: [],
    allDeductedBreakIntervals: [],
    boundaryCandidateIntervals: [],
    trailingGapIsQualifyingBreak: false,
    isZeroDuration,
    date,
    shiftId,
    name,
  };
}

export type InternalBlock = ReturnType<typeof normalizeBlock>;

export function mergedIntervals(blocks: readonly InternalBlock[]): MergedInterval[] {
  return mergeRawSegments(blocks);
}

/**
 * Net working seconds over a set of blocks, counting overlapping wall time once
 * and preventing overlapping/duplicate blocks from double-deducting breaks.
 */
export function windowNetSeconds(blocks: readonly InternalBlock[]): number {
  const nonZero = blocks.filter((b) => !b.isZeroDuration);
  if (nonZero.length === 0) return 0;

  // Group into connected overlapping clusters so each cluster deducts at most its own breaks safely
  const sorted = [...nonZero].sort((a, b) =>
    a.startEpochSec !== b.startEpochSec
      ? a.startEpochSec - b.startEpochSec
      : a.endEpochSec - b.endEpochSec,
  );

  let totalNet = 0;
  let clusterStart = sorted[0]!.startEpochSec;
  let clusterEnd = sorted[0]!.endEpochSec;
  let clusterMaxBreak = sorted[0]!.totalBreakDeductionSeconds;
  let clusterHasOverlap = false;
  let clusterBreakSum = sorted[0]!.totalBreakDeductionSeconds;
  let lastBlockInCluster = sorted[0]!;

  const flushCluster = () => {
    const elapsed = elapsedSeconds(clusterStart, clusterEnd);
    const effectiveBreak = clusterHasOverlap ? Math.min(elapsed, clusterMaxBreak) : clusterBreakSum;
    totalNet += Math.max(0, elapsed - effectiveBreak);
  };

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i]!;
    const gap = item.startEpochSec - clusterEnd;
    if (gap < 0) {
      // Genuine overlap: take max break of overlapping items rather than double-subtracting identical duplicates
      clusterHasOverlap = true;
      if (item.endEpochSec > clusterEnd) {
        clusterEnd = item.endEpochSec;
        lastBlockInCluster = item;
      }
      clusterMaxBreak = Math.max(clusterMaxBreak, item.totalBreakDeductionSeconds);
      clusterBreakSum += item.totalBreakDeductionSeconds;
    } else if (gap === 0 || (gap < BREAK_GAP_SECONDS && !lastBlockInCluster.trailingGapIsQualifyingBreak)) {
      // Touching back-to-back OR non-qualifying < 15 min stamp gap (§§ 2, 4 S. 2 ArbZG: counts as working time)
      clusterEnd = item.endEpochSec;
      lastBlockInCluster = item;
      clusterBreakSum += item.totalBreakDeductionSeconds;
      clusterMaxBreak = Math.max(clusterMaxBreak, item.totalBreakDeductionSeconds);
    } else {
      flushCluster();
      clusterStart = item.startEpochSec;
      clusterEnd = item.endEpochSec;
      lastBlockInCluster = item;
      clusterMaxBreak = item.totalBreakDeductionSeconds;
      clusterBreakSum = item.totalBreakDeductionSeconds;
      clusterHasOverlap = false;
    }
  }
  flushCluster();
  return totalNet;
}

export function exceedance(
  blocks: readonly InternalBlock[],
  limitSeconds: number,
): { day: string | null; total: number } {
  const uniqueDays = [...new Set(blocks.map((b) => b.date))].sort();
  let exceededDay: string | null = null;
  for (const current of uniqueDays) {
    const upTo = blocks.filter((b) => b.date <= current);
    if (windowNetSeconds(upTo) > limitSeconds) {
      exceededDay = current;
      break;
    }
  }
  return { day: exceededDay, total: windowNetSeconds(blocks) };
}

export function buildDuty(
  date: string,
  blocks: readonly InternalBlock[],
): Omit<Duty, "blocks"> & {
  blocks: readonly InternalBlock[];
  qualifyingPauseIntervals: readonly MergedInterval[];
  dutyBreakWarnings: readonly BreakSegmentWarning[];
} {
  const rawSorted = [...blocks].sort((a, b) =>
    a.startEpochSec !== b.startEpochSec
      ? a.startEpochSec - b.startEpochSec
      : a.shiftId.localeCompare(b.shiftId),
  );
  const firstRaw = rawSorted[0]!;
  let latestEndRaw = firstRaw;
  for (const b of rawSorted) {
    if (b.endEpochSec > latestEndRaw.endEpochSec) {
      latestEndRaw = b;
    }
  }
  const dutyStartEpoch = firstRaw.startEpochSec;
  const dutyEndEpoch = latestEndRaw.endEpochSec;

  // Unified duty-level pause resolution (§ 4 ArbZG + BAG case law):
  // Merge ALL explicit breakSegments across blocks AND ALL inter-block gaps so that:
  // 1) A continuous break split across a block cut (e.g. 11:50–12:00 + 12:00–12:10 = 20 min) is recognized.
  // 2) An internal boundary break (08:00–12:00 + 12:00–16:00 with 12:00–12:30) is recognized.
  // 3) Any inter-block stamp gap < 15 min (e.g. 08:00–11:00 + 11:10–14:10) is rejected as under-15-minutes
  //    and counts as working time, matching explicit breakSegments identically.
  const merged = mergedIntervals(rawSorted);
  const rawPauseParts: MergedInterval[] = [];
  for (const b of rawSorted) {
    for (const iv of b.rawBreakIntervals) {
      rawPauseParts.push(iv);
    }
  }
  for (let i = 0; i + 1 < merged.length; i++) {
    const left = merged[i]!;
    const right = merged[i + 1]!;
    if (right.startEpochSec > left.endEpochSec) {
      rawPauseParts.push({
        start: left.end,
        end: right.start,
        startEpochSec: left.endEpochSec,
        endEpochSec: right.startEpochSec,
      });
    }
  }

  const mergedDutyPauses = mergeRawSegments(rawPauseParts);
  const qualifyingPauseIntervals: MergedInterval[] = [];
  const dutyBreakWarnings: BreakSegmentWarning[] = [];

  for (const b of rawSorted) {
    for (const w of b.invalidBreakWarnings) {
      dutyBreakWarnings.push(w);
    }
  }

  const findShiftIdForPause = (iv: MergedInterval): string => {
    const owner = rawSorted.find(
      (b) =>
        (iv.startEpochSec >= b.startEpochSec && iv.endEpochSec <= b.endEpochSec) ||
        b.endEpochSec === iv.startEpochSec ||
        b.startEpochSec === iv.endEpochSec,
    );
    return owner?.shiftId ?? firstRaw.shiftId;
  };

  for (const iv of mergedDutyPauses) {
    const dur = iv.endEpochSec - iv.startEpochSec;
    if (iv.startEpochSec <= dutyStartEpoch || iv.endEpochSec >= dutyEndEpoch) {
      dutyBreakWarnings.push({
        shiftId: findShiftIdForPause(iv),
        start: iv.start,
        end: iv.end,
        durationSeconds: dur,
        reason: "at-shift-boundary",
      });
      continue;
    }
    if (dur < BREAK_GAP_SECONDS) {
      dutyBreakWarnings.push({
        shiftId: findShiftIdForPause(iv),
        start: iv.start,
        end: iv.end,
        durationSeconds: dur,
        reason: "under-15-minutes",
      });
      continue;
    }
    qualifyingPauseIntervals.push(iv);
  }

  // Project duty-level qualifying pauses back onto individual blocks for consistent weekly/window sums
  const sortedBlocks: InternalBlock[] = rawSorted.map((b) => {
    const trailingGapIsQualifyingBreak = qualifyingPauseIntervals.some(
      (iv) => iv.startEpochSec <= b.endEpochSec && iv.endEpochSec > b.endEpochSec,
    );
    if (!b.hasExplicitBreakSegments) {
      return trailingGapIsQualifyingBreak !== b.trailingGapIsQualifyingBreak
        ? { ...b, trailingGapIsQualifyingBreak }
        : b;
    }
    const clippedQualifying: MergedInterval[] = [];
    let clippedSec = 0;
    for (const iv of qualifyingPauseIntervals) {
      const cs = Math.max(iv.startEpochSec, b.startEpochSec);
      const ce = Math.min(iv.endEpochSec, b.endEpochSec);
      if (ce > cs) {
        clippedSec += elapsedSeconds(cs, ce);
        clippedQualifying.push({
          start: cs === iv.startEpochSec ? iv.start : b.start,
          end: ce === iv.endEpochSec ? iv.end : b.end,
          startEpochSec: cs,
          endEpochSec: ce,
        });
      }
    }
    const rawOwnSec = b.rawBreakIntervals.reduce((acc, iv) => acc + (iv.endEpochSec - iv.startEpochSec), 0);
    const blockWarnings = dutyBreakWarnings.filter((w) => w.shiftId === b.shiftId);
    return {
      ...b,
      breakSeconds: clippedSec,
      totalBreakDeductionSeconds: clippedSec,
      ignoredBreakSeconds: Math.max(0, rawOwnSec - clippedSec),
      breakSegmentWarnings: blockWarnings,
      qualifyingBreakIntervals: clippedQualifying,
      allDeductedBreakIntervals: clippedQualifying,
      boundaryCandidateIntervals: [],
      trailingGapIsQualifyingBreak,
    };
  });

  // Deduplicate qualifying scalar breaks (from blocks without explicit breakSegments) across overlapping blocks
  const scalarBlocks = sortedBlocks.filter((b) => !b.hasExplicitBreakSegments && b.breakSeconds > 0);
  let scalarQualifyingBreaks = 0;
  let prevEnd = -Infinity;
  let groupMaxQ = 0;
  let inOverlap = false;
  let groupSumQ = 0;
  const flushQ = () => {
    scalarQualifyingBreaks += inOverlap ? groupMaxQ : groupSumQ;
  };
  for (let i = 0; i < scalarBlocks.length; i++) {
    const b = scalarBlocks[i]!;
    if (i === 0) {
      prevEnd = b.endEpochSec;
      groupMaxQ = b.breakSeconds;
      groupSumQ = b.breakSeconds;
      inOverlap = false;
    } else if (b.startEpochSec < prevEnd) {
      inOverlap = true;
      prevEnd = Math.max(prevEnd, b.endEpochSec);
      groupMaxQ = Math.max(groupMaxQ, b.breakSeconds);
      groupSumQ += b.breakSeconds;
    } else {
      flushQ();
      prevEnd = b.endEpochSec;
      groupMaxQ = b.breakSeconds;
      groupSumQ = b.breakSeconds;
      inOverlap = false;
    }
  }
  if (scalarBlocks.length > 0) flushQ();

  const pauseIntervalsTotalSec = qualifyingPauseIntervals.reduce(
    (acc, iv) => acc + elapsedSeconds(iv.startEpochSec, iv.endEpochSec),
    0,
  );
  const spanSeconds = elapsedSeconds(dutyStartEpoch, dutyEndEpoch);
  const breakSeconds = scalarQualifyingBreaks + pauseIntervalsTotalSec;
  const netSeconds = Math.max(0, spanSeconds - breakSeconds);

  const first = sortedBlocks[0]!;
  let latestEndBlock = first;
  for (const b of sortedBlocks) {
    if (b.endEpochSec > latestEndBlock.endEpochSec) {
      latestEndBlock = b;
    }
  }
  return {
    date,
    blocks: sortedBlocks,
    start: first.start,
    end: latestEndBlock.end,
    startEpochSec: first.startEpochSec,
    endEpochSec: latestEndBlock.endEpochSec,
    intervals: merged.map((iv) => [iv.start, iv.end, iv.startEpochSec, iv.endEpochSec] as const),
    netSeconds,
    breakSeconds,
    spanSeconds,
    shiftIds: [...new Set(sortedBlocks.map((b) => b.shiftId))],
    qualifyingPauseIntervals,
    dutyBreakWarnings,
  };
}

export type InternalDuty = ReturnType<typeof buildDuty>;

export function sliceBlocksToInterval(
  blocks: readonly InternalBlock[],
  intervalStartEpoch: number,
  intervalEndEpoch: number,
): InternalBlock[] {
  const intervalStartDate = epochToBerlinDate(intervalStartEpoch);
  const intervalEndDate = epochToBerlinDate(intervalEndEpoch - 1);
  const sliced: InternalBlock[] = [];
  for (const b of blocks) {
    if (b.isZeroDuration) continue;
    if (b.endEpochSec <= intervalStartEpoch || b.startEpochSec >= intervalEndEpoch) continue;
    if (b.startEpochSec >= intervalStartEpoch && b.endEpochSec <= intervalEndEpoch) {
      if (b.date < intervalStartDate || b.date > intervalEndDate) {
        sliced.push({ ...b, date: epochToBerlinDate(b.startEpochSec) });
      } else {
        sliced.push(b);
      }
      continue;
    }
    const sEpoch = Math.max(b.startEpochSec, intervalStartEpoch);
    const eEpoch = Math.min(b.endEpochSec, intervalEndEpoch);
    if (eEpoch <= sEpoch) continue;

    const fullElapsed = elapsedSeconds(b.startEpochSec, b.endEpochSec);
    const sliceElapsed = elapsedSeconds(sEpoch, eEpoch);
    let sliceBreak = 0;
    const sliceQualifying: MergedInterval[] = [];
    if (b.hasExplicitBreakSegments) {
      for (const iv of b.qualifyingBreakIntervals) {
        const bs = Math.max(iv.startEpochSec, sEpoch);
        const be = Math.min(iv.endEpochSec, eEpoch);
        if (be > bs) {
          sliceBreak += elapsedSeconds(bs, be);
          sliceQualifying.push({
            start: iv.start,
            end: iv.end,
            startEpochSec: bs,
            endEpochSec: be,
          });
        }
      }
    } else if (b.totalBreakDeductionSeconds > 0 && fullElapsed > 0) {
      sliceBreak = Math.min(sliceElapsed, Math.round((b.totalBreakDeductionSeconds * sliceElapsed) / fullElapsed));
    }

    const sliceDate = epochToBerlinDate(sEpoch);
    sliced.push({
      ...b,
      start: sEpoch === b.startEpochSec ? b.start : `${sliceDate}T00:00:00`,
      end: eEpoch === b.endEpochSec ? b.end : `${epochToBerlinDate(eEpoch)}T00:00:00`,
      startEpochSec: sEpoch,
      endEpochSec: eEpoch,
      breakSeconds: sliceBreak,
      totalBreakDeductionSeconds: sliceBreak,
      qualifyingBreakIntervals: sliceQualifying,
      allDeductedBreakIntervals: sliceQualifying,
      date: sliceDate,
    });
  }
  return sliced;
}

export function dutiesOf(
  blocks: readonly InternalBlock[],
  restSeconds: number | ((day: string) => number),
): InternalDuty[] {
  const nonZero = blocks.filter((b) => !b.isZeroDuration);
  if (nonZero.length === 0) return [];
  const getRest = typeof restSeconds === "function" ? restSeconds : () => restSeconds;

  // Sort chronologically so contiguous midnight-split blocks (20:00–00:00 + 00:00–02:00)
  // chain into the same continuous duty instead of producing a false 0 h rest violation.
  const chrono = [...nonZero].sort((a, b) => {
    if (a.startEpochSec !== b.startEpochSec) return a.startEpochSec - b.startEpochSec;
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.shiftId.localeCompare(b.shiftId);
  });

  const groups: Array<{
    date: string;
    items: InternalBlock[];
    reachEpoch: number;
    latestEndIso: string;
    memberDates: Set<string>;
    hasMidnightContinuation: boolean;
  }> = [];
  for (const item of chrono) {
    // 1. Contiguous midnight-split continuation (prev ends at exact T00:00:00 === item.start)
    let targetGroup: (typeof groups)[number] | null = null;
    if (item.start.endsWith("T00:00:00")) {
      for (let i = groups.length - 1; i >= 0; i--) {
        const g = groups[i]!;
        if (g.reachEpoch === item.startEpochSec && g.latestEndIso === item.start) {
          targetGroup = g;
          g.hasMidnightContinuation = true;
          g.memberDates.add(item.date);
          break;
        }
      }
    }
    // 2. Subsequent contiguous chunk on the post-midnight date of a midnight-split shift
    //    (e.g. 21:00–00:00 + 00:00–03:00 + 03:00–07:30 -> stays 1 duty; any gap > 0 stays a separate duty for A04)
    if (!targetGroup) {
      for (let i = groups.length - 1; i >= 0; i--) {
        const g = groups[i]!;
        if (
          g.hasMidnightContinuation &&
          g.memberDates.has(item.date) &&
          g.reachEpoch === item.startEpochSec &&
          g.latestEndIso === item.start
        ) {
          targetGroup = g;
          break;
        }
      }
    }
    // 3. Otherwise same-date grouping separated by restSeconds
    if (!targetGroup) {
      const limit = getRest(item.date);
      for (let i = groups.length - 1; i >= 0; i--) {
        const g = groups[i]!;
        if (g.date === item.date && elapsedSeconds(g.reachEpoch, item.startEpochSec) < limit) {
          targetGroup = g;
          break;
        }
      }
    }
    if (targetGroup) {
      targetGroup.items.push(item);
      if (item.endEpochSec > targetGroup.reachEpoch) {
        targetGroup.reachEpoch = item.endEpochSec;
        targetGroup.latestEndIso = item.end;
      }
    } else {
      groups.push({
        date: item.date,
        items: [item],
        reachEpoch: item.endEpochSec,
        latestEndIso: item.end,
        memberDates: new Set([item.date]),
        hasMidnightContinuation: false,
      });
    }
  }

  return groups
    .map((g) => buildDuty(g.date, g.items))
    .sort((a, b) =>
      a.startEpochSec !== b.startEpochSec ? a.startEpochSec - b.startEpochSec : a.date.localeCompare(b.date),
    );
}

// -- Protection helpers (BGB § 187 Abs. 2 S. 2, § 188 Abs. 2/3) ------------------------------------

export function ageOn(birthDate: string, day: string): number {
  const b = parseDate(birthDate);
  const d = parseDate(day);
  const years = d.year - b.year;
  let birthdayMonth = b.month;
  let birthdayDay = b.day;
  const isLeap = (d.year % 4 === 0 && d.year % 100 !== 0) || d.year % 400 === 0;
  if (b.month === 2 && b.day === 29 && !isLeap) {
    birthdayMonth = 3;
    birthdayDay = 1;
  }
  const birthdayIso = `${String(d.year).padStart(4, "0")}-${String(birthdayMonth).padStart(2, "0")}-${String(birthdayDay).padStart(2, "0")}`;
  return day >= birthdayIso ? years : years - 1;
}

export function isWithinRange(day: string, first: string | null | undefined, last: string | null | undefined): boolean {
  if (!first) return false;
  if (day < first) return false;
  if (last && day > last) return false;
  return true;
}

export function youthOn(protection: ProtectionInput, day: string): boolean {
  return protection.kind === "youth" && Boolean(protection.birthDate) && ageOn(protection.birthDate!, day) < 18;
}

export function maternityOn(protection: ProtectionInput, day: string): boolean {
  return protection.kind === "maternity" && isWithinRange(day, protection.validFrom, protection.validTo);
}

// -- Strict parameter & input validation -----------------------------------------------------------

function validateAndMergeParams(partial?: Partial<RuleParams>): RuleParams {
  const merged: RuleParams = { ...DEFAULT_RULE_PARAMS };
  if (partial) {
    for (const [k, v] of Object.entries(partial)) {
      if (v !== undefined) {
        (merged as unknown as Record<string, unknown>)[k] = v;
      }
    }
  }

  const assertPositiveFinite = (name: string, val: number) => {
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
      throw new Error(`Invalid parameter ${name}: expected finite number > 0, got ${String(val)}`);
    }
  };
  const assertNonNegativeFinite = (name: string, val: number) => {
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
      throw new Error(`Invalid parameter ${name}: expected finite number >= 0, got ${String(val)}`);
    }
  };

  assertPositiveFinite("restPeriodHours", merged.restPeriodHours);
  if (merged.restPeriodHours > 24) {
    throw new Error(`Invalid parameter restPeriodHours: expected <= 24, got ${String(merged.restPeriodHours)}`);
  }
  assertPositiveFinite("maxDailyHours", merged.maxDailyHours);
  if (merged.maxDailyHours > 24) {
    throw new Error(`Invalid parameter maxDailyHours: expected <= 24, got ${String(merged.maxDailyHours)}`);
  }
  assertPositiveFinite("maxWeeklyHoursAverage", merged.maxWeeklyHoursAverage);
  if (merged.maxWeeklyHoursAverage > 168) {
    throw new Error(`Invalid parameter maxWeeklyHoursAverage: expected <= 168, got ${String(merged.maxWeeklyHoursAverage)}`);
  }
  assertNonNegativeFinite("breakToleranceSeconds", merged.breakToleranceSeconds);

  if (!VALID_REDUCED_REST.has(merged.reducedRestPeriod)) {
    throw new Error(`Invalid reducedRestPeriod: ${String(merged.reducedRestPeriod)}`);
  }
  if (!VALID_AVERAGING.has(merged.arbzgAveragingPeriod)) {
    throw new Error(`Invalid arbzgAveragingPeriod: ${String(merged.arbzgAveragingPeriod)}`);
  }
  if (!VALID_NIGHT_PERIOD.has(merged.nightPeriod)) {
    throw new Error(`Invalid nightPeriod: ${String(merged.nightPeriod)}`);
  }
  if (!VALID_SUNDAY_WORK.has(merged.sundayHolidayWork)) {
    throw new Error(`Invalid sundayHolidayWork: ${String(merged.sundayHolidayWork)}`);
  }
  if (!VALID_YOUTH_LATEST.has(merged.youthLatestEnd)) {
    throw new Error(`Invalid youthLatestEnd: ${String(merged.youthLatestEnd)}`);
  }
  if (!VALID_YOUTH_EARLIEST.has(merged.youthEarliestStart)) {
    throw new Error(`Invalid youthEarliestStart: ${String(merged.youthEarliestStart)}`);
  }
  if (!VALID_YOUTH_ALLOWED.has(merged.youthSaturday)) {
    throw new Error(`Invalid youthSaturday: ${String(merged.youthSaturday)}`);
  }
  if (!VALID_YOUTH_ALLOWED.has(merged.youthSundayHoliday)) {
    throw new Error(`Invalid youthSundayHoliday: ${String(merged.youthSundayHoliday)}`);
  }
  if (!VALID_YOUTH_SHIFT_LEN.has(merged.youthShiftLength)) {
    throw new Error(`Invalid youthShiftLength: ${String(merged.youthShiftLength)}`);
  }

  if (merged.maxWeeklyHours !== null) assertPositiveFinite("maxWeeklyHours", merged.maxWeeklyHours);
  if (merged.maxShiftsPerWeek !== null) assertNonNegativeFinite("maxShiftsPerWeek", merged.maxShiftsPerWeek);
  if (merged.minShiftDurationHours !== null) assertNonNegativeFinite("minShiftDurationHours", merged.minShiftDurationHours);
  if (merged.maxMonthlyHours !== null) {
    const [mode, hours] = merged.maxMonthlyHours;
    if (mode !== "warning" && mode !== "block") {
      throw new Error(`Invalid maxMonthlyHours mode: ${String(mode)}`);
    }
    assertPositiveFinite("maxMonthlyHours[1]", hours);
  }

  return merged;
}

function validateOptionalDate(label: string, val: string | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  const trimmed = val.trim();
  parseDate(trimmed);
  return trimmed;
}

function validateProtection(p: ProtectionInput): ProtectionInput {
  if (!p || typeof p !== "object") {
    throw new Error("Invalid protection entry: expected object.");
  }
  if (p.kind !== "youth" && p.kind !== "maternity") {
    throw new Error(`Invalid protection kind: ${String((p as { kind: unknown }).kind)}`);
  }
  const birthDate = validateOptionalDate("protection.birthDate", p.birthDate);
  const validFrom = validateOptionalDate("protection.validFrom", p.validFrom);
  const validTo = validateOptionalDate("protection.validTo", p.validTo);
  if (p.kind === "youth" && !birthDate) {
    throw new Error("Invalid youth protection: birthDate (YYYY-MM-DD) is required.");
  }
  if (p.kind === "maternity" && !validFrom) {
    throw new Error("Invalid maternity protection: validFrom (YYYY-MM-DD) is required.");
  }
  if (validFrom && validTo && validFrom > validTo) {
    throw new Error(`Protection validFrom (${validFrom}) is after validTo (${validTo})`);
  }
  const consentNight20To22From = validateOptionalDate("consentNight20To22From", p.consentNight20To22From);
  const consentNight20To22To = validateOptionalDate("consentNight20To22To", p.consentNight20To22To);
  if (consentNight20To22From && consentNight20To22To && consentNight20To22From > consentNight20To22To) {
    throw new Error(
      `Protection consentNight20To22From (${consentNight20To22From}) is after consentNight20To22To (${consentNight20To22To})`,
    );
  }
  const consentSundayHolidayFrom = validateOptionalDate("consentSundayHolidayFrom", p.consentSundayHolidayFrom);
  const consentSundayHolidayTo = validateOptionalDate("consentSundayHolidayTo", p.consentSundayHolidayTo);
  if (consentSundayHolidayFrom && consentSundayHolidayTo && consentSundayHolidayFrom > consentSundayHolidayTo) {
    throw new Error(
      `Protection consentSundayHolidayFrom (${consentSundayHolidayFrom}) is after consentSundayHolidayTo (${consentSundayHolidayTo})`,
    );
  }
  return {
    kind: p.kind,
    birthDate,
    validFrom,
    validTo,
    consentNight20To22From,
    consentNight20To22To,
    consentSundayHolidayFrom,
    consentSundayHolidayTo,
  };
}

// -- Timeline --------------------------------------------------------------------------------------

export interface PersonTimeline {
  personId: string;
  name: string;
  country: string;
  blocks: readonly InternalBlock[];
  allBlocksRaw: readonly InternalBlock[];
  params: (day: string) => RuleParams;
  holiday: (day: string) => string | null;
  absences: readonly (readonly [string, string])[];
  protections: readonly ProtectionInput[];
  referenceSeconds: (day: string) => number;
  contractWeeklyHours: (day: string) => number | null;
  knownWeeksSet: ReadonlySet<string> | null;
  assumeOpenBoundaries: boolean;
  timelineSpan: readonly [string, string] | null;
  blocksDated: (first: string, last: string) => InternalBlock[];
  dutiesDated: (first: string, last: string, separationSeconds?: number) => InternalDuty[];
  absentOn: (day: string) => boolean;
  knownUntil: (day: string) => string;
  isDayKnown: (day: string) => boolean;
  unknownWeeks: (first: string, last: string) => number;
}

export function buildTimeline(input: ArbzgEvaluationInput): PersonTimeline {
  if (!input || !Array.isArray(input.blocks)) {
    throw new Error("Invalid evaluation input: `blocks` array is required.");
  }

  const paramsObj = validateAndMergeParams(input.params);
  if (input.window !== undefined) {
    if (
      !input.window ||
      typeof input.window !== "object" ||
      Array.isArray(input.window) ||
      typeof input.window.from !== "string" ||
      typeof input.window.to !== "string"
    ) {
      throw new Error("Invalid window: expected object { from: YYYY-MM-DD, to: YYYY-MM-DD }");
    }
    const wf = input.window.from.trim();
    const wt = input.window.to.trim();
    parseDate(wf);
    parseDate(wt);
    if (wf > wt) {
      throw new Error(`Invalid window: from (${wf}) is after to (${wt})`);
    }
  }

  if (input.contractWeeklyHours !== undefined && input.contractWeeklyHours !== null) {
    if (!Number.isFinite(input.contractWeeklyHours) || input.contractWeeklyHours <= 0) {
      throw new Error(`Invalid contractWeeklyHours: ${String(input.contractWeeklyHours)}`);
    }
  }

  const allBlocksRaw = input.blocks
    .map((b, i) => normalizeBlock(b, i))
    .sort((a, b) =>
      a.startEpochSec !== b.startEpochSec
        ? a.startEpochSec - b.startEpochSec
        : a.date !== b.date
          ? a.date.localeCompare(b.date)
          : a.shiftId.localeCompare(b.shiftId),
    );
  const rawNonZeroBlocks = allBlocksRaw.filter((b) => !b.isZeroDuration);
  const defaultRestSeconds = Math.round(paramsObj.restPeriodHours * 3600);
  const initialDuties = dutiesOf(rawNonZeroBlocks, defaultRestSeconds);
  const blocks = initialDuties
    .flatMap((d) => d.blocks)
    .sort((a, b) =>
      a.startEpochSec !== b.startEpochSec
        ? a.startEpochSec - b.startEpochSec
        : a.date !== b.date
          ? a.date.localeCompare(b.date)
          : a.shiftId.localeCompare(b.shiftId),
    );

  const holidayLookup = createHolidayLookup({
    state: input.state,
    ...(input.augsburgerFriedensfest !== undefined
      ? { augsburgerFriedensfest: input.augsburgerFriedensfest }
      : {}),
    ...(input.mariaHimmelfahrt !== undefined ? { mariaHimmelfahrt: input.mariaHimmelfahrt } : {}),
    ...(input.customHolidays !== undefined ? { customHolidays: input.customHolidays } : {}),
  });

  const absences: (readonly [string, string])[] = (input.absences ?? []).map((a) => {
    const from = a.from.trim();
    const to = a.to.trim();
    parseDate(from);
    parseDate(to);
    if (from > to) {
      throw new Error(`Invalid absence range: from (${from}) is after to (${to})`);
    }
    return [from, to] as const;
  });

  const protections = (input.protections ?? []).map(validateProtection);

  let knownWeeksSet: Set<string> | null = null;
  if (input.knownWeeks !== undefined) {
    knownWeeksSet = new Set<string>();
    for (const rawWeek of input.knownWeeks) {
      const trimmed = rawWeek.trim();
      parseDate(trimmed);
      // Normalize to ISO Monday so callers passing any date in the known week won't silently fail,
      // while preserving exact Mondays when passed.
      knownWeeksSet.add(isoWeekBounds(trimmed)[0]);
    }
  }

  const assumeOpenBoundaries = input.assumeOpenBoundaries ?? false;

  const country = (input.country ?? "DE").trim().toUpperCase();
  if (country !== "DE") {
    throw new Error(
      `Unsupported country "${country}": arbzg-de checks German labour law (DE) only — non-DE jurisdictions are not evaluated.`,
    );
  }

  let timelineSpan: readonly [string, string] | null = null;
  if (blocks.length > 0) {
    let minD = blocks[0]!.date;
    let maxD = blocks[0]!.date;
    for (const b of blocks) {
      const sD = b.start.slice(0, 10);
      // Use endEpochSec - 1 so a shift ending at exact 00:00:00 stays dated to the day it actually worked on
      const eD = epochToBerlinDate(b.endEpochSec - 1);
      if (b.date < minD) minD = b.date;
      if (sD < minD) minD = sD;
      if (b.date > maxD) maxD = b.date;
      if (eD > maxD) maxD = eD;
    }
    timelineSpan = [minD, maxD];
  }

  const allDutiesBySep = new Map<number, InternalDuty[]>([[defaultRestSeconds, initialDuties]]);

  function blocksDated(first: string, last: string): InternalBlock[] {
    return blocks.filter((b) => b.date >= first && b.date <= last);
  }

  function dutiesDated(first: string, last: string, separationSeconds?: number): InternalDuty[] {
    const rest = separationSeconds ?? Math.round(paramsObj.restPeriodHours * 3600);
    let all = allDutiesBySep.get(rest);
    if (!all) {
      all = dutiesOf(blocks, rest);
      allDutiesBySep.set(rest, all);
    }
    return all.filter((d) => d.date >= first && d.date <= last);
  }

  // Range check without exploding memory on huge absence spans
  function absentOn(day: string): boolean {
    for (const [from, to] of absences) {
      if (day >= from && day <= to) return true;
    }
    return false;
  }

  function knownUntil(day: string): string {
    if (knownWeeksSet !== null) {
      let [monday] = isoWeekBounds(day);
      if (!knownWeeksSet.has(monday)) {
        return addDays(day, -1);
      }
      while (knownWeeksSet.has(addDays(monday, 7))) {
        monday = addDays(monday, 7);
      }
      return addDays(monday, 6);
    }
    if (assumeOpenBoundaries) {
      return "9999-12-31";
    }
    return timelineSpan ? timelineSpan[1] : day;
  }

  function isDayKnown(day: string): boolean {
    if (knownWeeksSet !== null) {
      return knownWeeksSet.has(isoWeekBounds(day)[0]);
    }
    if (assumeOpenBoundaries) {
      return true;
    }
    if (!timelineSpan) return false;
    return day >= timelineSpan[0] && day <= timelineSpan[1];
  }

  function unknownWeeks(first: string, last: string): number {
    if (knownWeeksSet === null) return 0;
    let [monday] = isoWeekBounds(first);
    let count = 0;
    while (monday <= last) {
      if (!knownWeeksSet.has(monday)) count++;
      monday = addDays(monday, 7);
    }
    return count;
  }

  const refByWd = input.referenceSecondsByWeekday;

  return {
    personId: input.employeeId ?? "employee-1",
    name: input.employeeName ?? "Mitarbeiter",
    country,
    blocks,
    allBlocksRaw,
    params: () => paramsObj,
    holiday: holidayLookup,
    absences,
    protections,
    referenceSeconds: (day: string) => {
      if (!refByWd || refByWd.length !== 7) return 0;
      const val = refByWd[weekday(day)] ?? 0;
      return Number.isFinite(val) && val > 0 ? val : 0;
    },
    contractWeeklyHours: () => input.contractWeeklyHours ?? null,
    knownWeeksSet,
    assumeOpenBoundaries,
    timelineSpan,
    blocksDated,
    dutiesDated,
    absentOn,
    knownUntil,
    isDayKnown,
    unknownWeeks,
  };
}
