# arbzg-de

**Deterministische technische Vorprüfung für deutsches Arbeitszeitrecht (`ArbZG`, `JArbSchG`, `MuSchG`), alle 16 Bundesländer-Feiertage und DATEV-LODAS/LuG-Zeitexport-Validierung — als Zero-Dependency TypeScript-Bibliothek, CLI, Local-MCP-Server und Agent-Skill.**

Herausgegeben von **[zeitstrom](https://www.zeitstrom.com) (Software 1 GmbH)** als offene technische Referenz für deutsches Arbeitszeitrecht (`DE`) — orientiert an der Prüf- und Exportlogik von zeitstrom (mit dokumentierten Standalone-Härtungen).

> [!IMPORTANT]
> **Rechtlicher Hinweis & Haftungsausschluss:**  
> *Technische Vorprüfung nach den gesetzlichen Grundregeln des ArbZG – ersetzt keine Rechtsberatung und berücksichtigt keine abweichenden Tarifverträge, Betriebsvereinbarungen oder behördlichen Ausnahmen.*  
> Bereitgestellt unter der [MIT-Lizenz](./LICENSE) (*WITHOUT WARRANTY OF ANY KIND*). Dieser Hinweis ist verbindlich im Feld `legalNotice` jeder fachlichen JSON-Ausgabe (Library, CLI inkl. Hilfe/Version/`stderr`-Fehler sowie alle 4 MCP-Tools inkl. Fehler-Payloads) enthalten.

---

## Installation & Agent-Skill

```bash
# Als npm-Paket / CLI / Local-MCP
npm install arbzg-de
npx arbzg-de --help

# Als Agent-Skill für Claude Code, Cursor, Antigravity & Codex (skills.sh)
npx skills add software-eins/arbzg-de
```

---

## Funktionsumfang

1. **ArbZG-Regelkern (`A01–A14`, `A03b`, `P01`, `P00`)** — reine, deterministische Berechnung auf Basis von `Europe/Berlin` (exakte verstrichene Zeit über 23-h-März- und 25-h-Oktober-Umstellungen mit `fold=0`):
   - **§ 3 ArbZG**: Tägliche Regelarbeitszeit (`> 8 h`, `A01`), tägliche Höchstarbeitszeit (`> 10 h`, `A02`), wöchentliche Warnschwelle (`> 48 h`, `A07`), Ausgleichszeitraum-Durchschnitt `24w` / `6m` / `12m` (`A08`, Abwesenheitstage neutral, gesetzliche Werktags-Feiertage konservativ abgezogen).
   - **§ 4 ArbZG**: Mindestpausen (`> 6 h → 30 min`, `> 9 h → 45 min`, `A03`), Stückelung erst ab `≥ 15 min` (BAG-konform: Pausen direkt am Schichtanfang/-ende zählen nicht als Unterbrechung), Erkennung `> 6 h` ununterbrochener Arbeit bei expliziten Pausenintervallen oder gesplitteten Blöcken (`A03b`), sowie zeitstrom-Pausenabzugsautomatik (`automaticBreakMinutes`).
   - **§ 5 ArbZG**: Mindestruhezeit `11 h` (`A04`), Branchen-Verkürzung auf `10 h` mit chronologischem `12 h`-Ausgleich im Kalendermonat oder innerhalb von 28 Tagen (`A05` / `A06`).
   - **§ 6 ArbZG**: Nachtarbeit `> 2 h` in Nachtzeit (`23:00–06:00` oder `22:00–05:00`) über `8 h` (`A13`) und `> 3` Nachtdienste in Folge (`A14`).
   - **§§ 9, 10, 11, 13 ArbZG**: Sonn- und Feiertagsarbeit (`A09`), Ersatzruhetage (`±13` Tage Sonntag, `±55` Tage Werktags-Feiertag, `A10` / `A11`), mindestens `15` beschäftigungsfreie Sonntage pro Kalenderjahr (`A12`).
   - **Datenintegrität**: Zeitliche Überlappungen (`P01`, Blocker) & Null-Sekunden-Blöcke (`P00`, Warnung).
2. **Schutzgesetze (`JArbSchG` & `MuSchG`)** — automatisch aktiv, sobald `protections` übergeben werden (per Flag gezielt steuerbar):
   - **JArbSchG (`J01–J10`)**: `§§ 4, 8, 11, 12, 13, 14, 15, 16, 17, 18 JArbSchG` inkl. BGB-Altersberechnung am `29.02.`, 12-h-Schichttrennung, absolutem Beschäftigungsverbot am `24.12.`/`31.12.` nach `14:00 Uhr` (§ 18 Abs. 1, 2 JArbSchG) sowie am `25.12.`, `01.01.`, Ostersonntag und `01.05.`.
   - **MuSchG (`M01–M06`)**: `§§ 4, 5, 6, 28 MuSchG` inkl. Doppelwoche (`90 h` / `80 h`), 11-h-Ruhezeit, Nachtarbeits-Einwilligung (`20–22 Uhr`) und Ersatzruhetag (`M05`): `arbzg-de` prüft das herrschende **35-h-Modell** (`11 h` ununterbrochene Nachtruhezeit + `24 h` Ersatzruhetag nach § 6 Abs. 1 S. 2 Nr. 3 MuSchG, dokumentiert im Befund-Kontext `rest_model`) und schließt unbekannte Wochen sowie Abwesenheiten konservativ aus. Eine strengere Auslegung („11 h vor 00:00 Uhr des Ersatzruhetags“) ist rechtlich ebenfalls vertretbar, würde aber normale Tagschichten bis 16:00 Uhr am Vortag ausschließen.
3. **Alle 16 Bundesländer-Feiertage (`DE` + `DE-BW` … `DE-TH`)**:
   - Exakte Parität mit `holidays==0.68` (2000–2040, 697 Bundesland-Jahre, 0 Abweichungen) inkl. **Buß- und Bettag** (`DE-SN`), **Frauentag** (`DE-BE` ab 2019, `DE-MV` ab 2023), **Weltkindertag** (`DE-TH` ab 2019), Berliner Sonderfeiertage (`08.05.2020`, `08.05.2025`, `17.06.2028`), **Augsburger Hohes Friedensfest** (`08.08.`, Art. 1 Abs. 2 BayFTG, `augsburgerFriedensfest: true`) und **Mariä Himmelfahrt** (`15.08.`, `DE-SL` sowie katholische Gemeinden in Bayern mit `mariaHimmelfahrt: true`).
4. **DATEV-Export-Validator (`LODAS`, `LuG`, `zeitstrom`)**:
   - Byte-Level-Kodierungserkennung (`ASCII`, `UTF-8`, `UTF-8 BOM`, `Windows-1252/ANSI`, `UTF-16`, `\uFFFD`).
   - **DATEV LODAS ASCII (Dok.-Nr. 1080789)**: `[Allgemein]`, `Ziel=LODAS` (`LO17712`), Windows-CRLF (`LO17771`), `Stringbegrenzer='`, `Datumsformat`, Multi-Satzart-`[Satzbeschreibung]` (`1;u_lod_bwd_buchung_standard;pnr#bwd;...`) mit korrektem Spaltenmapping, `bs_nr=71/72` (Lohnart verboten) & `bs_nr=2` (Euro-Beträge), `BetrieblichePNrVerwenden=Ja`.
   - **DATEV Lohn und Gehalt (LuG)**: Semikolon-Bewegungsdaten mit `Stunden`, `Tage`, `Betrag`, `TagNr` (`01–31`), `Kostenstelle`, `Kostenträger`, `Abrechnungsmonat`.
   - **zeitstrom DATEV**: 10-Spalten-Format (`Beraternummer;Mandantennummer;MM/YYYY` + 10 Spalten) & Legacy-3-Spalten-Format, inkl. Stunden-Cross-Check gegen ArbZG-Auswertungen (`expectedHoursByEmployee`).

---

## Schnellstart

### TypeScript / JavaScript

```ts
import { evaluateArbzg, validateDatevExport, getGermanHolidays } from "arbzg-de";

const result = evaluateArbzg({
  employeeId: "emp-42",
  employeeName: "Max Mustermann",
  state: "DE-BY",
  augsburgerFriedensfest: true,
  blocks: [
    { start: "2026-10-12T06:00:00", end: "2026-10-12T16:45:00", breakMinutes: 30, name: "Frühschicht" },
    { start: "2026-10-13T05:30:00", end: "2026-10-13T13:30:00", breakMinutes: 30, name: "Frühschicht" },
  ],
});

console.log(result.summary);
console.log(result.findings);
console.log(result.legalNotice);
```

### CLI & Local-MCP

```bash
# Arbeitszeiten aus Datei oder stdin prüfen
npx arbzg-de check ./arbeitszeiten.json --pretty
cat ./arbeitszeiten.json | npx arbzg-de check --stdin --pretty

# DATEV-LODAS / LuG / zeitstrom-Export validieren (inkl. Windows-1252-Erkennung)
npx arbzg-de datev ./export.csv --dialect auto --config '12345|67890' --pretty

# Deutsche Feiertage abfragen
npx arbzg-de holidays --year 2026 --state DE-BY --augsburg --maria-himmelfahrt --pretty

# Regelkatalog inkl. Gesetzesfundstellen & notChecked abrufen
npx arbzg-de rules --pretty

# Lokalen Zero-Dependency MCP-Server über stdio starten (Claude, Cursor, Antigravity, n8n)
npx -y arbzg-de@0.1.0 mcp
```

---

## Was ausdrücklich NICHT automatisch geprüft wird (`notChecked`)

- Lage der Pausen („im Voraus feststehend“, § 4 S. 1 ArbZG) sowie Pausenlage bei reiner Summenangabe ohne explizite Pausenintervalle
- Pausenlage nach § 11 Abs. 2 JArbSchG (1-h-Abstand zu Schichtbeginn/-ende & max. 4,5 h am Stück)
- Nachtarbeitnehmer-Ausgleich (§ 6 Abs. 2 ArbZG) & Ersatzruhetag im unmittelbaren Anschluss an eine Ruhezeit (§ 11 Abs. 4 ArbZG)
- Schichtbetriebs-Vorverlegung (§ 9 Abs. 2, 3 ArbZG) & 24-h-Werktagsgrenze bei getrennten Diensten am selben Tag
- Berufsschulzeiten (§ 9 JArbSchG), Kinderarbeitsverbot / Vollzeitschulpflicht (§§ 2, 5 JArbSchG), Soll-Regel 2 freie Samstage (§ 16 Abs. 2 S. 2 JArbSchG) & Freistellung bei Feiertagsarbeit Jugendlicher (§ 18 Abs. 3 JArbSchG)
- MuSchG-Schutzfristen (§ 3), Stillzeiten (§ 7), Beschäftigungsverbote (§§ 11–16), Alleinarbeit & ärztliches Zeugnis / behördliche Genehmigung (§ 28 MuSchG)
- Mehrfachbeschäftigung bei mehreren Arbeitgebern (§ 2 Abs. 1 ArbZG), Aufzeichnungspflichten (§ 16 Abs. 2 ArbZG) & Ausnahmen nach § 18 Abs. 1 ArbZG (für Jugendliche unter 18 Jahren gilt vorrangig das JArbSchG nach § 18 Abs. 2 ArbZG; ArbZG-Regeln laufen zur Transparenz parallel mit)
- Abweichende Tarifverträge, Betriebsvereinbarungen und behördliche Bewilligungen (§§ 7, 13, 14, 15 ArbZG, § 21a JArbSchG)

---

## Systemvoraussetzungen & Entwicklung

- **Laufzeit (`dist/` / npm-Paket):** Node.js `>= 20` (Zero-Dependency ESM).
- **Entwicklung / `npm test`:** Node.js `>= 22.18` (nutzt native TypeScript-Ausführung ohne zusätzliche Test-Dependencies).

## Von der Vorprüfung zur produktiven Zeiterfassung (zeitstrom)

`arbzg-de` prüft Zeiten deterministisch und lokal ohne Cloud-Abhängigkeit. Für produktive Mitarbeiter-Zeiterfassung, NFC-Terminals, laufende Monatsbericht-Checks, Schichtplanung und eingerichtete DATEV-/Lohnexporte bietet **[zeitstrom](https://www.zeitstrom.com)** (Software 1 GmbH) u. a. den dauerhaft kostenlosen Basic-Tarif (bis 5 aktive Mitarbeiter) sowie den öffentlichen MCP-Endpunkt `https://mcp.zeitstrom.com/public`.

## Markenhinweis & Lizenz

- **Markenhinweis:** DATEV®, LODAS und Lohn und Gehalt sind eingetragene Marken der DATEV eG. `arbzg-de` ist ein unabhängiges Open-Source-Projekt von Software 1 GmbH (zeitstrom) ohne Partnerschaft, Sponsoring oder Zertifizierung durch die DATEV eG.
- **Lizenz:** [MIT](./LICENSE) — Software 1 GmbH (zeitstrom), ohne jegliche Gewährleistung (*WITHOUT WARRANTY OF ANY KIND*).
