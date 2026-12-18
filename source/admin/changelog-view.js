// Common contract for the editor, API and static build.
function validLogDate(value) {
  return typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) &&
    !value.startsWith('0000') && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

function validLogRows(rows, draft = false) {
  return Array.isArray(rows) && rows.length > 0 && rows.every(row =>
    ['新增', '优化', '修复'].includes(row?.type) && typeof row.text === 'string' &&
    !/[\r\n\0]/.test(row.text) && (draft || row.text.trim()));
}

function validLogDays(days) {
  return days !== null && typeof days === 'object' && !Array.isArray(days) &&
    Object.entries(days).every(([day, rows]) => validLogDate(day) && validLogRows(rows));
}

// Shared by the Hexo generator and the admin preview.
function renderChangelog(days) {
  if (!validLogDays(days)) throw new Error('Invalid changelog data');
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const types = { 新增: 'new', 优化: 'better', 修复: 'fix' };
  const dates = Object.keys(days).sort().reverse();
  const years = [...new Set(dates.map(date => date.slice(0, 4)))];
  const links = years.map(year => `<a href="#year-${year}">${year}</a>`).join('');
  const groups = years.map(year => {
    const rows = dates.filter(date => date.startsWith(year)).map(date => {
      const items = days[date].map(({ type, text }) => {
        return `<li><span class="cl-tag cl-${types[type]}">${type}</span><span>${escape(text)}</span></li>`;
      }).join('');
      return `<div class="cl-day"><time datetime="${date}">${+date.slice(5,7)} 月 ${+date.slice(8)} 日</time><ul>${items}</ul></div>`;
    }).join('');
    return `<section id="year-${year}"><h2>${year}</h2>${rows}</section>`;
  }).join('');
  return `<div class="cl-timeline">${links ? `<nav aria-label="按年份跳转">${links}</nav>${groups}` : '暂无更新'}</div>`;
}

Object.assign(renderChangelog, { validLogDate, validLogRows, validLogDays });
if (typeof module !== 'undefined') module.exports = renderChangelog;
