/**
 * MuSchG rules M01–M06 (§§ 4, 5, 6, 28 MuSchG).
 * Aligned with zeitstrom's MuSchG review logic, hardened for § 6 Abs. 1 S. 2 Nr. 3 MuSchG
 * (35 h continuous rest around substitute day, absence & unknown-day exclusion, and no
 * double-counting of a single substitute day).
 */

import {
  addDays,
  clock,
  dayMonth,
  dayShort,
  daysBetween,
  elapsedSeconds,
  epochToBerlinDate,
  hoursDecimal,
  isSunday,
  isWorkday,
  isoWeekBounds,
  monthBounds,
  monthId,
  monthName,
  naiveCombine,
} from "../calendar.ts";
import {
  ageOn,
  exceedance,
  isWithinRange,
  maternityOn,
  windowNetSeconds,
} from "../model.ts";
import type { InternalBlock, InternalDuty, PersonTimeline } from "../model.ts";
import type { Finding, ProtectionInput } from "../types.ts";
import {
  buildFinding,
  inWindow,
  isGermany,
  monthsInWindow,
  touchedDaysMap,
  windowHit,
} from "./helpers.ts";

const DAILY_SECONDS = 30_600; // 8.5 h
const DAILY_MINOR_SECONDS = 8 * 3600;
const DOUBLE_WEEK_SECONDS = 90 * 3600;
const DOUBLE_WEEK_MINOR_SECONDS = 80 * 3600;
const DOUBLE_WEEK_DAYS = 14;
const REST_SECONDS = 11 * 3600;
const NIGHT_FROM = 20;
const CONSENT_NIGHT_FROM = 22;
const NIGHT_UNTIL = 6;
const SUBSTITUTE_CONTINUOUS_REST_SECONDS = 35 * 3600; // 24 h free workday + 11 h uninterrupted rest (§ 6 Abs. 1 Nr. 3 MuSchG)

function hasMaternity(timeline: PersonTimeline): boolean {
  return timeline.protections.some((p) => p.kind === "maternity");
}

function protectionOn(timeline: PersonTimeline, day: string): ProtectionInput | null {
  if (!isGermany(timeline)) return null;
  return timeline.protections.find((p) => maternityOn(p, day)) ?? null;
}

function minorOn(timeline: PersonTimeline, day: string): boolean {
  return timeline.protections.some((p) => Boolean(p.birthDate) && ageOn(p.birthDate!, day) < 18);
}

function blockTouchedDays(block: InternalBlock): string[] {
  if (block.isZeroDuration) return [];
  const first = block.start.slice(0, 10);
  const last = epochToBerlinDate(block.endEpochSec - 1);
  const days: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) {
    days.push(d);
  }
  return days;
}

function dutyProtectedDays(timeline: PersonTimeline, duty: InternalDuty): string[] {
  const days = new Set<string>();
  if (protectionOn(timeline, duty.date) !== null) days.add(duty.date);
  for (const b of duty.blocks) {
    for (const d of blockTouchedDays(b)) {
      if (protectionOn(timeline, d) !== null) days.add(d);
    }
  }
  return [...days].sort();
}

/**
 * Check whether `block` works during forbidden night hours on a specific calendar day `day`
 * (either 00:00–06:00 or nightFrom:00–24:00 of `day`), ensuring cross-midnight shifts where
 * maternity protection begins at 00:00 are never missed (§ 5 MuSchG).
 */
function inProtectedNightOnDay(block: InternalBlock, day: string, nightFrom: number): boolean {
  const dayStart = naiveCombine(day, 0, 0).epochSec;
  const morningEnd = naiveCombine(day, NIGHT_UNTIL, 0).epochSec;
  const eveningStart = naiveCombine(day, nightFrom, 0).epochSec;
  const nextDayStart = naiveCombine(addDays(day, 1), 0, 0).epochSec;

  const overlapsMorning = Math.max(dayStart, block.startEpochSec) < Math.min(morningEnd, block.endEpochSec);
  const overlapsEvening = Math.max(eveningStart, block.startEpochSec) < Math.min(nextDayStart, block.endEpochSec);
  return overlapsMorning || overlapsEvening;
}

/**
 * § 6 Abs. 1 S. 2 Nr. 3 MuSchG: a substitute rest day (Werktag Mo–Sa, no holiday, no work,
 * no absence, proven known day, not already consumed by another Sunday/holiday) connected directly
 * to an uninterrupted 11 h night rest (11 h Nachtruhezeit + 24 h Ersatzruhetag = >= 35 h continuous
 * rest between last block before and first block after the free day).
 * When no block precedes or follows the candidate day, an adjacent unknown day is bounded conservatively
 * at 00:00 / 24:00 of the candidate day so unproven 35 h rests are never fabricated.
 */
