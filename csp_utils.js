"use strict";

const crypto = require("crypto");

/**
 * Normalize line endings (\r\n or \r) to LF (\n) per HTML/CSP hashing rules.
 * @param {string} text
 * @returns {string}
 */
function normalizeLf(text) {
  return String(text).replace(/\r\n?/g, "\n");
}

/**
 * Compute the CSP `'sha256-...'` source expression for an inline script body
 * using exact LF-normalized UTF-8 bytes.
 * @param {string} scriptBody
 * @returns {string}
 */
function sha256CspHash(scriptBody) {
  const normalized = normalizeLf(scriptBody);
  const digest = crypto.createHash("sha256").update(normalized, "utf8").digest("base64");
  return `'sha256-${digest}'`;
}

/**
 * Parse a CSP directive string into a case-insensitive directive map.
 * Duplicate directives are ignored after their first occurrence.
 * @param {string} cspString
 * @returns {Record<string, string[]>}
 */
function parseCspDirectives(cspString) {
  const directives = {};
  if (cspString == null) return directives;
  for (const rawPart of String(cspString).split(";")) {
    const tokens = rawPart.trim().split(/\s+/);
    if (!tokens[0]) continue;
    const name = tokens[0].toLowerCase();
    if (Object.prototype.hasOwnProperty.call(directives, name)) continue;
    directives[name] = tokens.slice(1);
  }
  return directives;
}

/**
 * Diagnose the high-impact parts of a CSP policy.
 * Scores are deliberately deterministic so generated-page audits can compare
 * policies without depending on browser-specific CSP behavior.
 * @param {string} cspHeader
 * @returns {{ok: boolean, score: number, findings: Array<{code: string, directive?: string, token?: string, penalty: number}>}}
 */
function diagnoseCspPolicy(cspHeader) {
  const directives = parseCspDirectives(cspHeader);
  const findings = [];
  const critical = ["default-src", "script-src", "object-src", "base-uri"];

  for (const directive of critical) {
    if (!Object.prototype.hasOwnProperty.call(directives, directive)) {
      findings.push({ code: "missing-directive", directive, penalty: 15 });
    }
  }

  for (const [directive, sources] of Object.entries(directives)) {
    for (const token of sources) {
      if (token === "'unsafe-inline'") {
        findings.push({ code: "unsafe-inline", directive, token, penalty: 20 });
      } else if (token === "'unsafe-eval'") {
        findings.push({ code: "unsafe-eval", directive, token, penalty: 20 });
      } else if (token === "*") {
        findings.push({ code: "wildcard-source", directive, token, penalty: 10 });
      }
    }
  }

  const score = Math.max(0, Math.min(100, 100 - findings.reduce((sum, finding) => sum + finding.penalty, 0)));
  return { ok: findings.length === 0, score, findings };
}

/**
 * Inspect an HTML document to extract:
 *  - legitimate HTTPS origins referenced by `<script src="...">`
 *  - exact LF-normalized `'sha256-...'` hashes for all inline executable `<script>` blocks
 *  - external HTTPS stylesheet and font origins referenced by `<link>` tags
 * @param {string} html
 */
function inspectHtmlForCsp(html) {
  const normalized = normalizeLf(html);
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  const externalScriptOrigins = [];
  const inlineScriptHashes = [];

  for (const match of normalized.matchAll(scriptRegex)) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (srcMatch) {
      const src = (srcMatch[1] || srcMatch[2] || srcMatch[3] || "").trim();
      if (/^https:\/\//i.test(src)) {
        const origin = new URL(src).origin;
        if (!externalScriptOrigins.includes(origin)) {
          externalScriptOrigins.push(origin);
        }
      }
      continue;
    }

    const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const scriptType = (typeMatch ? typeMatch[1] || typeMatch[2] || typeMatch[3] || "" : "")
      .trim()
      .toLowerCase();
    const isExecutableJs =
      !scriptType ||
      scriptType === "text/javascript" ||
      scriptType === "application/javascript" ||
      scriptType === "module";

    if (isExecutableJs) {
      const hash = sha256CspHash(body);
      if (!inlineScriptHashes.includes(hash)) {
        inlineScriptHashes.push(hash);
      }
    }
  }

  const styleOrigins = [];
  const fontOrigins = [];
  const linkRegex = /<link\b([^>]*)>/gi;
  for (const match of normalized.matchAll(linkRegex)) {
    const attrs = match[1] || "";
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (!hrefMatch) continue;
    const href = (hrefMatch[1] || hrefMatch[2] || hrefMatch[3] || "").trim();
    if (!/^https:\/\//i.test(href)) continue;

    let origin;
    try {
      origin = new URL(href).origin;
    } catch {
      continue;
    }

    const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const rel = (relMatch ? relMatch[1] || relMatch[2] || relMatch[3] || "" : "").toLowerCase();
    if (rel.includes("stylesheet")) {
      if (!styleOrigins.includes(origin)) {
        styleOrigins.push(origin);
      }
      if (origin === "https://fonts.googleapis.com" && !fontOrigins.includes("https://fonts.gstatic.com")) {
        fontOrigins.push("https://fonts.gstatic.com");
      }
    } else if (rel.includes("preconnect") && origin === "https://fonts.gstatic.com") {
      if (!fontOrigins.includes(origin)) {
        fontOrigins.push(origin);
      }
    }
  }

  return { externalScriptOrigins, inlineScriptHashes, styleOrigins, fontOrigins };
}

