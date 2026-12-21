import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const BASELINE_PATH = resolve(".github/legal-watch-baseline.json");
const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

const DRY_RUN = process.env.DRY_RUN === "true";
const GH_TOKEN = process.env.GITHUB_TOKEN || "";
const GH_REPO = process.env.GITHUB_REPOSITORY || "";
const USER_AGENT = `zeitstrom-oss-weekly-watch/1.0 (+https://github.com/${GH_REPO || "software-eins"})`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function formatError(err) {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause && typeof err.cause === "object" ? err.cause : null;
  const code = cause && "code" in cause && cause.code ? String(cause.code) : "";
  return code ? `${err.message} (${code})` : err.message;
}

function writeStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    appendFileSync(summaryPath, `${markdown}\n`, "utf8");
  } catch {
    // Ignore summary write errors outside Actions
  }
}

async function fetchWithRetry(url, init = {}, attempts = 3, timeoutMs = 15000) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        redirect: "follow",
        ...init,
        headers: {
          "user-agent": USER_AGENT,
          ...(init.headers || {}),
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status < 500 || i === attempts) return res;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
    if (i < attempts) await sleep(1500 * i);
  }
  throw lastErr;
}

function extractJnhtmlHash(arrayBuffer) {
  const html = new TextDecoder("iso-8859-1").decode(arrayBuffer);
  const matches = [...html.matchAll(/<div class="jnhtml">([\s\S]*?)<\/div>\s*<\/div>/gi)];
  const raw = matches.length > 0 ? matches.map((m) => m[1]).join(" ") : html;
  const normalized = raw
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    matchedBlocks: matches.length,
    sha256: createHash("sha256").update(normalized).digest("hex"),
  };
}

