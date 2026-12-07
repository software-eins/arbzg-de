import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDays,
  arbzgAverage,
  averagingStart,
  buildTimeline,
  evaluateArbzg,
  isoWeekBounds,
  openRestReductions,
  substituteRestDays,
  type WorkBlockInput,
} from "../src/index.ts";

function shift(
  day: string,
  startH: number | readonly [number, number] | readonly [number, number, number],
  endH: number | readonly [number, number] | readonly [number, number, number],
  breakMinutes = 0,
  name = "Dienst",
  shiftId?: string,
): WorkBlockInput {
  const [sh, sm, ss] =
    typeof startH === "number" ? [startH, 0, 0] : [startH[0], startH[1], startH[2] ?? 0];
  const [eh, em, es] =
    typeof endH === "number" ? [endH, 0, 0] : [endH[0], endH[1], endH[2] ?? 0];
  const sTot = sh * 3600 + sm * 60 + ss;
  const eTot = eh * 3600 + em * 60 + es;
  const endDay = eTot <= sTot ? addDays(day, 1) : day;
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    start: `${day}T${p(sh)}:${p(sm)}:${p(ss)}`,
    end: `${endDay}T${p(eh)}:${p(em)}:${p(es)}`,
    breakMinutes,
    date: day,
    name,
    shiftId: shiftId ?? `${name}-${day.slice(5).replace("-", "")}-${p(sh)}${p(sm)}`,
  };
}

function mondaysBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let [m] = isoWeekBounds(first);
  while (m <= last) {
    out.push(m);
    m = addDays(m, 7);
  }
  return out;
}

const duty115 = (day: string) => shift(day, 8, [20, 30], 150, "Dienst", `d-${day.slice(5).replace("-", "")}`);
const reduced105 = (day: string) =>
  shift(day, 7, [20, 30], 210, "Frühschicht", `r-${day.slice(5).replace("-", "")}`);
const endingAt = (day: string, h: number, m = 0) =>
  shift(day, 8, [h, m], Math.max(60, (h - 8) * 60 + m - 600), "Kurzdienst", `k-${day.slice(5).replace("-", "")}`);

function buildRun(first: string, last: string, overrides: Record<string, WorkBlockInput | null> = {}): WorkBlockInput[] {
  const blocks: WorkBlockInput[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const key = d.slice(5).replace("-", "");
    if (key in overrides) {
      if (overrides[key]) blocks.push(overrides[key]!);
    } else {
      blocks.push(duty115(d));
    }
  }
  return blocks;
}

