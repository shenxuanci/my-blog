import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const tools = require("../source/admin/comment-tools.js");
const tick = () => new Promise(resolve => setImmediate(resolve));

async function openAdmin(t, fetch) {
  const html = await readFile(new URL("../source/admin/index.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://aoiblog.top/admin/" });
  t.after(() => dom.window.close());
  const { window } = dom;
  // The unrelated cover editor checks WebP support during startup.
  window.HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,";
  const el = id => window.document.getElementById(id);
  window.fetch = fetch;
  for (const script of window.document.scripts) {
    // Hexo generates this script from published posts. This fixture has none.
    if (script.getAttribute("src") === "/js/post-links.js") {
      window.AoiPostLinks = { legacy: {}, aliases: {} };
      continue;
    }
    window.eval(script.src ? await readFile(new URL("../source" + new URL(script.src).pathname, import.meta.url), "utf8")
      : script.textContent);
  }
  await tick();
  return { window, el };
}

test("only an explicitly authenticated startup response opens the admin", async t => {
  for (const response of [null, new Response("static"), Response.json({ success: true }),
    Response.json({ success: false, data: { authenticated: true } }),
    Response.json({ success: true, data: { authenticated: false } })]) {
    const requests = [];
    const { el } = await openAdmin(t, async url => {
      requests.push(url);
      if (!response) throw new Error("offline");
      return response;
    });
    assert.deepEqual(requests, ["/api/adminSession"]);
    assert.ok(el("adminView").classList.contains("hidden"));
    assert.ok(!el("loginView").classList.contains("hidden"));
  }
});

test("a slow startup response cannot override a later login attempt", async t => {
  const startup = Promise.withResolvers();
  const login = Promise.withResolvers();
  const requests = [];
  const { window, el } = await openAdmin(t, async (url, options) => {
    requests.push({ url, options });
    return options.method === "POST" ? login.promise : startup.promise;
  });
  el("adminToken").value = "test";
  el("loginForm").dispatchEvent(new window.Event("submit"));
  assert.equal(el("adminToken").value, "");
  login.resolve(Response.json({ success: false, error: "Unauthorized" }, { status: 401 }));
  await tick();
  startup.resolve(Response.json({ success: true, data: { authenticated: true } }));
  await tick();
  assert.equal(requests.length, 2);
  for (const { url, options } of requests) {
    assert.equal(url, "/api/adminSession");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "error");
  }
  assert.ok(el("adminView").classList.contains("hidden"));
  assert.match(el("loginStatus").textContent, /口令错误/);
});

test("unconfirmed article saves and failed logout keep the current draft", async t => {
  let response;
  const requests = [];
  const { window, el } = await openAdmin(t, async (url, options) => {
    requests.push({ url, options });
    if (options.method) return response;
    return Response.json({ success: true, data: url === "/api/adminSession"
      ? { authenticated: true } : url.endsWith("categories") ? { categories: ["Essay"] } : [] });
  });
  assert.ok(!el("adminView").classList.contains("hidden"));
  el("newPostBtn").click();
  el("title").value = "Draft";
  el("content").value = "Still editing";
  for (response of [new Response("static"), Response.json({ data: {} }), Response.json({ success: true, data: {} })]) {
    el("editorForm").dispatchEvent(new window.Event("submit"));
    await tick();
    assert.equal(requests.at(-1).url, "/api/adminArticles");
    assert.equal(requests.at(-1).options.redirect, "error");
    assert.equal(window.storedDraft()?.content, "Still editing");
    assert.doesNotMatch(el("editorStatus").textContent, /已提交/);
  }
  window.confirm = () => true;
  response = new Response("static");
  el("logoutBtn").click();
  await tick();
  assert.equal(requests.at(-1).options.method, "DELETE");
  assert.ok(!el("adminView").classList.contains("hidden"));
  assert.equal(window.storedDraft()?.content, "Still editing");
  response = Response.json({ success: true });
  el("logoutBtn").click();
  await tick();
  assert.ok(el("adminView").classList.contains("hidden"));
  assert.equal(window.storedDraft(), null);
  assert.equal(el("content").value, "");
  assert.equal(window.hasUnsavedArticle(), false);
});

