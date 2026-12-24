import type {} from 'orca/frame';
import type { OpenPreviewInput, PreviewStatus, SavedPreview } from './protocol.ts';
import { selectRange } from './selection.ts';
import { setupPopup } from './popup-menu.ts';
import { previewLibrary } from './preview-library.ts';

function element<K extends keyof HTMLElementTagNameMap>(id: string, tag: K): HTMLElementTagNameMap[K] {
  const node = document.querySelector<HTMLElementTagNameMap[K]>(`${tag}#${id}`);
  if (!node) throw Error(`Missing panel element: ${id}`);
  return node;
}

const frame = window.orca;
element('app', 'div').innerHTML = previewLibrary;
const editorDocument = frame.document;
document.documentElement.toggleAttribute('data-editor', Boolean(editorDocument));
const openEditor = element('open-editor', 'button');
openEditor.hidden = Boolean(editorDocument);
const form = element('export-form', 'form');
form.hidden = !editorDocument;
const url = element('share-url', 'input');
const exportButton = element('export', 'button');
const statusText = element('status', 'span');
const openLatest = element('open-latest', 'button');
const exportFeedback = statusText.parentElement;
if (!exportFeedback) throw Error('Missing export feedback');
const errorNotice = element('error', 'p');
const warningNotice = element('warning', 'p');
const title = element('saved-title', 'h2');
const gridButton = element('grid', 'button');
const listButton = element('list', 'button');
const manage = element('manage', 'button');
manage.hidden = !editorDocument;
const reload = element('refresh', 'button');
const selectionBar = element('selection', 'div');
const selectionEdit = element('selection-edit', 'div');
const selectAll = element('select-all', 'button');
const count = element('selection-count', 'span');
const deleteSelected = element('delete-selected', 'button');
const confirmation = element('selection-confirm', 'div');
const confirmMessage = element('confirm-message', 'p');
const cancel = element('cancel', 'button');
const confirm = element('confirm', 'button');
const empty = element('empty', 'p');
const previews = element('previews', 'ul');
const showMore = element('show-more', 'button');
const popup = setupPopup(element('preview-menu', 'div'));
const formatDate = new Intl.DateTimeFormat(frame.locale || undefined, { dateStyle: 'medium', timeStyle: 'short' });
const recentLimit = 5;

let entries: SavedPreview[] | null = null;
let status: PreviewStatus = { phase: 'idle' };
let layout: 'grid' | 'list' = localStorage.getItem('adobe-xd-layout') === 'list' ? 'list' : 'grid';
let expanded = false;
let mode: 'browse' | 'select' = 'browse';
let pendingDelete: string[] | null = null;
let selected = new Set<string>();
let anchor: string | undefined;
let busy = false;
let pendingHistory = false;
let poll: ReturnType<typeof setTimeout> | undefined;

function label(n: number, singular: string): string {
  return `${n} ${singular}${n === 1 ? '' : 's'}`;
}

function notice(node: HTMLElement, text: string) {
  node.textContent = text;
  node.hidden = !text;
}

async function run(action: () => Promise<void>, clearError = true) {
  if (busy) return;
  busy = true;
  if (clearError) notice(errorNotice, '');
  updateControls();
  try { await action(); }
  catch (error) { notice(errorNotice, error instanceof Error ? error.message : 'Adobe XD request failed.'); }
  finally {
    busy = false;
    updateControls();
    if (pendingHistory) refreshSidebarHistory();
    else if (status.phase === 'running') scheduleRefresh();
  }
}

async function loadHistory() {
  entries = await frame.plugin.request('xd.history');
  const available = new Set(entries.map(entry => entry.id));
  selected = new Set([...selected].filter(id => available.has(id)));
  renderPreviews();
}

function refreshSidebarHistory() {
  pendingHistory = busy;
  if (!busy) void run(loadHistory, false);
}

async function refresh(initial = false) {
  const previous = status.phase;
  status = await frame.plugin.request('xd.status');
  if (initial || status.phase === 'ready' && previous !== 'ready') await loadHistory();
}

