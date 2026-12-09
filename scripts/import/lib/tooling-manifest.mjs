// The tooling manifest (C3, ADR 0001): installed version, delivery scope, Node.js line and file hashes.
import { createHash } from "node:crypto";

/** The tooling manifest path in a group repository. */
export const TOOLING_MANIFEST_FILE = "import/tooling.json";
/** The ImportPhase values in order. */
export const PHASES = ["Export", "Vocabulary", "Graph", "Join"];
/** The phases each delivery scope delivers. */
export const SCOPES = { "first-slice": ["Export"], "first-release": ["Export", "Vocabulary"], full: ["Export", "Vocabulary", "Graph", "Join"] };

/**
 * @typedef {object} ToolingManifest
 * @property {1} schemaVersion Format version.
 * @property {string} toolingVersion The version of this repository the files came from.
 * @property {string} node The Node.js line, such as "24".
 * @property {Record<"Export"|"Vocabulary"|"Graph"|"Join", "delivered"|"deferred">} phases The delivery scope.
 * @property {Record<string, string>} files Each tooling-owned path mapped to its SHA-256 hex at install.
 */

/**
 * Builds a manifest for a scope.
 * @param {{scope: keyof typeof SCOPES, toolingVersion: string, node: string, files: Record<string, string>}} input Scope, version, Node.js line and file hashes.
 * @returns {ToolingManifest} The manifest.
 * @throws {Error} When the scope is unknown.
 */
export function buildToolingManifest({ scope, toolingVersion, node, files }) {
  const delivered = SCOPES[scope];
  if (!delivered) throw new Error(`unknown delivery scope ${JSON.stringify(scope)}; expected one of ${Object.keys(SCOPES).join(", ")}`);
  const phases = Object.fromEntries(PHASES.map((phase) => [phase, delivered.includes(phase) ? "delivered" : "deferred"]));
  return { schemaVersion: 1, toolingVersion, node, phases, files: { ...files } };
}

/**
 * Parses manifest text.
 * @param {string} text File contents.
 * @returns {ToolingManifest} The manifest.
 * @throws {Error} When the JSON is invalid or a phase is missing or has a value other than delivered or deferred.
 */
export function parseToolingManifest(text) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new Error(`${TOOLING_MANIFEST_FILE} is not valid JSON: ${error.message}`);
  }
  for (const phase of PHASES) {
    const value = manifest?.phases?.[phase];
    if (value !== "delivered" && value !== "deferred") {
      throw new Error(`${TOOLING_MANIFEST_FILE}: phases.${phase} must be "delivered" or "deferred" (got ${JSON.stringify(value)})`);
    }
  }
  return manifest;
}

/**
 * Whether a phase is delivered.
 * @param {ToolingManifest} manifest The manifest.
 * @param {string} phase An ImportPhase value.
 * @returns {boolean} True when delivered.
 */
export function isDelivered(manifest, phase) {
  return manifest.phases[phase] === "delivered";
}

/**
 * The delivered phases in PHASES order.
 * @param {ToolingManifest} manifest The manifest.
 * @returns {string[]} Delivered phases.
 */
export function deliveredPhases(manifest) {
  return PHASES.filter((phase) => isDelivered(manifest, phase));
}

/**
 * SHA-256 of bytes or text, as lowercase hex.
 * @param {string|Uint8Array} data The data.
 * @returns {string} 64 hex characters.
 */
export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