/**
 * Build a strict Content-Security-Policy directive string tailored to the HTML document:
 * - Zero `'unsafe-inline'` or `'unsafe-eval'` in `script-src`
 * - Exact LF-normalized `'sha256-...'` hashes for every inline `<script>`
 * - Only HTTPS script origins actually referenced via `<script src="...">`
 * - Strict `object-src 'none'`, `base-uri 'self'`, `form-action 'none'`
 * @param {string} html
 * @returns {string}
 */
function buildStrictCspContent(html) {
  const { externalScriptOrigins, inlineScriptHashes, styleOrigins, fontOrigins } = inspectHtmlForCsp(html);

  const scriptSrc = ["'self'", ...externalScriptOrigins, ...inlineScriptHashes];
  const styleSrc = ["'self'", "'unsafe-inline'", ...styleOrigins];
  const fontSrc = ["'self'", ...fontOrigins, "data:"];
  const imgSrc = ["'self'", "data:"];

  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    `style-src ${styleSrc.join(" ")}`,
    `img-src ${imgSrc.join(" ")}`,
    `font-src ${fontSrc.join(" ")}`,
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
}

/**
 * Inject or refresh `<meta http-equiv="Content-Security-Policy" ... />` in `<head>`
 * before any `<script>` or external resource tags.
 * @param {string} html
 * @returns {string}
 */
function injectStrictCsp(html) {
  const cspContent = buildStrictCspContent(html);
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${cspContent}" />`;

  const existingRe = /<meta\b[^>]*http-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')[^>]*>/i;
  if (existingRe.test(html)) {
    return html.replace(existingRe, metaTag);
  }

  const viewportRe = /^([ \t]*)(<meta\b[^>]*name\s*=\s*(?:"viewport"|'viewport')[^>]*>)/im;
  if (viewportRe.test(html)) {
    return html.replace(viewportRe, `$1$2\n$1${metaTag}`);
  }

  const charsetRe = /^([ \t]*)(<meta\b[^>]*charset\s*=[^>]*>)/im;
  if (charsetRe.test(html)) {
    return html.replace(charsetRe, `$1$2\n$1${metaTag}`);
  }

  const headRe = /(<head\b[^>]*>)/i;
  if (headRe.test(html)) {
    return html.replace(headRe, `$1\n  ${metaTag}`);
  }

  throw new Error("HTML document is missing a <head> tag for CSP injection.");
}

function _hasDangerousOwnKey(obj) {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      return true;
    }
  }
  return false;
}

function _ownOrDefault(obj, field, fallback) {
  return Object.prototype.hasOwnProperty.call(obj, field) ? obj[field] : fallback;
}

function _isValidSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || _hasDangerousOwnKey(snapshot)) {
    return false;
  }
  const numericFields = ["missingHeadersCount", "unsafeSinksCount", "auditPassRate", "passRate", "failedGates", "p95LatencyMs"];
  for (const field of numericFields) {
    if (Object.prototype.hasOwnProperty.call(snapshot, field)) {
      const val = snapshot[field];
      if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
        return false;
      }
      if ((field === "auditPassRate" || field === "passRate") && val > 100) {
        return false;
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(snapshot, "cspStrict") && typeof snapshot.cspStrict !== "boolean") {
    return false;
  }
  return true;
}

