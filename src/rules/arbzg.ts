/**
 * ArbZG rules A01–A14 (+ A03b uninterrupted > 6 h check + P01 overlap / P00 zero-duration checks),
 * hardened for standalone compliance safety (no phantom compensations or false-green overlaps).
 */

import { findDutyUninterruptedStretchesOver6h, requiredArbzgBreakSeconds } from "../breaks.ts";
import {
  addDays,
  clock,
  dayMonth,
  dayShort,
  daysBetween,
  daysInMonth,
  elapsedSeconds,
  epochToBerlinDate,
  formatDate,
  hoursDecimal,
  isSunday,
  isWorkday,
  isoWeekBounds,
  isoWeekId,
  minutesSpaced,
  monthBounds,
  naiveCombine,
  parseDate,
  sundaysInYear,
} from "../calendar.ts";
import { exceedance, sliceBlocksToInterval, windowNetSeconds } from "../model.ts";
import type { InternalBlock, InternalDuty, PersonTimeline } from "../model.ts";
import type { AveragingPeriod, Finding, NightPeriod } from "../types.ts";
import {
  buildFinding,
  dutyHit,
  inWindow,
  isGermany,
  isoWeeks,
  lastStarting,
  shiftNames,
  touchedDaysMap,
  windowHit,
} from "./helpers.ts";
import { AVERAGING_PERIOD_LABELS } from "./registry.ts";

export const EIGHT_HOURS = 8 * 3600;
export const TEN_HOURS = 10 * 3600;
export const TWELVE_HOURS = 12 * 3600;
export const NIGHT_WORK_THRESHOLD_SECONDS = 2 * 3600; // § 2 Abs. 4 ArbZG
export const CONSECUTIVE_NIGHTS_LIMIT = 3;
export const SUNDAY_REACH_DAYS = 13; // § 11 Abs. 3 S. 1 ArbZG
export const HOLIDAY_REACH_DAYS = 55; // § 11 Abs. 3 S. 2 ArbZG
export const MINIMUM_FREE_SUNDAYS = 15; // § 11 Abs. 1 ArbZG
export const COMPENSATION_DAYS = 28; // § 5 Abs. 2 ArbZG ("innerhalb von vier Wochen")

const NIGHT_PERIODS: Record<NightPeriod, readonly [number, number]> = {
  "23-06": [23, 6],
  "22-05": [22, 5],
};

function sec(hours: number): number {
  return Math.round(hours * 3600);
}

function periodLabel(period: AveragingPeriod): string {
  return AVERAGING_PERIOD_LABELS[period] ?? period;
}

/**
 * Elapsed seconds of the duty's working intervals inside the night period (§ 2 Abs. 3 ArbZG).
 * When explicit `breakSegments` are provided on blocks, those known break times are excluded
 * from night working time; when only scalar `breakMinutes` exist (position unknown), gross
 * interval overlap is used.
 */
export function nightSeconds(duty: InternalDuty, nightPeriod: NightPeriod): number {
  const [beginHour, finishHour] = NIGHT_PERIODS[nightPeriod];
  const hasExplicitBreaks = duty.blocks.some((b) => b.hasExplicitBreakSegments && b.allDeductedBreakIntervals.length > 0);

  const workIntervals: Array<readonly [string, number, number]> = [];
  if (!hasExplicitBreaks) {
    for (const [startIso, _endIso, startEpoch, endEpoch] of duty.intervals) {
      workIntervals.push([startIso, startEpoch, endEpoch]);
    }
  } else {
    // Subtract explicit break segments from block intervals and merge
    const rawPieces: Array<{ start: string; startEpoch: number; endEpoch: number }> = [];
    for (const block of duty.blocks) {
      let curStart = block.start;
      let curEpoch = block.startEpochSec;
      for (const br of block.allDeductedBreakIntervals) {
        if (br.startEpochSec > curEpoch) {
          rawPieces.push({ start: curStart, startEpoch: curEpoch, endEpoch: br.startEpochSec });
        }
        if (br.endEpochSec > curEpoch) {
          curStart = br.end;
          curEpoch = br.endEpochSec;
        }
      }
      if (block.endEpochSec > curEpoch) {
        rawPieces.push({ start: curStart, startEpoch: curEpoch, endEpoch: block.endEpochSec });
      }
    }
    rawPieces.sort((a, b) => (a.startEpoch !== b.startEpoch ? a.startEpoch - b.startEpoch : a.endEpoch - b.endEpoch));
    const merged: Array<{ start: string; startEpoch: number; endEpoch: number }> = [];
    for (const p of rawPieces) {
      const last = merged[merged.length - 1];
      if (last && p.startEpoch <= last.endEpoch) {
        last.endEpoch = Math.max(last.endEpoch, p.endEpoch);
      } else {
        merged.push({ ...p });
      }
    }
    for (const m of merged) {
      workIntervals.push([m.start, m.startEpoch, m.endEpoch]);
    }
  }

  let total = 0;
  for (const [startIso, startEpoch, endEpoch] of workIntervals) {
    let day = addDays(startIso.slice(0, 10), -1);
    while (naiveCombine(day, beginHour, 0).epochSec < endEpoch) {
      const winStart = naiveCombine(day, beginHour, 0).epochSec;
      const winEnd = naiveCombine(addDays(day, 1), finishHour, 0).epochSec;
      const low = Math.max(startEpoch, winStart);
      const high = Math.min(endEpoch, winEnd);
      if (low < high) {
        total += elapsedSeconds(low, high);
      }
      day = addDays(day, 1);
    }
  }
  return total;
}

