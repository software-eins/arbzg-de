/**
 * Contract band rules C01–C05 (optional employee/institution targets).
 */

import {
  addDays,
  dayShort,
  hoursDecimal,
  isoWeekId,
  monthBounds,
  monthId,
  monthName,
  naiveCombine,
} from "../calendar.ts";
import { exceedance, sliceBlocksToInterval } from "../model.ts";
import type { PersonTimeline } from "../model.ts";
import type { Finding } from "../types.ts";
import {
  dutyHit,
  inWindow,
  isoWeeks,
  monthsInWindow,
  shiftNames,
  windowHit,
} from "./helpers.ts";

function sec(hours: number): number {
  return Math.round(hours * 3600);
}

export function evaluateContractRules(
  timeline: PersonTimeline,
  window: readonly [string, string],
): Finding[] {
  const hits: Finding[] = [];

  // C01 `contract-weekly-max` (calendar-time week slicing for split/unsplit invariance)
  for (const monday of isoWeeks(window)) {
    const sunday = addDays(monday, 6);
    const maxWeekly = timeline.params(sunday).maxWeeklyHours;
    if (maxWeekly === null) continue;
    const weekStartEpoch = naiveCombine(monday, 0, 0).epochSec;
    const nextMondayEpoch = naiveCombine(addDays(monday, 7), 0, 0).epochSec;
    const blocks = sliceBlocksToInterval(timeline.blocks, weekStartEpoch, nextMondayEpoch);
    if (blocks.length === 0) continue;
    const limit = sec(maxWeekly);
    const { day, total } = exceedance(blocks, limit);
    if (!day || !inWindow(window, day)) continue;
    const week = isoWeekId(monday);
    hits.push(
      windowHit(
        "contract-weekly-max",
        day,
        week,
        blocks,
        timeline,
        { iso_week: week, net_seconds: total, limit_seconds: limit },
        `KW ${Number(week.slice(-2))}: ${hoursDecimal(total)} geplant – vereinbart sind höchstens ${hoursDecimal(limit)} pro Woche.`,
      ),
    );
  }

  // C02 `contract-shifts-per-week`
  for (const monday of isoWeeks(window)) {
    const sunday = addDays(monday, 6);
    const maxShifts = timeline.params(sunday).maxShiftsPerWeek;
    const blocks = timeline.blocksDated(monday, sunday);
    if (maxShifts === null || blocks.length <= Math.trunc(maxShifts)) continue;
    const limit = Math.trunc(maxShifts);
    const day = blocks[limit]!.date;
    if (!inWindow(window, day)) continue;
    const week = isoWeekId(monday);
    hits.push(
      windowHit(
        "contract-shifts-per-week",
        day,
        week,
        blocks,
        timeline,
        { iso_week: week, shift_count: blocks.length, limit },
        `KW ${Number(week.slice(-2))}: ${blocks.length} Schichten geplant – vereinbart sind höchstens ${limit}.`,
      ),
    );
  }

  // C03 / C04 `contract-monthly-max` / `contract-monthly-max-block`
  for (const first of monthsInWindow(window)) {
    const [, last] = monthBounds(first);
    const monthly = timeline.params(last).maxMonthlyHours;
    const blocks = timeline.blocksDated(first, last);
    if (!monthly || blocks.length === 0) continue;
    const [mode, hours] = monthly;
    const code = mode === "block" ? "contract-monthly-max-block" : "contract-monthly-max";
    const limit = sec(hours);
    const { day, total } = exceedance(blocks, limit);
    if (!day || !inWindow(window, day)) continue;
    const month = monthId(first);
    hits.push(
      windowHit(
        code,
        day,
        month,
        blocks,
        timeline,
        { month, net_seconds: total, limit_seconds: limit },
        `${monthName(first)}: ${hoursDecimal(total)} geplant – die Monatsgrenze liegt bei ${hoursDecimal(limit)}.`,
      ),
    );
  }

  // C05 `contract-min-duration`
  for (const duty of timeline.dutiesDated(window[0], window[1])) {
    const minHours = timeline.params(duty.date).minShiftDurationHours;
    if (minHours === null) continue;
    const minimum = sec(minHours);
    if (duty.netSeconds >= minimum) continue;
    const intrinsic = duty.blocks.length === 1;
    hits.push(
      dutyHit(
        "contract-min-duration",
        duty,
        timeline,
        { net_seconds: duty.netSeconds, minimum_seconds: minimum, intrinsic },
        `${shiftNames(duty.blocks)} am ${dayShort(duty.date)}: ${hoursDecimal(duty.netSeconds)} – kürzer als die Mindestschichtdauer von ${hoursDecimal(minimum)}.`,
        intrinsic,
      ),
    );
  }

  return hits;
}
