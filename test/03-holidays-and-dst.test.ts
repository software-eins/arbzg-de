import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  berlinOffsetSecondsFold0,
  createHolidayLookup,
  decimalDe,
  easterSunday,
  elapsedSeconds,
  evaluateArbzg,
  getCustomHolidayLabel,
  getGermanHolidays,
  getGermanHolidaysForYear,
  isLeapYear,
  LEGAL_NOTICE,
  normalizeDateTime,
  normalizeStateCode,
  repentanceDay,
  STATE_NAMES,
  type GermanStateCode,
} from "../src/index.ts";

describe("03 · All 16 German Bundesländer, Regional Holidays & Europe/Berlin DST", () => {
  const EXPECTED_2026: Array<readonly [GermanStateCode, number, readonly string[]]> = [
    ["DE", 9, ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-10-03", "2026-12-25", "2026-12-26"]],
    ["DE-BW", 12, ["2026-01-06", "2026-06-04", "2026-11-01"]],
    ["DE-BY", 12, ["2026-01-06", "2026-06-04", "2026-11-01"]],
    ["DE-BE", 10, ["2026-03-08"]],
    ["DE-BB", 12, ["2026-04-05", "2026-05-24", "2026-10-31"]],
    ["DE-HB", 10, ["2026-10-31"]],
    ["DE-HH", 10, ["2026-10-31"]],
    ["DE-HE", 10, ["2026-06-04"]],
    ["DE-MV", 11, ["2026-03-08", "2026-10-31"]],
    ["DE-NI", 10, ["2026-10-31"]],
    ["DE-NW", 11, ["2026-06-04", "2026-11-01"]],
    ["DE-RP", 11, ["2026-06-04", "2026-11-01"]],
    ["DE-SL", 12, ["2026-06-04", "2026-08-15", "2026-11-01"]],
    ["DE-SN", 11, ["2026-10-31", "2026-11-18"]],
    ["DE-ST", 11, ["2026-01-06", "2026-10-31"]],
    ["DE-SH", 10, ["2026-10-31"]],
    ["DE-TH", 11, ["2026-09-20", "2026-10-31"]],
  ];

  for (const [state, count, mustInclude] of EXPECTED_2026) {
    it(`2026 statutory holidays for ${state} (${STATE_NAMES[state]}): exact count=${count}`, () => {
      const list = getGermanHolidaysForYear(2026, { state });
      assert.equal(list.length, count);
      const dates = new Set(list.map((h) => h.date));
      for (const d of mustInclude) {
        assert.ok(dates.has(d), `${state} must include ${d}`);
      }
    });
  }

  it("normalizes short, lowercase, whitespace state codes and rejects invalid ones", () => {
    assert.equal(normalizeStateCode("by"), "DE-BY");
    assert.equal(normalizeStateCode(" de-sn "), "DE-SN");
    assert.equal(normalizeStateCode(null), "DE");
    assert.throws(() => normalizeStateCode("DE-XX" as never), /Unsupported German state/);
  });

  it("Augsburger Hohes Friedensfest (08.08.) and Mariä Himmelfahrt (15.08.) in Bavaria", () => {
    const plainBy = getGermanHolidaysForYear(2026, { state: "DE-BY" });
    assert.equal(plainBy.some((h) => h.date === "2026-08-08"), false);
    assert.equal(plainBy.some((h) => h.date === "2026-08-15"), false);

    const augsburg = getGermanHolidaysForYear(2026, {
      state: "DE-BY",
      augsburgerFriedensfest: true,
      mariaHimmelfahrt: true,
    });
    assert.equal(augsburg.length, 14);
    assert.equal(augsburg.find((h) => h.date === "2026-08-08")?.name, "Augsburger Hohes Friedensfest");
    assert.equal(augsburg.find((h) => h.date === "2026-08-15")?.name, "Mariä Himmelfahrt");

    // Triggers A09 on 08.08.2026 (Saturday) when augsburgerFriedensfest=true
    const res = evaluateArbzg({
      state: "DE-BY",
      augsburgerFriedensfest: true,
      blocks: [{ start: "2026-08-08T08:00:00", end: "2026-08-08T14:00:00" }],
    });
    assert.equal(res.findings.find((f) => f.code === "arbzg-sunday-holiday")?.context.holiday_name, "Augsburger Hohes Friedensfest");
  });

  it("zeitstrom customHolidays IDs: 24.12./31.12./Rosenmontag/Faschingsdienstag default legal=false (no A09)", () => {
    assert.equal(getCustomHolidayLabel("date-8-8"), "Augsburger Hohes Friedensfest");
    assert.equal(getCustomHolidayLabel("date-8-15"), "Mariä Himmelfahrt");
    const lookup = createHolidayLookup({
      state: "DE-BY",
      customHolidays: [
        { id: "date-12-24" },
        { id: "date-12-31" },
        { id: "easter-48-days-before" },
        { id: "easter-47-days-before" },
        { id: "date-8-8" },
      ],
    });
    assert.equal(lookup("2026-12-24"), null);
    assert.equal(lookup("2026-12-31"), null);
    assert.equal(lookup("2026-02-16"), null); // Rosenmontag 2026
    assert.equal(lookup("2026-08-08"), "Augsburger Hohes Friedensfest");
  });

  it("historical statutory holidays 2017–2028 (Reformationstag, Frauentag, Weltkindertag, Berlin specials)", () => {
    assert.ok(getGermanHolidaysForYear(2017, { state: "DE" }).some((h) => h.date === "2017-10-31"));
    assert.equal(getGermanHolidaysForYear(2017, { state: "DE-HB" }).filter((h) => h.date === "2017-10-31").length, 1);
    assert.ok(getGermanHolidaysForYear(2018, { state: "DE-HH" }).some((h) => h.date === "2018-10-31"));
    assert.equal(getGermanHolidaysForYear(2018, { state: "DE-BE" }).some((h) => h.date === "2018-03-08"), false);
    assert.ok(getGermanHolidaysForYear(2019, { state: "DE-BE" }).some((h) => h.date === "2019-03-08"));
    assert.ok(getGermanHolidaysForYear(2019, { state: "DE-TH" }).some((h) => h.date === "2019-09-20"));
    assert.ok(getGermanHolidaysForYear(2020, { state: "DE-BE" }).some((h) => h.date === "2020-05-08"));
    assert.equal(getGermanHolidaysForYear(2022, { state: "DE-MV" }).some((h) => h.date === "2022-03-08"), false);
    assert.ok(getGermanHolidaysForYear(2023, { state: "DE-MV" }).some((h) => h.date === "2023-03-08"));
    assert.ok(getGermanHolidaysForYear(2025, { state: "DE-BE" }).some((h) => h.date === "2025-05-08"));
    assert.ok(getGermanHolidaysForYear(2028, { state: "DE-BE" }).some((h) => h.date === "2028-06-17"));
  });

  it("Buß- und Bettag across all 7 weekdays of Nov 23 (2022–2028)", () => {
    const expected: Record<number, string> = {
      2022: "2022-11-16",
      2023: "2023-11-22",
      2024: "2024-11-20",
      2025: "2025-11-19",
      2026: "2026-11-18",
      2027: "2027-11-17",
      2028: "2028-11-22",
    };
    for (const [y, d] of Object.entries(expected)) {
      assert.equal(repentanceDay(Number(y)), d);
    }
  });

  it("Easter Sunday calculation & 2008-05-01 collision (Christi Himmelfahrt + Erster Mai)", () => {
    assert.equal(easterSunday(2024), "2024-03-31");
    assert.equal(easterSunday(2025), "2025-04-20");
    assert.equal(easterSunday(2026), "2026-04-05");
    assert.equal(easterSunday(2027), "2027-03-28");
    const h2008 = getGermanHolidaysForYear(2008, { state: "DE" });
    assert.equal(h2008.filter((h) => h.date === "2008-05-01").length, 1);
  });

  it("getGermanHolidays API wrapper includes mandatory legalNotice", () => {
    const res = getGermanHolidays(2026, { state: "DE-BY", augsburgerFriedensfest: true });
    assert.equal(res.legalNotice, LEGAL_NOTICE);
    assert.equal(res.state, "DE-BY");
  });

  // -- DST Spring 23h Day ------------------------------------------------------------------------
  it("DST Spring 2026-03-29 (23h): night 22:00–07:00 is 8h elapsed (no A01)", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-03-28T22:00:00", end: "2026-03-29T07:00:00", breakMinutes: 30 }],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-daily-regular"), false);
  });

  it("DST Spring 2026-03-29 (23h): 22:00–05:00 is 6h elapsed -> needs 0 break!", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-03-28T22:00:00", end: "2026-03-29T05:00:00", breakMinutes: 0 }],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), false);
  });

  it("DST Spring 2026-03-29: break 01:45–03:15 across spring gap is 30 min elapsed", () => {
    const dur = elapsedSeconds(
      normalizeDateTime("2026-03-29T01:45:00").epochSec,
      normalizeDateTime("2026-03-29T03:15:00").epochSec,
    );
    assert.equal(dur, 1800);
  });

  it("DST Spring 2027-03-28: rest 22:00 -> 10:00 = 11h OK; 22:00 -> 09:59:59 = A04 blocker", () => {
    const ok = evaluateArbzg({
      blocks: [
        { start: "2027-03-27T14:00:00", end: "2027-03-27T22:00:00", breakMinutes: 30 },
        { start: "2027-03-28T10:00:00", end: "2027-03-28T16:00:00", breakMinutes: 0 },
      ],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(ok.findings.some((f) => f.code === "arbzg-rest-period"), false);

    const fail = evaluateArbzg({
      blocks: [
        { start: "2027-03-27T14:00:00", end: "2027-03-27T22:00:00", breakMinutes: 30 },
        { start: "2027-03-28T09:59:59", end: "2027-03-28T16:00:00", breakMinutes: 0 },
      ],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(fail.findings.find((f) => f.code === "arbzg-rest-period")!.context.rest_seconds, 39599);
  });

  it("DST Spring 2027-03-28: non-existent 02:30 resolves via fold=0 (+01:00 = 01:30 UTC = 03:30 CEST)", () => {
    assert.equal(berlinOffsetSecondsFold0(2027, 3, 28, 2), 3600);
    assert.equal(
      normalizeDateTime("2027-03-28T02:30:00").epochSec,
      normalizeDateTime("2027-03-28T03:30:00+02:00").epochSec,
    );
  });

  // -- DST Autumn 25h Day ------------------------------------------------------------------------
  it("DST Autumn 2026-10-25 (25h): night 22:00–06:00 with 30m break = 8.5h net & 8h night -> A01 + A13!", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-24T22:00:00", end: "2026-10-25T06:00:00", breakMinutes: 30, name: "Nacht" }],
      params: { sundayHolidayWork: "exception" },
    });
    const a13 = res.findings.find((f) => f.code === "arbzg-night-long")!;
    assert.equal(a13.context.net_seconds, 30600);
    assert.equal(a13.context.night_seconds, 28800);
    assert.ok(res.findings.some((f) => f.code === "arbzg-daily-regular"));
  });

  it("DST Autumn 2026-10-25 (25h): night 22:00–07:01 with 30m break = 9.51h net -> needs 45m break (A03!)", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-24T22:00:00", end: "2026-10-25T07:01:00", breakMinutes: 30 }],
      params: { sundayHolidayWork: "exception" },
    });
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
  });

  it("DST Autumn 2026-10-25 (25h): rest 22:00 -> 08:00 = 11h elapsed -> no A04!", () => {
    const res = evaluateArbzg({
      blocks: [
        { start: "2026-10-24T14:00:00", end: "2026-10-24T22:00:00", breakMinutes: 30 },
        { start: "2026-10-25T08:00:00", end: "2026-10-25T16:00:00", breakMinutes: 30 },
      ],
      params: { sundayHolidayWork: "exception" },
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-rest-period"), false);
  });

  it("DST Autumn 2026-10-25: ambiguous 02:30 distinguishes +02:00 (fold=0) vs +01:00 (fold=1) by exactly 3600s", () => {
    const naive = normalizeDateTime("2026-10-25T02:30:00");
    const cest = normalizeDateTime("2026-10-25T02:30:00+02:00");
    const cet = normalizeDateTime("2026-10-25T02:30:00+01:00");
    assert.equal(naive.epochSec, cest.epochSec);
    assert.equal(elapsedSeconds(cest.epochSec, cet.epochSec), 3600);
  });

  it("historical DST transitions (1980-04-06, 1995-09-24 vs 1996-10-27) & RFC3339 formats", () => {
    assert.equal(berlinOffsetSecondsFold0(1980, 3, 30, 12), 3600);
    assert.equal(berlinOffsetSecondsFold0(1980, 4, 6, 12), 7200);
    assert.equal(berlinOffsetSecondsFold0(1995, 10, 1, 12), 3600);
    assert.equal(berlinOffsetSecondsFold0(1996, 10, 1, 12), 7200);
    // Milliseconds, lowercase z, UTC midnight crossing into Berlin next day
    const zLower = normalizeDateTime("2026-12-31T23:30:00.000z");
    assert.equal(zLower.localDate, "2027-01-01");
    assert.equal(zLower.naiveIso, "2027-01-01T00:30:00");
    const naiveMs = normalizeDateTime("2026-04-01T08:00:00.500");
    assert.equal(naiveMs.naiveIso, "2026-04-01T08:00:00");
    assert.throws(() => normalizeDateTime("2026-04-01T08:00:00+99:00"), /Invalid timezone offset/);
  });

  it("leap years & symmetrical decimalDe rounding", () => {
    assert.equal(isLeapYear(2000), true);
    assert.equal(isLeapYear(2024), true);
    assert.equal(isLeapYear(2026), false);
    assert.equal(isLeapYear(2100), false);
    assert.equal(decimalDe(10.005), "10,01");
    assert.equal(decimalDe(-10.005), "-10,01");
    assert.equal(decimalDe(8.0), "8");
  });
});