function scheduleRefresh() {
  clearTimeout(poll);
  poll = setTimeout(() => void run(refresh), 1000);
}

async function openInEditor() {
  if (openEditor.disabled) return;
  openEditor.disabled = true;
  notice(errorNotice, '');
  try {
    await frame.plugin.request('view.openEditor');
  } catch (error) {
    notice(errorNotice, error instanceof Error ? error.message : 'Could not open the editor.');
    form.hidden = false;
    manage.hidden = false;
    openEditor.hidden = true;
    renderPreviews();
  } finally {
    openEditor.disabled = false;
  }
}
openEditor.addEventListener('click', openInEditor);

function openPreview(id: string, target: OpenPreviewInput['target']) {
  return run(async () => { await frame.plugin.request('xd.open', { id, target }); });
}

function previewOpenMenu(id: string) {
  return (['orca', 'system'] as const).map(target => ({
    label: target === 'orca' ? 'Open in Orca' : 'Open in System Browser',
    run: () => void openPreview(id, target),
  }));
}

function beginDelete(ids: string[]) {
  pendingDelete = ids;
  updateControls();
  cancel.focus();
}

function showPreviewMenu(entry: SavedPreview, control: HTMLElement, point?: { x: number; y: number }) {
  if (busy || pendingDelete || status.phase === 'running') return;
  if (form.hidden) {
    popup.show(control, previewOpenMenu(entry.id), `Open ${entry.name}`, point);
    return;
  }
  popup.show(control, [
    {
      label: selected.has(entry.id) ? 'Deselect Preview' : 'Select Preview',
      run: () => {
        mode = 'select';
        if (selected.has(entry.id)) selected.delete(entry.id);
        else selected.add(entry.id);
        anchor = entry.id;
        renderPreviews();
      },
    },
    { label: 'Delete Preview…', danger: true, run: () => beginDelete([entry.id]) },
  ], `Actions for ${entry.name}`, point);
}

function updateControls() {
  const locked = busy || status.phase === 'running';
  const managing = mode !== 'browse';
  const reviewing = pendingDelete !== null;
  const deleteCount = pendingDelete?.length ?? 0;
  exportButton.disabled = locked || reviewing || !url.value.trim();
  url.disabled = status.phase === 'running';
  statusText.textContent = status.phase === 'running' ? 'Preparing preview…'
    : status.phase === 'ready' ? [status.reused ? `Saved preview reused (${label(status.screenCount, 'screen')})` : `${label(status.screenCount, 'screen')} ready`,
      status.warningCount ? label(status.warningCount, 'warning') : null].filter(Boolean).join(' · ')
      : status.phase === 'failed' ? status.message : '';
  exportFeedback.hidden = !statusText.textContent;
  exportFeedback.toggleAttribute('data-transient', status.phase === 'ready');
  exportFeedback.dataset.tone = status.phase === 'failed' ? 'danger' : status.phase === 'ready' ? 'success' : 'neutral';
  openLatest.hidden = status.phase !== 'ready';
  openLatest.disabled = locked || reviewing;
  const libraryTitle = entries ? `Saved previews (${entries.length})` : 'Saved previews';
  title.textContent = form.hidden ? 'Recent previews' : libraryTitle;
  empty.hidden = entries === null || entries.length > 0;
  manage.textContent = managing ? 'Done' : 'Manage';
  manage.disabled = busy || reviewing || !entries?.length;
  reload.hidden = managing;
  reload.disabled = busy || reviewing;
  selectionBar.hidden = !managing && !reviewing;
  selectionEdit.hidden = reviewing || !managing;
  confirmation.hidden = !reviewing;
  selectAll.textContent = selected.size === entries?.length ? 'Clear selection' : 'Select all';
  selectAll.disabled = locked;
  count.textContent = `${selected.size} selected`;
  deleteSelected.disabled = locked || !selected.size;
  confirmMessage.textContent = `Permanently delete ${label(deleteCount, 'saved preview')} and ${deleteCount === 1 ? 'its' : 'their'} files?`;
  confirm.textContent = `Delete ${label(deleteCount, 'preview')}`;
  confirm.disabled = locked || !deleteCount;
  cancel.disabled = locked;
  gridButton.setAttribute('aria-pressed', String(layout === 'grid'));
  listButton.setAttribute('aria-pressed', String(layout === 'list'));
  showMore.hidden = form.hidden || managing || (entries?.length ?? 0) <= recentLimit;
  showMore.textContent = expanded ? 'Show recent' : `Show all ${entries?.length ?? 0}`;
  for (const [id, row] of rows) {
    row.card.classList.toggle('selected', selected.has(id));
    row.control.disabled = locked || reviewing;
    if (row.control instanceof HTMLInputElement) row.control.checked = selected.has(id);
  }
}

