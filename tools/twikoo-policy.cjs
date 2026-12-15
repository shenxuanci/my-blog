'use strict';

// Installed alongside the independent Twikoo Vercel service, never in Hexo output.
const { createHmac } = require('node:crypto');
const { isIP } = require('node:net');

// Native preCheckSpam already checks the body and nickname.
function reviewLink(link, words) {
  if (typeof link !== 'string' || typeof words !== 'string') return false;
  const url = link.toLowerCase();
  return words.split(',').some(word => word.trim() && url.includes(word.trim().toLowerCase()));
}

async function verifySubmission(request, token, config, db) {
  const ip = request.headers['x-vercel-forwarded-for']?.split(',')[0].trim();
  const secret = config.TURNSTILE_SECRET_KEY;
  if (!isIP(ip) || request.headers.origin !== 'https://aoiblog.top' ||
      config.CAPTCHA_PROVIDER !== 'Turnstile' || !config.TURNSTILE_SITE_KEY || !secret ||
      typeof token !== 'string' || !token.trim() || token.length > 2048) {
    throw new Error('验证不可用，请在正式站点重试');
  }
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ secret, response: token, remoteip: ip })
    });
    const result = response.ok && await response.json();
    if (result.success !== true || result.hostname !== 'aoiblog.top') throw new Error();
  } catch {
    throw new Error('验证失败，请重试');
  }

  // Each of three slots can be claimed once in a rolling minute. MongoDB's
  // unique _id rejects concurrent upserts for an occupied slot across instances.
  const key = createHmac('sha256', secret).update('quota:' + ip).digest('hex');
  const slots = db.collection('comment_rate');
  const now = new Date();
  for (let i = 0; i < 3; i++) {
    try {
      const result = await slots.updateOne(
        { _id: key + ':' + i, expiresAt: { $lte: now } },
        { $set: { expiresAt: new Date(now.getTime() + 60000) } },
        { upsert: true }
      );
      if (result.acknowledged && (result.modifiedCount === 1 || result.upsertedCount === 1)) return;
      throw new Error('无法验证评论频率，请稍后再试');
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  throw new Error('发言频率过高，请稍后再试');
}

module.exports = { reviewLink, verifySubmission };
