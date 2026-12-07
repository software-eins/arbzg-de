/**
 * Shared helpers for ArbZG, JArbSchG, MuSchG, contract, and conflict rule families.
 */

import {
  addDays,
  isoWeekBounds,
  monthBounds,
  naiveCombine,
  namesJoined,
} from "../calendar.ts";
import type { InternalBlock, InternalDuty, PersonTimeline } from "../model.ts";
import type { Finding } from "../types.ts";
import { getRuleDefinition, renderRuleTitle } from "./registry.ts";

export function inWindow(window: readonly [string, string], day: string): boolean {
  return window[0] <= day && day <= window[1];
}

export function isGermany(timeline: PersonTimeline): boolean {
  return timeline.country === "DE";
}

export function lastStarting(blocks: readonly InternalBlock[]): InternalBlock {
  let best = blocks[0]!;
  for (let i = 1; i < blocks.length; i++) {
    const candidate = blocks[i]!;
    if (
      candidate.startEpochSec > best.startEpochSec ||
      (candidate.startEpochSec === best.startEpochSec && candidate.shiftId > best.shiftId)
    ) {
      best = candidate;
    }
  }
  return best;
}

export function shiftNames(blocks: readonly InternalBlock[]): string {
  return namesJoined(blocks.map((b) => b.name));
}

export function* isoWeeks(window: readonly [string, string]): Generator<string> {
  let [monday] = isoWeekBounds(window[0]);
  while (monday <= window[1]) {
    yield monday;
    monday = addDays(monday, 7);
  }
}

export function* monthsInWindow(window: readonly [string, string]): Generator<string> {
  let [first] = monthBounds(window[0]);
  while (first <= window[1]) {
    yield first;
    const [, last] = monthBounds(first);
    first = addDays(last, 1);
  }
}

/**
 * Returns `{ day: [blocks] }` for every calendar day in `window` touched by a non-zero block
 * (half-open `[D 00:00, D+1 00:00)`), starting strictly at each block's actual local start date
 * so night shifts with custom `date` never miss a touched holiday or mark untouched prior days.
 */
export function touchedDaysMap(
  timeline: PersonTimeline,
  window: readonly [string, string],
): Map<string, InternalBlock[]> {
  const days = new Map<string, InternalBlock[]>();
  const winStartEpoch = naiveCombine(window[0], 0, 0).epochSec;
  const winEndEpoch = naiveCombine(addDays(window[1], 1), 0, 0).epochSec;

  for (const item of timeline.blocks) {
    if (item.isZeroDuration) continue;
    if (item.endEpochSec <= winStartEpoch || item.startEpochSec >= winEndEpoch) continue;
    let day = item.start.slice(0, 10);
    if (day < window[0]) {
      day = window[0];
    }
    while (day <= window[1] && naiveCombine(day, 0, 0).epochSec < item.endEpochSec) {
      const nextMidnight = naiveCombine(addDays(day, 1), 0, 0).epochSec;
      if (item.startEpochSec < nextMidnight) {
        const list = days.get(day);
        if (list) list.push(item);
        else days.set(day, [item]);
      }
      day = addDays(day, 1);
    }
  }

  for (const list of days.values()) {
    list.sort((a, b) =>
      a.startEpochSec !== b.startEpochSec
        ? a.startEpochSec - b.startEpochSec
        : a.shiftId.localeCompare(b.shiftId),
    );
  }
  return days;
}

export function buildFinding(params: {
  code: string;
  date: string | null;
  personId: string;
  shiftIds: readonly string[];
  subjectShiftId: string | null;
  windowId?: string | null;
  intrinsic?: boolean;
  context: Record<string, string | number | boolean | null>;
  details: string;
}): Finding {
  const def = getRuleDefinition(params.code);
  return {
    ref: def.ref,
    code: def.code,
    title: renderRuleTitle(def.code, params.context),
    norm: def.norm,
    family: def.family,
    group: def.group,
    severity: def.severity,
    date: params.date,
    personId: params.personId,
    shiftIds: [...new Set(params.shiftIds)],
    subjectShiftId: params.subjectShiftId,
    windowId: params.windowId ?? null,
    intrinsic: params.intrinsic ?? false,
    context: params.context,
    details: params.details,
  };
}

export function dutyHit(
  code: string,
  duty: InternalDuty,
  timeline: PersonTimeline,
  context: Record<string, string | number | boolean | null>,
  details: string,
  intrinsic = false,
): Finding {
  return buildFinding({
    code,
    date: duty.date,
    personId: timeline.personId,
    shiftIds: duty.shiftIds,
    subjectShiftId: lastStarting(duty.blocks).shiftId,
    intrinsic,
    context,
    details,
  });
}

export function windowHit(
  code: string,
  day: string,
  windowId: string,
  blocks: readonly InternalBlock[],
  timeline: PersonTimeline,
  context: Record<string, string | number | boolean | null>,
  details: string,
): Finding {
  const dayBlocks = blocks.filter((b) => b.date === day);
  return buildFinding({
    code,
    date: day,
    personId: timeline.personId,
    shiftIds: blocks.map((b) => b.shiftId),
    subjectShiftId:
      dayBlocks.length > 0 ? lastStarting(dayBlocks).shiftId : blocks[blocks.length - 1]?.shiftId ?? null,
    windowId,
    context,
    details,
  });
}
