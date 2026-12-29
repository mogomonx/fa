// Pinned lists and regions, kept in this browser. Adds the Pin button where a list or
// region is shown, and fills the "Pinned" section on the site home page.
const KEY = 'pins';

function read() {
  try {
    const pins = JSON.parse(localStorage.getItem(KEY));
    // Only links to this site's own two ranking pages are ever shown.
    return Array.isArray(pins) ? pins.filter((p) => /^(index|world)\.html[?#]/.test(p?.href)) : [];
  } catch {
    return [];
  }
}

const write = (pins) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(pins));
  } catch {
    // storage blocked: the pin just isn't kept
  }
};

export const isPinned = (href) => read().some((p) => p.href === href);

export function togglePin(href, title) {
  write(isPinned(href) ? read().filter((p) => p.href !== href) : [...read(), { href, title }]);
}

// Site home page.
const box = document.getElementById('pinned');
if (box) {
  for (const pin of read()) {
    const row = document.createElement('div');
    row.className = 'pin-row';
    const link = document.createElement('a');
    link.href = pin.href;
    link.textContent = pin.title;
    const star = document.createElement('button');
    star.type = 'button';
    star.textContent = '\u2605';
    star.title = 'Unpin';
    star.setAttribute('aria-label', `Unpin ${pin.title}`);
    star.addEventListener('click', () => {
      togglePin(pin.href, pin.title);
      row.remove();
    });
    row.append(star, link);
    box.append(row);
  }
}

// List pages: a button in the side menu.
const footer = document.querySelector('#side-menu .menu-footer');
if (footer && new URLSearchParams(location.search).get('list')) {
  const href = `index.html?list=${encodeURIComponent(new URLSearchParams(location.search).get('list'))}`;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu-item';
  const label = () => { button.textContent = isPinned(href) ? 'Unpin from home' : 'Pin to home'; };
  button.addEventListener('click', () => {
    const heading = document.querySelector('.site-header h1')?.textContent.trim();
    togglePin(href, heading || document.title);
    label();
  });
  label();
  footer.prepend(button);
}
