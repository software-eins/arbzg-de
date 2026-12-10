import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  evaluateArbzg,
  handleMcpMessage,
  LEGAL_NOTICE,
  validateDatevExport,
} from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_CLI = path.join(REPO_ROOT, "dist", "cli.js");
const CRLF = "\r\n";

function runCli(args: string[], input?: string) {
  return spawnSync(process.execPath, [DIST_CLI, ...args], {
    input,
    encoding: "utf8",
    maxBuffer: 20_000_000,
  });
}

describe("08 · Astra Red-Team Regressions (All 18 Pre-Release Audit Findings)", () => {
  // -- 1. Country code trimming & strict DE-only gate --------------------------------------------
  it("Finding 1a: country 'DE ' (trailing space) trims to DE and blocks 14h shift without break", () => {
    const res = evaluateArbzg({
      country: "DE ",
      blocks: [{ start: "2026-10-12T06:00:00", end: "2026-10-12T20:00:00" }],
    });
    assert.equal(res.country, "DE");
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.ok(res.findings.some((f) => f.code === "arbzg-daily-max"));
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
  });

  it("Finding 1b: country ' de ' lowercase + whitespace trims cleanly to DE", () => {
    const res = evaluateArbzg({
      country: " de ",
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:30:00", breakMinutes: 30 }],
    });
    assert.equal(res.country, "DE");
    assert.equal(res.summary.compliantTechnicalPrecheck, true);
  });

  it("Finding 1c: unsupported countries ('AT', 'CH', '') throw explicit error instead of false green", () => {
    for (const country of ["AT", "CH", "FR", "   "]) {
      assert.throws(
        () =>
          evaluateArbzg({
            country,
            blocks: [{ start: "2026-10-12T06:00:00", end: "2026-10-12T20:00:00" }],
          }),
        /Unsupported country/i,
      );
    }
  });

  // -- 2. Rejected < 15 min break cannot evade > 6 h threshold -----------------------------------
  it("Finding 2a: 08:00–14:10 with rejected 10m breakSegment MUST fail A03 & A03b (never green!)", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T08:00:00",
          end: "2026-10-12T14:10:00",
          breakSegments: [{ start: "2026-10-12T11:00:00", end: "2026-10-12T11:10:00" }],
        },
      ],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(res.findings.some((f) => f.code === "arbzg-break-uninterrupted"));
    assert.ok(res.breakWarnings.some((w) => w.reason === "under-15-minutes"));
  });

  it("Finding 2b: 08:00–14:10 with rejected 10m scalar breakMinutes MUST fail A03 (never green!)", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T14:10:00", breakMinutes: 10 }],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(res.breakWarnings.some((w) => w.reason === "under-15-minutes"));
  });

  it("Finding 2c: 08:00–14:20 with BAG-rejected shift-start break 08:00–08:30 MUST fail A03 & A03b", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T08:00:00",
          end: "2026-10-12T14:20:00",
          breakSegments: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T08:30:00" }],
        },
      ],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.ok(res.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(res.breakWarnings.some((w) => w.reason === "at-shift-boundary"));
  });

  // -- 3. Maternity protection starting mid-night-shift ------------------------------------------
  it("Finding 3a: maternity validFrom=2026-02-27 catches cross-midnight night shift 2026-02-26T23:30–2026-02-27T01:00 (M04)", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-02-26T23:30:00", end: "2026-02-27T01:00:00" }],
      protections: [{ kind: "maternity", validFrom: "2026-02-27" }],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    const hit = res.findings.find((f) => f.code === "muschg-night");
    assert.ok(hit, "Expected muschg-night when maternity starts at 00:00 mid-shift");
    assert.equal(hit.date, "2026-02-27");
  });

  it("Finding 3b: maternity validFrom=2026-02-26 emits exactly ONE M04 finding (no duplicate across midnight)", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-02-26T23:30:00", end: "2026-02-27T01:00:00" }],
      protections: [{ kind: "maternity", validFrom: "2026-02-26" }],
    });
    assert.equal(res.findings.filter((f) => f.code === "muschg-night").length, 1);
  });

  it("Finding 3c: maternity validFrom=2026-02-27 catches >8.5h cross-midnight shift in M01 too", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-02-26T20:00:00", end: "2026-02-27T06:00:00", breakMinutes: 45 }],
      protections: [{ kind: "maternity", validFrom: "2026-02-27" }],
    });
    assert.ok(res.findings.some((f) => f.code === "muschg-daily"));
    assert.ok(res.findings.some((f) => f.code === "muschg-night"));
  });

  // -- 4. Incomplete protection records rejected strictly ----------------------------------------
  it("Finding 4a: { kind: 'youth' } without birthDate throws validation error", () => {
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [{ start: "2026-03-02T21:00:00", end: "2026-03-02T22:00:00" }],
          protections: [{ kind: "youth" }],
        }),
      /birthDate/i,
    );
  });

  it("Finding 4b: { kind: 'maternity' } without validFrom throws validation error", () => {
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [{ start: "2026-03-02T21:00:00", end: "2026-03-02T22:00:00" }],
          protections: [{ kind: "maternity" }],
        }),
      /validFrom/i,
    );
  });

  it("Finding 4c: reversed consent date range on maternity protection throws error", () => {
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          protections: [
            {
              kind: "maternity",
              validFrom: "2026-01-01",
              consentNight20To22From: "2026-12-31",
              consentNight20To22To: "2026-01-01",
            },
          ],
        }),
      /consentNight20To22From/i,
    );
  });

  // -- 5. Midnight split invariance (A04, A07, C01) ----------------------------------------------
  it("Finding 5a: 20:00–00:00 + 00:00–02:00 merges into 1 duty (NO false A04 rest violation!)", () => {
    const unsplit = evaluateArbzg({
      blocks: [{ start: "2026-10-12T20:00:00", end: "2026-10-13T02:00:00" }],
    });
    const split = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T20:00:00", end: "2026-10-13T00:00:00" },
        { start: "2026-10-13T00:00:00", end: "2026-10-13T02:00:00" },
      ],
    });
    assert.deepEqual(
      split.findings.map((f) => f.code),
      unsplit.findings.map((f) => f.code),
    );
    assert.equal(split.summary.compliantTechnicalPrecheck, true);
  });

  it("Finding 5b: KW 53 -> KW 01 cross-week Sunday night shift yields IDENTICAL A07 + C01 whether split or unsplit", () => {
    const wdays = [5, 6, 7, 8, 9].map((n) => ({
      start: `2021-01-0${n}T08:00:00`,
      end: `2021-01-0${n}T17:15:00`,
      breakMinutes: 30,
    }));
    const bsegs = [{ start: "2021-01-04T02:00:00", end: "2021-01-04T02:30:00" }];
    const unsplit = evaluateArbzg({
      blocks: [{ start: "2021-01-03T22:00:00", end: "2021-01-04T06:00:00", breakSegments: bsegs }, ...wdays],
      params: { maxWeeklyHours: 48 },
    });
    const split = evaluateArbzg({
      blocks: [
        { start: "2021-01-03T22:00:00", end: "2021-01-04T00:00:00" },
        { start: "2021-01-04T00:00:00", end: "2021-01-04T06:00:00", breakSegments: bsegs },
        ...wdays,
      ],
      params: { maxWeeklyHours: 48 },
    });

    assert.equal(unsplit.findings.some((f) => f.code === "arbzg-rest-period"), false);
    assert.equal(split.findings.some((f) => f.code === "arbzg-rest-period"), false);
    assert.ok(unsplit.findings.some((f) => f.code === "arbzg-weekly"));
    assert.ok(split.findings.some((f) => f.code === "arbzg-weekly"));
    assert.ok(unsplit.findings.some((f) => f.code === "contract-weekly-max"));
    assert.ok(split.findings.some((f) => f.code === "contract-weekly-max"));
    assert.deepEqual(
      unsplit.findings.map((f) => `${f.code}@${f.date}`),
      split.findings.map((f) => `${f.code}@${f.date}`),
    );
  });

  // -- 6. Mixed scalar + explicit breakSegments does not fabricate A03b --------------------------
  it("Finding 6: block 1 with scalar breakMinutes=30 + block 2 with breakSegments: [] emits 0 false A03b", () => {
    const res = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T08:00:00", end: "2026-10-12T15:30:00", breakMinutes: 30 },
        { start: "2026-10-12T15:45:00", end: "2026-10-12T16:15:00", breakSegments: [] },
      ],
    });
    assert.equal(res.findings.filter((f) => f.code === "arbzg-break-uninterrupted").length, 0);
    assert.equal(res.summary.compliantTechnicalPrecheck, true);
  });

  // -- 7. A05 compensation date & A11 Sunday ending at 00:00 -------------------------------------
  it("Finding 7a: A05 long rest (Oct 13 08:00 -> Nov 30 08:00) completes 12h on Oct 13 (NO false A05!)", () => {
    const knownWeeks = [
      "2026-10-12",
      "2026-10-19",
      "2026-10-26",
      "2026-11-02",
      "2026-11-09",
      "2026-11-16",
      "2026-11-23",
      "2026-11-30",
    ];
    const res = evaluateArbzg({
      knownWeeks,
      params: { reducedRestPeriod: "enabled" },
      blocks: [
        { start: "2026-10-12T08:00:00", end: "2026-10-12T16:00:00", breakMinutes: 30 },
        { start: "2026-10-13T02:30:00", end: "2026-10-13T08:00:00" },
        { start: "2026-11-30T08:00:00", end: "2026-11-30T12:00:00" },
      ],
    });
    assert.equal(res.findings.filter((f) => f.code.startsWith("arbzg-rest-reduced")).length, 0);
  });

  it("Finding 7b: Sunday shift ending at 2026-10-12T00:00 does NOT mark Monday as known free substitute day (A11 stays consistent)", () => {
    const end2359 = evaluateArbzg({
      blocks: [{ start: "2026-10-11T18:00:00", end: "2026-10-11T23:59:00" }],
    });
    const end0000 = evaluateArbzg({
      blocks: [{ start: "2026-10-11T18:00:00", end: "2026-10-12T00:00:00" }],
    });
    assert.deepEqual(
      end0000.findings.map((f) => f.code),
      end2359.findings.map((f) => f.code),
    );
    assert.ok(end0000.findings.some((f) => f.code === "arbzg-substitute-rest-day-open"));
  });

  // -- 8. M05 window-invariance & knownWeeks: [] -------------------------------------------------
  it("Finding 8a: M05 Ostersonntag day-window matches full Easter-week window (window-invariant!)", () => {
    const days = ["2026-03-31", "2026-04-01", "2026-04-02", "2026-04-03", "2026-04-04", "2026-04-05"].map((d) => ({
      start: `${d}T09:00:00`,
      end: `${d}T10:00:00`,
    }));
    const opts = {
      knownWeeks: ["2026-03-30"],
      params: { sundayHolidayWork: "exception" as const },
      protections: [{ kind: "maternity" as const, validFrom: "2026-01-01", consentSundayHolidayFrom: "2026-01-01" }],
    };
    const fullWeek = evaluateArbzg({ blocks: days, ...opts });
    const sundayOnly = evaluateArbzg({
      blocks: days,
      ...opts,
      window: { from: "2026-04-05", to: "2026-04-05" },
    });
    assert.ok(fullWeek.findings.some((f) => f.code === "muschg-sunday-holiday" && f.date === "2026-04-05"));
    assert.ok(sundayOnly.findings.some((f) => f.code === "muschg-sunday-holiday" && f.date === "2026-04-05"));
  });

  it("Finding 8b: M05 with knownWeeks: [] does NOT accept an unproven free day as substitute rest day", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-18T09:00:00", end: "2026-10-18T14:00:00" }],
      knownWeeks: [],
      params: { sundayHolidayWork: "exception" },
      protections: [{ kind: "maternity", validFrom: "2026-01-01", consentSundayHolidayFrom: "2026-01-01" }],
    });
    assert.ok(res.findings.some((f) => f.code === "muschg-sunday-holiday"));
  });

  // -- 9. LODAS missing BeraterNr / MandantenNr / [Satzbeschreibung] & --config ------------------
  it("Finding 9: minimal LODAS without BeraterNr, MandantenNr, [Satzbeschreibung] FAILS and enforces --config", () => {
    const minimal = ["[Allgemein]", "Ziel=LODAS", "[Bewegungsdaten]", "101;1000;8"].join(CRLF) + CRLF;
    const res = validateDatevExport(minimal, { expectedConfig: "28547|90909" });
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "lodas-missing-advisor-id"));
    assert.ok(res.issues.some((i) => i.code === "lodas-missing-client-id"));
    assert.ok(res.issues.some((i) => i.code === "lodas-missing-satzbeschreibung"));
    assert.ok(res.issues.some((i) => i.code === "datev-config-mismatch"));
  });

  // -- 10. Large CLI piped JSON (> 64 KB) never truncates ----------------------------------------
  it("Finding 10: CLI datev with 1,200 rows (~180 KB JSON) flushes completely with valid JSON and legalNotice", () => {
    const rows = Array.from({ length: 1200 }, (_, i) => `${1000 + i};1000;8,00`).join(CRLF) + CRLF;
    const r = runCli(["datev", "-"], rows);
    assert.equal(r.status, 0);
    assert.ok(Buffer.byteLength(r.stdout) > 100_000, `Expected >100KB, got ${Buffer.byteLength(r.stdout)}`);
    const parsed = JSON.parse(r.stdout) as { valid: boolean; summary: { dataRows: number }; legalNotice: string };
    assert.equal(parsed.valid, true);
    assert.equal(parsed.summary.dataRows, 1200);
    assert.equal(parsed.legalNotice, LEGAL_NOTICE);
  });

  // -- 11. Official DATEV LuG manufacturer example (Dok. 9231985) --------------------------------
  it("Finding 11: official DATEV LuG manufacturer example (128588;53700;05/2020) passes under both auto and lug", () => {
    const doc = ["128588;53700;05/2020", "47511;3;1;1000;6,20;0,80;;;;Prod4567;BXK3494;"].join(CRLF) + CRLF;
    for (const dialect of ["auto", "lug"] as const) {
      const res = validateDatevExport(doc, { dialect, expectedConfig: "128588|53700" });
      assert.equal(res.dialectDetected, "lug", `Dialect failed for ${dialect}`);
      assert.equal(res.valid, true, `Unexpected issues for ${dialect}: ${JSON.stringify(res.issues)}`);
      assert.equal(res.rows.length, 1);
      assert.equal(res.rows[0]!.personalnummer, "47511");
      assert.equal(res.rows[0]!.lanr, "1000");
      assert.equal(res.rows[0]!.anzahl, 6.2);
      assert.equal(res.rows[0]!.kostenstelle, "Prod4567");
      assert.equal(res.rows[0]!.kostentraeger, "BXK3494");
    }
  });

  // -- 12. LODAS leading-zero bs_nr (01/02/071) & stunden_pro_tag#bwd ----------------------------
  it("Finding 12a: LODAS bs_nr='01' and '02' resolve to hours and amount (not unknown)", () => {
    const doc =
      [
        "[Allgemein]",
        "Ziel=LODAS",
        "BeraterNr=12345",
        "MandantenNr=67890",
        "[Satzbeschreibung]",
        "1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd",
        "[Bewegungsdaten]",
        "1;101;1000;01;100,00",
        "1;101;2000;02;4500,00",
      ].join(CRLF) + CRLF;
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.unit, "hours");
    assert.equal(res.rows[1]!.unit, "amount");
    assert.equal(res.summary.totalsByUnitAndLanr.hours["1000"], 100);
    assert.equal(res.summary.totalsByUnitAndLanr.amount["2000"], 4500);
  });

  it("Finding 12b: LODAS Kalendarium stunden_pro_tag#bwd is recognized as hours column", () => {
    const doc =
      [
        "[Allgemein]",
        "Ziel=LODAS",
        "BeraterNr=12345",
        "MandantenNr=67890",
        "[Satzbeschreibung]",
        "1;u_lod_bwd_kalendarium;pnr#bwd;la_eigene#bwd;stunden_pro_tag#bwd;datum_von#bwd",
        "[Bewegungsdaten]",
        "1;101;1000;8,50;12.10.2026",
      ].join(CRLF) + CRLF;
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.unit, "hours");
    assert.equal(res.rows[0]!.anzahl, 8.5);
  });

  // -- 13. Invalid payroll values no longer slip through -----------------------------------------
  it("Finding 13a: LuG per-row Abrechnungsmonat rejects 02/2026 TagNr=31 even after 01/2026 row", () => {
    const csv = ["PNr;LA;Abrechnungsmonat;TagNr;Stunden", "100;1000;01/2026;01;8", "101;1000;02/2026;31;8"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-day-number" && i.line === 3));
  });

  it("Finding 13b: LODAS invalid Nachberechnungsmonat nb_datum_mm=13/2026 fails with datev-invalid-period", () => {
    const doc =
      [
        "[Allgemein]",
        "Ziel=LODAS",
        "BeraterNr=12345",
        "MandantenNr=67890",
        "[Satzbeschreibung]",
        "21;u_lod_bwd_buchung_nb;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;nb_datum_mm#bwd",
        "[Bewegungsdaten]",
        "21;101;1000;1;8,00;13/2026",
      ].join(CRLF) + CRLF;
    const res = validateDatevExport(doc);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-period"));
  });

  it("Finding 13c: LuG secondary filled value column 'unlesbar' is rejected (never silently skipped)", () => {
    const csv = ["PNr;LA;Stunden;Betrag", "101;1000;8;unlesbar"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-number" && i.column === "betrag"));
  });

  it("Finding 13d: non-numeric expectedHoursByEmployee rejected in library AND CLI", () => {
    const libRes = validateDatevExport("101;1000;8\r\n", {
      expectedHoursByEmployee: { "101": "unbekannt" as unknown as number },
    });
    assert.equal(libRes.valid, false);
    assert.ok(libRes.issues.some((i) => i.code === "datev-invalid-expected-hours"));

    const cliRes = runCli(["datev", "-", "--expected-hours", '{"101":"unbekannt"}'], "101;1000;8\r\n");
    assert.equal(cliRes.status, 1);
    const err = JSON.parse(cliRes.stderr) as { error: string; legalNotice: string };
    assert.equal(err.legalNotice, LEGAL_NOTICE);
    assert.ok(err.error.includes("expected-hours"));
  });

  // -- 14 & 15. MCP validation parity, strict booleans, JSON-RPC 2.0 notifications ---------------
  it("Finding 14 & 15a: MCP rejects invalid dialect 'typo' and string boolean 'false' with isError:true + legalNotice", () => {
    const badDialect = handleMcpMessage({
      jsonrpc: "2.0",
      id: 801,
      method: "tools/call",
      params: { name: "datev_validate", arguments: { content: "101;1000;8", dialect: "typo" } },
    }) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(badDialect.result.isError, true);
    assert.ok(badDialect.result.content[0]!.text.includes(LEGAL_NOTICE));

    const badBool = handleMcpMessage({
      jsonrpc: "2.0",
      id: 802,
      method: "tools/call",
      params: {
        name: "german_holidays",
        arguments: { year: 2026, state: "DE-BY", augsburgerFriedensfest: "false" },
      },
    }) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(badBool.result.isError, true);
    assert.ok(badBool.result.content[0]!.text.includes(LEGAL_NOTICE));
  });

  it("Finding 15b: MCP ignores unknown JSON-RPC 2.0 notifications (no id -> returns null) & attaches legalNotice to error.data", () => {
    assert.equal(
      handleMcpMessage({ jsonrpc: "2.0", method: "notifications/unknown_custom_event" }),
      null,
    );
    const errResp = handleMcpMessage({
      jsonrpc: "2.0",
      id: 803,
      method: "unknown/method",
    }) as { error: { code: number; data: { legalNotice: string } } };
    assert.equal(errResp.error.code, -32601);
    assert.equal(errResp.error.data.legalNotice, LEGAL_NOTICE);
  });

  // -- 16, 17, 18. Packaging prepack, single SKILL.md location & shell quoting -------------------
  it("Findings 16–18: package.json defines prepack, only skills/arbzg-de/SKILL.md exists with quoted --config & pinned MCP version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
      scripts: Record<string, string>;
      files: string[];
      sideEffects?: boolean;
    };
    assert.ok(pkg.scripts.prepack?.includes("build"));
    assert.equal(pkg.sideEffects, false);
    assert.equal(fs.existsSync(path.join(REPO_ROOT, "SKILL.md")), false);
    assert.equal(pkg.files.includes("SKILL.md"), false);

    const nestedSkill = fs.readFileSync(path.join(REPO_ROOT, "skills", "arbzg-de", "SKILL.md"), "utf8");
    assert.ok(nestedSkill.includes("--config '12345|67890'"));
    assert.ok(nestedSkill.includes(`arbzg-de@${pkg.version}`));
    assert.equal(nestedSkill.includes("--config 12345|67890"), false);
  });

  // -- Opus Pre-Release Audit Regressions (B1–B4 + Polish) ---------------------------------------
  it("Opus B1 Repro 2: 07:00–17:55 with 30m+15m+10m breaks counts 10h10m net -> A02 blocker (10m rejected)", () => {
    const res = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T07:00:00",
          end: "2026-10-12T17:55:00",
          breakSegments: [
            { start: "2026-10-12T10:00:00", end: "2026-10-12T10:30:00" },
            { start: "2026-10-12T13:00:00", end: "2026-10-12T13:15:00" },
            { start: "2026-10-12T15:30:00", end: "2026-10-12T15:40:00" },
          ],
        },
      ],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    const a02 = res.findings.find((f) => f.code === "arbzg-daily-max");
    assert.ok(a02, "Expected arbzg-daily-max (A02) blocker for 10h10m net working time");
    assert.equal(a02.severity, "blocker");
    assert.equal(a02.context.net_seconds, 10 * 3600 + 10 * 60);
    assert.ok(res.breakWarnings.some((w) => w.reason === "under-15-minutes"));
  });

  it("Opus B2 Repro 1: single Sunday maternity shift with consent + exception fails M05 (no phantom substitute day)", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-18T08:00:00", end: "2026-10-18T14:00:00" }],
      params: { sundayHolidayWork: "exception" },
      protections: [
        {
          kind: "maternity",
          validFrom: "2026-01-01",
          consentSundayHolidayFrom: "2026-01-01",
        },
      ],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, false);
    assert.ok(res.findings.some((f) => f.code === "muschg-sunday-holiday"));
  });

  it("Opus B2 Boundary: free Monday in single knownWeek with unknown prior Sunday cannot fabricate >=35h rest before Tue 08:00", () => {
    const days = ["2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"].map(
      (d) => ({ start: `${d}T08:00:00`, end: `${d}T14:00:00` }),
    );
    const singleKnownWeek = evaluateArbzg({
      blocks: days,
      knownWeeks: ["2026-10-12"],
      params: { sundayHolidayWork: "exception" },
      protections: [{ kind: "maternity", validFrom: "2026-01-01", consentSundayHolidayFrom: "2026-01-01" }],
    });
    // Mon 00:00 -> Tue 08:00 = 32h < 35h when Sun 2026-10-11 is unknown -> MUST trigger M05!
    assert.ok(singleKnownWeek.findings.some((f) => f.code === "muschg-sunday-holiday"));

    // Once prior week 2026-10-05 is ALSO known (Sun 2026-10-11 free -> >=56h continuous rest), Mon is a proven substitute day!
    const twoKnownWeeks = evaluateArbzg({
      blocks: days,
      knownWeeks: ["2026-10-05", "2026-10-12"],
      params: { sundayHolidayWork: "exception" },
      protections: [{ kind: "maternity", validFrom: "2026-01-01", consentSundayHolidayFrom: "2026-01-01" }],
    });
    assert.equal(twoKnownWeeks.findings.filter((f) => f.code === "muschg-sunday-holiday").length, 0);
  });

  it("Opus B2 Easter double-holiday: when prior week is known, Karfreitag consumes Mon and Ostersonntag STILL fails M05", () => {
    const days = ["2026-03-31", "2026-04-01", "2026-04-02", "2026-04-03", "2026-04-04", "2026-04-05"].map((d) => ({
      start: `${d}T09:00:00`,
      end: `${d}T10:00:00`,
    }));
    const res = evaluateArbzg({
      blocks: days,
      knownWeeks: ["2026-03-23", "2026-03-30"],
      params: { sundayHolidayWork: "exception" },
      protections: [{ kind: "maternity", validFrom: "2026-01-01", consentSundayHolidayFrom: "2026-01-01" }],
    });
    const m05 = res.findings.filter((f) => f.code === "muschg-sunday-holiday");
    assert.equal(m05.length, 1);
    assert.equal(m05[0]!.date, "2026-04-05");
  });

  it("Opus B3 MCP: { kind: 'maternity', from: '2026-01-01' } (wrong field name) fails via MCP with isError + legalNotice", () => {
    const resp = handleMcpMessage({
      jsonrpc: "2.0",
      id: 901,
      method: "tools/call",
      params: {
        name: "arbzg_check",
        arguments: {
          blocks: [{ start: "2026-10-12T21:00:00", end: "2026-10-12T23:00:00" }],
          protections: [{ kind: "maternity", from: "2026-01-01" }],
        },
      },
    }) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(resp.result.isError, true);
    assert.ok(resp.result.content[0]!.text.includes("validFrom"));
    assert.ok(resp.result.content[0]!.text.includes(LEGAL_NOTICE));
  });

  it("Opus B3 MCP: tools/list exposes explicit inputSchema for arbzg_check (incl. protections & params)", () => {
    const resp = handleMcpMessage({ jsonrpc: "2.0", id: 902, method: "tools/list" }) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
    };
    const checkTool = resp.result.tools.find((t) => t.name === "arbzg_check");
    assert.ok(checkTool);
    assert.ok("window" in checkTool.inputSchema.properties);
    assert.ok("protections" in checkTool.inputSchema.properties);
    assert.ok("params" in checkTool.inputSchema.properties);
    assert.ok("customHolidays" in checkTool.inputSchema.properties);
  });

  it("Opus 3.4: multi-block duty 08:00–12:00 + 12:00–16:00 with breakSegment 12:00–12:30 promotes to valid mid-duty break", () => {
    const res = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T08:00:00", end: "2026-10-12T12:00:00" },
        {
          start: "2026-10-12T12:00:00",
          end: "2026-10-12T16:00:00",
          breakSegments: [{ start: "2026-10-12T12:00:00", end: "2026-10-12T12:30:00" }],
        },
      ],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, true);
    assert.equal(res.findings.length, 0);
    assert.equal(res.breakWarnings.length, 0);
  });

  it("Opus 3.4 + Weekly consistency: promoted internal boundary break is ALSO deducted from weekly A07 totals", () => {
    // 6 days x (08:00–12:00 + 12:00–16:30 with 30m break at 12:00–12:30) = 6 x 8h = 48h -> MUST NOT trigger A07!
    const days = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"];
    const blocks = days.flatMap((d) => [
      { start: `${d}T08:00:00`, end: `${d}T12:00:00` },
      {
        start: `${d}T12:00:00`,
        end: `${d}T16:30:00`,
        breakSegments: [{ start: `${d}T12:00:00`, end: `${d}T12:30:00` }],
      },
    ]);
    const res = evaluateArbzg({ blocks });
    assert.equal(res.findings.filter((f) => f.code === "arbzg-weekly").length, 0);
    assert.equal(res.findings.filter((f) => f.code === "arbzg-break").length, 0);
    assert.equal(res.breakWarnings.length, 0);
  });

  it("Opus 4: unrealistic upper bounds on params (maxDailyHours > 24, restPeriodHours > 24, maxWeeklyHoursAverage > 168) throw", () => {
    for (const badParams of [
      { maxDailyHours: 25 },
      { restPeriodHours: 25 },
      { maxWeeklyHoursAverage: 169 },
    ]) {
      assert.throws(
        () =>
          evaluateArbzg({
            blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:00:00", breakMinutes: 30 }],
            params: badParams,
          }),
        /Invalid/,
      );
    }
  });

  it("Opus 4: dist/ contains ZERO source maps (.map) and ZERO private repo path references", () => {
    const distDir = path.join(REPO_ROOT, "dist");
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else out.push(full);
      }
      return out;
    };
    const files = walk(distDir);
    assert.ok(files.length > 0);
    for (const f of files) {
      assert.equal(f.endsWith(".map"), false, `Unexpected map file in dist/: ${f}`);
      const content = fs.readFileSync(f, "utf8");
      assert.equal(content.includes("com-zeitstrom-server"), false, `Private repo name leaked in ${f}`);
      assert.equal(content.includes("timestamps/reviews"), false, `Private path leaked in ${f}`);
      assert.equal(content.includes("api_v2/exporters"), false, `Private path leaked in ${f}`);
    }
  });

  // -- Round-2 Red-Team Regressions (Astra R2 Blockers + Secondary & Opus R2 Blocker + Polish) ---
  it("R2 Blocker 1 (M04 + M01): cross-midnight 26.02 23:30–27.02 01:00 day-window 27.02 fires M04 whether validFrom is 26.02 or 27.02", () => {
    for (const validFrom of ["2026-02-26", "2026-02-27"]) {
      const res = evaluateArbzg({
        blocks: [{ start: "2026-02-26T23:30:00", end: "2026-02-27T01:00:00" }],
        window: { from: "2026-02-27", to: "2026-02-27" },
        protections: [{ kind: "maternity", validFrom }],
      });
      assert.equal(res.summary.compliantTechnicalPrecheck, false, `Expected failure for validFrom=${validFrom}`);
      const m04 = res.findings.find((f) => f.code === "muschg-night");
      assert.ok(m04, `Missing muschg-night for validFrom=${validFrom}`);
      assert.equal(m04.date, "2026-02-27");
    }

    // M01 report date aligns with protected day 2026-02-27 when validFrom=2026-02-27
    const m01Res = evaluateArbzg({
      blocks: [{ start: "2026-02-26T20:00:00", end: "2026-02-27T06:00:00", breakMinutes: 45 }],
      window: { from: "2026-02-27", to: "2026-02-27" },
      protections: [{ kind: "maternity", validFrom: "2026-02-27" }],
    });
    const m01 = m01Res.findings.find((f) => f.code === "muschg-daily");
    assert.ok(m01);
    assert.equal(m01.date, "2026-02-27");
  });

  it("R2 Blocker 2a (Astra + Opus): 10m stamp gap (08:00–11:00 + 11:10–14:10) produces IDENTICAL A03 + A03b + warning as breakSegment", () => {
    const seg = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T08:00:00",
          end: "2026-10-12T14:10:00",
          breakSegments: [{ start: "2026-10-12T11:00:00", end: "2026-10-12T11:10:00" }],
        },
      ],
    });
    const gap = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T08:00:00", end: "2026-10-12T11:00:00" },
        { start: "2026-10-12T11:10:00", end: "2026-10-12T14:10:00" },
      ],
    });
    assert.equal(gap.summary.compliantTechnicalPrecheck, false);
    assert.deepEqual(
      gap.findings.map((f) => f.code),
      seg.findings.map((f) => f.code),
    );
    assert.deepEqual(
      gap.breakWarnings.map((w) => w.reason),
      seg.breakWarnings.map((w) => w.reason),
    );
    assert.ok(gap.findings.some((f) => f.code === "arbzg-break"));
    assert.ok(gap.findings.some((f) => f.code === "arbzg-break-uninterrupted"));
  });

  it("R2 Blocker 2b: continuous 20m break split across block boundary (11:50–12:00 + 12:00–12:10) is recognized identically to unsplit", () => {
    const unsplit = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T08:00:00",
          end: "2026-10-12T16:00:00",
          breakSegments: [
            { start: "2026-10-12T11:50:00", end: "2026-10-12T12:10:00" },
            { start: "2026-10-12T14:00:00", end: "2026-10-12T14:15:00" },
          ],
        },
      ],
    });
    const split = evaluateArbzg({
      blocks: [
        {
          start: "2026-10-12T08:00:00",
          end: "2026-10-12T12:00:00",
          breakSegments: [{ start: "2026-10-12T11:50:00", end: "2026-10-12T12:00:00" }],
        },
        {
          start: "2026-10-12T12:00:00",
          end: "2026-10-12T16:00:00",
          breakSegments: [
            { start: "2026-10-12T12:00:00", end: "2026-10-12T12:10:00" },
            { start: "2026-10-12T14:00:00", end: "2026-10-12T14:15:00" },
          ],
        },
      ],
    });
    assert.equal(unsplit.summary.compliantTechnicalPrecheck, true);
    assert.equal(split.summary.compliantTechnicalPrecheck, true);
    assert.equal(split.findings.length, 0);
    assert.equal(split.breakWarnings.length, 0);
  });

  it("R2 Blocker 3 (M05 unknown week gap): old shift on 29.09 cannot prove 35h rest across unknown week 05.10", () => {
    const days = [13, 14, 15, 16, 17, 18].map((d) => ({
      start: `2026-10-${d}T08:00:00`,
      end: `2026-10-${d}T14:00:00`,
    }));
    const opts = {
      knownWeeks: ["2026-09-28", "2026-10-12"],
      params: { sundayHolidayWork: "exception" as const },
      window: { from: "2026-10-18", to: "2026-10-18" },
      protections: [{ kind: "maternity" as const, validFrom: "2026-01-01", consentSundayHolidayFrom: "2026-01-01" }],
    };
    const withoutOld = evaluateArbzg({ blocks: days, ...opts });
    const withOld = evaluateArbzg({
      blocks: [{ start: "2026-09-29T08:00:00", end: "2026-09-29T14:00:00" }, ...days],
      ...opts,
    });
    assert.ok(withoutOld.findings.some((f) => f.code === "muschg-sunday-holiday"));
    const m05 = withOld.findings.find((f) => f.code === "muschg-sunday-holiday");
    assert.ok(m05, "Old shift before unknown week must NOT suppress M05");
    assert.equal(m05.context.rest_model, "35h-continuous-11h-night-plus-24h-substitute");
  });

  it("R2 Blocker 4 (3-block midnight shift): 21:00–00:00 + 00:00–03:00 + 03:00–07:30 matches unsplit 21:00–07:30 (A02, A03, A13)", () => {
    const unsplit = evaluateArbzg({
      blocks: [{ start: "2026-10-12T21:00:00", end: "2026-10-13T07:30:00" }],
    });
    const split3 = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T21:00:00", end: "2026-10-13T00:00:00" },
        { start: "2026-10-13T00:00:00", end: "2026-10-13T03:00:00" },
        { start: "2026-10-13T03:00:00", end: "2026-10-13T07:30:00" },
      ],
    });
    assert.deepEqual(
      split3.findings.map((f) => `${f.ref}@${f.date}`),
      unsplit.findings.map((f) => `${f.ref}@${f.date}`),
    );
    assert.equal(split3.findings.some((f) => f.ref === "A04"), false);
  });

  it("R2 Blocker 5 (LODAS): empty [Satzbeschreibung] rejected AND Kalendarium stunden_pro_tag=100,00 triggers daily error", () => {
    const emptySchema = [
      "[Allgemein]",
      "Ziel=LODAS",
      "BeraterNr=12345",
      "MandantenNr=67890",
      "[Satzbeschreibung]",
      "[Bewegungsdaten]",
      "101;1000;8",
    ].join(CRLF) + CRLF;
    const emptyRes = validateDatevExport(emptySchema, { expectedConfig: "12345|67890" });
    assert.equal(emptyRes.valid, false);
    assert.ok(emptyRes.issues.some((i) => i.code === "lodas-empty-satzbeschreibung"));

    const kal100 = [
      "[Allgemein]",
      "Ziel=LODAS",
      "BeraterNr=12345",
      "MandantenNr=67890",
      "[Satzbeschreibung]",
      "1;u_lod_bwd_kalendarium;pnr#bwd;la_eigene#bwd;stunden_pro_tag#bwd;datum_von#bwd",
      "[Bewegungsdaten]",
      "1;101;1000;100,00;12.10.2026",
    ].join(CRLF) + CRLF;
    const kalRes = validateDatevExport(kal100, { expectedConfig: "12345|67890" });
    assert.equal(kalRes.valid, false);
    assert.ok(kalRes.issues.some((i) => i.code === "datev-impossible-daily-hours"));
  });

  it("R2 Blocker 6 (DATEV LuG Dok. 9231985 complete manufacturer sample): GR absences, optional LANr with calendar key, Betrag col 7 & 5.650,00 pass under auto & lug", () => {
    const sample = [
      "128588;53700;05/2020",
      "47511;3;1;1000;6,20;0,80;;;;Prod4567;BXK3494;",
      "47511;11;ME;1200;2,00;;;25,60;27,50;Prod4567;BXK3494;",
      "47511;25;GR;;;;;;;;",
      "2005;3;1;;7,50;1,00;;;;;;",
      "1510;;;1000;;;120,00;;;23445;66666;",
      "1;;;2000;;;5.650,00;;;5678;7777;",
    ].join(CRLF) + CRLF;
    for (const dialect of ["auto", "lug"] as const) {
      const res = validateDatevExport(sample, { dialect, expectedConfig: "128588|53700" });
      assert.equal(res.dialectDetected, "lug");
      assert.equal(res.valid, true, `Unexpected errors for ${dialect}: ${JSON.stringify(res.issues)}`);
      assert.equal(res.summary.totalsByUnitAndLanr.amount["2000"], 5650);
    }

    // Header-based LuG CSV with trailing `;` also passes cleanly (Opus v0.1.1 polish)
    const trailingSemi = ["PNr;LA;Stunden;", "101;1000;8,50;"].join(CRLF) + CRLF;
    const tsRes = validateDatevExport(trailingSemi, { dialect: "lug" });
    assert.equal(tsRes.valid, true);
  });

  it("R2 Blocker 7 (MCP + evaluateArbzg): checkUninterruptedSixHours: 0 is rejected (never silently disables A03b)", () => {
    const resp = handleMcpMessage({
      jsonrpc: "2.0",
      id: 950,
      method: "tools/call",
      params: {
        name: "arbzg_check",
        arguments: {
          blocks: [
            {
              start: "2026-10-12T08:00:00",
              end: "2026-10-12T16:00:00",
              breakSegments: [{ start: "2026-10-12T14:15:00", end: "2026-10-12T14:45:00" }],
            },
          ],
          checkUninterruptedSixHours: 0,
        },
      },
    }) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(resp.result.isError, true);
    assert.ok(resp.result.content[0]!.text.includes("checkUninterruptedSixHours"));
    assert.ok(resp.result.content[0]!.text.includes(LEGAL_NOTICE));

    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:00:00", breakMinutes: 30 }],
          checkUninterruptedSixHours: 0 as unknown as boolean,
        }),
      /checkUninterruptedSixHours/i,
    );
  });

  it("R2 Secondary 1–4: A06 stays open on knownWeeks:[], C01 custom date on prior day, LODAS 5x160h Nachberechnung across 5 months, conflicting expectedHours", () => {
    // Secondary 1: A06 with knownWeeks: [] and late shift on Nov 30 stays open!
    const a06 = evaluateArbzg({
      knownWeeks: [],
      params: { reducedRestPeriod: "enabled" },
      blocks: [
        { start: "2026-10-12T08:00:00", end: "2026-10-12T16:00:00", breakMinutes: 30 },
        { start: "2026-10-13T02:30:00", end: "2026-10-13T08:00:00" },
        { start: "2026-11-30T08:00:00", end: "2026-11-30T12:00:00" },
      ],
    });
    assert.ok(a06.findings.some((f) => f.ref === "A06"));

    // Secondary 2: C01 with work on 2026-10-12 but custom date: 2026-10-11 still reports C01 in window 2026-10-12
    const c01 = evaluateArbzg({
      window: { from: "2026-10-12", to: "2026-10-12" },
      params: { maxWeeklyHours: 6 },
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T15:00:00", breakMinutes: 30, date: "2026-10-11" }],
    });
    assert.ok(c01.findings.some((f) => f.ref === "C01" && f.date === "2026-10-12"));

    // Secondary 3: LODAS 5 months Nachberechnung (160h each for 04..08/2026) passes cleanly
    const nbDoc = [
      "[Allgemein]",
      "Ziel=LODAS",
      "BeraterNr=12345",
      "MandantenNr=67890",
      "[Satzbeschreibung]",
      "1;u_lod_bwd_buchung_nachber;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;nb_datum_mm#bwd",
      "[Bewegungsdaten]",
      "1;101;1000;1;160,00;04/2026",
      "1;101;1000;1;160,00;05/2026",
      "1;101;1000;1;160,00;06/2026",
      "1;101;1000;1;160,00;07/2026",
      "1;101;1000;1;160,00;08/2026",
    ].join(CRLF) + CRLF;
    const nbRes = validateDatevExport(nbDoc, { expectedConfig: "12345|67890" });
    assert.equal(nbRes.valid, true, `Unexpected issues: ${JSON.stringify(nbRes.issues)}`);

    // Secondary 4: Conflicting expectedHoursByEmployee {"101": 160, "00101": 8} fails with datev-conflicting-expected-hours
    const conflictRes = validateDatevExport("101;1000;8\r\n", {
      expectedHoursByEmployee: { "101": 160, "00101": 8 },
    });
    assert.equal(conflictRes.valid, false);
    assert.ok(conflictRes.issues.some((i) => i.code === "datev-conflicting-expected-hours"));
  });

  it("Opus R2 Polish: core library has ZERO node:* runtime imports, PACKAGE_VERSION matches package.json, MCP schema has referenceSecondsByWeekday", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
    const evalRes = evaluateArbzg({ blocks: [] });
    assert.equal(evalRes.version, pkg.version);

    const coreDistFiles = [
      "index.js",
      "evaluate.js",
      "model.js",
      "breaks.js",
      "calendar.js",
      "holidays.js",
      "datev.js",
      "types.js",
      "version.js",
    ];
    for (const rel of coreDistFiles) {
      const code = fs.readFileSync(path.join(REPO_ROOT, "dist", rel), "utf8");
      assert.equal(/["']node:/.test(code), false, `Core library file dist/${rel} must stay runtime-agnostic (no node:* import)`);
    }

    const toolsResp = handleMcpMessage({ jsonrpc: "2.0", id: 951, method: "tools/list" }) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> };
    };
    const checkTool = toolsResp.result.tools.find((t) => t.name === "arbzg_check")!;
    assert.ok("referenceSecondsByWeekday" in checkTool.inputSchema.properties);
  });

  // -- Round-3 Surgical Regressions (Astra R3 Final 2 Findings) ----------------------------------
  it("R3 Blocker 1 (A04 after midnight split): 21:00–00:00 + 00:00–01:00 followed by 02:00–04:00 (1h gap) reports A04 identically to unsplit", () => {
    const unsplit = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T21:00:00", end: "2026-10-13T01:00:00", shiftId: "A" },
        { start: "2026-10-13T02:00:00", end: "2026-10-13T04:00:00", shiftId: "B" },
      ],
    });
    const split = evaluateArbzg({
      blocks: [
        { start: "2026-10-12T21:00:00", end: "2026-10-13T00:00:00", shiftId: "A" },
        { start: "2026-10-13T00:00:00", end: "2026-10-13T01:00:00", shiftId: "A" },
        { start: "2026-10-13T02:00:00", end: "2026-10-13T04:00:00", shiftId: "B" },
      ],
    });
    assert.equal(unsplit.summary.compliantTechnicalPrecheck, false);
    assert.equal(split.summary.compliantTechnicalPrecheck, false);
    assert.deepEqual(
      split.findings.map((f) => [f.ref, f.context.rest_seconds]),
      unsplit.findings.map((f) => [f.ref, f.context.rest_seconds]),
    );
    assert.equal(split.findings[0]!.ref, "A04");
    assert.equal(split.findings[0]!.context.rest_seconds, 3600);
  });

  it("R3 Blocker 2 (LuG GR calendar days): 02/2026 allows GR TagNr 28 and rejects TagNr 29, 31, 99", () => {
    const ok28 = validateDatevExport(`128588;53700;02/2026${CRLF}47511;28;GR;;;;;;;;;${CRLF}`, { dialect: "lug" });
    assert.equal(ok28.valid, true);
    assert.equal(ok28.rows[0]?.dayNumber, 28);

    for (const badDay of [29, 31, 99]) {
      const bad = validateDatevExport(`128588;53700;02/2026${CRLF}47511;${badDay};GR;;;;;;;;;${CRLF}`, {
        dialect: "lug",
      });
      assert.equal(bad.valid, false, `Expected TagNr ${badDay} in 02/2026 to fail`);
      assert.ok(bad.issues.some((i) => i.code === "datev-invalid-day-number"));
    }
  });

  it("Final LODAS polish: empty last column without extra trailing ';' passes AND unknown/typo u_lod_* table name warns", () => {
    const emptyLastCol = [
      "[Allgemein]",
      "Ziel=LODAS",
      "BeraterNr=12345",
      "MandantenNr=67890",
      "[Satzbeschreibung]",
      "1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;kostenstelle#bwd",
      "[Bewegungsdaten]",
      "1;101;1000;1;160,00;",
      "1;102;1000;1;152,00;4100",
    ].join(CRLF) + CRLF;
    const okRes = validateDatevExport(emptyLastCol, { expectedConfig: "12345|67890" });
    assert.equal(okRes.valid, true, `Unexpected issues: ${JSON.stringify(okRes.issues)}`);
    assert.equal(okRes.issues.length, 0);
    assert.equal(okRes.rows.length, 2);

    const typoTable = [
      "[Allgemein]",
      "Ziel=LODAS",
      "BeraterNr=12345",
      "MandantenNr=67890",
      "[Satzbeschreibung]",
      "1;u_lod_bwd_buchng_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd",
      "[Bewegungsdaten]",
      "1;101;1000;1;160,00",
    ].join(CRLF) + CRLF;
    const warnRes = validateDatevExport(typoTable, { expectedConfig: "12345|67890" });
    assert.equal(warnRes.valid, true);
    assert.ok(warnRes.issues.some((i) => i.code === "lodas-unknown-table-name" && i.severity === "warning"));
  });
});
