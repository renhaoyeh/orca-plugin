import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join, delimiter, extname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { checkedExport, checkedExportFile } from './export.ts';
import type { Outgoing } from './navigation.ts';

const replySchema = z.object({
  targetId: z.string().optional(), sessionId: z.string().optional(), data: z.string().optional(),
  exceptionDetails: z.object({ exception: z.object({ description: z.string().optional() }).optional() }).optional(),
  result: z.object({ value: z.unknown().optional() }).optional(),
});
const messageSchema = z.object({
  id: z.number().optional(), method: z.string().optional(), sessionId: z.string().optional(),
  result: replySchema.optional(), error: z.object({ message: z.string().optional() }).optional(),
});
type CDPReply = z.infer<typeof replySchema>;
type CDPMessage = { id?: number; method?: string; sessionId?: string; result?: CDPReply; error?: { message?: string } };
type CDPResult = { resolve(value: CDPReply): void; reject(error: Error): void };
const pointSchema = z.object({ x: z.number(), y: z.number() });
const clipSchema = pointSchema.extend({ width: z.number().positive(), height: z.number().positive(), scale: z.literal(1) });
type PointerPoint = z.infer<typeof pointSchema>;
const pointerTargetsSchema = z.array(z.object({
  instance: z.number(), parent: z.number().nullable(), id: z.string(),
  current: z.string(), state: z.string(), expected: z.string(), point: pointSchema.nullable(), coveredBy: z.string().nullable(),
}));
const browserReportSchema = z.looseObject({
  pass: z.boolean(), stats: z.looseObject({ unresolved: z.array(z.unknown()), unsupported: z.array(z.unknown()) }),
  brokenImages: z.array(z.string()), results: z.array(z.unknown()),
  warnings: z.array(z.object({ resource: z.string(), error: z.string() })).optional(),
});
type PointerResult = { id: string; pass: boolean; reason?: string; skipped?: true };
const fontDiagnosticsSchema = z.object({
  loadedFaces: z.array(z.object({ family: z.string(), weight: z.string(), style: z.string() })),
  computedFonts: z.array(z.object({ id: z.string().optional(), family: z.string(), size: z.string(), weight: z.string(),
    style: z.string(), letterSpacing: z.string(), textTransform: z.string() })),
  lineBaselines: z.array(z.object({ id: z.string().optional(), text: z.string(), top: z.number(), offset: z.number() })),
});
const visualComparisonSchema = z.object({ meanAbsoluteError: z.number(), differentPixels: z.number(), pixelCount: z.number() });

// Run against the live document so previously exported previews can also be verified.
const installPointerProbe = `(()=>{
  const ids = new WeakMap();
  let sequence = 0;
  const instance = el => {
    if (!ids.has(el)) ids.set(el, ++sequence);
    return ids.get(el);
  };
  window.xdPointerTargets = (filter) => {
    const controls = new Map();
    for (const c of xdPreview.controls) {
      if (!c.el.isConnected) continue;
      const hover = c.supported.find(e => e.state === c.persistent && e.trigger === 'hover' && e.resolved);
      if (hover) controls.set(c.el, { c, hover });
    }
    function owner(el) {
      for (let current = el; current; current = current.parentElement) {
        if (!controls.has(current)) continue;
        const bounds = current.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0) return current;
      }
      return null;
    }
    return Array.from(controls).flatMap(([el, {c, hover}]) => {
      const id = instance(el);
      if (filter.instance !== undefined && id !== filter.instance) return [];
      const parent = owner(el.parentElement);
      const parentId = parent ? instance(parent) : null;
      if (filter.parent !== undefined && parentId !== filter.parent) return [];
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [];
      let point = null;
      for (const [xRatio,yRatio] of filter.position ? [[.5,.5],[.25,.25],[.75,.25],[.25,.75],[.75,.75],[.5,.1],[.5,.9]] : []) {
        const x = rect.left + rect.width*xRatio;
        const y = rect.top + rect.height*yRatio;
        if (owner(document.elementFromPoint(x,y)) === el) { point = {x,y}; break; }
      }
      // A layer drawn above the control in the design blocks it in Adobe's viewer too.
      const top = filter.position && !point ? document.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2)?.closest('.xd-node') : null;
      const coveredBy = top && !el.contains(top) && !top.contains(el) ? top.dataset.xdName || top.dataset.xdId || 'another layer' : null;
      return [{ instance: id, parent: parentId, id: c.node.id,
        current: c.current, state: c.persistent, expected: hover.target, point, coveredBy }];
    });
  };
})()`;

