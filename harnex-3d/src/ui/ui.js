/**
 * Wires the HTML overlay to the 3D experience: reveal states, the replay button,
 * the pointer cursor over letters and touch-friendly hint copy.
 */
export function initUI(xp) {
  const root = document.documentElement;
  const hint = document.getElementById('hint');
  const replay = document.getElementById('replay');

  if (matchMedia('(hover: none)').matches) hint.textContent = 'Drag to look \u00b7 Tap a letter';

  xp.on('introstart', () => root.classList.remove('is-intro-done'));
  xp.on('introend', () => root.classList.add('is-intro-done'));
  xp.on('hover', (i) => {
    document.body.style.cursor = i >= 0 ? 'pointer' : '';
  });

  replay.addEventListener('click', () => {
    xp.replay();
    replay.blur();
  });

  root.classList.add('is-ready');
}
