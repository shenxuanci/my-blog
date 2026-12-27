/* global hexo */
'use strict';

// Old bookmarks and comment links use the filename date. On UTC builders
// Hexo can render the same post under the previous day. Keep its actual URL.
hexo.extend.filter.register('after_generate', () => {
  const routes = new Set(hexo.route.list());
  const legacy = Object.create(null);
  const aliases = Object.create(null);
  hexo.locals.get('posts').forEach(post => {
    const target = /^\/?(\d{4}\/\d{2}\/\d{2}\/([a-zA-Z0-9_-]+)\/)$/.exec(post.path);
    if (!target || !routes.has(target[1] + 'index.html')) return;
    const url = '/' + target[1];
    if (typeof post.old_id === 'string' && /^article_[a-zA-Z0-9_-]+$/.test(post.old_id)) {
      if (Object.hasOwn(legacy, post.old_id)) throw new Error('Duplicate legacy article ID');
      legacy[post.old_id] = url;
    }

    if (post.__permalink) return;
    const source = /^_posts\/(\d{4})-(\d{2})-(\d{2})-([a-zA-Z0-9_-]+)\.md$/.exec(post.source);
    if (!source || source[4] !== target[2]) return;
    const alias = source.slice(1).join('/') + '/';
    if (routes.has(alias + 'index.html')) return;

    aliases['/' + alias] = url;
    hexo.route.set(alias + 'index.html', `<!doctype html>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<link rel="canonical" href="${url}">
<script>location.replace("${url}" + location.search + location.hash)</script>
<noscript><meta http-equiv="refresh" content="0;url=${url}"></noscript>`);
  });
  // Only public, generated article URLs and validated legacy IDs enter this file.
  hexo.route.set('js/post-links.js', 'window.AoiPostLinks = ' + JSON.stringify({ legacy, aliases }) + ';');
});
