import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  evaluateArbzg,
  getGermanHolidays,
  getRulesCatalog,
  handleMcpMessage,
  LEGAL_BASIS_AS_OF,
  LEGAL_NOTICE,
  PACKAGE_VERSION,
  RULE_CATALOG,
  validateDatevExport,
  type ProtectionInput,
  type WorkBlockInput,
} from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_CLI = path.join(REPO_ROOT, "dist", "cli.js");

function shift(day: string, startH: number, endH: number, endM = 0, breakMinutes = 60): WorkBlockInput {
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    start: `${day}T${p(startH)}:00:00`,
    end: `${day}T${p(endH)}:${p(endM)}:00`,
    breakMinutes,
    date: day,
  };
}

const YOUTH_16: ProtectionInput = { kind: "youth", birthDate: "2010-05-01" };

describe("09 · v0.1.1 Upgrades: J01 Saturday Balancing, Opus Legal Standard, MCP Registry & Packaging", () => {
  // -- J01 Saturday & 5-day week balancing (§ 8 Abs. 2a + § 15 + § 16 JArbSchG) -------------------
  it("J01: Mon–Fri 5x8.5h triggers J01 even with youthSaturday='allowed' (Saturday is § 15 rest day, not shortened workday)", () => {
    const mon = "2026-10-12";
    const res = evaluateArbzg({
      blocks: [
        shift("2026-10-12", 8, 17, 30, 60),
        shift("2026-10-13", 8, 17, 30, 60),
        shift("2026-10-14", 8, 17, 30, 60),
        shift("2026-10-15", 8, 17, 30, 60),
        shift("2026-10-16", 8, 17, 30, 60),
      ],
      protections: [YOUTH_16],
      knownWeeks: [mon],
      params: { youthSaturday: "allowed" },
    });
    assert.equal(res.findings.filter((f) => f.code === "jarbschg-daily").length, 5);
  });

  it("J01: Mon–Thu + Sat 5x8.5h (Fri free swap day) triggers J01 because 5 days were worked at 8.5h", () => {
    const mon = "2026-10-12";
    const res = evaluateArbzg({
      blocks: [
        shift("2026-10-12", 8, 17, 30, 60),
        shift("2026-10-13", 8, 17, 30, 60),
        shift("2026-10-14", 8, 17, 30, 60),
        shift("2026-10-15", 8, 17, 30, 60),
        shift("2026-10-17", 8, 17, 30, 60),
      ],
      protections: [YOUTH_16],
      knownWeeks: [mon],
      params: { youthSaturday: "allowed" },
    });
    assert.equal(res.findings.filter((f) => f.code === "jarbschg-daily").length, 5);
  });

  it("J01: Tue–Thu + Sat 4x8.5h (Mon & Fri free) balances cleanly under youthSaturday='allowed'", () => {
    const mon = "2026-10-12";
    const res = evaluateArbzg({
      blocks: [
        shift("2026-10-13", 8, 17, 30, 60),
        shift("2026-10-14", 8, 17, 30, 60),
        shift("2026-10-15", 8, 17, 30, 60),
        shift("2026-10-17", 8, 17, 30, 60),
      ],
      protections: [YOUTH_16],
      knownWeeks: [mon],
      params: { youthSaturday: "allowed" },
    });
    assert.equal(res.findings.filter((f) => f.code === "jarbschg-daily").length, 0);
  });

  it("J01: Mon–Thu 4x8.5h with Karfreitag holiday on Friday balances via free Saturday ONLY when youthSaturday='allowed'", () => {
    // 2026-04-03 is Karfreitag (nationwide statutory holiday); week Monday is 2026-03-30, Saturday is 2026-04-04
    const blocks = [
      shift("2026-03-30", 8, 17, 30, 60),
      shift("2026-03-31", 8, 17, 30, 60),
      shift("2026-04-01", 8, 17, 30, 60),
      shift("2026-04-02", 8, 17, 30, 60),
    ];
    const allowed = evaluateArbzg({
      blocks,
      protections: [YOUTH_16],
      knownWeeks: ["2026-03-30"],
      params: { youthSaturday: "allowed" },
    });
    assert.equal(allowed.findings.filter((f) => f.code === "jarbschg-daily").length, 0);

    const forbidden = evaluateArbzg({
      blocks,
      protections: [YOUTH_16],
      knownWeeks: ["2026-03-30"],
      params: { youthSaturday: "forbidden" },
    });
    assert.equal(forbidden.findings.filter((f) => f.code === "jarbschg-daily").length, 4);
  });

  // -- Opus Legal Standard: legalBasisAsOf, noStatutoryLimitHit, statutory-limits -----------------
  it("Opus Standard: legalBasisAsOf and updated LEGAL_NOTICE appear in all API, CLI, and MCP outputs", () => {
    assert.match(LEGAL_BASIS_AS_OF, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(LEGAL_NOTICE.includes("ArbZG, JArbSchG, MuSchG"));
    assert.ok(LEGAL_NOTICE.includes("Software 1 GmbH (zeitstrom)"));
    assert.equal(LEGAL_NOTICE.includes("ohne Gewähr"), false);

    const evalRes = evaluateArbzg({
      blocks: [{ start: "2026-10-12T08:00:00", end: "2026-10-12T16:30:00", breakMinutes: 30 }],
    });
    assert.equal(evalRes.legalBasisAsOf, LEGAL_BASIS_AS_OF);
    assert.equal(evalRes.summary.noStatutoryLimitHit, true);
    assert.equal(evalRes.summary.compliantTechnicalPrecheck, true);

    const datevRes = validateDatevExport("101;1000;160,00\r\n");
    assert.equal(datevRes.legalBasisAsOf, LEGAL_BASIS_AS_OF);

    const holRes = getGermanHolidays(2026, { state: "DE-BY" });
    assert.equal(holRes.legalBasisAsOf, LEGAL_BASIS_AS_OF);

    const catRes = getRulesCatalog();
    assert.equal(catRes.legalBasisAsOf, LEGAL_BASIS_AS_OF);
    assert.equal(RULE_CATALOG.some((r) => (r.group as string) === "legal-violations"), false);
    assert.ok(RULE_CATALOG.some((r) => r.group === "statutory-limits"));

    // CLI --version & stderr error
    const ver = JSON.parse(execFileSync(process.execPath, [DIST_CLI, "--version"], { encoding: "utf8" })) as {
      legalBasisAsOf: string;
    };
    assert.equal(ver.legalBasisAsOf, LEGAL_BASIS_AS_OF);

    let errStderr = "";
    try {
      execFileSync(process.execPath, [DIST_CLI, "unknown-cmd"], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    } catch (e: unknown) {
      errStderr = (e as { stderr?: string }).stderr ?? "";
    }
    assert.equal((JSON.parse(errStderr) as { legalBasisAsOf: string }).legalBasisAsOf, LEGAL_BASIS_AS_OF);

    // MCP error payloads
    const mcpErr = handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "datev_validate", arguments: {} },
    }) as { result: { content: Array<{ text: string }> } };
    assert.equal(
      (JSON.parse(mcpErr.result.content[0]!.text) as { legalBasisAsOf: string }).legalBasisAsOf,
      LEGAL_BASIS_AS_OF,
    );

    const mcpUnk = handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "nope" }) as {
      error: { data: { legalBasisAsOf: string } };
    };
    assert.equal(mcpUnk.error.data.legalBasisAsOf, LEGAL_BASIS_AS_OF);
  });

  // -- Packaging, Official MCP Registry server.json, README backlinks & .d.ts hygiene ------------
  it("Packaging & MCP Registry: server.json, package.json, README backlinks, and dist/**/*.d.ts are consistent", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
      mcpName: string;
      sideEffects: boolean;
      homepage: string;
      files: string[];
    };
    const srv = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "server.json"), "utf8")) as {
      name: string;
      title: string;
      description: string;
      version: string;
      packages: Array<{ identifier: string; version: string; transport: { type: string } }>;
    };

    assert.equal(pkg.version, PACKAGE_VERSION);
    assert.equal(pkg.sideEffects, false);
    assert.equal(pkg.mcpName, "com.zeitstrom/arbzg-de");
    assert.equal(pkg.homepage, "https://www.zeitstrom.com/open-source/");
    assert.equal(srv.name, pkg.mcpName);
    assert.equal(srv.version, pkg.version);
    assert.ok(srv.title.length <= 100);
    assert.ok(srv.description.length <= 100);
    assert.equal(srv.packages[0]?.identifier, "arbzg-de");
    assert.equal(srv.packages[0]?.version, pkg.version);
    assert.equal(srv.packages[0]?.transport.type, "stdio");

    const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    for (const url of [
      "https://www.zeitstrom.com/open-source/",
      "https://www.zeitstrom.com/rechner/arbeitszeitrechner/",
      "https://www.zeitstrom.com/rechner/lohnimport-pruefer/",
      "com.zeitstrom/arbzg-de",
      "com.zeitstrom/mcp",
      "com.zeitstrom/mcp-public",
      "com.zeitstrom/advisor",
      "Haftungshinweis für Deutschland",
      "DATEV ist eine eingetragene Marke der DATEV eG",
      "Produkthaftungsgesetz",
    ]) {
      assert.ok(readme.includes(url), `README.md missing expected entry: ${url}`);
    }

    // Verify all dist/**/*.d.ts have zero .ts import specifiers
    function checkDts(dir: string): void {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          checkDts(full);
        } else if (entry.name.endsWith(".d.ts")) {
          const content = fs.readFileSync(full, "utf8");
          assert.equal(/from\s+["'][^"']+\.ts["']/.test(content), false, `Unrewritten .ts import in ${full}`);
        }
      }
    }
    checkDts(path.join(REPO_ROOT, "dist"));
  });

  it("Opus Word-List Hygiene: zero forbidden phrases in src/, README.md, and skills/", () => {
    const forbidden = [
      /ohne\s+gewähr/i,
      /ohne\s+jegliche\s+gewährleistung/i,
      /dauerhaft\s+kostenlos/i,
      /kinderarbeitsverbot/i,
      /datev-prüfer/i,
      /datev-konform/i,
      /legal-violations/i,
      /ist\s+nicht\s+zulässig/i,
      /ist\s+unzulässig/i,
      /rechtssicher/i,
      /100\s*%\s*korrekt/i,
      /\bgarantiert/i,
    ];
    const hits: string[] = [];

    function scan(target: string): void {
      const stat = fs.statSync(target);
      if (stat.isDirectory()) {
        for (const entry of fs.readdirSync(target)) {
          scan(path.join(target, entry));
        }
        return;
      }
      const text = fs.readFileSync(target, "utf8");
      for (const re of forbidden) {
        if (re.test(text)) {
          hits.push(`${path.relative(REPO_ROOT, target)} matched ${re}`);
        }
      }
    }

    scan(path.join(REPO_ROOT, "src"));
    scan(path.join(REPO_ROOT, "README.md"));
    scan(path.join(REPO_ROOT, "skills"));
    assert.deepEqual(hits, []);
  });
});
