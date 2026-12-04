import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTripApi, loadTripConfiguration, parseRequest, validatePublished } from '../scripts/trip-add.mjs';

const dates = ['2027-01-23', '2027-01-24'];
const id = '9c59e6ad-5769-4b63-ae58-465ed1f1a2f8';
const args = ['--date', dates[1], '--title', '저녁 식사', '--request-id', id];
const published = { content: { schemaVersion: 6, html: '<section class="day2"></section>' }, revision: 3 };

test('reads only command settings from trusted trip configuration', async () => {
  const settings = await loadTripConfiguration();
  assert.equal(settings.tripId, 'us-west-2027');
  assert.ok(settings.dates.includes('2027-01-24'));
  assert.equal(Object.hasOwn(settings, 'days'), false);
});

test('validates the requested day, title, request ID and web time rules before reads', () => {
  assert.deepEqual(parseRequest(args, dates), {
    date: dates[1], dayIndex: 1, title: '저녁 식사', requestId: id,
    apply: false, detail: '', zone: '', time: '미정', range: false
  });
  for (const [extra, time, range] of [
    [['--start', '8:05'], '08:05', false],
    [['--start', '18:00', '--end', '24:00'], '18:00~24:00', true],
    [['--start', '23:30', '--end', '01:00'], '23:30~01:00', true],
    [['--label', '식사 후'], '식사 후', false]
  ]) {
    const parsed = parseRequest([...args, ...extra, '--zone', 'PST'], dates);
    assert.equal(parsed.time, time);
    assert.equal(parsed.range, range);
    assert.equal(parsed.zone, 'PST');
  }
  for (const extra of [
    ['--title', ' '], ['--date', '2027-01-22'], ['--request-id', 'wrong'],
    ['--start', '24:00'], ['--start', '12:60'], ['--end', '18:00'],
    ['--start', '18:00', '--end', '24:01'], ['--start', '18:00', '--end', '18:00'],
    ['--start', '18:00', '--label', '미정'], ['--server', 'https://example.test']
  ]) assert.throws(() => parseRequest([...args, ...extra], dates));
});

test('reads the configured published document with anonymous GET and rejects unavailable state', async () => {
  const api = createTripApi({ origin: 'https://supabase.example.test', publicKey: 'fixture-key', tripId: 'fixture-trip' }, {
    fetcher: async (url, options) => {
      assert.equal(url.pathname, '/rest/v1/trip_documents');
      assert.equal(url.searchParams.get('trip_id'), 'eq.fixture-trip');
      assert.equal(url.searchParams.get('select'), 'content,revision,updated_at');
      assert.equal(options.method, 'GET');
      assert.deepEqual(options.headers, { apikey: 'fixture-key' });
      return Response.json([published]);
    }
  });
  assert.deepEqual(await api.readPublished(), published);
  assert.throws(() => validatePublished(null), /먼저 일정을 저장/);
  assert.throws(() => validatePublished({ ...published, content: { ...published.content, schemaVersion: 5 } }), /스키마 6/);
});
