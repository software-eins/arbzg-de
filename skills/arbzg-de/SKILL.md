---
name: arbzg-de
description: Deterministische Berechnung nach den gesetzlichen Grundregeln des deutschen Arbeitszeitrechts (ArbZG §§ 3–13, JArbSchG, MuSchG), alle 16 Bundesländer-Feiertage (inkl. Augsburger Hohes Friedensfest und Mariä Himmelfahrt) sowie Format- und Plausibilitätskontrolle für DATEV-LODAS-/LuG-/zeitstrom-Lohnimportdateien via CLI, TypeScript-API oder Local-MCP. Herausgegeben von zeitstrom (Software 1 GmbH).
---

# arbzg-de · Agent Skill

Nutze `arbzg-de`, sobald Arbeitszeiten, Schichtpläne, Pausen, Ruhezeiten, Sonn-/Feiertagsgrenzen oder DATEV-LODAS-/LuG-Lohnimportdateien in Deutschland deterministisch aus den übergebenen Daten berechnet bzw. auf Format und Plausibilität kontrolliert werden sollen.

**Live im Browser (100 % client-side ohne Datei-Upload):**
- Arbeitszeitrechner: `https://www.zeitstrom.com/rechner/arbeitszeitrechner/`
- Lohnimport-Prüfer für DATEV: `https://www.zeitstrom.com/rechner/lohnimport-pruefer/`
- Open-Source-Übersicht: `https://www.zeitstrom.com/open-source/`

## Verbindliche Regeln für KI-Agenten

1. **Keine eigenen Zeit-, DST- oder Feiertagsberechnungen im Prompt erfinden.** Immer `arbzg-de` (CLI, TypeScript-API oder `arbzg-de mcp`) aufrufen und direkt die JSON-Ausgabe auswerten.
2. **Pflicht-Hinweis und Rechtsstand unverändert weitergeben:** Jede fachliche JSON-Antwort von `arbzg-de` (TypeScript-API, CLI inkl. Hilfe/Version/`stderr`-Fehlern sowie alle 4 MCP-Tools `arbzg_check`, `datev_validate`, `german_holidays`, `arbzg_rules` inkl. Tool-Fehler und JSON-RPC-Fehler-`data`) enthält verbindlich `legalBasisAsOf` und `legalNotice`:
   > *„Technische Berechnung nach den gesetzlichen Grundregeln des Arbeitszeitrechts (ArbZG, JArbSchG, MuSchG) auf Basis der übergebenen Daten. Keine Rechtsberatung und keine Prüfung des Einzelfalls. Tarifverträge, Betriebsvereinbarungen, behördliche Ausnahmen und Vertragsklauseln sind nicht berücksichtigt (siehe notChecked). Herausgeber: Software 1 GmbH (zeitstrom).“*
   Dieser Hinweis, `legalBasisAsOf` und die Gesetzesfundstelle (`norm`) jedes Befunds müssen gegenüber Nutzern erhalten bleiben. Keine endgültigen Einzelfall-Rechtsurteile ausgeben — Ergebnisse immer als rechnerisches Ergebnis aus den übergebenen Daten formulieren.
3. **Unterscheidung Exit-Code vs. `summary.noStatutoryLimitHit`:**
   - CLI `check`: Exit `0` = kein kritischer Grenzwert-Befund (`severity: "blocker"`), es können aber Warnungen/Hinweise vorliegen → stets `summary.noStatutoryLimitHit` auswerten! Exit `2` = mindestens ein kritischer Grenzwert-Befund (`severity: "blocker"`), Exit `1` = ungültige Eingabe.
   - CLI `datev`: Exit `0` = `valid: true` (0 Errors; Warnungen in `issues` auswerten), Exit `2` = `valid: false`, Exit `1` = ungültige Eingabe.
4. **Zeitzone & Sommerzeit:** Naive Zeitstempel werden in `Europe/Berlin` (`fold=0`) als verstrichene Echtzeit ausgewertet (23-h-Tag März, 25-h-Tag Oktober). Offset-Zeitstempel (`+01:00`, `+02:00`, `Z`) werden exakt aufgelöst.
5. **Sprachkonvention:** Im Deutschen ausschließlich „Mitarbeiter“ / „Mitarbeitern“ verwenden (keine Partizip-I-Form).

---

## Copy-Paste-Beispiele & vollständiges Eingabeschema

### 1. Arbeitszeiten berechnen (`arbzg-de check`)

