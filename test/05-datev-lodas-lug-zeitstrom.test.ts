import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LEGAL_NOTICE, validateDatevBuffer, validateDatevExport } from "../src/index.ts";

const CRLF = "\r\n";

function lodasDoc(
  allgemeinLines: string[],
  satzLines: string[],
  bewegungsLines: string[],
  eol = CRLF,
): string {
  return [
    "[Allgemein]",
    ...allgemeinLines,
    "",
    ...(satzLines.length > 0 ? ["[Satzbeschreibung]", ...satzLines, ""] : []),
    "[Bewegungsdaten]",
    ...bewegungsLines,
    "",
  ].join(eol);
}

describe("05 · DATEV Validation: zeitstrom (10-col & 3-col), LODAS (Dok. 1080789) & LuG", () => {
  // -- zeitstrom 10-column & 3-column exports ----------------------------------------------------
  it("zeitstrom 10-col: valid CRLF export with header, LANr 1000/1500/8560 passes cleanly", () => {
    const csv = [
      "12345;67890;10/2026",
      ";101;;1000;;168,50;;;;",
      ";101;;1500;;12,25;;;;",
      ";101;;8560;;2,00;;;;",
      ";102;;1000;;160,00;;;;",
    ].join(CRLF);
    const res = validateDatevExport(csv, { expectedConfig: "12345|67890" });
    assert.equal(res.dialectDetected, "zeitstrom-10col");
    assert.equal(res.valid, true);
    assert.equal(res.summary.dataRows, 4);
    assert.equal(res.summary.employeesSeen, 2);
    assert.equal(res.summary.totalHoursByLanr["1000"], 328.5);
    assert.equal(res.summary.totalsByUnitAndLanr.days["8560"], 2);
    assert.equal(res.legalNotice, LEGAL_NOTICE);
  });

  it("zeitstrom 10-col: malformed month 13/2026 detected as zeitstrom-10col with datev-invalid-period", () => {
    const csv = ["12345;67890;13/2026", ";101;;1000;;160,00;;;;"].join(CRLF);
    const res = validateDatevExport(csv, { dialect: "zeitstrom" });
    assert.equal(res.dialectDetected, "zeitstrom-10col");
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-period"));
  });

  it("zeitstrom 10-col: expectedConfig mismatch triggers datev-config-mismatch", () => {
    const csv = ["12345;67890;10/2026", ";101;;1000;;160,00;;;;"].join(CRLF);
    const res = validateDatevExport(csv, { expectedConfig: "99999|67890" });
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-config-mismatch"));
  });

  it("zeitstrom 10-col: invalid expectedConfig string triggers datev-invalid-config", () => {
    const csv = ["12345;67890;10/2026", ";101;;1000;;160,00;;;;"].join(CRLF);
    const res = validateDatevExport(csv, { expectedConfig: "abc" });
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-config"));
  });

  it("zeitstrom 10-col: BeraterNr < 1000, MandantenNr = 0, and PNr > 99999 are rejected", () => {
    const csv = ["999;0;10/2026", ";100000;;1000;;160,00;;;;"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-advisor-id"));
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-client-id"));
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-personalnummer"));
  });

  it("zeitstrom 10-col: wrong column count (9 instead of 10) triggers datev-column-count-mismatch", () => {
    const csv = ["12345;67890;10/2026", ";101;;1000;;160,00;;;"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-column-count-mismatch"));
  });

  it("zeitstrom 3-col: valid PNr;LANr;Anzahl export passes", () => {
    const csv = ["101;1000;160,00", "101;1510;8,00", "102;1000;152,50"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.dialectDetected, "zeitstrom-3col");
    assert.equal(res.valid, true);
    assert.equal(res.summary.dataRows, 3);
  });

  // -- DATEV LODAS ASCII (Dok.-Nr. 1080789) ------------------------------------------------------
  it("LODAS: real u_lod_bwd_buchung_standard with +1 table-name shift, #bwd suffixes, trailing ; passes", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "Version_SST=1.0", "BeraterNr=12345", "MandantenNr=67890", "Stringbegrenzer='", "Datumsformat=TT.MM.JJJJ"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd;"],
      ["1;101;1000;1;168,50;01.10.2026;", "1;102;1000;1;160,00;01.10.2026;"],
    );
    const res = validateDatevExport(doc, { expectedConfig: "12345|67890" });
    assert.equal(res.dialectDetected, "lodas");
    assert.equal(res.valid, true);
    assert.equal(res.summary.dataRows, 2);
    assert.equal(res.summary.totalHoursByLanr["1000"], 328.5);
  });

  it("LODAS: bs_nr=71/72 (vacation/sick days) passes WITHOUT LANr and rejects WITH LANr", () => {
    const okDoc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;;71;3,00;01.10.2026", "1;101;;72;2,00;01.10.2026"],
    );
    const ok = validateDatevExport(okDoc);
    assert.equal(ok.valid, true);
    assert.equal(ok.summary.totalsByUnitAndLanr.days["bs:71"], 3);
    assert.equal(ok.summary.totalsByUnitAndLanr.days["bs:72"], 2);

    const badDoc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;8560;71;3,00;01.10.2026"],
    );
    const bad = validateDatevExport(badDoc);
    assert.equal(bad.valid, false);
    assert.ok(bad.issues.some((i) => i.code === "lodas-lanr-forbidden-for-bs-nr"));
  });

  it("LODAS: bs_nr=2 Euro amount 1500,00 passes cleanly without false >744h error", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;2000;2;1500,00;01.10.2026"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.unit, "amount");
    assert.equal(res.summary.totalsByUnitAndLanr.amount["2000"], 1500);
  });

  it("LODAS: multi-Satznummer (1 standard + 21 Nachberechnung) + Storno -8,00 validates cleanly", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "AbrMonat=10/2026"],
      [
        "1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd",
        "21;u_lod_bwd_buchung_nb;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;nb_datum_mm#bwd",
      ],
      [
        "1;101;1000;1;168,00;01.10.2026",
        "21;101;1000;1;-8,00;09/2026",
      ],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.summary.dataRows, 2);
    // No duplicate warning because recordType & nbPeriod differ; negative warning emitted
    assert.equal(res.issues.some((i) => i.code === "datev-duplicate-entry"), false);
    assert.ok(res.issues.some((i) => i.code === "datev-negative-count"));
  });

  it("LODAS: BetrieblichePNrVerwenden=Ja allows alphanumeric PNr like MA-0042", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "BetrieblichePNrVerwenden=Ja"],
      ["1;u_lod_bwd_buchung_standard;pnr_betriebliche#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;'MA-0042';1000;1;160,00"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.personalnummer, "MA-0042");
  });

  it("LODAS: Kommentarzeichen=# skips hash comments and Stringbegrenzer=' handles quoted fields", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "Kommentarzeichen=#", "Stringbegrenzer='"],
      ["# Satzdefinition", "1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["# Buchung Oktober", "1;'101';'1000';'1';'160,00'"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.summary.dataRows, 1);
  });

  it("LODAS: Datumsformat=TT/MM/JJJJ passes slash dates and flags dot-date mismatch", () => {
    const okDoc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "Datumsformat=TT/MM/JJJJ"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;1000;1;160,00;01/10/2026"],
    );
    assert.equal(validateDatevExport(okDoc).valid, true);

    const badDoc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "Datumsformat=TT/MM/JJJJ"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;1000;1;160,00;01.10.2026"],
    );
    const bad = validateDatevExport(badDoc);
    assert.equal(bad.valid, false);
    assert.ok(bad.issues.some((i) => i.code === "datev-date-format-mismatch"));
  });

  it("LODAS: abrechnung_zeitraum not on 1st of month emits lodas-period-date-not-first warning", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;1000;1;160,00;15.10.2026"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.ok(res.issues.some((i) => i.code === "lodas-period-date-not-first" && i.severity === "warning"));
  });

  it("LODAS: missing Ziel=LODAS triggers lodas-missing-target (LO17712)", () => {
    const doc = lodasDoc(
      ["BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;101;1000;1;160,00"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "lodas-missing-target"));
  });

  it("LODAS: LF-only and CR-only line endings trigger datev-missing-crlf error (LO17771)", () => {
    const lfDoc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;101;1000;1;160,00"],
      "\n",
    );
    const lf = validateDatevExport(lfDoc);
    assert.equal(lf.valid, false);
    assert.ok(lf.issues.some((i) => i.code === "datev-missing-crlf" && i.severity === "error"));

    const crDoc = lfDoc.replace(/\n/g, "\r");
    const cr = validateDatevExport(crDoc);
    assert.equal(cr.valid, false);
    assert.ok(cr.issues.some((i) => i.code === "datev-missing-crlf" && i.severity === "error"));
  });

  it("LODAS: UTF-8 BOM before [Allgemein] triggers datev-utf8-bom error (LO17712)", () => {
    const doc =
      "\uFEFF" +
      lodasDoc(
        ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
        ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
        ["1;101;1000;1;160,00"],
      );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-utf8-bom" && i.severity === "error"));
  });

  it("LODAS: section order error ([Bewegungsdaten] before [Satzbeschreibung]), unknown Satznummer, short row, unclosed quote", () => {
    const wrongOrder = [
      "[Allgemein]",
      "Ziel=LODAS",
      "[Bewegungsdaten]",
      "1;101;1000;1;160,00",
      "[Satzbeschreibung]",
      "1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd",
    ].join(CRLF);
    assert.ok(validateDatevExport(wrongOrder).issues.some((i) => i.code === "lodas-section-order"));

    const unknownSatz = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["99;101;1000;1;160,00"],
    );
    assert.ok(validateDatevExport(unknownSatz).issues.some((i) => i.code === "lodas-unknown-record-type"));

    // Shorter data row than [Satzbeschreibung] (regression K04)
    const shortRow = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;101;1000"],
    );
    assert.ok(validateDatevExport(shortRow).issues.some((i) => i.code === "datev-column-count-mismatch"));

    const unclosedQuote = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;'101;1000;1;160,00"],
    );
    assert.ok(validateDatevExport(unclosedQuote).issues.some((i) => i.code === "datev-unclosed-quote"));
  });

  it("LODAS: --config / expectedConfig checks BeraterNr|MandantenNr in [Allgemein]", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;101;1000;1;160,00"],
    );
    const bad = validateDatevExport(doc, { expectedConfig: "12345|99999" });
    assert.equal(bad.valid, false);
    assert.ok(bad.issues.some((i) => i.code === "datev-config-mismatch"));
  });

  // -- DATEV Lohn und Gehalt (LuG) ---------------------------------------------------------------
  it("LuG: combined Stunden;Tage;Betrag header parses Tage as days (NOT as Datum!) & Betrag without >744h", () => {
    const csv = [
      "Personalnummer;Lohnart;Stunden;Tage;Betrag;Kostenstelle",
      "101;1000;168,50;;;4100",
      "101;8560;;3,00;;4100",
      "101;2000;;;2500,00;4100",
    ].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.dialectDetected, "lug");
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.unit, "hours");
    assert.equal(res.rows[1]!.unit, "days");
    assert.equal(res.rows[2]!.unit, "amount");
    assert.equal(res.summary.totalsByUnitAndLanr.days["8560"], 3);
    assert.equal(res.summary.totalsByUnitAndLanr.amount["2000"], 2500);
  });

  it("LuG: TagNr 01..31 validates against Abrechnungsmonat (Feb 2026 rejects TagNr=31, allows TagNr=28)", () => {
    const csv = [
      "PNr;LA;TagNr;Abrechnungsmonat;Stunden",
      "101;1000;28;02/2026;8,00",
      "101;1000;31;02/2026;8,00",
    ].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-day-number" && i.line === 3));
  });

  it("LuG: TagNr row with >25h triggers datev-impossible-daily-hours; mid-month Datum >25h fails; month-end 31.10. monthly summary passes", () => {
    const dailyFail = [
      "PNr;LA;TagNr;Stunden",
      "101;1000;12;26,00",
    ].join(CRLF);
    assert.ok(validateDatevExport(dailyFail).issues.some((i) => i.code === "datev-impossible-daily-hours"));

    const midMonthFail = [
      "PNr;LA;Datum;Stunden",
      "101;1000;15.10.2026;26,00",
    ].join(CRLF);
    assert.ok(validateDatevExport(midMonthFail).issues.some((i) => i.code === "datev-impossible-daily-hours"));

    const monthEndSummaryOk = [
      "PNr;LA;Datum;Stunden",
      "101;1000;31.10.2026;168,50",
    ].join(CRLF);
    assert.equal(validateDatevExport(monthEndSummaryOk).valid, true);
  });

  it("LuG: short headers PNr;LANr;Wert and 10-column LuG table are NOT misclassified as zeitstrom-10col", () => {
    const shortCsv = ["PNr;LANr;Wert", "101;1000;160,00"].join(CRLF);
    const sRes = validateDatevExport(shortCsv);
    assert.equal(sRes.dialectDetected, "lug");
    assert.equal(sRes.valid, true);

    const tenColLug = [
      "PNr;LA;Stunden;Tage;Betrag;Datum;Abrechnungsmonat;Kostenstelle;Kostentraeger;Notiz",
      "101;1000;8,00;;;12.10.2026;10/2026;4100;K1;Schicht",
    ].join(CRLF);
    const tRes = validateDatevExport(tenColLug);
    assert.equal(tRes.dialectDetected, "lug");
    assert.equal(tRes.valid, true);
  });

  it("LuG: Datum outside Abrechnungsmonat emits datev-date-outside-period warning", () => {
    const csv = [
      "PNr;LA;Datum;Abrechnungsmonat;Stunden",
      "101;1000;15.09.2026;10/2026;8,00",
    ].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, true);
    assert.ok(res.issues.some((i) => i.code === "datev-date-outside-period" && i.severity === "warning"));
  });

  // -- Numbers, Formats, Duplicates, Plausibility & Aggregation ----------------------------------
  it("Numbers: rejects US decimal dot, German thousands dot (1.200), Excel #REF!/=SUMME, and warns on >2 decimals", () => {
    const usDot = validateDatevExport(["101;1000;168.50"].join(CRLF));
    assert.ok(usDot.issues.some((i) => i.code === "datev-decimal-dot"));

    const thousands = validateDatevExport(["101;1000;1.200"].join(CRLF));
    assert.ok(thousands.issues.some((i) => i.code === "datev-thousands-separator"));

    const excel = validateDatevExport(["101;1000;#REF!", "102;1000;=SUMME(A1:A5)"].join(CRLF));
    assert.equal(excel.issues.filter((i) => i.code === "datev-excel-formula-artifact").length, 2);

    const decimals = validateDatevExport(["101;1000;160,125"].join(CRLF));
    assert.equal(decimals.valid, true);
    assert.ok(decimals.issues.some((i) => i.code === "datev-excessive-decimals" && i.severity === "warning"));
  });

  it("Duplicates: canonicalizes leading zeros (00101 == 101), distinguishes different Kostenstellen", () => {
    const dup = validateDatevExport(["00101;1000;80,00", "101;1000;80,00"].join(CRLF));
    assert.ok(dup.issues.some((i) => i.code === "datev-duplicate-entry"));
    assert.equal(dup.summary.employeesSeen, 1);

    const kstSplit = validateDatevExport(
      ["PNr;LA;Stunden;Kostenstelle", "101;1000;80,00;4100", "101;1000;80,00;4200"].join(CRLF),
    );
    assert.equal(kstSplit.issues.some((i) => i.code === "datev-duplicate-entry"), false);
  });

  it("Aggregated monthly limits: multi-KST rows summing >744h (or >672h in Feb) trigger error; >260h warns", () => {
    const febOver = validateDatevExport(
      [
        "PNr;LA;Abrechnungsmonat;Stunden;Kostenstelle",
        "101;1000;02/2026;400,00;4100",
        "101;1000;02/2026;300,00;4200", // 700h > 672h (28*24)
      ].join(CRLF),
    );
    assert.equal(febOver.valid, false);
    assert.ok(febOver.issues.some((i) => i.code === "datev-impossible-monthly-hours"));

    const arbzgWarn = validateDatevExport(["101;1000;270,00"].join(CRLF));
    assert.equal(arbzgWarn.valid, true);
    assert.ok(arbzgWarn.issues.some((i) => i.code === "datev-arbzg-plausibility-hours"));
  });

  it("Reserved LANr 9800–9999 warns, custom LANr gives info, invalid LANr 0 or 10000 errors", () => {
    const res = validateDatevExport(
      ["101;9850;8,00", "102;4711;8,00", "103;0;8,00", "104;10000;8,00"].join(CRLF),
    );
    assert.ok(res.issues.some((i) => i.code === "datev-reserved-lanr-range" && i.severity === "warning"));
    assert.ok(res.issues.some((i) => i.code === "datev-custom-lanr-info" && i.severity === "info"));
    assert.equal(res.issues.filter((i) => i.code === "datev-invalid-lanr").length, 2);
  });

  it("Header-only export emits datev-no-data-rows warning; empty file emits datev-empty-file error; comma delimiter fails", () => {
    const headerOnly = validateDatevExport("12345;67890;10/2026\r\n");
    assert.equal(headerOnly.valid, true);
    assert.ok(headerOnly.issues.some((i) => i.code === "datev-no-data-rows"));

    const empty = validateDatevExport("   \r\n");
    assert.equal(empty.valid, false);
    assert.ok(empty.issues.some((i) => i.code === "datev-empty-file"));

    const comma = validateDatevExport("Personalnummer,Lohnart,Stunden\r\n101,1000,160\r\n", { dialect: "lug" });
    assert.equal(comma.valid, false);
    assert.ok(comma.issues.some((i) => i.code === "datev-wrong-delimiter"));
  });

  it("Zero count & NUL byte & U+FFFD replacement char detection", () => {
    const zero = validateDatevExport("101;1000;0,00");
    assert.ok(zero.issues.some((i) => i.code === "datev-zero-count"));

    const badChars = validateDatevExport("101;1000;160,00\u0000\uFFFD");
    assert.equal(badChars.valid, false);
    assert.ok(badChars.issues.some((i) => i.code === "datev-null-byte"));
    assert.ok(badChars.issues.some((i) => i.code === "datev-encoding-replacement-char"));
  });

  // -- Byte-Level Encoding (validateDatevBuffer) -------------------------------------------------
  it("validateDatevBuffer: detects ASCII, UTF-8, UTF-8-BOM, ANSI/Windows-1252, and rejects UTF-16LE/BE", () => {
    const asciiBytes = new TextEncoder().encode("101;1000;160,00\r\n");
    assert.equal(validateDatevBuffer(asciiBytes).encodingDetected, "ascii");

    // UTF-8 with umlaut in LODAS emits lodas-utf8-non-ascii-warning
    const utf8Lodas = new TextEncoder().encode(
      lodasDoc(
        ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "* Prüfung Überstunden"],
        ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
        ["1;101;1000;1;160,00"],
      ),
    );
    const utf8Res = validateDatevBuffer(utf8Lodas);
    assert.equal(utf8Res.encodingDetected, "utf-8");
    assert.ok(utf8Res.issues.some((i) => i.code === "lodas-utf8-non-ascii-warning"));

    // Windows-1252 byte 0xFC ('ü') in LODAS -> cleanly decoded as windows-1252 with 0 warnings!
    const cp1252Prefix = Buffer.from("[Allgemein]\r\nZiel=LODAS\r\n* Pr", "latin1");
    const cp1252Umlaut = Buffer.from([0xfc]); // 'ü' in Windows-1252 (invalid UTF-8 sequence)
    const cp1252Rest = Buffer.from(
      "fung\r\nBeraterNr=12345\r\nMandantenNr=67890\r\n\r\n[Satzbeschreibung]\r\n1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd\r\n\r\n[Bewegungsdaten]\r\n1;101;1000;1;160,00\r\n",
      "latin1",
    );
    const cp1252Res = validateDatevBuffer(Buffer.concat([cp1252Prefix, cp1252Umlaut, cp1252Rest]));
    assert.equal(cp1252Res.encodingDetected, "windows-1252");
    assert.equal(cp1252Res.valid, true);
    assert.equal(cp1252Res.issues.some((i) => i.code === "lodas-utf8-non-ascii-warning"), false);

    // UTF-8 BOM in 3-col -> warning
    const bomBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("101;1000;160,00\r\n", "utf-8")]);
    const bomRes = validateDatevBuffer(bomBytes);
    assert.equal(bomRes.encodingDetected, "utf-8-bom");
    assert.ok(bomRes.issues.some((i) => i.code === "datev-utf8-bom" && i.severity === "warning"));

    // UTF-8 BOM in LODAS via raw Buffer -> ERROR (LO17712)!
    const lodasBomBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(
        lodasDoc(
          ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
          ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
          ["1;101;1000;1;160,00"],
        ),
        "utf-8",
      ),
    ]);
    const lodasBomRes = validateDatevBuffer(lodasBomBytes);
    assert.equal(lodasBomRes.valid, false);
    assert.ok(lodasBomRes.issues.some((i) => i.code === "datev-utf8-bom" && i.severity === "error"));

    // UTF-16LE BOM -> error
    const utf16Le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("101;1000;160,00\r\n", "utf16le")]);
    const u16Res = validateDatevBuffer(utf16Le);
    assert.equal(u16Res.encodingDetected, "utf-16");
    assert.equal(u16Res.valid, false);
    assert.ok(u16Res.issues.some((i) => i.code === "datev-utf16-encoding"));
  });

  // -- Additional LODAS & LuG Edge Cases ---------------------------------------------------------
  it("LODAS: Zahlenkomma=. allows dot decimals when explicitly configured in [Allgemein]", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890", "Zahlenkomma=."],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;101;1000;1;168.50"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.anzahl, 168.5);
  });

  it("LODAS: Feldtrennzeichen=, parses comma-delimited LODAS export with German decimal comma in quotes", () => {
    const doc = [
      "[Allgemein]",
      "Ziel=LODAS",
      "BeraterNr=12345",
      "MandantenNr=67890",
      "Feldtrennzeichen=,",
      "Stringbegrenzer='",
      "",
      "[Satzbeschreibung]",
      "1,u_lod_bwd_buchung_standard,pnr#bwd,la_eigene#bwd,bs_nr#bwd,bs_wert_butab#bwd",
      "",
      "[Bewegungsdaten]",
      "1,101,1000,1,'160,50'",
      "",
    ].join(CRLF);
    const res = validateDatevExport(doc);
    assert.equal(res.valid, true);
    assert.equal(res.rows[0]!.anzahl, 160.5);
  });

  it("LODAS: invalid calendar date 29.02.2026 (non-leap year) triggers datev-invalid-date", () => {
    const doc = lodasDoc(
      ["Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd;abrechnung_zeitraum#bwd"],
      ["1;101;1000;1;160,00;29.02.2026"],
    );
    const res = validateDatevExport(doc);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-invalid-date"));
  });

  it("LODAS: missing [Bewegungsdaten] or unexpected Ziel=FOO triggers errors", () => {
    const noBwd = ["[Allgemein]", "Ziel=LODAS", "BeraterNr=12345", "MandantenNr=67890"].join(CRLF);
    assert.ok(validateDatevExport(noBwd).issues.some((i) => i.code === "lodas-missing-bewegungsdaten"));

    const wrongTarget = lodasDoc(
      ["Ziel=SAP", "BeraterNr=12345", "MandantenNr=67890"],
      ["1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd"],
      ["1;101;1000;1;160,00"],
    );
    assert.ok(validateDatevExport(wrongTarget).issues.some((i) => i.code === "lodas-unexpected-target"));
  });

  it("LODAS: mixed CRLF and LF triggers datev-mixed-line-endings error", () => {
    const mixed =
      "[Allgemein]\r\nZiel=LODAS\nBeraterNr=12345\r\nMandantenNr=67890\r\n[Satzbeschreibung]\r\n1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd\r\n[Bewegungsdaten]\r\n1;101;1000;1;160,00\r\n";
    const res = validateDatevExport(mixed);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-mixed-line-endings" && i.severity === "error"));
  });

  it("LuG: missing required header column (e.g. Personalnummer;Kostenstelle;Notiz) triggers lug-missing-required-header", () => {
    const csv = ["Personalnummer;Kostenstelle;Notiz", "101;4100;Test"].join(CRLF);
    const res = validateDatevExport(csv, { dialect: "lug" });
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "lug-missing-required-header"));
  });

  it("LuG: empty value cell across Stunden;Tage;Betrag triggers datev-empty-amount", () => {
    const csv = ["Personalnummer;Lohnart;Stunden;Tage;Betrag", "101;1000;;;"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-empty-amount"));
  });

  it("LuG: impossible days (>31 in Oct, >28 in Feb 2026) triggers datev-impossible-days", () => {
    const csv = [
      "PNr;LA;Abrechnungsmonat;Tage",
      "101;8560;02/2026;29,00",
    ].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "datev-impossible-days"));
  });

  it("zeitstrom 10-col: blank line inside data emits datev-blank-line warning without failing", () => {
    const csv = ["12345;67890;10/2026", ";101;;1000;;160,00;;;;", "", ";102;;1000;;150,00;;;;"].join(CRLF);
    const res = validateDatevExport(csv);
    assert.equal(res.valid, true);
    assert.ok(res.issues.some((i) => i.code === "datev-blank-line" && i.severity === "warning"));
  });

  it("strictCrlf on zeitstrom-3col emits datev-missing-crlf warning for LF-only files", () => {
    const res = validateDatevExport("101;1000;160,00\n102;1000;150,00\n", { strictCrlf: true });
    assert.equal(res.valid, true);
    assert.ok(res.issues.some((i) => i.code === "datev-missing-crlf" && i.severity === "warning"));
  });

  // -- ArbZG -> DATEV Cross-Check ----------------------------------------------------------------
  it("Cross-check: matches canonical PNr (00101 == 101), custom regularHoursLanr, catches mismatch, missing & unexpected", () => {
    const csv = ["00101;200;160,00", "102;200;155,00", "104;200;80,00"].join(CRLF);
    const res = validateDatevExport(csv, {
      regularHoursLanr: "200",
      expectedHoursByEmployee: { "101": 160.02, "102": 160, "103": 120 },
    });
    assert.equal(res.valid, false);
    // 101 within 0.05 tolerance -> no error
    assert.equal(res.issues.some((i) => i.message.includes("101") && i.severity === "error"), false);
    // 102 mismatch (155 vs 160) -> error
    assert.ok(res.issues.some((i) => i.code === "datev-crosscheck-hours-mismatch" && i.message.includes("102")));
    // 103 missing -> error
    assert.ok(res.issues.some((i) => i.code === "datev-crosscheck-missing-employee" && i.message.includes("103")));
    // 104 unexpected -> warning
    assert.ok(res.issues.some((i) => i.code === "datev-crosscheck-unexpected-employee" && i.message.includes("104")));
  });
});
