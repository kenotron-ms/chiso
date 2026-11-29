const films = [...document.querySelectorAll('[data-scroll-film]')];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const manuallyPaused = new WeakSet();
const scriptedPauses = new WeakSet();
let current;
let pending = false;

function pause(film) {
  if (film.paused) return;
  scriptedPauses.add(film);
  film.pause();
}

function syncPlayback() {
  pending = false;
  let best;
  let bestScore = 0;
  for (const film of films) {
    const rect = film.getBoundingClientRect();
    const visible = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
    const fraction = visible / Math.min(rect.height || 1, innerHeight);
    if (document.hidden || fraction < .35) pause(film);
    if (fraction < .5 || manuallyPaused.has(film)) continue;
    const distance = Math.abs((rect.top + rect.bottom) / 2 - innerHeight / 2);
    const score = fraction - .18 * distance / innerHeight;
    if (score > bestScore) { best = film; bestScore = score; }
  }
  if (document.hidden || reduced.matches) { current = undefined; return; }
  if (best === current) return;
  current = best;
  for (const film of films) if (film !== best) pause(film);
  if (best && !manuallyPaused.has(best)) {
    if (best.ended) best.currentTime = 0;
    best.play().catch(() => {});
  }
}
function schedule() {
  if (!pending) { pending = true; requestAnimationFrame(syncPlayback); }
}
for (const film of films) {
  film.addEventListener('pause', () => {
    if (!scriptedPauses.delete(film) && !film.ended) manuallyPaused.add(film);
  });
  film.addEventListener('ended', () => {
    if (reduced.matches || document.hidden || film !== current) return;
    const next = films[films.indexOf(film) + 1];
    if (!next || manuallyPaused.has(next)) return;
    const rect = next.getBoundingClientRect();
    const visible = Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0);
    if (visible > .65 * Math.min(rect.height, innerHeight)) next.play().catch(() => {});
  });
  film.addEventListener('play', () => {
    current = film;
    manuallyPaused.delete(film);
    for (const other of films) if (other !== film) pause(other);
  });
}
for (const event of ['scroll','resize','pageshow']) window.addEventListener(event, schedule, {passive:true});
document.addEventListener('visibilitychange', () => { current = undefined; syncPlayback(); });
reduced.addEventListener('change', () => { if (reduced.matches) films.forEach(pause); current = undefined; schedule(); });
schedule();

const studio = document.querySelector('.backdrop-scene');
studio.querySelectorAll('button').forEach(button => button.addEventListener('click', () => {
  studio.dataset.skin = button.dataset.skin;
  const image = studio.querySelector('img');
  image.src = 'assets/backdrop-' + button.dataset.skin + '.webp';
  image.alt = 'Chat with the ' + button.textContent + ' backdrop';
  studio.querySelectorAll('button').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
}));
