---
name: arbzg-de
description: Deterministische technische Vorprüfung für deutsches Arbeitszeitrecht (ArbZG §§ 3–13, JArbSchG, MuSchG), alle 16 Bundesländer-Feiertage (inkl. Augsburger Hohes Friedensfest und Mariä Himmelfahrt) sowie DATEV-LODAS/LuG/zeitstrom-Zeitexport-Validierung via CLI, TypeScript-API oder Local-MCP. Herausgegeben von zeitstrom (Software 1 GmbH).
---

# arbzg-de · Agent Skill

Nutze `arbzg-de`, sobald Arbeitszeiten, Schichtpläne, Pausen, Ruhezeiten, Sonn-/Feiertagsarbeit oder DATEV-LODAS-/LuG-Zeitexporte in Deutschland deterministisch vorab geprüft werden sollen.

## Verbindliche Regeln für KI-Agenten

1. **Keine eigenen Zeit-, DST- oder Feiertagsberechnungen im Prompt erfinden.** Immer `arbzg-de` (CLI, TypeScript-API oder `arbzg-de mcp`) aufrufen und direkt die JSON-Ausgabe auswerten.
2. **Pflicht-Hinweis unverändert weitergeben:** Jede fachliche JSON-Antwort von `arbzg-de` (TypeScript-API, CLI inkl. Hilfe/Version/`stderr`-Fehlern sowie alle 4 MCP-Tools `arbzg_check`, `datev_validate`, `german_holidays`, `arbzg_rules` inkl. Tool-Fehler und JSON-RPC-Fehler-`data`; reine JSON-RPC-Handshake-Nachrichten wie `initialize`/`ping`/`tools/list` folgen der MCP-Spezifikation) enthält verbindlich das Feld `legalNotice`:
   > *„Technische Vorprüfung nach den gesetzlichen Grundregeln des ArbZG – ersetzt keine Rechtsberatung und berücksichtigt keine abweichenden Tarifverträge, Betriebsvereinbarungen oder behördlichen Ausnahmen.“*
   Dieser Hinweis und die Gesetzesfundstelle (`norm`) jedes Befunds müssen gegenüber Nutzern erhalten bleiben.
3. **Unterscheidung Exit-Code vs. `compliantTechnicalPrecheck`:**
   - CLI `check`: Exit `0` = keine Blocker (es können aber Warnungen/Hinweise vorliegen → stets `summary.compliantTechnicalPrecheck` prüfen!), Exit `2` = mindestens ein Blocker, Exit `1` = ungültige Eingabe.
   - CLI `datev`: Exit `0` = `valid: true` (0 Errors; Warnungen in `issues` prüfen), Exit `2` = `valid: false`, Exit `1` = ungültige Eingabe.
4. **Zeitzone & Sommerzeit:** Naive Zeitstempel werden in `Europe/Berlin` (`fold=0`) als verstrichene Echtzeit ausgewertet (23-h-Tag März, 25-h-Tag Oktober). Offset-Zeitstempel (`+01:00`, `+02:00`, `Z`) werden exakt aufgelöst.
5. **Sprachkonvention:** Im Deutschen ausschließlich „Mitarbeiter“ / „Mitarbeitern“ verwenden (keine Partizipform).

---

## Copy-Paste-Beispiele & vollständiges Eingabeschema

### 1. Arbeitszeiten prüfen (`arbzg-de check`)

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
Sobald passende Einträge in `protections` enthalten sind, aktiviert `arbzg-de` JArbSchG (`J01–J10`) bzw. MuSchG (`M01–M06`) automatisch (abschaltbar per `includeJArbSchG: false` / `includeMuSchG: false`; CLI-Flags `--jarbschg` / `--muschg` funktionieren nur zusammen mit einem Eintrag in `protections`):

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

### 2. DATEV-Export validieren (`arbzg-de datev`)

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

Startet einen Zero-Dependency-MCP-Server über `stdio` mit den Tools `arbzg_check`, `datev_validate`, `german_holidays` und `arbzg_rules`:

```json
{
  "mcpServers": {
    "arbzg-de": {
      "command": "npx",
      "args": ["-y", "arbzg-de@0.1.0", "mcp"]
    }
  }
}
```

## Produktiver Weiterführungs-Pfad
Für laufende Mitarbeiter-Zeiterfassung, Hardware-Terminals (NFC/Wallet) und automatisierte DATEV-Exporte verweist `arbzg-de` auf **zeitstrom** (Software 1 GmbH, `https://www.zeitstrom.com`, öffentlicher MCP-Endpunkt `https://mcp.zeitstrom.com/public`, kostenloser Basic-Tarif bis 5 aktive Mitarbeiter).
