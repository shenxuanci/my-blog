/* global CONFIG, jQuery */
(() => {
  'use strict';
  const input = document.getElementById('local-search-input');
  const result = document.getElementById('local-search-result');
  const modal = jQuery('#modalSearch');
  if (!input || !result) return;

  let entries;
  let loading = false;

  function parseEntries(xml) {
    const template = document.createElement('template');
    const items = [];
    for (const entry of xml.querySelectorAll('entry')) {
      const value = tag => entry.querySelector(tag)?.textContent.trim() || '';
      const url = value('url');
      if (!/^\/(?!\/)/.test(url) || /[\\\u0000-\u001f]/.test(url)) continue;
      const title = value('title') || 'Untitled';
      // Decode the index's HTML in an inert template. Only plain text reaches the page.
      template.innerHTML = value('content');
      const text = template.content.textContent.trim();
      items.push({ url, title, text, search: (title + '\n' + text).toLowerCase(), lower: text.toLowerCase() });
    }
    return items;
  }

  function highlight(item, words) {
    const start = Math.max(0, item.lower.indexOf(words[0]) - 20);
    const excerpt = item.text.slice(start, start + 100);
    const lower = excerpt.toLowerCase();
    const paragraph = document.createElement('p');
    paragraph.className = 'search-list-content';
    let cursor = 0;
    for (let pos = 0; pos < excerpt.length;) {
      const word = words.find(term => lower.startsWith(term, pos));
      if (!word) { pos++; continue; }
      const mark = document.createElement('span');
      mark.className = 'search-word';
      mark.textContent = excerpt.slice(pos, pos + word.length);
      paragraph.append(excerpt.slice(cursor, pos), mark);
      pos += word.length;
      cursor = pos;
    }
    paragraph.append(excerpt.slice(cursor) + '...');
    return paragraph;
  }

  function render() {
    if (!entries) return;
    result.replaceChildren();
    input.classList.remove('valid', 'invalid');
    const words = input.value.toLowerCase().split(/[\s-]+/).filter(Boolean);
    if (!words.length) return;
    for (const item of entries) {
      if (!words.every(word => item.search.includes(word))) continue;
      const link = document.createElement('a');
      link.className = 'list-group-item list-group-item-action font-weight-bolder search-list-title';
      link.href = item.url;
      link.textContent = item.title;
      result.append(link, highlight(item, words));
    }
    input.classList.add(result.childElementCount ? 'valid' : 'invalid');
  }

  input.addEventListener('input', render);
  modal.on('show.bs.modal', () => {
    if (entries || loading) return;
    loading = true;
    result.innerHTML = '<div class="m-auto text-center"><div class="spinner-border" role="status"><span class="sr-only">Loading...</span></div><br>Loading...</div>';
    jQuery.ajax({ url: CONFIG.search_path || '/local-search.xml', dataType: 'xml' })
      .done(xml => { entries = parseEntries(xml); render(); })
      .fail(() => { result.replaceChildren(); input.classList.add('invalid'); })
      .always(() => { loading = false; });
  });
  modal.on('shown.bs.modal', () => input.focus());
  modal.on('hidden.bs.modal', () => {
    input.value = '';
    input.classList.remove('valid', 'invalid');
    result.replaceChildren();
  });
})();