function _coerceMetricNumber(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function _sanitizeReportText(value, fallback = "N/A") {
  const cleaned = String(value ?? "")
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ")
    .replace(/[<>|`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

/**
 * Compare security and swarm release metrics against a baseline snapshot.
 * @param {Record<string, any>} baseline
 * @param {Record<string, any>} candidate
 * @returns {{ status: 'PASS' | 'WARN' | 'BLOCK', regressions: Array<Record<string, any>>, improvements: Array<Record<string, any>>, summary: Record<string, any> }}
 */
function evaluateSecuritySwarmRegression(baseline, candidate) {
  if (!_isValidSnapshot(baseline) || !_isValidSnapshot(candidate)) {
    return {
      status: "BLOCK",
      regressions: [
        {
          severity: "P0",
          metric: "invalid_snapshot",
          message: "Baseline or candidate snapshot failed structural or numeric validation."
        }
      ],
      improvements: [],
      summary: {
        regressionCount: 1,
        improvementCount: 0,
        passRateDelta: 0,
        latencyDeltaPct: 0
      }
    };
  }

  const baseCsp = _ownOrDefault(baseline, "cspStrict", true) !== false;
  const candCsp = _ownOrDefault(candidate, "cspStrict", true) !== false;
  const baseMissing = _ownOrDefault(baseline, "missingHeadersCount", 0);
  const candMissing = _ownOrDefault(candidate, "missingHeadersCount", 0);
  const baseSinks = _ownOrDefault(baseline, "unsafeSinksCount", 0);
  const candSinks = _ownOrDefault(candidate, "unsafeSinksCount", 0);
  const baseAudit = _ownOrDefault(baseline, "auditPassRate", 100);
  const candAudit = _ownOrDefault(candidate, "auditPassRate", 100);
  const basePass = _ownOrDefault(baseline, "passRate", 100);
  const candPass = _ownOrDefault(candidate, "passRate", 100);
  const baseFailed = _ownOrDefault(baseline, "failedGates", 0);
  const candFailed = _ownOrDefault(candidate, "failedGates", 0);
  const baseLatency = _ownOrDefault(baseline, "p95LatencyMs", 0);
  const candLatency = _ownOrDefault(candidate, "p95LatencyMs", 0);

  const regressions = [];
  const improvements = [];

  if (baseCsp && !candCsp) {
    regressions.push({ severity: "P0", metric: "cspStrict", baseline: true, candidate: false, message: "Strict CSP compliance dropped." });
  } else if (!baseCsp && candCsp) {
    improvements.push({ metric: "cspStrict", baseline: false, candidate: true, message: "Strict CSP compliance restored." });
  }

  if (candSinks > baseSinks) {
    regressions.push({ severity: "P0", metric: "unsafeSinksCount", baseline: baseSinks, candidate: candSinks, message: `Unsafe DOM/eval sinks increased from ${baseSinks} to ${candSinks}.` });
  } else if (candSinks < baseSinks) {
    improvements.push({ metric: "unsafeSinksCount", baseline: baseSinks, candidate: candSinks, message: `Unsafe DOM/eval sinks reduced from ${baseSinks} to ${candSinks}.` });
  }

  if (candFailed > 0) {
    regressions.push({ severity: "P0", metric: "failedGates", baseline: baseFailed, candidate: candFailed, message: `Release has ${candFailed} failed security/swarm gate(s).` });
  } else if (baseFailed > 0 && candFailed === 0) {
    improvements.push({ metric: "failedGates", baseline: baseFailed, candidate: 0, message: "All previously failing release gates now pass." });
  }

  if (candMissing > baseMissing) {
    regressions.push({ severity: "P1", metric: "missingHeadersCount", baseline: baseMissing, candidate: candMissing, message: `Missing security headers increased from ${baseMissing} to ${candMissing}.` });
  } else if (candMissing < baseMissing) {
    improvements.push({ metric: "missingHeadersCount", baseline: baseMissing, candidate: candMissing, message: `Missing security headers reduced from ${baseMissing} to ${candMissing}.` });
  }

  if (candAudit < baseAudit) {
    regressions.push({ severity: "P1", metric: "auditPassRate", baseline: baseAudit, candidate: candAudit, message: `Security audit pass rate fell from ${baseAudit}% to ${candAudit}%.` });
  } else if (candAudit > baseAudit) {
    improvements.push({ metric: "auditPassRate", baseline: baseAudit, candidate: candAudit, message: `Security audit pass rate improved from ${baseAudit}% to ${candAudit}%.` });
  }

  const passRateDelta = Number((candPass - basePass).toFixed(2));
  if (passRateDelta < -2) {
    regressions.push({ severity: "P1", metric: "passRate", baseline: basePass, candidate: candPass, message: `Swarm pass rate dropped by ${Math.abs(passRateDelta)}% (>2% cap).` });
  } else if (passRateDelta > 0) {
    improvements.push({ metric: "passRate", baseline: basePass, candidate: candPass, message: `Swarm pass rate improved by +${passRateDelta}%.` });
  }

  const latencyDeltaPct = baseLatency > 0
    ? Number((((candLatency - baseLatency) / baseLatency) * 100).toFixed(2))
    : (candLatency > 0 ? 100 : 0);
  if (latencyDeltaPct > 20) {
    regressions.push({ severity: "P2", metric: "p95LatencyMs", baseline: baseLatency, candidate: candLatency, message: `P95 latency increased by +${latencyDeltaPct}% (>20% threshold).` });
  } else if (latencyDeltaPct < -10) {
    improvements.push({ metric: "p95LatencyMs", baseline: baseLatency, candidate: candLatency, message: `P95 latency improved by ${latencyDeltaPct}%.` });
  }

  let status = "PASS";
  if (regressions.some((r) => r.severity === "P0" || r.severity === "P1")) {
    status = "BLOCK";
  } else if (regressions.length > 0) {
    status = "WARN";
  }

  return {
    status,
    regressions,
    improvements,
    summary: {
      regressionCount: regressions.length,
      improvementCount: improvements.length,
      passRateDelta,
      latencyDeltaPct
    }
  };
}

/**
 * Render an automated security & swarm regression evaluation as clean Markdown.
 * @param {ReturnType<typeof evaluateSecuritySwarmRegression>} report
 * @param {{ release?: string, commit?: string }} [meta]
 * @returns {string}
 */
function formatRegressionReportMarkdown(report, meta = {}) {
  const safeReport = report && typeof report === "object" ? report : { status: "BLOCK", regressions: [], improvements: [], summary: {} };
  const release = _sanitizeReportText(meta && meta.release, "unreleased");
  const commit = _sanitizeReportText(meta && meta.commit, "unknown");
  const status = _sanitizeReportText(safeReport.status, "BLOCK");
  const summary = safeReport.summary && typeof safeReport.summary === "object" ? safeReport.summary : {};
  const regressions = Array.isArray(safeReport.regressions) ? safeReport.regressions : [];
  const improvements = Array.isArray(safeReport.improvements) ? safeReport.improvements : [];
  const regCount = Math.max(0, Math.trunc(_coerceMetricNumber(summary.regressionCount, regressions.length)));
  const impCount = Math.max(0, Math.trunc(_coerceMetricNumber(summary.improvementCount, improvements.length)));
  const passDelta = _coerceMetricNumber(summary.passRateDelta, 0);
  const latDelta = _coerceMetricNumber(summary.latencyDeltaPct, 0);

  const lines = [
    `## Release Regression Gate: ${status}`,
    `- Release: \`${release}\` | Commit: \`${commit}\``,
    `- Regressions: ${regCount} | Improvements: ${impCount} | PassRate Delta: ${passDelta}% | P95 Latency Delta: ${latDelta}%`,
    "",
    "| Kind | Severity | Metric | Detail |",
    "| --- | --- | --- | --- |"
  ];

  for (const r of regressions) {
    lines.push(`| Regression | ${_sanitizeReportText(r && r.severity, "P1")} | ${_sanitizeReportText(r && r.metric, "unknown")} | ${_sanitizeReportText(r && r.message, "N/A")} |`);
  }
  for (const imp of improvements) {
    lines.push(`| Improvement | INFO | ${_sanitizeReportText(imp && imp.metric, "unknown")} | ${_sanitizeReportText(imp && imp.message, "N/A")} |`);
  }
  if (regressions.length === 0 && improvements.length === 0) {
    lines.push("| BaselineMatch | NONE | all | No security or swarm changes detected. |");
  }
  return lines.join("\n");
}

module.exports = {
  normalizeLf,
  sha256CspHash,
  parseCspDirectives,
  diagnoseCspPolicy,
  inspectHtmlForCsp,
  buildStrictCspContent,
  injectStrictCsp,
  evaluateSecuritySwarmRegression,
  formatRegressionReportMarkdown,
};
