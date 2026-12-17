import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { sha256CspHash, parseCspDirectives, diagnoseCspPolicy, injectStrictCsp } = require("../csp_utils.js");
const { SeededRNG, defaultConfig } = require("../engine.js");

describe("CSP utilities and Engine safety invariants", () => {
  it("normalizes line endings for sha256CspHash and handles directive parsing", () => {
    const hashLf = sha256CspHash("console.log('test');\n");
    const hashCrlf = sha256CspHash("console.log('test');\r\n");
    assert.equal(hashLf, hashCrlf);

    const parsed = parseCspDirectives("default-src 'self'; DEFAULT-SRC 'unsafe-inline'; script-src 'self'");
    assert.deepEqual(parsed["default-src"], ["'self'"]);
    assert.deepEqual(parsed["script-src"], ["'self'"]);
  });

  it("diagnoses unsafe CSP policies and flags missing directives", () => {
    const res = diagnoseCspPolicy("script-src 'unsafe-inline' 'unsafe-eval' *");
    assert.equal(res.ok, false);
    assert.ok(res.findings.some((f) => f.code === "missing-directive" && f.directive === "default-src"));
    assert.ok(res.findings.some((f) => f.code === "unsafe-inline"));
    assert.ok(res.findings.some((f) => f.code === "unsafe-eval"));
    assert.ok(res.findings.some((f) => f.code === "wildcard-source"));
  });

  it("throws when injecting CSP into HTML missing head tag", () => {
    assert.throws(
      () => injectStrictCsp("<body><div>No head tag</div></body>"),
      /missing a <head> tag/
    );
  });

  it("ensures SeededRNG determinism and engine defaultConfig values", () => {
    const rng1 = new SeededRNG(12345);
    const rng2 = new SeededRNG(12345);
    assert.equal(rng1.random(), rng2.random());
    assert.equal(rng1.normal(), rng2.normal());

    const cfg = defaultConfig();
    assert.equal(cfg.n_nodes, 60);
    assert.equal(cfg.topology, "adaptive_hierarchy");
  });
});