function isNightDuty(timeline: PersonTimeline, duty: InternalDuty): boolean {
  return nightSeconds(duty, timeline.params(duty.date).nightPeriod) > NIGHT_WORK_THRESHOLD_SECONDS;
}

function dutyContext(
  duty: InternalDuty,
  extra: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> {
  return {
    duty_start: duty.start,
    duty_end: duty.end,
    net_seconds: duty.netSeconds,
    ...extra,
  };
}

/** P01 `plan-overlap`: detect any overlapping blocks (same-day or cross-midnight). */
export function overlappingBlocks(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  const hits: Finding[] = [];
  const blocks = timeline.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const a = blocks[i]!;
    for (let j = i + 1; j < blocks.length; j++) {
      const b = blocks[j]!;
      if (b.startEpochSec >= a.endEpochSec) break;
      const overlapStartEpoch = Math.max(a.startEpochSec, b.startEpochSec);
      const overlapEndEpoch = Math.min(a.endEpochSec, b.endEpochSec);
      const overlapSec = elapsedSeconds(overlapStartEpoch, overlapEndEpoch);
      if (overlapSec <= 0) continue;
      const hitDate = b.date;
      if (!inWindow(window, hitDate) && !inWindow(window, a.date)) continue;
      const overlapStartIso = a.startEpochSec >= b.startEpochSec ? a.start : b.start;
      const overlapEndIso = a.endEpochSec <= b.endEpochSec ? a.end : b.end;
      hits.push(
        buildFinding({
          code: "plan-overlap",
          date: hitDate,
          personId: timeline.personId,
          shiftIds: [a.shiftId, b.shiftId],
          subjectShiftId: b.shiftId,
          context: {
            first_shift_id: a.shiftId,
            second_shift_id: b.shiftId,
            overlap_start: overlapStartIso,
            overlap_end: overlapEndIso,
            overlap_seconds: overlapSec,
          },
          details: `${a.name} (${clock(a.start)}–${clock(a.end)}) und ${b.name} (${clock(b.start)}–${clock(b.end)}) überschneiden sich am ${dayShort(hitDate)} um ${minutesSpaced(overlapSec)}.`,
        }),
      );
    }
  }
  return hits;
}

/** P00 `zero-duration-block`: warn on 0-second blocks (start === end). */
export function zeroDurationBlocks(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  const hits: Finding[] = [];
  for (const b of timeline.allBlocksRaw) {
    if (!b.isZeroDuration || !inWindow(window, b.date)) continue;
    hits.push(
      buildFinding({
        code: "zero-duration-block",
        date: b.date,
        personId: timeline.personId,
        shiftIds: [b.shiftId],
        subjectShiftId: b.shiftId,
        intrinsic: true,
        context: { start: b.start, end: b.end },
        details: `${b.name} am ${dayShort(b.date)} (${clock(b.start)}–${clock(b.end)}) hat eine Dauer von 0 Sekunden.`,
      }),
    );
  }
  return hits;
}

/** A01 `arbzg-daily-regular` (§ 3 S. 1 ArbZG). */
export function dailyRegular(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  for (const duty of timeline.dutiesDated(window[0], window[1])) {
    const params = timeline.params(duty.date);
    const maxDaily = sec(params.maxDailyHours);
    if (duty.netSeconds <= EIGHT_HOURS || duty.netSeconds > maxDaily) continue;
    const intrinsic = duty.blocks.length === 1;
    hits.push(
      dutyHit(
        "arbzg-daily-regular",
        duty,
        timeline,
        dutyContext(duty, { limit_seconds: EIGHT_HOURS, intrinsic }),
        `${shiftNames(duty.blocks)} am ${dayShort(duty.date)}: ${hoursDecimal(duty.netSeconds)} Arbeitszeit. Mehr als 8 h am Tag sind nur zulässig, wenn der Durchschnitt über ${periodLabel(params.arbzgAveragingPeriod)} bei höchstens 8 h pro Werktag bleibt (§ 3 ArbZG).`,
        intrinsic,
      ),
    );
  }
  return hits;
}

/** A02 `arbzg-daily-max` (§ 3 S. 2 ArbZG). */
export function dailyMax(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  for (const duty of timeline.dutiesDated(window[0], window[1])) {
    const limit = sec(timeline.params(duty.date).maxDailyHours);
    if (duty.netSeconds <= limit) continue;
    const intrinsic = duty.blocks.length === 1;
    const details =
      duty.blocks.length > 1
        ? `${shiftNames(duty.blocks)} am ${dayShort(duty.date)} ergeben zusammen ${hoursDecimal(duty.netSeconds)} Arbeitszeit (${clock(duty.start)}–${clock(duty.end)}). Erlaubt sind höchstens ${hoursDecimal(limit)} am Tag (§ 3 ArbZG).`
        : `Die ${duty.blocks[0]!.name} am ${dayShort(duty.date)} hat ${hoursDecimal(duty.netSeconds)} Arbeitszeit (${clock(duty.start)}–${clock(duty.end)}). Erlaubt sind höchstens ${hoursDecimal(limit)} am Tag (§ 3 ArbZG).`;
    hits.push(
      dutyHit(
        "arbzg-daily-max",
        duty,
        timeline,
        dutyContext(duty, { limit_seconds: limit, intrinsic }),
        details,
        intrinsic,
      ),
    );
  }
  return hits;
}

