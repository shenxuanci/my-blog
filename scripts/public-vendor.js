/* global hexo */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Fluid also supplies js/local-search.js. Give the local implementation
// deterministic precedence regardless of theme and project asset load order.
hexo.extend.filter.register('after_generate', () => {
  hexo.route.set('js/local-search.js', fs.readFileSync(path.join(hexo.source_dir, 'js/local-search.js')));
});

// Keep Fluid's filenames while serving the exact npm-locked versions locally.
const vendors = {
  clipboard: ['dist/clipboard.min.js', 'LICENSE'],
  'github-markdown-css': ['github-markdown.css', 'license'],
  'hint.css': ['hint.min.css', 'LICENSE'],
  jquery: ['dist/jquery.min.js', 'LICENSE.txt'],
  bootstrap: ['dist/js/bootstrap.min.js', 'dist/css/bootstrap.min.css', 'LICENSE'],
  nprogress: ['nprogress.js', 'nprogress.css', 'License.md'],
  'typed.js': ['lib/typed.min.js', 'LICENSE.txt'],
  'anchor-js': ['anchor.min.js', 'LICENSE'],
  '@fancyapps/fancybox': ['dist/jquery.fancybox.min.js', 'dist/jquery.fancybox.min.css', 'README.md'],
  tocbot: ['dist/tocbot.min.js', 'LICENSE']
};

hexo.extend.generator.register('public-vendor', () => Object.entries(vendors).flatMap(([name, files]) => {
  const dir = path.join(hexo.base_dir, 'node_modules', name);
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const alias = name === '@fancyapps/fancybox' ? 'fancybox' : name;
  const prefix = '/vendor/' + alias + '/' + version + '/';
  const key = { 'github-markdown-css': 'github_markdown', 'hint.css': 'hint', 'typed.js': 'typed', 'anchor-js': 'anchor' }[alias] || alias;
  if (hexo.theme.config.static_prefix[key] !== prefix) throw new Error('Check Fluid asset version: ' + name);
  return files.map(file => {
    const output = file.replace('github-markdown.css', 'github-markdown.min.css').replace(/^(dist|lib)\//, '').replace(/^nprogress\./, 'nprogress.min.');
    return { path: prefix.slice(1) + output, data: fs.readFileSync(path.join(dir, file)) };
  });
}));
