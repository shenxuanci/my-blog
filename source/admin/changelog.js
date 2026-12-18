/* global renderChangelog */
function createChangelogEditor(api) {
  const el = name => document.getElementById('log' + name);
  const message = text => { el('Message').textContent = text; };
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const prefix = 'aoiblog:changelog:';
  const blank = () => ({ type: '新增', text: '' });
  let date;
  let session = new AbortController();
  let days = {};
  let sha;
  let rows = [];
  let busy = false;
  let conflict = false;
  let unsaved = false;
  let draftSnapshot;
  let restored = false;
  const { validLogDate, validLogRows, validLogDays } = renderChangelog;

  function storage(action) {
    try {
      return action(localStorage);
    } catch {
      message('无法访问浏览器草稿，请复制内容备份后再离开。');
      return undefined;
    }
  }

  function history() {
    const drafts = storage(store => Object.keys(store)
      .filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)).filter(validLogDate)) || [];
    const dates = new Set([...Object.keys(days), ...drafts, date]);
    el('History').replaceChildren(...[...dates].sort().reverse().map(day =>
      new Option(day + (drafts.includes(day) ? ' · 草稿' : '') +
        (days[day] ? ' · ' + days[day].length + ' 条' : ''), day)));
    el('History').value = date;
  }

  function resetPreview() {
    el('Preview').replaceChildren();
    el('Publish').disabled = true;
  }

  // Other tabs may have saved a different draft while a request was in flight.
  function updateDraft(value) {
    return storage(store => {
      const key = prefix + date;
      if (store.getItem(key) !== draftSnapshot) {
        message('其他标签页已修改草稿。请复制当前内容，刷新后核对。');
        return false;
      }
      if (value === null) store.removeItem(key);
      else store.setItem(key, value);
      draftSnapshot = value;
      restored = true;
      return true;
    });
  }

  function changed() {
    resetPreview();
    message(conflict ? '草稿已保存，请刷新后核对远端日志。' : '草稿已保存到当前浏览器。');
    if (!restored && draftSnapshot && (unsaved || !confirm('已有未恢复的草稿，确认用当前编辑内容替换？'))) {
      unsaved = true;
      message('未覆盖原草稿。当前修改尚未保存。');
      return;
    }
    const wasEmpty = !draftSnapshot;
    unsaved = !updateDraft(JSON.stringify({ rows, base: days[date] || [] }));
    if (wasEmpty && !unsaved) history();
  }

  function draw() {
    el('Rows').replaceChildren(...rows.map((row, i) => {
      const node = document.createElement('div');
      node.className = 'log-row';
      node.innerHTML = `<select aria-label="第 ${i + 1} 条类型"><option>新增</option><option>优化</option><option>修复</option></select>
        <input aria-label="第 ${i + 1} 条内容" placeholder="填写更新内容">
        <div><button class="secondary">上移</button> <button class="secondary">下移</button> <button class="secondary">删除</button></div>`;
      const select = node.querySelector('select');
      const input = node.querySelector('input');
      select.value = row.type;
      input.value = row.text;
      select.onchange = () => { row.type = select.value; changed(); };
      input.oninput = () => { row.text = input.value; changed(); };
      const [up, down, remove] = node.querySelectorAll('button');
      up.disabled = !i;
      down.disabled = i === rows.length - 1;
      function move(offset) {
        rows.splice(i, 1);
        if (offset) rows.splice(i + offset, 0, row);
        if (!rows.length) rows.push(blank());
        draw();
        changed();
      }
      up.onclick = () => move(-1);
      down.onclick = () => move(1);
      remove.onclick = () => move(0);
      return node;
    }));
  }

  function open(day, offerDraft = true) {
    date = day;
    el('Date').value = date;
    el('Delete').disabled = !days[date];
    resetPreview();
    message('');
    unsaved = false;
    const current = days[date] || [];
    rows = current.length ? current.map(item => ({ ...item })) : [blank()];
    draftSnapshot = storage(store => store.getItem(prefix + date));
    restored = draftSnapshot === null;
    const draft = offerDraft && draftSnapshot && storage(() => JSON.parse(draftSnapshot));
    if (validLogRows(draft?.rows, true)) {
      const differs = JSON.stringify(current) !== JSON.stringify(draft.base);
      const question = differs
        ? '远端日志已变化。请核对以下最新内容，确定将本地草稿恢复到编辑区？发布时将替换当天内容。\n' +
          current.map(item => item.type + ' ' + item.text).join('\n')
        : '恢复 ' + date + ' 的本地草稿？';
      if (confirm(question)) {
        restored = true;
        rows = draft.rows;
        message('已恢复本地草稿，请核对后预览。');
      } else {
        message('已显示远端内容。继续编辑将替换当天的本地草稿。');
      }
    }
    draw();
    history();
  }

  function switchDay(day) {
    if (!validLogDate(day) || (unsaved && !confirm('本地草稿未保存，仍要切换日期？'))) {
      el('Date').value = el('History').value = date;
      return;
    }
    if (day !== date) open(day);
  }

  el('Date').onchange = event => switchDay(event.target.value);
  el('History').onchange = event => switchDay(event.target.value);
  el('Today').onclick = () => switchDay(today());
  el('Add').onclick = () => {
    rows.push(blank());
    draw();
    changed();
    el('Rows').lastChild.querySelector('input').focus();
  };
  el('Discard').onclick = () => {
    if (!confirm('放弃 ' + date + ' 的本地草稿？')) return;
    if (updateDraft(null)) open(date);
  };
  el('Review').onclick = () => {
    if (!validLogRows(rows)) return message('请填写每条更新内容。');
    el('Preview').innerHTML = renderChangelog({ [date]: entries() });
    el('Publish').disabled = conflict;
    message(conflict ? '远端日志已变化，请刷新后核对草稿。' : '请核对预览，发布后将公开当天的全部条目。');
  };
  const entries = () => rows.map(row => ({ type: row.type, text: row.text.trim() }));

  async function request(method) {
    if (busy) return;
    if (conflict && method !== 'GET') return message('请先刷新并核对远端日志。');
    const loading = method === 'GET';
    if (loading && unsaved && !confirm('本地草稿未保存，仍要重新读取？')) return;
    if (loading) {
      sha = undefined;
      resetPreview();
    }
    const { signal } = session;
    const submitted = method === 'POST' ? entries() : undefined;
    busy = true;
    el('Controls').disabled = true;
    message(loading ? '正在读取日志…' : '正在提交…');
    try {
      const options = { signal };
      if (!loading) {
        options.method = method;
        options.body = JSON.stringify({ date, sha, entries: submitted });
      }
      const result = await api('/api/adminChangelog', options);
      if (signal.aborted) return;
      if (typeof result?.sha !== 'string' || !result.sha || !validLogDays(result.days) ||
          (!loading && JSON.stringify(result.days[date]) !== JSON.stringify(submitted))) {
        if (loading) throw new Error('日志响应异常');
        conflict = true;
        resetPreview();
        return message('无法确认提交结果，已保留编辑内容。请刷新后核对。');
      }
      ({ days, sha } = result);
      conflict = false;
      if (loading) {
        open(date || today());
      } else {
        const cleared = (method === 'DELETE' || restored) && updateDraft(null);
        open(date, false);
        message(cleared ? '已提交，站点部署完成后生效。' : '已提交，另有本地草稿未清除，请刷新核对。');
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) {
        sha = undefined;
        resetPreview();
      }
      if (error.status === 409) {
        conflict = true;
        resetPreview();
        message('远端日志已变化，请刷新后核对本地草稿。');
      } else {
        message('操作失败，请重试。' + error.message);
      }
    } finally {
      if (!signal.aborted) {
        busy = false;
        el('Controls').disabled = !sha;
      }
    }
  }
  el('Publish').onclick = () => request('POST');
  el('Delete').onclick = () => {
    if (confirm('确认删除 ' + date + ' 的全部更新和本地草稿？')) request('DELETE');
  };
  window.addEventListener('beforeunload', event => {
    if (unsaved) { event.preventDefault(); event.returnValue = ''; }
  });
  function lock() {
    session.abort();
    session = new AbortController();
    busy = false;
    sha = undefined;
    conflict = false;
    el('Controls').disabled = true;
    resetPreview();
    if (!unsaved) {
      date = undefined;
      days = {};
      rows = [];
      draftSnapshot = undefined;
      el('History').replaceChildren();
      el('Rows').replaceChildren();
      el('Date').value = '';
    }
    message(unsaved ? '草稿未保存，请先复制内容。' : '请刷新后继续编辑。');
  }
  return { load: () => request('GET'), lock };
}
