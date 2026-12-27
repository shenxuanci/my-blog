import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import render from '../source/admin/changelog-view.js';

test('timeline has descending year anchors and plain text', () => {
  const entries = [{ type: '新增', text: '<img src=x>' }];
  const doc = JSDOM.fragment(render({ '2025-01-01': entries, '2026-02-01': entries }));
  assert.deepEqual([...doc.querySelectorAll('nav a')].map(a => a.hash), ['#year-2026', '#year-2025']);
  assert.equal(doc.querySelector('#year-2026 time').dateTime, '2026-02-01');
  assert.equal(doc.querySelector('img'), null);
});

test('invalid dates, non-string types and multiline values cannot reach the timeline', () => {
  const entry = { type: '新增', text: 'test' };
  assert.throws(() => render({ '2026-02-29': [entry] }));
  assert.throws(() => render({ '2026-01-01': [{ ...entry, type: ['新增'] }] }));
  assert.throws(() => render({ '2026-01-01': [{ ...entry, text: 'a\nb' }] }));
});

async function openEditor(t, api) {
  const source = file => readFile(new URL('../source/admin/' + file, import.meta.url), 'utf8');
  const { window } = new JSDOM(await source('index.html'), { url: 'https://example.org/admin/', runScripts: 'outside-only' });
  t.after(() => window.close());
  window.eval(await source('changelog-view.js'));
  window.eval(await source('changelog.js'));
  window.confirm = () => true;
  const el = id => window.document.getElementById('log' + id);
  const editor = window.createChangelogEditor(api);
  await editor.load();
  return { window, el, editor };
}

test('draft survives conflicts, requires new preview and clears after successful publish', async t => {
  let stale = true;
  const { window, el, editor } = await openEditor(t, async (_, options) => {
    if (options.method && stale) throw Object.assign(new Error(), { status: 409 });
    if (options.method) {
      const { date, entries } = JSON.parse(options.body);
      return { days: { [date]: entries }, sha: 'published' };
    }
    return { days: {}, sha: stale ? 'old' : 'new' };
  });
  const fill = text => {
    const input = el('Rows').querySelector('input');
    input.value = text;
    input.dispatchEvent(new window.Event('input'));
  };
  fill('first');
  el('Review').click();
  assert.equal(el('Publish').disabled, false);
  fill('<img>');
  assert.equal(el('Publish').disabled, true);
  el('Review').click();
  assert.equal(el('Preview').querySelector('img'), null);
  assert.match(el('Preview').textContent, /<img>/);
  el('Add').click();
  fill('first');
  el('Rows').querySelectorAll('input')[1].value = 'second';
  el('Rows').querySelectorAll('input')[1].dispatchEvent(new window.Event('input'));
  el('Rows').querySelectorAll('button')[1].click();
  el('Review').click();
  await el('Publish').onclick();
  assert.match(el('Message').textContent, /刷新/);
  assert.equal(window.localStorage.length, 1);
  stale = false;
  await editor.load();
  assert.equal(el('Rows').querySelector('input').value, 'second');
  el('Review').click();
  await el('Publish').onclick();
  assert.equal(window.localStorage.length, 0);
});

test('publishing cannot delete a newer draft from a second tab', async t => {
  const pending = Promise.withResolvers();
  const { window, el } = await openEditor(t, async (_, options) =>
    options.method ? pending.promise : { days: {}, sha: 'initial' });
  const input = el('Rows').querySelector('input');
  input.value = 'one';
  input.dispatchEvent(new window.Event('input'));
  el('Review').click();
  const publishing = el('Publish').onclick();
  const key = window.localStorage.key(0);
  const other = JSON.stringify({ rows: [{ type: '新增', text: 'two' }], base: [] });
  window.localStorage.setItem(key, other);
  pending.resolve({ days: { [el('Date').value]: [{ type: '新增', text: 'one' }] }, sha: 'changed' });
  await publishing;
  assert.equal(window.localStorage.getItem(key), other);
  assert.match(el('Message').textContent, /草稿未清除/);
});

test('stale tab does not overwrite another draft and failed reload locks stale actions', async t => {
  let fail = false;
  const { window, el, editor } = await openEditor(t, async () => {
    if (fail) throw new Error('offline');
    return { days: {}, sha: 'initial' };
  });
  const key = 'aoiblog:changelog:' + el('Date').value;
  window.localStorage.setItem(key, 'newer');
  const input = el('Rows').querySelector('input');
  input.value = 'mine';
  input.dispatchEvent(new window.Event('input'));
  assert.equal(window.localStorage.getItem(key), 'newer');
  assert.match(el('Message').textContent, /其他标签页/);
  fail = true;
  await editor.load();
  assert.ok(el('Controls').disabled);
  assert.equal(input.value, 'mine');
});

