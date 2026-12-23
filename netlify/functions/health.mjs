/**
 * GET /health — 200 when price data is fresh, 503 when it is not (rules: public/freshness.js).
 * cron-job.org polls this and emails on failure; see "Stale-data alert" in the README.
 * Reads the data files bundled with the deploy, which every snapshot commit refreshes.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import freshness from '../../public/freshness.js';

const readData = async name =>
  JSON.parse(await readFile(path.join(process.cwd(), 'public', 'data', name), 'utf8'));

export default async () => {
  let result;
  try {
    const [events, snaps, workflowState] = await Promise.all([
      readData('events.json'),
      readData('snapshots.json'),
      freshness.fetchWorkflowState(),
    ]);
    result = freshness.check({ events, snapshots: snaps.snapshots, workflowState });
  } catch (err) {
    result = { ok: false, problems: [`Health check could not read the price data: ${err.message}`] };
  }
  return new Response(JSON.stringify(result, null, 2), {
    status: result.ok ? 200 : 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};

export const config = { path: '/health' };
