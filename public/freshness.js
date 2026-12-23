/**
 * Stale-data canary (BACKLOG Seq 2 #9) — the single definition of "stale".
 * Shared by the dashboard banner (public/index.html) and the health endpoint
 * (netlify/functions/health.mjs). Neither runs on GitHub Actions, so both still
 * work when GitHub has disabled the scrape workflow.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Freshness = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HOUR = 3600000, DAY = 24 * HOUR;

  // Peak: the normal overnight gap is ~7.5h (~10h on the GitHub fallback alone), so 12h
  // never trips on a quiet night. Off-season: one run a day, so 72h = at least two missed.
  const PEAK_LIMIT_H = 12;
  const OFF_SEASON_LIMIT_H = 72;

  // Unauthenticated: the repo is public.
  const WORKFLOW_URL  = 'https://api.github.com/repos/TimothyT99/iow-ticket-tracker/actions/workflows/scrape.yml';
  const WORKFLOW_PAGE = 'https://github.com/TimothyT99/iow-ticket-tracker/actions/workflows/scrape.yml';

  // Mar–Jun (UTC), matching the cron schedule in scrape.yml.
  const isPeakMonth = t => { const m = new Date(t).getUTCMonth(); return m >= 2 && m <= 5; };

  // Needs a full day of peak schedule behind it, so the switch between daily and hourly
  // runs on 1 Mar / 1 Jul does not raise a false alarm.
  const limitHours = now =>
    isPeakMonth(now) && isPeakMonth(now - DAY) ? PEAK_LIMIT_H : OFF_SEASON_LIMIT_H;

  // The year the scraper should be collecting — mirrors main() in scraper/scrape.js.
  function trackedYear(events, now) {
    const today = Date.parse(new Date(now).toISOString().slice(0, 10));
    const candidates = Object.keys(events.years)
      .filter(y => events.years[y] && events.years[y].twicketsUrl)
      .map(y => ({ y, d: (Date.parse(events.years[y].festival.date) - today) / DAY }))
      .filter(c => c.d >= 0 && c.d <= 730)
      .sort((a, b) => a.d - b.d);
    return candidates.length ? candidates[0].y : null;
  }

  function describeAge(hours) {
    return hours < 48 ? Math.floor(hours) + ' hours' : Math.floor(hours / 24) + ' days';
  }

  /**
   * @param events         parsed events.json
   * @param snapshots      the snapshots[] array
   * @param workflowState  GitHub's state for scrape.yml, or null if it could not be read
   * @param now            ms since epoch
   * @returns { ok, trackedYear, lastSnapshot, ageHours, limitHours, workflowState, problems[] }
   */
  function check({ events, snapshots, workflowState = null, now = Date.now() }) {
    const problems = [];
    const year  = trackedYear(events, now);
    const limit = limitHours(now);
    let lastSnapshot = null, ageHours = null;

    // With no festival on resale the scraper writes nothing by design, so age means nothing.
    if (year) {
      const latest = snapshots
        .filter(s => s.year === year)
        .reduce((max, s) => Math.max(max, Date.parse(s.timestamp) || 0), 0);
      if (!latest) {
        problems.push(`No price data has been collected for ${year} yet, although its Twickets page is configured.`);
      } else {
        lastSnapshot = new Date(latest).toISOString();
        ageHours = Math.round((now - latest) / HOUR * 10) / 10;
        if (now - latest > limit * HOUR) {
          problems.push(`Price data for ${year} is stale: the last snapshot was ${describeAge((now - latest) / HOUR)} ago (limit ${describeAge(limit)}).`);
        }
      }
    }

    // Reported off-season too: a disabled workflow will not resume when the next season is set up.
    // 'disabled_manually' is someone's deliberate pause, so it is not a fault in itself; if a
    // season is being tracked, the data-age check above still catches a pause left on too long.
    if (workflowState && !['active', 'disabled_manually'].includes(workflowState)) {
      problems.push(`GitHub has the scrape workflow switched off (${workflowState}). Re-enable it at ${WORKFLOW_PAGE}`);
    }

    return { ok: problems.length === 0, trackedYear: year, lastSnapshot, ageHours, limitHours: limit, workflowState, problems };
  }

  // Resolves to null when GitHub can't be reached or rate-limits us: unknown is not an alert.
  async function fetchWorkflowState() {
    try {
      const res = await fetch(WORKFLOW_URL, { signal: AbortSignal.timeout(5000) });
      return res.ok ? (await res.json()).state || null : null;
    } catch {
      return null;
    }
  }

  return { check, fetchWorkflowState };
});
