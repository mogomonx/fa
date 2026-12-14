// Loads the live page. Kept as a separate file so live.html has no inline script (see the CSP in the page).
import('./live-page.js')
  .then((m) => m.initLive())
  .catch((e) => {
    console.error('Live page unavailable:', e);
    const status = document.getElementById('live-status');
    if (status) status.textContent = 'Could not load the live page.';
  });
