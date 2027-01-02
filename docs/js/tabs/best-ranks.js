// Misc > Best Ranks: everyone's highest place ever on this page (group, state or country).
import { store, state } from '../store.js';
import { peakRanks } from '../peak-ranks.js';
import { populateEventSelect } from '../ui.js';
import { formatDate } from '../format.js';

const LIMIT = 200;
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderBestRanks() {
  const table = document.getElementById('bestranks-table');
  const toggle = document.getElementById('bestranks-type');
  const draw = () => {
    const eventId = state.bestRanksEventId;
    const type = toggle.value;
    const until = [store.timeTravelDate, store.timeFrame?.end].filter(Boolean).sort()[0] || null;
    const names = new Map((store.rankings.people || []).map((p) => [p.wcaId, p.name]));
    const rows = [...peakRanks(store.fullResults.entries, eventId, type, until)]
      .filter(([id]) => names.has(id))
      .sort((a, b) => a[1].peak - b[1].peak || a[1].now - b[1].now);
    table.innerHTML = rows.length
      ? `<div class="scroll-table"><table><thead><tr><th class="name-header">Name</th><th>Best ever</th><th>First reached</th><th>Now</th></tr></thead><tbody>${rows
          .slice(0, LIMIT)
          .map(([id, r]) => `<tr><td class="name-cell"><a class="name-link" href="#" data-wcaid="${esc(id)}">${esc(names.get(id))}</a></td><td><strong>#${r.peak}</strong></td><td>${formatDate(r.date)}</td><td>#${r.now}</td></tr>`)
          .join('')}</tbody></table></div>${rows.length > LIMIT ? `<p class="board-note">Showing the first ${LIMIT} of ${rows.length}.</p>` : ''}`
      : '<p class="empty-note">No results to rank.</p>';
  };
  toggle.onchange = draw;
  populateEventSelect('bestranks-event-select', store.rankings.events, 'bestRanksEventId', draw);
  draw();
}
