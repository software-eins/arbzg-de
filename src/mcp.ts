/**
 * Zero-dependency Local stdio MCP server (JSON-RPC 2.0) for arbzg-de.
 * Exposes `arbzg_check`, `datev_validate`, `german_holidays`, and `arbzg_rules`
 * for Claude Desktop, Claude Code, Cursor, Antigravity, and n8n.
 */

import { validateDatevExport, type DatevDialect } from "./datev.ts";
import { evaluateArbzg, getGermanHolidays, getRulesCatalog, PACKAGE_VERSION } from "./evaluate.ts";
import { LEGAL_BASIS_AS_OF, LEGAL_NOTICE, type ArbzgEvaluationInput, type StateInput } from "./types.ts";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const VALID_DIALECTS = new Set<DatevDialect>(["auto", "zeitstrom", "lodas", "lug"]);

function parseOptionalStrictBoolean(val: unknown, name: string): boolean | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== "boolean") {
    throw new Error(`Parameter \`${name}\` muss ein Boolean (true/false) sein, erhalten: ${JSON.stringify(val)}.`);
  }
  return val;
}

const MCP_TOOLS = [
  {
    name: "arbzg_check",
    description:
      "Berechnet Arbeitszeiten, Pausen, Ruhezeiten und Sonn-/Feiertagsgrenzen aus den übergebenen Werten nach den gesetzlichen Grundregeln (ArbZG §§ 3–13, optional JArbSchG/MuSchG) inkl. Europe/Berlin-DST und 16 Bundesländer-Feiertagen. Herausgegeben von zeitstrom (Software 1 GmbH).",
    inputSchema: {
      type: "object",
      required: ["blocks"],
      properties: {
        employeeId: { type: "string" },
        employeeName: { type: "string" },
        country: { type: "string", default: "DE" },
        state: {
          type: "string",
          description: "Bundesland-Code (DE, DE-BW, DE-BY, DE-BE, DE-BB, DE-HB, DE-HH, DE-HE, DE-MV, DE-NI, DE-NW, DE-RP, DE-SL, DE-SN, DE-ST, DE-SH, DE-TH).",
        },
        augsburgerFriedensfest: { type: "boolean" },
        mariaHimmelfahrt: { type: "boolean" },
        includeJArbSchG: { type: "boolean" },
        includeMuSchG: { type: "boolean" },
        assumeOpenBoundaries: { type: "boolean" },
        blocks: {
          type: "array",
          items: {
            type: "object",
            required: ["start", "end"],
            properties: {
              start: { type: "string", description: "ISO-8601 Zeitstempel (Europe/Berlin lokal oder mit Offset)." },
              end: { type: "string" },
              breakMinutes: { type: "number" },
              breakSeconds: { type: "number" },
              breakSegments: {
                type: "array",
                items: {
                  type: "object",
                  required: ["start", "end"],
                  properties: { start: { type: "string" }, end: { type: "string" } },
                },
              },
              date: { type: "string" },
              shiftId: { type: "string" },
              name: { type: "string" },
            },
          },
        },
        absences: {
          type: "array",
          items: {
            type: "object",
            required: ["from", "to"],
            properties: { from: { type: "string" }, to: { type: "string" } },
          },
        },
        window: {
          type: "object",
          required: ["from", "to"],
          properties: {
            from: { type: "string", description: "Auswertungsfenster Beginn (YYYY-MM-DD)." },
            to: { type: "string", description: "Auswertungsfenster Ende (YYYY-MM-DD)." },
          },
        },
        customHolidays: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              date: { type: "string" },
              name: { type: "string" },
              legal: { type: "boolean" },
            },
          },
        },
        contractWeeklyHours: { type: "number", description: "Vertragliche Wochenarbeitszeit in Stunden (> 0, z. B. für M06 Teilzeit-MuSchG)." },
        referenceSecondsByWeekday: {
          type: "array",
          items: { type: "number" },
          minItems: 7,
          maxItems: 7,
          description: "Optional 7 Werte (Mo–So) mit regulärer Tagesarbeitszeit in Sekunden für J02-Feiertagsgutschriften.",
        },
        checkUninterruptedSixHours: { type: "boolean", default: true },
        includeContract: { type: "boolean", default: true },
        protections: {
          type: "array",
          items: {
            type: "object",
            required: ["kind"],
            properties: {
              kind: { type: "string", enum: ["youth", "maternity"] },
              birthDate: { type: "string", description: "Pflicht bei kind='youth' (YYYY-MM-DD)." },
              validFrom: { type: "string", description: "Pflicht bei kind='maternity' (YYYY-MM-DD)." },
              validTo: { type: ["string", "null"] },
              consentNight20To22From: { type: ["string", "null"] },
              consentNight20To22To: { type: ["string", "null"] },
              consentSundayHolidayFrom: { type: ["string", "null"] },
              consentSundayHolidayTo: { type: ["string", "null"] },
            },
          },
        },
        knownWeeks: { type: "array", items: { type: "string" } },
        params: {
          type: "object",
          properties: {
            restPeriodHours: { type: "number", default: 11 },
            reducedRestPeriod: { type: "string", enum: ["disabled", "enabled"], default: "disabled" },
            maxDailyHours: { type: "number", default: 10 },
            maxWeeklyHoursAverage: { type: "number", default: 48 },
            arbzgAveragingPeriod: { type: "string", enum: ["24w", "6m", "12m"], default: "24w" },
            nightPeriod: { type: "string", enum: ["23-06", "22-05"], default: "23-06" },
            sundayHolidayWork: { type: "string", enum: ["warn", "exception"], default: "warn" },
            breakToleranceSeconds: { type: "number", default: 0 },
            youthLatestEnd: { type: "string", enum: ["20", "21", "22", "23"], default: "20" },
            youthEarliestStart: { type: "string", enum: ["6", "5", "4"], default: "6" },
            youthSaturday: { type: "string", enum: ["forbidden", "allowed"], default: "forbidden" },
            youthSundayHoliday: { type: "string", enum: ["forbidden", "allowed"], default: "forbidden" },
            youthShiftLength: { type: "string", enum: ["10", "11"], default: "10" },
            maxWeeklyHours: { type: ["number", "null"] },
            maxShiftsPerWeek: { type: ["number", "null"] },
            maxMonthlyHours: { type: ["array", "null"] },
            minShiftDurationHours: { type: ["number", "null"] },
          },
        },
      },
    },
  },
  {
    name: "datev_validate",
    description:
      "Kontrolliert DATEV-LODAS-ASCII-, DATEV-Lohn-und-Gehalt-(LuG)- oder zeitstrom-Lohnimportdateien auf Format-, Kodierungs-, Dezimalkomma-, Kopfzeilen-, LANr- und Stundenplausibilität.",
    inputSchema: {
      type: "object",
      required: ["content"],
      properties: {
        content: { type: "string", description: "Inhalt der DATEV-CSV/ASCII-Datei." },
        dialect: { type: "string", enum: ["auto", "zeitstrom", "lodas", "lug"], default: "auto" },
        expectedConfig: { type: "string", description: "Beraternummer|Mandantennummer (z. B. 12345|67890)." },
        strictCrlf: { type: "boolean" },
        regularHoursLanr: { type: "string", default: "1000" },
        expectedHoursByEmployee: { type: "object", additionalProperties: { type: "number" } },
      },
    },
  },
  {
    name: "german_holidays",
    description:
      "Liefert alle gesetzlichen Feiertage Deutschlands für ein Jahr und Bundesland (DE + alle 16 Bundesländer inkl. optionalem Augsburger Hohem Friedensfest und Mariä Himmelfahrt in Bayern).",
    inputSchema: {
      type: "object",
      required: ["year"],
      properties: {
        year: { type: "integer", minimum: 1900, maximum: 2200 },
        state: { type: "string", default: "DE" },
        augsburgerFriedensfest: { type: "boolean", default: false },
        mariaHimmelfahrt: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "arbzg_rules",
    description: "Liefert den vollständigen Regelkatalog (ArbZG, JArbSchG, MuSchG, Vertrag, Konflikte) inkl. exakter Gesetzesfundstellen und notChecked-Liste.",
    inputSchema: { type: "object", properties: {} },
  },
] as const;

export function handleMcpMessage(req: JsonRpcRequest): Record<string, unknown> | null {
  // JSON-RPC 2.0 Section 4.1: Notifications (messages without an `id` member) MUST NOT receive a response!
  const isNotification = !("id" in req) || req.id === undefined;
  if (isNotification) {
    return null;
  }
  const id = req.id;

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "arbzg-de", version: PACKAGE_VERSION },
      },
    };
  }

  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === "tools/call") {
    const name = typeof req.params?.name === "string" ? req.params.name : "";
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    try {
      let payload: unknown;
      if (name === "arbzg_check") {
        parseOptionalStrictBoolean(args.augsburgerFriedensfest, "augsburgerFriedensfest");
        parseOptionalStrictBoolean(args.mariaHimmelfahrt, "mariaHimmelfahrt");
        parseOptionalStrictBoolean(args.includeJArbSchG, "includeJArbSchG");
        parseOptionalStrictBoolean(args.includeMuSchG, "includeMuSchG");
        parseOptionalStrictBoolean(args.includeContract, "includeContract");
        parseOptionalStrictBoolean(args.checkUninterruptedSixHours, "checkUninterruptedSixHours");
        parseOptionalStrictBoolean(args.assumeOpenBoundaries, "assumeOpenBoundaries");
        payload = evaluateArbzg(args as unknown as ArbzgEvaluationInput);
      } else if (name === "datev_validate") {
        if (typeof args.content !== "string") {
          throw new Error("Parameter `content` (string) ist erforderlich.");
        }
        let dialect: DatevDialect = "auto";
        if (args.dialect !== undefined) {
          if (typeof args.dialect !== "string" || !VALID_DIALECTS.has(args.dialect as DatevDialect)) {
            throw new Error(
              `Ungültiger Parameter \`dialect\`: ${JSON.stringify(args.dialect)} (erlaubt: auto, zeitstrom, lodas, lug).`,
            );
          }
          dialect = args.dialect as DatevDialect;
        }
        const strictCrlf = parseOptionalStrictBoolean(args.strictCrlf, "strictCrlf");
        let expectedHoursByEmployee: Record<string, number> | undefined;
        if (args.expectedHoursByEmployee !== undefined) {
          if (
            !args.expectedHoursByEmployee ||
            typeof args.expectedHoursByEmployee !== "object" ||
            Array.isArray(args.expectedHoursByEmployee)
          ) {
            throw new Error("Parameter `expectedHoursByEmployee` muss ein Objekt { Personalnummer: Stunden } sein.");
          }
          for (const [pnr, hrs] of Object.entries(args.expectedHoursByEmployee as Record<string, unknown>)) {
            if (typeof hrs !== "number" || !Number.isFinite(hrs) || hrs < 0) {
              throw new Error(
                `Ungültige Sollstunden in \`expectedHoursByEmployee\` für Personalnummer „${pnr}“: ${JSON.stringify(hrs)}.`,
              );
            }
          }
          expectedHoursByEmployee = args.expectedHoursByEmployee as Record<string, number>;
        }
        payload = validateDatevExport(args.content, {
          dialect,
          ...(typeof args.expectedConfig === "string" ? { expectedConfig: args.expectedConfig } : {}),
          ...(strictCrlf !== undefined ? { strictCrlf } : {}),
          ...(typeof args.regularHoursLanr === "string" ? { regularHoursLanr: args.regularHoursLanr } : {}),
          ...(expectedHoursByEmployee !== undefined ? { expectedHoursByEmployee } : {}),
        });
      } else if (name === "german_holidays") {
        if (typeof args.year !== "number" || !Number.isInteger(args.year)) {
          throw new Error(`Parameter \`year\` muss eine Ganzzahl (1900–2200) sein, erhalten: ${JSON.stringify(args.year)}.`);
        }
        const augsburgerFriedensfest = parseOptionalStrictBoolean(args.augsburgerFriedensfest, "augsburgerFriedensfest") ?? false;
        const mariaHimmelfahrt = parseOptionalStrictBoolean(args.mariaHimmelfahrt, "mariaHimmelfahrt") ?? false;
        payload = getGermanHolidays(args.year, {
          state: (typeof args.state === "string" ? args.state : "DE") as StateInput,
          augsburgerFriedensfest,
          mariaHimmelfahrt,
        });
      } else if (name === "arbzg_rules") {
        payload = getRulesCatalog();
      } else {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Unbekanntes Tool: ${name}`,
            data: { legalBasisAsOf: LEGAL_BASIS_AS_OF, legalNotice: LEGAL_NOTICE },
          },
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          isError: false,
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errPayload = {
        tool: "arbzg-de",
        legalBasisAsOf: LEGAL_BASIS_AS_OF,
        error: message,
        legalNotice: LEGAL_NOTICE,
      };
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(errPayload) }],
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method not found: ${req.method}`,
      data: { legalBasisAsOf: LEGAL_BASIS_AS_OF, legalNotice: LEGAL_NOTICE },
    },
  };
}

export function startMcpServer(): void {
  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const resp = handleMcpMessage(req);
      if (resp !== null) {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message, data: { legalBasisAsOf: LEGAL_BASIS_AS_OF, legalNotice: LEGAL_NOTICE } } })}\n`,
      );
    }
  };

  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      processLine(line);
    }
  });
  process.stdin.on("end", () => {
    if (buffer.trim()) {
      processLine(buffer);
    }
  });
}
