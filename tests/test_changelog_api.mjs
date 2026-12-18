import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/adminChangelog.js';

test('changelog restricts writes to one date, validates input and checks the file SHA', async t => {
  const old = { ...process.env };
  t.after(() => { process.env = old; });
  Object.assign(process.env, {
    ADMIN_TOKEN: 'demo', GITHUB_TOKEN: 'mock', GITHUB_OWNER: 'owner', GITHUB_REPO: 'repo', GITHUB_BRANCH: 'main'
  });
  const date = '2026-02-28';
  const entries = [{ type: '新增', text: '<b>example</b>' }];
  const original = { '2025-12-31': entries };
  let days = original;
  let sha = 'first';
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /contents\/source\/_data\/changelog\.json/);
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      assert.equal(body.sha, sha);
      days = JSON.parse(Buffer.from(body.content, 'base64').toString());
      sha = 'version' + ++writes;
      return Response.json({ content: { sha } });
    }
    const bytes = Buffer.from(JSON.stringify(days));
    return Response.json({ content: bytes.toString('base64'), encoding: 'base64', sha, size: bytes.length });
  });
  async function call(method, body, headers = { authorization: 'Bearer demo' }) {
    const res = {
      setHeader() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; }
    };
    await handler({ method, headers, body }, res);
    return res;
  }
  assert.equal((await call('GET', null, {})).code, 401);
  assert.equal((await call('POST', {}, { 'sec-fetch-site': 'cross-site' })).code, 403);
  assert.deepEqual((await call('GET')).data.data, { days, sha });
  for (const invalid of [{ date: '2026-02-29' }, { date: '0000-01-01' },
    { entries: [{ type: '新增', text: 'first\nsecond' }] }, { entries: [] },
    { entries: [{ type: '新增', text: ' ' }] }, { entries: [{ type: '其他', text: 'abc' }] }]) {
    assert.equal((await call('POST', { date, entries, sha, ...invalid })).code, 400);
  }
  assert.equal((await call('POST', { date, entries, sha: 'old' })).code, 409);
  assert.equal(writes, 0);
  assert.equal((await call('POST', { date, entries, sha, filePath: 'ignored' })).code, 200);
  assert.deepEqual(days, { ...original, [date]: entries });
  assert.equal((await call('DELETE', { date, sha: 'first' })).code, 409);
  assert.equal((await call('DELETE', { date, sha })).code, 200);
  assert.deepEqual(days, original);
  days = { 'bad-date': entries };
  assert.equal((await call('GET')).code, 502);
  assert.equal((await call('POST', { date, entries, sha })).code, 502);
  assert.equal(writes, 2);
});
