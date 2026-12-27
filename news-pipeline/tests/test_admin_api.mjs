import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const frontMatterCases = JSON.parse(await readFile(
  new URL("../../tests/fixtures/markdown-front-matter-cases.json", import.meta.url),
  "utf8",
));
const github = require("../../api/_github.js");
const loginGuard = require("../../api/_loginGuard.js");
const adminArticles = require("../../api/adminArticles.js");
const adminSession = require("../../api/adminSession.js");
const adminSettings = require("../../api/adminSettings.js");
const adminUpload = require("../../api/adminUpload.js");
const newsState = require("../archive/newsState.js");

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data)
  };
}

function githubFileResponse(content, sha) {
  const bytes = Buffer.from(content, "utf8");
  return jsonResponse({
    encoding: "base64", content: bytes.toString("base64"), size: bytes.length, sha,
  });
}

function mockResponse() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; }
  };
}

function withRepoEnv(fn) {
  const before = { ...process.env };
  Object.assign(process.env, {
    ADMIN_TOKEN: "admin-secret",
    GITHUB_TOKEN: "github-secret",
    GITHUB_OWNER: "owner",
    GITHUB_REPO: "repo",
    GITHUB_BRANCH: "main"
  });
  return Promise.resolve(fn()).finally(() => {
    process.env = before;
  });
}

test("admin session is signed, expires, and never contains the admin token", () => {
  const now = Date.UTC(2026, 6, 17, 0, 0, 0);
  const value = github.createAdminSession("admin-secret", now);
  assert.doesNotMatch(value, /admin-secret/);
  assert.equal(github.verifyAdminSession(value, "admin-secret", now + 60_000), true);
  assert.equal(github.verifyAdminSession(value, "admin-secret", now + 9 * 60 * 60_000), false);
});

test("session scope is signed, so a personal cookie cannot reach admin writes", async () => {
  await withRepoEnv(() => {
    const now = Date.now();
    const personal = github.createAdminSession("admin-secret", now, "personal");
    const admin = github.createAdminSession("admin-secret", now, "admin");
    const withCookie = (value) => ({ headers: { cookie: `aoiblog_admin_session=${value}` } });

    // 两种 scope 都算「已登录的个人会话」，日报状态接口都放行。
    assert.doesNotThrow(() => github.requireAdminSession(withCookie(personal), now));
    assert.doesNotThrow(() => github.requireAdminSession(withCookie(admin), now));

    // 写接口只认 admin scope。
    assert.throws(
      () => github.requireAdminScope(withCookie(personal), now),
      (error) => error.status === 401,
    );
    assert.doesNotThrow(() => github.requireAdminScope(withCookie(admin), now));
    assert.doesNotThrow(() => github.requireAdminWrite(withCookie(admin), now));
    assert.throws(
      () => github.requireAdminWrite(withCookie(personal), now),
      (error) => error.status === 401,
    );

    // scope 参与签名：把 personal 改写成 admin 必然签名失配。
    const forged = admin.replace(/\.admin\./, ".personal.");
    assert.equal(github.verifyAdminSession(forged, "admin-secret", now), false);
    // 升级前的两段格式（expires.signature）一律作废，不得沉默地当成 admin。
    const legacy = `${now + 60_000}.whatever`;
    assert.equal(github.verifyAdminSession(legacy, "admin-secret", now), false);
  });
});

test("bearer admin auth is rate limited exactly like the cookie login", async () => {
  await withRepoEnv(async () => {
    loginGuard.resetLoginAttempts();
    try {
      const request = () => ({
        method: "GET",
        headers: {
          "x-vercel-forwarded-for": "203.0.113.77",
          authorization: "Bearer wrong-secret",
        },
        query: {},
      });
      for (let attempt = 0; attempt < loginGuard.MAX_FAILED_ATTEMPTS; attempt += 1) {
        const res = mockResponse();
        await adminArticles(request(), res);
        assert.equal(res.statusCode, 401);
      }
      const blocked = mockResponse();
      await adminArticles(request(), blocked);
      assert.equal(blocked.statusCode, 429);
      assert.ok(Number(blocked.headers["retry-after"]) > 0);

      // 换成 cookie 登录也应当被同一份计数拦住——两条路共用一个锁。
      const shared = mockResponse();
      await adminSession({
        method: "POST",
        headers: { "x-vercel-forwarded-for": "203.0.113.77" },
        body: { token: "admin-secret" },
      }, shared);
      assert.equal(shared.statusCode, 429);
    } finally {
      loginGuard.resetLoginAttempts();
    }
  });
});

test("missing credentials never burn the lockout budget", async () => {
  await withRepoEnv(async () => {
    loginGuard.resetLoginAttempts();
    try {
      const req = { method: "GET", headers: { "x-vercel-forwarded-for": "203.0.113.78" }, query: {} };
      for (let attempt = 0; attempt < loginGuard.MAX_FAILED_ATTEMPTS + 3; attempt += 1) {
        const res = mockResponse();
        await adminArticles(req, res);
        assert.equal(res.statusCode, 401);
      }
      assert.equal(loginGuard.retryAfterSeconds(req), 0);
    } finally {
      loginGuard.resetLoginAttempts();
    }
  });
});

test("JSON body reader rejects malformed and oversized pre-parsed bodies", async () => {
  await assert.rejects(
    github.readJsonBody({ body: '{"broken"' }),
    (error) => error.status === 400 && error.message === "Invalid JSON body",
  );
  await assert.rejects(
    github.readJsonBody({ body: { value: "x".repeat(32) } }, 16),
    (error) => error.status === 413 && error.message === "JSON body too large",
  );
  const streamed = {
    async *[Symbol.asyncIterator]() {
      yield Buffer.from('{"value":"');
      yield Buffer.from("x".repeat(32));
    },
  };
  await assert.rejects(
    github.readJsonBody(streamed, 16),
    (error) => error.status === 413 && error.message === "JSON body too large",
  );
});

