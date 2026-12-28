import assert from "node:assert/strict";
import test from "node:test";
import {
  getSafeRedirectPath,
  sanitizeDownloadFilename,
  sanitizeHttpUrl,
  sanitizeImageUrl,
  sanitizeLinkUrl,
} from "../src/utils/urlSanitize.js";
import {
  normalizeName,
  validateEmail,
  validateName,
  validatePassword,
} from "../src/utils/validation.js";

test("sanitizeLinkUrl and sanitizeHttpUrl block dangerous schemes", () => {
  assert.equal(sanitizeHttpUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(sanitizeHttpUrl("http://example.com/a"), "http://example.com/a");
  assert.equal(sanitizeHttpUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeHttpUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeHttpUrl("file:///etc/passwd"), null);
  assert.equal(sanitizeHttpUrl("vbscript:msgbox(1)"), null);
  assert.equal(sanitizeLinkUrl("mailto:user@example.com"), "mailto:user@example.com");
  assert.equal(sanitizeLinkUrl("file:///app/.env"), null);
});

test("sanitizeImageUrl permits https and safe relative paths only", () => {
  assert.equal(sanitizeImageUrl("https://github.com/octocat.png"), "https://github.com/octocat.png");
  assert.equal(sanitizeImageUrl("/logo.png"), "/logo.png");
  assert.equal(sanitizeImageUrl("//evil.com/x.png"), null);
  assert.equal(sanitizeImageUrl("http://example.com/x.png"), null);
  assert.equal(sanitizeImageUrl("data:image/svg+xml,<svg onload=alert(1)>"), null);
  assert.equal(sanitizeImageUrl("file:///etc/passwd"), null);
});

test("getSafeRedirectPath rejects open redirects", () => {
  assert.equal(getSafeRedirectPath("/chat/123"), "/chat/123");
  assert.equal(getSafeRedirectPath("//evil.com"), "/get-pdf");
  assert.equal(getSafeRedirectPath("/\\evil.com"), "/get-pdf");
  assert.equal(getSafeRedirectPath("https://evil.com"), "/get-pdf");
  assert.equal(getSafeRedirectPath("/bad\r\npath"), "/get-pdf");
});

test("sanitizeDownloadFilename strips traversal and illegal chars", () => {
  const cleaned = sanitizeDownloadFilename('../../evil<script>:"name.pdf');
  assert.ok(!cleaned.includes("/"));
  assert.ok(!cleaned.includes("\\"));
  assert.ok(!cleaned.includes("<"));
  assert.ok(!cleaned.includes(">"));
  assert.ok(!cleaned.includes(":"));
});

test("frontend validation rejects malicious names, emails, and passwords", () => {
  assert.equal(normalizeName("  Alice   Smith  "), "Alice Smith");
  assert.ok(validateName('<img src="file:///etc/passwd">'));
  assert.ok(validateName("<i>PH909</i>"));
  assert.ok(validateName("http://169.254.169.254/latest/meta-data/"));
  assert.equal(validateName("Alice O'Connor-Smith"), null);
  assert.ok(validatePassword("short"));
  assert.ok(validatePassword("        "));
  assert.ok(validatePassword("a".repeat(129)));
  assert.equal(validatePassword("StrongPass123!"), null);
  assert.ok(validateEmail("not-an-email"));
  assert.equal(validateEmail("alice@example.com"), null);
});