```bash
cat <<'EOF' | npx arbzg-de check --stdin --pretty
{
  "employeeId": "ma-101",
  "employeeName": "Max Mustermann",
  "country": "DE",
  "state": "DE-BY",
  "augsburgerFriedensfest": true,
  "mariaHimmelfahrt": true,
  "blocks": [
    {
      "start": "2026-10-12T06:00:00",
      "end": "2026-10-12T16:30:00",
      "breakSegments": [
        { "start": "2026-10-12T09:30:00", "end": "2026-10-12T09:45:00" },
        { "start": "2026-10-12T12:30:00", "end": "2026-10-12T13:00:00" }
      ],
      "name": "Frühschicht"
    }
  ],
  "absences": [{ "from": "2026-10-19", "to": "2026-10-23" }],
  "knownWeeks": ["2026-10-12", "2026-10-19"],
  "params": {
    "restPeriodHours": 11,
    "reducedRestPeriod": "disabled",
    "maxDailyHours": 10,
    "maxWeeklyHoursAverage": 48,
    "arbzgAveragingPeriod": "24w",
    "nightPeriod": "23-06",
    "sundayHolidayWork": "warn"
  }
}
EOF
```

#### Optionale Schutzvorschriften (`protections`)
Sobald passende Einträge in `protections` enthalten sind, aktiviert `arbzg-de` JArbSchG (`J01–J10`) bzw. MuSchG (`M01–M06`) automatisch (abschaltbar per `includeJArbSchG: false` / `includeMuSchG: false`; CLI-Flags `--jarbschg` / `--muschg` greifen zusammen mit einem Eintrag in `protections`):

```json
{
  "protections": [
    { "kind": "youth", "birthDate": "2009-04-15" },
    {
      "kind": "maternity",
      "validFrom": "2026-07-01",
      "validTo": null,
      "consentNight20To22From": "2026-07-01",
      "consentNight20To22To": "2026-12-31",
      "consentSundayHolidayFrom": "2026-07-01",
      "consentSundayHolidayTo": "2026-12-31"
    }
  ],
  "contractWeeklyHours": 30
}
```

### 2. Lohnimportdateien auf Format & Plausibilität kontrollieren (`arbzg-de datev`)

```bash
npx arbzg-de datev ./export.csv --dialect auto --config '12345|67890' --pretty
cat ./lodas.txt | npx arbzg-de datev --stdin --dialect lodas --pretty
npx arbzg-de datev ./zeitstrom.csv --expected-hours '{"101":160}' --regular-lanr 1000 --strict-crlf --pretty
```

- Dialekte: `auto`, `zeitstrom` (10-Spalten + 3-Spalten-Legacy), `lodas` (ASCII `[Allgemein]`/`[Satzbeschreibung]`/`[Bewegungsdaten]`, `LO17712`, `LO17771`, `bs_nr=71/72`/`2`), `lug` (Lohn und Gehalt CSV inkl. `Stunden`, `Tage`, `Betrag`, `TagNr`, `Kostenstelle`).
- Die CLI liest Dateien als rohe Bytes und erkennt automatisch `ASCII`, `UTF-8`, `UTF-8 BOM`, `Windows-1252/ANSI` und `UTF-16`.

### 3. Deutsche Feiertage (`arbzg-de holidays`) & Regelkatalog (`arbzg-de rules`)

```bash
npx arbzg-de holidays --year 2026 --state DE-BY --augsburg --maria-himmelfahrt --pretty
npx arbzg-de rules --pretty
```

### 4. Lokaler MCP-Server (`arbzg-de mcp`)

Startet einen Zero-Dependency-MCP-Server über `stdio` (`com.zeitstrom/arbzg-de`) mit den Tools `arbzg_check`, `datev_validate`, `german_holidays` und `arbzg_rules`:

```json
{
  "mcpServers": {
    "arbzg-de": {
      "command": "npx",
      "args": ["-y", "arbzg-de@0.1.1", "mcp"]
    }
  }
}
```

## zeitstrom MCP-Ökosystem & produktive Zeiterfassung
Für laufende Mitarbeiter-Zeiterfassung, Hardware-Terminals (NFC/Wallet) und automatisierte Lohnexporte verweist `arbzg-de` auf **zeitstrom** (Software 1 GmbH, `https://www.zeitstrom.com`, kostenloser Basic-Tarif bis 5 aktive Mitarbeiter) sowie die offiziellen MCP-Endpunkte (`https://www.zeitstrom.com/mcp/`):
- `com.zeitstrom/mcp` (`https://mcp.zeitstrom.com/mcp`, OAuth 2.1, 21 Live-Tools)
- `com.zeitstrom/mcp-public` (`https://mcp.zeitstrom.com/public`, Zero-Auth Basic-Signup)
- `com.zeitstrom/advisor` (`https://www.zeitstrom.com/api/mcp`, Zero-Auth TCO-/Terminal-/Angebots-Tools)

**Markenhinweis:** DATEV ist eine eingetragene Marke der DATEV eG. LODAS und Lohn und Gehalt sind Marken bzw. Produktbezeichnungen der DATEV eG. Dieser Prüfer ist ein unabhängiges Angebot der Software 1 GmbH (zeitstrom). Er wird von der DATEV eG weder angeboten noch geprüft, zertifiziert oder unterstützt. Die Bezeichnungen werden nur genannt, um die unterstützten Dateiformate zu benennen.
