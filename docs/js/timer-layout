// Lets the timer's panels be moved up, down or hidden. Saved in this browser.
const KEY = 'fa-timer-layout';

export function setupLayout() {
  const main = document.querySelector('.timer-main');
  const edit = document.getElementById('edit-layout');
  const panels = () => [...main.querySelectorAll(':scope > [data-panel]')];
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* start from the default layout */ }
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        order: panels().map((p) => p.dataset.panel),
        off: panels().filter((p) => p.classList.contains('off')).map((p) => p.dataset.panel),
      }));
    } catch { /* the layout just is not remembered */ }
  };

  for (const id of saved.order || []) {
    const panel = main.querySelector(`:scope > [data-panel="${CSS.escape(id)}"]`);
    if (panel) main.append(panel);
  }
  for (const panel of panels()) {
    panel.classList.toggle('off', !!saved.off?.includes(panel.dataset.panel));
    const bar = document.createElement('div');
    bar.className = 'timer-row layout-bar';
    const name = document.createElement('strong');
    name.textContent = panel.dataset.panel;
    bar.append(name);
    const button = (text, act) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'csv-btn';
      b.textContent = text;
      b.addEventListener('click', () => { act(b); b.blur(); save(); });
      bar.append(b);
    };
    button('Move up', () => panel.previousElementSibling?.matches('[data-panel]') && panel.previousElementSibling.before(panel));
    button('Move down', () => panel.nextElementSibling?.matches('[data-panel]') && panel.nextElementSibling.after(panel));
    button(panel.classList.contains('off') ? 'Show' : 'Hide', (b) => { b.textContent = panel.classList.toggle('off') ? 'Show' : 'Hide'; });
    panel.prepend(bar);
  }
  edit.addEventListener('click', () => {
    edit.textContent = main.classList.toggle('editing') ? 'Done' : 'Edit layout';
    edit.blur();
  });
}
