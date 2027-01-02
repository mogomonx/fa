// A profile on a country page: official ranks from everyone's bests, and the person's own
// results from one small shared file (person-shards.js).
import { store, state } from '../store.js';
import { flagEmoji, kinchColor, formatResultLike } from '../format.js';
import { populateEventSelect } from '../ui.js';
import { ensureData } from '../data.js';
import { loadPerson } from '../person-shards.js';
import { makeLazyRolling } from '../rolling-core.js';
import { recordsTableHtml, prAgeRowsHtml, renderProfileResultsForEvent, renderProfileRolling, showLiveRanks, setupBestRanks } from './profile.js';

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const statBox = (label, value) =>
  `<div class="profile-stat"><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>`;

// Each current PR and the day it was first set, oldest first.
function currentPrs(entries, events) {
  const prs = [];
  for (const event of events) {
    for (const type of event.hasAverage ? ['single', 'average'] : ['single']) {
      let best = null;
      for (const e of entries) {
        const v = e[type];
        if (e.eventId !== event.id || !(v > 0)) continue;
        if (!best || v < best[type] || (v === best[type] && (e.date || '') < (best.date || ''))) best = e;
      }
      if (best) {
        const display = formatResultLike(best[type], event, type === 'average');
        prs.push({ wcaId: best.wcaId, eventId: event.id, eventName: event.name, type, display, date: best.date });
      }
    }
  }
  return prs.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

// On This Date / Time frame: keep only what falls inside the view.
function inView(entries) {
  const start = store.timeFrame?.start || null;
  const ends = [store.timeTravelDate, store.timeFrame?.end].filter(Boolean).sort();
  const end = ends[0] || null;
  const upToEnd = end ? entries.filter((e) => e.date && e.date <= end) : entries;
  return { upToEnd, inFrame: start ? upToEnd.filter((e) => e.date && e.date >= start) : upToEnd };
}

export async function renderCountryProfile(wcaId, country, stillWanted) {
  await ensureData(['fullRankings']); // official ranks for everyone, not just the top 250
  const person = store.people.get(wcaId);
  const name = person ? person.name : wcaId;
  let all = await loadPerson(wcaId, name);
  if (country === 'AU' || country === 'NZ') {
    try {
      const au = await import('../live-au.js');
      await au.liveRows(country);
      all = all.concat(au.newEntries(all, au.entries, [{ wcaId }]));
    } catch (err) {
      console.warn('Live results unavailable:', err);
    }
  }
  if (!stillWanted()) return;

  const { rankings } = store;
  const { upToEnd, inFrame } = inView(all);
  const events = rankings.events;
  const container = document.getElementById('profile-content');

  const placed = (list) => {
    const i = list.findIndex((r) => r.wcaId === wcaId);
    return i === -1 ? null : { row: list[i], position: i + 1 };
  };
  const kinch = placed(rankings.kinch.overall);
  const sorSingle = placed(rankings.sumOfRanks.single);
  const sorAverage = placed(rankings.sumOfRanks.average);
  const stats = [
    statBox('Kinch score', kinch ? `<span style="color:${kinchColor(kinch.row.score)}">${kinch.row.score.toFixed(2)}</span> (#${kinch.position})` : '—'),
    statBox('Sum of Ranks (Single)', sorSingle ? `${sorSingle.row.total} (#${sorSingle.position})` : '—'),
    statBox('Sum of Ranks (Average)', sorAverage ? `${sorAverage.row.total} (#${sorAverage.position})` : '—'),
    statBox('Competitions', new Set(inFrame.map((e) => e.competitionId)).size),
    statBox('Rounds', inFrame.length),
  ];

  const mine = new Set(inFrame.map((e) => e.eventId));
  const resultEvents = events.filter((e) => mine.has(e.id));
  const prRows = prAgeRowsHtml(wcaId, currentPrs(upToEnd, events), upToEnd);
  const rolling = makeLazyRolling(() => inFrame, [{ wcaId, name }], events);
  const flag = flagEmoji(person?.countryIso2 || country);

  container.innerHTML = `
    <h2 style="margin-bottom:0.25rem;">${flag ? flag + ' ' : ''}${esc(name)}</h2>
    <p class="board-note"><a href="https://www.worldcubeassociation.org/persons/${wcaId}" target="_blank" rel="noopener">${wcaId} on the WCA site</a></p>
    <div class="profile-stats">${stats.join('')}</div>
    ${recordsTableHtml(wcaId, true)}

    <div class="subtabs" id="profile-tabs" style="margin-top:1.5rem;">
      <button type="button" class="subtab-btn active" data-ptab="results">Full results</button>
      <button type="button" class="subtab-btn" data-ptab="best">Best ranks</button>
      <button type="button" class="subtab-btn" data-ptab="ages">PR age</button>
      <button type="button" class="subtab-btn" data-ptab="rolling">Rolling averages</button>
    </div>

    <div class="profile-pane" id="profile-pane-results">
      ${resultEvents.length
        ? '<div class="panel-controls"><div class="event-picker" id="profile-results-event-select"></div></div><div id="profile-results-content"></div>'
        : '<p class="empty-note">No results to show.</p>'}
    </div>

    <div class="profile-pane" id="profile-pane-best" hidden></div>

    <div class="profile-pane" id="profile-pane-ages" hidden>
      <p class="board-note">Their own current personal bests, oldest first.</p>
      <div class="scroll-table">
        <table>
          <thead><tr><th>Event</th><th>Type</th><th>Result</th><th>Competition</th><th>Solves</th><th>Standing since</th></tr></thead>
          <tbody>${prRows || '<tr><td colspan="6" class="empty-note">No results yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>

    <div class="profile-pane" id="profile-pane-rolling" hidden>
      <p class="board-note">Their official average next to their best-ever unofficial rolling average of the chosen format.</p>
      <div class="panel-controls"><select id="profile-rolling-format-select"></select></div>
      <div id="profile-rolling-content"></div>
    </div>
  `;

  showLiveRanks(wcaId, true, container);
  setupBestRanks(wcaId, container);

  const tabButtons = container.querySelectorAll('#profile-tabs .subtab-btn');
  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      tabButtons.forEach((b) => b.classList.toggle('active', b === btn));
      container.querySelectorAll('.profile-pane').forEach((p) => {
        p.hidden = p.id !== `profile-pane-${btn.dataset.ptab}`;
      });
    });
  });

  const select = document.getElementById('profile-rolling-format-select');
  for (const f of rolling.formats) {
    const option = document.createElement('option');
    option.value = f.key;
    option.textContent = f.label;
    select.appendChild(option);
  }
  select.value = state.rollingFormat;
  select.addEventListener('change', () => renderProfileRolling(wcaId, select.value, rolling));
  renderProfileRolling(wcaId, select.value, rolling);

  if (resultEvents.length) {
    const draw = () => renderProfileResultsForEvent(wcaId, state.profileResultsEventId, inFrame);
    populateEventSelect('profile-results-event-select', resultEvents, 'profileResultsEventId', draw);
    draw();
  }
}