const rows = new Map<string, { card: HTMLLIElement; control: HTMLInputElement | HTMLButtonElement }>();
const thumbnailCache = new Map<string, Promise<string | null>>();
const thumbnailObserver = new IntersectionObserver(changes => {
  for (const { target, isIntersecting } of changes) {
    if (!isIntersecting || !(target instanceof HTMLElement)) continue;
    thumbnailObserver.unobserve(target);
    const id = target.dataset.id;
    if (id) void showThumbnail(target, id);
  }
}, { rootMargin: '120px' });

async function showThumbnail(target: HTMLElement, id: string) {
  let loading = thumbnailCache.get(id);
  if (!loading) {
    loading = frame.plugin.request('xd.thumbnail', { id }).catch(() => null);
    thumbnailCache.set(id, loading);
  }
  const src = await loading;
  if (!target.isConnected || !src || !/^data:image\/(?:png|jpeg|gif|webp);base64,/.test(src)) return;
  const image = document.createElement('img');
  image.alt = '';
  image.draggable = false;
  image.decoding = 'async';
  image.addEventListener('load', () => target.classList.add('has-image'), { once: true });
  image.addEventListener('error', () => image.remove(), { once: true });
  image.src = src;
  target.append(image);
}

function renderPreviews() {
  popup.close();
  const focusId = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('[data-preview]')?.dataset.preview : undefined;
  thumbnailObserver.disconnect();
  rows.clear();
  previews.className = `previews ${layout}`;
  const shown = mode !== 'browse' || expanded ? entries : entries?.slice(0, recentLimit);
  const ordered = shown?.map(entry => entry.id) ?? [];
  previews.replaceChildren(...(shown ?? []).map(entry => {
    const card = document.createElement('li');
    card.className = 'preview';
    card.dataset.preview = entry.id;
    const thumbnail = document.createElement('span');
    thumbnail.className = 'thumbnail';
    thumbnail.dataset.id = entry.id;
    thumbnail.setAttribute('aria-hidden', 'true');
    const placeholder = document.createElement('span');
    placeholder.className = 'placeholder';
    thumbnail.append(placeholder);
    thumbnailObserver.observe(thumbnail);
    const body = document.createElement('span');
    body.className = 'preview-body';
    const name = document.createElement('span');
    name.className = 'preview-title';
    name.textContent = name.title = entry.name;
    const date = document.createElement('span');
    date.className = 'preview-date';
    const screenCount = label(entry.screenCount, 'screen');
    date.textContent = `${formatDate.format(entry.savedAt)} · ${screenCount}`;
    body.append(name, date);
    let control: HTMLInputElement | HTMLButtonElement;
    if (mode === 'browse') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'preview-content';
      button.append(thumbnail, body);
      button.title = entry.name;
      button.setAttribute('aria-label', `Open ${entry.name}, ${layout === 'grid' ? screenCount : date.textContent}`);
      if (editorDocument) {
        button.setAttribute('aria-haspopup', 'menu');
        button.addEventListener('click', () => popup.show(button, previewOpenMenu(entry.id), `Open ${entry.name}`));
      } else {
        button.addEventListener('click', () => { void openPreview(entry.id, 'orca'); });
      }
      card.append(button);
      control = button;
    } else {
      card.dataset.managing = '';
      const content = document.createElement('div');
      content.className = 'preview-content';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'check';
      checkbox.setAttribute('aria-label', `Select ${entry.name}, ${layout === 'grid' ? screenCount : date.textContent}`);
      body.append(checkbox);
      content.append(thumbnail, body);
      card.append(content);
      card.addEventListener('click', event => {
        if (mode !== 'select' || checkbox.disabled) return;
        const checked = event.target === checkbox ? checkbox.checked : !selected.has(entry.id);
        selected = selectRange(ordered, selected, anchor, entry.id, event.shiftKey, checked);
        if (!event.shiftKey || !anchor) anchor = entry.id;
        updateControls();
      });
      control = checkbox;
    }
    card.addEventListener('contextmenu', event => {
      event.preventDefault();
      const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
      showPreviewMenu(entry, control, point);
    });
    card.addEventListener('keydown', event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      showPreviewMenu(entry, control);
    });
    rows.set(entry.id, { card, control });
    return card;
  }));
  updateControls();
  if (focusId) rows.get(focusId)?.control.focus({ preventScroll: true });
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (pendingDelete) return;
  void run(async () => {
    status = { phase: 'idle' };
    updateControls();
    status = await frame.plugin.request('xd.start', { url: url.value.trim() });
    if (status.phase === 'ready') await loadHistory();
  });
});
url.addEventListener('input', updateControls);
openLatest.addEventListener('click', () => {
  if (status.phase === 'ready') popup.show(openLatest, previewOpenMenu(status.id), 'Open saved preview');
});
function setLayout(next: typeof layout) {
  layout = next;
  localStorage.setItem('adobe-xd-layout', next);
  renderPreviews();
}
gridButton.addEventListener('click', () => setLayout('grid'));
listButton.addEventListener('click', () => setLayout('list'));
reload.addEventListener('click', () => void run(async () => { await refresh(true); }));
showMore.addEventListener('click', () => { expanded = !expanded; renderPreviews(); });
manage.addEventListener('click', () => {
  mode = mode === 'browse' ? 'select' : 'browse';
  selected.clear();
  anchor = undefined;
  renderPreviews();
});
selectAll.addEventListener('click', () => {
  selected = new Set(selected.size === entries?.length ? [] : entries?.map(entry => entry.id));
  anchor = undefined;
  updateControls();
});
deleteSelected.addEventListener('click', () => beginDelete([...selected]));
cancel.addEventListener('click', () => {
  const id = pendingDelete?.[0];
  pendingDelete = null;
  updateControls();
  if (mode === 'select') deleteSelected.focus();
  else if (id) rows.get(id)?.control.focus({ preventScroll: true });
});
confirm.addEventListener('click', () => void run(async () => {
  const ids = pendingDelete;
  if (!ids) return;
  const { entries: remaining, failedIds, filesRemainingCount } = await frame.plugin.request('xd.remove', { ids, confirmed: true });
  pendingDelete = null;
  entries = remaining;
  const latestId = status.phase === 'ready' ? status.id : undefined;
  if (latestId && ids.includes(latestId) && !entries.some(entry => entry.id === latestId)) status = { phase: 'idle' };
  selected = new Set(remaining.filter(entry => selected.has(entry.id) || failedIds.includes(entry.id)).map(entry => entry.id));
  mode = selected.size ? 'select' : 'browse';
  anchor = undefined;
  if (failedIds.length) notice(errorNotice, `Could not delete ${label(failedIds.length, 'preview')}.`);
  if (filesRemainingCount) notice(warningNotice, `Removed ${label(filesRemainingCount, 'preview')} from Saved previews. Some files remain in the export folder.`);
  renderPreviews();
}));
frame.on('theme', ({ colorScheme }) => { document.documentElement.className = colorScheme; });
if (!editorDocument) {
  const historyEvents = frame.plugin.on('xd.historyChanged', refreshSidebarHistory);
  window.addEventListener('pagehide', () => historyEvents.dispose(), { once: true });
}
void run(async () => {
  await editorDocument?.get();
  await refresh(true);
});
