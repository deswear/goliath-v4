import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseCspDirectives } = require("../csp_utils.js");

describe("parseCspDirectives", () => {
  it("parses directive names case-insensitively and preserves token values", () => {
    assert.deepEqual(parseCspDirectives(
      " DEFAULT-SRC 'self' https://cdn.example; script-src 'nonce-AbC'"
    ), {
      "default-src": ["'self'", "https://cdn.example"],
      "script-src": ["'nonce-AbC'"]
    });
  });

  it("keeps the first occurrence and ignores empty segments", () => {
    assert.deepEqual(parseCspDirectives(
      "; img-src data:;; IMG-SRC https://later.example; frame-ancestors 'none' ;"
    ), {
      "img-src": ["data:"],
      "frame-ancestors": ["'none'"]
    });
  });

  it("returns an empty object for empty or non-string input", () => {
    assert.deepEqual(parseCspDirectives("  ; \r\n;"), {});
    assert.deepEqual(parseCspDirectives(null), {});
  });
});