async function chromePath(): Promise<string> {
  const candidates = process.env.XD_CHROME_PATH ? [process.env.XD_CHROME_PATH] : process.platform === 'win32'
    ? [join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
      join(process.env.PROGRAMFILES || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
      join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ...(process.env.PATH || '').split(delimiter).filter(Boolean).flatMap(p => ['google-chrome', 'chromium', 'chromium-browser'].map(n => join(p, n)))];
  for (const candidate of candidates) { try { await access(candidate); return candidate; } catch {} }
  throw Error('Chrome or Edge was not found. Set XD_CHROME_PATH to its executable.');
}

type Browser = {
  call(method: string, params?: Record<string, unknown>): Promise<CDPReply>;
  evaluate(expression: string): Promise<unknown>;
};
async function withBrowser<Result>(executable: string, page: string, size: { width: number; height: number }, reduceMotion: boolean, deviceScaleFactor: number,
  inspect: (browser: Browser) => Promise<Result>): Promise<Result> {
  const profile = await mkdtemp(join(tmpdir(), 'orca-adobe-xd-chrome-'));
  const chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let socket: WebSocket | undefined;
  const pending = new Map<number, CDPResult>();
  let deadline: NodeJS.Timeout | undefined;
  const exited = new Promise<void>(resolve => { chrome.once('exit', () => resolve()); chrome.once('error', () => resolve()); });
  async function run() {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let stderr = '';
      chrome.once('error', () => reject(Error('Could not start the background browser.')));
      chrome.once('exit', () => reject(Error('Background browser exited before startup.')));
      chrome.stderr.on('data', b => {
        stderr = (stderr + b).slice(-16000);
        const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) resolve(match[1]);
      });
    });
    const ws = new WebSocket(endpoint); socket = ws;
    await new Promise<void>((resolve, reject) => { ws.addEventListener('open', () => resolve(), { once: true }); ws.addEventListener('error', () => reject(Error('Browser connection failed.')), { once: true }); });
    let id = 0;
    let pageLoad: { sessionId: string; resolve: () => void } | undefined;
    socket.addEventListener('message', e => {
      if (typeof e.data !== 'string') return;
      let m: z.infer<typeof messageSchema>;
      try { m = messageSchema.parse(JSON.parse(e.data)); }
      catch { for (const p of pending.values()) p.reject(Error('Invalid browser protocol message.')); pending.clear(); return; }
      if (pageLoad && m.sessionId === pageLoad.sessionId && m.method === 'Page.loadEventFired') {
        pageLoad.resolve();
        pageLoad = undefined;
      }
      if (typeof m.id === 'number') { const callback = pending.get(m.id); if (callback) { pending.delete(m.id); m.error ? callback.reject(Error(m.error.message || 'Browser protocol error.')) : callback.resolve(m.result || {}); } }
    });
    ws.addEventListener('close', () => { for (const p of pending.values()) p.reject(Error('Browser connection closed.')); pending.clear(); });
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CDPReply> => new Promise((resolve, reject) => {
      const key = ++id; pending.set(key, { resolve, reject }); ws.send(JSON.stringify({ id: key, method, params, sessionId }));
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    if (!targetId) throw Error('Browser did not create a debugging target.');
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    if (!sessionId) throw Error('Browser did not attach to the debugging target.');
    const call = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
    const evaluate = async (expression: string): Promise<unknown> => {
      const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || 'Preview script failed.');
      return r.result?.value;
    };
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: Math.max(600, Math.ceil(size.width + 40)), height: Math.max(400, Math.ceil(size.height + 200)), deviceScaleFactor, mobile: false });
    if (reduceMotion) await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const loaded = new Promise<void>(resolve => { pageLoad = { sessionId, resolve }; });
    await call('Page.navigate', { url: pathToFileURL(page).href });
    await loaded;
    return inspect({ call, evaluate });
  }
  try {
    return await Promise.race([run(), new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(Error('XD browser verification timed out after 60 seconds.')), 60000); })]);
  } finally {
    clearTimeout(deadline);
    socket?.close();
    if (chrome.exitCode === null) chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

type ScreenCheck = { directory: string; page: string; size: { width: number; height: number }; preview: string;
  reportPath: string; warnings: { code?: string }[]; limitations: string[]; shared?: { thumbnail: string | null; outgoing: Outgoing[] } };
async function verifyPage(executable: string, screen: ScreenCheck) {
  const page = await checkedExportFile(screen.directory, screen.page);
  return withBrowser(executable, page, screen.size, Boolean(screen.shared), 2, async ({ call, evaluate }) => {
    await evaluate("document.documentElement.setAttribute('data-xd-native','')");
    await evaluate('window.xdRendererReady.then(() => document.fonts.ready).then(() => null)');
    const report = browserReportSchema.parse(await evaluate('window.xdVerify()'));
    const fontDiagnostics = process.env.XD_MCP_FONT_DIAGNOSTICS === '1' ? fontDiagnosticsSchema.parse(await evaluate(`(()=>({loadedFaces:[...document.fonts].filter(f=>f.status==='loaded').map(f=>({family:f.family.replace(/^['"]|['"]$/g,''),weight:f.weight,style:f.style})),computedFonts:[...document.querySelectorAll('#artboard span')].map(el=>{const s=getComputedStyle(el);return {id:el.closest('.xd-node')?.dataset.xdId,family:s.fontFamily,size:s.fontSize,weight:s.fontWeight,style:s.fontStyle,letterSpacing:s.letterSpacing,textTransform:s.textTransform};}),lineBaselines:[...document.querySelectorAll('[data-xd-baseline-offset]')].map(el=>({id:el.closest('.xd-node')?.dataset.xdId,text:el.textContent,top:parseFloat(el.style.top),offset:parseFloat(el.dataset.xdBaselineOffset)}))}))()`)) : undefined;
    const realPointer: PointerResult[] = [];
    await evaluate("document.querySelector('#verification').remove()");
    await evaluate(installPointerProbe);
    const pointerTargets = async (filter: { instance?: number; parent?: number | null; position?: boolean }) =>
      pointerTargetsSchema.parse(await evaluate(`xdPointerTargets(${JSON.stringify(filter)})`));
    const settle = () => evaluate(`Promise.race([Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))),new Promise(resolve=>setTimeout(resolve,1500))]).then(()=>null)`);
    const move = (point: PointerPoint) => call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    async function verifyHover(instance: number, leave: PointerPoint): Promise<void> {
      const [before] = await pointerTargets({ instance, position: true });
      if (!before) throw Error('Hover target disappeared before pointer verification.');
      if (!before.point) {
        realPointer.push(before.coveredBy
          ? { id: before.id, pass: true, skipped: true, reason: `covered by "${before.coveredBy}" in the design` }
          : { id: before.id, pass: false, reason: 'no hittable point' });
        return;
      }
      await move(before.point);
      await settle();
      const [active] = await pointerTargets({ instance, position: true });
      const entered = active?.current === before.expected ? active : undefined;
      const children = entered ? await pointerTargets({ parent: instance }) : [];
      if (entered?.point) {
        // Keep the owning component hovered while exercising its actual, newly mounted descendants.
        for (const child of children) await verifyHover(child.instance, entered.point);
      } else if (entered) {
        // The same pointer can enter a nested control whose hover state covers the whole owner.
        for (const child of children) realPointer.push(child.current === child.expected ? { id: child.id, pass: true }
          : { id: child.id, pass: false, reason: 'no pointer position keeps the owner hovered without activating a nested control' });
      }
      await move(leave);
      await settle();
      const [restored] = await pointerTargets({ instance });
      const reason = !entered ? 'hover state did not activate' : restored?.current !== before.state ? 'default state did not restore' : undefined;
      realPointer.push({ id: before.id, pass: reason === undefined, ...(reason && { reason }) });
    }
    for (const root of await pointerTargets({ parent: null })) await verifyHover(root.instance, { x: 0, y: 0 });
    await evaluate('document.fonts.ready.then(() => null)');
    // Like Adobe's viewer, render at twice the density and average each 2×2 block down to design pixels.
    // The page itself is laid out at 2×, so backdrop filters still sample at their original coordinates.
    const clip = clipSchema.parse(await evaluate(`(()=>{const r=document.querySelector('#artboard').getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1};})()`));
    const dense = await call('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
    if (!dense.data) throw Error('Browser did not return a screenshot.');
    const png = z.string().parse(await evaluate(downsample(dense.data)));
    await writeFile(screen.preview, Buffer.from(png, 'base64'));
    const reference = screen.shared ? (screen.shared.thumbnail ? await referenceData(screen.directory, screen.shared.thumbnail) : undefined)
      : await evaluate('xdInput.images.reference');
    const visualComparison = typeof reference === 'string' ? visualComparisonSchema.parse(await evaluate(`(async()=>{const a=new Image(),b=new Image();a.src=${JSON.stringify(`data:image/png;base64,${png}`)};b.src=${JSON.stringify(reference)};await Promise.all([a.decode(),b.decode()]);const c=document.createElement('canvas');c.width=b.naturalWidth;c.height=b.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(b,0,0);const expected=ctx.getImageData(0,0,c.width,c.height);ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(a,0,0,c.width,c.height);const actual=ctx.getImageData(0,0,c.width,c.height);let total=0,different=0;for(let i=0;i<actual.data.length;i+=4){let diff=0;for(let k=0;k<3;k++){const d=Math.abs(actual.data[i+k]-expected.data[i+k]);total+=d;diff+=d;}if(diff>90)different++;}return {meanAbsoluteError:total/(c.width*c.height*3),differentPixels:different,pixelCount:c.width*c.height};})()`)) : undefined;
    const navigationPass = !screen.shared || await verifyNavigation(evaluate, screen.shared.outgoing);
    const pass = report.pass && report.brokenImages.length === 0 && realPointer.every(r => r.pass) && navigationPass;
    const complete = pass && report.stats.unresolved.length === 0 && report.stats.unsupported.length === 0
      && !screen.warnings.some(warning => warning.code !== 'font-local-only') && !report.warnings?.length;
    const verification = { ...report, pass, complete, realPointer, ...(fontDiagnostics && { fontDiagnostics }),
      ...(visualComparison && { visualComparison }), ...(screen.shared && { navigationPass }), limitations: screen.limitations };
    await writeFile(screen.reportPath, JSON.stringify(verification, null, 2));
    return { ...verification, directory: screen.directory, preview: screen.preview, report: screen.reportPath };
  });
}

/** Browser script that box-averages a 2× PNG to half size and returns the result as base64 PNG. */
function downsample(png: string): string {
  return `(async()=>{const img=new Image();img.src=${JSON.stringify(`data:image/png;base64,${png}`)};await img.decode();`
    + `const sw=img.naturalWidth,sh=img.naturalHeight,w=Math.max(1,Math.floor(sw/2)),h=Math.max(1,Math.floor(sh/2));`
    + `const src=document.createElement('canvas');src.width=sw;src.height=sh;const sctx=src.getContext('2d');sctx.drawImage(img,0,0);`
    + `const s=sctx.getImageData(0,0,sw,sh).data,out=new ImageData(w,h),o=out.data;`
    + `for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;for(let k=0;k<4;k++){let sum=0;`
    + `for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){const sx=Math.min(sw-1,x*2+dx),sy=Math.min(sh-1,y*2+dy);sum+=s[(sy*sw+sx)*4+k];}`
    + `o[i+k]=Math.round(sum/4);}}`
    + `const dst=document.createElement('canvas');dst.width=w;dst.height=h;dst.getContext('2d').putImageData(out,0,0);`
    + `return dst.toDataURL('image/png').slice('data:image/png;base64,'.length);})()`;
}

async function referenceData(directory: string, thumbnail: string): Promise<string> {
  const path = await checkedExportFile(directory, thumbnail);
  const type = extname(path).slice(1).replace(/^jpg$/, 'jpeg');
  return 'data:image/' + type + ';base64,' + (await readFile(path)).toString('base64');
}

async function verifyNavigation(evaluate: Browser['evaluate'], outgoing: Outgoing[]): Promise<boolean> {
  const expected = outgoing.filter(link => link.page).map(link => [link.nodeId, link.target, basename(link.page ?? '')]);
  return (await evaluate(`(()=>{const expected=${JSON.stringify(expected)};const rendered=[...document.querySelectorAll('a[data-xd-navigation]')];const mounted=new Set([...document.querySelectorAll('[data-xd-id]')].map(el=>el.dataset.xdId));return rendered.every(a=>expected.some(([node,target,href])=>a.dataset.xdSource===node&&a.dataset.xdNavigation===target&&a.getAttribute('href')===href))&&expected.every(([node])=>!mounted.has(node)||rendered.some(a=>a.dataset.xdSource===node));})()`)) === true;
}

function verificationError(error: unknown): string {
  return error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[URL]') : 'Browser verification failed.';
}

export async function verifyExport(home: string, input: string) {
  const { directory, manifest } = await checkedExport(home, input);
  const executable = await chromePath();
  const preview = join(directory, 'preview.png'), report = join(directory, 'verification.json');
  if (manifest.version === 1) return verifyPage(executable, { directory, page: 'index.html', size: manifest.artboard.bounds,
    warnings: manifest.warnings, limitations: manifest.limitations, preview, reportPath: report,
  });

  const files = manifest.screens.map(screen => ({ id: screen.id, page: screen.page, thumbnail: screen.thumbnail }));
  let index: { pass: boolean; links: number; error?: string };
  try {
    const page = await checkedExportFile(directory, manifest.index);
    index = await withBrowser(executable, page, { width: 1240, height: 680 }, true, 1, async ({ call, evaluate }) => {
      const links = z.array(z.object({ id: z.string(), page: z.string(), thumbnail: z.string().nullable(), thumbnailLoaded: z.boolean() }));
      const actual = links.parse(await evaluate(`(async()=>{const anchors=[...document.querySelectorAll('a[data-screen]')];return Promise.all(anchors.map(async a=>{const img=a.querySelector('img');if(img)await img.decode().catch(()=>{});return {id:a.dataset.screen,page:a.getAttribute('href'),thumbnail:img?.getAttribute('src')??null,thumbnailLoaded:!img||img.naturalWidth>0};}));})()`));
      const pass = actual.length === files.length && actual.every((link, i) => link.id === files[i].id
        && link.page === files[i].page && link.thumbnail === files[i].thumbnail && link.thumbnailLoaded);
      const shot = await call('Page.captureScreenshot', { format: 'png' });
      if (!shot.data) throw Error('Browser did not return an index screenshot.');
      await writeFile(preview, Buffer.from(shot.data, 'base64'));
      return { pass, links: actual.length };
    });
  } catch (error) {
    index = { pass: false, links: 0, error: verificationError(error) };
  }

  const output = join(directory, 'verification');
  await mkdir(output, { recursive: true });
  const screens = [];
  for (const screen of manifest.screens) {
    const stem = basename(screen.page, '.html');
    try {
      const result = await verifyPage(executable, { directory, page: screen.page, size: screen.size, warnings: screen.warnings,
        limitations: manifest.limitations, preview: join(output, stem + '.png'), reportPath: join(output, stem + '.json'), shared: screen });
      screens.push({ id: screen.id, page: screen.page, pass: result.pass, complete: result.complete, preview: result.preview,
        report: result.report, ...(result.warnings && { warnings: result.warnings }) });
    } catch (error) {
      screens.push({ id: screen.id, page: screen.page, pass: false, complete: false, error: verificationError(error) });
    }
  }
  const pass = index.pass && screens.every(screen => screen.pass);
  const complete = pass && !manifest.warnings.some(warning => warning.code !== 'font-local-only') && screens.every(screen => screen.complete);
  const verification = { pass, complete, index, screens, warnings: manifest.warnings, limitations: manifest.limitations };
  await writeFile(report, JSON.stringify(verification, null, 2));
  return { ...verification, directory, ...(index.error ? {} : { preview }), report };
}
