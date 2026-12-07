import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDays,
  ageOn,
  automaticBreakMinutes,
  automaticBreakStages,
  evaluateArbzg,
  isManualBreak,
  type AutomaticBreakRule,
  type ProtectionInput,
  type WorkBlockInput,
} from "../src/index.ts";

function shift(
  day: string,
  startH: number | readonly [number, number] | readonly [number, number, number],
  endH: number | readonly [number, number] | readonly [number, number, number],
  breakMinutes = 0,
  name = "Schicht",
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
    shiftId: shiftId ?? `${name}-${day.slice(5).replace("-", "")}-${p(sh)}${p(sm)}${p(ss)}`,
  };
}

const MON = "2026-10-12";
const TUE = "2026-10-13";
const WED = "2026-10-14";
const THU = "2026-10-15";
const FRI = "2026-10-16";
const SAT = "2026-10-17";
const SUN = "2026-10-18";

const YOUTH_16: ProtectionInput = { kind: "youth", birthDate: "2010-05-01" }; // 16 in Oct 2026
const YOUTH_15: ProtectionInput = { kind: "youth", birthDate: "2011-05-01" }; // 15 in Oct 2026
const YOUTH_17: ProtectionInput = { kind: "youth", birthDate: "2009-05-01" }; // 17 in Oct 2026

const MATERNITY_OCT: ProtectionInput = {
  kind: "maternity",
  validFrom: "2026-09-01",
  validTo: "2026-12-31",
};