describe("02 · ArbZG A05–A14: Reduced Rest, Weekly, Averaging, Sundays, Substitute Days & Nights", () => {
  // -- A05 / A06 (§ 5 Abs. 2 ArbZG) --------------------------------------------------------------
  it("A05/A06 standalone safety: 2-shift snippet with 10.5h rest emits A06 (open), NOT phantom compensation!", () => {
    const res = evaluateArbzg({
      blocks: [shift("2026-04-01", 10, 20, 45), shift("2026-04-02", [6, 30], 16, 45)],
      params: { reducedRestPeriod: "enabled" },
    });
    assert.equal(res.findings.filter((f) => f.code === "arbzg-rest-reduced-open").length, 1);
  });

  it("A05: full known month+28d with zero 12h rests emits A05 even on the very first reduction!", () => {
    // Start on Monday 2026-03-30 (start of first known week) so no multi-day free rest exists before Apr 01!
    const blocks = buildRun("2026-03-30", "2026-05-15", {
      "0402": reduced105("2026-04-02"),
    });
    const res = evaluateArbzg({
      blocks,
      knownWeeks: mondaysBetween("2026-03-30", "2026-05-15"),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    const hit = res.findings.find((f) => f.code === "arbzg-rest-reduced-uncompensated");
    assert.ok(hit, "Expected arbzg-rest-reduced-uncompensated on 2026-04-02");
    assert.equal(hit.date, "2026-04-02");
    assert.equal(hit.norm, "§ 5 Abs. 2 ArbZG");
  });

  it("A05: proven 2-day free rest inside first known week before Apr 01 legitimately compensates Apr 02", () => {
    const blocks = buildRun("2026-04-01", "2026-05-15", {
      "0402": reduced105("2026-04-02"),
    });
    const res = evaluateArbzg({
      blocks,
      knownWeeks: mondaysBetween("2026-03-30", "2026-05-15"),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);
  });

  it("A05: 12:00:00 rest compensates, 11:59:00 does NOT", () => {
    const ok = evaluateArbzg({
      blocks: buildRun("2026-10-30", "2026-12-13", {
        "1110": reduced105("2026-11-10"),
        "1115": endingAt("2026-11-15", 20, 0),
      }),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(ok.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);

    const fail = evaluateArbzg({
      blocks: buildRun("2026-10-30", "2026-12-13", {
        "1110": reduced105("2026-11-10"),
        "1115": endingAt("2026-11-15", 20, 1),
      }),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(fail.findings.filter((f) => f.code === "arbzg-rest-reduced-uncompensated").length, 1);
  });

  it("A05: 28-day window into next month (17.11. -> 15.12. compensates, 16.12. does NOT)", () => {
    const ok = evaluateArbzg({
      blocks: buildRun("2026-10-30", "2026-12-20", {
        "1117": reduced105("2026-11-17"),
        "1214": endingAt("2026-12-14", 19),
      }),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(ok.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);

    const fail = evaluateArbzg({
      blocks: buildRun("2026-10-30", "2026-12-20", {
        "1117": reduced105("2026-11-17"),
        "1215": endingAt("2026-12-15", 19),
      }),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    const hit = fail.findings.find((f) => f.code === "arbzg-rest-reduced-uncompensated")!;
    assert.equal(hit.context.compensate_by, "2026-12-15");
  });

  it("A05: compensation earlier in the same calendar month qualifies (03.11. compensates 10.11.)", () => {
    const ok = evaluateArbzg({
      blocks: buildRun("2026-10-30", "2026-12-13", {
        "1110": reduced105("2026-11-10"),
        "1102": endingAt("2026-11-02", 19),
      }),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(ok.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);
  });

  it("A05: greedy chronological pairing takes earliest eligible compensation", () => {
    const ok = evaluateArbzg({
      blocks: buildRun("2026-10-30", "2027-01-10", {
        "1126": reduced105("2026-11-26"),
        "1208": reduced105("2026-12-08"),
        "1119": endingAt("2026-11-19", 19),
        "1202": endingAt("2026-12-02", 19),
      }),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(ok.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);
  });

  it("A05: restAfterLastDuty at 2026-05-31 12:00 completes 12h inside May (off-by-1s fix)", () => {
    const blocks = buildRun("2026-04-27", "2026-05-31", {
      "0501": reduced105("2026-05-01"),
      "0531": shift("2026-05-31", 8, 12, 0, "Kurzdienst", "k-0531"),
    });
    const res = evaluateArbzg({
      blocks,
      knownWeeks: mondaysBetween("2026-04-27", "2026-06-07"),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);
  });

  it("A05 + Spring DST: 20:30 -> 08:00 across 2026-03-29 (23h day) silently creates a 10.5h reduced rest!", () => {
    const blocks = buildRun("2026-02-23", "2026-03-31", {
      "0301": reduced105("2026-03-01"),
      "0331": shift("2026-03-31", 8, 12, 0, "Kurzdienst", "k-0331"),
    });
    // Both 03-01 (10.5h) AND 03-29 (10.5h due to DST spring-forward!) need 12h compensation;
    // only 03-31 trailing rest exists -> 03-29 stays open/uncompensated!
    const res = evaluateArbzg({
      blocks,
      knownWeeks: mondaysBetween("2026-02-23", "2026-04-05"),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    const dstRed = res.findings.find((f) => f.code.startsWith("arbzg-rest-reduced") && f.date === "2026-03-29");
    assert.ok(dstRed, "Expected spring DST 2026-03-29 reduced rest finding");
    assert.equal(dstRed.context.rest_seconds, 10.5 * 3600);
  });

  it("A05/A06: assumeOpenBoundaries=true matches zeitstrom shift-planner open rest before first duty", () => {
    const tl = buildTimeline({
      blocks: buildRun("2026-11-02", "2026-12-13", { "1110": reduced105("2026-11-10") }),
      assumeOpenBoundaries: true,
      params: { reducedRestPeriod: "enabled" },
    });
    assert.equal(openRestReductions(tl).length, 0);
  });

  it("A06: open hint transitions to clean once following known week adds 12h trailing rest", () => {
    const blocks = buildRun("2026-10-30", "2026-12-06", { "1110": reduced105("2026-11-10") });
    const open = evaluateArbzg({
      blocks,
      knownWeeks: mondaysBetween("2026-10-26", "2026-12-06"),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(open.findings.filter((f) => f.code === "arbzg-rest-reduced-open").length, 1);

    const closed = evaluateArbzg({
      blocks,
      knownWeeks: mondaysBetween("2026-10-26", "2026-12-13"),
      params: { reducedRestPeriod: "enabled", sundayHolidayWork: "exception" },
    });
    assert.equal(closed.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);
  });

  // -- A07 Weekly (§ 3 ArbZG) --------------------------------------------------------------------
  it("A07: exactly 48:00:00 in ISO week passes, 48:00:01 triggers A07 on exceedance day", () => {
    const sixDays = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"];
    const ok = evaluateArbzg({ blocks: sixDays.map((d) => shift(d, 6, [14, 30], 30)) });
    assert.equal(ok.findings.some((f) => f.code === "arbzg-weekly"), false);

    const fail = evaluateArbzg({
      blocks: [
        ...sixDays.slice(0, 5).map((d) => shift(d, 6, [14, 30], 30)),
        shift("2026-10-17", 6, [14, 30, 1], 30),
      ],
    });
    const hit = fail.findings.find((f) => f.code === "arbzg-weekly")!;
    assert.equal(hit.date, "2026-10-17");
    assert.equal(hit.windowId, "2026-W42");
    assert.equal(hit.context.net_seconds, 48 * 3600 + 1);
  });

  it("A07: ISO week 2026-W53 spanning 2026-12-28..2027-01-03 + New Year's Eve night shift", () => {
    const w53 = [
      shift("2026-12-28", 6, [16, 15], 30),
      shift("2026-12-29", 6, [16, 15], 30),
      shift("2026-12-30", 6, [16, 15], 30),
      shift("2026-12-31", 22, 6, 30, "Nacht", "silvester"),
      shift("2027-01-02", 6, [16, 15], 30),
      shift("2027-01-03", 6, 14, 30),
    ];
    const res = evaluateArbzg({ state: "DE-SN", blocks: w53 });
    const wHit = res.findings.find((f) => f.code === "arbzg-weekly")!;
    assert.equal(wHit.windowId, "2026-W53");
    assert.equal(wHit.title, "Mehr als 48 Stunden in KW 53");
    const nyHit = res.findings.find((f) => f.code === "arbzg-sunday-holiday" && f.date === "2027-01-01")!;
    assert.equal(nyHit.context.holiday_name, "Neujahr");
  });

  // -- A08 Averaging (§ 3 S. 2 ArbZG) ------------------------------------------------------------
  it("A08: averagingStart handles 24w, 6m, 12m, leap-year clamping (31.08. -> 01.03., 29.02.2024)", () => {
    assert.equal(averagingStart("24w", "2026-10-18"), "2026-05-04");
    assert.equal(averagingStart("6m", "2026-10-17"), "2026-04-18");
    assert.equal(averagingStart("6m", "2026-08-31"), "2026-03-01");
    assert.equal(averagingStart("6m", "2024-08-31"), "2024-03-01"); // Feb 29 clamped -> +1d = Mar 1
    assert.equal(averagingStart("12m", "2027-02-28"), "2026-03-01");
    assert.equal(averagingStart("12m", "2025-02-28"), "2024-02-29");
  });

  it("A08: 4 x 10h/week over 24 weeks stays within 8h/workday average (0 A08 hits)", () => {
    const blocks: WorkBlockInput[] = [];
    for (let w = 0; w < 24; w++) {
      const mon = addDays("2026-05-04", w * 7);
      for (let d = 0; d < 4; d++) blocks.push(shift(addDays(mon, d), 6, [16, 45], 45));
    }
    assert.equal(evaluateArbzg({ blocks }).findings.filter((f) => f.code === "arbzg-compensation").length, 0);
  });

  it("A08: 6 x 8h/week in Saxony exceeds budget because public holidays reduce workdays", () => {
    const blocks: WorkBlockInput[] = [];
    for (let w = 0; w < 24; w++) {
      const mon = addDays("2026-05-04", w * 7);
      for (let d = 0; d < 6; d++) blocks.push(shift(addDays(mon, d), 6, [14, 30], 30));
    }
    assert.equal(evaluateArbzg({ state: "DE", blocks }).findings.filter((f) => f.code === "arbzg-compensation").length > 0, true);
    const tlSn = buildTimeline({ state: "DE-SN", blocks });
    const avg = arbzgAverage(tlSn, "2026-10-14");
    assert.equal(avg.workdays, 140);
    assert.equal(avg.netSeconds, 141 * 28800);
    assert.equal(avg.exceeded, true);
  });

  it("A08: absences are neutral (neither hours nor workdays) and weeks_without_data reported", () => {
    const blocks: WorkBlockInput[] = [];
    for (let w = 0; w < 24; w++) {
      const mon = addDays("2026-05-04", w * 7);
      for (let d = 0; d < 6; d++) blocks.push(shift(addDays(mon, d), 6, [15, 30], 45));
    }
    const res = evaluateArbzg({
      blocks,
      window: { from: "2026-10-12", to: "2026-10-18" },
      absences: [{ from: "2026-10-05", to: "2026-10-10" }],
      knownWeeks: mondaysBetween("2026-06-01", "2026-10-18"),
    });
    const hit = res.findings.find((f) => f.code === "arbzg-compensation");
    assert.ok(hit);
    assert.ok(Number(hit.context.weeks_without_data) > 0);
    assert.equal(hit.context.absence_days_excluded, 6);
  });

  // -- A09 / A10 / A11 / A12 (§§ 9, 10, 11, 13 ArbZG) --------------------------------------------
  it("A09: Saturday shift ending at 00:00:00 does NOT touch Sunday; 00:00:01 DOES", () => {
    const ok = evaluateArbzg({ blocks: [shift("2026-10-17", 16, 0, 30)] });
    assert.equal(ok.findings.some((f) => f.code === "arbzg-sunday-holiday"), false);

    const hitRes = evaluateArbzg({ blocks: [shift("2026-10-17", 16, [0, 0, 1], 30)] });
    const hit = hitRes.findings.find((f) => f.code === "arbzg-sunday-holiday")!;
    assert.equal(hit.date, "2026-10-18");
    assert.equal(hit.context.day_kind, "sunday");
  });

  it("A09: night shift 03.10. 22:00–04.10. 06:00 with custom date=04.10. STILL flags 03.10. holiday AND 04.10. Sunday!", () => {
    const res = evaluateArbzg({
      state: "DE",
      blocks: [
        {
          start: "2026-10-03T22:00:00",
          end: "2026-10-04T06:00:00",
          breakMinutes: 30,
          date: "2026-10-04",
          name: "Nachtschicht",
        },
      ],
    });
    const hits = res.findings.filter((f) => f.code === "arbzg-sunday-holiday");
    assert.deepEqual(
      hits.map((h) => [h.date, h.context.day_kind]),
      [
        ["2026-10-03", "holiday"],
        ["2026-10-04", "sunday"],
      ],
    );
  });

  it("A09: holiday falling on a Sunday (Allerheiligen 2026-11-01 BY) reports day_kind='holiday' with holiday_name", () => {
    const res = evaluateArbzg({
      state: "DE-BY",
      blocks: [shift("2026-11-01", 8, 16, 30)],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-sunday-holiday")!;
    assert.equal(hit.context.day_kind, "holiday");
    assert.equal(hit.context.holiday_name, "Allerheiligen");
  });

  it("A09: sundayHolidayWork='exception' suppresses A09 but STILL checks A10/A11 substitute rest day", () => {
    const res = evaluateArbzg({
      blocks: [shift("2026-10-18", 8, 16, 30)],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-sunday-holiday"), false);
    assert.equal(res.findings.some((f) => f.code === "arbzg-substitute-rest-day-open"), true);
  });

  it("A10/A11: knownWeeks backward guard — unknown prior week KW41 CANNOT satisfy substitute rest day!", () => {
    const blocks: WorkBlockInput[] = [];
    for (let d = "2026-10-12"; d <= "2026-10-25"; d = addDays(d, 1)) {
      blocks.push(shift(d, 8, 16, 30));
    }
    const res = evaluateArbzg({
      blocks,
      knownWeeks: ["2026-10-12", "2026-10-19"],
      params: { sundayHolidayWork: "exception" },
    });
    // Sunday 2026-10-18 has window [2026-10-05, 2026-10-31], knownUntil=2026-10-25 -> MUST emit A11 open!
    assert.ok(res.findings.some((f) => f.code === "arbzg-substitute-rest-day-open" && f.date === "2026-10-18"));
  });

  it("A10: 27-day run around Sunday 18.10.: standalone flags 11.10. & 18.10.; assumeOpenBoundaries flags only 18.10.", () => {
    const days27: WorkBlockInput[] = [];
    for (let d = "2026-10-05"; d <= "2026-10-31"; d = addDays(d, 1)) {
      days27.push(shift(d, 8, 16, 30));
    }
    const standalone = evaluateArbzg({ blocks: days27, params: { sundayHolidayWork: "exception" } });
    assert.deepEqual(
      standalone.findings.filter((f) => f.code === "arbzg-substitute-rest-day").map((f) => f.date),
      ["2026-10-11", "2026-10-18"],
    );

    const planner = evaluateArbzg({
      blocks: days27,
      assumeOpenBoundaries: true,
      params: { sundayHolidayWork: "exception" },
    });
    assert.deepEqual(
      planner.findings.filter((f) => f.code === "arbzg-substitute-rest-day").map((f) => f.date),
      ["2026-10-18"],
    );
  });

  it("A10: free workday exactly at day - 13 or day + 13 satisfies Sunday; vacation on free day blocks it", () => {
    const buildMinusSkip = (skip: string) => {
      const arr: WorkBlockInput[] = [];
      for (let d = "2026-10-05"; d <= "2026-10-31"; d = addDays(d, 1)) {
        if (d !== skip) arr.push(shift(d, 8, 16, 30));
      }
      return arr;
    };
    const okBack = evaluateArbzg({
      blocks: buildMinusSkip("2026-10-05"),
      assumeOpenBoundaries: true,
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(okBack.findings.some((f) => f.code === "arbzg-substitute-rest-day" && f.date === "2026-10-18"), false);

    const okFwd = evaluateArbzg({
      blocks: buildMinusSkip("2026-10-31"),
      assumeOpenBoundaries: true,
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(okFwd.findings.some((f) => f.code === "arbzg-substitute-rest-day" && f.date === "2026-10-18"), false);

    const vacBlocks = buildMinusSkip("2026-10-14");
    const vacFail = evaluateArbzg({
      blocks: vacBlocks,
      absences: [{ from: "2026-10-14", to: "2026-10-14" }],
      assumeOpenBoundaries: true,
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(vacFail.findings.some((f) => f.code === "arbzg-substitute-rest-day" && f.date === "2026-10-18"), true);
  });

  it("A10: weekday holiday uses ±55-day window (2026-11-18 SN -> 2026-09-24..2027-01-12)", () => {
    const busy: WorkBlockInput[] = [];
    for (let d = "2026-09-24"; d <= "2027-01-12"; d = addDays(d, 1)) {
      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (wd !== 0 && d !== "2027-01-12") busy.push(shift(d, 8, 16, 30));
    }
    const okTl = buildTimeline({ state: "DE-SN", blocks: busy, assumeOpenBoundaries: true });
    assert.equal(substituteRestDays(okTl).find((s) => s.day === "2026-11-18")!.free, "2027-01-12");

    const failTl = buildTimeline({
      state: "DE-SN",
      blocks: [...busy, shift("2027-01-12", 8, 16, 30)],
      assumeOpenBoundaries: true,
    });
    assert.equal(substituteRestDays(failTl).find((s) => s.day === "2026-11-18")!.free, null);
  });

  it("A10: holiday on Sunday (Ostersonntag 2027-03-28 BB) uses ±13-day Sunday window!", () => {
    const blocks: WorkBlockInput[] = [];
    for (let d = "2027-03-15"; d <= "2027-04-10"; d = addDays(d, 1)) {
      blocks.push(shift(d, 8, 16, 30));
    }
    const res = evaluateArbzg({ state: "DE-BB", blocks, assumeOpenBoundaries: true });
    const hit = res.findings.find((f) => f.code === "arbzg-substitute-rest-day" && f.date === "2027-03-28")!;
    assert.equal(hit.context.window_from, "2027-03-15");
    assert.equal(hit.context.window_to, "2027-04-10");
  });

  it("A12: 52-Sunday year (2026: 37 OK, 38 A12) vs 53-Sunday year (2028: 38 OK, 39 A12)", () => {
    const makeSundays = (firstSunday: string, count: number) =>
      Array.from({ length: count }, (_, i) => shift(addDays(firstSunday, i * 7), 8, 16, 30));

    assert.equal(
      evaluateArbzg({ blocks: makeSundays("2026-01-04", 37), params: { sundayHolidayWork: "exception" } }).findings.filter(
        (f) => f.code === "arbzg-free-sundays",
      ).length,
      0,
    );
    const r2026 = evaluateArbzg({ blocks: makeSundays("2026-01-04", 38), params: { sundayHolidayWork: "exception" } });
    assert.equal(r2026.findings.filter((f) => f.code === "arbzg-free-sundays").length, 1);

    // 2028 has 53 Sundays (first Sunday 2028-01-02, last 2028-12-31) -> 38 allowed!
    assert.equal(
      evaluateArbzg({ blocks: makeSundays("2028-01-02", 38), params: { sundayHolidayWork: "exception" } }).findings.filter(
        (f) => f.code === "arbzg-free-sundays",
      ).length,
      0,
    );
    const r2028 = evaluateArbzg({ blocks: makeSundays("2028-01-02", 39), params: { sundayHolidayWork: "exception" } });
    const hit2028 = r2028.findings.find((f) => f.code === "arbzg-free-sundays")!;
    assert.equal(hit2028.context.sundays_in_year, 53);
    assert.equal(hit2028.context.worked_sundays, 39);
  });

  it("A12: 2026-W53 Sunday (2027-01-03) counts toward calendar year 2027, NOT 2026", () => {
    const blocks = [
      ...Array.from({ length: 37 }, (_, i) => shift(addDays("2026-01-04", i * 7), 8, 16, 30)),
      shift("2027-01-03", 8, 16, 30),
    ];
    const res = evaluateArbzg({ blocks, params: { sundayHolidayWork: "exception" } });
    assert.equal(res.findings.filter((f) => f.code === "arbzg-free-sundays").length, 0);
  });

  // -- A13 / A14 (§ 6 ArbZG) ---------------------------------------------------------------------
  it("A13: exactly 2:00:00 in night window 23–06 is NOT night work; 2:00:01 IS", () => {
    const ok = evaluateArbzg({ blocks: [shift("2026-10-12", 15, 1, 30)] });
    assert.equal(ok.findings.some((f) => f.code === "arbzg-night-long"), false);

    const fail = evaluateArbzg({ blocks: [shift("2026-10-12", 15, [1, 0, 1], 30)] });
    assert.equal(fail.findings.find((f) => f.code === "arbzg-night-long")!.context.night_seconds, 7201);
  });

  it("A13: explicit breakSegments inside 23–06 deducted from nightSeconds (22:00–01:30 with 45m break = 1h45m night -> no A13)", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T16:00:00",
          end: "2026-10-13T01:30:00",
          breakSegments: [{ start: "2026-10-12T23:30:00", end: "2026-10-13T00:15:00" }],
        },
      ],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-night-long"), false);
  });

  it("A13: bakery nightPeriod 22–05 catches 15:00–00:30 (2.5h night > 2h)", () => {
    const res = evaluateArbzg({
      blocks: [shift("2026-10-12", 15, [0, 30], 30)],
      params: { nightPeriod: "22-05" },
    });
    const hit = res.findings.find((f) => f.code === "arbzg-night-long")!;
    assert.equal(hit.context.night_period, "22-05");
    assert.equal(hit.context.night_seconds, 9000);
  });

  it("A14: 3 consecutive nights OK, 4 triggers on 4th day, 6 is 1 hit with count=6, 3+gap+3 OK", () => {
    const n = (offset: number) => shift(addDays("2026-10-12", offset), 22, 6, 30, "Nacht", `n${offset}`);
    assert.equal(evaluateArbzg({ blocks: [0, 1, 2].map(n) }).findings.some((f) => f.code === "arbzg-consecutive-nights"), false);
    assert.equal(evaluateArbzg({ blocks: [0, 1, 2, 4, 5, 6].map(n) }).findings.some((f) => f.code === "arbzg-consecutive-nights"), false);

    const r6 = evaluateArbzg({ blocks: [0, 1, 2, 3, 4, 5].map(n) });
    const hits = r6.findings.filter((f) => f.code === "arbzg-consecutive-nights");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.date, "2026-10-15");
    assert.equal(hits[0]!.context.count, 6);
  });

  it("Country gate: AT and CH are explicitly rejected (never misleadingly green) while 'DE ' trims cleanly to DE", () => {
    const blocks = [0, 1, 2, 3].map((i) => shift(addDays("2026-10-12", i), 20, 8, 0));
    assert.throws(() => evaluateArbzg({ country: "AT", blocks }), /Unsupported country/i);
    assert.throws(() => evaluateArbzg({ country: "CH", blocks }), /Unsupported country/i);
    const trimmed = evaluateArbzg({ country: "DE ", blocks: [shift("2026-10-12", 6, 20, 0)] });
    assert.equal(trimmed.country, "DE");
    assert.equal(trimmed.summary.compliantTechnicalPrecheck, false);
  });
});
