import { inspectItinerary, prepareItinerary } from './trip-add-document.mjs';

function displayDate(date) {
  const [, month, day] = date.split('-').map(Number);
  return month + '월 ' + day + '일';
}

function clip(value, size) {
  const characters = Array.from(value);
  return characters.length > size ? characters.slice(0, size - 1).join('').trimEnd() + '…' : value;
}

export function itineraryNote(event) {
  const noteText = text => text.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  const prefix = 'AI · ' + displayDate(event.date) + ' ' + clip(noteText(event.time), 42) + ' ';
  const suffix = ' 추가';
  return prefix + clip(noteText(event.title), 120 - Array.from(prefix + suffix).length) + suffix;
}

function review() {
  return new Error('같은 요청 ID의 일정 위치나 내용이 다릅니다. 웹 편집기에서 확인해 주세요.');
}

function savedMetadata(saved, previousRevision) {
  return Number.isSafeInteger(saved?.version_id) && saved.version_id > 0 &&
    saved.revision === previousRevision + 1 && Number.isFinite(Date.parse(saved.updated_at));
}

async function verifySaved(saved, note, event, readPublished, writer) {
  const [document, version] = await Promise.allSettled([
    Promise.resolve().then(readPublished), Promise.resolve().then(() => writer.readVersion(saved.version_id))
  ]);
  let current = 'unknown';
  const currentRevision = document.value?.revision;
  if (currentRevision >= saved.revision) {
    try { current = inspectItinerary(document.value.content, event).state; } catch { /* Report an unverified current row. */ }
  }
  let versionVerified = false;
  if (version.value?.id === saved.version_id && version.value.note === note) {
    try { versionVerified = inspectItinerary(version.value.content, event).state === 'exact'; }
    catch { /* A saved snapshot with an unexpected shape is unverified. */ }
  }
  const verified = versionVerified && (current === 'exact' || (current !== 'unknown' && currentRevision > saved.revision));
  return {
    status: verified ? 'saved' : 'unverified', versionId: saved.version_id, versionVerified,
    savedRevision: saved.revision, updatedAt: saved.updated_at, current, currentRevision
  };
}

export async function publishItinerary({ event, readPublished, openWriter }) {
  const document = await readPublished();
  const prepared = prepareItinerary(document.content, event);
  if (prepared.state === 'mismatch') throw review();
  if (prepared.state === 'exact') return { status: 'unverified', current: 'exact', currentRevision: document.revision };
  const writer = await openWriter();
  const note = itineraryNote(event);
  const saved = await writer.save(prepared.content, document.revision, note);
  if (!savedMetadata(saved, document.revision)) {
    return { status: 'unverified', current: 'unknown' };
  }
  return verifySaved(saved, note, event, readPublished, writer);
}

export function printItineraryResult(event, result) {
  const summary = displayDate(event.date) + ' ' + event.time + ' ' + event.title + ' 추가';
  const version = result.versionId ? ' · 버전 #' + result.versionId : '';
  const status = result.status === 'unverified' ? '저장 결과 미확인' : summary;
  console.log(status + version);
  if (result.current === 'missing') console.log('현재 공유본에서 일정을 찾을 수 없습니다.');
  if (result.current === 'mismatch') console.log('현재 공유본에서 일정 내용이나 위치가 변경됐습니다.');
  if (result.current === 'unknown') console.log('현재 공유본의 일정을 확인할 수 없습니다.');
  console.log([
    '요청 ID ' + event.requestId,
    result.savedRevision && '저장 revision ' + result.savedRevision,
    result.currentRevision && '현재 revision ' + result.currentRevision,
    result.updatedAt && '서버 저장 시각 ' + result.updatedAt
  ].filter(Boolean).join(' · '));
  if (result.status === 'unverified') process.exitCode = 2;
}
