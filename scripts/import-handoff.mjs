#!/usr/bin/env node
// The reader handoff command (C10, ADR 0004): `node scripts/import-handoff.mjs --path <file> [--revision <rev>] [--json]`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createGh } from "./import/lib/gh.mjs";
import { createGit } from "./import/lib/git.mjs";
import { createStageReport, emitStageReport } from "./import/lib/stage-report.mjs";
import { parseManifest, MANIFEST_PATH } from "./import/export/manifest.mjs";
import { describeManifest, describePage, traceArtefact } from "./import/handoff/trace.mjs";

/** Reads "owner/name" from env or from the origin remote URL. */
async function repositoryOf(env, git) {
  if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  const url = await git.run("remote", "get-url", "origin").catch(() => "");
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : null;
}

/**
 * CLI: `node scripts/import-handoff.mjs --path <file> [--revision <rev>] [--json]`. It prints the trace with the manifest or page description, as a stage report or as JSON.
 * @param {{argv: string[], cwd: string, env: Record<string, string|undefined>, gh?: object, git?: object, stdout?: {write(t: string): unknown}}} options Context.
 * @returns {Promise<number>} 0 when a merged pull request, an approval on its head and the scope statement are found; 1 otherwise; 2 on error.
 */
export async function main({ argv, cwd, env, gh, git, stdout = process.stdout }) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? null : argv[index + 1] ?? null;
  };
  const path = option("--path");
  const revision = option("--revision") ?? "HEAD";
  const json = argv.includes("--json");
  if (!path) {
    stdout.write("Usage: node scripts/import-handoff.mjs --path <file> [--revision <rev>] [--json]\n");
    return 2;
  }

  const gitClient = git ?? createGit({ cwd });
  try {
    const repo = gh ? null : await repositoryOf(env, gitClient);
    if (!gh && !repo) throw new Error("cannot tell which GitHub repository this is; set GITHUB_REPOSITORY=owner/name");
    const ghClient = gh ?? createGh({ repo });
    const trace = await traceArtefact({ git: gitClient, gh: ghClient, path, revision });
    const text = (await gitClient.show(trace.revision, path)) ?? readFileSync(join(cwd, path), "utf8");
    const description = path === MANIFEST_PATH ? describeManifest(parseManifest(text))
      : path.startsWith("content/") && path.endsWith(".md") ? describePage(text) : null;

    const gaps = [];
    if (!trace.pullRequest) gaps.push(`${path} has no merged pull request for commit ${trace.commit}`);
    else {
      if (!trace.approvalCoversMergedHead) gaps.push(`pull request #${trace.pullRequest.number} has no approval on its merged head ${trace.pullRequest.headSha}`);
      if (!trace.scopeStated) gaps.push(`pull request #${trace.pullRequest.number} does not state the approval scope for its phase`);
    }

    if (json) {
      stdout.write(`${JSON.stringify({ trace, description }, null, 2)}\n`);
    } else {
      emitStageReport(createStageReport({
        stage: "Handoff",
        outcome: gaps.length ? "failed" : "succeeded",
        summary: trace.pullRequest
          ? `${path} at ${trace.revision.slice(0, 7)} was introduced by ${trace.commit.slice(0, 7)}, merged in pull request #${trace.pullRequest.number} (${trace.phase ?? "no phase marker"}).`
          : `${path} at ${trace.revision.slice(0, 7)} was last changed by ${trace.commit.slice(0, 7)}, which no merged pull request introduced.`,
        outputs: trace.pullRequest ? [trace.pullRequest.url] : [],
        affected: gaps,
        ...(gaps.length ? { nextAction: "Use the approved revision named in the trace, or ask the owner team which revision is approved", role: "owner team" } : {}),
      }), { stdout, env });
    }
    return gaps.length ? 1 : 0;
  } catch (error) {
    stdout.write(`import-handoff: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });
}