/** A03 `arbzg-break` (§ 4 ArbZG) & optional A03b `arbzg-break-uninterrupted` (§ 4 S. 3 ArbZG). */
export function breakTooShort(
  timeline: PersonTimeline,
  window: readonly [string, string],
  options: { checkUninterruptedSixHours?: boolean } = {},
): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  const checkUninterrupted = options.checkUninterruptedSixHours ?? true;

  for (const duty of timeline.dutiesDated(window[0], window[1])) {
    const params = timeline.params(duty.date);
    const required = requiredArbzgBreakSeconds(duty.netSeconds);
    const tolerance = Math.max(0, params.breakToleranceSeconds);
    const intrinsic = duty.blocks.length === 1;

    if (required > 0 && duty.breakSeconds < required - tolerance) {
      hits.push(
        dutyHit(
          "arbzg-break",
          duty,
          timeline,
          dutyContext(duty, {
            break_seconds: duty.breakSeconds,
            required_break_seconds: required,
            intrinsic,
          }),
          `${shiftNames(duty.blocks)} am ${dayShort(duty.date)}: ${minutesSpaced(duty.breakSeconds)} Pause bei ${hoursDecimal(duty.netSeconds)} Arbeitszeit – erforderlich sind ${minutesSpaced(required)} (§ 4 ArbZG).`,
          intrinsic,
        ),
      );
    }

    if (checkUninterrupted) {
      for (const stretch of findDutyUninterruptedStretchesOver6h(duty)) {
        const stretchIntrinsic = stretch.shiftIds.length === 1;
        hits.push(
          buildFinding({
            code: "arbzg-break-uninterrupted",
            date: duty.date,
            personId: timeline.personId,
            shiftIds: stretch.shiftIds,
            subjectShiftId: stretch.shiftIds[stretch.shiftIds.length - 1] ?? null,
            intrinsic: stretchIntrinsic,
            context: {
              stretch_start: stretch.start,
              stretch_end: stretch.end,
              stretch_seconds: stretch.workingSeconds,
              limit_seconds: 6 * 3600,
              intrinsic: stretchIntrinsic,
            },
            details: `${shiftNames(duty.blocks)} am ${dayShort(duty.date)}: ${hoursDecimal(stretch.workingSeconds)} Arbeitszeit ohne qualifizierte Pause von mindestens 15 min (${clock(stretch.start)}–${clock(stretch.end)}) – höchstens 6 h hintereinander (§ 4 S. 3 ArbZG).`,
          }),
        );
      }
    }
  }
  return hits;
}

export interface RestEntry {
  duty: InternalDuty;
  restSeconds: number;
  previousEnd: string;
  previousEndEpoch: number;
  previousBlock: InternalBlock;
  previousDuty: InternalDuty;
}

export function computeRests(
  timeline: PersonTimeline,
  first: string,
  last: string,
): RestEntry[] {
  const lookbackStart = addDays(first, -3);
  const duties = timeline.dutiesDated(lookbackStart, last);
  const result: RestEntry[] = [];
  let reach: { end: string; endEpoch: number; block: InternalBlock; duty: InternalDuty } | null = null;

  for (const duty of duties) {
    if (reach !== null && inWindow([first, last], duty.date)) {
      result.push({
        duty,
        restSeconds: elapsedSeconds(reach.endEpoch, duty.startEpochSec),
        previousEnd: reach.end,
        previousEndEpoch: reach.endEpoch,
        previousBlock: reach.block,
        previousDuty: reach.duty,
      });
    }
    let latestBlock = duty.blocks[0]!;
    for (const b of duty.blocks) {
      if (
        b.endEpochSec > latestBlock.endEpochSec ||
        (b.endEpochSec === latestBlock.endEpochSec && b.shiftId > latestBlock.shiftId)
      ) {
        latestBlock = b;
      }
    }
    if (reach === null || latestBlock.endEpochSec > reach.endEpoch) {
      reach = {
        end: latestBlock.end,
        endEpoch: latestBlock.endEpochSec,
        block: latestBlock,
        duty,
      };
    }
  }
  return result;
}

/** A04 `arbzg-rest-period` (§ 5 Abs. 1 ArbZG). */
export function restPeriod(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  for (const entry of computeRests(timeline, window[0], window[1])) {
    const params = timeline.params(entry.duty.date);
    const enabled = params.reducedRestPeriod === "enabled";
    const required = enabled ? TEN_HOURS : sec(params.restPeriodHours);
    if (entry.restSeconds >= 0 && entry.restSeconds < required) {
      const following = entry.duty.blocks[0]!;
      hits.push(
        buildFinding({
          code: "arbzg-rest-period",
          date: entry.duty.date,
          personId: timeline.personId,
          shiftIds: [...entry.previousDuty.shiftIds, ...entry.duty.shiftIds],
          subjectShiftId: following.shiftId,
          context: {
            previous_end: entry.previousEnd,
            next_start: entry.duty.start,
            rest_seconds: entry.restSeconds,
            required_seconds: required,
            missing_seconds: required - entry.restSeconds,
            previous_shift_id: entry.previousBlock.shiftId,
            next_shift_id: following.shiftId,
            reduced_rest_enabled: enabled,
          },
          details: `Die ${entry.previousBlock.name} am ${dayShort(entry.previousBlock.date)} endet um ${clock(entry.previousEnd)}, die ${following.name} am ${dayShort(entry.duty.date)} beginnt um ${clock(entry.duty.start)} – ${hoursDecimal(entry.restSeconds)} Ruhezeit statt mindestens ${hoursDecimal(required)} (§ 5 ArbZG).`,
        }),
      );
    }
  }
  return hits;
}