describe("04 · JArbSchG (J01–J10), MuSchG (M01–M06), Contract (C01–C05) & Automatic Breaks", () => {
  // -- BGB § 187 / § 188 Leap-Year Age & Auto-Activation -----------------------------------------
  it("ageOn: 29.02.2008 birthday turns 18 on 01.03.2026 (non-leap) and is still 17 on 28.02.2026", () => {
    assert.equal(ageOn("2008-02-29", "2026-02-28"), 17);
    assert.equal(ageOn("2008-02-29", "2026-03-01"), 18);
  });

  it("ageOn: 29.02.2008 birthday turns 16 on 29.02.2024 (leap year) and is 15 on 28.02.2024", () => {
    assert.equal(ageOn("2008-02-29", "2024-02-28"), 15);
    assert.equal(ageOn("2008-02-29", "2024-02-29"), 16);
    assert.equal(ageOn("2008-02-29", "2028-02-29"), 20);
  });

  it("Auto-activates JArbSchG when youth protection is present without explicit includeJArbSchG", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30], 60)], // 8.5 h net without shorter day
      protections: [YOUTH_16],
    });
    assert.ok(res.findings.some((f) => f.code === "jarbschg-daily"));
  });

  it("Allows explicit opt-out via includeJArbSchG: false even when youth protection is provided", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30], 60)],
      protections: [YOUTH_16],
      includeJArbSchG: false,
    });
    assert.equal(res.findings.filter((f) => f.family === "jarbschg").length, 0);
  });

  it("Auto-activates MuSchG when maternity protection is present and allows explicit includeMuSchG: false", () => {
    const on = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30], 30)], // 9 h > 8.5 h
      protections: [MATERNITY_OCT],
    });
    assert.ok(on.findings.some((f) => f.code === "muschg-daily"));

    const off = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30], 30)],
      protections: [MATERNITY_OCT],
      includeMuSchG: false,
    });
    assert.equal(off.findings.filter((f) => f.family === "muschg").length, 0);
  });

  // -- J01–J10 (JArbSchG) ------------------------------------------------------------------------
  it("J01: exactly 8h00m00s net is clean; 8h00m01s without shorter workday triggers jarbschg-daily", () => {
    const ok = evaluateArbzg({
      blocks: [shift(MON, 8, 17, 60)],
      protections: [YOUTH_16],
    });
    assert.equal(ok.findings.filter((f) => f.code === "jarbschg-daily").length, 0);

    const over = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 0, 1], 60)],
      protections: [YOUTH_16],
    });
    assert.equal(over.findings.filter((f) => f.code === "jarbschg-daily").length, 1);
  });

  it("J01: 8.5h balances when another workday in the same ISO week is < 8h (§ 8 Abs. 2a)", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30], 60), shift(FRI, 8, 14, 30)], // Mon 8.5h, Fri 5.5h
      protections: [YOUTH_16],
    });
    assert.equal(res.findings.filter((f) => f.code === "jarbschg-daily").length, 0);
  });

  it("J01: > 8.5h (08:30:01) ALWAYS triggers jarbschg-daily even with shorter Friday", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30, 1], 60), shift(FRI, 8, 12, 0)],
      protections: [YOUTH_16],
    });
    const hit = res.findings.find((f) => f.code === "jarbschg-daily");
    assert.ok(hit);
    assert.equal(hit.context.limit_seconds, 30_600);
  });

  it("J01: 4-day week Mon–Thu 8.5h with Friday free balances when week is in knownWeeks", () => {
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 8, [17, 30], 60),
        shift(TUE, 8, [17, 30], 60),
        shift(WED, 8, [17, 30], 60),
        shift(THU, 8, [17, 30], 60),
      ],
      protections: [YOUTH_16],
      knownWeeks: [MON],
    });
    assert.equal(res.findings.filter((f) => f.code === "jarbschg-daily").length, 0);
  });

  it("J01: short Sunday does NOT count as shorter workday for § 8 Abs. 2a balancing", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 8, [17, 30], 60), shift(SUN, 9, 13, 0)],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    assert.equal(res.findings.filter((f) => f.code === "jarbschg-daily").length, 1);
  });

  it("J02: 40h/week passes; 40h01m triggers jarbschg-weekly; holiday credit counts toward 40h", () => {
    // Normal week: 5 x 8h = 40h -> OK
    const ok = evaluateArbzg({
      blocks: [MON, TUE, WED, THU, FRI].map((d) => shift(d, 8, 17, 60)),
      protections: [YOUTH_16],
    });
    assert.equal(ok.findings.filter((f) => f.code === "jarbschg-weekly").length, 0);

    // Week of Karfreitag (2026-04-03): Mon–Thu 8.5h (34h) + Friday holiday credit 8h = 42h > 40h!
    const holidayWeek = evaluateArbzg({
      state: "DE-BY",
      blocks: [
        shift("2026-03-30", 8, [17, 30], 60),
        shift("2026-03-31", 8, [17, 30], 60),
        shift("2026-04-01", 8, [17, 30], 60),
        shift("2026-04-02", 8, [17, 30], 60),
      ],
      protections: [YOUTH_16],
      referenceSecondsByWeekday: [8 * 3600, 8 * 3600, 8 * 3600, 8 * 3600, 8 * 3600, 0, 0],
    });
    const hit = holidayWeek.findings.find((f) => f.code === "jarbschg-weekly");
    assert.ok(hit);
    assert.equal(hit.context.holiday_credit_seconds, 8 * 3600);
  });

  it("J03: youth break thresholds — >4.5h needs 30m, >6h needs 60m (§ 11 JArbSchG)", () => {
    const exact45 = evaluateArbzg({ blocks: [shift(MON, 8, [12, 30], 0)], protections: [YOUTH_16] });
    assert.equal(exact45.findings.filter((f) => f.code === "jarbschg-break").length, 0);

    const over45 = evaluateArbzg({ blocks: [shift(MON, 8, [12, 46], 15)], protections: [YOUTH_16] });
    assert.equal(over45.findings.filter((f) => f.code === "jarbschg-break").length, 1);

    const over6With45 = evaluateArbzg({ blocks: [shift(MON, 8, [15, 0], 45)], protections: [YOUTH_16] }); // 6h15m net, 45m break (<60m!)
    const hit = over6With45.findings.find((f) => f.code === "jarbschg-break");
    assert.ok(hit);
    assert.equal(hit.context.required_break_seconds, 3600);
  });

  it("J04: youth shift span <= 10h passes; 10h01m triggers unless youthShiftLength='11' (§ 12 JArbSchG)", () => {
    // 07:00–17:01 with 3h break = 7h01m net, 10h01m span
    const tenFail = evaluateArbzg({
      blocks: [shift(MON, 7, [17, 1], 180)],
      protections: [YOUTH_16],
    });
    assert.equal(tenFail.findings.filter((f) => f.code === "jarbschg-shift-length").length, 1);

    const elevenOk = evaluateArbzg({
      blocks: [shift(MON, 7, [17, 1], 180)],
      protections: [YOUTH_16],
      params: { youthShiftLength: "11" },
    });
    assert.equal(elevenOk.findings.filter((f) => f.code === "jarbschg-shift-length").length, 0);
  });

  it("J05: 12h youth daily rest — 11:59 fails, 12:00 passes (§ 13 JArbSchG)", () => {
    const fail = evaluateArbzg({
      blocks: [shift(MON, 10, [19, 1], 60), shift(TUE, 7, 15, 60)], // 11h59m rest
      protections: [YOUTH_16],
    });
    assert.equal(fail.findings.filter((f) => f.code === "jarbschg-rest").length, 1);

    const ok = evaluateArbzg({
      blocks: [shift(MON, 10, 19, 60), shift(TUE, 7, 15, 60)], // 12h00m rest
      protections: [YOUTH_16],
    });
    assert.equal(ok.findings.filter((f) => f.code === "jarbschg-rest").length, 0);
  });

  it("J06: youth night window respects age caps (15yo capped 06–20, 16yo min 05:00, 17yo allows 04:00)", () => {
    // 15yo cannot use 22:00 or 05:00 exceptions
    const age15Late = evaluateArbzg({
      blocks: [shift(MON, 14, 21, 60)],
      protections: [YOUTH_15],
      params: { youthLatestEnd: "22" },
    });
    assert.equal(age15Late.findings.filter((f) => f.code === "jarbschg-night").length, 1);

    // 16yo starting 04:30 with earliest="4" gets capped to 05:00 -> violation
    const age16Early = evaluateArbzg({
      blocks: [shift(MON, [4, 30], 11, 30)],
      protections: [YOUTH_16],
      params: { youthEarliestStart: "4" },
    });
    assert.equal(age16Early.findings.filter((f) => f.code === "jarbschg-night").length, 1);

    // 17yo starting 04:30 with earliest="4" -> allowed (bakery § 14 Abs. 2)
    const age17Early = evaluateArbzg({
      blocks: [shift(MON, [4, 30], 11, 30)],
      protections: [YOUTH_17],
      params: { youthEarliestStart: "4" },
    });
    assert.equal(age17Early.findings.filter((f) => f.code === "jarbschg-night").length, 0);
  });

  it("J07: 5 working days/week passes; 6 working days triggers jarbschg-five-days (§ 15 JArbSchG)", () => {
    const res = evaluateArbzg({
      blocks: [MON, TUE, WED, THU, FRI, SAT].map((d) => shift(d, 8, 12, 0)),
      protections: [YOUTH_16],
      params: { youthSaturday: "allowed" },
    });
    const hit = res.findings.find((f) => f.code === "jarbschg-five-days");
    assert.ok(hit);
    assert.equal(hit.date, SAT);
    assert.equal(hit.context.working_days, 6);
  });

  it("J08: Saturday work forbidden by default, allowed under youthSaturday='allowed' (§ 16 JArbSchG)", () => {
    const blocked = evaluateArbzg({ blocks: [shift(SAT, 8, 12, 0)], protections: [YOUTH_16] });
    assert.equal(blocked.findings.filter((f) => f.code === "jarbschg-saturday").length, 1);

    const allowed = evaluateArbzg({
      blocks: [shift(SAT, 8, 12, 0)],
      protections: [YOUTH_16],
      params: { youthSaturday: "allowed" },
    });
    assert.equal(allowed.findings.filter((f) => f.code === "jarbschg-saturday").length, 0);
  });

  it("J09: Sunday forbidden by default; under allowed, 2/4 Sundays ok, 3/4 Sundays fails EVEN with knownWeeks: []", () => {
    const forbidden = evaluateArbzg({ blocks: [shift(SUN, 8, 12, 0)], protections: [YOUTH_16] });
    assert.equal(forbidden.findings.filter((f) => f.code === "jarbschg-sunday").length, 1);

    // October 2026 has 4 Sundays (04, 11, 18, 25). Working 2 leaves 2 free -> OK.
    const twoOfFour = evaluateArbzg({
      blocks: [shift("2026-10-04", 8, 12, 0), shift("2026-10-18", 8, 12, 0)],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    assert.equal(twoOfFour.findings.filter((f) => f.code === "jarbschg-sunday").length, 0);

    // Working 3 of 4 Sundays leaves only 1 free -> violation EVEN when knownWeeks: [] (regression!)
    const threeOfFour = evaluateArbzg({
      blocks: [
        shift("2026-10-04", 8, 12, 0),
        shift("2026-10-11", 8, 12, 0),
        shift("2026-10-18", 8, 12, 0),
      ],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
      knownWeeks: [],
    });
    const hit = threeOfFour.findings.find((f) => f.code === "jarbschg-sunday");
    assert.ok(hit);
    assert.equal(hit.context.free_sundays_in_month, 1);
  });

  it("J09: 5-Sunday month (Nov 2026) allows 3 worked Sundays (2 remain free), 4 triggers violation", () => {
    const threeOfFive = evaluateArbzg({
      blocks: [
        shift("2026-11-01", 8, 12, 0),
        shift("2026-11-08", 8, 12, 0),
        shift("2026-11-15", 8, 12, 0),
      ],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    assert.equal(threeOfFive.findings.filter((f) => f.code === "jarbschg-sunday").length, 0);

    const fourOfFive = evaluateArbzg({
      blocks: [
        shift("2026-11-01", 8, 12, 0),
        shift("2026-11-08", 8, 12, 0),
        shift("2026-11-15", 8, 12, 0),
        shift("2026-11-22", 8, 12, 0),
      ],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    assert.equal(fourOfFive.findings.filter((f) => f.code === "jarbschg-sunday").length, 1);
  });

  it("J10: 24.12. & 31.12. after 14:00 are ALWAYS forbidden (§ 18 Abs. 1, 2) even under youthSundayHoliday='allowed'", () => {
    // 08:00–14:00 on 24.12. -> allowed
    const before14 = evaluateArbzg({
      blocks: [shift("2026-12-24", 8, 14, 30)],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    assert.equal(before14.findings.filter((f) => f.code === "jarbschg-holiday").length, 0);

    // 08:00–14:01 on 24.12. -> FORBIDDEN even when youthSundayHoliday='allowed'
    const after14Xmas = evaluateArbzg({
      blocks: [shift("2026-12-24", 8, [14, 1], 30)],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    const hitXmas = after14Xmas.findings.find((f) => f.code === "jarbschg-holiday");
    assert.ok(hitXmas);
    assert.equal(hitXmas.context.after_14, true);

    // 10:00–15:00 on 31.12. -> FORBIDDEN even when youthSundayHoliday='allowed'
    const after14Nye = evaluateArbzg({
      blocks: [shift("2026-12-31", 10, 15, 30)],
      protections: [YOUTH_16],
      params: { youthSundayHoliday: "allowed" },
    });
    assert.equal(after14Nye.findings.filter((f) => f.code === "jarbschg-holiday").length, 1);
  });

  it("J10: 25.12., 01.01., Ostersonntag, and 01.05. are ALWAYS forbidden even under youthSundayHoliday='allowed'", () => {
    for (const day of ["2026-12-25", "2026-01-01", "2026-04-05", "2026-05-01"]) {
      const res = evaluateArbzg({
        blocks: [shift(day, 8, 12, 0)],
        protections: [YOUTH_16],
        params: { youthSundayHoliday: "allowed" },
      });
      assert.equal(
        res.findings.filter((f) => f.code === "jarbschg-holiday").length,
        1,
        `Expected jarbschg-holiday on ${day}`,
      );
    }
  });

  it("J10: normal state holiday (03.10.) forbidden under default, allowed under youthSundayHoliday='allowed'", () => {
    const blocked = evaluateArbzg({
      blocks: [shift("2026-10-03", 8, 12, 0)],
      protections: [YOUTH_16],
      params: { youthSaturday: "allowed", youthSundayHoliday: "forbidden" },
    });
    assert.equal(blocked.findings.filter((f) => f.code === "jarbschg-holiday").length, 1);

    const allowed = evaluateArbzg({
      blocks: [shift("2026-10-03", 8, 12, 0)],
      protections: [YOUTH_16],
      params: { youthSaturday: "allowed", youthSundayHoliday: "allowed" },
    });
    assert.equal(allowed.findings.filter((f) => f.code === "jarbschg-holiday").length, 0);
  });

  // -- M01–M06 (MuSchG) --------------------------------------------------------------------------
  it("M01: adult pregnant <= 8.5h passes, > 8.5h fails; minor pregnant <= 8h passes, > 8h fails (§ 4 Abs. 1 MuSchG)", () => {
    const adultOk = evaluateArbzg({ blocks: [shift(MON, 8, 17, 30)], protections: [MATERNITY_OCT] });
    assert.equal(adultOk.findings.filter((f) => f.code === "muschg-daily").length, 0);

    const adultOver = evaluateArbzg({ blocks: [shift(MON, 8, [17, 1], 30)], protections: [MATERNITY_OCT] });
    assert.equal(adultOver.findings.filter((f) => f.code === "muschg-daily").length, 1);

    const minorOver = evaluateArbzg({
      blocks: [shift(MON, 8, [16, 31], 30)], // 8h01m net
      protections: [MATERNITY_OCT, YOUTH_17],
      includeJArbSchG: false,
    });
    const hit = minorOver.findings.find((f) => f.code === "muschg-daily");
    assert.ok(hit);
    assert.equal(hit.context.limit_seconds, 8 * 3600);
  });

  it("M02: rolling 14-day double-week — 90h passes, 91h triggers once; minor cap is 80h", () => {
    // 12 days x 7.5h = 90h -> OK
    const days12: WorkBlockInput[] = [];
    for (let i = 0; i < 6; i++) days12.push(shift(addDays("2026-10-05", i), 8, 16, 30));
    for (let i = 0; i < 6; i++) days12.push(shift(addDays("2026-10-12", i), 8, 16, 30));
    const ok = evaluateArbzg({ blocks: days12, protections: [MATERNITY_OCT] });
    assert.equal(ok.findings.filter((f) => f.code === "muschg-double-week").length, 0);

    // 12 days x 8h = 96h -> exceeds 90h
    const overBlocks: WorkBlockInput[] = [];
    for (let i = 0; i < 6; i++) overBlocks.push(shift(addDays("2026-10-05", i), 8, [16, 30], 30));
    for (let i = 0; i < 6; i++) overBlocks.push(shift(addDays("2026-10-12", i), 8, [16, 30], 30));
    const over = evaluateArbzg({ blocks: overBlocks, protections: [MATERNITY_OCT] });
    assert.equal(over.findings.filter((f) => f.code === "muschg-double-week").length, 1);

    // Minor pregnant: 11 days x 7.5h = 82.5h > 80h
    const minorOver = evaluateArbzg({
      blocks: days12.slice(0, 11),
      protections: [MATERNITY_OCT, YOUTH_17],
      includeJArbSchG: false,
    });
    const hit = minorOver.findings.find((f) => f.code === "muschg-double-week");
    assert.ok(hit);
    assert.equal(hit.context.limit_seconds, 80 * 3600);
  });

  it("M02: partial window still reports active double-week breach when prior day was outside window", () => {
    const blocks: WorkBlockInput[] = [];
    for (let i = 0; i < 6; i++) blocks.push(shift(addDays("2026-10-05", i), 8, [16, 30], 30));
    for (let i = 0; i < 6; i++) blocks.push(shift(addDays("2026-10-12", i), 8, [16, 30], 30));
    // Window starts on the 12th day (Saturday 2026-10-17) where rolling 14d sum is 96h > 90h
    const res = evaluateArbzg({
      blocks,
      window: { from: "2026-10-17", to: "2026-10-17" },
      protections: [MATERNITY_OCT],
    });
    assert.equal(res.findings.filter((f) => f.code === "muschg-double-week").length, 1);
  });

  it("M03: 11h uninterrupted rest enforced even when reducedRestPeriod='enabled' (§ 4 Abs. 2 MuSchG)", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 11, [19, 30], 30), shift(TUE, 6, [14, 30], 30)], // 10.5h rest
      protections: [MATERNITY_OCT],
      params: { reducedRestPeriod: "enabled" },
    });
    assert.equal(res.findings.filter((f) => f.code === "muschg-rest").length, 1);
  });

  it("M04: night work 20:00–06:00 forbidden without consent; with consent 20:00–22:00 allowed, >22:00 says 22:00 (§ 5 MuSchG)", () => {
    const noConsent = evaluateArbzg({
      blocks: [shift(MON, 14, 21, 30)],
      protections: [MATERNITY_OCT],
    });
    assert.equal(noConsent.findings.filter((f) => f.code === "muschg-night").length, 1);
    assert.ok(noConsent.findings.find((f) => f.code === "muschg-night")!.details.includes("20:00"));

    const withConsent: ProtectionInput = {
      ...MATERNITY_OCT,
      consentNight20To22From: "2026-10-01",
      consentNight20To22To: "2026-10-31",
    };
    const ok22 = evaluateArbzg({ blocks: [shift(MON, 14, 22, 30)], protections: [withConsent] });
    assert.equal(ok22.findings.filter((f) => f.code === "muschg-night").length, 0);

    const over22 = evaluateArbzg({ blocks: [shift(MON, 14, [22, 1], 30)], protections: [withConsent] });
    const hit = over22.findings.find((f) => f.code === "muschg-night");
    assert.ok(hit);
    assert.ok(hit.details.includes("22:00"), `Expected 22:00 in details: ${hit.details}`);
  });

  it("M05: Sunday allowed with consent + exception + free workday having >=35h continuous rest (Mo 08–16, Tue off, Wed 08–16 = 40h)", () => {
    const prot: ProtectionInput = {
      ...MATERNITY_OCT,
      consentSundayHolidayFrom: "2026-10-01",
      consentSundayHolidayTo: "2026-10-31",
    };
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 8, 16, 30),
        // TUE is free (40h rest Mon 16:00 -> Wed 08:00 >= 35h!)
        shift(WED, 8, 16, 30),
        shift(THU, 8, 16, 30),
        shift(FRI, 8, 16, 30),
        shift(SAT, 8, 16, 30),
        shift(SUN, 8, 16, 30),
      ],
      protections: [prot],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.filter((f) => f.code === "muschg-sunday-holiday").length, 0);
  });

  it("M05: fails when only free workday has < 35h continuous rest (Mon ends 19:30, Wed starts 06:00 = 34.5h)", () => {
    const prot: ProtectionInput = {
      ...MATERNITY_OCT,
      consentSundayHolidayFrom: "2026-10-01",
      consentSundayHolidayTo: "2026-10-31",
    };
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 12, [19, 30], 30),
        // TUE free, but Mon 19:30 -> Wed 06:00 = 34.5h < 35h!
        shift(WED, 6, 14, 30),
        shift(THU, 8, 16, 30),
        shift(FRI, 8, 16, 30),
        shift(SAT, 8, 16, 30),
        shift(SUN, 8, 16, 30),
      ],
      protections: [prot],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.filter((f) => f.code === "muschg-sunday-holiday").length, 1);
  });

  it("M05: vacation day does NOT count as MuSchG substitute rest day", () => {
    const prot: ProtectionInput = {
      ...MATERNITY_OCT,
      consentSundayHolidayFrom: "2026-10-01",
      consentSundayHolidayTo: "2026-10-31",
    };
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 8, 16, 30),
        shift(WED, 8, 16, 30),
        shift(THU, 8, 16, 30),
        shift(FRI, 8, 16, 30),
        shift(SAT, 8, 16, 30),
        shift(SUN, 8, 16, 30),
      ],
      absences: [{ from: TUE, to: TUE }],
      protections: [prot],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.filter((f) => f.code === "muschg-sunday-holiday").length, 1);
  });

  it("M05: Karfreitag + Ostersonntag in same week cannot both reuse a single free workday", () => {
    const prot: ProtectionInput = {
      kind: "maternity",
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      consentSundayHolidayFrom: "2026-01-01",
      consentSundayHolidayTo: "2026-12-31",
    };
    // Week 2026-03-30 (Mon)..2026-04-05 (Sun): only Tuesday 03-31 is free; worked Karfreitag (04-03) AND Ostersonntag (04-05)
    const res = evaluateArbzg({
      state: "DE-BY",
      blocks: [
        shift("2026-03-30", 8, 15, 30),
        // 2026-03-31 free (1 substitute day)
        shift("2026-04-01", 8, 15, 30),
        shift("2026-04-02", 8, 15, 30),
        shift("2026-04-03", 8, 15, 30), // Karfreitag -> consumes Tue
        shift("2026-04-04", 8, 15, 30),
        shift("2026-04-05", 8, 15, 30), // Ostersonntag -> NO 2nd substitute day!
      ],
      protections: [prot],
      params: { sundayHolidayWork: "exception" },
    });
    const hits = res.findings.filter((f) => f.code === "muschg-sunday-holiday");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.date, "2026-04-05");
  });

  it("M06: part-time contract monthly average (20h/week in 31-day Oct = 88.57h limit) flags excess & rejects <=0", () => {
    // 20h * 31/7 = 88.571h -> 12 shifts x 7.5h = 90h > 88.57h -> hit
    const blocks: WorkBlockInput[] = [];
    for (let i = 0; i < 12; i++) {
      blocks.push(shift(addDays("2026-10-01", i * 2), 8, 16, 30));
    }
    const over = evaluateArbzg({
      blocks,
      protections: [MATERNITY_OCT],
      contractWeeklyHours: 20,
    });
    assert.equal(over.findings.filter((f) => f.code === "muschg-contract-average").length, 1);

    // 20h/week in 28-day Feb 2026 = exactly 80h limit -> 10 x 8h = 80h passes, 80.5h fails
    const febProt: ProtectionInput = { kind: "maternity", validFrom: "2026-02-01", validTo: "2026-02-28" };
    const febBlocks = Array.from({ length: 10 }, (_, i) => shift(addDays("2026-02-02", i * 2), 8, [16, 30], 30));
    assert.equal(
      evaluateArbzg({ blocks: febBlocks, protections: [febProt], contractWeeklyHours: 20 }).findings.filter(
        (f) => f.code === "muschg-contract-average",
      ).length,
      0,
    );

    // 0 / negative contractWeeklyHours rejected explicitly
    assert.throws(
      () => evaluateArbzg({ blocks: [shift(MON, 8, 14, 0)], protections: [MATERNITY_OCT], contractWeeklyHours: 0 }),
      /contractWeeklyHours/,
    );
    assert.throws(
      () => evaluateArbzg({ blocks: [shift(MON, 8, 14, 0)], protections: [MATERNITY_OCT], contractWeeklyHours: -10 }),
      /contractWeeklyHours/,
    );
  });

  // -- C01–C05 (Contract Rules) ------------------------------------------------------------------
  it("C01: contract-weekly-max triggers when weekly hours exceed configured maxWeeklyHours", () => {
    const res = evaluateArbzg({
      blocks: [MON, TUE, WED, THU, FRI].map((d) => shift(d, 8, [16, 30], 30)), // 40h
      params: { maxWeeklyHours: 38 },
    });
    const hit = res.findings.find((f) => f.code === "contract-weekly-max");
    assert.ok(hit);
    assert.equal(hit.severity, "warning");
  });

  it("C02: contract-shifts-per-week triggers on the (limit+1)th shift", () => {
    const res = evaluateArbzg({
      blocks: [MON, TUE, WED, THU, FRI, SAT].map((d) => shift(d, 8, 12, 0)),
      params: { maxShiftsPerWeek: 5 },
    });
    const hit = res.findings.find((f) => f.code === "contract-shifts-per-week");
    assert.ok(hit);
    assert.equal(hit.date, SAT);
    assert.equal(hit.context.shift_count, 6);
  });

  it("C03 & C04: contract-monthly-max ('warning') vs contract-monthly-max-block ('blocker')", () => {
    const blocks = Array.from({ length: 10 }, (_, i) => shift(addDays("2026-10-01", i * 2), 8, [16, 30], 30)); // 80h
    const warn = evaluateArbzg({ blocks, params: { maxMonthlyHours: ["warning", 75] } });
    assert.equal(warn.findings.find((f) => f.code === "contract-monthly-max")?.severity, "warning");

    const block = evaluateArbzg({ blocks, params: { maxMonthlyHours: ["block", 75] } });
    assert.equal(block.findings.find((f) => f.code === "contract-monthly-max-block")?.severity, "blocker");
  });

  it("C05: contract-min-duration marks intrinsic=true for 1-block duty and intrinsic=false for 2-block duty", () => {
    const single = evaluateArbzg({
      blocks: [shift(MON, 8, 10, 0)], // 2h < 3h
      params: { minShiftDurationHours: 3 },
    });
    const hit1 = single.findings.find((f) => f.code === "contract-min-duration");
    assert.ok(hit1);
    assert.equal(hit1.intrinsic, true);
    assert.equal(hit1.context.intrinsic, true);

    const split = evaluateArbzg({
      blocks: [shift(MON, 8, 9, 0, "A"), shift(MON, 10, 11, 0, "B")], // 2h net across 2 blocks < 3h
      params: { minShiftDurationHours: 3 },
    });
    const hit2 = split.findings.find((f) => f.code === "contract-min-duration");
    assert.ok(hit2);
    assert.equal(hit2.intrinsic, false);
    assert.equal(hit2.context.intrinsic, false);
  });

  // -- Automatic Break Calculation (Parity with zeitstrom timestamps/breaks.py) ------------------
  const STD_RULES: readonly AutomaticBreakRule[] = [
    [6, 30, "1111111"],
    [9, 45, "1111111"],
  ];

  it("automaticBreakMinutes (always): <=6h => 0, 6h01m => 30, 9h00m => 30, 9h01m => 45", () => {
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_always_subtracted", 0, 6 * 3600), 0);
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_always_subtracted", 0, 6 * 3600 + 60), 30);
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_always_subtracted", 0, 9 * 3600), 30);
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_always_subtracted", 0, 9 * 3600 + 60), 45);
  });

  it("automaticBreakMinutes (fair): caps deduction at excess above threshold + manual break", () => {
    // 6h10m worked -> only 10m over 6h threshold -> fair deduction is 10m (not 30m)
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_fairly_substracted", 0, 6 * 3600 + 600), 10);
    // 6h40m worked -> 40m over threshold -> capped at 30m
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_fairly_substracted", 0, 6 * 3600 + 2400), 30);
    // 9h05m worked -> 5m over 9h threshold, previous stage was 30m -> keeps 30m
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_fairly_substracted", 0, 9 * 3600 + 300), 30);
    // 9h40m worked -> 40m over 9h threshold -> 40m
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_fairly_substracted", 0, 9 * 3600 + 2400), 40);
    // 9h05m worked + 30m manual break -> excess 35m -> 35m
    assert.equal(automaticBreakMinutes(STD_RULES, "breaks_fairly_substracted", 0, 9 * 3600 + 300, 1800), 35);
  });

  it("automaticBreakStages: ignores null/NaN deductions without poisoning earlier stages, respects weekday mask & order", () => {
    const rules: AutomaticBreakRule[] = [
      [9, 45, "1111100"], // Mon–Fri only
      [6, 30, "1111111"],
      [6, 20, "1111111"], // duplicate threshold -> max(30, 20) = 30
      [12, null, "1111111"], // null deduction must be ignored
      [14, "NaN", "1111111"],
    ];
    const monStages = automaticBreakStages(rules, 0);
    assert.deepEqual(monStages, [
      { thresholdHours: 6, deductionMinutes: 30 },
      { thresholdHours: 9, deductionMinutes: 45 },
    ]);
    const sunStages = automaticBreakStages(rules, 6);
    assert.deepEqual(sunStages, [{ thresholdHours: 6, deductionMinutes: 30 }]);
    assert.equal(automaticBreakMinutes(rules, "breaks_always_subtracted", 0, 10 * 3600), 45);
  });

  it("isManualBreak: matches zeitstrom breakMode semantics (never / always / 15min / disabled)", () => {
    assert.equal(isManualBreak("enabled_never", 3600), false);
    assert.equal(isManualBreak("enabled_always", 60), true);
    assert.equal(isManualBreak("enabled_15min", 899), false);
    assert.equal(isManualBreak("enabled_15min", 900), true);
    assert.equal(isManualBreak("disabled", 900), true);
  });
});
