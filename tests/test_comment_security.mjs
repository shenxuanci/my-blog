import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import middleware from '../middleware.js';
import policy from '../tools/twikoo-policy.cjs';
import client from '../tools/twikoo-client.js';

test('only public GET and HEAD on the production alias redirect', () => {
  for (const alias of ['https://my-blog-sable-omega.vercel.app', 'https://www.aoiblog.top']) {
    for (const method of ['GET', 'HEAD']) {
      const res = middleware(new Request(alias + '/guestbook/?a=1', { method }));
      assert.equal(res.status, 307);
      assert.equal(res.headers.get('location'), 'https://aoiblog.top/guestbook/?a=1');
    }
    for (const url of [alias + '/api/adminSession', alias + '/admin/', alias + '/js/a.js',
      'https://aoiblog.top/', 'https://preview.vercel.app/']) {
      assert.equal(middleware(new Request(url)).headers.get('location'), null);
    }
    assert.equal(middleware(new Request(alias, { method: 'POST' })).headers.get('location'), null);
  }
});

test('profile review follows the editable word list, including removal', () => {
  assert.equal(policy.reviewLink('https://www.HOST.mw/cn/', 'existing, host.mw'), true);
  assert.equal(policy.reviewLink('https://host.mw', 'existing,'), false);
  assert.equal(policy.reviewLink('https://github.com/', 'host.mw'), false);
  assert.equal(policy.reviewLink('https://host.mw', ''), false);
});

test('Siteverify fails closed and only successful verifications consume shared slots', async t => {
  const config = { CAPTCHA_PROVIDER: 'Turnstile', TURNSTILE_SITE_KEY: 'public', TURNSTILE_SECRET_KEY: 'test' };
  const slots = new Map();
  const db = { collection: name => {
    assert.equal(name, 'comment_rate');
    return { async updateOne(filter, change, options) {
      assert.equal(options.upsert, true);
      assert.equal(filter._id.includes('203.0.113'), false);
      const now = filter.expiresAt.$lte;
      if (slots.get(filter._id) > now) throw Object.assign(new Error(), { code: 11000 });
      assert.equal(change.$set.expiresAt - now, 60000);
      slots.set(filter._id, change.$set.expiresAt);
      return { acknowledged: true, upsertedCount: 1 };
    } };
  } };
  const used = new Set();
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const token = body.get('response');
    if (token === 'timeout') throw new Error('network error');
    const success = !used.has(token) && !['expired', 'invalid'].includes(token);
    used.add(token);
    return { ok: true, json: async () => ({ success, hostname: token === 'wrong' ? 'other.test' : 'aoiblog.top' }) };
  });
  const send = (token, origin = 'https://aoiblog.top', ip = '203.0.113.1') =>
    policy.verifySubmission({ headers: { origin, 'x-vercel-forwarded-for': ip } }, token, config, db);
  for (const token of [null, '', 'expired', 'invalid', 'wrong', 'timeout']) await assert.rejects(send(token), /验证/);
  await assert.rejects(send('preview', 'https://preview.vercel.app'), /验证/);
  assert.equal(slots.size, 0);
  await send('one');
  await assert.rejects(send('one'), /验证/);
  await Promise.all([send('two'), send('three')]);
  await assert.rejects(send('four'), /频率/);
  await send('other', undefined, '203.0.113.2');
  for (const key of slots.keys()) slots.set(key, new Date(0));
  await send('later');
});

test('comment refresh retries failed configuration and leaves the form draft intact', async () => {
  let offline = true;
  const widget = {
    comment: 'draft',
    async initConfig() { if (offline) throw new Error('offline'); },
    async initComments() { this.comments = ['reply']; }
  };
  await client.refreshComments.call(widget);
  assert.equal(widget.loading, false);
  assert.match(widget.errorMessage, /刷新/);
  assert.deepEqual(widget.comments, []);
  offline = false;
  await client.refreshComments.call(widget);
  assert.equal(widget.errorMessage, '');
  assert.deepEqual(widget.comments, ['reply']);
  assert.equal(widget.comment, 'draft');
});

test('pinned client propagates load failure, permits retry and rejects previews', async () => {
  const source = readFileSync(createRequire(import.meta.url).resolve('twikoo'), 'utf8');
  const bundle = client.buildClient(source);
  new vm.Script(bundle);
  assert.doesNotMatch(bundle, /t\("tk-admin",|show-admin-entry/);
  assert.match(bundle, /click:e.refresh/);
  assert.ok(bundle.includes(client.refreshComments.toString()));
  assert.ok(!bundle.includes('this.initConfig(),this.initComments()'));
  const context = { location: { origin: 'https://aoiblog.top' }, window: {}, setTimeout, clearTimeout,
    document: { createElement: () => ({ remove() {} }), head: { appendChild: script => script.onerror() } } };
  const verify = vm.runInNewContext('(' + client.createVerifier.toString() + ')()', context);
  const form = { comment: 'draft', captchaProvider: 'Turnstile', config: { TURNSTILE_SITE_KEY: 'public' }, $refs: {} };
  await assert.rejects(verify.call(form), /加载失败/);
  assert.equal(form.comment, 'draft');
  context.window.turnstile = { render: (_, opts) => { opts.callback('ok'); return 1; }, remove() {} };
  assert.equal(await verify.call(form), 'ok');
  context.location.origin = 'https://preview.vercel.app';
  await assert.rejects(verify.call(form), /不可用/);
});

test('public CSP allows local scripts and Turnstile and blocks event attributes', () => {
  const rules = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url))).headers;
  const publicRule = rules.find(rule => rule.source.startsWith('/((?!admin'));
  const policy = publicRule.headers.find(header => header.key === 'Content-Security-Policy').value;
  const directives = policy.split(';').map(value => value.trim());
  assert.ok(directives.includes("script-src-elem 'self' 'unsafe-inline' https://challenges.cloudflare.com"));
  assert.ok(directives.includes("script-src-attr 'none'"));
});