test('logout clears preview and ignores pending responses from previous session', async t => {
  const pending = Promise.withResolvers();
  let initial = true;
  const { editor, el } = await openEditor(t, async () =>
    initial ? { days: {}, sha: 'first' } : pending.promise);
  initial = false;
  const request = editor.load();
  editor.lock();
  pending.resolve({ days: {}, sha: 'second' });
  await request;
  assert.equal(el('Controls').disabled, true);
  assert.equal(el('Rows').children.length, 0);
  assert.equal(el('History').children.length, 0);
  assert.equal(el('Preview').children.length, 0);
});

test('a stale unauthorized response cannot close a newer admin session', async t => {
  const source = file => readFile(new URL('../source/admin/' + file, import.meta.url), 'utf8');
  const { window } = new JSDOM(await source('index.html'), { url: 'https://example.org/admin/', runScripts: 'outside-only' });
  t.after(() => window.close());
  window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,';
  const pending = Promise.withResolvers();
  const el = id => window.document.getElementById(id);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let requests = 0;
  window.fetch = async url => {
    if (url === '/api/adminSession') return { ok: false };
    assert.equal(url, '/api/adminChangelog');
    if (++requests === 1) return pending.promise;
    if (requests === 2) return Response.json({ success: true, data: { days: {}, sha: 'current' } });
    return Response.json({ success: false }, { status: 401 });
  };
  for (const script of window.document.scripts) {
    // Hexo generates this script from published posts. This fixture has none.
    if (script.getAttribute('src') === '/js/post-links.js') {
      window.AoiPostLinks = { legacy: {}, aliases: {} };
      continue;
    }
    window.eval(script.src ? await source(script.src.split('/').pop()) : script.textContent);
  }
  await tick();
  window.showAdmin();
  el('changelogViewBtn').click();
  window.showLogin();
  window.showAdmin();
  el('changelogViewBtn').click();
  await tick();
  assert.equal(el('logControls').disabled, false);
  pending.resolve(Response.json({ success: false }, { status: 401 }));
  await tick();
  assert.equal(el('adminView').classList.contains('hidden'), false);
  el('refreshBtn').click();
  await tick();
  assert.equal(el('adminView').classList.contains('hidden'), true);
});

test('an unconfirmed write keeps the draft instead of reporting success', async t => {
  const { window, el } = await openEditor(t, async (_, options) => ({
    days: {}, sha: options.method ? 'unexpected' : 'before'
  }));
  const input = el('Rows').querySelector('input');
  input.value = 'pending';
  input.dispatchEvent(new window.Event('input'));
  el('Review').click();
  await el('Publish').onclick();
  assert.equal(window.localStorage.length, 1);
  assert.equal(el('Rows').querySelector('input').value, 'pending');
  assert.ok(el('Publish').disabled);
});

test('declining an outdated draft keeps removed items out of the preview and publish payload', async t => {
  const visible = { type: '修复', text: '目录滚动' };
  const removed = { type: '优化', text: '后台编辑器' };
  const writes = [];
  const days = {};
  const { editor, window, el } = await openEditor(t, async (_, options) => {
    if (options.method) writes.push(JSON.parse(options.body));
    return { days, sha: 'current' };
  });
  const date = el('Date').value;
  const key = 'aoiblog:changelog:' + date;
  const warnings = [];
  window.confirm = question => { warnings.push(question); return false; };
  for (const current of [[], [visible]]) {
    if (current.length) days[date] = current;
    const previous = [...current, removed];
    const draft = JSON.stringify({ base: previous, rows: previous });
    window.localStorage.setItem(key, draft);
    await editor.load();
    assert.match(warnings.pop(), /远端日志已变化/);
    el('Review').click();
    assert.doesNotMatch(el('Preview').textContent, /后台编辑器/);
    assert.equal(el('Publish').disabled, !current.length);
    if (current.length) await el('Publish').onclick();
    assert.equal(window.localStorage.getItem(key), draft);
  }
  assert.deepEqual(writes, [{ date, sha: 'current', entries: [visible] }]);
});

test('declining draft replacement once allows typing without repeated prompts', async t => {
  const { editor, window, el } = await openEditor(t, async () => ({ days: {}, sha: 'current' }));
  const key = 'aoiblog:changelog:' + el('Date').value;
  const original = JSON.stringify({ rows: [{ type: '新增', text: 'original' }], base: [] });
  window.localStorage.setItem(key, original);
  let prompts = 0;
  window.confirm = () => { prompts++; return false; };
  await editor.load();
  const input = el('Rows').querySelector('input');
  for (const text of ['a', 'ab', 'abc']) {
    input.value = text;
    input.dispatchEvent(new window.Event('input'));
  }
  assert.equal(prompts, 2);
  assert.equal(window.localStorage.getItem(key), original);
});
