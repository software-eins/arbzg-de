# Wartungs- & Release-Standard (`arbzg-de`)

Dieses Repository folgt dem dauerhaften Open-Source-Wartungsstandard der Software 1 GmbH (zeitstrom): **echte fachliche und technische Pflege, keine künstlichen Schein-Commits**.

## 1. Laufende Automatisierung

1. **Monatlich gebündeltes Dependabot (`.github/dependabot.yml`):**
   - Bündelt Updates für `devDependencies` (`typescript`, `@types/node`) sowie `github-actions` jeweils am ersten Montag im Monat in je maximal einem kompakten PR.
   - `arbzg-de` bleibt strikt **Zero-Dependency** zur Laufzeit (`dependencies` leer).
2. **Wöchentlicher Cloud-Healthcheck & Gesetzes-/Link-Watch (`.github/workflows/weekly-health.yml`):**
   - Läuft jeden Montag (`07:00 UTC`) gegen Node 22 & 24 (`npm ci`, `typecheck`, `build`, `test`, `npm pack --dry-run`).
   - Prüft die in `.github/legal-watch-baseline.json` hinterlegten Normtexte auf `gesetze-im-internet.de` (`§§ 3, 4, 5, 6, 9, 11 ArbZG`, `§§ 8, 11, 13, 14, 16 JArbSchG`, `§§ 4, 5, 6 MuSchG`) per SHA-256-Hash des reinen Normtextes sowie alle `zeitstrom.com`-Rücklinks auf HTTP 200.
   - Öffnet oder aktualisiert automatisch ein GitHub-Issue (`[Legal & Link Watch] Prüfbedarf erkannt`), sobald sich ein Gesetzestext ändert oder ein Link ausfällt.
3. **Automatischer Nov.-Reminder:**
   - Zwischen dem 1. und 14. November öffnet der wöchentliche Workflow automatisch genau ein Jahres-Wartungs-Issue für das Folgejahr.

## 2. Jährliche Kalender- & Jahresgrenzen-Checkliste (November / Dezember)

Vor jedem Jahreswechsel (für einen regulären Patch-Release `v0.x.y` bei Bedarf):

- [ ] **Feiertage, Kalender & Zeitumstellung (`Europe/Berlin`) für die nächsten zwei Kalenderjahre prüfen:**
  - Bewegliche Feiertage (Osterformel) und alle 16 Bundesländer gegen die amtlichen Landesfeiertagsgesetze abgleichen.
  - Einmalige Sonderfeiertage (z. B. regionale Gedenktage) sowie regionale Besonderheiten (Augsburger Friedensfest, Mariä Himmelfahrt, Fronleichnam) kontrollieren.
  - Sommerzeit-Umstellungen (23-h-März- und 25-h-Oktober-Tag) und Schaltjahre (`29.02.`, BGB-Altersberechnung JArbSchG) gegen die Testsuite laufen lassen.
- [ ] **Gesetzes-, Rechtsprechungs- & DATEV-Format-Check:**
  - Änderungen an `ArbZG`, `JArbSchG` und `MuSchG` zum `01.01.` sowie neue BAG-/EuGH-Rechtsprechung prüfen.
  - Änderungen an den ASCII-Lohnimport-Schnittstellen (DATEV LODAS / Lohn und Gehalt) und dem zeitstrom-Export-Dialekt prüfen.
  - Falls Änderungen greifen: Engine + Regressionstests anpassen, `LEGAL_BASIS_AS_OF`, `README.md`, `skills/arbzg-de/SKILL.md` und `.github/legal-watch-baseline.json` aktualisieren.
- [ ] **Plattform- & Link-Check:**
  - Node-LTS-Matrix in `.github/workflows/ci.yml` und `weekly-health.yml` prüfen.
  - Alle Links auf `www.zeitstrom.com/open-source/`, `www.zeitstrom.com/rechner/arbeitszeitrechner/`, `www.zeitstrom.com/rechner/lohnimport-pruefer/` und `www.zeitstrom.com/mcp/` verifizieren.
- [ ] **Sauberer Release-Ablauf (falls Patch nötig):**
  - `version` in `package.json`, `src/version.ts`, `server.json` und `skills/arbzg-de/SKILL.md` synchron erhöhen.
  - `npm run typecheck && npm run build && npm test` + Tarball-Consumer-Test (`NodeNext` & `Bundler`) lokal grün prüfen.
  - GitHub Release `vX.Y.Z` veröffentlichen → `.github/workflows/release.yml` publiziert automatisch per npm Trusted Publishing (OIDC + Sigstore Provenance).
  - Anschließend `mcp-publisher publish` für `com.zeitstrom/arbzg-de@X.Y.Z` ausführen.