test("settings retain local edits on conflict and send the version last read or saved", async t => {
  let current = { title: "Old", nav: {}, version: "first" };
  const writes = [];
  const { window, el } = await openAdmin(t, async (url, options) => {
    if (url === "/api/adminSession") return { ok: false };
    if (url !== "/api/adminSettings") throw new Error("Unexpected endpoint");
    if (options.method === "POST") {
      const payload = JSON.parse(options.body);
      writes.push(payload);
      if (payload.version !== current.version) {
        return Response.json({ success: false, error: "Conflict" }, { status: 409 });
      }
      current = { ...payload.settings, version: "saved" };
    }
    return Response.json({ success: true, data: current });
  });
  window.showAdmin();
  el("settingsViewBtn").click();
  await tick();
  const save = async () => {
    el("settingsForm").dispatchEvent(new window.Event("submit"));
    await tick();
  };
  current = { title: "Edited elsewhere", nav: {}, version: "second" };
  el("settingTitle").value = "Local changes";
  await save();
  assert.equal(writes[0].version, "first");
  assert.equal(writes[0].settings.title, "Local changes");
  assert.match(el("settingsStatus").textContent, /Conflict/);
  window.confirm = () => false;
  el("refreshBtn").click();
  await tick();
  assert.equal(el("settingTitle").value, "Local changes");
  window.confirm = () => true;
  el("reloadSettingsBtn").click();
  await tick();
  assert.equal(el("settingTitle").value, "Edited elsewhere");
  el("settingTitle").value = "Merged";
  await save();
  assert.equal(el("settingTitle").value, "Merged");
  await save();
  assert.deepEqual(writes.map(write => write.version), ["first", "second", "saved"]);
});

test("edits made while publishing keep the newly returned article version", async t => {
  const pending = Promise.withResolvers();
  const { window, el } = await openAdmin(t, async (url, options) => {
    if (url === "/api/adminSession") return { ok: false };
    if (options.method === "POST") return pending.promise;
    return Response.json({ success: true, data: url.endsWith("categories") ? { categories: [] } : [] });
  });
  window.showAdmin();
  el("newPostBtn").click();
  el("title").value = "Draft";
  el("content").value = "Submitted";
  const saved = { ...window.articleFormValues(), filePath: "source/_posts/2026-03-20-draft.md", sha: "new" };
  el("editorForm").dispatchEvent(new window.Event("submit"));
  el("content").value = "Next edit";
  pending.resolve(Response.json({ success: true, data: saved }));
  await tick();
  assert.equal(el("content").value, "Next edit");
  assert.equal(window.storedDraft()?.content, "Next edit");
  assert.equal(window.storedDraft().filePath, saved.filePath);
  assert.equal(window.storedDraft().sha, saved.sha);
});

const original = { filePath: "source/_posts/2026-01-01-first.md", sha: "first", title: "First", content: "Body" };
const success = data => Response.json({ success: true, data });
const cover = { path: "source/images/covers/custom/first.gif", url: "/images/covers/custom/first.gif" };

function selectFile(window, input, file) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new window.Event("change"));
}

test("a delayed delete, upload or import cannot change another article", async t => {
  const pending = Promise.withResolvers();
  let uploads = 0;
  const { window, el } = await openAdmin(t, async (url, options) => {
    if (url === "/api/adminSession") return { ok: false };
    if (url === "/api/adminUpload") { uploads++; await pending.promise; return success(cover); }
    if (options.method === "DELETE") { await pending.promise; return success(); }
    return success(url.endsWith("categories") ? {} : []);
  });
  window.showAdmin();
  window.showEditor(original);
  window.confirm = () => true;
  window.readFileAsDataUrl = async () => "data:image/gif;base64,R0lGODlh";
  selectFile(window, el("coverFile"), { name: "first.gif" });
  selectFile(window, el("markdownFile"), { text: () => pending.promise });
  await tick();
  assert.equal(uploads, 1);
  el("deleteBtn").click();
  el("newPostBtn").click();
  el("content").value = "Next article";
  window.persistDraftNow();
  const previousCover = el("coverUrl").value;
  pending.resolve("First article");
  await tick();
  assert.equal(el("coverUrl").value, previousCover);
  assert.equal(el("content").value, "Next article");
  assert.equal(window.storedDraft()?.content, "Next article");
  assert.ok(!el("editorForm").classList.contains("hidden"));
});

test("an upload can finish after saving a revision of the same article", async t => {
  const pending = Promise.withResolvers();
  const { window, el } = await openAdmin(t, async (url, options) => {
    if (url === "/api/adminSession") return { ok: false };
    if (url === "/api/adminUpload") return pending.promise;
    if (options.method === "POST") return success({ ...original, sha: "saved" });
    return success(url.endsWith("categories") ? {} : []);
  });
  window.showAdmin();
  window.showEditor(original);
  window.readFileAsDataUrl = async () => "data:image/gif;base64,R0lGODlh";
  selectFile(window, el("coverFile"), { name: "first.gif" });
  el("editorForm").dispatchEvent(new window.Event("submit"));
  await tick();
  pending.resolve(success(cover));
  await tick();
  assert.equal(el("coverUrl").value, cover.url);
  assert.equal(window.articleFormValues().sha, "saved");
  assert.ok(window.hasUnsavedArticle());
});

