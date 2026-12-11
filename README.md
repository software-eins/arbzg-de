# arbzg-de

**Deterministische Berechnung nach den gesetzlichen Grundregeln des deutschen Arbeitszeitrechts (`ArbZG`, `JArbSchG`, `MuSchG`), alle 16 Bundesländer-Feiertage und Prüfer für DATEV-LODAS-/LuG-/zeitstrom-Lohnimportdateien — als Zero-Dependency TypeScript-Bibliothek (100 % Browser-kompatibel), CLI, Local-MCP-Server und Agent-Skill.**

Herausgegeben von **[zeitstrom](https://www.zeitstrom.com) (Software 1 GmbH)** als offene technische Referenz für deutsches Arbeitszeitrecht (`DE`) — orientiert an der Rechen- und Exportlogik von zeitstrom (mit dokumentierten Standalone-Härtungen).

> [!TIP]
> **Live im Browser testen (100 % client-side im Browser, ohne Datei-Upload):**
> - **Arbeitszeitrechner (`ArbZG`, `JArbSchG`, `MuSchG` & 16 Bundesländer):** [www.zeitstrom.com/rechner/arbeitszeitrechner/](https://www.zeitstrom.com/rechner/arbeitszeitrechner/)
> - **Lohnimport-Prüfer für DATEV (`LODAS` & `Lohn und Gehalt`):** [www.zeitstrom.com/rechner/lohnimport-pruefer/](https://www.zeitstrom.com/rechner/lohnimport-pruefer/)
> - **Open-Source-Übersicht von zeitstrom:** [www.zeitstrom.com/open-source/](https://www.zeitstrom.com/open-source/)

> [!IMPORTANT]
> **Rechtlicher Hinweis (`legalNotice`, Rechtsstand `2026-12-10`):**  
> *Technische Berechnung nach den gesetzlichen Grundregeln des Arbeitszeitrechts (ArbZG, JArbSchG, MuSchG) auf Basis der übergebenen Daten. Keine Rechtsberatung und keine Prüfung des Einzelfalls. Tarifverträge, Betriebsvereinbarungen, behördliche Ausnahmen und Vertragsklauseln sind nicht berücksichtigt (siehe notChecked). Herausgeber: Software 1 GmbH (zeitstrom).*  
> Dieser Hinweis und das Rechtsstand-Feld `legalBasisAsOf` sind verbindlich in jeder fachlichen JSON-Ausgabe (Library, CLI inkl. Hilfe/Version/`stderr`-Fehler sowie alle 4 MCP-Tools inkl. Fehler-Payloads) enthalten.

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
   - **§ 4 ArbZG**: Mindestpausen (`> 6 h → 30 min`, `> 9 h → 45 min`, `A03`), Stückelung erst ab `≥ 15 min` (BAG-Rechtsprechung: Pausen direkt am Schichtanfang/-ende zählen nicht als Unterbrechung), Erkennung `> 6 h` ununterbrochener Arbeit bei expliziten Pausenintervallen oder gesplitteten Blöcken (`A03b`), sowie zeitstrom-Pausenabzugsautomatik (`automaticBreakMinutes`).
   - **§ 5 ArbZG**: Mindestruhezeit `11 h` (`A04`), Branchen-Verkürzung auf `10 h` mit chronologischem `12 h`-Ausgleich im Kalendermonat oder innerhalb von 28 Tagen (`A05` / `A06`).
   - **§ 6 ArbZG**: Nachtarbeit `> 2 h` in Nachtzeit (`23:00–06:00` oder `22:00–05:00`) über `8 h` (`A13`) und `> 3` Nachtdienste in Folge (`A14`).
   - **§§ 9, 10, 11, 13 ArbZG**: Sonn- und Feiertagsarbeit (`A09`), Ersatzruhetage (`±13` Tage Sonntag, `±55` Tage Werktags-Feiertag, `A10` / `A11`), mindestens `15` beschäftigungsfreie Sonntage pro Kalenderjahr (`A12`).
   - **Datenintegrität**: Zeitliche Überlappungen (`P01`, `severity: "blocker"`) & Null-Sekunden-Blöcke (`P00`, `severity: "warning"`).
2. **Schutzgesetze (`JArbSchG` & `MuSchG`)** — automatisch aktiv, sobald `protections` übergeben werden (per Flag gezielt steuerbar):
   - **JArbSchG (`J01–J10`)**: `§§ 4, 8, 11, 12, 13, 14, 15, 16, 17, 18 JArbSchG` inkl. BGB-Altersberechnung am `29.02.`, 12-h-Schichttrennung, Werktags-Ausgleich nach § 8 Abs. 2a JArbSchG (inkl. Samstags-Berücksichtigung bei `youthSaturday: "allowed"` innerhalb der 5-Tage-Woche nach § 15 JArbSchG), Schutzgrenzen am `24.12.`/`31.12.` nach `14:00 Uhr` (§ 18 Abs. 1, 2 JArbSchG) sowie am `25.12.`, `01.01.`, Ostersonntag und `01.05.`.
   - **MuSchG (`M01–M06`)**: `§§ 4, 5, 6, 28 MuSchG` inkl. Doppelwoche (`90 h` / `80 h`), 11-h-Ruhezeit, Nachtarbeits-Einwilligung (`20–22 Uhr`) und Ersatzruhetag (`M05`): `arbzg-de` rechnet nach dem herrschenden **35-h-Modell** (`11 h` ununterbrochene Nachtruhezeit + `24 h` Ersatzruhetag nach § 6 Abs. 1 S. 2 Nr. 3 MuSchG, dokumentiert im Befund-Kontext `rest_model`) und schließt unbekannte Wochen sowie Abwesenheiten konservativ aus. Eine strengere Auslegung („11 h vor 00:00 Uhr des Ersatzruhetags“) ist rechtlich ebenfalls vertretbar, würde aber normale Tagschichten bis 16:00 Uhr am Vortag ausschließen.
3. **Alle 16 Bundesländer-Feiertage (`DE` + `DE-BW` … `DE-TH`)**:
   - Nachvollziehbare Berechnung (2000–2040 gegen `holidays==0.68` abgeglichen, 697 Bundesland-Jahre) inkl. **Buß- und Bettag** (`DE-SN`), **Frauentag** (`DE-BE` ab 2019, `DE-MV` ab 2023), **Weltkindertag** (`DE-TH` ab 2019), Berliner Sonderfeiertage (`08.05.2020`, `08.05.2025`, `17.06.2028`), **Augsburger Hohes Friedensfest** (`08.08.`, Art. 1 Abs. 2 BayFTG, `augsburgerFriedensfest: true`) und **Mariä Himmelfahrt** (`15.08.`, `DE-SL` sowie katholische Gemeinden in Bayern mit `mariaHimmelfahrt: true`).
4. **Prüfer für DATEV-Lohnimportdateien (`LODAS`, `Lohn und Gehalt`, `zeitstrom`)**:
   - Byte-Level-Kodierungserkennung (`ASCII`, `UTF-8`, `UTF-8 BOM`, `Windows-1252/ANSI`, `UTF-16`, `\uFFFD`).
   - **Format nach DATEV-LODAS-ASCII-Schnittstellenbeschreibung (Dok.-Nr. 1080789)**: `[Allgemein]`, `Ziel=LODAS` (`LO17712`), Windows-CRLF (`LO17771`), `Stringbegrenzer='`, `Datumsformat`, Multi-Satzart-`[Satzbeschreibung]` (`1;u_lod_bwd_buchung_standard;pnr#bwd;...`) mit Spaltenmapping, `bs_nr=71/72` (ohne Lohnart) & `bs_nr=2` (Euro-Beträge), `BetrieblichePNrVerwenden=Ja`.
   - **Format nach DATEV Lohn und Gehalt (LuG, Dok.-Nr. 9231985)**: Semikolon-Bewegungsdaten mit `Stunden`, `Tage`, `Betrag`, `TagNr` (`01–31`), `Kostenstelle`, `Kostenträger`, `Abrechnungsmonat`.
   - **zeitstrom-Lohnexport**: 10-Spalten-Format (`Beraternummer;Mandantennummer;MM/YYYY` + 10 Spalten) & Legacy-3-Spalten-Format, inkl. Stunden-Abgleich gegen ArbZG-Auswertungen (`expectedHoursByEmployee`).

---

## Schnellstart

### TypeScript / JavaScript (Node & Browser)

```ts
import { evaluateArbzg, validateDatevBuffer, getGermanHolidays } from "arbzg-de";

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

console.log(result.summary.noStatutoryLimitHit);
console.log(result.findings);
console.log(result.legalBasisAsOf, result.legalNotice);
```

### CLI & Local-MCP

```bash
# Arbeitszeiten aus Datei oder stdin berechnen
npx arbzg-de check ./arbeitszeiten.json --pretty
cat ./arbeitszeiten.json | npx arbzg-de check --stdin --pretty

# Lohnimportdatei (DATEV LODAS / LuG / zeitstrom) auf Format & Plausibilität kontrollieren
npx arbzg-de datev ./export.csv --dialect auto --config '12345|67890' --pretty

# Deutsche Feiertage abfragen
npx arbzg-de holidays --year 2026 --state DE-BY --augsburg --maria-himmelfahrt --pretty

# Regelkatalog inkl. Gesetzesfundstellen & notChecked abrufen
npx arbzg-de rules --pretty

# Lokalen Zero-Dependency MCP-Server über stdio starten (Claude, Cursor, Antigravity, n8n)
npx -y arbzg-de@0.1.1 mcp
```

---

## Was ausdrücklich NICHT automatisch berücksichtigt wird (`notChecked`)

- Lage der Pausen („im Voraus feststehend“, § 4 S. 1 ArbZG) sowie Pausenlage bei reiner Summenangabe ohne explizite Pausenintervalle
- Pausenlage nach § 11 Abs. 2 JArbSchG (1-h-Abstand zu Schichtbeginn/-ende & max. 4,5 h am Stück)
- Nachtarbeitnehmer-Ausgleich (§ 6 Abs. 2 ArbZG) & Ersatzruhetag im unmittelbaren Anschluss an eine Ruhezeit (§ 11 Abs. 4 ArbZG)
- Schichtbetriebs-Vorverlegung (§ 9 Abs. 2, 3 ArbZG) & 24-h-Werktagsgrenze bei getrennten Diensten am selben Tag
- Berufsschulzeiten (§ 9 JArbSchG), Altersgrenzen / Vollzeitschulpflicht (§§ 2, 5, 7 JArbSchG), Soll-Regel 2 freie Samstage (§ 16 Abs. 2 S. 2 JArbSchG) & Freistellung bei Feiertagsarbeit Jugendlicher (§ 18 Abs. 3 JArbSchG)
- MuSchG-Schutzfristen (§ 3), Stillzeiten (§ 7), Beschäftigungsverbote (§§ 11–16), Alleinarbeit & ärztliches Zeugnis / behördliche Genehmigung (§ 28 MuSchG)
- Mehrfachbeschäftigung bei mehreren Arbeitgebern (§ 2 Abs. 1 ArbZG), Aufzeichnungspflichten (§ 16 Abs. 2 ArbZG) & Ausnahmen nach § 18 Abs. 1 ArbZG (für Jugendliche unter 18 Jahren gilt vorrangig das JArbSchG nach § 18 Abs. 2 ArbZG; ArbZG-Regeln laufen zur Transparenz parallel mit)
- Abweichende Tarifverträge, Betriebsvereinbarungen und behördliche Bewilligungen (§§ 7, 13, 14, 15 ArbZG, § 21a JArbSchG)

---

## Systemvoraussetzungen & Entwicklung

- **Laufzeit (`dist/` / npm-Paket):** Node.js `>= 20` oder jeder moderne Browser/Bundler (Zero-Dependency ESM, `"sideEffects": false`, `0` `node:*`-Imports im Core).
- **Entwicklung / `npm test`:** Node.js `>= 22.18` (nutzt native TypeScript-Ausführung ohne zusätzliche Test-Dependencies).

---

## zeitstrom MCP-Ökosystem & produktive Zeiterfassung

`arbzg-de` rechnet deterministisch und lokal ohne Cloud-Abhängigkeit. Für produktive Mitarbeiter-Zeiterfassung, NFC-/Wallet-Terminals, laufende Monatsberichte, Dienstplanung und eingerichtete Lohnexporte betreibt **[zeitstrom](https://www.zeitstrom.com)** (Software 1 GmbH) außerdem einen kostenlosen Basic-Tarif (bis 5 aktive Mitarbeiter) sowie die offiziell in der [MCP Registry](https://www.zeitstrom.com/mcp/) gelisteten Endpunkte:

| MCP-Server (Official MCP Registry) | Transport / Endpunkt | Zweck |
|---|---|---|
| **`com.zeitstrom/arbzg-de`** | `stdio` (`npx -y arbzg-de@0.1.1 mcp`) | Lokale ArbZG-/JArbSchG-/MuSchG-, Feiertags- & Lohnimport-Tools (4 Tools) |
| **`com.zeitstrom/mcp`** | `https://mcp.zeitstrom.com/mcp` (OAuth 2.1) | Produktive zeitstrom-Zeiterfassung (21 Live-Tools für alle Tarife inkl. Basic) |
| **`com.zeitstrom/mcp-public`** | `https://mcp.zeitstrom.com/public` (Zero-Auth) | Kostenloses zeitstrom-Basic-Konto direkt anlegen (bis 5 aktive Mitarbeiter) |
| **`com.zeitstrom/advisor`** | `https://www.zeitstrom.com/api/mcp` (Zero-Auth) | Read-Only TCO-, Terminal-, ROI- & Angebots-Tools |

### Glama MCP Server Listing

`arbzg-de` ist öffentlich im [Glama MCP Server Directory (`software-eins/arbzg-de`)](https://glama.ai/mcp/servers/software-eins/arbzg-de) gelistet. Auf der Listing-Seite lassen sich vor der lokalen Installation:

- alle verfügbaren MCP-Tools sowie der Qualitäts-Score direkt einsehen,
- der MCP-Server online über den [MCP Inspector](https://glama.ai/mcp/inspector) ausprobieren.

<a href="https://glama.ai/mcp/servers/software-eins/arbzg-de">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/software-eins/arbzg-de/badge" alt="arbzg-de MCP server" />
</a>

---

## Markenhinweis & Lizenz

- **Markenhinweis:** DATEV ist eine eingetragene Marke der DATEV eG. LODAS und Lohn und Gehalt sind Marken bzw. Produktbezeichnungen der DATEV eG. Dieser Prüfer ist ein unabhängiges Angebot der Software 1 GmbH (zeitstrom). Er wird von der DATEV eG weder angeboten noch geprüft, zertifiziert oder unterstützt. Die Bezeichnungen werden nur genannt, um die unterstützten Dateiformate zu benennen.
- **Lizenz:** [MIT](./LICENSE) — Software 1 GmbH (zeitstrom).
- **Haftungshinweis für Deutschland:** Maßgeblich ist die MIT-Lizenz. Soweit deutsches Recht zwingend gilt, haftet die Software 1 GmbH für Vorsatz und grobe Fahrlässigkeit, für Schäden aus der Verletzung von Leben, Körper oder Gesundheit sowie nach dem Produkthaftungsgesetz. Die Ergebnisse sind technische Berechnungen auf Basis der übergebenen Daten; sie ersetzen keine Rechts- oder Steuerberatung.
