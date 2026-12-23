import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import freshness from '../public/freshness.js';

const { check } = freshness;
const HOUR = 3600000;
const read = f => JSON.parse(readFileSync(new URL(`../public/data/${f}`, import.meta.url)));
const at = iso => Date.parse(iso);
const events = {
  years: {
    2026: { festival: { date: '2026-06-18' }, twicketsUrl: 'https://example.test/2026' },
    2027: { festival: { date: '2027-06-17' }, twicketsUrl: 'https://example.test/2027' },
  },
};
const run = (now, last, extra = {}) => check({
  events, now: at(now), snapshots: last ? [{ year: '2027', timestamp: last }] : [], ...extra,
});

test('peak: quiet on fresh data, fires past 12 hours', () => {
  assert.equal(run('2027-05-10T12:00:00Z', '2027-05-10T11:45:00Z').ok, true);
  assert.equal(run('2027-05-10T12:00:00Z', '2027-05-10T00:00:00Z').ok, true);
  const stale = run('2027-05-10T12:01:00Z', '2027-05-10T00:00:00Z');
  assert.equal(stale.ok, false);
  assert.match(stale.problems[0], /stale: the last snapshot was 12 hours ago/);
});

test('off-season: quiet on daily data, fires past 3 days', () => {
  assert.equal(run('2026-12-23T07:00:00Z', '2026-12-22T08:00:00Z').ok, true);
  assert.equal(run('2026-12-23T08:01:00Z', '2026-12-20T08:00:00Z').ok, false);
});

test('switching between daily and hourly schedules raises no false alarm', () => {
  assert.equal(run('2027-03-01T06:00:00Z', '2027-02-28T08:00:00Z').ok, true);
  const later = structuredClone(events);
  later.years[2027].festival.date = '2027-08-01';
  assert.equal(run('2027-07-02T06:00:00Z', '2027-07-01T08:00:00Z', { events: later }).ok, true);
});

test('fires when the tracked year has no data, ignoring older years', () => {
  const r = run('2026-12-23T12:00:00Z', null, { snapshots: [{ year: '2026', timestamp: '2026-12-23T11:00:00Z' }] });
  assert.match(r.problems[0], /No price data has been collected for 2027/);
});

test('an empty-market snapshot counts as fresh', () => {
  const snapshots = [{ year: '2027', timestamp: '2027-05-10T11:45:00Z', marketEmpty: true, listings: [] }];
  assert.equal(run('2027-05-10T12:00:00Z', null, { snapshots }).ok, true);
});

test('no festival on resale: data age is ignored, a disabled workflow is not', () => {
  const idle = { years: { 2026: events.years[2026], 2027: { festival: { date: '2027-06-17' }, twicketsUrl: null } } };
  const now = '2026-12-23T12:00:00Z';
  assert.equal(run(now, null, { events: idle, workflowState: 'active' }).ok, true);
  assert.equal(run(now, null, { events: idle, workflowState: null }).ok, true);
  assert.match(run(now, null, { events: idle, workflowState: 'disabled_inactivity' }).problems[0], /switched off/);
});

test('a manual pause is quiet off-season but does not hide stale data', () => {
  const idle = { years: { 2027: { festival: { date: '2027-06-17' }, twicketsUrl: null } } };
  const workflowState = 'disabled_manually';
  assert.equal(run('2026-12-23T12:00:00Z', null, { events: idle, workflowState }).ok, true);
  assert.equal(run('2026-12-23T12:00:00Z', '2026-12-18T12:00:00Z', { workflowState }).ok, false);
});

test('replay of the 2026 season fires only during the real 19.5h outage', () => {
  const { snapshots } = read('snapshots.json');
  const season = snapshots.filter(s => s.year === '2026');
  const fired = [];
  for (let now = at('2026-05-12T14:00:00Z'); now < at('2026-06-18T10:00:00Z'); now += HOUR / 4) {
    const seen = season.filter(s => at(s.timestamp) <= now);
    if (!check({ events: read('events.json'), snapshots: seen, now }).ok) fired.push(new Date(now).toISOString());
  }
  assert.equal(fired[0], '2026-05-27T23:00:00.000Z');
  assert.equal(fired.at(-1), '2026-05-28T06:15:00.000Z');
  assert.equal(fired.length, 30);
});
