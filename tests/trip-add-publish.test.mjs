import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTripApi } from '../scripts/trip-add.mjs';
import { itineraryNote, publishItinerary } from '../scripts/trip-add-publish.mjs';

const settings = { origin: 'https://supabase.example.test', tripId: 'fixture-trip', publicKey: 'fixture-key' };
const event = {
  date: '2027-01-24', dayIndex: 0, time: '18:00', range: false, title: '저녁 식사', detail: '예약 메모',
  zone: 'PST', requestId: '9c59e6ad-5769-4b63-ae58-465ed1f1a2f8'
};
const original = {schemaVersion: 6, html: '<section class="panel day day1"></section>', checks: [true], expenses: [{id: 'expense'}]};
const timestamp = '2026-12-04T08:00:00.000Z';

function fixture({ later, note, unavailable = false } = {}) {
  let document = {content: original, revision: 8}, saved;
  const writes = [];
  const fetcher = async (url, options) => {
    assert.equal(options.headers.apikey, settings.publicKey);
    if (url.pathname.endsWith('/trip_documents')) {
      assert.equal(url.searchParams.get('trip_id'), 'eq.fixture-trip');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, undefined);
      return Response.json([document]);
    }
    assert.equal(options.headers.Authorization, 'Bearer synthetic-session');
    if (url.pathname.endsWith('/save_trip_document')) {
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      writes.push(body);
      saved = {id: 41, note: note ?? body.p_version_note, content: body.p_content};
      document = {content: body.p_content, revision: 9};
      if (later) document = {content: later(body.p_content), revision: 10};
      return Response.json({version_id: saved.id, revision: 9, updated_at: timestamp});
    }
    assert.equal(url.pathname, '/rest/v1/trip_document_versions');
    assert.equal(url.searchParams.get('trip_id'), 'eq.fixture-trip');
    assert.equal(url.searchParams.get('id'), 'eq.41');
    return Response.json(unavailable ? [] : [saved]);
  };
  return {
    readPublished: createTripApi(settings, {fetcher}).readPublished,
    openWriter: async () => createTripApi(settings, {fetcher, accessToken: 'synthetic-session'}),
    writes
  };
}

test('saves through the scoped RPC and checks the returned version and published row', async () => {
  const backend = fixture();
  const result = await publishItinerary({event, ...backend});
  assert.deepEqual(result, {
    status: 'saved', versionId: 41, versionVerified: true, savedRevision: 9, updatedAt: timestamp,
    current: 'exact', currentRevision: 9
  });
  const [write] = backend.writes;
  assert.equal(backend.writes.length, 1);
  assert.equal(write.p_trip_id, 'fixture-trip');
  assert.equal(write.p_expected_revision, 8);
  assert.equal(write.p_version_note, 'AI · 1월 24일 18:00 저녁 식사 추가');
  assert.match(write.p_content.html, /저녁 식사/);
  assert.deepEqual({...write.p_content, html: original.html}, original);
});

test('a later revision may preserve, change or remove the row independently of the saved version', async () => {
  for (const [later, current] of [
    [content => ({...content, checks: [false]}), 'exact'],
    [content => ({...content, html: content.html.replace('저녁 식사', '수정된 제목')}), 'mismatch'],
    [() => original, 'missing']
  ]) {
    const result = await publishItinerary({event, ...fixture({later})});
    assert.equal(result.status, 'saved');
    assert.equal(result.current, current);
    assert.equal(result.currentRevision, 10);
    assert.equal(result.savedRevision, 9);
  }
});

test('does not claim success for a missing version or note mismatch', async () => {
  for (const options of [{unavailable: true}, {note: '일반 편집'}]) {
    const result = await publishItinerary({event, ...fixture(options)});
    assert.equal(result.status, 'unverified');
    assert.equal(result.versionId, 41);
    assert.equal(result.current, 'exact');
  }
});

test('a failed editor session and an invalid day prevent all writes', async () => {
  const backend = fixture();
  await assert.rejects(publishItinerary({
    event, ...backend, openWriter: async () => { throw new Error('권한 없음'); }
  }), /권한 없음/);
  await assert.rejects(publishItinerary({
    event: {...event, dayIndex: 1}, ...backend, openWriter: assert.fail
  }), /일정 영역/);
  assert.equal(backend.writes.length, 0);
  assert.throws(() => createTripApi(settings).save({}, 8, 'note'), /편집자 세션/);
});

test('keeps the AI prefix and time while shortening the note by Unicode code point', () => {
  const note = itineraryNote({...event, title: '✈️'.repeat(120) + '\n목적지'});
  assert.match(note, /^AI · 1월 24일 18:00 .+… 추가$/u);
  assert.equal(Array.from(note).length, 120);
  assert.equal(itineraryNote({...event, title: '저녁\n식사'}), 'AI · 1월 24일 18:00 저녁 식사 추가');
});
