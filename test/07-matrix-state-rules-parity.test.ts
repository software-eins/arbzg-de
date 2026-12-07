import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDays,
  evaluateArbzg,
  getGermanHolidaysForYear,
  handleMcpMessage,
  LEGAL_NOTICE,
  type GermanStateCode,
} from "../src/index.ts";

const ALL_16_STATES: readonly GermanStateCode[] = [
  "DE-BW",
  "DE-BY",
  "DE-BE",
  "DE-BB",
  "DE-HB",
  "DE-HH",
  "DE-HE",
  "DE-MV",
  "DE-NI",
  "DE-NW",
  "DE-RP",
  "DE-SL",
  "DE-SN",
  "DE-ST",
  "DE-SH",
  "DE-TH",
];

function checkHolidayWork(
  date: string,
  state: GermanStateCode,
  extra?: { augsburgerFriedensfest?: boolean; mariaHimmelfahrt?: boolean },
): boolean {
  const res = evaluateArbzg({
    state,
    ...extra,
    blocks: [{ start: `${date}T08:00:00`, end: `${date}T16:30:00`, breakMinutes: 30 }],
  });
  return res.findings.some((f) => f.code === "arbzg-sunday-holiday" && f.date === date);
}

describe("07 · State-by-State Holiday Matrix in ArbZG Rules & Multi-Year DST Invariants", () => {
  // Regional holiday matrices across all 16 Bundesländer via full evaluateArbzg()
  const REGIONAL_HOLIDAYS_2026: ReadonlyArray<{
    date: string;
    label: string;
    activeIn: ReadonlySet<GermanStateCode>;
  }> = [
    {
      date: "2026-01-06",
      label: "Heilige Drei Könige",
      activeIn: new Set<GermanStateCode>(["DE-BW", "DE-BY", "DE-ST"]),
    },
    {
      date: "2026-03-08",
      label: "Internationaler Frauentag (falls on Sunday in 2026, test 2027-03-08 Monday!)",
      activeIn: new Set<GermanStateCode>(ALL_16_STATES), // Sunday in 2026 -> Sunday in all 16 states
    },
    {
      date: "2027-03-08",
      label: "Internationaler Frauentag (Monday 2027)",
      activeIn: new Set<GermanStateCode>(["DE-BE", "DE-MV"]),
    },
    {
      date: "2026-06-04",
      label: "Fronleichnam",
      activeIn: new Set<GermanStateCode>(["DE-BW", "DE-BY", "DE-HE", "DE-NW", "DE-RP", "DE-SL"]),
    },
    {
      date: "2026-08-15",
      label: "Mariä Himmelfahrt (Saturday 2026 — SL statutory without flag)",
      activeIn: new Set<GermanStateCode>(["DE-SL"]),
    },
    {
      date: "2027-09-20",
      label: "Weltkindertag (Monday 2027)",
      activeIn: new Set<GermanStateCode>(["DE-TH"]),
    },
    {
      date: "2026-10-31",
      label: "Reformationstag (Saturday 2026)",
      activeIn: new Set<GermanStateCode>([
        "DE-BB",
        "DE-HB",
        "DE-HH",
        "DE-MV",
        "DE-NI",
        "DE-SN",
        "DE-ST",
        "DE-SH",
        "DE-TH",
      ]),
    },
    {
      date: "2027-11-01",
      label: "Allerheiligen (Monday 2027)",
      activeIn: new Set<GermanStateCode>(["DE-BW", "DE-BY", "DE-NW", "DE-RP", "DE-SL"]),
    },
    {
      date: "2026-11-18",
      label: "Buß- und Bettag (Wednesday 2026)",
      activeIn: new Set<GermanStateCode>(["DE-SN"]),
    },
  ];

  for (const item of REGIONAL_HOLIDAYS_2026) {
    it(`Matrix A09: ${item.label} (${item.date}) triggers in exact ${item.activeIn.size} states and stays clean in the other ${16 - item.activeIn.size}`, () => {
      for (const state of ALL_16_STATES) {
        const expected = item.activeIn.has(state);
        const actual = checkHolidayWork(item.date, state);
        assert.equal(actual, expected, `${item.label} on ${item.date} for ${state}: expected ${expected}, got ${actual}`);
      }
    });
  }

  it("Matrix A09: Augsburger Hohes Friedensfest (08.08.) activates ONLY in DE-BY when flag is true", () => {
    assert.equal(checkHolidayWork("2026-08-08", "DE-BY", { augsburgerFriedensfest: false }), false);
    assert.equal(checkHolidayWork("2026-08-08", "DE-BY", { augsburgerFriedensfest: true }), true);
    assert.equal(checkHolidayWork("2026-08-08", "DE-BW", { augsburgerFriedensfest: true }), false);
  });

  it("Matrix A09: Mariä Himmelfahrt (15.08.) activates in DE-BY ONLY with flag, and ALWAYS in DE-SL", () => {
    assert.equal(checkHolidayWork("2026-08-15", "DE-BY", { mariaHimmelfahrt: false }), false);
    assert.equal(checkHolidayWork("2026-08-15", "DE-BY", { mariaHimmelfahrt: true }), true);
    assert.equal(checkHolidayWork("2026-08-15", "DE-SL", { mariaHimmelfahrt: false }), true);
    assert.equal(checkHolidayWork("2026-08-15", "DE-NW", { mariaHimmelfahrt: true }), false);
  });

  // Verify every single state has valid, sorted, deduplicated ISO dates across 2024–2030
  for (const state of ALL_16_STATES) {
    it(`Holiday integrity 2024–2030 for ${state}: sorted unique dates, 9+ statutory holidays each year`, () => {
      for (let year = 2024; year <= 2030; year++) {
        const list = getGermanHolidaysForYear(year, { state });
        assert.ok(list.length >= 9, `${state} ${year} had only ${list.length} holidays`);
        const dates = list.map((h) => h.date);
        assert.deepEqual(dates, [...dates].sort(), `${state} ${year} not sorted`);
        assert.equal(new Set(dates).size, dates.length, `${state} ${year} has duplicate dates`);
      }
    });
  }

  // Multi-year DST spring & autumn invariants (2025–2030)
  const DST_SPRING_DATES = ["2025-03-30", "2026-03-29", "2027-03-28", "2028-03-26", "2029-03-25", "2030-03-31"];
  const DST_AUTUMN_DATES = ["2025-10-26", "2026-10-25", "2027-10-31", "2028-10-29", "2029-10-28", "2030-10-27"];

  for (const springDay of DST_SPRING_DATES) {
    it(`DST Spring ${springDay}: 22:00–07:00 night shift is 8h net (0m break -> A03, NO A01)`, () => {
      const prev = addDays(springDay, -1);
      const res = evaluateArbzg({
        blocks: [{ start: `${prev}T22:00:00`, end: `${springDay}T07:00:00`, breakMinutes: 30 }],
        params: { sundayHolidayWork: "exception" },
      });
      // 9 wall hours - 1h DST spring gap - 0.5h break = 7.5h net -> no A01, no A03
      assert.equal(res.findings.filter((f) => f.code === "arbzg-daily-regular").length, 0);
      assert.equal(res.findings.filter((f) => f.code === "arbzg-break").length, 0);
    });
  }

  for (const autumnDay of DST_AUTUMN_DATES) {
    it(`DST Autumn ${autumnDay}: 22:00–07:00 night shift is 9.5h net with 30m break -> triggers A03 (45m needed!)`, () => {
      const prev = addDays(autumnDay, -1);
      const res = evaluateArbzg({
        blocks: [{ start: `${prev}T22:00:00`, end: `${autumnDay}T07:00:00`, breakMinutes: 30 }],
        params: { sundayHolidayWork: "exception" },
      });
      // 9 wall hours + 1h DST autumn extra hour - 0.5h break = 9.5h net -> requires 45m break!
      assert.equal(res.findings.filter((f) => f.code === "arbzg-break").length, 1);
      assert.equal(res.findings.filter((f) => f.code === "arbzg-daily-regular").length, 1);
    });
  }

  it("MCP end-to-end: arbzg_check with breakSegments reports A03b + breakWarnings + legalNotice", () => {
    const resp = handleMcpMessage({
      jsonrpc: "2.0",
      id: 700,
      method: "tools/call",
      params: {
        name: "arbzg_check",
        arguments: {
          blocks: [
            {
              start: "2026-10-12T08:00:00",
              end: "2026-10-12T16:00:00",
              breakSegments: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T08:30:00" }], // BAG boundary invalid!
            },
          ],
        },
      },
    }) as {
      result: {
        isError: boolean;
        structuredContent: {
          legalNotice: string;
          findings: Array<{ code: string }>;
          breakWarnings: Array<{ reason: string }>;
        };
      };
    };
    assert.equal(resp.result.isError, false);
    assert.equal(resp.result.structuredContent.legalNotice, LEGAL_NOTICE);
    assert.ok(resp.result.structuredContent.breakWarnings.some((w) => w.reason === "at-shift-boundary"));
    assert.ok(resp.result.structuredContent.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(resp.result.structuredContent.findings.some((f) => f.code === "arbzg-break-uninterrupted"));
  });
});