export interface OpenRestReduction {
  date: string;
  restSeconds: number;
  previous: InternalBlock;
  previousDuty: InternalDuty;
  duty: InternalDuty;
  compensateFrom: string;
  compensateBy: string;
}

function hasProvenLeadingRest(timeline: PersonTimeline, firstBlock: InternalBlock): boolean {
  if (timeline.assumeOpenBoundaries) return true;
  if (timeline.knownWeeksSet === null) return false;
  // Leading open rest of >= 12h is proven if the 12h preceding firstBlock.start lie entirely in known weeks
  const twelveHoursBeforeDay = epochToBerlinDate(firstBlock.startEpochSec - TWELVE_HOURS);
  const [startMonday] = isoWeekBounds(twelveHoursBeforeDay);
  const [firstMonday] = isoWeekBounds(firstBlock.start.slice(0, 10));
  if (!timeline.knownWeeksSet.has(startMonday) || !timeline.knownWeeksSet.has(firstMonday)) {
    return false;
  }
  const knownWindowStart = naiveCombine(startMonday, 0, 0).epochSec;
  return elapsedSeconds(knownWindowStart, firstBlock.startEpochSec) >= TWELVE_HOURS;
}

function restAfterLastDuty(timeline: PersonTimeline): string | null {
  if (timeline.blocks.length === 0) return null;
  let latest = timeline.blocks[0]!;
  for (const b of timeline.blocks) {
    if (
      b.endEpochSec > latest.endEpochSec ||
      (b.endEpochSec === latest.endEpochSec && b.shiftId > latest.shiftId)
    ) {
      latest = b;
    }
  }
  if (!timeline.assumeOpenBoundaries && timeline.knownWeeksSet === null) {
    return null;
  }
  const known = timeline.knownUntil(latest.date);
  if (known < "9999-12-30") {
    const untilEpoch = naiveCombine(addDays(known, 1), 0, 0).epochSec;
    if (elapsedSeconds(latest.endEpochSec, untilEpoch) < TWELVE_HOURS) {
      return null;
    }
  }
  // Subtract 1 s so a 12h rest ending exactly at midnight 00:00:00 stays dated to the calendar day it completed on
  return epochToBerlinDate(latest.endEpochSec + TWELVE_HOURS - 1);
}

export function openRestReductions(timeline: PersonTimeline): OpenRestReduction[] {
  if (!isGermany(timeline) || timeline.blocks.length === 0) return [];
  const hasEnabled = timeline.blocks.some((b) => timeline.params(b.date).reducedRestPeriod === "enabled");
  if (!hasEnabled) return [];

  const firstBlock = timeline.blocks[0]!;
  const [spanFirst, spanLast] = timeline.timelineSpan!;
  const reductions: Array<{
    duty: InternalDuty;
    restSeconds: number;
    previous: InternalBlock;
    previousDuty: InternalDuty;
  }> = [];
  const compensations: Array<readonly [string, string]> = [];
  if (hasProvenLeadingRest(timeline, firstBlock)) {
    compensations.push([firstBlock.date, firstBlock.date]);
  }

  for (const entry of computeRests(timeline, spanFirst, spanLast)) {
    if (entry.restSeconds < 0) continue;
    const params = timeline.params(entry.duty.date);
    if (
      params.reducedRestPeriod === "enabled" &&
      entry.restSeconds >= TEN_HOURS &&
      entry.restSeconds < sec(params.restPeriodHours)
    ) {
      reductions.push({
        duty: entry.duty,
        restSeconds: entry.restSeconds,
        previous: entry.previousBlock,
        previousDuty: entry.previousDuty,
      });
    } else if (entry.restSeconds >= TWELVE_HOURS) {
      // Only accept a >= 12 h gap as a proven compensation rest when the days covering those 12 h
      // are actually known (never fabricate compensation across unknown weeks / knownWeeks: []).
      const prevEndDate = epochToBerlinDate(entry.previousEndEpoch);
      const earliestDay = epochToBerlinDate(entry.previousEndEpoch + TWELVE_HOURS - 1);
      const startSpanKnown =
        timeline.assumeOpenBoundaries ||
        (timeline.isDayKnown(prevEndDate) && timeline.isDayKnown(earliestDay));
      if (startSpanKnown) {
        let latestKnown = earliestDay;
        if (timeline.assumeOpenBoundaries) {
          latestKnown = entry.duty.date;
        } else {
          while (latestKnown < entry.duty.date && timeline.isDayKnown(addDays(latestKnown, 1))) {
            latestKnown = addDays(latestKnown, 1);
          }
        }
        const compStart = earliestDay <= latestKnown ? earliestDay : latestKnown;
        compensations.push([compStart, latestKnown]);
      } else {
        // Even if the start of the gap was in an unknown week, check if the final 12 h right before
        // `entry.duty.startEpochSec` are proven completely known.
        const trailingStartDate = epochToBerlinDate(entry.duty.startEpochSec - TWELVE_HOURS);
        const dutyStartDate = epochToBerlinDate(entry.duty.startEpochSec);
        if (timeline.isDayKnown(trailingStartDate) && timeline.isDayKnown(dutyStartDate)) {
          compensations.push([entry.duty.date, entry.duty.date]);
        }
      }
    }
  }

  const used = new Array<boolean>(compensations.length).fill(false);
  let trailingComputed = false;
  let trailingDay: string | null = null;
  const found: OpenRestReduction[] = [];

  for (const red of reductions) {
    const day = red.duty.date;
    const [monthFirst, monthLast] = monthBounds(day);
    const by = addDays(day, COMPENSATION_DAYS);

    const qualifiesInterval = ([compFrom, compTo]: readonly [string, string]): boolean =>
      (compFrom <= monthLast && compTo >= monthFirst) || (compFrom <= by && compTo > day);

    const idx = compensations.findIndex((comp, i) => !used[i] && qualifiesInterval(comp));
    if (idx !== -1) {
      used[idx] = true;
      continue;
    }
    if (!trailingComputed) {
      trailingDay = restAfterLastDuty(timeline);
      trailingComputed = true;
    }
    if (trailingDay !== null && qualifiesInterval([trailingDay, trailingDay])) {
      trailingDay = null;
      continue;
    }
    found.push({
      date: day,
      restSeconds: red.restSeconds,
      previous: red.previous,
      previousDuty: red.previousDuty,
      duty: red.duty,
      compensateFrom: monthFirst,
      compensateBy: monthLast > by ? monthLast : by,
    });
  }

  return found;
}

