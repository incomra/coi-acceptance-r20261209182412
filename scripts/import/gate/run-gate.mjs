// The ImportGate runner (C9, ADR 0003). It runs from the pull request's base commit and reads the head
// only as data, so a pull request cannot change the checks it is judged by.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GROUP_CONFIG_FILE, parseGroupConfig } from "../lib/group-config.mjs";
import { parseToolingManifest, TOOLING_MANIFEST_FILE } from "../lib/tooling-manifest.mjs";
import { parseManifest, MANIFEST_PATH } from "../export/manifest.mjs";
import { loadPhaseIssues, phaseStatus } from "./tracking.mjs";
import { closingIssueNumbers, identifyPhase } from "./identify.mjs";
import { checkPhaseOrder } from "./order.mjs";
import { checkExport, exportRevision } from "./export-checks.mjs";
import { checkFixedSelection } from "./selection-check.mjs";
import { changeOverview, findReplacement, renderExportSummary } from "./summary.mjs";

/**
 * @typedef {object} PhaseCheckContext
 * @property {import("../lib/gh.mjs").Gh} gh Wrapper.
 * @property {import("../lib/git.mjs").Git} git Wrapper on the base checkout.
 * @property {string} cwd Base checkout.
 * @property {string} baseSha Base commit.
 * @property {string} headSha Head commit.
 * @property {string} repoUrl Repository web URL.
 * @property {import("../lib/group-config.mjs").GroupConfig|null} headConfig Head config, or null when unreadable.
 * @property {import("../lib/tooling-manifest.mjs").ToolingManifest} tooling Base tooling manifest.
 * @property {Partial<Record<string, import("./tracking.mjs").PhaseIssue>>} phaseIssues Phase issues.
 * @property {string[]} labels Pull request labels.
 * @property {string|null} body Pull request body.
 */

/**
 * The phase-specific checks, keyed by phase. This increment registers Export; Tasks 46, 56, 62 and 66 add the others.
 * @type {Record<string, (ctx: PhaseCheckContext) => Promise<{problems: string[], notes: string[], sections: string[]}>>}
 */
export const PHASE_CHECKS = {
  async Export(ctx) {
    const text = await ctx.git.show(ctx.headSha, MANIFEST_PATH);
    if (text === null) return { problems: [`${MANIFEST_PATH} is missing at the head commit.`], notes: [], sections: [] };
    let manifest;
    try {
      manifest = parseManifest(text);
    } catch (error) {
      return { problems: [`${MANIFEST_PATH} does not parse at the head commit: ${error.message}`], notes: [], sections: [] };
    }
    if (!ctx.headConfig) return { problems: [`${GROUP_CONFIG_FILE} is missing or invalid at the head commit.`], notes: [], sections: [] };
    const revision = await exportRevision(ctx.git, ctx.headSha);
    const { problems, notes } = checkExport({ manifest, config: ctx.headConfig, labels: ctx.labels, body: ctx.body, exportRevision: revision });
    const sections = [renderExportSummary(manifest)];
    const replacement = await findReplacement(ctx.git, ctx.baseSha, ctx.headSha);
    if (replacement) sections.push(await changeOverview({ git: ctx.git, ...replacement, repoUrl: ctx.repoUrl }));
    return { problems, notes, sections };
  },
};

/** Renders the gate's job summary. */
function renderSummary({ phase, problems, notes, sections }) {
  const parts = [`## Import gate: ${problems.length ? "failed" : "passed"}`, `Phase: ${phase ?? "none (ordinary pull request)"}`];
  if (problems.length) parts.push(`### Problems\n\n${problems.map((p) => `- ${p}`).join("\n")}`);
  if (notes.length) parts.push(`### Notes\n\n${notes.map((n) => `- ${n}`).join("\n")}`);
  parts.push(...sections);
  return `${parts.join("\n\n")}\n`;
}

/**
 * Runs the gate for one pull request from a base checkout.
 * 1. If import/tooling.json is absent at base, pass with a note.
 * 2. The fixed-selection check runs for every pull request.
 * 3. For a phase pull request: the order check, then the phase's checks.
 * @param {{prNumber: number, gh: import("../lib/gh.mjs").Gh, git: import("../lib/git.mjs").Git, cwd: string, baseSha: string, headSha: string, repoUrl: string}} options Context.
 * @returns {Promise<{phase: string|null, problems: string[], notes: string[], summary: string}>} The result; summary is Markdown starting "## Import gate: passed" or "## Import gate: failed".
 */
export async function runGate({ prNumber, gh, git, cwd, baseSha, headSha, repoUrl }) {
  const toolingPath = join(cwd, TOOLING_MANIFEST_FILE);
  if (!existsSync(toolingPath)) {
    const notes = [`The import tooling is not installed on the base branch (${TOOLING_MANIFEST_FILE} is absent), so there is nothing to check.`];
    return { phase: null, problems: [], notes, summary: renderSummary({ phase: null, problems: [], notes, sections: [] }) };
  }
  const tooling = parseToolingManifest(readFileSync(toolingPath, "utf8"));
  const basePath = join(cwd, GROUP_CONFIG_FILE);
  const baseConfigText = existsSync(basePath) ? readFileSync(basePath, "utf8") : null;
  const headConfigText = await git.show(headSha, GROUP_CONFIG_FILE);
  let headConfig = null;
  try {
    headConfig = headConfigText === null ? null : parseGroupConfig(headConfigText);
  } catch {
    headConfig = null;
  }

  const pr = (await gh.api(gh.repoPath(`/pulls/${prNumber}`))) ?? {};
  const body = pr.body ?? null;
  const labels = (pr.labels ?? []).map((label) => (typeof label === "string" ? label : label.name));
  const phaseIssues = await loadPhaseIssues(gh);
  const closing = await closingIssueNumbers(gh, prNumber);

  const problems = checkFixedSelection({ exportDone: phaseStatus(phaseIssues.Export) === "done", baseConfigText, headConfigText });
  const notes = [];
  const sections = [];
  const phase = identifyPhase({ body, closing, phaseIssues });
  if (phase) {
    const order = checkPhaseOrder({ phase, tooling, phaseIssues, graph: headConfig?.graph, labels });
    problems.push(...order.problems);
    notes.push(...order.notes);
    const check = PHASE_CHECKS[phase];
    if (check) {
      const result = await check({ gh, git, cwd, baseSha, headSha, repoUrl, headConfig, tooling, phaseIssues, labels, body });
      problems.push(...result.problems);
      notes.push(...result.notes);
      sections.push(...result.sections);
    }
  }
  return { phase, problems, notes, summary: renderSummary({ phase, problems, notes, sections }) };
}
