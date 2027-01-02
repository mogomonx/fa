// Misc as a list of statistics. Every <div class="subtab-panel" data-title="..."
// data-desc="..."> directly inside #tab-misc becomes a row in the list.
// Clicking a row opens that statistic; "All statistics" returns to the list;
// "Random statistic" opens a different one at random.
// The rows keep the .subtab-btn class so setupSubtabs and showPanel(tab, subtab)
// (used by the Home page links) work unchanged.
//
// A row can be hidden with CSS (e.g. body.country-mode hides the statistics that need
// full results). "Random statistic" skips rows that are hidden that way. It checks the
// row's own display, not whether it is on screen, because the whole list is hidden while a
// statistic is open.

// Headings for the list, in the order shown. Used by the group page and the World page,
// so both pages' names for a statistic are listed. Anything not listed goes under "Other".
const GROUPS = [
  ['records', 'Records', ['farcounts', 'history', 'age']],
  ['streaks', 'PRs and streaks', ['streaks', 'streaks-event', 'eventstreaks', 'prcount', 'prcounting']],
  ['results', 'Results and form', ['rolling', 'top100', 'bestranks', 'podiums', 'subx', 'consistency', 'improvement']],
  ['compare', 'Compare people', ['h2h', 'nemesis', 'chasing']],
  ['whatif', 'What-If', ['prwhatif', 'whatif']],
  ['comps', 'Competitions', ['upcoming', 'attendance']],
];

// Fills a .stat-list with one headed grid per group. idOf gives a row's statistic id.
export function fillGroupedList(list, rows, idOf) {
  const known = new Set(GROUPS.flatMap((g) => g[2]));
  const sections = [...GROUPS, ['other', 'Other', []]].map(([key, label, ids]) => {
    const mine = key === 'other'
      ? rows.filter((r) => !known.has(idOf(r)))
      : ids.map((id) => rows.find((r) => idOf(r) === id)).filter(Boolean);
    if (!mine.length) return null;
    const section = document.createElement('section');
    section.className = 'stat-group';
    section.dataset.group = key;
    const heading = document.createElement('h3');
    heading.textContent = label;
    const grid = document.createElement('div');
    grid.className = 'stat-grid';
    grid.append(...mine);
    section.append(heading, grid);
    return section;
  });
  list.replaceChildren(...sections.filter(Boolean));
}

export function setupStatsList() {
  const tab = document.getElementById('tab-misc');
  const list = document.getElementById('misc-subtabs');
  const back = document.getElementById('stat-back');
  const random = document.getElementById('stat-random');
  if (!tab || !list || !back || !random) return;

  const panels = Array.from(tab.querySelectorAll(':scope > .subtab-panel[data-title]'));

  const showList = () => {
    tab.classList.remove('stat-open');
    back.hidden = true;
    list.querySelectorAll('.subtab-btn').forEach((b) => b.classList.remove('active'));
    panels.forEach((p) => p.classList.remove('active'));
  };

  const rows = panels.map((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'subtab-btn stat-row';
      btn.dataset.subtab = p.id.replace(/^subtab-/, '');
      const title = document.createElement('strong');
      title.textContent = p.dataset.title;
      const desc = document.createElement('span');
      desc.textContent = p.dataset.desc || '';
      btn.append(title, desc);
      btn.addEventListener('click', () => {
        tab.classList.add('stat-open');
        back.hidden = false;
        window.scrollTo(0, 0);
      });
      return btn;
  });
  fillGroupedList(list, rows, (r) => r.dataset.subtab);

  back.addEventListener('click', showList);

  random.addEventListener('click', () => {
    const rows = Array.from(list.querySelectorAll('.stat-row')).filter((r) => getComputedStyle(r).display !== 'none');
    const current = list.querySelector('.stat-row.active');
    const pool = rows.filter((r) => r !== current);
    if (pool.length) pool[Math.floor(Math.random() * pool.length)].click();
  });

  // Choosing Misc from the menu always starts at the list.
  document.querySelectorAll('.tab-btn[data-tab="misc"]').forEach((b) => b.addEventListener('click', showList));
}
