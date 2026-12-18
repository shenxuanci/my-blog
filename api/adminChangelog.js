const {
  setCors, requireAdminWrite, readJsonBody, readTextFile, putTextFile,
  createHttpError, sendError, sendJson, MAX_EDITABLE_FILE_BYTES
} = require('./_github');

const path = 'source/_data/changelog.json';

const { validLogDate, validLogRows, validLogDays } = require('../source/admin/changelog-view');

module.exports = async function handler(req, res) {
  setCors(res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    requireAdminWrite(req);
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) throw createHttpError(405, 'Method not allowed');
    const write = req.method !== 'GET';
    const { date, entries, sha } = write ? await readJsonBody(req) : {};
    if (write && !validLogDate(date)) throw createHttpError(400, '日期无效');
    if (req.method === 'POST' && !validLogRows(entries)) {
      throw createHttpError(400, '请检查更新类型和单行内容');
    }
    const file = await readTextFile(path);
    const days = JSON.parse(file.content);
    if (!validLogDays(days)) throw createHttpError(502, '仓库日志格式异常，请检查数据文件');
    if (!write) return sendJson(res, 200, { success: true, data: { days, sha: file.sha } });
    if (!sha || sha !== file.sha) throw createHttpError(409, '更新日志已变化');
    if (req.method === 'POST') {
      days[date] = entries.map(({ type, text }) => ({ type, text: text.trim() }));
    } else {
      if (!days[date]) throw createHttpError(404, '未找到该日期');
      delete days[date];
    }
    const content = JSON.stringify(Object.fromEntries(Object.entries(days).sort(([a], [b]) => b.localeCompare(a))), null, 2) + '\n';
    if (Buffer.byteLength(content) > MAX_EDITABLE_FILE_BYTES) throw createHttpError(413, '日志文件过大');
    const result = await putTextFile(path, content, `${req.method === 'POST' ? 'update' : 'delete'} changelog: ${date}`, sha);
    if (!result?.content?.sha) throw createHttpError(502, '提交结果不明，请刷新核对');
    return sendJson(res, 200, { success: true, data: { days, sha: result.content.sha } });
  } catch (error) {
    return sendError(res, error);
  }
};
