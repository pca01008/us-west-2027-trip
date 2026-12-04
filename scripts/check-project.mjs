import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const read = file => readFile(path.join(root, file), 'utf8');

const [html, configSource, templateSource, sql, swSource] = await Promise.all([
  read('index.html'),
  read('trip-config.js'),
  read('trip-config.template.js'),
  read('supabase_setup.sql'),
  read('sw.js')
]);

function isValidHttpsUrl(value) {
  const text = String(value ?? '');
  try {
    const parsed = new URL(text);
    return /^https:\/\//i.test(text) && !/\s/.test(text) && parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function loadConfig(source, filename) {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(source, context, { filename });
  assert.ok(context.window.TRIP_CONFIG, `${filename}: TRIP_CONFIG가 없습니다.`);
  return context.window.TRIP_CONFIG;
}

const config = loadConfig(configSource, 'trip-config.js');
const template = loadConfig(templateSource, 'trip-config.template.js');
const currencySource = await read('src/app/currency.js');
for (const settings of [config, template]) {
  vm.runInNewContext(currencySource, { CONFIG: settings }, { filename: 'src/app/currency.js' });
}

const appMatch = html.match(/<script id="tripAppV4">([\s\S]*?)<\/script>/);
assert.ok(appMatch, 'index.html: tripAppV4 스크립트를 찾지 못했습니다.');
new Function(appMatch[1]);

assert.match(config.tripId, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
assert.equal(new Set(config.days.map(day => day.date)).size, config.days.length, '여행 날짜가 중복됩니다.');
assert.ok(config.days.length > 0, '여행 날짜가 없습니다.');
assert.ok(Date.parse(config.tripStart) < Date.parse(config.tripEnd), '여행 시작·종료 시간이 올바르지 않습니다.');
assert.ok([6,7].includes(config.schemaVersion), 'Unsupported trip schema.');
assert.equal(template.schemaVersion, 7, 'New trips must use currency-aware schema 7.');

const ids = new Set();
for (const item of config.prep.items) {
  assert.ok(item.id && !ids.has(`check:${item.id}`), `체크리스트 ID가 없거나 중복됩니다: ${item.id}`);
  ids.add(`check:${item.id}`);
}
for (const item of config.ledger.categories) {
  assert.ok(item.id && !ids.has(`category:${item.id}`), `카테고리 ID가 없거나 중복됩니다: ${item.id}`);
  ids.add(`category:${item.id}`);
}
assert.ok(config.ledger.categories.some(item => item.id === 'misc'), 'misc 카테고리가 필요합니다.');
assert.ok(config.ledger.categories.some(item => item.id === 'deleted'), 'deleted 카테고리가 필요합니다.');
assert.equal(config.ledger.categories.find(item => item.id === 'misc')?.system, true, 'misc 카테고리는 system이어야 합니다.');
assert.equal(config.ledger.categories.find(item => item.id === 'deleted')?.system, true, 'deleted 카테고리는 system이어야 합니다.');
assert.ok(Number.isFinite(Number(config.ledger.defaultBudgetKrw)) && Number(config.ledger.defaultBudgetKrw) >= 0, '기본 예산은 0 이상이어야 합니다.');

const localPhotoAssets = new Set();
for (let dayIndex = 0; dayIndex < config.days.length; dayIndex += 1) {
  const day = config.days[dayIndex];
  assert.match(day.date, /^\d{4}-\d{2}-\d{2}$/);
  if (dayIndex > 0) {
    const before = Date.parse(`${config.days[dayIndex - 1].date}T00:00:00Z`);
    const current = Date.parse(`${day.date}T00:00:00Z`);
    assert.equal(current - before, 86_400_000, `여행 날짜가 연속적이지 않습니다: ${day.date}`);
  }
  for (const event of day.events || []) {
    assert.ok(event.title, `${day.date}: 일정 제목이 없습니다.`);
    assert.ok(!Object.hasOwn(event, 'extraHtml'), `${day.date}: extraHtml 대신 구조화된 reference 또는 tourCosts를 사용하세요.`);
    if (event.map) assert.ok(isValidHttpsUrl(event.map.url), `${day.date}: 지도 링크는 올바른 HTTPS 주소여야 합니다.`);
    if (event.reference) {
      assert.ok(event.reference.label, `${day.date}: 참고 링크 이름이 없습니다.`);
      assert.ok(isValidHttpsUrl(event.reference.url), `${day.date}: 참고 링크는 올바른 HTTPS 주소여야 합니다.`);
    }
    if (event.tourCosts) {
      assert.ok(Array.isArray(event.tourCosts.items) && event.tourCosts.items.length, `${day.date}: 현장 비용 항목이 없습니다.`);
      event.tourCosts.items.forEach(item => {
        assert.ok(item.label && item.amount, `${day.date}: 현장 비용에는 label과 amount가 필요합니다.`);
      });
    }
    for (const photo of event.photos || []) {
      for (const source of [photo.src, photo.fullUrl].filter(Boolean)) {
        if (/^(?:https?:|data:)/.test(source)) continue;
        const normalized = path.posix.normalize(source.replace(/^\.\//, ''));
        assert.ok(!normalized.startsWith('..'), `${day.date}: 잘못된 로컬 사진 경로입니다: ${source}`);
        await access(path.join(root, normalized), constants.R_OK);
        if (normalized.startsWith('assets/')) localPhotoAssets.add(normalized);
      }
    }
  }
}

const shellMatch = swSource.match(/const\s+SHELL_PATHS\s*=\s*(\[[\s\S]*?\]);/);
assert.ok(shellMatch, 'sw.js: SHELL_PATHS 배열을 찾지 못했습니다.');
const shellPaths = vm.runInNewContext(`(${shellMatch[1]})`, {}, { filename: 'sw.js' });
assert.ok(Array.isArray(shellPaths) && shellPaths.length > 0, 'sw.js: SHELL_PATHS가 비어 있습니다.');
const precached = new Set();
for (const entry of shellPaths) {
  assert.equal(typeof entry, 'string', 'sw.js: SHELL_PATHS 항목은 문자열이어야 합니다.');
  const normalized = path.posix.normalize(entry.replace(/^\.\//, ''));
  assert.ok(!normalized.startsWith('..') && !path.posix.isAbsolute(normalized), `sw.js: 잘못된 로컬 경로입니다: ${entry}`);
  await access(path.join(root, normalized), constants.R_OK);
  precached.add(normalized);
}
for (const asset of localPhotoAssets) {
  assert.ok(precached.has(asset), `sw.js: trip-config.js 사진 자산이 SHELL_PATHS에 없습니다: ./${asset}`);
}

assert.match(sql, /save_trip_document/i, '저장 RPC가 없습니다.');
assert.match(html, /@supabase\/supabase-js@2\.112\.4/, 'Supabase SDK 버전이 고정되지 않았습니다.');
assert.match(html, /integrity="sha384-[^"]+"/, 'Supabase SDK 무결성 해시가 없습니다.');
assert.ok(!/<<<<<<<|=======|>>>>>>>/.test([html, configSource, templateSource, sql].join('\n')), '충돌 표식이 남아 있습니다.');

console.log(`검사 통과: ${config.days.length}일, ${config.days.reduce((sum, day) => sum + (day.events || []).length, 0)}개 일정, ${config.prep.items.length}개 체크 항목`);
