/**
 * Keeps the preview tool and view in the page URL (`#tool=inspect&view=split`) so they survive
 * reloads, shared links and switching to another exported screen.
 */
const tools = { inspect: '#specs-toggle', colors: '#palette-toggle' } as const;
const views = ['reference', 'split', 'overlay'] as const;
const screenPage = /^screen-[A-Za-z0-9_-]+\.html$/;

function currentState(): URLSearchParams {
  const root = document.documentElement;
  const tool = root.hasAttribute('data-xd-inspect') ? 'inspect' : root.hasAttribute('data-xd-sidebar') ? 'colors' : undefined;
  const view = document.querySelector<HTMLElement>('#canvas')?.dataset.view;
  const state = new URLSearchParams();
  if (tool) state.set('tool', tool);
  if (view && view !== 'preview') state.set('view', view);
  return state;
}

function applyState(): void {
  const requested = new URLSearchParams(location.hash.slice(1)), current = currentState();
  const view = views.find(view => view === requested.get('view')) ?? 'preview';
  if (view !== (current.get('view') ?? 'preview')) {
    document.querySelector<HTMLButtonElement>(`#preview-mode [data-mode=${view === 'overlay' ? 'preview' : view}]`)?.click();
    if (view === 'overlay') document.querySelector<HTMLInputElement>('#overlay-toggle')?.click();
  }
  const tool = requested.get('tool');
  const wanted = tool === 'inspect' || tool === 'colors' ? tool : undefined;
  if (wanted !== (current.get('tool') ?? undefined))
    document.querySelector<HTMLButtonElement>(wanted ? tools[wanted] : '#preview-tool')?.click();
}

export function persistViewInUrl(): void {
  applyState();
  addEventListener('hashchange', applyState);

  const write = () => {
    const hash = currentState().toString();
    if (hash !== location.hash.slice(1)) history.replaceState(history.state, '', hash ? '#' + hash : location.pathname + location.search);
  };
  write();
  const observer = new MutationObserver(write);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-xd-inspect', 'data-xd-sidebar'] });
  const canvas = document.querySelector('#canvas');
  if (canvas) observer.observe(canvas, { attributes: true, attributeFilter: ['data-view'] });

  // Carry the current tool and view to the next exported screen.
  document.addEventListener('click', event => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const href = link?.getAttribute('href');
    if (!link || !href || !screenPage.test(href)) return;
    const hash = currentState().toString();
    if (hash) link.setAttribute('href', href + '#' + hash);
    setTimeout(() => link.setAttribute('href', href));
  }, true);
}