function muschgSubstituteRestDay(
  timeline: PersonTimeline,
  day: string,
  used: ReadonlySet<string>,
): string | null {
  const [monday, sunday] = isoWeekBounds(day);
  const days = touchedDaysMap(timeline, [monday, sunday]);
  for (let offset = 0; offset < 6; offset++) {
    const candidate = addDays(monday, offset);
    if (
      used.has(candidate) ||
      days.has(candidate) ||
      timeline.absentOn(candidate) ||
      !timeline.isDayKnown(candidate) ||
      !isWorkday(candidate, timeline.holiday)
    ) {
      continue;
    }
    const midnightEpoch = naiveCombine(candidate, 0, 0).epochSec;
    const nextMidnightEpoch = naiveCombine(addDays(candidate, 1), 0, 0).epochSec;
    const prevDay = addDays(candidate, -1);
    const nextDay = addDays(candidate, 1);
    const prevDayMidnightEpoch = naiveCombine(prevDay, 0, 0).epochSec;
    const nextNextMidnightEpoch = naiveCombine(addDays(candidate, 2), 0, 0).epochSec;

    const prevDayKnown = timeline.assumeOpenBoundaries || timeline.isDayKnown(prevDay);
    const nextDayKnown = timeline.assumeOpenBoundaries || timeline.isDayKnown(nextDay);

    // Never allow an older/future block across an UNKNOWN day to fabricate continuous rest:
    // if the adjacent day is unknown, clamp the proven rest boundary to 00:00 / 24:00 of `candidate`.
    let prevEnd: number | null;
    if (!prevDayKnown) {
      prevEnd = midnightEpoch;
    } else {
      const endsOnPrevDay = timeline.blocks
        .filter((b) => b.endEpochSec <= midnightEpoch && b.endEpochSec > prevDayMidnightEpoch)
        .map((b) => b.endEpochSec);
      prevEnd = endsOnPrevDay.length > 0 ? Math.max(...endsOnPrevDay) : null;
    }

    let nextStart: number | null;
    if (!nextDayKnown) {
      nextStart = nextMidnightEpoch;
    } else {
      const startsOnNextDay = timeline.blocks
        .filter((b) => b.startEpochSec >= nextMidnightEpoch && b.startEpochSec < nextNextMidnightEpoch)
        .map((b) => b.startEpochSec);
      nextStart = startsOnNextDay.length > 0 ? Math.min(...startsOnNextDay) : null;
    }

    if (prevEnd === null || nextStart === null) {
      return candidate;
    }
    if (elapsedSeconds(prevEnd, nextStart) >= SUBSTITUTE_CONTINUOUS_REST_SECONDS) {
      return candidate;
    }
  }
  return null;
}