test("logout releases cached settings and ignores outstanding draft recovery", async t => {
  const pending = Promise.withResolvers();
  let title = "Old";
  const { window, el } = await openAdmin(t, async (url, options) => {
    if (url === "/api/adminSession") return options.method === "DELETE" ? success() : { ok: false };
    if (url === "/api/adminSettings") return success({ title, version: title, nav: {} });
    return pending.promise;
  });
  window.showAdmin();
  await window.showSettingsView();
  assert.equal(el("settingTitle").value, title);
  window.showPostsView();
  window.showEditor(original);
  el("content").value = "Draft";
  window.persistDraftNow();
  window.closeEditor();
  const restoring = window.restoreSessionDraft();
  el("logoutBtn").click();
  await tick();
  pending.resolve(success(original));
  await restoring;
  assert.ok(el("restoreDraftBtn").classList.contains("hidden"));
  assert.equal(window.storedDraft(), null);
  title = "New";
  window.showAdmin();
  await window.showSettingsView();
  assert.equal(el("settingTitle").value, title);
});

test("login distinguishes authentication errors from unavailable services and rate limits", async t => {
  let response;
  let requests = 0;
  const { window, el } = await openAdmin(t, async (_, options) => {
    if (options?.method !== "POST") return { ok: false };
    requests++;
    if (!response) throw new Error("network");
    return response;
  });
  for (const [status, body, expected] of [
    [401, '{"success":false,"error":"Unauthorized"}', /后台口令错误/],
    [401, "proxy", /响应异常/], [200, "<html>", /响应异常/],
    [200, '{"success":true}', /响应异常/], [429, "", /60 秒/],
    [403, "", /访问权限/], [404, "", /正式站点/], [405, "", /正式站点/],
    [501, "", /正式站点/], [500, "", /服务暂不可用/], [0, "", /检查网络/]
  ]) {
    response = status && new Response(body, { status, headers: { "Retry-After": "60" } });
    const before = requests;
    el("adminToken").value = "test";
    for (let i = 0; i < 2; i++) el("loginForm").dispatchEvent(new window.Event("submit"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, before + 1);
    assert.match(el("loginStatus").textContent, expected);
    assert.equal(el("adminToken").value, "");
  }
});

test("protection suggestions stay local until saved and logout clears the draft", async t => {
  const writes = [];
  const { window, el } = await openAdmin(t, async (url, options) => {
    if (url === "/api/adminSession") return { ok: false };
    assert.equal(url, "/api/adminComments?view=protection");
    const body = options.body && JSON.parse(options.body);
    if (body) writes.push(body);
    return Response.json({ success: true, data: { words: body?.words || ["existing"] } });
  });
  assert.equal(el("reviewWords").value, "");
  const toggled = () => new Promise(resolve => el("commentProtection").addEventListener("toggle", resolve, { once: true }));
  const opened = toggled();
  el("commentProtection").open = true;
  await opened;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el("reviewWords").value, "existing");
  assert.match(el("protectionState").textContent, /未验证/);
  el("suggestReviewWords").click();
  el("suggestReviewWords").click();
  assert.equal(writes.length, 0);
  el("saveReviewWords").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].previous, ["existing"]);
  assert.deepEqual(writes[0].words, ["existing", "host.mw", "一个集网站托管、虚拟机和云电脑于一体的自托管管理平台"]);
  assert.match(el("protectionMessage").textContent, /已保存/);
  const closed = toggled();
  window.showLogin();
  await closed;
  assert.equal(el("reviewWords").value, "");
  assert.equal(el("commentProtection").open, false);
});

test("comment read state recovers from corruption and toggles one item", () => {
  assert.deepEqual(tools.parseReadState("broken"), { version: 1, items: {} });
  assert.deepEqual(tools.parseReadState('{"version":2,"items":{}}'), { version: 1, items: {} });

  const read = tools.markRead({ version: 1, items: {} }, "comment_1", 1234);
  assert.equal(read.items.comment_1, 1234);
  assert.deepEqual(tools.readIds(read), ["comment_1"]);
  const unread = tools.markUnread(read, "comment_1");
  assert.deepEqual(unread, { version: 1, items: {} });
  assert.equal(read.items.comment_1, 1234, "helpers must not mutate caller state");
});

