#!/usr/bin/env node
/**
 * CLI for arbzg-de: deterministic German ArbZG, Holiday, DATEV-LODAS/LuG pre-checker & Local MCP.
 * Every CLI JSON output (including help, version, and errors) includes `tool: "arbzg-de"` and `legalNotice`.
 * Uses `process.exitCode` (never abrupt `process.exit`) so arbitrarily large piped JSON payloads drain cleanly.
 */

import fs from "node:fs";
import { parseArgs } from "node:util";
import { validateDatevBuffer, type DatevDialect } from "./datev.ts";
import { evaluateArbzg, getGermanHolidays, getRulesCatalog, PACKAGE_VERSION } from "./evaluate.ts";
import { startMcpServer } from "./mcp.ts";
import { LEGAL_BASIS_AS_OF, LEGAL_NOTICE, type ArbzgEvaluationInput, type StateInput } from "./types.ts";

const VALID_DIALECTS = new Set<DatevDialect>(["auto", "zeitstrom", "lodas", "lug"]);

// Gracefully handle downstream pipe closures (e.g. `arbzg-de rules --pretty | head -n 5`)
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") {
    process.exitCode = 0;
    return;
  }
  throw err;
});

function readBytes(filePath: string | undefined, useStdin: boolean): Uint8Array {
  if (useStdin || filePath === "-") {
    return fs.readFileSync(0);
  }
  if (!filePath) {
    throw new Error("Bitte Dateipfad angeben oder --stdin / - übergeben.");
  }
  return fs.readFileSync(filePath);
}

function printJson(obj: unknown, pretty: boolean, stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(`${JSON.stringify(obj, null, pretty ? 2 : undefined)}\n`);
}