async function ghApi(path, method = "GET", body) {
  if (!GH_TOKEN || !GH_REPO) {
    throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are required for issue reporting.");
  }
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${GH_TOKEN}`,
      "user-agent": USER_AGENT,
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub API ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return res.status === 204 ? null : res.json();
}

async function ensureLabels(labels) {
  for (const label of labels) {
    try {
      await ghApi("/labels", "POST", label);
    } catch {
      // Label already exists or permission restricted — ignore cleanly
    }
  }
}

async function inspectLegalResponse(src, res, legalChanges, legalErrors) {
  if (res.status !== 200) {
    legalErrors.push({ ...src, status: res.status });
    console.log(`[LEGAL ERROR] ${src.norm} (${src.url}) -> HTTP ${res.status}`);
    return;
  }
  const { matchedBlocks, sha256 } = extractJnhtmlHash(await res.arrayBuffer());
  if (matchedBlocks === 0) {
    legalErrors.push({ ...src, status: "html-structure-changed" });
    console.log(`[LEGAL PARSE] ${src.norm} (${src.url}) -> no <div class="jnhtml"> block found`);
  } else if (sha256 !== src.sha256) {
    legalChanges.push({ ...src, observedSha256: sha256 });
    console.log(`[LEGAL CHANGED] ${src.norm} (${src.url}) -> ${sha256.slice(0, 12)} != ${src.sha256.slice(0, 12)}`);
  } else {
    console.log(`[LEGAL OK] ${src.norm} (${sha256.slice(0, 12)})`);
  }
}

async function runChecks() {
  const legalChanges = [];
  const legalErrors = [];
  const brokenLinks = [];
  let legalHostBlocked = false;

  if (baseline.legalSources.length > 0) {
    const first = baseline.legalSources[0];
    let probeRes = null;
    try {
      probeRes = await fetchWithRetry(first.url, {}, 2, 8000);
    } catch (err) {
      legalHostBlocked = true;
      const reason = formatError(err);
      console.log(
        `[LEGAL SKIPPED] gesetze-im-internet.de unreachable from this runner IP (${reason}) — skipping statutory hash checks to avoid Azure-IP false alarm; zeitstrom.com links will still be checked.`,
      );
      writeStepSummary(
        `### Legal Watch Notice\n- \`gesetze-im-internet.de\` war von dieser Runner-IP nicht erreichbar (\`${reason}\`, bekanntes Azure-IP-Blocking bei \`juris.de\`). Normtext-Abgleich für diesen Lauf übersprungen; \`zeitstrom.com\`-Links wurden regulär geprüft.`,
      );
    }

    if (!legalHostBlocked && probeRes) {
      await inspectLegalResponse(first, probeRes, legalChanges, legalErrors);
      for (const src of baseline.legalSources.slice(1)) {
        try {
          const res = await fetchWithRetry(src.url);
          await inspectLegalResponse(src, res, legalChanges, legalErrors);
        } catch (err) {
          const reason = formatError(err);
          legalErrors.push({ ...src, status: reason });
          console.log(`[LEGAL ERROR] ${src.norm} (${src.url}) -> ${reason}`);
        }
      }
    }
  }

  for (const link of baseline.siteLinks) {
    try {
      const res = await fetchWithRetry(link.url, { method: "GET" });
      if (res.status !== 200) {
        brokenLinks.push({ ...link, status: res.status });
        console.log(`[LINK BROKEN] ${link.label} (${link.url}) -> HTTP ${res.status}`);
      } else {
        console.log(`[LINK OK] ${link.label} (${link.url}) -> HTTP 200`);
      }
    } catch (err) {
      const reason = formatError(err);
      brokenLinks.push({ ...link, status: reason });
      console.log(`[LINK BROKEN] ${link.label} (${link.url}) -> ${reason}`);
    }
  }

  const hasFindings = legalChanges.length > 0 || legalErrors.length > 0 || brokenLinks.length > 0;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ legalChanges, legalErrors, brokenLinks }))
    .digest("hex")
    .slice(0, 12);

  const today = new Date().toISOString().slice(0, 10);
  const lines = [
    `Automatischer wöchentlicher Gesetzes- & Link-Healthcheck für \`${baseline.package}\` (Lauf vom \`${today}\`).`,
    "",
  ];

  if (legalChanges.length > 0) {
    lines.push("### Geänderte Gesetzestexte auf `gesetze-im-internet.de`");
    lines.push("| Norm | URL | Baseline | Aktuell |");
    lines.push("|---|---|---|---|");
    for (const c of legalChanges) {
      lines.push(`| ${c.norm} | ${c.url} | \`${c.sha256.slice(0, 12)}\` | \`${c.observedSha256.slice(0, 12)}\` |`);
    }
    lines.push("");
    lines.push("Bitte den geänderten Wortlaut fachlich prüfen, ggf. Engine/Tests/Rechtsstand (`legalBasisAsOf`) anpassen und anschließend `.github/legal-watch-baseline.json` aktualisieren.");
    lines.push("");
  }

  if (legalErrors.length > 0) {
    lines.push("### Nicht erreichbare oder strukturell geänderte Gesetzesquellen");
    for (const e of legalErrors) {
      lines.push(`- **${e.norm}** (${e.url}): \`${e.status}\``);
    }
    lines.push("");
  }

  if (brokenLinks.length > 0) {
    lines.push("### Fehlerhafte `zeitstrom.com`-Rücklinks");
    for (const l of brokenLinks) {
      lines.push(`- **${l.label}** (${l.url}): \`${l.status}\``);
    }
    lines.push("");
  }

  lines.push(`<!-- watch-fingerprint:${fingerprint} -->`);
  const body = lines.join("\n");

  if (DRY_RUN || !GH_TOKEN || !GH_REPO) {
    console.log(`\n[DRY_RUN=${DRY_RUN}] Findings=${hasFindings} LegalHostBlocked=${legalHostBlocked} Fingerprint=${fingerprint}`);
    if (hasFindings) console.log(body);
    return;
  }

  const WATCH_TITLE = "[Legal & Link Watch] Prüfbedarf erkannt";
  await ensureLabels([
    { name: "maintenance", color: "0e8a16", description: "Regelmäßige Wartung & Releases" },
    { name: "legal-watch", color: "d93f0b", description: "Änderung an Gesetzestext oder Referenz-Link" },
  ]);

  const openIssues = await ghApi("/issues?state=open&per_page=100");
  const existing = openIssues.find((i) => !i.pull_request && i.title === WATCH_TITLE);

  if (hasFindings) {
    if (!existing) {
      const created = await ghApi("/issues", "POST", {
        title: WATCH_TITLE,
        body,
        labels: ["maintenance", "legal-watch"],
      });
      console.log(`Opened watch issue #${created.number}`);
    } else if (!String(existing.body || "").includes(`watch-fingerprint:${fingerprint}`)) {
      await ghApi(`/issues/${existing.number}`, "PATCH", { body });
      await ghApi(`/issues/${existing.number}/comments`, "POST", {
        body: `Update vom \`${today}\` (neuer Stand \`${fingerprint}\`): Die obige Übersicht wurde aktualisiert.`,
      });
      console.log(`Updated watch issue #${existing.number} with new fingerprint ${fingerprint}`);
    } else {
      console.log(`Watch issue #${existing.number} already up to date (${fingerprint}) — no duplicate comment.`);
    }
  } else if (existing && !legalHostBlocked) {
    await ghApi(`/issues/${existing.number}/comments`, "POST", {
      body: `Lauf vom \`${today}\`: Alle überwachten Gesetzesquellen und \`zeitstrom.com\`-Links sind wieder unverändert / HTTP 200.`,
    });
    console.log(`Posted recovery note on watch issue #${existing.number}`);
  }

  // Annual Nov 1-14 reminder for upcoming year's calendar/law patch release
  const now = new Date();
  const monthUtc = now.getUTCMonth() + 1;
  const dayUtc = now.getUTCDate();
  if (monthUtc === 11 && dayUtc >= 1 && dayUtc <= 14) {
    const nextYear = now.getUTCFullYear() + 1;
    const annualTitle = `[Annual Maintenance ${nextYear}] Kalender-, Gesetzes- & Patch-Release-Check`;
    const allIssues = await ghApi("/issues?state=all&per_page=100");
    const annualExists = allIssues.some((i) => !i.pull_request && i.title === annualTitle);
    if (!annualExists) {
      const created = await ghApi("/issues", "POST", {
        title: annualTitle,
        body: [
          `Jährliche Routineprüfung für \`${baseline.package}\` vor dem Jahreswechsel auf **${nextYear}**.`,
          "",
          "Bitte die Checkliste in [`MAINTENANCE.md`](./MAINTENANCE.md) durchgehen (Kalender-/Feiertags-/DST-Grenzen, Gesetzesänderungen zum 01.01., DATEV-Schnittstelle, Node-LTS, Links) und bei Bedarf einen regulären Patch-Release ausrollen.",
        ].join("\n"),
        labels: ["maintenance"],
      });
      console.log(`Opened annual maintenance issue #${created.number} for ${nextYear}`);
    }
  }
}

await runChecks();