/** A05 `arbzg-rest-reduced-uncompensated` & A06 `arbzg-rest-reduced-open` (§ 5 Abs. 2 ArbZG). */
export function reducedRestFindings(
  timeline: PersonTimeline,
  window: readonly [string, string],
  targetCode: "arbzg-rest-reduced-uncompensated" | "arbzg-rest-reduced-open",
): Finding[] {
  const hits: Finding[] = [];
  for (const item of openRestReductions(timeline)) {
    if (!inWindow(window, item.date)) continue;
    const known = timeline.knownUntil(item.date);
    const isOpen = item.compensateBy > known;
    if (isOpen !== (targetCode === "arbzg-rest-reduced-open")) continue;

    const following = item.duty.blocks[0]!;
    const context: Record<string, string | number | boolean | null> = {
      reduction_date: item.date,
      rest_seconds: item.restSeconds,
      compensation_required_seconds: TWELVE_HOURS,
      compensate_from: item.compensateFrom,
      compensate_by: item.compensateBy,
    };
    if (isOpen) {
      context.known_until = known;
    }
    const details = isOpen
      ? `Vor der ${following.name} am ${dayShort(item.date)} ist die Ruhezeit auf ${hoursDecimal(item.restSeconds)} verkürzt. Plane bis ${dayMonth(item.compensateBy)} eine Ruhezeit von mindestens 12 h als Ausgleich ein (§ 5 Abs. 2 ArbZG).`
      : `Vor der ${following.name} am ${dayShort(item.date)} ist die Ruhezeit auf ${hoursDecimal(item.restSeconds)} verkürzt. Bis ${dayMonth(item.compensateBy)} ist keine Ruhezeit von mindestens 12 h als Ausgleich geplant (§ 5 Abs. 2 ArbZG).`;

    hits.push(
      buildFinding({
        code: targetCode,
        date: item.date,
        personId: timeline.personId,
        shiftIds: [...item.previousDuty.shiftIds, ...item.duty.shiftIds],
        subjectShiftId: following.shiftId,
        context,
        details,
      }),
    );
  }
  return hits;
}

/** A07 `arbzg-weekly` (§ 3 ArbZG). */
export function weekly(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  for (const monday of isoWeeks(window)) {
    const sunday = addDays(monday, 6);
    const weekStartEpoch = naiveCombine(monday, 0, 0).epochSec;
    const nextMondayEpoch = naiveCombine(addDays(monday, 7), 0, 0).epochSec;
    const blocks = sliceBlocksToInterval(timeline.blocks, weekStartEpoch, nextMondayEpoch);
    if (blocks.length === 0) continue;
    const params = timeline.params(sunday);
    const limit = sec(params.maxWeeklyHoursAverage);
    const { day, total } = exceedance(blocks, limit);
    if (!day || !inWindow(window, day)) continue;
    const week = isoWeekId(monday);
    const weekNum = Number(week.slice(-2));
    hits.push(
      windowHit(
        "arbzg-weekly",
        day,
        week,
        blocks,
        timeline,
        {
          iso_week: week,
          week_from: monday,
          week_to: sunday,
          net_seconds: total,
          limit_seconds: limit,
          averaging_period: params.arbzgAveragingPeriod,
        },
        `KW ${weekNum}: ${hoursDecimal(total)} Arbeitszeit geplant – mehr als ${hoursDecimal(limit)} in einer Woche. Zulässig nur, wenn der Durchschnitt über ${periodLabel(params.arbzgAveragingPeriod)} bei höchstens 8 h pro Werktag bleibt (§ 3 ArbZG).`,
      ),
    );
  }
  return hits;
}

