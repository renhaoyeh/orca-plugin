type MenuItem = { label: string; run: () => void; danger?: boolean };

export function setupPopup(menu: HTMLElement) {
  let trigger: HTMLElement | undefined;

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger?.focus({ preventScroll: true });
    trigger = undefined;
  }

  document.addEventListener('pointerdown', event => {
    const path = event.composedPath();
    if (!path.includes(menu) && (!trigger || !path.includes(trigger))) close();
  });
  document.addEventListener('focusin', event => {
    const path = event.composedPath();
    if (!path.includes(menu) && (!trigger || !path.includes(trigger))) close();
  });
  window.addEventListener('resize', () => close());
  window.addEventListener('scroll', () => close(), { passive: true });

  menu.addEventListener('keydown', event => {
    const items = Array.from(menu.querySelectorAll('button'));
    const current = items.findIndex(item => item === document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    const index = event.key === 'ArrowDown' ? (current + 1) % items.length
      : event.key === 'ArrowUp' ? (current + items.length - 1) % items.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? items.length - 1 : -1;
    if (index >= 0) {
      event.preventDefault();
      items[index]?.focus({ preventScroll: true });
    }
  });

  function show(from: HTMLElement, items: MenuItem[], label: string, point?: { x: number; y: number }) {
    if (trigger === from && !point && menu.getAttribute('aria-label') === label) {
      close(true);
      return;
    }
    close();
    trigger = from;
    from.setAttribute('aria-expanded', 'true');
    menu.setAttribute('aria-label', label);
    menu.replaceChildren(...items.map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.textContent = item.label;
      button.classList.toggle('danger', item.danger === true);
      button.addEventListener('click', () => { close(true); item.run(); });
      return button;
    }));
    menu.hidden = false;
    const rect = from.getBoundingClientRect();
    const x = point?.x ?? rect.left;
    const y = point?.y ?? rect.bottom + 4;
    const margin = 6;
    menu.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - menu.offsetWidth - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(y, window.innerHeight - menu.offsetHeight - margin))}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }

  return { show, close };
}
