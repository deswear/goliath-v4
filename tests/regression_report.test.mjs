import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateSecuritySwarmRegression,
  formatRegressionReportMarkdown,
} from "../csp_utils.js";

describe("GOLIATH v4 Automated Security & Swarm Regression Reporting", () => {
  const cleanBase = {
    cspStrict: true,
    missingHeadersCount: 0,
    unsafeSinksCount: 0,
    auditPassRate: 100,
    passRate: 98,
    failedGates: 0,
    p95LatencyMs: 200,
  };

  it("returns PASS when metrics match or improve cleanly", () => {
    const identical = evaluateSecuritySwarmRegression(cleanBase, { ...cleanBase });
    assert.equal(identical.status, "PASS");
    assert.equal(identical.summary.regressionCount, 0);
    assert.equal(identical.summary.improvementCount, 0);

    const improved = evaluateSecuritySwarmRegression(
      {
        cspStrict: false,
        missingHeadersCount: 2,
        unsafeSinksCount: 1,
        auditPassRate: 90,
        passRate: 94,
        failedGates: 1,
        p95LatencyMs: 250,
      },
      {
        cspStrict: true,
        missingHeadersCount: 0,
        unsafeSinksCount: 0,
        auditPassRate: 100,
        passRate: 99.5,
        failedGates: 0,
        p95LatencyMs: 180,
      }
    );
    assert.equal(improved.status, "PASS");
    assert.equal(improved.summary.regressionCount, 0);
    assert.equal(improved.summary.improvementCount, 7);
    assert.equal(improved.summary.passRateDelta, 5.5);
    assert.equal(improved.summary.latencyDeltaPct, -28);
  });

  it("returns WARN only for latency spikes above 20% with no security or pass-rate blocks", () => {
    const warnOnly = evaluateSecuritySwarmRegression(cleanBase, {
      ...cleanBase,
      p95LatencyMs: 250,
    });
    assert.equal(warnOnly.status, "WARN");
    assert.equal(warnOnly.summary.regressionCount, 1);
    assert.equal(warnOnly.summary.latencyDeltaPct, 25);
    assert.equal(warnOnly.regressions[0].severity, "P2");
    assert.equal(warnOnly.regressions[0].metric, "p95LatencyMs");

    const okEdge = evaluateSecuritySwarmRegression(cleanBase, {
      ...cleanBase,
      passRate: 96,
      p95LatencyMs: 240,
    });
    assert.equal(okEdge.status, "PASS");
    assert.equal(okEdge.summary.passRateDelta, -2);
    assert.equal(okEdge.summary.latencyDeltaPct, 20);
    const zeroBaseWarn = evaluateSecuritySwarmRegression(
      { ...cleanBase, p95LatencyMs: 0 },
      { ...cleanBase, p95LatencyMs: 120 }
    );
    assert.equal(zeroBaseWarn.status, "WARN");
    assert.equal(zeroBaseWarn.summary.latencyDeltaPct, 100);

    const inheritedProto = Object.create({ failedGates: 9, cspStrict: false });
    const inheritedIgnored = evaluateSecuritySwarmRegression(cleanBase, inheritedProto);
    assert.equal(inheritedIgnored.status, "PASS");
  });

  it("returns BLOCK for P0/P1 security regressions, failed gates, passRate drops > 2%, or malformed snapshots", () => {
    const secBlock = evaluateSecuritySwarmRegression(cleanBase, {
      ...cleanBase,
      cspStrict: false,
      unsafeSinksCount: 2,
      missingHeadersCount: 1,
      auditPassRate: 95,
      passRate: 95.5,
      failedGates: 1,
    });
    assert.equal(secBlock.status, "BLOCK");
    assert.equal(secBlock.summary.regressionCount, 6);
    assert.equal(secBlock.summary.passRateDelta, -2.5);

    const polluted = JSON.parse('{"cspStrict":true,"__proto__":{"pwned":1}}');
    for (const bad of [null, [], polluted, { passRate: 105 }, { failedGates: -1 }, { p95LatencyMs: Number.NaN }, { cspStrict: "yes" }]) {
      const blocked = evaluateSecuritySwarmRegression(cleanBase, bad);
      assert.equal(blocked.status, "BLOCK");
      assert.equal(blocked.regressions[0].metric, "invalid_snapshot");
    }
  });

  it("formats sanitized Markdown release reports", () => {
    const rep = evaluateSecuritySwarmRegression(cleanBase, { ...cleanBase, failedGates: 1 });
    const md = formatRegressionReportMarkdown(rep, {
      release: "v4.3|rc1\n<script>",
      commit: "abc1234",
    });
    assert.match(md, /^## Release Regression Gate: BLOCK/m);
    assert.doesNotMatch(md, /<script>/);
    assert.match(md, /- Release: `v4\.3 rc1 script` \| Commit: `abc1234`/);
    assert.match(md, /\| Regression \| P0 \| failedGates \|/);

    const emptyMd = formatRegressionReportMarkdown(evaluateSecuritySwarmRegression(cleanBase, { ...cleanBase }));
    assert.match(emptyMd, /\| BaselineMatch \| NONE \| all \|/);
  });
});