function main(): void {
  let pretty = false;
  try {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        pretty: { type: "boolean", default: false },
        stdin: { type: "boolean", default: false },
        "strict-crlf": { type: "boolean", default: false },
        jarbschg: { type: "boolean" },
        muschg: { type: "boolean" },
        "assume-open-boundaries": { type: "boolean", default: false },
        augsburg: { type: "boolean", default: false },
        "maria-himmelfahrt": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
        dialect: { type: "string" },
        config: { type: "string" },
        "regular-lanr": { type: "string" },
        "expected-hours": { type: "string" },
        year: { type: "string" },
        state: { type: "string" },
      },
    });

    const { positionals, values } = parsed;
    pretty = Boolean(values.pretty);
    const command = positionals[0];

    if (values.version) {
      printJson(
        {
          tool: "arbzg-de",
          version: PACKAGE_VERSION,
          legalBasisAsOf: LEGAL_BASIS_AS_OF,
          legalNotice: LEGAL_NOTICE,
        },
        pretty,
      );
      process.exitCode = 0;
      return;
    }

    if (!command || command === "help" || values.help) {
      printJson(
        {
          tool: "arbzg-de",
          version: PACKAGE_VERSION,
          legalBasisAsOf: LEGAL_BASIS_AS_OF,
          usage: [
            "arbzg-de check <arbeitszeiten.json | -> [--stdin] [--jarbschg] [--muschg] [--assume-open-boundaries] [--pretty]",
            "arbzg-de datev <export.csv | -> [--stdin] [--dialect auto|zeitstrom|lodas|lug] [--config 'berater|mandant'] [--regular-lanr 1000] [--expected-hours '{\"101\":160}'] [--strict-crlf] [--pretty]",
            "arbzg-de holidays [--year 2026] [--state DE-BY] [--augsburg] [--maria-himmelfahrt] [--pretty]",
            "arbzg-de rules [--pretty]",
            "arbzg-de mcp",
          ],
          legalNotice: LEGAL_NOTICE,
        },
        true,
      );
      process.exitCode = 0;
      return;
    }

    if (command === "mcp") {
      startMcpServer();
      return;
    }

    if (command === "check") {
      const raw = new TextDecoder("utf-8").decode(readBytes(positionals[1], Boolean(values.stdin)));
      const input = JSON.parse(raw) as unknown;
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("Eingabe-JSON muss ein Objekt mit Feld `blocks` (Array) sein.");
      }
      const typedInput = input as ArbzgEvaluationInput;
      const result = evaluateArbzg({
        ...typedInput,
        ...(values.jarbschg !== undefined ? { includeJArbSchG: values.jarbschg } : {}),
        ...(values.muschg !== undefined ? { includeMuSchG: values.muschg } : {}),
        ...(values["assume-open-boundaries"] ? { assumeOpenBoundaries: true } : {}),
      });
      printJson(result, pretty);
      process.exitCode = result.summary.blockers > 0 ? 2 : 0;
      return;
    }

    if (command === "datev") {
      const bytes = readBytes(positionals[1], Boolean(values.stdin));
      let dialect: DatevDialect = "auto";
      if (values.dialect !== undefined) {
        if (!VALID_DIALECTS.has(values.dialect as DatevDialect)) {
          throw new Error(
            `Ungültiger --dialect Wert „${values.dialect}“ (erlaubt: auto, zeitstrom, lodas, lug).`,
          );
        }
        dialect = values.dialect as DatevDialect;
      }
      let expectedHoursByEmployee: Record<string, number> | undefined;
      if (values["expected-hours"] !== undefined) {
        const parsedHours = JSON.parse(values["expected-hours"]) as unknown;
        if (!parsedHours || typeof parsedHours !== "object" || Array.isArray(parsedHours)) {
          throw new Error("--expected-hours muss ein JSON-Objekt { Personalnummer: Stunden } sein.");
        }
        for (const [pnr, hrs] of Object.entries(parsedHours as Record<string, unknown>)) {
          if (typeof hrs !== "number" || !Number.isFinite(hrs) || hrs < 0) {
            throw new Error(
              `--expected-hours enthält ungültigen Wert für Personalnummer „${pnr}“: „${String(hrs)}“ (erwartet Zahl >= 0).`,
            );
          }
        }
        expectedHoursByEmployee = parsedHours as Record<string, number>;
      }

      const result = validateDatevBuffer(bytes, {
        dialect,
        ...(values.config !== undefined ? { expectedConfig: values.config } : {}),
        ...(values["regular-lanr"] !== undefined ? { regularHoursLanr: values["regular-lanr"] } : {}),
        ...(expectedHoursByEmployee !== undefined ? { expectedHoursByEmployee } : {}),
        strictCrlf: Boolean(values["strict-crlf"]),
      });
      printJson(result, pretty);
      process.exitCode = result.valid ? 0 : 2;
      return;
    }

    if (command === "holidays") {
      const year =
        values.year !== undefined ? Number(values.year) : new Date().getFullYear();
      if (!Number.isInteger(year) || year < 1900 || year > 2200) {
        throw new Error(`Ungültiges Jahr „${String(values.year)}“ (erwartet Ganzzahl 1900–2200).`);
      }
      const state = (values.state ?? "DE") as StateInput;
      const result = getGermanHolidays(year, {
        state,
        augsburgerFriedensfest: Boolean(values.augsburg),
        mariaHimmelfahrt: Boolean(values["maria-himmelfahrt"]),
      });
      printJson(result, pretty);
      process.exitCode = 0;
      return;
    }

    if (command === "rules") {
      printJson(getRulesCatalog(), pretty);
      process.exitCode = 0;
      return;
    }

    throw new Error(`Unbekannter Befehl: ${command}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    printJson(
      {
        tool: "arbzg-de",
        version: PACKAGE_VERSION,
        legalBasisAsOf: LEGAL_BASIS_AS_OF,
        error: message,
        legalNotice: LEGAL_NOTICE,
      },
      pretty,
      process.stderr,
    );
    process.exitCode = 1;
  }
}

main();