export function evaluateMuSchGRules(
  timeline: PersonTimeline,
  window: readonly [string, string],
): Finding[] {
  if (!hasMaternity(timeline) || !isGermany(timeline)) return [];
  const hits: Finding[] = [];
  // Include duties starting 1 day before window[0] so cross-midnight shifts entering maternity protection at 00:00 are evaluated
  const candidateDuties = timeline.dutiesDated(addDays(window[0], -1), window[1]);
  const protectedDuties = candidateDuties
    .map((duty) => ({ duty, protDays: dutyProtectedDays(timeline, duty) }))
    .filter((entry) => entry.protDays.length > 0);

  // M01 `muschg-daily`
  for (const { duty, protDays } of protectedDuties) {
    const reportDay =
      inWindow(window, duty.date) && protDays.includes(duty.date)
        ? duty.date
        : protDays.find((d) => inWindow(window, d));
    if (!reportDay) continue;
    const limit = minorOn(timeline, reportDay) ? DAILY_MINOR_SECONDS : DAILY_SECONDS;
    if (duty.netSeconds <= limit) continue;
    hits.push(
      buildFinding({
        code: "muschg-daily",
        date: reportDay,
        personId: timeline.personId,
        shiftIds: duty.shiftIds,
        subjectShiftId: duty.blocks[0]?.shiftId ?? null,
        intrinsic: duty.blocks.length === 1,
        context: {
          duty_start: duty.start,
          duty_end: duty.end,
          net_seconds: duty.netSeconds,
          limit_seconds: limit,
        },
        details: `${timeline.name}: ${hoursDecimal(duty.netSeconds)} Arbeitszeit am ${dayShort(reportDay)} – höchstens ${hoursDecimal(limit)} täglich (§ 4 Abs. 1 MuSchG).`,
      }),
    );
  }

  // M02 `muschg-double-week`
  const blocksEnding = (day: string): InternalBlock[] => {
    const first = addDays(day, -(DOUBLE_WEEK_DAYS - 1));
    return timeline.blocksDated(first, day).filter((b) => protectionOn(timeline, b.date) !== null);
  };
  const doubleWeekLimit = (day: string): number =>
    minorOn(timeline, day) ? DOUBLE_WEEK_MINOR_SECONDS : DOUBLE_WEEK_SECONDS;

  const daysInWindow = [...new Set(timeline.blocksDated(window[0], window[1]).map((b) => b.date))].sort();
  let previousDayExceededInWindow = false;
  for (const day of daysInWindow) {
    if (!protectionOn(timeline, day)) {
      previousDayExceededInWindow = false;
      continue;
    }
    const blocks = blocksEnding(day);
    const net = windowNetSeconds(blocks);
    const limit = doubleWeekLimit(day);
    if (net <= limit) {
      previousDayExceededInWindow = false;
      continue;
    }
    const prevDay = addDays(day, -1);
    const prevExceeded =
      prevDay >= window[0] && windowNetSeconds(blocksEnding(prevDay)) > doubleWeekLimit(prevDay);
    if (prevExceeded || previousDayExceededInWindow) {
      previousDayExceededInWindow = true;
      continue;
    }
    previousDayExceededInWindow = true;
    const first = addDays(day, -(DOUBLE_WEEK_DAYS - 1));
    hits.push(
      windowHit(
        "muschg-double-week",
        day,
        day,
        blocks,
        timeline,
        { window_from: first, window_to: day, net_seconds: net, limit_seconds: limit },
        `${timeline.name}: ${hoursDecimal(net)} zwischen ${dayMonth(first)} und ${dayMonth(day)} – höchstens ${hoursDecimal(limit)} in der Doppelwoche (§ 4 Abs. 1 MuSchG).`,
      ),
    );
  }

  // M03 `muschg-rest`: always 11 h separation & 11 h minimum rest (§ 4 Abs. 2 MuSchG)
  let reach: { end: string; endEpoch: number; duty: InternalDuty } | null = null;
  for (const duty of timeline.dutiesDated(addDays(window[0], -3), window[1], REST_SECONDS)) {
    const protDays = dutyProtectedDays(timeline, duty);
    const reportDay =
      inWindow(window, duty.date) && protDays.includes(duty.date)
        ? duty.date
        : protDays.find((d) => inWindow(window, d));
    if (reach !== null && reportDay !== undefined) {
      const restSeconds = elapsedSeconds(reach.endEpoch, duty.startEpochSec);
      if (restSeconds >= 0 && restSeconds < REST_SECONDS) {
        hits.push(
          buildFinding({
            code: "muschg-rest",
            date: reportDay,
            personId: timeline.personId,
            shiftIds: [...reach.duty.shiftIds, ...duty.shiftIds],
            subjectShiftId: duty.blocks[0]!.shiftId,
            context: {
              previous_end: reach.end,
              next_start: duty.start,
              rest_seconds: restSeconds,
              required_seconds: REST_SECONDS,
            },
            details: `${timeline.name}: Ruhezeit ${hoursDecimal(restSeconds)} zwischen ${dayShort(reach.end.slice(0, 10))} ${clock(reach.end)} und ${dayShort(duty.start.slice(0, 10))} ${clock(duty.start)} – erforderlich 11 h (§ 4 Abs. 2 MuSchG).`,
          }),
        );
      }
    }
    let latestEnd = duty.blocks[0]!;
    for (const b of duty.blocks) {
      if (
        b.endEpochSec > latestEnd.endEpochSec ||
        (b.endEpochSec === latestEnd.endEpochSec && b.shiftId > latestEnd.shiftId)
      ) {
        latestEnd = b;
      }
    }
    if (reach === null || latestEnd.endEpochSec > reach.endEpoch) {
      reach = { end: latestEnd.end, endEpoch: latestEnd.endEpochSec, duty };
    }
  }

  // M04 `muschg-night` (§ 5 MuSchG): checks EVERY touched day of a cross-midnight shift and
  // reports the first infringing protected day that falls inside `window` (never drops a day-window
  // query just because an earlier day of the same cross-midnight shift also infringed).
  for (const { duty } of protectedDuties) {
    const dayHits: Array<{ day: string; block: InternalBlock; consent: boolean }> = [];
    for (const block of duty.blocks) {
      for (const day of blockTouchedDays(block)) {
        const prot = protectionOn(timeline, day);
        if (!prot) continue;
        const consent = isWithinRange(day, prot.consentNight20To22From, prot.consentNight20To22To);
        const nightFrom = consent ? CONSENT_NIGHT_FROM : NIGHT_FROM;
        if (inProtectedNightOnDay(block, day, nightFrom)) {
          dayHits.push({ day, block, consent });
        }
      }
    }
    const chosen = dayHits.find((h) => inWindow(window, h.day));
    if (!chosen) continue;
    const fromLabel = chosen.consent ? "22:00" : "20:00";
    hits.push(
      buildFinding({
        code: "muschg-night",
        date: chosen.day,
        personId: timeline.personId,
        shiftIds: duty.shiftIds,
        subjectShiftId: chosen.block.shiftId,
        intrinsic: duty.blocks.length === 1,
        context: { duty_start: duty.start, duty_end: duty.end, consent_night_20_22: chosen.consent },
        details: `${timeline.name}: Beschäftigung zwischen ${fromLabel} und 06:00 weicht von der gesetzlichen Nachtruhe ab; die ${chosen.block.name} am ${dayShort(chosen.day)} liegt ${clock(chosen.block.start)}–${clock(chosen.block.end)} (§ 5 MuSchG).`,
      }),
    );
  }

  // M05 `muschg-sunday-holiday`: evaluate across full ISO weeks covering `window` so substitute-day
  // consumption is window-invariant (e.g. Karfreitag + Ostersonntag in same week).
  const [m05WeekStart] = isoWeekBounds(window[0]);
  const [, m05WeekEnd] = isoWeekBounds(window[1]);
  const touched = touchedDaysMap(timeline, [m05WeekStart, m05WeekEnd]);
  const usedSubstitutes = new Set<string>();
  for (const [day, blocks] of [...touched.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const holidayName = timeline.holiday(day);
    const prot = protectionOn(timeline, day);
    if (!(isSunday(day) || holidayName !== null) || prot === null) continue;
    const consent = isWithinRange(day, prot.consentSundayHolidayFrom, prot.consentSundayHolidayTo);
    const exception = timeline.params(day).sundayHolidayWork === "exception";
    const substitute = consent && exception ? muschgSubstituteRestDay(timeline, day, usedSubstitutes) : null;
    if (consent && exception && substitute !== null) {
      usedSubstitutes.add(substitute);
      continue;
    }
    if (!inWindow(window, day)) continue;
    const dayLabel = holidayName ? `Feiertag „${holidayName}“` : "Sonntag";
    hits.push(
      buildFinding({
        code: "muschg-sunday-holiday",
        date: day,
        personId: timeline.personId,
        shiftIds: blocks.map((b) => b.shiftId),
        subjectShiftId: blocks[0]!.shiftId,
        context: {
          day_kind: holidayName ? "holiday" : "sunday",
          holiday_name: holidayName,
          consent,
          exception,
          substitute_rest_day: substitute,
          rest_model: "35h-continuous-11h-night-plus-24h-substitute",
        },
        details: `${timeline.name}: Beschäftigung am ${dayLabel}, ${dayMonth(day)}, ist nur mit ausdrücklicher Bereitschaft, einer Ausnahme für den Betrieb und einem Ersatzruhetag in derselben Woche zulässig (§ 6 MuSchG).`,
      }),
    );
  }

  // M06 `muschg-contract-average`
  for (const first of monthsInWindow(window)) {
    const [, last] = monthBounds(first);
    const span = daysBetween(first, last);
    const protectedDays = new Set<string>();
    for (let i = 0; i <= span; i++) {
      const d = addDays(first, i);
      if (protectionOn(timeline, d) !== null) protectedDays.add(d);
    }
    const weeklyHours = timeline.contractWeeklyHours(last);
    const blocks = timeline.blocksDated(first, last).filter((b) => protectedDays.has(b.date));
    if (blocks.length === 0 || !weeklyHours || weeklyHours <= 0) continue;
    const limit = (weeklyHours * 3600 * protectedDays.size) / 7;
    const { day, total } = exceedance(blocks, limit);
    if (!day || !inWindow(window, day)) continue;
    const month = monthId(first);
    hits.push(
      windowHit(
        "muschg-contract-average",
        day,
        month,
        blocks,
        timeline,
        {
          month,
          net_seconds: total,
          limit_seconds: Math.round(limit),
          contract_weekly_hours: Number(weeklyHours),
        },
        `${timeline.name}: ${hoursDecimal(total)} im ${monthName(first)} – mehr als die vertraglich vereinbarte Wochenarbeitszeit im Monatsdurchschnitt (${hoursDecimal(Math.round(limit))}) (§ 4 Abs. 1 S. 4 MuSchG).`,
      ),
    );
  }

  return hits;
}