test("GitHub file reader rejects unavailable or malformed content but accepts an empty file", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    try {
      for (const data of [
        { sha: "large-sha", size: 1_048_577, encoding: "none", content: "" },
        { sha: "missing-sha", size: 12, encoding: "base64" },
        { sha: "bad-sha", size: 3, encoding: "base64", content: "%%%" },
        { sha: "short-sha", size: 5, encoding: "base64", content: Buffer.from("abc").toString("base64") },
        { sha: "utf8-sha", size: 1, encoding: "base64", content: "/w==" },
      ]) {
        globalThis.fetch = async () => jsonResponse(data);
        await assert.rejects(github.readTextFile("source/_posts/post.md"),
          (error) => error.status === (data.encoding === "none" ? 413 : 502));
      }
      globalThis.fetch = async () => jsonResponse({ sha: "empty-sha", size: 0, encoding: "base64", content: "" });
      assert.deepEqual(await github.readTextFile("source/_posts/empty.md"), { content: "", sha: "empty-sha" });
      globalThis.fetch = async () => githubFileResponse("\uFEFF---\nBody", "bom-sha");
      assert.equal((await github.readTextFile("source/_posts/bom.md")).content, "\uFEFF---\nBody");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("GitHub directory reader rejects malformed responses instead of showing an empty article list", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    try {
      for (const data of [null, {}, { message: "upstream failure" }]) {
        globalThis.fetch = async () => jsonResponse(data);
        await assert.rejects(
          github.listDirectory("source/_posts"),
          (error) => error.status === 502,
        );
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("malformed personal-session cookies are rejected as unauthorized", async () => {
  await withRepoEnv(async () => {
    const req = {
      method: "GET",
      headers: { cookie: "aoiblog_admin_session=%E0%A4%A" },
      query: { type: "misses" },
    };
    const res = mockResponse();
    await newsState(req, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, "Unauthorized");
  });
});

test("admin session rate limits repeated failed logins from one client", async () => {
  await withRepoEnv(async () => {
    adminSession._test.resetLoginAttempts();
    const request = () => ({
      method: "POST",
      headers: { "x-vercel-forwarded-for": "203.0.113.10" },
      body: { token: "wrong-secret" },
    });
    try {
      for (let attempt = 0; attempt < adminSession._test.MAX_FAILED_ATTEMPTS; attempt += 1) {
        const res = mockResponse();
        await adminSession(request(), res);
        assert.equal(res.statusCode, 401);
      }
      const blocked = mockResponse();
      await adminSession(request(), blocked);
      assert.equal(blocked.statusCode, 429);
      assert.match(blocked.body.error, /too many login attempts/i);
      assert.ok(Number(blocked.headers["retry-after"]) > 0);
    } finally {
      adminSession._test.resetLoginAttempts();
    }
  });
});

test("checking a full login-guard map does not evict an already blocked client", () => {
  loginGuard.resetLoginAttempts();
  const blocked = { headers: { "x-vercel-forwarded-for": "203.0.113.1" } };
  try {
    for (let attempt = 0; attempt < loginGuard.MAX_FAILED_ATTEMPTS; attempt += 1) {
      loginGuard.recordFailedLogin(blocked, 1_000);
    }
    for (let index = 2; index <= loginGuard.MAX_TRACKED_CLIENTS; index += 1) {
      loginGuard.recordFailedLogin({
        headers: { "x-vercel-forwarded-for": `198.51.${Math.floor(index / 256)}.${index % 256}` },
      }, 1_000);
    }
    assert.ok(loginGuard.retryAfterSeconds(blocked, 2_000) > 0);
  } finally {
    loginGuard.resetLoginAttempts();
  }
});

test("misses state requires an authenticated personal session", async () => {
  await withRepoEnv(async () => {
    const req = { method: "GET", headers: {}, query: { type: "misses" } };
    const res = mockResponse();
    await newsState(req, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.success, false);
  });
});

test("personal state rejects an invalid stored shape without overwriting it", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let writes = 0;
    globalThis.fetch = async (url, options = {}) => {
      if ((options.method || "GET") === "PUT") {
        writes += 1;
        return jsonResponse({ content: { sha: "next-sha" } });
      }
      return githubFileResponse('{"version":1,"items":"corrupted"}\n', "state-sha");
    };
    try {
      const session = github.createAdminSession("admin-secret", Date.now());
      const res = mockResponse();
      await newsState({
        method: "GET", headers: { cookie: `aoiblog_admin_session=${session}` }, query: { type: "favorites" },
      }, res);
      assert.equal(res.statusCode, 500);
      assert.match(res.body.error, /corrupted/i);
      assert.equal(writes, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("archive reads historical entries but cannot write even with an admin session", async (t) => {
  await withRepoEnv(async () => {
    const stored = { version: 1, entries: [{ id: "historical" }] };
    const calls = t.mock.method(globalThis, "fetch", async () => githubFileResponse(JSON.stringify(stored), "sha"));
    const headers = { cookie: "aoiblog_admin_session=" + github.createAdminSession("admin-secret", Date.now()) };
    for (const type of Object.keys(newsState._test.STATE_FILES)) {
      for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
        const res = mockResponse();
        await newsState({ method, headers, body: { type } }, res);
        assert.equal(res.statusCode, 410);
        assert.equal(res.headers.allow, "GET, OPTIONS");
      }
    }
    assert.equal(calls.mock.callCount(), 0);
    const res = mockResponse();
    await newsState({ method: "GET", headers, query: { type: "misses" } }, res);
    assert.deepEqual(res.body.data, stored);
  });
});

test("login and logout scope the protected cookie to /api with an eight hour lifetime", async () => {
  await withRepoEnv(async () => {
    for (const method of ["POST", "DELETE"]) {
      const res = mockResponse();
      await adminSession({ method, headers: {}, body: { token: "admin-secret" } }, res);
      assert.equal(res.statusCode, 200);
      const cookie = res.headers["set-cookie"];
      for (const field of ["Path=/api", "HttpOnly", "Secure", "SameSite=Strict", method === "POST" ? "Max-Age=28800" : "Max-Age=0"]) {
        assert.ok(cookie.split("; ").includes(field));
      }
      if (method === "DELETE") assert.match(cookie, /^aoiblog_admin_session=;/);
      assert.doesNotMatch(JSON.stringify(res.body), /admin-secret|aoiblog_admin_session/);
    }
  });
});

test("misses URL validation rejects malformed HTTP prefixes", () => {
  for (const url of ["https://", "https://not a url", "javascript:alert(1)"]) {
    assert.throws(
      () => newsState._test.validateEntry("misses", {
        date: "2026-07-15",
        url,
        reason: "deep_read",
      }),
      /http\(s\)/i,
    );
  }
});

test("personal state preserves 500-character URLs and rejects longer ones", () => {
  const valid = `https://example.com/${"a".repeat(480)}`;
  assert.equal(valid.length, 500);
  for (const type of ["misses", "read_later", "favorites"]) {
    const payload = {
      date: "2026-07-15", item_id: "pick-1", reason: "deep_read", op: "add", url: valid,
    };
    assert.equal(newsState._test.validateEntry(type, payload).url, valid, type);
    assert.throws(
      () => newsState._test.validateEntry(type, { ...payload, url: `${valid}b` }),
      (error) => error.status === 400 && /url/i.test(error.message),
      type,
    );
  }
});

test("misses date validation rejects impossible calendar dates", () => {
  for (const date of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-00-10"]) {
    assert.throws(
      () => newsState._test.validateEntry("misses", {
        date,
        title: "Missed event",
        reason: "important_event",
      }),
      /real calendar date/i,
    );
  }
  assert.doesNotThrow(() => newsState._test.validateEntry("misses", {
    date: "2024-02-29",
    title: "Leap-day event",
    reason: "important_event",
  }));
});

test("all personal state types reject impossible calendar dates", () => {
  for (const type of ["feedback", "read_later", "favorites"]) {
    assert.throws(
      () => newsState._test.validateEntry(type, {
        date: "2026-99-99",
        item_id: "pick-1",
        action: "not_interested",
        op: "add",
        url: "https://example.com/a",
      }),
      /real calendar date/i,
    );
  }
});

test("admin article dates reject impossible calendar dates", () => {
  for (const date of [
    "2026-02-29",
    "2026-02-30",
    "2026-13-01",
    "2026-00-10",
    "2026-07-01 24:00",
    "2026-07-01 23:60",
    "2026-07-01 23:59:60",
  ]) {
    assert.throws(
      () => github.normalizeDate(date),
      /invalid date/i,
    );
  }
  assert.equal(github.normalizeDate("2024-02-29"), "2024-02-29");
  assert.equal(github.normalizeDate("2024-02-29 08:30:00"), "2024-02-29 08:30:00");
});

test("read-later rejects HTTP prefixes without a valid URL", () => {
  for (const url of ["http://", "https://not a url", "javascript:alert(1)"]) {
    assert.throws(
      () => newsState._test.validateEntry("read_later", {
        date: "2026-07-15",
        item_id: "pick-1",
        op: "add",
        url,
      }),
      /http\(s\)/i,
    );
  }
});

test("personal state rejects unknown operations instead of silently adding entries", () => {
  for (const type of ["read_later", "favorites"]) {
    assert.throws(
      () => newsState._test.validateEntry(type, {
        date: "2026-07-15",
        item_id: "pick-1",
        op: "typo",
        url: "https://example.com/a",
      }),
      /payload\.op/i,
    );
  }
});

test("personal state normalizes identifiers and validates optional favorite URLs", () => {
  const entry = newsState._test.validateEntry("favorites", {
    date: "2026-07-15",
    item_id: "  pick-1  ",
    op: "add",
    url: "https://example.com/a",
  });
  assert.equal(entry.item_id, "pick-1");

  assert.throws(
    () => newsState._test.validateEntry("favorites", {
      date: "2026-07-15",
      item_id: `${" ".repeat(60)}x`,
      op: "add",
    }),
    /item_id/i,
  );
  assert.throws(
    () => newsState._test.validateEntry("favorites", {
      date: "2026-07-15",
      item_id: "pick-1",
      op: "add",
      url: "https://",
    }),
    /http\(s\)/i,
  );
});

test("state type allowlist rejects inherited object keys", () => {
  // 取值判真会让 __proto__ / constructor 通过白名单，并把 Object.prototype
  // 当作写入路径送进 GitHub 接口；未知 type 还会落进 favorites 的兜底分支。
  for (const type of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"]) {
    assert.throws(
      () => newsState._test.validateEntry(type, {
        date: "2026-07-15",
        item_id: "pick-1",
        op: "add",
      }),
      /Invalid type/i,
      `${type} must not pass the allowlist`,
    );
  }
});

test("state type allowlist still accepts the four real types", () => {
  for (const type of Object.keys(newsState._test.STATE_FILES)) {
    assert.doesNotThrow(() => newsState._test.validateEntry(type, {
      date: "2026-07-15",
      item_id: "pick-1",
      title: "标题",
      action: "not_interested",
      reason: "deep_read",
      op: "add",
      url: "https://example.com/a",
    }), `${type} must remain valid`);
  }
});

test("admin frontend does not persist the bearer token in browser storage", async () => {
  const source = await readFile(new URL("../../source/admin/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(source, /localStorage\.(?:getItem|setItem)\(['"]aoiblog_admin_token/);
  assert.match(source, /localStorage\.removeItem\(['"]aoiblog_admin_token/);
});

test("admin new-post dates use the Beijing calendar instead of UTC", async () => {
  const source = await readFile(new URL("../../source/admin/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(source, /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/);
  assert.match(source, /timeZone:\s*['"]Asia\/Shanghai['"]/);
});

test("footer settings escape active HTML while preserving the editor value", () => {
  const siteConfig = 'title: "Blog"\nsubtitle: "Notes"\n';
  const fluidConfig = [
    "footer:",
    '  content: "<span>Current</span>"',
    "",
  ].join("\n");
  const footerText = 'Hello </span><script>alert("xss")</script> & goodbye';

  const next = adminSettings._test.applySettings(siteConfig, fluidConfig, { footerText });

  assert.doesNotMatch(next.fluidConfig, /<script>/i);
  assert.match(next.fluidConfig, /&lt;script&gt;/);
  assert.equal(
    adminSettings._test.extractSettings(next.siteConfig, next.fluidConfig).footerText,
    footerText,
  );
});

test("nav labels that would break the YAML round trip are rejected", () => {
  const fluidConfig = [
    "navbar:",
    "  menu:",
    '    - { key: "home", name: "首页", link: "/" }',
    "",
  ].join("\n");

  // 引号在第一次保存时还合法，第二次保存会让 "([^"]*)" 在反斜杠处截断，
  // 替换出 name: "新值"旧尾" —— YAML 解析失败，站点构建不出来。
  assert.throws(
    () => adminSettings._test.applySettings("", fluidConfig, { nav: { home: 'a"b' } }),
    (error) => error.status === 400 && /quotes/i.test(error.message),
  );
  assert.throws(
    () => adminSettings._test.applySettings("", fluidConfig, { nav: { home: "a\nb" } }),
    (error) => error.status === 400 && /line breaks/i.test(error.message),
  );
  for (const control of ["\t", "\u0001"]) {
    assert.throws(
      () => adminSettings._test.applySettings("", fluidConfig, { nav: { home: `A${control}B` } }),
      (error) => error.status === 400 && /control/i.test(error.message),
    );
  }
  assert.throws(
    () => adminSettings._test.applySettings("", fluidConfig, {
      nav: { home: "x".repeat(adminSettings._test.NAV_VALUE_MAX + 1) },
    }),
    (error) => error.status === 400 && /characters/i.test(error.message),
  );

  const ok = adminSettings._test.applySettings("", fluidConfig, { nav: { home: "主页" } });
  assert.match(ok.fluidConfig, /- \{ key: "home", name: "主页", link: "\/" \}/);
  assert.equal(adminSettings._test.extractSettings("", ok.fluidConfig).nav.home, "主页");
});

test("settings writes stay inside their own YAML block", () => {
  // about.name 和 footer.content 在别的块里各有一个同缩进的同名 key：
  // 未锚定的正则会改中第一个，把不相干的配置写坏。
  const fluidConfig = [
    "post:",
    '  name: "文章作者"',
    '  content: "文章底部"',
    "about:",
    '  name: "Aoitsuki"',
    '  intro: "工科生"',
    "footer:",
    '  content: "<span>Aoitsuki</span>"',
    "",
  ].join("\n");

  const next = adminSettings._test.applySettings("", fluidConfig, {
    aboutName: "新名字",
    footerText: "新页脚",
  });

  assert.match(next.fluidConfig, /post:\n {2}name: "文章作者"\n {2}content: "文章底部"/);
  assert.match(next.fluidConfig, /about:\n {2}name: "新名字"/);
  assert.match(next.fluidConfig, /footer:\n {2}content: "<span>新页脚<\/span>"/);
  const read = adminSettings._test.extractSettings("", next.fluidConfig);
  assert.equal(read.aboutName, "新名字");
  assert.equal(read.footerText, "新页脚");
});

test("admin frontend authenticates by cookie, never by an in-page bearer token", async () => {
  const source = await readFile(new URL("../../source/admin/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Authorization/);
  assert.doesNotMatch(source, /state\.token/);
  assert.match(source, /credentials:\s*['"]same-origin['"]/);
  assert.match(source, /redirect:\s*['"]error['"]/);
});

test("admin upload rejects bytes that do not match the claimed image type", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let writes = 0;
    globalThis.fetch = async () => {
      writes += 1;
      return jsonResponse({ content: { sha: "unexpected" } });
    };
    const req = {
      method: "POST",
      headers: { authorization: "Bearer admin-secret" },
      body: {
        fileName: "not-an-image.png",
        contentBase64: Buffer.from("<script>alert(1)</script>", "utf8").toString("base64"),
      },
    };
    const res = mockResponse();
    try {
      await adminUpload(req, res);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /content does not match/i);
    assert.equal(writes, 0);
  });
});

function gitBlobSha(buffer) {
  return createHash("sha1")
    .update(`blob ${buffer.length}\0`)
    .update(buffer)
    .digest("hex");
}

function currentUploadDirectory() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `source/images/uploads/${value.year}/${value.month}`;
}

test("admin content upload reuses an identical Git blob in the current month", async () => {
  await withRepoEnv(async () => {
    const png = Buffer.from("89504e470d0a1a0a00000000", "hex");
    const directory = currentUploadDirectory();
    const existingPath = `${directory}/existing-image.png`;
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), method: options.method || "GET" });
      assert.equal(options.method || "GET", "GET");
      assert.match(decodeURIComponent(String(url)), new RegExp(directory.replaceAll("/", "\\/")));
      return jsonResponse([{
        type: "file",
        name: "existing-image.png",
        path: existingPath,
        sha: gitBlobSha(png),
      }]);
    };
    const res = mockResponse();
    try {
      await adminUpload({
        method: "POST",
        headers: { authorization: "Bearer admin-secret" },
        body: { fileName: "copy.png", contentBase64: png.toString("base64"), purpose: "content" },
      }, res);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.path, existingPath);
    assert.equal(res.body.data.url, `/${existingPath.replace(/^source\//, "")}`);
    assert.equal(calls.length, 1);
  });
});

test("admin cover upload scopes deduplication to the cover directory and uploads different bytes", async () => {
  await withRepoEnv(async () => {
    const png = Buffer.from("89504e470d0a1a0a00000001", "hex");
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: decodeURIComponent(String(url)), method: options.method || "GET" });
      if ((options.method || "GET") === "GET") {
        return jsonResponse([{ type: "file", path: "source/images/covers/custom/other.png", sha: "different" }]);
      }
      return jsonResponse({ content: { sha: "saved" } });
    };
    const res = mockResponse();
    try {
      await adminUpload({
        method: "POST",
        headers: { authorization: "Bearer admin-secret" },
        body: { fileName: "cover.png", contentBase64: png.toString("base64"), purpose: "cover" },
      }, res);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(res.statusCode, 200);
    assert.match(calls[0].url, /source\/images\/covers\/custom/);
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[1].method, "PUT");
  });
});

test("admin upload treats a missing target directory as empty", async () => {
  await withRepoEnv(async () => {
    const png = Buffer.from("89504e470d0a1a0a00000002", "hex");
    const originalFetch = globalThis.fetch;
    const methods = [];
    globalThis.fetch = async (_url, options = {}) => {
      const method = options.method || "GET";
      methods.push(method);
      if (method === "GET") return jsonResponse({ message: "Not Found" }, 404);
      return jsonResponse({ content: { sha: "saved" } });
    };
    const res = mockResponse();
    try {
      await adminUpload({
        method: "POST",
        headers: { authorization: "Bearer admin-secret" },
        body: { fileName: "new.png", contentBase64: png.toString("base64"), purpose: "content" },
      }, res);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(res.statusCode, 200);
    assert.deepEqual(methods, ["GET", "PUT"]);
  });
});

test("admin upload surfaces non-404 directory lookup failures without writing", async () => {
  await withRepoEnv(async () => {
    const png = Buffer.from("89504e470d0a1a0a00000003", "hex");
    const originalFetch = globalThis.fetch;
    const methods = [];
    globalThis.fetch = async (_url, options = {}) => {
      methods.push(options.method || "GET");
      return jsonResponse({ message: "upstream failed" }, 502);
    };
    const res = mockResponse();
    try {
      await adminUpload({
        method: "POST",
        headers: { authorization: "Bearer admin-secret" },
        body: { fileName: "failed.png", contentBase64: png.toString("base64"), purpose: "content" },
      }, res);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(res.statusCode, 502);
    assert.deepEqual(methods, ["GET"]);
  });
});

test("production dependency lock excludes known vulnerable build-chain versions", async () => {
  const lock = JSON.parse(
    await readFile(new URL("../../package-lock.json", import.meta.url), "utf8"),
  );
  const packages = Object.entries(lock.packages || {});
  const versions = (name) => packages
    .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
    .map(([, metadata]) => metadata.version);
  const parts = (version) => String(version).split(".").map(Number);
  const compare = (version, target) => {
    const left = parts(version);
    const right = parts(target);
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      if ((left[index] || 0) !== (right[index] || 0)) {
        return (left[index] || 0) < (right[index] || 0) ? -1 : 1;
      }
    }
    return 0;
  };

  // GHSA-rgw5-rvv9-x895 patches each major line separately, so a single
  // ">= 5.0.9" floor would reject 1.1.18 even though it carries the fix.
  // minimatch@3 needs the 1.x line: 5.x still ships a CommonJS build but
  // exports { expand, ... } instead of the bare function minimatch@3 calls.
  const braceExpansionFloor = { 1: "1.1.18", 2: "2.1.4", 3: "3.0.6", 4: "5.0.9", 5: "5.0.9" };
  assert.ok(
    versions("brace-expansion").every((version) => {
      const floor = braceExpansionFloor[parts(version)[0]];
      return floor ? compare(version, floor) >= 0 : false;
    }),
    "brace-expansion must be patched for unbounded expansion on its own major line",
  );
  assert.ok(
    versions("jake").every((version) => (
      compare(version, "10.6.1") < 0 || compare(version, "10.9.4") > 0
    )),
    "jake 10.6.1 through 10.9.4 pulls a vulnerable filelist chain",
  );
});

test("the stylus build chain can still brace-expand after security overrides", () => {
  // brace-expansion 5.x moved from `module.exports = expand` to a named-export
  // object, so overriding it into minimatch@3 leaves that package's
  // `require('brace-expansion')(pattern)` call throwing "expand is not a
  // function". Version assertions cannot see an export-shape mismatch, so
  // exercise the real call path.
  //
  // Resolve through require.resolve rather than a hardcoded ../../node_modules
  // URL: a git worktree has no node_modules of its own, and only require()
  // resolution climbs to the parent repo. new URL() and glob's cwd-relative
  // patterns do not, so the old form failed in every worktree whether or not
  // the override was actually broken.
  const stylusRequire = createRequire(require.resolve("stylus"));
  const glob = stylusRequire("glob");
  const fluidRoot = require.resolve("hexo-theme-fluid/package.json")
    .replace(/[\\/]package\.json$/, "")
    .replace(/\\/g, "/");
  const matched = glob.sync(`${fluidRoot}/source/css/{main,highlight}.styl`);
  assert.equal(matched.length, 2, "brace expansion must resolve both branches");
});

test("post paths are restricted to a single flat .md file under source/_posts", () => {
  const accepted = [
    "source/_posts/2026-03-20-ce-shi.md",
    "source/_posts/2026-08-06-a-b-c.md",
  ];
  for (const filePath of accepted) {
    assert.equal(github.validatePostPath(filePath), filePath);
  }

  // A prefix+suffix blacklist let these through. None escaped source/_posts,
  // but the shape should be pinned by an allowlist rather than by enumerating
  // the traversal spellings an attacker might try.
  const rejected = [
    "source/_posts/../../../.github/workflows/evil.md",
    "source/_posts/sub/dir/deep.md",
    "source/_posts/%2e%2e/evil.md",
    "source/_posts/.md",
    "source/_posts/..md",
    "source/_posts/a\0.md",
    "source/_postsevil.md",
    "",
  ];
  for (const filePath of rejected) {
    assert.throws(() => github.validatePostPath(filePath), /Invalid post path/, filePath);
  }
});

test("cover URLs accept site paths and http(s) only", () => {
  assert.equal(github.validateCoverUrl(""), "");
  assert.equal(github.validateCoverUrl("/images/covers/custom/x.webp"), "/images/covers/custom/x.webp");
  assert.equal(github.validateCoverUrl("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png");

  // The theme renders index_img through <%= url_for(...) %>, so EJS escaping
  // already blocks attribute escapes. This keeps the one user-controlled URL
  // that had no protocol check aligned with adminSettings and safeUrl().
  for (const value of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "//evil.com/a.png",
    '" onerror="alert(1)',
    "/images/a.png\nX-Injected: 1",
  ]) {
    assert.throws(() => github.validateCoverUrl(value), /Cover URL must/, value);
  }
});

test("composing a post rejects a hostile cover URL", () => {
  assert.throws(() => github.composePost({
    title: "Hostile cover",
    date: "2026-08-06",
    category: "随笔",
    content: "Body",
    index_img: "javascript:alert(1)",
  }, { default: "/fallback.webp" }, null, "source/_posts/2026-08-06-hostile-cover.md"), /Cover URL must/);
});

test("a category named after a prototype key cannot leak a function into front matter", () => {
  // `coverForCategory` reads `coverMap[category]` and the category name is
  // user-controlled (the admin creates categories freely). A post filed under
  // "toString" used to resolve to the inherited *function*, which yamlString
  // then wrote out as `index_img: "function toString() { [native code] }"` --
  // a visibly broken cover on a real page, with no error anywhere.
  const map = { default: "/images/covers/defaults/fallback.webp" };
  for (const category of ["toString", "valueOf", "constructor", "hasOwnProperty", "__proto__"]) {
    const post = github.composePost({
      title: "Prototype category",
      date: "2026-08-11",
      category,
      content: "Body",
    }, map, null, "source/_posts/2026-08-11-prototype-category.md");
    assert.match(post.content, /index_img: "\/images\/covers\/defaults\/fallback\.webp"/, category);
    assert.doesNotMatch(post.content, /native code|function /, category);
  }
});

test("cover map values are validated on read, not only when set", () => {
  // adminSettings validates a cover URL when it is written, but the map lives in
  // source/_data/category-covers.json and is also hand-edited. Without a check
  // on read, a bad value there reached front matter through a path that skipped
  // validateCoverUrl entirely -- the same sink, one unvalidated bypass.
  const hostile = {
    A: "javascript:alert(1)",
    B: "//evil.example/a.png",
    C: "/ok.webp\nX-Injected: 1",
    default: "/images/covers/defaults/fallback.webp",
  };
  for (const category of ["A", "B", "C"]) {
    const post = github.composePost({
      title: "Poisoned map",
      date: "2026-08-11",
      category,
      content: "Body",
    }, hostile, null, "source/_posts/2026-08-11-poisoned-map.md");
    assert.match(post.content, /index_img: "\/images\/covers\/defaults\/fallback\.webp"/, category);
  }
  // A legitimate mapping must still win over the fallback.
  const good = github.composePost({
    title: "Normal",
    date: "2026-08-11",
    category: "技术学习",
    content: "Body",
  }, { 技术学习: "/images/covers/defaults/technology-learning.webp" }, null,
    "source/_posts/2026-08-11-normal.md");
  assert.match(good.content, /index_img: "\/images\/covers\/defaults\/technology-learning\.webp"/);
});

test("news frontend no longer reads or sends the bearer token", async () => {
  const app = await readFile(new URL("../../source/news/js/app.js", import.meta.url), "utf8");
  const client = await readFile(new URL("../../source/news/js/api-client.js", import.meta.url), "utf8");
  const publicScript = await readFile(new URL("../../source/js/twikoo-legacy-path.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /localStorage\.(?:getItem|setItem)\(['"]aoiblog_admin_token/);
  assert.match(app, /localStorage\.removeItem\(['"]aoiblog_admin_token/);
  assert.match(publicScript, /localStorage\.removeItem\(['"]aoiblog_admin_token/);
  assert.ok(app.indexOf('removeItem("aoiblog_admin_token")') < app.indexOf("resolvePersonalSession(window.fetch.bind(window)"));
  assert.doesNotMatch(client, /Authorization/);
  assert.match(client, /credentials:\s*["']same-origin["']/);
});

test("news session detection falls back when the session endpoint hangs", async () => {
  const { resolvePersonalSession } = await import("../../source/news/js/app.js");
  const personal = await resolvePersonalSession(
    () => new Promise(() => {}),
    (callback) => { callback(); return 1; },
    () => {}
  );
  assert.equal(personal, false);
});

test("shipped source files contain no Unicode replacement characters", async () => {
  const paths = [
    "../../source/js/aoiblog-home.js",
    "../../source/admin/index.html",
    "../../source/news/js/app.js"
  ];
  for (const path of paths) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\uFFFD/, `${path} contains broken text encoding`);
  }
});

test("write-enabled workflow pins actions and Python packages immutably", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/daily-news.yml", import.meta.url), "utf8");
  const requirements = await readFile(new URL("../requirements.txt", import.meta.url), "utf8");
  assert.match(workflow, /actions\/checkout@[a-f0-9]{40}/);
  assert.match(workflow, /actions\/setup-python@[a-f0-9]{40}/);
  assert.doesNotMatch(workflow, /uses:\s+actions\/(?:checkout|setup-python)@v\d/);
  const packageLines = requirements.split(/\r?\n/).filter((line) => line && !/^\s*[#-]/.test(line));
  assert.ok(packageLines.length > 4, "transitive dependencies must be locked");
  assert.ok(packageLines.every((line) => /==[^\s\\]+/.test(line) || /\/[^/]+-\d+(?:\.\d+)+-[^/]+\.whl/.test(line)), "every dependency must use an exact version or a versioned wheel");
  assert.match(requirements, /--hash=sha256:/);
  assert.match(requirements, /news-pipeline\/vendor\/sgmllib3k-1\.0\.0-py3-none-any\.whl/);
  assert.doesNotMatch(requirements, /^sgmllib3k==/m);
});

test("deployment headers prevent MIME sniffing and admin clickjacking", async () => {
  const config = JSON.parse(
    await readFile(new URL("../../vercel.json", import.meta.url), "utf8"),
  );
  const headersFor = (source) => Object.fromEntries(
    config.headers
      .filter((rule) => rule.source === source)
      .flatMap((rule) => rule.headers)
      .map(({ key, value }) => [key.toLowerCase(), value]),
  );

  assert.equal(headersFor("/(.*)")["x-content-type-options"], "nosniff");
  assert.equal(headersFor("/admin/(.*)")["x-frame-options"], "DENY");
  const adminPolicy = headersFor("/admin/(.*)")["content-security-policy"];
  assert.match(adminPolicy, /(?:^|; )script-src 'self' 'sha256-[A-Za-z0-9+/=]+'(?:;|$)/);
  assert.doesNotMatch(adminPolicy, /'unsafe-inline'|'unsafe-eval'/);
  assert.match(adminPolicy, /(?:^|; )object-src 'none'(?:;|$)/);
  assert.match(adminPolicy, /(?:^|; )base-uri 'none'(?:;|$)/);
  assert.match(adminPolicy, /(?:^|; )frame-ancestors 'none'(?:;|$)/);
  assert.equal(headersFor("/admin")["content-security-policy"], adminPolicy);
  const adminHtml = await readFile(new URL("../../source/admin/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(adminHtml, /\s(?:style|on[a-z]+)\s*=/i);
  const inlineScript = /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(adminHtml)?.[1];
  const inlineStyle = /<style>([\s\S]*?)<\/style>/.exec(adminHtml)?.[1];
  assert.ok(inlineScript && inlineStyle);
  // Git stores this text as LF and the HTML parser normalizes source newlines
  // before CSP hashes inline blocks. A hash of a Windows CRLF checkout works
  // only in the local file and blocks the deployed admin page.
  const cspHash = (value) => createHash("sha256")
    .update(value.replace(/\r\n?/g, "\n"))
    .digest("base64");
  assert.ok(adminPolicy.includes(`script-src 'self' 'sha256-${cspHash(inlineScript)}'`));
  assert.ok(adminPolicy.includes(`style-src 'self' 'sha256-${cspHash(inlineStyle)}'`));
  const publicSource = config.headers.find(rule => new RegExp(`^${rule.source}$`).test("/news/")).source;
  const publicPolicy = headersFor(publicSource)["content-security-policy"];
  assert.match(publicPolicy, /(?:^|; )form-action 'self'(?:;|$)/);
  assert.match(publicPolicy, /(?:^|; )object-src 'none'(?:;|$)/);
});

test("authenticated API responses are explicitly non-cacheable", () => {
  const res = mockResponse();
  github.setCors(res);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["access-control-allow-origin"], undefined);
});

test("the news archive stays out of the menu, Hexo output and Vercel routes", async () => {
  const yaml = require("js-yaml");
  const readRoot = path => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
  const site = yaml.load(await readRoot("_config.yml"));
  const theme = yaml.load(await readRoot("_config.fluid.yml"));
  const ignored = (await readRoot(".vercelignore")).split(/\r?\n/);
  const routes = await readdir(new URL("../../api/", import.meta.url));

  assert.ok(site.exclude.includes("news/**"));
  assert.ok(!site.skip_render.includes("news/**"));
  assert.ok(!theme.navbar.menu.some(item => /^\/news(?:[/?#]|$)/i.test(item.link)));
  assert.ok(ignored.includes("source/news/"));
  assert.ok(ignored.includes("news-pipeline/"));
  assert.ok(!routes.some(name => /^newsState(?:\.|$)/i.test(name)));
});

test("atomic multi-file update creates one commit and advances the branch once", async () => {
  await withRepoEnv(async () => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options = {}) => {
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      calls.push({ url: String(url), method, body });
      if (String(url).endsWith("/git/ref/heads/main")) return jsonResponse({ object: { sha: "head-sha" } });
      if (String(url).endsWith("/git/commits/head-sha")) return jsonResponse({ tree: { sha: "base-tree" } });
      if (String(url).endsWith("/git/blobs")) return jsonResponse({ sha: `blob-${calls.filter((call) => call.url.endsWith("/git/blobs")).length}` }, 201);
      if (String(url).endsWith("/git/trees")) return jsonResponse({ sha: "next-tree" }, 201);
      if (String(url).endsWith("/git/commits")) return jsonResponse({ sha: "next-commit" }, 201);
      if (String(url).endsWith("/git/refs/heads/main")) return jsonResponse({ object: { sha: "next-commit" } });
      throw new Error(`Unexpected request: ${method} ${url}`);
    };
    try {
      await github.putTextFilesAtomic([
        { path: "_config.yml", content: "title: next" },
        { path: "_config.fluid.yml", content: "footer: next" }
      ], "update settings");
    } finally {
      globalThis.fetch = originalFetch;
    }

    const commits = calls.filter((call) => call.url.endsWith("/git/commits") && call.method === "POST");
    const updates = calls.filter((call) => call.url.endsWith("/git/refs/heads/main") && call.method === "PATCH");
    assert.equal(commits.length, 1);
    assert.equal(updates.length, 1);
    assert.deepEqual(commits[0].body.parents, ["head-sha"]);
    assert.equal(calls.find((call) => call.url.endsWith("/git/trees") && call.method === "POST").body.tree.length, 2);
  });
});

test("atomic multi-file update rejects stale source blobs before creating a commit", async () => {
  await withRepoEnv(async () => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), method: options.method || "GET" });
      if (String(url).endsWith("/git/ref/heads/main")) return jsonResponse({ object: { sha: "head-sha" } });
      if (String(url).endsWith("/git/commits/head-sha")) return jsonResponse({ tree: { sha: "base-tree" } });
      if (String(url).includes("/git/trees/base-tree?recursive=1")) {
        return jsonResponse({ tree: [{ path: "_config.yml", type: "blob", sha: "newer-sha" }] });
      }
      return jsonResponse({ sha: "unexpected" }, 201);
    };
    try {
      await assert.rejects(
        github.putTextFilesAtomic(
          [{ path: "_config.yml", content: "title: stale" }],
          "update settings",
          { expectedFiles: [{ path: "_config.yml", sha: "editor-sha" }] }
        ),
        (error) => error.status === 409
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(calls.some((call) => call.url.endsWith("/git/commits") && call.method === "POST"), false);
  });
});

test("article save never writes when GitHub omits the existing file content", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let writes = 0;
    globalThis.fetch = async (url, options = {}) => {
      if ((options.method || "GET") === "PUT") {
        writes += 1;
        return jsonResponse({ content: { sha: "saved" } });
      }
      if (String(url).includes("category-covers.json")) {
        return githubFileResponse("{}", "covers");
      }
      return jsonResponse({ sha: "current-sha", size: 1_048_577, encoding: "none", content: "" });
    };
    try {
      const res = mockResponse();
      await adminArticles({
        method: "POST",
        headers: { authorization: "Bearer admin-secret" },
        body: { article: {
          filePath: "source/_posts/post.md", sha: "current-sha", title: "Edited",
          date: "2026-07-17", category: "技术", content: "",
        } },
      }, res);
      assert.equal(res.statusCode, 413);
      assert.equal(writes, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("admin upload rejects non-canonical base64 instead of silently truncating image bytes", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async () => { requests += 1; return jsonResponse([]); };
    try {
      const png = Buffer.from("89504e470d0a1a0a00000000", "hex").toString("base64");
      const res = mockResponse();
      await adminUpload({
        method: "POST", headers: { authorization: "Bearer admin-secret" },
        body: { fileName: "corrupt.png", contentBase64: `${png}%%%%` },
      }, res);
      assert.equal(res.statusCode, 400);
      assert.equal(requests, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("same-second uploads with the same name and different bytes get distinct content-derived paths", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    const writes = [];
    globalThis.fetch = async (url, options = {}) => {
      if ((options.method || "GET") === "GET") return jsonResponse([]);
      writes.push(decodeURIComponent(String(url)));
      return jsonResponse({ content: { sha: "saved" } });
    };
    try {
      const paths = [];
      for (const lastByte of [4, 5]) {
        const png = Buffer.from(`89504e470d0a1a0a0000000${lastByte}`, "hex");
        const res = mockResponse();
        await adminUpload({
          method: "POST", headers: { authorization: "Bearer admin-secret" },
          body: { fileName: "same.png", contentBase64: png.toString("base64"), purpose: "content" },
        }, res);
        assert.equal(res.statusCode, 200);
        assert.match(res.body.data.path, new RegExp(`-same-${gitBlobSha(png).slice(0, 16)}\\.png$`));
        paths.push(res.body.data.path);
      }
      assert.notEqual(paths[0], paths[1]);
      assert.equal(writes.length, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("oversized posts remain visible but uneditable while other posts load", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    const requested = [];
    globalThis.fetch = async (url) => {
      const target = decodeURIComponent(String(url));
      requested.push(target);
      if (target.includes("category-covers.json")) return githubFileResponse("{}", "covers");
      if (target.includes("contents/source/_posts?")) return jsonResponse([
        { type: "file", name: "2026-07-17-large.md", path: "source/_posts/2026-07-17-large.md", sha: "large-sha", size: 1_048_577 },
        { type: "file", name: "2026-07-16-small.md", path: "source/_posts/2026-07-16-small.md", sha: "small-sha", size: 62 },
      ]);
      if (target.includes("2026-07-16-small.md")) {
        return githubFileResponse('---\ntitle: "Small"\ndate: "2026-07-16"\n---\nBody\n', "small-sha");
      }
      throw new Error(`Unexpected request: ${target}`);
    };
    try {
      const res = mockResponse();
      await adminArticles({ method: "GET", headers: { authorization: "Bearer admin-secret" }, query: {} }, res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.length, 2);
      const large = res.body.data.find((post) => post.filePath.endsWith("large.md"));
      assert.equal(large.editable, false);
      assert.equal(large.title, "2026-07-17-large.md");
      assert.equal(large.date, "");
      assert.equal(large.permalink, undefined);
      assert.equal(res.body.data.find((post) => post.title === "Small").editable, undefined);
      assert.equal(requested.some((target) => target.includes("2026-07-17-large.md")), false);

      const single = mockResponse();
      globalThis.fetch = async (url) => String(url).includes("category-covers.json")
        ? githubFileResponse("{}", "covers")
        : jsonResponse({ sha: "large-sha", size: 1_048_577, encoding: "none", content: "" });
      await adminArticles({
        method: "GET", headers: { authorization: "Bearer admin-secret" },
        query: { filePath: "source/_posts/2026-07-17-large.md" },
      }, single);
      assert.equal(single.statusCode, 413);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("one invalid YAML post does not hide healthy posts from the admin list", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const target = decodeURIComponent(String(url));
      if (target.includes("category-covers.json")) return githubFileResponse("{}", "covers");
      if (target.includes("contents/source/_posts?")) return jsonResponse([
        { type: "file", name: "bad.md", path: "source/_posts/bad.md", sha: "bad-sha", size: 30 },
        { type: "file", name: "good.md", path: "source/_posts/good.md", sha: "good-sha", size: 42 },
      ]);
      if (target.includes("bad.md")) return githubFileResponse("---\ntitle: [unclosed\n---\nBody\n", "bad-sha");
      if (target.includes("good.md")) return githubFileResponse("---\ntitle: Healthy\n---\nBody\n", "good-sha");
      throw new Error(`Unexpected request: ${target}`);
    };
    try {
      const res = mockResponse();
      await adminArticles({ method: "GET", headers: { authorization: "Bearer admin-secret" }, query: {} }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.data.length, 2);
      const broken = res.body.data.find((post) => post.filePath.endsWith("bad.md"));
      assert.equal(broken.editable, false);
      assert.match(broken.unavailableReason, /Front Matter/i);
      assert.equal(broken.permalink, undefined);
      assert.equal(res.body.data.find((post) => post.title === "Healthy").editable, undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("article saves allow request metadata overhead but never write an unreadable file", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    const max = github.MAX_EDITABLE_FILE_BYTES;
    const filePath = "source/_posts/post.md";
    const existing = "---\n---\nBody\n";
    const parsed = github.parsePost(filePath, existing, "current-sha", true);
    const fields = {
      filePath, sha: "current-sha", title: "Edited", date: "2026-07-17",
      category: "Essay", content: "",
    };
    const overhead = Buffer.byteLength(github.composePost(fields, { default: "/fallback.webp" }, parsed, filePath).content);
    fields.content = "x".repeat(max - overhead);
    assert.ok(Buffer.byteLength(JSON.stringify({ article: fields })) > max);
    let writes = 0;
    globalThis.fetch = async (url, options = {}) => {
      if ((options.method || "GET") === "PUT") {
        writes += 1;
        return jsonResponse({ content: { sha: "saved-sha" } });
      }
      if (String(url).includes("category-covers.json")) return githubFileResponse('{"default":"/fallback.webp"}', "covers");
      if (String(url).includes("source/_posts/post.md")) return githubFileResponse(existing, "current-sha");
      if (String(url).includes("contents/source/_posts?")) return jsonResponse([]);
      throw new Error(`Unexpected request: ${url}`);
    };
    try {
      const nearLimit = mockResponse();
      await adminArticles({ method: "POST", headers: { authorization: "Bearer admin-secret" }, body: { article: fields } }, nearLimit);
      assert.equal(nearLimit.statusCode, 200, JSON.stringify(nearLimit.body));
      assert.equal(writes, 1);

      const tooLarge = mockResponse();
      await adminArticles({
        method: "POST", headers: { authorization: "Bearer admin-secret" },
        body: { article: { title: "New", date: "2026-07-17", category: "Essay", content: "x".repeat(max) } },
      }, tooLarge);
      assert.equal(tooLarge.statusCode, 413);
      assert.equal(writes, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("article save rejects a stale editor SHA without writing", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let writes = 0;
    globalThis.fetch = async (url, options = {}) => {
      const path = String(url);
      if ((options.method || "GET") === "PUT") { writes += 1; return jsonResponse({ content: { sha: "saved" } }); }
      if (path.includes("category-covers.json")) return githubFileResponse('{"default":"/fallback.webp"}', "covers");
      if (path.includes("source/_posts/post.md")) return githubFileResponse('---\ntitle: "Current"\ndate: "2026-07-17"\ncategories:\n  - "技术"\n---\nCurrent body\n', "current-sha");
      throw new Error(`Unexpected request: ${path}`);
    };
    const req = { method: "POST", headers: { authorization: "Bearer admin-secret" }, query: {}, body: { article: { filePath: "source/_posts/post.md", sha: "editor-sha", title: "Edited", date: "2026-07-17", category: "技术", content: "Edited body" } } };
    const res = mockResponse();
    try { await adminArticles(req, res); } finally { globalThis.fetch = originalFetch; }
    assert.equal(res.statusCode, 409);
    assert.equal(writes, 0);
  });
});

test("article delete rejects a stale editor SHA without deleting", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let deletes = 0;
    globalThis.fetch = async (url, options = {}) => {
      if ((options.method || "GET") === "DELETE") { deletes += 1; return jsonResponse({}); }
      return githubFileResponse("post", "current-sha");
    };
    const req = { method: "DELETE", headers: { authorization: "Bearer admin-secret" }, query: {}, body: { filePath: "source/_posts/post.md", sha: "editor-sha" } };
    const res = mockResponse();
    try { await adminArticles(req, res); } finally { globalThis.fetch = originalFetch; }
    assert.equal(res.statusCode, 409);
    assert.equal(deletes, 0);
  });
});

test("commit messages stay single-line so an article title cannot forge a trailer", async () => {
  await withRepoEnv(async () => {
    const originalFetch = globalThis.fetch;
    let committed = null;
    globalThis.fetch = async (url, options = {}) => {
      const path = String(url);
      if ((options.method || "GET") === "PUT") {
        committed = JSON.parse(options.body);
        return jsonResponse({ content: { sha: "saved" } });
      }
      if (path.includes("category-covers.json")) return githubFileResponse('{"default":"/fallback.webp"}', "covers");
      if (path.includes("source/_posts/post.md")) return githubFileResponse('---\ntitle: "Current"\ndate: "2026-07-17"\ncategories:\n  - "技术"\n---\nCurrent body\n', "current-sha");
      throw new Error(`Unexpected request: ${path}`);
    };
    const req = {
      method: "POST",
      headers: { authorization: "Bearer admin-secret" },
      query: {},
      body: {
        article: {
          filePath: "source/_posts/post.md",
          sha: "current-sha",
          title: "Fix bug\n\nCo-authored-by: Attacker <attacker@evil.example>",
          date: "2026-07-17",
          category: "技术",
          content: "Edited body",
        },
      },
    };
    const res = mockResponse();
    try { await adminArticles(req, res); } finally { globalThis.fetch = originalFetch; }

    assert.equal(res.statusCode, 200);
    assert.ok(committed, "expected the article write to reach the GitHub sink");
    // A newline would end the subject and start the commit body, where git parses
    // `Co-authored-by:` as a trailer and forges attribution in public history.
    // Collapsed onto one line the same text is inert.
    assert.doesNotMatch(committed.message, /[\r\n]/);
    assert.match(committed.message, /^update post: Fix bug /);
  });
});

test("new articles serialize a timezone-stable midnight", () => {
  const composed = github.composePost({
    title: "New post",
    date: "2026-08-01",
    category: "随笔",
    content: "Body",
  }, { default: "/fallback.webp" }, null, "source/_posts/2026-08-01-new-post.md");

  assert.match(composed.content, /^date: "2026-08-01 00:00:00"$/m);
  assert.match(composed.content, /^permalink: "\/2026\/08\/01\/new-post\/"$/m);
});

test("composing a post keeps prose delimited by ---", () => {
  const composed = github.composePost({
    title: "Dashes",
    date: "2026-09-22",
    category: "随笔",
    content: "---\n\nFirst paragraph\n\n---\n\nSecond paragraph\n",
  }, { default: "/fallback.webp" }, null, "source/_posts/2026-09-22-dashes.md");

  assert.match(composed.content, /First paragraph/);
  assert.match(composed.content, /Second paragraph/);
});

test("CRLF posts are read without corrupting front matter", () => {
  const source = "---\r\ntitle: 旧标题\r\ndate: 2026-01-01 00:00:00\r\n---\r\n\r\n正文\r\n";
  const parsed = github.parsePost("source/_posts/2026-01-01-x.md", source, "sha", true);

  assert.equal(parsed.title, "旧标题");
  assert.doesNotMatch(parsed.content, /^---/m);

  const composed = github.composePost(
    { ...parsed, content: parsed.content },
    { default: "/fallback.webp" },
    parsed,
    parsed.filePath,
  );
  assert.equal((composed.content.match(/^---$/gm) || []).length, 2);
});

test("import, save and reopen preserve the imported body through repeated edits", () => {
  const editor = require('../../source/admin/editor-tools.js');
  for (const fixture of frontMatterCases) {
    const imported = editor.markdownImportReplacement({ source: fixture.source, title: 'Front matter contract' });
    const composed = github.composePost({
      title: "Front matter contract",
      date: "2026-09-23",
      category: "随笔",
      content: imported.value,
    }, { default: "/fallback.webp" }, null, "source/_posts/2026-09-23-contract.md");
    const parsed = github.parsePost(
      "source/_posts/2026-09-23-contract.md",
      composed.content,
      "sha",
      true,
    );
    assert.equal(parsed.content, fixture.expectedBody, fixture.name);
    const savedAgain = github.composePost(parsed, { default: '/fallback.webp' }, parsed, parsed.filePath);
    assert.equal(github.parsePost(parsed.filePath, savedAgain.content, 'sha2', true).content, fixture.expectedBody, fixture.name);
  }
});

test('saving body never strips a metadata-looking Markdown block or code indentation', () => {
  const editor = require('../../source/admin/editor-tools.js');
  const bodies = ['---\ntitle: example syntax\n---\nBody', '    const code = 1;\n    second line\nlast line  '];
  for (const body of bodies) {
    const imported = editor.markdownImportReplacement({source: '# Heading\n' + body, title: ''});
    const saved = github.composePost({title: imported.title, date: '2026-09-23', content: imported.value}, {}, null, 'source/_posts/2026-09-23-body.md');
    const parsed = github.parsePost('source/_posts/2026-09-23-body.md', saved.content, 'sha', true);
    assert.equal(parsed.content, imported.value);
    const again = github.composePost(parsed, {}, parsed, parsed.filePath);
    assert.equal(github.parsePost(parsed.filePath, again.content, 'sha2', true).content, imported.value);
  }
});

test('editing metadata preserves literal replacement tokens', () => {
  const literal = "$& $' $` $$ $1";
  const source = '---\ntitle: Original\ndate: 2026-09-23\ncategories:\n  - First\n  - Second\ncustom: retained\n---\nBody';
  const existing = github.parsePost('source/_posts/2026-09-23-literal.md', source, 'sha', true);
  const saved = github.composePost({...existing, title: literal, category: literal}, {}, existing, existing.filePath);
  const parsed = github.parsePost(existing.filePath, saved.content, 'sha2', true);
  assert.equal(parsed.title, literal);
  assert.deepEqual(parsed.categories, [literal, 'Second']);
  assert.equal(parsed.content, 'Body');
  assert.match(saved.content, /^custom: retained$/m);
});

test('editing multiline titles and inline categories keeps valid metadata and extra categories', () => {
  const yaml = require('js-yaml');
  const source = '---\ntitle: >-\n  Original\n  multiline title\ndate: 2026-09-23\ncategories: [First, Second]\ncustom: |\n  retained text\n---\nBody';
  const existing = github.parsePost('source/_posts/2026-09-23-multiline.md', source, 'sha', true);
  assert.equal(existing.title, 'Original multiline title');
  assert.deepEqual(existing.categories, ['First', 'Second']);
  const saved = github.composePost({...existing, title: 'Renamed', category: 'Changed'}, {}, existing, existing.filePath);
  const block = /^---\n([\s\S]*?)\n---/.exec(saved.content)[1];
  const metadata = yaml.load(block);
  assert.equal(metadata.title, 'Renamed');
  assert.deepEqual(metadata.categories, ['Changed', 'Second']);
  assert.equal(metadata.custom, 'retained text\n');
  assert.equal(github.parsePost(existing.filePath, saved.content, 'sha2', true).content, 'Body');
});

test('editing anchored front matter keeps aliases valid and updates their values', () => {
  const yaml = require('js-yaml');
  for (const categories of ['categories: &labels.v1 [Essay, Notes]', 'categories: &labels.v1\n  - Essay\n  - Notes']) {
    const source = [
      '---',
      'title: &headline.v1 Original',
      'date: 2026-09-23',
      categories,
      'custom: { headline: *headline.v1, labels: *labels.v1 }',
      '---',
      'Body'
    ].join('\n');
    const existing = github.parsePost('source/_posts/2026-09-23-anchors.md', source, 'sha', true);
    const saved = github.composePost({ ...existing, title: 'Renamed', category: 'Changed' }, {}, existing, existing.filePath);
    const block = /^---\n([\s\S]*?)\n---/.exec(saved.content)[1];
    const metadata = yaml.load(block, { schema: yaml.JSON_SCHEMA });
    assert.equal(metadata.title, 'Renamed');
    assert.deepEqual(metadata.categories, ['Changed', 'Notes']);
    assert.deepEqual(metadata.custom, { headline: 'Renamed', labels: ['Changed', 'Notes'] });
  }
});

test("repository parsing accepts standard front matter with blank lines and comments", () => {
  const source = [
    "---",
    "# retained repository metadata",
    "title: Standard front matter",
    "",
    "description: |",
    "  first line",
    "",
    "  second line",
    "date: 2026-09-23 00:00:00",
    "---",
    "Body",
  ].join("\n");
  const parsed = github.parsePost("source/_posts/2026-09-23-standard.md", source, "sha", true);

  assert.equal(parsed.title, "Standard front matter");
  assert.equal(parsed.date, "2026-09-23 00:00:00");
  assert.equal(parsed.content, "Body");
});

test("new articles preserve an explicit publication time", () => {
  const composed = github.composePost({
    title: "Scheduled post",
    date: "2026-08-01 09:30:00",
    category: "随笔",
    content: "Body",
  }, { default: "/fallback.webp" }, null, "source/_posts/2026-08-01-scheduled-post.md");

  assert.match(composed.content, /^date: "2026-08-01 09:30:00"$/m);
  assert.match(composed.content, /^permalink: "\/2026\/08\/01\/scheduled-post\/"$/m);
});

test("editing an existing article preserves its original date scalar", () => {
  const existing = {
    date: "2026-07-23",
    category: "随笔",
    index_img: "/cover.webp",
  };
  const composed = github.composePost({
    title: "Existing post",
    date: "2026-07-23",
    category: "随笔",
    content: "Updated body",
  }, { default: "/fallback.webp" }, existing, "source/_posts/2026-07-23-existing-post.md");

  assert.match(composed.content, /^date: "2026-07-23"$/m);
  assert.doesNotMatch(composed.content, /^date: "2026-07-23 00:00:00"$/m);
  assert.doesNotMatch(composed.content, /^permalink:/m);
});

test("changing an existing article date uses timezone-stable midnight", () => {
  const existing = {
    date: "2026-07-23",
    category: "随笔",
    index_img: "/cover.webp",
  };
  const composed = github.composePost({
    title: "Rescheduled post",
    date: "2026-08-02",
    category: "随笔",
    content: "Updated body",
  }, { default: "/fallback.webp" }, existing, "source/_posts/2026-07-23-rescheduled-post.md");

  assert.match(composed.content, /^date: "2026-08-02 00:00:00"$/m);
  assert.match(composed.content, /^permalink: "\/2026\/08\/02\/rescheduled-post\/"$/m);
});

test("editing an explicit publication time on the same day uses the new time", () => {
  const existing = {
    date: "2026-08-01 08:00:00",
    category: "随笔",
    index_img: "/cover.webp",
  };
  const composed = github.composePost({
    title: "Rescheduled post",
    date: "2026-08-01 09:30:00",
    category: "随笔",
    content: "Updated body",
  }, { default: "/fallback.webp" }, existing, "source/_posts/2026-08-01-rescheduled-post.md");

  assert.match(composed.content, /^date: "2026-08-01 09:30:00"$/m);
  assert.doesNotMatch(composed.content, /^date: "2026-08-01 08:00:00"$/m);
  assert.doesNotMatch(composed.content, /^permalink:/m);
});

test("editing title or time preserves an existing explicit permalink", () => {
  const existing = {
    date: "2026-08-01 08:00:00",
    permalink: "/2026/07/31/stable-slug/",
    category: "随笔",
    index_img: "/cover.webp",
  };
  const composed = github.composePost({
    title: "Renamed post",
    date: "2026-08-01 09:30:00",
    category: "随笔",
    content: "Updated body",
  }, { default: "/fallback.webp" }, existing, "source/_posts/2026-08-01-file-slug.md");

  assert.match(composed.content, /^permalink: "\/2026\/07\/31\/stable-slug\/"$/m);
});

test("changing the calendar date updates only the date segments of an explicit permalink", () => {
  const existing = {
    date: "2026-08-01",
    permalink: "/2026/07/31/stable-slug/",
    category: "随笔",
    index_img: "/cover.webp",
  };
  const composed = github.composePost({
    title: "Renamed post",
    date: "2026-08-03",
    category: "随笔",
    content: "Updated body",
  }, { default: "/fallback.webp" }, existing, "source/_posts/2026-08-01-file-slug.md");

  assert.match(composed.content, /^permalink: "\/2026\/08\/03\/stable-slug\/"$/m);
});

test("post parsing exposes an optional explicit permalink", () => {
  const source = [
    "---",
    'title: "Pinned"',
    'date: "2026-08-01 00:00:00"',
    'permalink: "/2026/07/31/pinned/"',
    "---",
    "Body",
    "",
  ].join("\n");
  assert.equal(
    github.parsePost("source/_posts/2026-08-01-pinned.md", source, "sha").permalink,
    "/2026/07/31/pinned/",
  );
});

test("post parsing omits permalink for historical articles that do not define one", () => {
  const source = [
    "---",
    'title: "Historical"',
    'date: "2026-07-23"',
    "---",
    "Body",
    "",
  ].join("\n");
  const article = github.parsePost("source/_posts/2026-07-23-historical.md", source, "sha");
  assert.equal(Object.hasOwn(article, "permalink"), false);
});

test("quoted front matter scalars survive repeated parse and save cycles", () => {
  const source = [
    "---",
    'title: "A \\"quoted\\" \\\\ title"',
    'date: "2026-08-01 00:00:00"',
    "categories:",
    '  - "Essay"',
    'index_img: "/cover.webp"',
    "---",
    "Body",
    "",
  ].join("\n");
  const first = github.parsePost("source/_posts/2026-08-01-example.md", source, "sha", true);
  assert.equal(first.title, 'A "quoted" \\ title');

  const saved = github.composePost({ ...first, content: first.content }, { default: "/fallback.webp" }, first, first.filePath);
  const second = github.parsePost(first.filePath, saved.content, "sha-2", true);
  assert.equal(second.title, first.title);
  const savedAgain = github.composePost({ ...second, content: second.content }, { default: "/fallback.webp" }, second, second.filePath);
  assert.equal(savedAgain.content, saved.content);
});

test("editing a post preserves uncontrolled front matter and additional categories", () => {
  const source = [
    "---",
    'title: "Original"',
    'date: "2026-08-01 00:00:00"',
    'updated: "2026-08-01"',
    "categories:",
    '  - "Essay"',
    '  - "Personal"',
    "tags:",
    '  - "kept"',
    "custom:",
    "  nested: true",
    "sticky: 3",
    'index_img: "/cover.webp"',
    'old_id: "legacy-id"',
    'twikooPath: "/legacy/comments/"',
    "---",
    "Body",
    "",
  ].join("\n");
  const existing = github.parsePost("source/_posts/2026-08-01-original.md", source, "sha", true);
  assert.equal(Object.keys(existing).some((key) => /front/i.test(key)), false);

  const composed = github.composePost({
    ...existing,
    title: "Renamed",
    category: "Updated essay",
    content: "Updated body",
  }, { default: "/fallback.webp" }, existing, existing.filePath);

  for (const unchanged of [
    '  - "Personal"',
    'tags:\n  - "kept"',
    'custom:\n  nested: true',
    'sticky: 3',
    'old_id: "legacy-id"',
    'twikooPath: "/legacy/comments/"',
  ]) {
    assert.ok(composed.content.includes(unchanged), unchanged);
  }
  assert.match(composed.content, /^  - "Updated essay"$/m);
  assert.deepEqual(github.parsePost(existing.filePath, composed.content, "sha-2").categories, ["Updated essay", "Personal"]);
});

test("category cover lookup falls back only for a missing mapping file", async () => {
  await withRepoEnv(async () => {
    const originalFetch = global.fetch;
    try {
      global.fetch = async () => jsonResponse({ message: "Not Found" }, 404);
      assert.deepEqual(await github.readCoverMap(), { default: "/images/covers/defaults/fallback.webp" });

      global.fetch = async () => jsonResponse({ message: "server error" }, 500);
      await assert.rejects(github.readCoverMap(), (error) => error.status === 500);

      global.fetch = async () => githubFileResponse("not json", "sha");
      await assert.rejects(github.readCoverMap(), /cover map|JSON/i);

      global.fetch = async () => githubFileResponse("[]", "sha");
      await assert.rejects(github.readCoverMap(), /cover map|object/i);
    } finally {
      global.fetch = originalFetch;
    }
  });
});

test("admin browser requests stay on the same host, including login and logout", async () => {
  await withRepoEnv(async () => {
    const headers = { host: "aoiblog.top", origin: "https://aoiblog.top", "sec-fetch-site": "same-origin" };
    github.checkAdminOrigin({ headers });
    for (const other of [{ origin: "https://other.example" }, { origin: "null" }, { "sec-fetch-site": "same-site" }]) {
      for (const method of ["POST", "DELETE"]) {
        const res = mockResponse();
        await adminSession({ method, headers: { ...headers, ...other }, body: { token: "admin-secret" } }, res);
        assert.equal(res.statusCode, 403);
        assert.equal(res.headers["set-cookie"], undefined);
      }
    }
    const res = mockResponse();
    await adminSession({ method: "POST", headers, body: { token: "x".repeat(8200) } }, res);
    assert.equal(res.statusCode, 413);
    for (const body of ["null", "[]", [], "1"]) {
      await assert.rejects(github.readJsonBody({ body }), { status: 400 });
    }
  });
});

test("repository authorization failure does not invalidate a blog session", async t => {
  await withRepoEnv(async () => {
    t.mock.method(globalThis, "fetch", async (_, opts) => {
      assert.equal(opts.redirect, "error");
      assert.ok(opts.signal instanceof AbortSignal);
      return jsonResponse({ message: "private upstream detail" }, 401);
    });
    await assert.rejects(github.readTextFile("source/_posts/test.md"), e =>
      e.status === 502 && !e.message.includes("private upstream detail"));
  });
});

test("admin session status only confirms a session accepted by the editor", async () => {
  await withRepoEnv(async () => {
    for (const [scope, expected] of [["personal", 401], ["admin", 200]]) {
      const session = github.createAdminSession("admin-secret", Date.now(), scope);
      const res = mockResponse();
      await adminSession({ method: "GET", headers: { cookie: `aoiblog_admin_session=${session}` } }, res);
      assert.equal(res.statusCode, expected);
    }
  });
});

test("settings detect stale editor versions across both files and return the saved version", async t => {
  await withRepoEnv(async () => {
    const headers = { cookie: `aoiblog_admin_session=${github.createAdminSession("admin-secret")}` };
    const cli = { authorization: "Bearer admin-secret" };
    const settings = { title: "Next" };
    const call = async (method, body, auth = headers) => {
      const res = mockResponse();
      await adminSettings({ method, headers: auth, body }, res);
      return res;
    };
    let site = 'title: "Old"\n';
    let fluid = 'footer:\n  content: "Old"\n';
    let updates = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/contents/_config.yml")) return githubFileResponse(site, "site");
      if (path.endsWith("/contents/_config.fluid.yml")) return githubFileResponse(fluid, "fluid");
      if (path.endsWith("/git/ref/heads/main")) return jsonResponse({ object: { sha: "head" } });
      if (path.endsWith("/git/commits/head")) return jsonResponse({ tree: { sha: "base" } });
      if (path.endsWith("/git/trees/base")) return jsonResponse({ tree: [
        { path: "_config.yml", type: "blob", sha: "site" },
        { path: "_config.fluid.yml", type: "blob", sha: "fluid" },
      ] });
      if (path.endsWith("/git/blobs")) return jsonResponse({ sha: "new-blob" });
      if (path.endsWith("/git/trees")) return jsonResponse({ sha: "new-tree" });
      if (path.endsWith("/git/commits")) return jsonResponse({ sha: "new-commit" });
      if (path.endsWith("/git/refs/heads/main")) {
        updates++;
        site = 'title: "Next"\n';
        return jsonResponse({ object: { sha: "new-commit" } });
      }
      throw new Error("unexpected GitHub request");
    });

    const original = (await call("GET")).body.data.version;
    assert.equal(typeof original, "string");
    assert.ok(original);
    assert.equal((await call("POST", { settings })).statusCode, 409);
    fluid = 'footer:\n  content: "Updated"\n';
    assert.equal((await call("POST", { settings, version: original })).statusCode, 409);
    assert.equal((await call("POST", { settings, version: original }, cli)).statusCode, 409);
    assert.equal(updates, 0);

    const { version } = (await call("GET")).body.data;
    const saved = await call("POST", { settings, version });
    assert.equal(saved.statusCode, 200);
    assert.notEqual(saved.body.data.version, version);
    assert.equal(saved.body.data.version, (await call("GET")).body.data.version);
    assert.equal((await call("POST", { settings, version })).statusCode, 409);
    assert.equal((await call("POST", { settings }, cli)).statusCode, 200);
    assert.equal(updates, 1);
  });
});

test("GitHub content writes require an explicit revision before reporting success", async t => {
  await withRepoEnv(async () => {
    let result = {};
    t.mock.method(globalThis, "fetch", async () => jsonResponse(result));
    await assert.rejects(github.putTextFile("post.md", "body", "save"), { status: 502 });
    result = { content: { sha: "  " } };
    await assert.rejects(github.putBase64File("image.png", "AA==", "upload"), { status: 502 });
    result = { content: null };
    await assert.rejects(github.deleteFile("post.md", "delete", "old"), { status: 502 });
    result = { content: null, commit: { sha: "next" } };
    await github.deleteFile("post.md", "delete", "old");
  });
});

test("article saves reject omitted or non-text bodies without modifying existing content", async t => {
  await withRepoEnv(async () => {
    const fetch = t.mock.method(globalThis, "fetch", async () => jsonResponse({}));
    for (const content of [undefined, null, [], 1]) {
      const res = mockResponse();
      await adminArticles({
        method: "POST", headers: { authorization: "Bearer admin-secret" },
        body: { article: { filePath: "source/_posts/post.md", sha: "current", title: "Edited", content } },
      }, res);
      assert.equal(res.statusCode, 400);
    }
    assert.equal(fetch.mock.callCount(), 0);
  });
});

test("cover URLs must be unambiguous and contain no embedded credentials", () => {
  for (const value of ["https://:443/", "https:///missing-host", "https://user@images.example/cover.png",
    "/\\images.example/cover.png", "/images/folder\tname.jpg"]) {
    assert.throws(() => github.validateCoverUrl(value), { status: 400 });
  }
  assert.equal(github.validateCoverUrl("/images/a b.png"), "/images/a b.png");
});

test("an explicit empty authorization header never falls back to the admin cookie", async () => {
  await withRepoEnv(() => {
    const cookie = `aoiblog_admin_session=${github.createAdminSession("admin-secret")}`;
    assert.throws(() => github.requireAdminWrite({ headers: { cookie, authorization: "" } }), { status: 401 });
  });
});

test("unexpected errors cannot expose internal messages, status or retry headers", () => {
  const res = mockResponse();
  github.sendError(res, Object.assign(new Error("internal detail"), { status: 503, retryAfter: 5 }));
  assert.equal(res.statusCode, 500);
  assert.equal(res.headers["retry-after"], undefined);
  assert.deepEqual(res.body, { success: false, error: "Request failed" });
});

test("image signatures must match exactly and MIME type case is insignificant", async t => {
  await withRepoEnv(async () => {
    const calls = t.mock.method(globalThis, "fetch", async (_, options) =>
      jsonResponse(options.method === "GET" ? [] : { content: { sha: "saved" } }));
    for (const [type, signature] of [["GIF", "GIF89a"], ["WEBP", "RIFF0000WEBP"]]) {
      const upload = async bytes => {
        const res = mockResponse();
        await adminUpload({ method: "POST", headers: { authorization: "Bearer admin-secret" },
          body: { dataUrl: `data:image/${type};base64,${bytes.toString("base64")}` } }, res);
        return res.statusCode;
      };
      const bytes = Buffer.from(signature);
      assert.equal(await upload(bytes), 200);
      bytes[0] += 128;
      assert.equal(await upload(bytes), 400);
    }
    assert.equal(calls.mock.callCount(), 4);
  });
});

test("settings refuse non-text values and control characters", () => {
  for (const title of [null, [], {}, "\u0001", "\t"]) {
    assert.throws(() => adminSettings._test.validateSettings({ title }), { status: 400 });
  }
});

test("atomic settings changes require confirmed revisions at each Git write", async t => {
  await withRepoEnv(async () => {
    let responses;
    t.mock.method(globalThis, "fetch", async () => jsonResponse(responses.shift()));
    const complete = [
      { object: { sha: "head" } }, { tree: { sha: "tree" } },
      { tree: [{ path: "_config.yml", type: "blob", sha: "old" }] },
      { sha: "blob" }, { sha: "new-tree" }, { sha: "new-commit" }, { object: { sha: "new-commit" } },
    ];
    for (const [index, invalid] of [
      [0, {}], [1, {}], [2, { ...complete[2], truncated: true }], [3, { sha: null }],
      [4, {}], [5, {}], [6, { object: { sha: "other" } }],
    ]) {
      responses = complete.with(index, invalid);
      await assert.rejects(github.putTextFilesAtomic([{ path: "_config.yml", content: "title: Next" }],
        "update settings", { expectedFiles: [{ path: "_config.yml", sha: "old" }] }), { status: 502 });
      assert.equal(responses.length, complete.length - index - 1);
    }
  });
});