export function averagingStart(period: AveragingPeriod, day: string): string {
  if (period === "24w") {
    return addDays(day, -(24 * 7 - 1));
  }
  const months = period === "12m" ? 12 : 6;
  const parsed = parseDate(day);
  const totalMonths = parsed.year * 12 + (parsed.month - 1) - months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const clampedDay = Math.min(parsed.day, maxDay);
  return addDays(formatDate(targetYear, targetMonth, clampedDay), 1);
}

export interface AverageResult {
  windowFrom: string;
  windowTo: string;
  averagingPeriod: AveragingPeriod;
  workdays: number;
  netSeconds: number;
  budgetSeconds: number;
  excessSeconds: number;
  exceeded: boolean;
  averageSecondsPerWorkday: number;
  absenceDaysExcluded: number;
}

export function arbzgAverage(timeline: PersonTimeline, endDay: string): AverageResult {
  const period = timeline.params(endDay).arbzgAveragingPeriod;
  const first = averagingStart(period, endDay);
  const span = daysBetween(first, endDay);
  let workdays = 0;
  let absenceDaysExcluded = 0;
  for (let offset = 0; offset <= span; offset++) {
    const day = addDays(first, offset);
    if (timeline.absentOn(day)) {
      absenceDaysExcluded++;
    } else if (isWorkday(day, timeline.holiday)) {
      workdays++;
    }
  }
  const netSeconds = windowNetSeconds(
    timeline.blocks.filter((b) => b.date >= first && b.date <= endDay && !timeline.absentOn(b.date)),
  );
  const budgetSeconds = workdays * EIGHT_HOURS;
  const excessSeconds = netSeconds - budgetSeconds;
  return {
    windowFrom: first,
    windowTo: endDay,
    averagingPeriod: period,
    workdays,
    netSeconds,
    budgetSeconds,
    excessSeconds,
    exceeded: netSeconds > budgetSeconds,
    averageSecondsPerWorkday: workdays > 0 ? Math.round(netSeconds / workdays) : netSeconds,
    absenceDaysExcluded,
  };
}

/** A08 `arbzg-compensation` (§ 3 S. 2 ArbZG). */
export function compensation(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  const seenWeeks = new Set<string>();
  const [firstWeekMonday] = isoWeekBounds(window[0]);
  const days = [...new Set(timeline.blocksDated(firstWeekMonday, window[1]).map((b) => b.date))].sort();

  for (const day of days) {
    const [monday] = isoWeekBounds(day);
    if (seenWeeks.has(monday)) continue;
    const avg = arbzgAverage(timeline, day);
    if (!avg.exceeded) continue;
    seenWeeks.add(monday);
    if (!inWindow(window, day)) continue;
    hits.push(
      windowHit(
        "arbzg-compensation",
        day,
        day,
        timeline.blocksDated(avg.windowFrom, day),
        timeline,
        {
          window_from: avg.windowFrom,
          window_to: day,
          averaging_period: avg.averagingPeriod,
          workdays: avg.workdays,
          net_seconds: avg.netSeconds,
          budget_seconds: avg.budgetSeconds,
          excess_seconds: avg.excessSeconds,
          weeks_without_data: timeline.unknownWeeks(avg.windowFrom, day),
          absence_days_excluded: avg.absenceDaysExcluded,
        },
        `Vom ${dayMonth(avg.windowFrom)} bis ${dayMonth(day)} sind im Schnitt ${hoursDecimal(avg.averageSecondsPerWorkday)} pro Werktag geplant – erlaubt sind höchstens 8 h im Durchschnitt über ${periodLabel(avg.averagingPeriod)} (§ 3 ArbZG).`,
      ),
    );
  }
  return hits;
}

