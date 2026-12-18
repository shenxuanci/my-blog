/* global hexo */
const renderChangelog = require('../source/admin/changelog-view');

hexo.extend.generator.register('changelog', locals => ({
  path: 'changelog/index.html',
  layout: 'page',
  data: {
    title: '更新日志',
    layout: 'page',
    // Fluid checks is_page() before reading the comments flag.
    __page: true,
    comments: false,
    content: renderChangelog(locals.data.changelog)
  }
}));

hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (locals?.page?.path !== 'changelog/index.html') return html;
  return html.replace('</head>', '<link rel="stylesheet" href="/css/changelog.css"></head>');
});
