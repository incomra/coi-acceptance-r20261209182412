// Verifies the freeze (C5, B6): every exported page must still be at the version that was exported.
import { mapLimit } from "../lib/concurrency.mjs";

/**
 * Re-reads each exported page's current version and lists those that changed (B6).
 * Reads exactly "/wiki/api/v2/pages/<id>" (no query) with client.getJson, client.concurrency at a time.
 * @param {import("./confluence-client.mjs").ConfluenceClient} client The client.
 * @param {{id: string, title: string, version: number}[]} pages The exported pages.
 * @returns {Promise<{id: string, title: string, exportedVersion: number, currentVersion: number}[]>} The changed pages, in input order.
 */
export async function verifyFreeze(client, pages) {
  const current = await mapLimit(pages, client.concurrency, async (page) => (await client.getJson(`/wiki/api/v2/pages/${page.id}`)).version?.number);
  return pages
    .map((page, index) => ({ id: page.id, title: page.title, exportedVersion: page.version, currentVersion: current[index] }))
    .filter((page) => page.currentVersion !== page.exportedVersion);
}
