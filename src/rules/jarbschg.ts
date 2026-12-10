/**
 * JArbSchG rules J01–J10 (§§ 8, 11, 12, 13, 14, 15, 16, 17, 18 JArbSchG),
 * including strict statutory § 18 Abs. 1, 2 JArbSchG protection for 24.12./31.12. after 14:00.
 */

import {
  addDays,
  clock,
  dayMonth,
  dayShort,
  daysBetween,
  easterSunday,
  elapsedSeconds,
  hoursDecimal,
  isSaturday,
  isSunday,
  isWorkday,
  isoWeekBounds,
  isoWeekId,
  minutesSpaced,
  monthBounds,
  monthId,
  monthName,
  naiveCombine,
  parseDate,
  weekday,
} from "../calendar.ts";
import { ageOn, exceedance, youthOn } from "../model.ts";
import type { InternalDuty, PersonTimeline } from "../model.ts";
import type { Finding, ProtectionInput, RuleParams } from "../types.ts";
import {
  buildFinding,
  dutyHit,
  inWindow,
  isGermany,
  isoWeeks,
  lastStarting,
  monthsInWindow,
  touchedDaysMap,
  windowHit,
} from "./helpers.ts";

const SEPARATION_SECONDS = 12 * 3600;
const EIGHT_HOURS = 8 * 3600;
const EIGHT_AND_A_HALF_HOURS = 30_600;
const WEEKLY_LIMIT_SECONDS = 40 * 3600;
const REST_SECONDS = 12 * 3600;
const WORKING_DAYS_LIMIT = 5;
const FREE_SUNDAYS_MIN = 2;
const BASIC_EARLIEST = 6;
const BASIC_LATEST = 20;
const EVE_HOUR = 14;

function youthProtection(timeline: PersonTimeline): ProtectionInput | null {
  return timeline.protections.find((p) => p.kind === "youth" && Boolean(p.birthDate)) ?? null;
}

function applies(timeline: PersonTimeline, protection: ProtectionInput, day: string): boolean {
  return isGermany(timeline) && youthOn(protection, day);
}

function personLabel(timeline: PersonTimeline, protection: ProtectionInput, day: string): string {
  return `${timeline.name} (${ageOn(protection.birthDate!, day)} Jahre)`;
}

function youthDuties(
  timeline: PersonTimeline,
  protection: ProtectionInput,
  first: string,
  last: string,
): InternalDuty[] {
  return timeline
    .dutiesDated(first, last, SEPARATION_SECONDS)
    .filter((duty) => applies(timeline, protection, duty.date));
}

function allowedHours(params: RuleParams, age: number): readonly [number, number] {
  let latest = Number(params.youthLatestEnd);
  if (latest > BASIC_LATEST && age < 16) latest = BASIC_LATEST;
  let earliest = Number(params.youthEarliestStart);
  if (earliest === 4 && age < 17) earliest = 5;
  if (earliest === 5 && age < 16) earliest = BASIC_EARLIEST;
  return [earliest, latest];
}