/** A09 `arbzg-sunday-holiday` (§§ 9, 10, 13 ArbZG). */
export function sundayHoliday(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const touching = touchedDaysMap(timeline, window);
  const hits: Finding[] = [];

  for (const [day, blocks] of [...touching.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const holidayName = timeline.holiday(day);
    if (!(isSunday(day) || holidayName !== null)) continue;
    if (timeline.params(day).sundayHolidayWork !== "warn") continue;

    let maxEnd = blocks[0]!.end;
    let maxEndEpoch = blocks[0]!.endEpochSec;
    for (const b of blocks) {
      if (b.endEpochSec > maxEndEpoch) {
        maxEndEpoch = b.endEpochSec;
        maxEnd = b.end;
      }
    }
    const dayLabel = holidayName ? `Feiertag „${holidayName}“` : "Sonntag";
    hits.push(
      buildFinding({
        code: "arbzg-sunday-holiday",
        date: day,
        personId: timeline.personId,
        shiftIds: blocks.map((b) => b.shiftId),
        subjectShiftId: blocks[0]!.shiftId,
        intrinsic: blocks.length === 1,
        context: {
          day_kind: holidayName ? "holiday" : "sunday",
          holiday_name: holidayName,
          duty_start: blocks[0]!.start,
          duty_end: maxEnd,
          intrinsic: blocks.length === 1,
        },
        details: `Arbeit am ${dayLabel}, ${dayMonth(day)} Sonn- und Feiertage sind arbeitsfrei, außer für den Betrieb gilt eine Ausnahme oder Bewilligung (§§ 9, 10, 13 ArbZG).`,
      }),
    );
  }
  return hits;
}

export interface SubstituteDayEntry {
  day: string;
  holiday: string | null;
  blocks: readonly InternalBlock[];
  windowFrom: string;
  windowTo: string;
  free: string | null;
  known: string | null;
}

export function substituteRestDays(timeline: PersonTimeline): SubstituteDayEntry[] {
  if (!isGermany(timeline) || timeline.blocks.length === 0 || !timeline.timelineSpan) return [];
  const touching = touchedDaysMap(timeline, timeline.timelineSpan);

  const used = new Set<string>();
  const found: SubstituteDayEntry[] = [];

  for (const day of [...touching.keys()].sort()) {
    const holiday = timeline.holiday(day);
    if (!(isSunday(day) || holiday !== null)) continue;
    const reach = isSunday(day) ? SUNDAY_REACH_DAYS : HOLIDAY_REACH_DAYS;
    const first = addDays(day, -reach);
    const last = addDays(day, reach);

    const isFreeCandidate = (probe: string): boolean =>
      !used.has(probe) &&
      !touching.has(probe) &&
      timeline.isDayKnown(probe) &&
      isWorkday(probe, timeline.holiday) &&
      !timeline.absentOn(probe);

    let taken: string | null = null;
    for (let cur = first; cur < day; cur = addDays(cur, 1)) {
      if (isFreeCandidate(cur)) {
        taken = cur;
        break;
      }
    }

    let known: string | null = null;
    if (taken === null) {
      known = timeline.knownUntil(day);
      const forwardEnd = last < known ? last : known;
      for (let cur = addDays(day, 1); cur <= forwardEnd; cur = addDays(cur, 1)) {
        if (isFreeCandidate(cur)) {
          taken = cur;
          break;
        }
      }
    }

    if (taken !== null) {
      used.add(taken);
    }

    found.push({
      day,
      holiday,
      blocks: touching.get(day) ?? [],
      windowFrom: first,
      windowTo: last,
      free: taken,
      known,
    });
  }

  return found;
}

/** A10 `arbzg-substitute-rest-day` & A11 `arbzg-substitute-rest-day-open` (§ 11 Abs. 3 ArbZG). */
export function substituteRestDayFindings(
  timeline: PersonTimeline,
  window: readonly [string, string],
  targetCode: "arbzg-substitute-rest-day" | "arbzg-substitute-rest-day-open",
): Finding[] {
  const hits: Finding[] = [];
  for (const item of substituteRestDays(timeline)) {
    if (item.free !== null || !inWindow(window, item.day)) continue;
    const known = item.known ?? timeline.knownUntil(item.day);
    const isOpen = item.windowTo > known;
    if (isOpen !== (targetCode === "arbzg-substitute-rest-day-open")) continue;

    const context: Record<string, string | number | boolean | null> = {
      work_date: item.day,
      day_kind: item.holiday ? "holiday" : "sunday",
      window_from: item.windowFrom,
      window_to: item.windowTo,
      weeks_without_data: timeline.unknownWeeks(item.windowFrom, item.day),
    };
    if (isOpen) {
      context.known_until = known;
    }

    const dayLabel = item.holiday ? `Feiertag „${item.holiday}“` : "Sonntag";
    const details = isOpen
      ? `Für die Arbeit am ${dayLabel}, ${dayMonth(item.day)}, ist bis ${dayMonth(item.windowTo)} noch ein freier Werktag als Ersatzruhetag einzuplanen (§ 11 Abs. 3 ArbZG).`
      : `Für die Arbeit am ${dayLabel}, ${dayMonth(item.day)}, gibt es zwischen ${dayMonth(item.windowFrom)} und ${dayMonth(item.windowTo)} keinen freien Werktag als Ersatzruhetag (§ 11 Abs. 3 ArbZG).`;

    hits.push(
      buildFinding({
        code: targetCode,
        date: item.day,
        personId: timeline.personId,
        shiftIds: item.blocks.map((b) => b.shiftId),
        subjectShiftId: item.blocks[0]?.shiftId ?? null,
        context,
        details,
      }),
    );
  }
  return hits;
}

/** A12 `arbzg-free-sundays` (§ 11 Abs. 1 ArbZG). */
export function freeSundays(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline) || timeline.blocks.length === 0 || !timeline.timelineSpan) return [];
  const touching = touchedDaysMap(timeline, timeline.timelineSpan);

  const years = [
    ...new Set(
      [...touching.keys()].filter((day) => inWindow(window, day)).map((day) => parseDate(day).year),
    ),
  ].sort((a, b) => a - b);

  const hits: Finding[] = [];
  for (const year of years) {
    const totalSundays = sundaysInYear(year);
    const allowed = totalSundays - MINIMUM_FREE_SUNDAYS;
    const worked = [...touching.keys()]
      .filter((day) => parseDate(day).year === year && isSunday(day))
      .sort();

    for (let i = allowed; i < worked.length; i++) {
      const day = worked[i]!;
      if (!inWindow(window, day)) continue;
      const blocks = touching.get(day) ?? [];
      const count = i + 1;
      hits.push(
        buildFinding({
          code: "arbzg-free-sundays",
          date: day,
          personId: timeline.personId,
          shiftIds: blocks.map((b) => b.shiftId),
          subjectShiftId: blocks.length > 0 ? lastStarting(blocks).shiftId : null,
          windowId: String(year),
          context: {
            year,
            worked_sundays: count,
            sundays_in_year: totalSundays,
            minimum_free: MINIMUM_FREE_SUNDAYS,
            weeks_without_data: timeline.unknownWeeks(formatDate(year, 1, 1), day),
          },
          details: `${count}. Sonntag mit Arbeit im Jahr ${year} – mindestens 15 Sonntage im Jahr müssen frei bleiben (§ 11 Abs. 1 ArbZG).`,
        }),
      );
    }
  }
  return hits;
}

