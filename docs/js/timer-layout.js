// Panels can be dragged, reordered, widened, resized or hidden. Also the time's font and size.
// Saved in this browser.
const KEY = 'fa-timer-layout-2';
const WIDTHS = { 4: 'Third', 6: 'Half', 8: 'Two thirds', 12: 'Full' };
const DEFAULT_SPANS = { Scramble: 12, Timer: 12, Solves: 4, Averages: 4, 'Personal bests': 4, Graph: 8, Backup: 4 };
const FONTS = { Monospace: 'ui-monospace, monospace', 'Site font': 'inherit', 'JetBrains Mono': "'JetBrains Mono', monospace",
  'Space Grotesk': "'Space Grotesk', sans-serif", Inter: "'Inter', sans-serif", Nunito: "'Nunito', sans-serif", Merriweather: "'Merriweather', serif" };

export function setupLayout() {
  const $ = (id) => document.getElementById(id);
  const main = document.querySelector('.timer-main');
  const panels = () => [...main.querySelectorAll(':scope > [data-panel]')];
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* use the default layout */ }
  const save = () => {
    saved.panels = panels().map((p) => ({ id: p.dataset.panel, span: p.dataset.span, height: p.style.height, off: p.classList.contains('off') }));
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* not remembered */ }
  };
  const setSpan = (p, span) => { p.dataset.span = span; p.style.setProperty('--span', span); };

  for (const panel of panels()) setSpan(panel, DEFAULT_SPANS[panel.dataset.panel] || 12);
  for (const item of saved.panels || []) {
    const panel = panels().find((p) => p.dataset.panel === item.id);
    if (!panel) continue;
    main.append(panel);
    setSpan(panel, item.span);
    panel.style.height = item.height || '';
    panel.classList.toggle('off', !!item.off);
  }

  let dragged = null;
  for (const panel of panels()) {
    const bar = document.createElement('div');
    bar.className = 'timer-row layout-bar';
    bar.draggable = true;
    bar.append('Drag here');
    const button = (text, act) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'csv-btn';
      b.textContent = text;
      b.addEventListener('click', () => { act(b); b.blur(); save(); });
      bar.append(b);
    };
    button('Earlier', () => panel.previousElementSibling?.matches('[data-panel]') && panel.previousElementSibling.before(panel));
    button('Later', () => panel.nextElementSibling?.matches('[data-panel]') && panel.nextElementSibling.after(panel));
    button(`Width: ${WIDTHS[panel.dataset.span]}`, (b) => {
      const all = Object.keys(WIDTHS).map(Number);
      setSpan(panel, all[(all.indexOf(Number(panel.dataset.span)) + 1) % all.length]);
      b.textContent = `Width: ${WIDTHS[panel.dataset.span]}`;
    });
    button(panel.classList.contains('off') ? 'Show' : 'Hide', (b) => { b.textContent = panel.classList.toggle('off') ? 'Show' : 'Hide'; });
    panel.querySelector('h2').after(bar);
    bar.addEventListener('dragstart', (e) => { dragged = panel; e.dataTransfer.setData('text/plain', panel.dataset.panel); });
    panel.addEventListener('dragover', (e) => dragged && e.preventDefault());
    panel.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!dragged || dragged === panel) return;
      const list = panels();
      panel[list.indexOf(dragged) < list.indexOf(panel) ? 'after' : 'before'](dragged);
      dragged = null;
      save();
    });
    // The corner handle changes the height; remember it afterwards.
    panel.addEventListener('pointerup', () => main.classList.contains('editing') && save());
  }
  $('edit-layout').addEventListener('click', () => {
    $('edit-layout').textContent = main.classList.toggle('editing') ? 'Done' : 'Edit layout';
    $('edit-layout').blur();
    save();
  });
  $('reset-layout').addEventListener('click', () => {
    delete saved.panels;
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* not remembered */ }
    location.reload();
  });

  $('settings-button').addEventListener('click', () => {
    const open = $('settings-panel').hidden;
    $('settings-panel').hidden = !open;
    $('settings-button').setAttribute('aria-expanded', open);
    $('settings-button').blur();
  });

  // Stats is its own view, so the timer screen never needs scrolling.
  const stats = (on) => {
    document.body.classList.toggle('stats-view', on);
    $('stats-button').textContent = on ? 'Back to timer' : 'Stats';
    $('stats-button').setAttribute('aria-pressed', on);
    $('stats-button').blur();
  };
  $('stats-button').addEventListener('click', () => stats(!document.body.classList.contains('stats-view')));
  $('edit-layout').addEventListener('click', () => stats(true));
  // Timer keys do nothing while the timer is out of sight.
  window.addEventListener('keydown', (e) => {
    if (!document.body.classList.contains('stats-view') || e.target.closest?.('input, select, button')) return;
    e.stopPropagation();
    if (e.code === 'Escape') stats(false);
  }, true);

  for (const tab of document.querySelectorAll('[data-tab]')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('[data-tab]')) t.setAttribute('aria-pressed', t === tab);
      for (const p of document.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== tab.dataset.tab;
      tab.blur();
    });
  }

  const style = document.documentElement.style;
  const look = () => {
    style.setProperty('--time-font', FONTS[saved.font] || FONTS.Monospace);
    style.setProperty('--time-size', saved.size || 1);
  };
  $('time-font').append(...Object.keys(FONTS).map((f) => new Option(f)));
  $('time-font').value = saved.font || 'Monospace';
  $('time-size').value = saved.size || 1;
  $('time-font').addEventListener('change', () => { saved.font = $('time-font').value; $('time-font').blur(); look(); save(); });
  $('time-size').addEventListener('input', () => { saved.size = $('time-size').value; look(); save(); });
  $('time-size').addEventListener('change', () => $('time-size').blur());
  look();
}
