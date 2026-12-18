(() => {
  'use strict';
  const effects = { view: [180, 5], section: [140, 3], reveal: [180, 6], next: [140, 5], complete: [280, 8] };
  const active = new WeakMap();
  const animations = new Set();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const mode = () => reduced.matches ? 'off' : document.documentElement.dataset.motion || 'subtle';

  function enter(element, effect) {
    if (!element || mode() === 'off' || !element.animate) return;
    active.get(element)?.cancel();
    const full = mode() === 'full';
    const [duration, distance] = effects[effect] || effects.section;
    if (!full && ['view', 'section'].includes(effect)) return;
    let frames = [{ opacity: full ? 0 : 0.25, transform: `translateY(${full ? distance : 0}px)` },
      { opacity: 1, transform: 'translateY(0)' }];
    if (effect === 'press') frames = [{ transform: 'scale(.97)' }, { transform: 'scale(1)' }];
    if (effect === 'flip') frames = [{ opacity: 0, transform: 'perspective(700px) rotateX(-35deg)' },
      { opacity: 1, transform: 'perspective(700px) rotateX(0)' }];
    const animation = element.animate(frames, { duration: effect === 'press' ? 110 : duration,
      easing: 'cubic-bezier(.2,.75,.3,1)' });
    active.set(element, animation);
    animations.add(animation);
    animation.finished.catch(() => {}).finally(() => animations.delete(animation));
  }

  function count(element, value, suffix = '') {
    if (!element || mode() !== 'full') return;
    let startedAt;
    element.setAttribute('aria-label', `${value}${suffix}`);
    const step = (time) => {
      if (!element.isConnected) return;
      startedAt ??= time;
      const progress = mode() === 'full' ? Math.min(1, (time - startedAt) / 360) : 1;
      element.textContent = `${Math.round(value * (1 - (1 - progress) ** 3))}${suffix}`;
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function sync() {
    if (mode() === 'off') animations.forEach((animation) => animation.cancel());
  }
  reduced.addEventListener('change', sync);
  window.MyAnkiMotion = { enter, count, sync };
})();
