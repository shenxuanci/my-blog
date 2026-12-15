(function () {
  try { localStorage.removeItem('aoiblog_admin_token'); } catch (_) {}
  // Only the Fluid injection mounts Twikoo. Preview pages keep the discussion readable.
  if (location.origin !== 'https://aoiblog.top') {
    document.documentElement.classList.add('comments-readonly');
  }
})();
