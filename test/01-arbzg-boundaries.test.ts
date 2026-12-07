import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, evaluateArbzg, LEGAL_NOTICE, type WorkBlockInput } from "../src/index.ts";

function shift(
  day: string,
  startH: number | readonly [number, number] | readonly [number, number, number],
  endH: number | readonly [number, number] | readonly [number, number, number],
  breakMinutes = 0,
  name = "Frühschicht",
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

describe("01 · ArbZG Core Boundaries: A01, A02, A03, A03b, A04, P01, P00", () => {
  // -- A01 & A02 (§ 3 ArbZG) ---------------------------------------------------------------------
  it("A01: 07:30:00 net produces 0 findings", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, 14, 30)] });
    assert.equal(res.findings.length, 0);
    assert.equal(res.summary.compliantTechnicalPrecheck, true);
    assert.equal(res.legalNotice, LEGAL_NOTICE);
  });

  it("A01: exactly 08:00:00 net produces 0 findings", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [14, 30], 30)] });
    assert.equal(res.findings.length, 0);
  });

  it("A01: 08:00:01 net triggers arbzg-daily-regular (§ 3 S. 1 ArbZG)", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [14, 30, 1], 30, "Frühschicht", "f")] });
    const hit = res.findings.find((f) => f.code === "arbzg-daily-regular")!;
    assert.equal(hit.severity, "warning");
    assert.equal(hit.norm, "§ 3 S. 1 ArbZG");
    assert.equal(hit.context.net_seconds, 28801);
    assert.equal(hit.intrinsic, true);
  });

  it("A01: 08:45:00 net matches exact zeitstrom details wording", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [15, 30], 45, "Frühschicht", "f")] });
    const hit = res.findings.find((f) => f.code === "arbzg-daily-regular")!;
    assert.equal(
      hit.details,
      "Frühschicht am Mo 12.10.: 8,75 h Arbeitszeit. Mehr als 8 h am Tag sind nur zulässig, wenn der Durchschnitt über 24 Wochen bei höchstens 8 h pro Werktag bleibt (§ 3 ArbZG).",
    );
  });

  it("A01: averaging period 6m reflected in wording", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 6, [15, 30], 45)],
      params: { arbzgAveragingPeriod: "6m" },
    });
    assert.match(res.findings[0]!.details, /über 6 Kalendermonate bei/);
  });

  it("A01/A02: exactly 10:00:00 net triggers ONLY A01 (warning), NOT A02 (blocker)", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [16, 45], 45)] });
    assert.deepEqual(
      res.findings.map((f) => f.code),
      ["arbzg-daily-regular"],
    );
    assert.equal(res.summary.blockers, 0);
  });

  it("A02: 10:00:01 net triggers ONLY A02 (blocker), A01 yields", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [16, 45, 1], 45)] });
    assert.deepEqual(
      res.findings.map((f) => f.code),
      ["arbzg-daily-max"],
    );
    assert.equal(res.findings[0]!.severity, "blocker");
    assert.equal(res.findings[0]!.norm, "§ 3 S. 2 ArbZG");
    assert.equal(res.findings[0]!.title, "Mehr als 10 Stunden am Tag");
  });

  it("A02: multi-block 15h day uses plural zeitstrom wording and intrinsic=false", () => {
    const res = evaluateArbzg({
      blocks: [shift(WED, 6, 14, 30, "Frühschicht", "f"), shift(WED, 14, 22, 30, "Spätschicht", "s")],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-daily-max")!;
    assert.equal(hit.intrinsic, false);
    assert.equal(hit.subjectShiftId, "s");
    assert.equal(
      hit.details,
      "Frühschicht und Spätschicht am Mi 14.10. ergeben zusammen 15 h Arbeitszeit (06:00–22:00). Erlaubt sind höchstens 10 h am Tag (§ 3 ArbZG).",
    );
  });

  it("A02: single 11h shift has intrinsic=true and singular wording", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [17, 30], 45)] });
    const hit = res.findings.find((f) => f.code === "arbzg-daily-max")!;
    assert.equal(hit.intrinsic, true);
    assert.match(hit.details, /^Die Frühschicht am Mo 12\.10\. hat 10,75 h Arbeitszeit/);
  });

  it("A02: custom maxDailyHours=12 allows 11h (only A01) and blocks 12h+1s", () => {
    const r11 = evaluateArbzg({
      blocks: [shift(MON, 6, [17, 45], 45)],
      params: { maxDailyHours: 12 },
    });
    assert.deepEqual(
      r11.findings.map((f) => f.code),
      ["arbzg-daily-regular"],
    );
    const r1201 = evaluateArbzg({
      blocks: [shift(MON, 6, [18, 45, 1], 45)],
      params: { maxDailyHours: 12 },
    });
    assert.equal(r1201.findings[0]!.code, "arbzg-daily-max");
    assert.equal(r1201.findings[0]!.title, "Mehr als 12 Stunden am Tag");
  });

  it("A02: custom strict maxDailyHours=7 blocks 07:00:01 without triggering A01", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 6, [13, 30, 1], 30)],
      params: { maxDailyHours: 7 },
    });
    assert.deepEqual(
      res.findings.map((f) => f.code),
      ["arbzg-daily-max"],
    );
  });

  it("A02: two shifts on same day separated by >= 11h split into 2 separate duties", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 0, 6, 0, "Nacht", "a"), shift(MON, 17, 23, 0, "Abend", "b")],
    });
    assert.equal(res.findings.filter((f) => f.code === "arbzg-daily-max").length, 0);
    assert.equal(res.findings.filter((f) => f.code === "arbzg-rest-period").length, 0);
  });

  // -- A03 & A03b (§ 4 ArbZG) --------------------------------------------------------------------
  it("A03: exactly 06:00:00 net requires 0 min break", () => {
    assert.equal(evaluateArbzg({ blocks: [shift(MON, 6, 12, 0)] }).findings.length, 0);
  });

  it("A03: 06:00:01 net with 0 min break triggers A03 (30 min required)", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [12, 0, 1], 0)] });
    const hit = res.findings.find((f) => f.code === "arbzg-break")!;
    assert.equal(hit.norm, "§ 4 ArbZG");
    assert.equal(hit.context.required_break_seconds, 1800);
    assert.equal(hit.context.break_seconds, 0);
  });

  it("A03: 06:00:01 net with 29m59s break triggers A03", () => {
    const res = evaluateArbzg({
      blocks: [{ start: `${MON}T06:00:00`, end: `${MON}T12:30:00`, breakSeconds: 1799 }],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), true);
  });

  it("A03: 06:00:01 net with exact 30m00s break passes", () => {
    const res = evaluateArbzg({
      blocks: [{ start: `${MON}T06:00:00`, end: `${MON}T12:30:01`, breakSeconds: 1800 }],
    });
    assert.equal(res.findings.length, 0);
  });

  it("A03: exactly 09:00:00 net with 30 min break passes A03 (only A01 warning)", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [15, 30], 30)] });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), false);
    assert.equal(res.findings.some((f) => f.code === "arbzg-daily-regular"), true);
  });

  it("A03: 09:00:01 net with 30 min break triggers A03 (45 min required)", () => {
    const res = evaluateArbzg({ blocks: [shift(MON, 6, [15, 30, 1], 30)] });
    const hit = res.findings.find((f) => f.code === "arbzg-break")!;
    assert.equal(hit.context.required_break_seconds, 2700);
  });

  it("A03: 09:00:01 net with 44m59s break triggers A03", () => {
    const res = evaluateArbzg({
      blocks: [{ start: `${MON}T06:00:00`, end: `${MON}T15:45:00`, breakSeconds: 2699 }],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), true);
  });

  it("A03: 09:00:01 net with exact 45m00s break passes A03", () => {
    const res = evaluateArbzg({
      blocks: [{ start: `${MON}T06:00:00`, end: `${MON}T15:45:01`, breakSeconds: 2700 }],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), false);
  });

  it("A03: breakToleranceSeconds=30 (zeitstrom monthly report mode) allows 29m30s, blocks 29m29s", () => {
    const ok = evaluateArbzg({
      blocks: [{ start: `${MON}T06:00:00`, end: `${MON}T13:00:00`, breakSeconds: 1770 }],
      params: { breakToleranceSeconds: 30 },
    });
    assert.equal(ok.findings.some((f) => f.code === "arbzg-break"), false);

    const bad = evaluateArbzg({
      blocks: [{ start: `${MON}T06:00:00`, end: `${MON}T13:00:00`, breakSeconds: 1769 }],
      params: { breakToleranceSeconds: 30 },
    });
    assert.equal(bad.findings.some((f) => f.code === "arbzg-break"), true);
  });

  it("A03 § 4 S. 2: split gap of exactly 15m00s counts (+15m block break = 30m)", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 6, 10, 15), shift(MON, [10, 15], [13, 30], 0)],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), false);
  });

  it("A03 § 4 S. 2: split gap of 14m59s does NOT count", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 6, 10, 15), shift(MON, [10, 14, 59], [13, 30], 0)],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-break")!;
    assert.equal(hit.context.break_seconds, 900);
  });

  it("A03 § 4 S. 2: scalar breakMinutes < 15 on block is ignored & warned (cannot sum 10m + 20m gap)", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 8, 12, 10), shift(MON, [12, 20], [15, 30], 0)],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-break")!;
    assert.equal(hit.context.break_seconds, 1200);
    assert.equal(res.breakWarnings.length, 1);
    assert.equal(res.breakWarnings[0]!.reason, "under-15-minutes");
  });

  it("A03 § 4 S. 2: 3 blocks with 10m scalar break each yield 0 qualifying break", () => {
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 6, [8, 30], 10, "A", "a"),
        shift(MON, [8, 35], [11, 5], 10, "B", "b"),
        shift(MON, [11, 10], [13, 40], 10, "C", "c"),
      ],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-break")!;
    assert.equal(hit.context.break_seconds, 0);
  });

  it("A03 § 4 S. 2: 5h gap between morning & afternoon shift satisfies break", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 7, 11, 0), shift(MON, 16, 20, 0)],
    });
    assert.equal(res.findings.length, 0);
  });

  it("A03 breakSegments: 2x15m passes, 3x14m fails", () => {
    const ok = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T06:00:00`,
          end: `${MON}T14:00:00`,
          breakSegments: [
            { start: `${MON}T09:00:00`, end: `${MON}T09:15:00` },
            { start: `${MON}T12:00:00`, end: `${MON}T12:15:00` },
          ],
        },
      ],
    });
    assert.equal(ok.findings.length, 0);

    const fail = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T06:00:00`,
          end: `${MON}T14:00:00`,
          breakSegments: [
            { start: `${MON}T08:00:00`, end: `${MON}T08:14:00` },
            { start: `${MON}T10:00:00`, end: `${MON}T10:14:00` },
            { start: `${MON}T12:00:00`, end: `${MON}T12:14:00` },
          ],
        },
      ],
    });
    assert.equal(fail.findings.some((f) => f.code === "arbzg-break"), true);
    assert.equal(fail.findings.some((f) => f.code === "arbzg-break-uninterrupted"), true);
    assert.equal(fail.breakWarnings.filter((w) => w.reason === "under-15-minutes").length, 3);
  });

  it("A03 breakSegments: contiguous 10m + 10m merge into valid 20m break", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T06:00:00`,
          end: `${MON}T13:30:00`,
          breakSegments: [
            { start: `${MON}T09:00:00`, end: `${MON}T09:10:00` },
            { start: `${MON}T09:10:00`, end: `${MON}T09:20:00` },
            { start: `${MON}T11:30:00`, end: `${MON}T11:45:00` },
          ],
        },
      ],
    });
    assert.equal(res.findings.length, 0);
  });

  it("A03 BAG boundary rule: break at shift start (08:00–08:30) is NOT a valid § 4 break", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T08:00:00`,
          end: `${MON}T15:00:00`,
          breakSegments: [{ start: `${MON}T08:00:00`, end: `${MON}T08:30:00` }],
        },
      ],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), true);
    assert.equal(res.findings.some((f) => f.code === "arbzg-break-uninterrupted"), true);
    assert.equal(res.breakWarnings.some((w) => w.reason === "at-shift-boundary"), true);
  });

  it("A03 BAG boundary rule: break at shift end (14:45–15:00) is NOT a valid § 4 break", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T08:00:00`,
          end: `${MON}T15:00:00`,
          breakSegments: [
            { start: `${MON}T11:00:00`, end: `${MON}T11:15:00` },
            { start: `${MON}T14:45:00`, end: `${MON}T15:00:00` },
          ],
        },
      ],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-break")!;
    assert.equal(hit.context.break_seconds, 900);
    assert.equal(res.breakWarnings.some((w) => w.reason === "at-shift-boundary"), true);
  });

  it("A03 breakSegments: outside-block and invalid-range segments emit breakWarnings and are ignored", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T08:00:00`,
          end: `${MON}T15:00:00`,
          breakSegments: [
            { start: `${MON}T07:30:00`, end: `${MON}T08:15:00` },
            { start: `${MON}T12:00:00`, end: `${MON}T11:45:00` },
          ],
        },
      ],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), true);
    assert.ok(res.breakWarnings.some((w) => w.reason === "outside-block"));
    assert.ok(res.breakWarnings.some((w) => w.reason === "invalid-range"));
  });

  it("A03b: explicit empty breakSegments: [] triggers BOTH A03 and A03b for 08:00–16:00", () => {
    const res = evaluateArbzg({
      blocks: [{ start: `${MON}T08:00:00`, end: `${MON}T16:00:00`, breakSegments: [] }],
    });
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(res.findings.some((f) => f.code === "arbzg-break-uninterrupted"));
  });

  it("A03b: exact 06:00:00 before 30m break passes, 06:00:01 triggers A03b", () => {
    const ok = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T06:00:00`,
          end: `${MON}T14:30:00`,
          breakSegments: [{ start: `${MON}T12:00:00`, end: `${MON}T12:30:00` }],
        },
      ],
    });
    assert.equal(ok.findings.length, 0);

    const fail = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T06:00:00`,
          end: `${MON}T14:30:00`,
          breakSegments: [{ start: `${MON}T12:00:01`, end: `${MON}T12:30:01` }],
        },
      ],
    });
    assert.equal(fail.findings.filter((f) => f.code === "arbzg-break-uninterrupted").length, 1);
  });

  it("A03/A03b § 4 S. 2 consistency: 08:00–14:05 with rejected 10m pause cannot push net time <=6h (both A03 and A03b fire)", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: `${MON}T08:00:00`,
          end: `${MON}T14:05:00`,
          breakSegments: [{ start: `${MON}T11:00:00`, end: `${MON}T11:10:00` }],
        },
      ],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(res.findings.some((f) => f.code === "arbzg-break-uninterrupted"));
    assert.ok(res.breakWarnings.some((w) => w.reason === "under-15-minutes"));
  });

  it("A03b multi-block duty: 08:00–11:30 + 10m gap + 11:40–14:40 + 35m gap + 15:15–16:15 triggers A03b (6.5h without >=15m break)", () => {
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 8, [11, 30], 0, "Teil 1", "p1"),
        shift(MON, [11, 40], [14, 40], 0, "Teil 2", "p2"),
        shift(MON, [15, 15], [16, 15], 0, "Teil 3", "p3"),
      ],
    });
    assert.equal(res.findings.some((f) => f.code === "arbzg-break"), false);
    assert.equal(res.findings.some((f) => f.code === "arbzg-break-uninterrupted"), true);
  });

  it("A03b can be disabled via checkUninterruptedSixHours=false", () => {
    const res = evaluateArbzg({
      checkUninterruptedSixHours: false,
      blocks: [
        {
          start: `${MON}T06:00:00`,
          end: `${MON}T14:30:00`,
          breakSegments: [{ start: `${MON}T12:30:00`, end: `${MON}T13:00:00` }],
        },
      ],
    });
    assert.equal(res.findings.length, 0);
  });

  // -- A04 (§ 5 Abs. 1 ArbZG) --------------------------------------------------------------------
  it("A04: exactly 11:00:00 rest passes", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 14, 22, 30), shift(TUE, 9, 17, 30)],
    });
    assert.equal(res.findings.length, 0);
  });

  it("A04: 10:59:59 rest triggers blocker with missing_seconds=1", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 14, 22, 30, "Spät", "s1"), shift(TUE, [8, 59, 59], 17, 30, "Früh", "f1")],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-rest-period")!;
    assert.equal(hit.norm, "§ 5 Abs. 1 ArbZG");
    assert.equal(hit.context.rest_seconds, 39599);
    assert.equal(hit.context.missing_seconds, 1);
  });

  it("A04: 0s rest (night 22–06 -> early 06–14) triggers A04 with rest_seconds=0", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 22, 6, 30, "Nachtschicht"), shift(TUE, 6, 14, 30, "Frühschicht")],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-rest-period")!;
    assert.equal(hit.context.rest_seconds, 0);
    assert.equal(
      hit.details,
      "Die Nachtschicht am Mo 12.10. endet um 06:00, die Frühschicht am Di 13.10. beginnt um 06:00 – 0 h Ruhezeit statt mindestens 11 h (§ 5 ArbZG).",
    );
  });

  it("A04: reducedRestPeriod=enabled allows 10:00:00 for A04 and blocks 09:59:59 with required=36000", () => {
    const ok = evaluateArbzg({
      blocks: [shift(MON, 14, 22, 30), shift(TUE, 8, 16, 30)],
      params: { reducedRestPeriod: "enabled" },
    });
    assert.equal(ok.findings.some((f) => f.code === "arbzg-rest-period"), false);

    const bad = evaluateArbzg({
      blocks: [shift(MON, 14, 22, 30), shift(TUE, [7, 59, 59], 16, 30)],
      params: { reducedRestPeriod: "enabled" },
    });
    const hit = bad.findings.find((f) => f.code === "arbzg-rest-period")!;
    assert.equal(hit.context.required_seconds, 36000);
    assert.equal(hit.context.missing_seconds, 1);
    assert.equal(hit.context.reduced_rest_enabled, true);
  });

  it("A04: stricter restPeriodHours=12 blocks 11h rest", () => {
    const res = evaluateArbzg({
      blocks: [shift(MON, 14, 22, 30), shift(TUE, 9, 17, 30)],
      params: { restPeriodHours: 12 },
    });
    const hit = res.findings.find((f) => f.code === "arbzg-rest-period")!;
    assert.equal(hit.context.required_seconds, 43200);
  });

  it("A04: latest end across previous duties counts (not last-starting)", () => {
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 22, 12, 30, "Nachtschicht", "n"),
        shift(TUE, 5, 8, 0, "Früh", "e"),
        shift(TUE, 20, 23, 0, "Spätschicht", "s"),
      ],
    });
    const hit = res.findings.find((f) => f.code === "arbzg-rest-period")!;
    assert.equal(hit.context.previous_shift_id, "n");
    assert.equal(hit.context.next_shift_id, "s");
    assert.equal(hit.context.rest_seconds, 8 * 3600);
  });

  it("A04: across month boundary 31.10. -> 01.11.", () => {
    const res = evaluateArbzg({
      blocks: [shift("2026-10-31", 14, 22, 30), shift("2026-11-01", 6, 14, 30)],
      params: { sundayHolidayWork: "exception" },
    });
    const hit = res.findings.find((f) => f.code === "arbzg-rest-period")!;
    assert.equal(hit.date, "2026-11-01");
  });

  // -- P01 Overlap & P00 Zero-Duration -----------------------------------------------------------
  it("P01: cross-midnight overlapping shifts trigger plan-overlap blocker (no false green!)", () => {
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 22, 6, 30, "Nacht", "n1"),
        shift(TUE, 4, 12, 30, "Früh", "f1"),
      ],
    });
    const hit = res.findings.find((f) => f.code === "plan-overlap")!;
    assert.equal(hit.severity, "blocker");
    assert.equal(hit.context.overlap_seconds, 7200);
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.equal(res.findings.some((f) => f.code === "arbzg-rest-period"), false);
  });

  it("P01: duplicate identical block on same day triggers plan-overlap AND does not double-deduct break!", () => {
    const res = evaluateArbzg({
      blocks: [
        shift(MON, 7, 17, 30, "Tag", "d1"),
        shift(MON, 7, 17, 30, "Tag", "d2"),
      ],
    });
    assert.ok(res.findings.some((f) => f.code === "plan-overlap"));
    // 10h gross - 30m break (not 60m!) = 9.5h net -> MUST STILL trigger A03 (needs 45m) & A01!
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(res.findings.some((f) => f.code === "arbzg-daily-regular"));
  });

  it("P00: zero-duration block (start === end) warns cleanly without ghost Sunday/holiday hits", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-18T08:00:00", end: "2026-10-18T08:00:00", name: "Fehlstempel" }],
    });
    assert.deepEqual(
      res.findings.map((f) => f.code),
      ["zero-duration-block"],
    );
  });
});
