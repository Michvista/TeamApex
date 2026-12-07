// Fills in this server's URL, shows live health, and runs the "Try it live" requests.
(function () {
  const base = window.location.origin;
  document.getElementById('base-url').textContent = base;
  document.querySelectorAll('.js-base').forEach((el) => { el.textContent = base; });

  const health = document.getElementById('health');
  fetch(base + '/health')
    .then((r) => r.json().then((j) => ({ ok: r.ok && j.ok })))
    .catch(() => ({ ok: false }))
    .then(({ ok }) => {
      health.textContent = ok ? 'online' : 'database or Redis down';
      health.className = 'pill ' + (ok ? 'pill-ok' : 'pill-bad');
    });

  document.querySelectorAll('[data-copy-from]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = document.getElementById(btn.dataset.copyFrom).textContent;
      navigator.clipboard.writeText(text).then(
        () => { const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1200); },
        () => { btn.textContent = 'Select and copy manually'; },
      );
    });
  });

  const url = document.getElementById('try-url');
  const status = document.getElementById('try-status');
  const body = document.getElementById('try-body');
  document.querySelectorAll('[data-try]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const path = btn.dataset.try;
      url.textContent = 'GET ' + path;
      status.textContent = '…';
      body.textContent = '';
      const t0 = performance.now();
      try {
        const r = await fetch(base + path);
        const text = await r.text();
        status.textContent = r.status + ' · ' + Math.round(performance.now() - t0) + ' ms';
        try { body.textContent = JSON.stringify(JSON.parse(text), null, 2); } catch { body.textContent = text; }
      } catch (e) {
        status.textContent = 'network error';
        body.textContent = String(e);
      }
    });
  });
})();
