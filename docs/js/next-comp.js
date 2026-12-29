// Home page: shows your next competition and your times to beat.
// Needs a login and a built "My profile". Otherwise the panel stays hidden.
import { eventIcon } from './icons.js';

const box = document.getElementById('next-comp');

function add(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text; // textContent keeps outside text safe
  if (className) el.className = className;
  box.append(el);
  return el;
}

async function show() {
  const { supabase } = await import('./auth.js');
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return;

  const { data: lists } = await supabase.rpc('my_lists');
  const mine = (lists || []).find((l) => l.kind === 'personal');
  if (!mine) return;

  const load = async (file) => {
    const { data, error } = await supabase.storage.from('list-data').download(`${mine.id}/${file}`);
    if (error) throw error;
    return JSON.parse(await data.text());
  };
  const [upcoming, rankings] = await Promise.all([load('upcoming.json'), load('rankings.json')]);

  const today = new Date().toLocaleDateString('en-CA'); // gives YYYY-MM-DD
  const comp = (upcoming.competitions || []).find((c) => (c.endDate || c.date) >= today);
  if (!comp) return;

  const me = rankings.people[0].wcaId;
  const myEvents = comp.attendees.find((a) => a.wcaId === me)?.eventIds || [];
  const days = Math.max(0, Math.round((new Date(comp.date) - new Date(today)) / 86400000));

  add('strong', 'Your next competition');
  add('h3', comp.name);
  add('div', `${comp.city} · ${comp.date}`);
  add('div', days === 0 ? 'On now!' : `${days} ${days === 1 ? 'day' : 'days'} to go`, 'days');

  const icons = add('div', '', 'comp-icons');
  icons.innerHTML = myEvents.map((id) => eventIcon(id, rankings.events.find((e) => e.id === id)?.name)).join('');

  for (const id of myEvents) {
    const event = rankings.events.find((e) => e.id === id);
    if (!event) continue;
    const average = event.average.find((r) => r.wcaId === me);
    const best = average || event.single.find((r) => r.wcaId === me);
    const row = add('div', '', 'row');
    const label = document.createElement('span');
    label.textContent = `${event.name} ${average ? 'average' : 'single'}`;
    const time = document.createElement('span');
    time.textContent = best ? best.display : 'first time!';
    row.append(label, time);
  }
  box.hidden = false;
}

show().catch((err) => console.warn('Next competition unavailable:', err));
