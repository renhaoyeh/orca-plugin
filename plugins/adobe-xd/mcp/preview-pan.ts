export function enableCanvasPan(stage: HTMLElement): void {
  let spaceHeld = false;
  let drag: { pointerId: number; x: number; y: number; viewport?: HTMLElement } | undefined;

  function updateCursor() {
    if (drag) stage.dataset.pan = 'dragging';
    else if (spaceHeld) stage.dataset.pan = 'ready';
    else delete stage.dataset.pan;
  }

  function stopDrag() {
    const pointerId = drag?.pointerId;
    drag = undefined;
    if (pointerId !== undefined && stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId);
    updateCursor();
  }

  function releaseSpace() {
    spaceHeld = false;
    stopDrag();
  }

  window.addEventListener('keydown', event => {
    if (event.code !== 'Space' || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
    if (event.target instanceof Element &&
      event.target.closest(':is(.toolbar,.viewer-rail,#specs-panel) :is(button, summary, a), input, textarea, select, [contenteditable]:not([contenteditable=false])')) return;
    event.preventDefault();
    spaceHeld = true;
    updateCursor();
  });
  window.addEventListener('keyup', event => {
    if (event.code === 'Space' && spaceHeld) releaseSpace();
  });
  window.addEventListener('blur', releaseSpace);

  stage.addEventListener('pointerdown', event => {
    if (!spaceHeld || drag || event.button !== 0 || event.pointerType !== 'mouse') return;
    const viewport = event.target instanceof Element ? event.target.closest<HTMLElement>('.board-viewport') : null;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, viewport: viewport ?? undefined };
    updateCursor();
  });
  stage.addEventListener('pointermove', event => {
    if (drag?.pointerId !== event.pointerId) return;
    const dx = drag.x - event.clientX;
    let dy = drag.y - event.clientY;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.viewport) {
      const offset = drag.viewport.scrollTop;
      drag.viewport.scrollTop += dy;
      dy -= drag.viewport.scrollTop - offset;
    }
    stage.scrollLeft += dx;
    stage.scrollTop += dy;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stage.addEventListener(type, event => {
      if (drag?.pointerId === event.pointerId) stopDrag();
    });
  }
}
