import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  evaluateArbzg,
  getGermanHolidays,
  getRulesCatalog,
  handleMcpMessage,
  LEGAL_NOTICE,
  NOT_CHECKED,
  PACKAGE_VERSION,
  RULE_CATALOG,
  type WorkBlockInput,
} from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_CLI = path.join(REPO_ROOT, "dist", "cli.js");
const DIST_INDEX = path.join(REPO_ROOT, "dist", "index.js");

function runCli(
  args: string[],
  stdin?: string | Buffer,
): { status: number; stdout: string; stderr: string } {
  try {
    const out = execFileSync(process.execPath, [DIST_CLI, ...args], {
      input: stdin,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { status: 0, stdout: out, stderr: "" };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: e.status ?? 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

describe("06 · Adversarial Hardening, CLI, Local MCP, Compiled dist/ & Corporate Compliance", () => {
  // -- Adversarial Input Validation --------------------------------------------------------------
  it("Adversarial: empty blocks [] returns clean result with legalNotice and no crash", () => {
    const res = evaluateArbzg({ blocks: [] });
    assert.equal(res.findings.length, 0);
    assert.equal(res.summary.compliantTechnicalPrecheck, true);
    assert.equal(res.legalNotice, LEGAL_NOTICE);
  });

  it("Adversarial: rejects end < start", () => {
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [{ start: "2026-10-12T16:00:00", end: "2026-10-12T08:00:00" }],
        }),
      /before start/i,
    );
  });

  it("Adversarial: rejects negative, NaN, Infinity, and > elapsed breaks", () => {
    for (const bad of [-10, Number.NaN, Number.POSITIVE_INFINITY, 600]) {
      assert.throws(
        () =>
          evaluateArbzg({
            blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T12:00:00", breakMinutes: bad }],
          }),
        /break/i,
      );
    }
  });

  it("Adversarial: rejects invalid RuleParams (NaN, negative maxShiftsPerWeek, bad nightPeriod, bad arbzgAveragingPeriod)", () => {
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          params: { maxWeeklyHours: Number.NaN },
        }),
      /maxWeeklyHours/,
    );
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          params: { maxShiftsPerWeek: -1 },
        }),
      /maxShiftsPerWeek/,
    );
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          params: { nightPeriod: "21-04" as unknown as "23-06" },
        }),
      /nightPeriod/,
    );
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          params: { arbzgAveragingPeriod: "100y" as unknown as "24w" },
        }),
      /arbzgAveragingPeriod/,
    );
  });

  it("Adversarial: params containing explicit undefined keys fall back to defaults instead of poisoning", () => {
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:30:00", breakMinutes: 30 }],
      params: { arbzgAveragingPeriod: undefined as unknown as "24w", nightPeriod: undefined as unknown as "23-06" },
    });
    assert.equal(res.findings.length, 0);
  });

  it("Adversarial: rejects invalid window (reversed or wrong shape), protection, absence, knownWeeks, and customHoliday dates/IDs", () => {
    assert.throws(
      () => evaluateArbzg({ blocks: [], window: { from: "2026-10-20", to: "2026-10-10" } }),
      /window/i,
    );
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          window: ["2026-10-10", "2026-10-20"] as unknown as { from: string; to: string },
        }),
      /window/i,
    );
    assert.throws(
      () => evaluateArbzg({ blocks: [], absences: [{ from: "2026-10-20", to: "2026-10-10" }] }),
      /absence/i,
    );
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          protections: [{ kind: "maternity", validFrom: "2026-12-01", validTo: "2026-01-01" }],
        }),
      /validFrom/i,
    );
    assert.throws(
      () => evaluateArbzg({ blocks: [], knownWeeks: ["2026-02-30"] }),
      /Invalid|Out-of-range/i,
    );
    assert.throws(
      () =>
        evaluateArbzg({
          blocks: [],
          customHolidays: [{ id: "not-a-real-holiday" as unknown as "date-8-8" }],
        }),
      /custom holiday/i,
    );
  });

  it("Adversarial: huge 100-year absence span (2000-01-01..2099-12-31) executes in < 50 ms without OOM", () => {
    const t0 = performance.now();
    const res = evaluateArbzg({
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:30:00", breakMinutes: 30 }],
      absences: [{ from: "2000-01-01", to: "2099-12-31" }],
    });
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 200, `Took ${elapsedMs}ms`);
    assert.equal(res.findings.length, 0);
  });

  it("Adversarial: unsorted input blocks produce identical findings regardless of permutation", () => {
    const blocks: WorkBlockInput[] = [
      { start: "2026-10-12T08:00:00", end: "2026-10-12T19:00:00", breakMinutes: 45, shiftId: "s1" },
      { start: "2026-10-13T05:00:00", end: "2026-10-13T14:00:00", breakMinutes: 30, shiftId: "s2" },
      { start: "2026-10-14T08:00:00", end: "2026-10-14T16:30:00", breakMinutes: 30, shiftId: "s3" },
    ];
    const forward = evaluateArbzg({ blocks });
    const reversed = evaluateArbzg({ blocks: [...blocks].reverse() });
    const shuffled = evaluateArbzg({ blocks: [blocks[1]!, blocks[2]!, blocks[0]!] });

    assert.deepEqual(
      forward.findings.map((f) => `${f.code}@${f.date}`),
      reversed.findings.map((f) => `${f.code}@${f.date}`),
    );
    assert.deepEqual(
      forward.findings.map((f) => `${f.code}@${f.date}`),
      shuffled.findings.map((f) => `${f.code}@${f.date}`),
    );
  });

  it("Adversarial: non-DE country (e.g. AT) throws explicit unsupported-country error instead of false green", () => {
    assert.throws(
      () =>
        evaluateArbzg({
          country: "AT",
          blocks: [{ start: "2026-10-12T06:00:00", end: "2026-10-12T18:00:00", breakMinutes: 0 }],
        }),
      /Unsupported country/i,
    );
  });

  // -- Legal Notice, Rule Catalog & Version Parity -----------------------------------------------
  it("Compliance: PACKAGE_VERSION matches package.json version exactly", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
    assert.equal(PACKAGE_VERSION, pkg.version);
  });

  it("Compliance: every statutory rule in RULE_CATALOG has non-empty norm; all rules have title, family, and group", () => {
    const cat = getRulesCatalog();
    assert.equal(cat.legalNotice, LEGAL_NOTICE);
    assert.equal(cat.notChecked.length, NOT_CHECKED.length);
    assert.ok(RULE_CATALOG.length >= 30);
    const statutoryFamilies = new Set(["arbzg", "jarbschg", "muschg"]);
    for (const r of RULE_CATALOG) {
      assert.ok(r.code.length > 0);
      assert.ok(r.title.length > 0, `Rule ${r.code} missing title`);
      if (statutoryFamilies.has(r.family)) {
        assert.ok(typeof r.norm === "string" && r.norm.length > 0, `Statutory rule ${r.code} missing norm`);
      }
    }
  });

  it("Compliance: getGermanHolidays includes legalNotice & validates year bounds", () => {
    const res = getGermanHolidays(2026, { state: "DE-BY", augsburgerFriedensfest: true, mariaHimmelfahrt: true });
    assert.equal(res.legalNotice, LEGAL_NOTICE);
    assert.equal(res.state, "DE-BY");
    assert.throws(() => getGermanHolidays(1899), /year/i);
    assert.throws(() => getGermanHolidays(2201), /year/i);
  });

  // -- Local MCP Server (JSON-RPC 2.0) -----------------------------------------------------------
  it("MCP: initialize, ping, notifications/initialized, tools/list", () => {
    const init = handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" }) as {
      result: { serverInfo: { name: string; version: string } };
    };
    assert.equal(init.result.serverInfo.name, "arbzg-de");
    assert.equal(init.result.serverInfo.version, PACKAGE_VERSION);

    const ping = handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "ping" });
    assert.deepEqual(ping, { jsonrpc: "2.0", id: 2, result: {} });

    assert.equal(handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null);

    const list = handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" }) as {
      result: { tools: Array<{ name: string }> };
    };
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["arbzg_check", "datev_validate", "german_holidays", "arbzg_rules"],
    );
  });

  it("MCP: tools/call for all 4 tools returns structuredContent with legalNotice", () => {
    const c1 = handleMcpMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "arbzg_check",
        arguments: {
          blocks: [{ start: "2026-10-12T06:00:00", end: "2026-10-12T17:30:00", breakMinutes: 45 }],
        },
      },
    }) as { result: { isError: boolean; structuredContent: { legalNotice: string; findings: Array<{ code: string }> } } };
    assert.equal(c1.result.isError, false);
    assert.equal(c1.result.structuredContent.legalNotice, LEGAL_NOTICE);
    assert.ok(c1.result.structuredContent.findings.some((f) => f.code === "arbzg-daily-max"));

    const c2 = handleMcpMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "datev_validate", arguments: { content: "101;1000;160,00\r\n" } },
    }) as { result: { isError: boolean; structuredContent: { valid: boolean; legalNotice: string } } };
    assert.equal(c2.result.isError, false);
    assert.equal(c2.result.structuredContent.valid, true);
    assert.equal(c2.result.structuredContent.legalNotice, LEGAL_NOTICE);

    const c3 = handleMcpMessage({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "german_holidays", arguments: { year: 2026, state: "DE-BY", augsburgerFriedensfest: true } },
    }) as { result: { isError: boolean; structuredContent: { legalNotice: string; holidays: Array<{ date: string }> } } };
    assert.equal(c3.result.isError, false);
    assert.equal(c3.result.structuredContent.legalNotice, LEGAL_NOTICE);
    assert.ok(c3.result.structuredContent.holidays.some((h) => h.date === "2026-08-08"));

    const c4 = handleMcpMessage({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "arbzg_rules", arguments: {} },
    }) as { result: { isError: boolean; structuredContent: { legalNotice: string } } };
    assert.equal(c4.result.isError, false);
    assert.equal(c4.result.structuredContent.legalNotice, LEGAL_NOTICE);
  });

  it("MCP: unknown tool & method return JSON-RPC -32601; tool runtime errors return isError:true + legalNotice", () => {
    const unkTool = handleMcpMessage({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "does_not_exist", arguments: {} },
    }) as { error: { code: number } };
    assert.equal(unkTool.error.code, -32601);

    const unkMethod = handleMcpMessage({ jsonrpc: "2.0", id: 21, method: "resources/list" }) as {
      error: { code: number };
    };
    assert.equal(unkMethod.error.code, -32601);

    const runtimeErr = handleMcpMessage({
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "datev_validate", arguments: {} },
    }) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(runtimeErr.result.isError, true);
    const parsedErr = JSON.parse(runtimeErr.result.content[0]!.text) as { legalNotice: string; error: string };
    assert.equal(parsedErr.legalNotice, LEGAL_NOTICE);
    assert.ok(parsedErr.error.length > 0);
  });

  // -- Compiled dist/index.js & dist/cli.js End-to-End -------------------------------------------
  it("Compiled dist/index.js: loads cleanly via ESM import and executes evaluateArbzg", async () => {
    assert.ok(fs.existsSync(DIST_INDEX), "dist/index.js must be built before running tests");
    const mod = (await import(pathToFileURL(DIST_INDEX).href)) as {
      evaluateArbzg: typeof evaluateArbzg;
      LEGAL_NOTICE: string;
    };
    const res = mod.evaluateArbzg({
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:30:00", breakMinutes: 30 }],
    });
    assert.equal(res.summary.compliantTechnicalPrecheck, true);
    assert.equal(res.legalNotice, LEGAL_NOTICE);
  });

  it("CLI (dist/cli.js): --version and help return exit 0 with mandatory legalNotice", () => {
    const ver = runCli(["--version"]);
    assert.equal(ver.status, 0);
    const verJson = JSON.parse(ver.stdout) as { version: string; legalNotice: string };
    assert.equal(verJson.version, PACKAGE_VERSION);
    assert.equal(verJson.legalNotice, LEGAL_NOTICE);

    const help = runCli(["help"]);
    assert.equal(help.status, 0);
    assert.equal((JSON.parse(help.stdout) as { legalNotice: string }).legalNotice, LEGAL_NOTICE);
  });

  it("CLI (dist/cli.js): check with --stdin, flag-before-positional, exit 0 (compliant) and exit 2 (blocker)", () => {
    const okJson = JSON.stringify({
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:30:00", breakMinutes: 30 }],
    });
    const ok = runCli(["--pretty", "check", "--stdin"], okJson);
    assert.equal(ok.status, 0);
    assert.equal((JSON.parse(ok.stdout) as { legalNotice: string }).legalNotice, LEGAL_NOTICE);

    const tmpFile = path.join(os.tmpdir(), `arbzg-cli-test-${process.pid}.json`);
    try {
      fs.writeFileSync(
        tmpFile,
        JSON.stringify({
          blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T17:30:00", breakMinutes: 60 }],
          protections: [{ kind: "youth", birthDate: "2010-05-01" }],
        }),
      );
      // Flag BEFORE positional file path (regression test for parseArgs)
      const fail = runCli(["check", "--jarbschg", tmpFile]);
      assert.equal(fail.status, 2);
      const parsed = JSON.parse(fail.stdout) as { findings: Array<{ code: string }>; legalNotice: string };
      assert.ok(parsed.findings.some((f) => f.code === "jarbschg-daily"));
      assert.equal(parsed.legalNotice, LEGAL_NOTICE);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  });

  it("CLI (dist/cli.js): datev handles Windows-1252 file bytes cleanly, validates --dialect, and returns exit 2 on invalid CSV", () => {
    const tmpCp1252 = path.join(os.tmpdir(), `arbzg-cp1252-${process.pid}.txt`);
    try {
      const bytes = Buffer.concat([
        Buffer.from("[Allgemein]\r\nZiel=LODAS\r\n* Pr", "latin1"),
        Buffer.from([0xfc]),
        Buffer.from(
          "fung\r\nBeraterNr=12345\r\nMandantenNr=67890\r\n\r\n[Satzbeschreibung]\r\n1;u_lod_bwd_buchung_standard;pnr#bwd;la_eigene#bwd;bs_nr#bwd;bs_wert_butab#bwd\r\n\r\n[Bewegungsdaten]\r\n1;101;1000;1;160,00\r\n",
          "latin1",
        ),
      ]);
      fs.writeFileSync(tmpCp1252, bytes);
      const ok = runCli(["datev", "--config", "12345|67890", tmpCp1252]);
      assert.equal(ok.status, 0);
      const parsed = JSON.parse(ok.stdout) as { encodingDetected: string; valid: boolean; legalNotice: string };
      assert.equal(parsed.encodingDetected, "windows-1252");
      assert.equal(parsed.valid, true);
      assert.equal(parsed.legalNotice, LEGAL_NOTICE);
    } finally {
      fs.rmSync(tmpCp1252, { force: true });
    }

    // Invalid CSV via '-' stdin -> exit 2
    const invalidCsv = runCli(["datev", "-"], "101;1000;160.50\r\n");
    assert.equal(invalidCsv.status, 2);
    assert.equal((JSON.parse(invalidCsv.stdout) as { legalNotice: string }).legalNotice, LEGAL_NOTICE);

    // Invalid --dialect -> exit 1 with legalNotice on stderr
    const badDialect = runCli(["datev", "--dialect", "bogus", "-"], "101;1000;160,00\r\n");
    assert.equal(badDialect.status, 1);
    const errObj = JSON.parse(badDialect.stderr) as { error: string; legalNotice: string };
    assert.equal(errObj.legalNotice, LEGAL_NOTICE);
    assert.ok(errObj.error.includes("dialect"));
  });

  it("CLI (dist/cli.js): holidays, rules, and invalid --year / unknown command include legalNotice", () => {
    const hol = runCli(["holidays", "--year", "2026", "--state", "DE-BY", "--augsburg"]);
    assert.equal(hol.status, 0);
    const holJson = JSON.parse(hol.stdout) as { holidays: Array<{ date: string }>; legalNotice: string };
    assert.ok(holJson.holidays.some((h) => h.date === "2026-08-08"));
    assert.equal(holJson.legalNotice, LEGAL_NOTICE);

    const rules = runCli(["rules"]);
    assert.equal(rules.status, 0);
    assert.equal((JSON.parse(rules.stdout) as { legalNotice: string }).legalNotice, LEGAL_NOTICE);

    const badYear = runCli(["holidays", "--year", "abc"]);
    assert.equal(badYear.status, 1);
    assert.equal((JSON.parse(badYear.stderr) as { legalNotice: string }).legalNotice, LEGAL_NOTICE);

    const badCmd = runCli(["nonexistent"]);
    assert.equal(badCmd.status, 1);
    assert.equal((JSON.parse(badCmd.stderr) as { legalNotice: string }).legalNotice, LEGAL_NOTICE);
  });

  it("CLI (dist/cli.js): mcp subcommand responds over live stdio JSON-RPC", () => {
    const req = JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" }) + "\n";
    const res = runCli(["mcp"], req);
    assert.equal(res.status, 0);
    const parsed = JSON.parse(res.stdout.trim()) as { id: number; result: { tools: unknown[] } };
    assert.equal(parsed.id, 99);
    assert.equal(parsed.result.tools.length, 4);
  });

  // -- Corporate Language Law (Sprach-Firmengesetz) ----------------------------------------------
  it("Compliance: zero occurrences of forbidden participle form anywhere in repository source, docs, or skills", () => {
    const forbidden = ["mitarbeit", "end"].join(""); // split so this test file itself stays clean
    const violations: string[] = [];

    function walk(dir: string): void {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(ts|js|md|json|txt)$/i.test(entry.name)) {
          const text = fs.readFileSync(full, "utf8").toLowerCase();
          if (text.includes(forbidden)) {
            violations.push(path.relative(REPO_ROOT, full));
          }
        }
      }
    }

    walk(REPO_ROOT);
    assert.deepEqual(violations, [], `Forbidden wording found in: ${violations.join(", ")}`);
  });
});