test("comment read state keeps the newest 5000 entries", () => {
  const items = {};
  for (let index = 0; index < 5001; index += 1) items[`comment_${index}`] = index + 1;
  const state = tools.parseReadState(JSON.stringify({ version: 1, items }));
  assert.equal(Object.keys(state.items).length, 5000);
  assert.equal(Object.hasOwn(state.items, "comment_0"), false);
  assert.equal(state.items.comment_5000, 5001);
});

test("comment paths map through legacy Twikoo paths, permalinks, and the guestbook", () => {
  const articles = [
    {
      filePath: "source/_posts/2026-03-20-old-post.md",
      date: "2026-03-20 00:00:00",
      title: "Old post",
      twikooPath: "article_legacy"
    },
    {
      filePath: "source/_posts/2026-08-01-new-post.md",
      date: "2026-08-01 00:00:00",
      title: "New post",
      permalink: "/2026/08/01/new-post/"
    }
  ];
  const index = tools.buildArticleIndex(articles);

  assert.deepEqual(tools.resolveCommentTarget({ id: "abc_1", path: "article_legacy" }, index), {
    label: "Old post",
    url: "/2026/03/20/old-post/#abc_1"
  });
  assert.deepEqual(tools.resolveCommentTarget({ id: "abc_2", path: "/2026/08/01/new-post/" }, index), {
    label: "New post",
    url: "/2026/08/01/new-post/#abc_2"
  });
  assert.deepEqual(tools.resolveCommentTarget({ id: "abc_3", path: "/" }, index), {
    label: "留言板",
    url: "/guestbook/#abc_3"
  });
  assert.deepEqual(tools.resolveCommentTarget({ id: "abc_4", path: "unknown" }, index), {
    label: "unknown",
    url: ""
  });
});

test("comment targets follow built post URLs and preserve explicit permalinks", () => {
  const index = tools.buildArticleIndex([
    { filePath: "source/_posts/2026-04-01-sql.md", date: "2026-04-01", title: "SQL", twikooPath: "article_sql" },
    { filePath: "source/_posts/2026-04-01-fixed.md", permalink: "/2026/04/01/fixed/", title: "Fixed" },
  ], {
    "/2026/04/01/sql/": "/2026/03/31/sql/",
    "/2026/04/01/fixed/": "/2026/03/31/fixed/",
  });
  for (const path of ["article_sql", "/2026/04/01/sql/", "/2026/03/31/sql/"]) {
    assert.deepEqual(tools.resolveCommentTarget({ path, id: "reply" }, index),
      { label: "SQL", url: "/2026/03/31/sql/#reply" });
  }
  assert.equal(index["/2026/04/01/fixed/"].path, "/2026/04/01/fixed/");
});

test("comment pagination clamps to the last available page", () => {
  assert.equal(tools.commentPageForTotal(3, 20, 39), 2);
  assert.equal(tools.commentPageForTotal(2, 20, 0), 1);
  assert.equal(tools.commentPageForTotal(1, 20, 100), 1);
});

test("admin comment UI is lazy, uses safe DOM rendering, and loads its helper", async () => {
  const html = await readFile(new URL("../source/admin/index.html", import.meta.url), "utf8");
  assert.match(html, /id="commentsViewBtn"[^>]*>评论管理</);
  assert.match(html, /id="commentsView"[^>]*class="[^\"]*hidden/);
  assert.match(html, /<script src="\/admin\/comment-tools\.js"><\/script>/);
  assert.ok(html.indexOf('src="/js/post-links.js"') >= 0);
  assert.match(html, /function renderComments\(\)/);
  assert.match(html, /commentText\.textContent\s*=\s*comment\.text/);
  assert.doesNotMatch(html, /comment(?:Text|Content)\.innerHTML\s*=/);
  assert.match(html, /referrerPolicy\s*=\s*'no-referrer'/);
  assert.match(html, /link\.rel\s*=\s*'noopener noreferrer'/);
  const viewOriginalHandler = /link\.addEventListener\('click', \(\) => \{([\s\S]*?)\n\s{10}\}\);/.exec(html)?.[1] || "";
  assert.match(viewOriginalHandler, /state\.comments\.read === 'unread'/);
  assert.match(viewOriginalHandler, /loadComments\(\)/);
  assert.match(html, /async function showCommentsView\(\)[\s\S]*loadComments/);
  assert.match(html, /requestId:\s*0/);
  assert.match(html, /const requestId = \+\+state\.comments\.requestId/);
  assert.match(html, /requestId !== state\.comments\.requestId/);
  assert.match(html, /commentTools\.commentPageForTotal/);
});