/** A13 `arbzg-night-long` (§ 6 Abs. 2 ArbZG). */
export function nightLong(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const hits: Finding[] = [];
  for (const duty of timeline.dutiesDated(window[0], window[1])) {
    const np = timeline.params(duty.date).nightPeriod;
    const ns = nightSeconds(duty, np);
    if (ns <= NIGHT_WORK_THRESHOLD_SECONDS || duty.netSeconds <= EIGHT_HOURS) continue;
    const intrinsic = duty.blocks.length === 1;
    hits.push(
      dutyHit(
        "arbzg-night-long",
        duty,
        timeline,
        dutyContext(duty, { night_seconds: ns, night_period: np, intrinsic }),
        `Nachtdienst am ${dayShort(duty.date)} (${clock(duty.start)}–${clock(duty.end)}): ${hoursDecimal(duty.netSeconds)} Arbeitszeit. Für Nachtarbeitnehmer sind mehr als 8 h nur zulässig, wenn innerhalb eines Kalendermonats oder von 4 Wochen ausgeglichen wird (§ 6 Abs. 2 ArbZG).`,
        intrinsic,
      ),
    );
  }
  return hits;
}

/** A14 `arbzg-consecutive-nights` (§ 6 Abs. 1 ArbZG). */
export function consecutiveNights(timeline: PersonTimeline, window: readonly [string, string]): Finding[] {
  if (!isGermany(timeline)) return [];
  const memo = new Map<string, InternalBlock[]>();
  const nightBlocks = (day: string): InternalBlock[] => {
    let cached = memo.get(day);
    if (!cached) {
      cached = timeline
        .dutiesDated(day, day)
        .filter((d) => isNightDuty(timeline, d))
        .flatMap((d) => d.blocks);
      memo.set(day, cached);
    }
    return cached;
  };

  const hits: Finding[] = [];
  const windowDays = [...new Set(timeline.blocksDated(window[0], window[1]).map((b) => b.date))].sort();
  for (const fourth of windowDays) {
    const first = addDays(fourth, -CONSECUTIVE_NIGHTS_LIMIT);
    if (nightBlocks(addDays(first, -1)).length > 0) continue;
    let allNight = true;
    for (let offset = 0; offset <= CONSECUTIVE_NIGHTS_LIMIT; offset++) {
      if (nightBlocks(addDays(first, offset)).length === 0) {
        allNight = false;
        break;
      }
    }
    if (!allNight) continue;

    const run: string[] = [];
    for (let offset = 0; offset <= CONSECUTIVE_NIGHTS_LIMIT; offset++) {
      run.push(addDays(first, offset));
    }
    while (nightBlocks(addDays(run[run.length - 1]!, 1)).length > 0) {
      run.push(addDays(run[run.length - 1]!, 1));
    }
    const blocks = run
      .flatMap((d) => nightBlocks(d))
      .sort((a, b) =>
        a.startEpochSec !== b.startEpochSec ? a.startEpochSec - b.startEpochSec : a.shiftId.localeCompare(b.shiftId),
      );
    hits.push(
      windowHit(
        "arbzg-consecutive-nights",
        fourth,
        first,
        blocks,
        timeline,
        { first_date: first, count: run.length },
        `${run.length} Nachtdienste in Folge ab ${dayShort(first)} – arbeitswissenschaftlich werden höchstens 3 empfohlen (§ 6 Abs. 1 ArbZG).`,
      ),
    );
  }
  return hits;
}

export function evaluateArbzgRules(
  timeline: PersonTimeline,
  window: readonly [string, string],
  options: { checkUninterruptedSixHours?: boolean } = {},
): Finding[] {
  return [
    ...overlappingBlocks(timeline, window),
    ...zeroDurationBlocks(timeline, window),
    ...dailyRegular(timeline, window),
    ...dailyMax(timeline, window),
    ...breakTooShort(timeline, window, options),
    ...restPeriod(timeline, window),
    ...reducedRestFindings(timeline, window, "arbzg-rest-reduced-uncompensated"),
    ...reducedRestFindings(timeline, window, "arbzg-rest-reduced-open"),
    ...weekly(timeline, window),
    ...compensation(timeline, window),
    ...sundayHoliday(timeline, window),
    ...substituteRestDayFindings(timeline, window, "arbzg-substitute-rest-day"),
    ...substituteRestDayFindings(timeline, window, "arbzg-substitute-rest-day-open"),
    ...freeSundays(timeline, window),
    ...nightLong(timeline, window),
    ...consecutiveNights(timeline, window),
  ];
}