export function evaluateJArbSchGRules(
  timeline: PersonTimeline,
  window: readonly [string, string],
): Finding[] {
  const protection = youthProtection(timeline);
  if (!protection || !isGermany(timeline)) return [];

  const hits: Finding[] = [];
  const [weekStart] = isoWeekBounds(window[0]);
  const [, weekEnd] = isoWeekBounds(window[1]);
  const weekDuties = youthDuties(timeline, protection, weekStart, weekEnd);

  // J01 `jarbschg-daily` (§ 8 Abs. 1, 2a JArbSchG)
  for (const duty of weekDuties) {
    if (!inWindow(window, duty.date) || duty.netSeconds <= EIGHT_HOURS) continue;
    const age = ageOn(protection.birthDate!, duty.date);
    let limit = EIGHT_HOURS;
    if (duty.netSeconds > EIGHT_AND_A_HALF_HOURS) {
      limit = EIGHT_AND_A_HALF_HOURS;
    } else {
      const dutyWeek = isoWeekId(duty.date);
      const hasShorterDuty = weekDuties.some(
        (other) =>
          other.date !== duty.date &&
          isoWeekId(other.date) === dutyWeek &&
          isWorkday(other.date, timeline.holiday) &&
          other.netSeconds < EIGHT_HOURS,
      );
      if (hasShorterDuty) continue;

      // Under § 8 Abs. 2a JArbSchG, a completely free workday (0 h) in a known complete week
      // (e.g. 4-day week Mon–Thu 8.5 h with Friday off, or Mon–Sat when youthSaturday="allowed")
      // balances up to 8.5 h only when fewer than 5 days were worked in that ISO week (§ 15 JArbSchG).
      const [monday] = isoWeekBounds(duty.date);
      if (timeline.knownWeeksSet !== null && timeline.knownWeeksSet.has(monday)) {
        const workedDates = new Set(weekDuties.filter((d) => isoWeekId(d.date) === dutyWeek).map((d) => d.date));
        const weekdaySpan = timeline.params(duty.date).youthSaturday === "allowed" ? 6 : 5;
        const hasFreeKnownWorkday =
          workedDates.size < WORKING_DAYS_LIMIT &&
          Array.from({ length: weekdaySpan }, (_, i) => addDays(monday, i)).some(
            (d) =>
              d !== duty.date &&
              !workedDates.has(d) &&
              isWorkday(d, timeline.holiday) &&
              !timeline.absentOn(d),
          );
        if (hasFreeKnownWorkday) continue;
      }
    }
    hits.push(
      dutyHit(
        "jarbschg-daily",
        duty,
        timeline,
        { net_seconds: duty.netSeconds, limit_seconds: limit, age },
        `${personLabel(timeline, protection, duty.date)}: ${hoursDecimal(duty.netSeconds)} Arbeitszeit am ${dayShort(duty.date)} – höchstens ${hoursDecimal(limit)} täglich (§ 8 JArbSchG).`,
      ),
    );
  }

  // J02 `jarbschg-weekly`
  for (const monday of isoWeeks(window)) {
    const heldDays = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((d) =>
      applies(timeline, protection, d),
    );
    const heldSet = new Set(heldDays);
    const blocks = timeline.blocksDated(monday, addDays(monday, 6)).filter((b) => heldSet.has(b.date));
    if (blocks.length === 0) continue;
    const worked = new Set(blocks.map((b) => b.date));
    let credit = 0;
    for (const day of heldDays) {
      if (weekday(day) < 6 && timeline.holiday(day) && !worked.has(day)) {
        credit += Math.round(timeline.referenceSeconds(day));
      }
    }
    const { day, total } = exceedance(blocks, WEEKLY_LIMIT_SECONDS - credit);
    if (!day || !inWindow(window, day)) continue;
    const week = isoWeekId(monday);
    const age = ageOn(protection.birthDate!, day);
    hits.push(
      windowHit(
        "jarbschg-weekly",
        day,
        week,
        blocks,
        timeline,
        {
          iso_week: week,
          net_seconds: total,
          holiday_credit_seconds: credit,
          limit_seconds: WEEKLY_LIMIT_SECONDS,
          age,
        },
        `${personLabel(timeline, protection, day)}: ${hoursDecimal(total + credit)} in KW ${Number(week.slice(-2))} – höchstens 40 h wöchentlich (§ 8 JArbSchG).`,
      ),
    );
  }

  const windowDuties = weekDuties.filter((d) => inWindow(window, d.date));

  // J03 `jarbschg-break`
  for (const duty of windowDuties) {
    const required = duty.netSeconds > 6 * 3600 ? 3600 : duty.netSeconds > 4.5 * 3600 ? 1800 : 0;
    if (duty.breakSeconds >= required) continue;
    const age = ageOn(protection.birthDate!, duty.date);
    hits.push(
      dutyHit(
        "jarbschg-break",
        duty,
        timeline,
        { net_seconds: duty.netSeconds, break_seconds: duty.breakSeconds, required_break_seconds: required, age },
        `${personLabel(timeline, protection, duty.date)}: ${minutesSpaced(duty.breakSeconds)} Pause bei ${hoursDecimal(duty.netSeconds)} Arbeitszeit am ${dayShort(duty.date)} – erforderlich ist ${minutesSpaced(required)} (§ 11 JArbSchG).`,
      ),
    );
  }

  // J04 `jarbschg-shift-length`
  for (const duty of windowDuties) {
    const limit = Number(timeline.params(duty.date).youthShiftLength) * 3600;
    if (duty.spanSeconds <= limit) continue;
    const age = ageOn(protection.birthDate!, duty.date);
    hits.push(
      dutyHit(
        "jarbschg-shift-length",
        duty,
        timeline,
        { span_seconds: duty.spanSeconds, limit_seconds: limit, age },
        `${personLabel(timeline, protection, duty.date)}: Schichtzeit ${hoursDecimal(duty.spanSeconds)} am ${dayShort(duty.date)} – höchstens ${hoursDecimal(limit)} einschließlich Pausen (§ 12 JArbSchG).`,
      ),
    );
  }

  // J05 `jarbschg-rest`
  const lookbackDuties = youthDuties(timeline, protection, addDays(window[0], -3), window[1]);
  let reach: { end: string; endEpoch: number; block: InternalDuty["blocks"][number]; duty: InternalDuty } | null = null;
  for (const duty of lookbackDuties) {
    if (reach !== null && inWindow(window, duty.date)) {
      const restSeconds = elapsedSeconds(reach.endEpoch, duty.startEpochSec);
      if (restSeconds >= 0 && restSeconds < REST_SECONDS) {
        const following = duty.blocks[0]!;
        const age = ageOn(protection.birthDate!, duty.date);
        hits.push(
          buildFinding({
            code: "jarbschg-rest",
            date: duty.date,
            personId: timeline.personId,
            shiftIds: [...reach.duty.shiftIds, ...duty.shiftIds],
            subjectShiftId: following.shiftId,
            context: {
              previous_end: reach.end,
              next_start: duty.start,
              rest_seconds: restSeconds,
              required_seconds: REST_SECONDS,
              age,
            },
            details: `${personLabel(timeline, protection, duty.date)}: Die ${reach.block.name} am ${dayShort(reach.block.date)} endet um ${clock(reach.end)}, die ${following.name} am ${dayShort(duty.date)} beginnt um ${clock(duty.start)} – ${hoursDecimal(restSeconds)} Freizeit statt mindestens 12 h (§ 13 JArbSchG).`,
          }),
        );
      }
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
      reach = { end: latestBlock.end, endEpoch: latestBlock.endEpochSec, block: latestBlock, duty };
    }
  }

  // J06 `jarbschg-night`
  for (const duty of windowDuties) {
    const age = ageOn(protection.birthDate!, duty.date);
    const [earliest, latest] = allowedHours(timeline.params(duty.date), age);
    const allowedFromEpoch = naiveCombine(duty.date, earliest, 0).epochSec;
    const allowedUntilEpoch = naiveCombine(duty.date, latest, 0).epochSec;
    const outside = duty.blocks.find(
      (b) => b.startEpochSec < allowedFromEpoch || b.endEpochSec > allowedUntilEpoch,
    );
    if (!outside) continue;
    const fromStr = `${String(earliest).padStart(2, "0")}:00`;
    const untilStr = `${String(latest).padStart(2, "0")}:00`;
    hits.push(
      dutyHit(
        "jarbschg-night",
        duty,
        timeline,
        {
          duty_start: duty.start,
          duty_end: duty.end,
          allowed_from: fromStr,
          allowed_until: untilStr,
          age,
        },
        `${personLabel(timeline, protection, duty.date)} darf nur zwischen ${fromStr} und ${untilStr} beschäftigt werden; die ${outside.name} am ${dayShort(duty.date)} liegt ${clock(outside.start)}–${clock(outside.end)} (§ 14 JArbSchG).`,
      ),
    );
  }

  // J07 `jarbschg-five-days`
  for (const monday of isoWeeks(window)) {
    const blocks = timeline
      .blocksDated(monday, addDays(monday, 6))
      .filter((b) => applies(timeline, protection, b.date));
    const days = [...new Set(blocks.map((b) => b.date))].sort();
    if (days.length <= WORKING_DAYS_LIMIT) continue;
    const sixthDay = days[WORKING_DAYS_LIMIT]!;
    if (!inWindow(window, sixthDay)) continue;
    const week = isoWeekId(monday);
    const age = ageOn(protection.birthDate!, sixthDay);
    hits.push(
      windowHit(
        "jarbschg-five-days",
        sixthDay,
        week,
        blocks,
        timeline,
        { iso_week: week, working_days: days.length, age },
        `${personLabel(timeline, protection, sixthDay)}: ${days.length} Arbeitstage in KW ${Number(week.slice(-2))} – höchstens 5 (§ 15 JArbSchG).`,
      ),
    );
  }

  // J08, J09 (day), J10
  const touched = touchedDaysMap(timeline, window);
  for (const [day, blocks] of [...touched.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!applies(timeline, protection, day)) continue;
    const age = ageOn(protection.birthDate!, day);
    const params = timeline.params(day);

    // J08 Saturday
    if (isSaturday(day) && params.youthSaturday === "forbidden") {
      hits.push(
        buildFinding({
          code: "jarbschg-saturday",
          date: day,
          personId: timeline.personId,
          shiftIds: blocks.map((b) => b.shiftId),
          subjectShiftId: blocks[0]!.shiftId,
          context: { day, age },
          details: `${personLabel(timeline, protection, day)}: Beschäftigung am Samstag ${dayMonth(day)} weicht von der gesetzlichen Samstagsruhe ab (§ 16 JArbSchG, sofern keine gesetzliche Ausnahme gilt).`,
        }),
      );
    }

    // J09 Sunday (day variant)
    if (isSunday(day) && params.youthSundayHoliday === "forbidden") {
      hits.push(
        buildFinding({
          code: "jarbschg-sunday",
          date: day,
          personId: timeline.personId,
          shiftIds: blocks.map((b) => b.shiftId),
          subjectShiftId: blocks[0]!.shiftId,
          context: { day, free_sundays_in_month: null, age },
          details: `${personLabel(timeline, protection, day)}: Beschäftigung am Sonntag ${dayMonth(day)} weicht von der gesetzlichen Sonntagsruhe ab (§ 17 JArbSchG, sofern keine gesetzliche Ausnahme gilt).`,
        }),
      );
    }

    // J10 Holiday (§ 18 Abs. 1, 2 JArbSchG):
    // 25.12., 01.01., Ostersonntag, 01.05. ALWAYS forbidden;
    // 24.12. and 31.12. after 14:00 ALWAYS forbidden (§ 18 Abs. 2 grants sector exceptions ONLY for legal holidays, not Dec 24/31!).
    const { year, month, day: dom } = parseDate(day);
    const alwaysName =
      month === 12 && dom === 25
        ? "Erster Weihnachtstag"
        : month === 1 && dom === 1
          ? "Neujahr"
          : month === 5 && dom === 1
            ? "Erster Mai"
            : day === easterSunday(year)
              ? "Ostersonntag"
              : null;
    const eveName =
      month === 12 && dom === 24 ? "Heiligabend" : month === 12 && dom === 31 ? "Silvester" : null;
    const holidayName = timeline.holiday(day);
    const forbidden = params.youthSundayHoliday === "forbidden";
    const after14Epoch = naiveCombine(day, EVE_HOUR, 0).epochSec;
    const lateBlocks = eveName ? blocks.filter((b) => b.endEpochSec > after14Epoch) : [];

    let foundBlocks: readonly InternalDuty["blocks"][number][] | null = null;
    let after14 = false;
    if (alwaysName) {
      foundBlocks = blocks;
    } else if (lateBlocks.length > 0) {
      foundBlocks = lateBlocks;
      after14 = true;
    } else if (forbidden && holidayName) {
      foundBlocks = blocks;
    }

    if (foundBlocks) {
      const label = holidayName ?? alwaysName ?? eveName ?? "";
      const details = after14
        ? `${personLabel(timeline, protection, day)}: Beschäftigung am ${label}, ${dayMonth(day)}, nach 14:00 Uhr weicht von der gesetzlichen Feiertagsruhe ab (§ 18 Abs. 1 JArbSchG).`
        : `${personLabel(timeline, protection, day)}: Beschäftigung am Feiertag „${label}“, ${dayMonth(day)}, weicht von der gesetzlichen Feiertagsruhe ab (§ 18 JArbSchG).`;
      hits.push(
        buildFinding({
          code: "jarbschg-holiday",
          date: day,
          personId: timeline.personId,
          shiftIds: foundBlocks.map((b) => b.shiftId),
          subjectShiftId: foundBlocks[0]!.shiftId,
          context: { day, holiday_name: label, after_14: after14, age },
          details,
        }),
      );
    }
  }

  // J09 Sunday (month variant under `allowed`): at least 2 Sundays per month MUST remain free.
  // Actually worked Sundays in the month are observed facts regardless of `knownWeeks`!
  for (const first of monthsInWindow(window)) {
    const [, last] = monthBounds(first);
    if (timeline.params(last).youthSundayHoliday !== "allowed") continue;
    const span = daysBetween(first, last);
    const sundays = Array.from({ length: span + 1 }, (_, i) => addDays(first, i)).filter(isSunday);
    const monthDays = touchedDaysMap(timeline, [first, last]);
    const worked = sundays.filter((d) => monthDays.has(d) && applies(timeline, protection, d));
    const free = sundays.length - worked.length;
    if (free >= FREE_SUNDAYS_MIN) continue;
    const targetDay = worked[sundays.length - FREE_SUNDAYS_MIN];
    if (!targetDay || !inWindow(window, targetDay)) continue;
    const month = monthId(first);
    const age = ageOn(protection.birthDate!, targetDay);
    const allShiftIds = [...new Set(worked.flatMap((s) => (monthDays.get(s) ?? []).map((b) => b.shiftId)))];
    hits.push(
      buildFinding({
        code: "jarbschg-sunday",
        date: targetDay,
        personId: timeline.personId,
        shiftIds: allShiftIds,
        subjectShiftId: lastStarting(monthDays.get(targetDay)!).shiftId,
        windowId: month,
        context: { day: targetDay, free_sundays_in_month: free, age },
        details: `${personLabel(timeline, protection, targetDay)}: Im ${monthName(first)} bleiben nur ${free} Sonntage frei – mindestens 2 (§ 17 JArbSchG).`,
      }),
    );
  }

  return hits;
}
