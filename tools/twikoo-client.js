'use strict';

// Twikoo 1.7.4 leaves submit pending when its loader rejects.
// Share one lazy loader across replies and let the native form retain drafts.
function createVerifier() {
  let loading;
  function load() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const timer = setTimeout(() => script.onerror(), 15000);
        script.onerror = () => {
          clearTimeout(timer);
          script.remove();
          reject(new Error('验证加载失败，请重试'));
        };
        script.onload = () => {
          clearTimeout(timer);
          if (window.turnstile) resolve(window.turnstile);
          else script.onerror();
        };
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        document.head.appendChild(script);
      }).finally(() => { loading = undefined; });
    }
    return loading;
  }
  return async function verify() {
    if (location.origin !== 'https://aoiblog.top' || !this.config.TURNSTILE_SITE_KEY ||
        this.captchaProvider !== 'Turnstile') {
      throw new Error('验证暂不可用，请稍后重试');
    }
    const api = await load();
    let id, timeout;
    try {
      return await new Promise((resolve, reject) => {
        const fail = () => reject(new Error('验证失败，请重试'));
        timeout = setTimeout(fail, 120000);
        id = api.render(this.$refs.turnstile, {
          sitekey: this.config.TURNSTILE_SITE_KEY,
          callback: resolve,
          'error-callback': fail,
          'expired-callback': fail,
          'timeout-callback': fail
        });
      });
    } finally {
      clearTimeout(timeout);
      if (id != null) api.remove(id);
    }
  };
}

// The pinned client starts an unobserved config request and retries only the
// list. A failed config load must be recoverable from the same refresh button.
async function refreshComments() {
  this.comments = [];
  this.errorMessage = '';
  this.loading = true;
  try {
    await this.initConfig();
    await this.initComments();
  } catch {
    this.errorMessage = '评论加载失败，请刷新重试';
  } finally {
    this.loading = false;
  }
}

function buildClient(source) {
  const start = source.indexOf('initTurnstile:function');
  const end = source.indexOf('initGeeTest:function', start);
  const guard = '"Turnstile"!==e.captchaProvider||!e.config.TURNSTILE_SITE_KEY';
  if (start < 0 || end <= start || source.split(guard).length !== 2) {
    throw new Error('Review Twikoo client compatibility before upgrading');
  }
  const methods = 'initTurnstile:function(){},getTurnstileToken:(' + createVerifier.toString() + ')(),';
  // Never mount the native admin component or wire its entry on public pages.
  const root = 't("tk-comments",{attrs:{"show-admin-entry":e.showAdminEntry},on:{admin:function(t){e.showAdmin=!0}}}),e._v(" "),t("tk-footer"),e._v(" "),t("tk-admin",{attrs:{show:e.showAdmin},on:{close:function(t){e.showAdmin=!1}}})';
  if (source.split(root).length !== 2) throw new Error('Review Twikoo public component tree');
  const mount = 'this.initConfig(),this.initComments()';
  const refresh = 'refresh:function(){this.comments=[],this.initComments()}';
  const listError = 't.errorMessage=n.t0.message';
  if (![mount, refresh, listError].every(part => source.split(part).length === 2)) {
    throw new Error('Review Twikoo comment loading and retry behavior');
  }
  return (source.slice(0, start) + methods + source.slice(end))
    .replace(mount, 'this.refresh()')
    .replace(refresh, () => 'refresh:' + refreshComments.toString())
    .replace(listError, 't.errorMessage="评论加载失败，请刷新重试"')
    .replace(root, 't("tk-comments"),e._v(" "),t("tk-footer")')
    .replace(guard, 'false');
}

module.exports = { buildClient, createVerifier, refreshComments };
