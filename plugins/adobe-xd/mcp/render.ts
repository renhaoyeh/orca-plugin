/* Experimental AGC renderer: geometry and interaction GUIDs come from XD. */
import { collectFontUsages, resolveFont } from './font-model.ts';
import type { EffectiveFont, FontInput } from './font-model.ts';
import { loadPreviewFonts, previewFontFamily } from './fonts.ts';
import type { Outgoing } from './navigation.ts';
import { animateLayers, animationTiming, frameShifts, snapshotLayers } from './auto-animate.ts';
import { enableCanvasPan } from './preview-pan.ts';
import { enableSpecs } from './preview-inspector.ts';
import { persistViewInUrl } from './preview-url.ts';
import type { previewSpecs } from './design-specs.ts';
type RGB = { r: number; g: number; b: number };
type XDColor = { value?: RGB; alpha?: number };
type Point = { x: number; y: number };
type ShapeData = { type: string; x?: number; y?: number; width?: number; height?: number; cx?: number; cy?: number; r?: number | number[]; rx?: number; path?: string; points?: Point[]; x1?: number; y1?: number; x2?: number; y2?: number };
type Gradient = {
  units?: string;
  x1?: number; y1?: number; x2?: number; y2?: number;
  meta?: { ux?: { gradientResources?: { type?: string; stops?: { offset: number; color?: XDColor }[] } } };
};
type Fill = { type?: string; color?: XDColor; gradient?: Gradient; pattern?: { meta?: { ux?: { uid?: string } } } };
type ShapeFilter = { type?: string; visible?: boolean; params?: { backgroundEffect?: boolean; blurAmount?: number; brightnessAmount?: number; fillOpacity?: number } };
type Font = FontInput;
type TextStyle = FontInput;
type TextRun = { stringRange: { startIndex: number; length: number }; style?: TextStyle };
type Interaction = { id?: string; guid?: string; enabled?: boolean; valid?: boolean; triggerEvent?: string; action?: string; properties?: { destination?: string; transition?: string; duration?: number; easing?: string }; data?: { interaction?: Interaction } };
type XDNode = { id: string; name?: string; type: string; visible?: boolean; children?: XDNode[]; group?: { children?: XDNode[] }; artboard?: { children?: XDNode[] }; shape?: ShapeData; style?: { fill?: Fill; stroke?: { type?: string; align?: string; width?: number; dash?: number[]; color?: { value?: RGB } }; filters?: ShapeFilter[]; opacity?: number; font?: Font; textAttributes?: { paragraphAlign?: string; textTransform?: string } }; text?: { rawText: string; frame?: { type?: string; width?: number } }; transform?: { a?: number; b?: number; c?: number; d?: number; tx?: number; ty?: number }; meta?: { ux?: UXData } };
type UXData = { width?: number; height?: number; symbolPaddingLeft?: number; symbolPaddingTop?: number; states?: XDNode[]; stateId?: string; symbolId?: string; interactions?: Interaction[]; rangedStyles?: (TextStyle & { length?: number; fill?: { value?: number }; underline?: boolean; strikethrough?: boolean })[]; outlinesLayout?: { static?: { paragraphs?: { lines: { runs?: TextRun[]; layoutBounds?: { left?: number; right?: number }; position?: number }[] }[] } }; isMaskGroup?: boolean; clipPathResources?: { children?: XDNode[] } };
type Transition = { state: string | undefined; trigger?: string; target?: string; resolved: boolean };
type StateId = string | undefined;
type HoverDraw = { point: Point; animate: boolean };
type Control = { el: HTMLElement; node: XDNode; current: StateId; persistent: StateId; supported: Transition[]; byState: Map<StateId, XDNode>; entries(state: StateId): Interaction[]; draw(state: StateId): void; enter(hover?: HoverDraw): void; reset(state: StateId): void };
type XDInput = { agc: { children: XDNode[]; artboards: Record<string, { x: number; y: number; width: number; height: number; name?: string; viewportHeight?: number }> }; interactions: { interactions?: Record<string, Interaction[]> }; globals: { colors?: Record<string, { name?: string; color?: XDColor }> }; images: Record<string, string>; navigation?: unknown; specs?: ReturnType<typeof previewSpecs> };
type VerificationReport = { stats: { unresolved: unknown[]; unsupported: unknown[] }; results: { pass: boolean; [key: string]: unknown }[]; pass: boolean; brokenImages: string[]; realPointer?: { pass: boolean; [key: string]: unknown }[]; complete?: boolean; limitations?: string[] };
declare global { interface Window { xdInput: unknown; xdPreview: { stats: unknown; controls: Control[] }; xdRendererReady: Promise<void>; xdVerify: () => Promise<VerificationReport> } }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function isXDInput(value: unknown): value is XDInput {
  if (!isRecord(value) || !isRecord(value.agc) || !Array.isArray(value.agc.children) || !isRecord(value.agc.artboards) || !isRecord(value.interactions) || !isRecord(value.images)) return false;
  return value.images && Object.values(value.images).every(image => typeof image === 'string');
}
function element<T extends HTMLElement>(selector: string): T { const found = document.querySelector<T>(selector); if (!found) throw Error(`Preview element ${selector} is missing.`); return found; }
const rawInput = window.xdInput;
if (!isXDInput(rawInput)) throw Error('XD preview input is malformed.');
const {agc, interactions, images, specs} = rawInput;
const navigation = new Map<string, Outgoing[]>();
if (Array.isArray(rawInput.navigation)) for (const entry of rawInput.navigation) {
  if (!isRecord(entry) || typeof entry.nodeId !== 'string' || typeof entry.target !== 'string'
      || !/^[A-Za-z0-9_-]+$/.test(entry.target) || (entry.trigger !== 'tap' && entry.trigger !== 'hover')
      || typeof entry.page !== 'string' || !/^[A-Za-z0-9_-]+\.html$/.test(entry.page)) continue;
  const links = navigation.get(entry.nodeId) ?? [];
  links.push({ nodeId: entry.nodeId, target: entry.target, trigger: entry.trigger, page: entry.page });
  navigation.set(entry.nodeId, links);
}

function attachNavigation(container: HTMLElement, node: XDNode, instance = node): void {
  const links = navigation.get(node.id);
  const tap = links?.find(link => link.trigger === 'tap');
  const hover = links?.find(link => link.trigger === 'hover');
  const link = tap ?? hover;
  if (!link?.page) return;
  const anchor = document.createElement('a');
  anchor.href = link.page;
  anchor.dataset.xdNavigation = link.target;
  anchor.dataset.xdSource = node.id;
  anchor.setAttribute('aria-label', node.name || `Open screen ${link.target}`);
  const width = ux(node).width ?? ux(instance).width ?? node.shape?.width;
  const height = ux(node).height ?? ux(instance).height ?? node.shape?.height;
  Object.assign(anchor.style, { position: 'absolute', pointerEvents: 'auto', cursor: 'pointer',
    left: `${node.shape?.x ?? 0}px`, top: `${node.shape?.y ?? 0}px`, width: `${width ?? 0}px`, height: `${height ?? 0}px` });
  if (!width || !height) queueMicrotask(() => {
    if (!anchor.isConnected) return;
    const origin = container.getBoundingClientRect();
    const zoom = container.currentCSSZoom || 1;
    const boxes = [...container.querySelectorAll('rect,path,circle,polygon,img,.xd-node[data-xd-type="text"] span')]
      .map(element => element.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0);
    if (!boxes.length) return;
    const left = Math.min(...boxes.map(box => box.left)), top = Math.min(...boxes.map(box => box.top));
    Object.assign(anchor.style, { left: `${(left - origin.left) / zoom}px`, top: `${(top - origin.top) / zoom}px`,
      width: `${(Math.max(...boxes.map(box => box.right)) - left) / zoom}px`,
      height: `${(Math.max(...boxes.map(box => box.bottom)) - top) / zoom}px` });
  });
  anchor.addEventListener('click', event => event.stopPropagation());
  if (hover?.page) {
    const href = hover.page;
    anchor.addEventListener('pointerenter', event => {
      if (event.isTrusted && !document.documentElement.hasAttribute('data-xd-native')) location.assign(href);
    });
  }
  container.prepend(anchor);
}
const children = (n: XDNode): XDNode[] => n.children || n.group?.children || n.artboard?.children || [];
const ux = (n: XDNode): UXData => n.meta?.ux || {};
const collectTextRuns = (data: UXData): TextRun[] =>
  (data.outlinesLayout?.static?.paragraphs || []).flatMap(p => p.lines).flatMap(line => line.runs || []);
const events = new Map(Object.values(interactions.interactions || {}).flat().filter((e): e is Interaction & { id: string } => typeof e.id === 'string').map(e => [e.id,e]));
const stats: {nodes:number;components:number;hover:number;tap:number;unresolved:unknown[];unsupported:string[]} = {nodes:0,components:0,hover:0,tap:0,unresolved:[],unsupported:[]};
const controls: Control[] = [];
let mousePosition: Point | undefined;
document.addEventListener('pointermove', event => {
  if (event.isTrusted && event.pointerType === 'mouse') mousePosition = { x: event.clientX, y: event.clientY };
}, { capture: true, passive: true });
document.documentElement.addEventListener('pointerleave', () => { mousePosition = undefined; });
let previewFonts: Awaited<ReturnType<typeof loadPreviewFonts>>;
let verifyingStateHandlers = false;
const svgNS = 'http://www.w3.org/2000/svg';
function color(c?: XDColor): string { const v=c?.value; return v ? `rgba(${v.r},${v.g},${v.b},${c.alpha??1})` : 'none'; }
function svg(tag: string, attrs: Record<string, string | number | undefined> = {}): SVGSVGElement { const el=document.createElementNS(svgNS,tag) as SVGSVGElement; for(const [k,v]of Object.entries(attrs))if(v!=null)el.setAttribute(k,String(v)); return el; }
let gradientSequence = 0;
function shapeFill(root: SVGElement, fill?: Fill): string {
  if (fill?.type === 'solid') return color(fill.color);
  if (fill?.type !== 'gradient') return 'none';
  const gradient = fill.gradient;
  const resource = gradient?.meta?.ux?.gradientResources;
  if (!gradient || resource?.type !== 'linear' || !Array.isArray(resource.stops)
      || !resource.stops.length || (gradient.units !== undefined && gradient.units !== 'objectBoundingBox')) {
    stats.unsupported.push('gradient fill');
    return 'none';
  }
  const id = 'xd-gradient-' + (++gradientSequence);
  const definition = svg('linearGradient', {
    id, gradientUnits: 'objectBoundingBox',
    x1: gradient.x1, y1: gradient.y1, x2: gradient.x2, y2: gradient.y2,
  });
  for (const stop of resource.stops) {
    definition.append(svg('stop', { offset: stop.offset, 'stop-color': color(stop.color) }));
  }
  const defs = svg('defs');
  defs.append(definition);
  root.append(defs);
  return `url(#${id})`;
}
function backgroundBlur(n: XDNode, bounds: ShapeData): HTMLDivElement | undefined {
  const effect = n.style?.filters?.find(filter => filter.type === 'uxdesign#blur' && filter.visible !== false && filter.params?.backgroundEffect === true)?.params;
  if (!effect) return;
  const fill = n.style?.fill;
  const stroke = n.style?.stroke;
  const { blurAmount, brightnessAmount = 0, fillOpacity = 1 } = effect;
  const { x = 0, y = 0, width, height, r, rx = 0 } = bounds;
  if (bounds.type !== 'rect' || (stroke && stroke.type !== 'none') || fill?.type !== 'solid' || !fill.color?.value
      || width === undefined || height === undefined || blurAmount === undefined
      || ![width, height, blurAmount, brightnessAmount, fillOpacity].every(Number.isFinite) || blurAmount < 0) {
    stats.unsupported.push('background blur');
    return;
  }
  const tint = fill.color;
  const radius = Array.isArray(r) && r.length === 4 ? r : [typeof r === 'number' ? r : rx];
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`,
    borderRadius: radius.map(value => `${Math.max(0, value)}px`).join(' '),
    backgroundColor: color({ ...tint, alpha: Math.min(1, Math.max(0, (tint.alpha ?? 1) * fillOpacity)) }),
    backdropFilter: `blur(${blurAmount}px) brightness(${Math.max(0, 1 + brightnessAmount / 100)})`,
  });
  return panel;
}
function shape(n: XDNode): SVGSVGElement | HTMLElement {
  const s=n.shape,f=n.style?.fill,stroke=n.style?.stroke;
  if (!s) throw Error('XD shape node is missing geometry.');
  const blur = backgroundBlur(n, s);
  if (blur) return blur;
  const inset=stroke?.type!=='none'&&stroke?.align==='inside'?(stroke.width||1)/2:0;
  if(f?.type==='pattern') {
    const im=document.createElement('img'); const uid=f.pattern?.meta?.ux?.uid; im.src=uid ? images[uid]||'' : '';
    im.draggable = false;
    Object.assign(im.style,{position:'absolute',left:(s.x||0)+'px',top:(s.y||0)+'px',width:s.width+'px',height:s.height+'px',objectFit:'cover'});
    // XD lists corner radii top-left, top-right, bottom-right, bottom-left, the same order as CSS.
    if (s.type === 'rect') im.style.borderRadius = (Array.isArray(s.r) ? s.r : [s.r ?? s.rx ?? 0]).map(r => `${r}px`).join(' ');
    return im;
  }
  const root=svg('svg',{width:1,height:1});root.style.overflow='visible';root.style.position='absolute';
  let el;
  if(s.type==='rect') {
    const radius=Array.isArray(s.r)?s.r[0]:s.r,width=Math.max(0,(s.width||0)-2*inset),height=Math.max(0,(s.height||0)-2*inset);
    // XD caps an oversized radius at half the shorter side, keeping round corners. SVG would cap
    // rx and ry separately and draw elliptical ones, so cap both here.
    const corner=Math.max(0,Math.min((radius??s.rx??0)-inset,width/2,height/2));
    el=svg('rect',{x:(s.x||0)+inset,y:(s.y||0)+inset,width,height,rx:corner,ry:corner});
  }
  else if(s.type==='circle')el=svg('circle',{cx:s.cx,cy:s.cy,r:Math.max(0,(typeof s.r==='number'?s.r:0)-inset)});
  else if(s.type==='line')el=svg('line',{x1:s.x1,y1:s.y1,x2:s.x2,y2:s.y2});
  else if(s.type==='path')el=svg('path',{d:s.path});
  else if(s.type==='polygon')el=svg('polygon',{points:(s.points||[]).map((p: Point)=>`${p.x},${p.y}`).join(' ')});
  else {stats.unsupported.push(s.type);return root;}
  el.setAttribute('fill',shapeFill(root,f));
  if(stroke&&stroke.type!=='none'){el.setAttribute('stroke',color(stroke.color));el.setAttribute('stroke-width',String(stroke.width??1));if(stroke.dash?.length)el.setAttribute('stroke-dasharray',stroke.dash.join(' '));}
  root.append(el);return root;
}
function effectiveFont(style: TextStyle | Font = {}): EffectiveFont { return resolveFont(style); }
function packedColor(value: number): string {return `rgba(${(value>>>16)&255},${(value>>>8)&255},${value&255},${(value>>>24)/255})`;}
type RangedTextStyle = TextStyle & { length?: number; fill?: { value?: number }; underline?: boolean; strikethrough?: boolean };
function appendTextFragments(container: HTMLElement, raw: string, start: number, end: number, ranges: RangedTextStyle[], runs: TextRun[], base: FontInput): void {
 if (!ranges.length && !runs.length) { container.append(document.createTextNode(raw.slice(start,end).replace(/\n/g,''))); return; }
 let cursor=0;
 const parts=ranges.length?ranges.map((range,index)=>{const a=cursor,b=index===ranges.length-1?raw.length:range.length?cursor+range.length:raw.length;cursor=b;return {start:a,end:b,style:range};}):[{start:0,end:raw.length,style:undefined}];
 for(const part of parts){const a=Math.max(start,part.start),b=Math.min(end,part.end);if(b<=a)continue;
  const cuts=new Set<number>([a,b]);for(const run of runs){const ra=run.stringRange.startIndex,rb=ra+run.stringRange.length;if(ra>a&&ra<b)cuts.add(ra);if(rb>a&&rb<b)cuts.add(rb);}
  const sorted=[...cuts].sort((x,y)=>x-y);
  for(let index=0;index<sorted.length-1;index++){const from=sorted[index],to=sorted[index+1],run=runs.find(r=>r.stringRange.startIndex<=from&&r.stringRange.startIndex+r.stringRange.length>=to),inherited={...base,...part.style},font=resolveFont(run?.style||part.style||{},inherited),fragment=document.createElement('span');
   fragment.textContent=raw.slice(from,to).replace(/\n/g,'');
   Object.assign(fragment.style,{fontFamily:previewFontFamily(font,previewFonts.sources),fontSize:font.size+'px',fontWeight:String(font.weight),fontStyle:font.italic?'italic':'normal',fontSynthesis:'style'});
   if(font.charSpacing!==undefined)fragment.style.letterSpacing=`${font.charSpacing*font.size/1000}px`;
   if(font.textTransform)fragment.style.textTransform=/^(uppercase|lowercase|capitalize)$/i.test(font.textTransform)?font.textTransform.toLowerCase():'none';
   if(part.style?.fill?.value!=null)fragment.style.color=packedColor(part.style.fill.value);
   if(part.style?.underline)fragment.style.textDecoration='underline';if(part.style?.strikethrough)fragment.style.textDecoration='line-through';
   container.append(fragment);
  }
 }
}
function measureDomBaselineOffset(span: HTMLSpanElement): number {
 const marker=document.createElement('span');Object.assign(marker.style,{display:'inline-block',width:'0',height:'0',verticalAlign:'baseline'});span.append(marker);
 const offset=marker.getBoundingClientRect().top-span.getBoundingClientRect().top;marker.remove();return offset;
}
type PendingBaseline = { span: HTMLSpanElement; box: HTMLDivElement; target: number };
const pendingBaselines: PendingBaseline[]=[];
function measurePendingBaselines(root: Node): void {
 const pending=pendingBaselines.filter(item=>root.contains(item.span));if(!pending.length)return;
 const host=document.createElement('div');Object.assign(host.style,{position:'fixed',left:'-100000px',top:'0',visibility:'hidden',whiteSpace:'pre',overflow:'visible'});document.body.append(host);
 for(const item of pending){
  const measureBox=item.box.cloneNode(false) as HTMLDivElement;Object.assign(measureBox.style,{position:'relative',left:'0',top:'0',transform:'none',display:'block'});
  const measureSpan=item.span.cloneNode(true) as HTMLSpanElement;Object.assign(measureSpan.style,{left:'0',top:'0'});measureBox.append(measureSpan);host.append(measureBox);
  const offset=measureDomBaselineOffset(measureSpan);item.span.dataset.xdBaselineOffset=String(offset);item.span.style.top=`${item.target-offset}px`;measureBox.remove();
 }
 host.remove();
 for(const item of pending){const index=pendingBaselines.indexOf(item);if(index>=0)pendingBaselines.splice(index,1);}
}
function text(n: XDNode): HTMLDivElement {
 const box=document.createElement('div'),font=n.style?.font||{},effective=effectiveFont(font),raw=n.text?.rawText ?? '',base={...font,textTransform:n.style?.textAttributes?.textTransform};
 Object.assign(box.style,{position:'absolute',color:color(n.style?.fill?.color),fontFamily:previewFontFamily(effective,previewFonts.sources),fontSize:effective.size+'px',fontWeight:String(effective.weight),fontStyle:effective.italic?'italic':'normal',whiteSpace:'pre',lineHeight:'1',fontSynthesis:'style',textTransform:n.style?.textAttributes?.textTransform||'none'});
 const ranges=ux(n).rangedStyles||[],paragraphs=ux(n).outlinesLayout?.static?.paragraphs;
 const frame = n.text?.frame;
 const frameWidth = frame?.type === 'area' && typeof frame.width === 'number' && Number.isFinite(frame.width) && frame.width > 0 ? frame.width : 0;
 if(paragraphs?.length){for(const p of paragraphs)for(const line of p.lines){
  const span=document.createElement('span'),runs=line.runs||[],start=runs.length?Math.min(...runs.map(r=>r.stringRange.startIndex)):0,end=runs.length?Math.max(...runs.map(r=>r.stringRange.startIndex+r.stringRange.length)):raw.length;
  const width=(line.layoutBounds?.right||0)-(line.layoutBounds?.left||0),align=n.style?.textAttributes?.paragraphAlign,anchor=align==='center'?(frameWidth-width)/2:align==='right'?frameWidth-width:0;
  Object.assign(span.style,{position:'absolute',left:((line.layoutBounds?.left||0)+anchor)+'px',top:'0px',textTransform:n.style?.textAttributes?.textTransform||'none'});
  appendTextFragments(span,raw,start,end,ranges,runs,base);box.append(span);
  pendingBaselines.push({span,box,target:line.position||0});
 }}else if(ranges.length||collectTextRuns(ux(n)).length){appendTextFragments(box,raw,0,raw.length,ranges,collectTextRuns(ux(n)),base);box.style.top=-(effective.size)+'px';}
 else {box.textContent=raw;box.style.top=-(effective.size)+'px';}
  return box;
}
let clipSequence=0;
const textLabels = new WeakMap<HTMLElement, string>();
function singleLabels(nodes: XDNode[]): Set<string> {
  const counts = new Map<string, number>();
  function visit(node: XDNode): void {
    if (node.visible === false || node.style?.opacity === 0 || ux(node).states?.length) return;
    const label = node.text?.rawText;
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    children(node).forEach(visit);
  }
  nodes.forEach(visit);
  return new Set([...counts].filter(([, count]) => count === 1).map(([label]) => label));
}

function removeOverlappingCopies(owner: HTMLElement, originalLabels: Set<string>): void {
  const kept = new Map<string, DOMRect[]>();
  const layers = [...owner.querySelectorAll<HTMLElement>('[data-xd-type="text"]')].reverse();
  for (const layer of layers) {
    const label = textLabels.get(layer);
    if (!label || !originalLabels.has(label) || layer.closest('[data-xd-state]') !== owner
        || !layer.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(layer);
    const bounds = range.getBoundingClientRect();
    if (!bounds.width || !bounds.height) continue;
    const visible = kept.get(label) ?? [];
    const overlaps = visible.some(other => {
      const width = Math.max(0, Math.min(bounds.right, other.right) - Math.max(bounds.left, other.left));
      const height = Math.max(0, Math.min(bounds.bottom, other.bottom) - Math.max(bounds.top, other.top));
      return width * height >= 0.65 * Math.min(bounds.width * bounds.height, other.width * other.height);
    });
    if (overlaps) layer.remove();
    else kept.set(label, [...visible, bounds]);
  }
}

function render(n: XDNode, offset?: Point): HTMLDivElement {
  stats.nodes++;
  const el=document.createElement('div'),u=ux(n),t={a:1,b:0,c:0,d:1,tx:0,ty:0,...n.transform};
  t.tx += offset?.x ?? 0;
  t.ty += offset?.y ?? 0;
  const clip = u.clipPathResources?.children;
  // XD can rebase the mask and its contents between component states. Keep
  // translated masks in the parent coordinate space before matching layers.
  const maskOffset = u.isMaskGroup && clip?.length && !u.states?.length && t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1
    ? { x: t.tx, y: t.ty } : undefined;
  el.className='xd-node';el.dataset.xdId=n.id||'';el.dataset.xdName=n.name||n.type;el.dataset.xdType=n.type;
  if (u.symbolId) el.dataset.xdSymbol = u.symbolId;
  Object.assign(el.style,{position:'absolute',left:'0',top:'0',transformOrigin:'0 0',transform:`matrix(${t.a},${t.b},${t.c},${t.d},${maskOffset ? 0 : t.tx},${maskOffset ? 0 : t.ty})`});
  if(n.visible===false)el.style.display='none';
  if(n.style?.opacity!=null)el.style.opacity=String(n.style.opacity);
  if(u.width!=null)el.style.width=u.width+'px';if(u.height!=null)el.style.height=u.height+'px';
  if(u.isMaskGroup&&clip?.length){
    const id='clip-'+(++clipSequence),defs=svg('svg',{width:0,height:0});
    Object.assign(defs.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
    const cp=svg('clipPath',{id,clipPathUnits:'userSpaceOnUse'});
    function clipGeometry(node: XDNode,parent=new DOMMatrix()): SVGElement[]{
      const t={a:1,b:0,c:0,d:1,tx:0,ty:0,...node.transform};
      const matrix=parent.multiply(new DOMMatrix([t.a,t.b,t.c,t.d,t.tx,t.ty]));
      const geometry: SVGElement[]=[];
      if(node.shape){
        const drawing=shape({...node,style:{fill:{type:'solid',color:{value:{r:255,g:255,b:255}}}}});
        if(drawing.namespaceURI===svgNS)for(const leaf of [...drawing.children]){
          const svgLeaf=leaf as SVGElement;svgLeaf.setAttribute('transform',matrix.toString());geometry.push(svgLeaf);
        }
      }
      for(const child of children(node))geometry.push(...clipGeometry(child,matrix));
      return geometry;
    }
    const origin = new DOMMatrix().translate(maskOffset?.x ?? 0, maskOffset?.y ?? 0);
    cp.append(...clip.flatMap(node=>clipGeometry(node, origin)));defs.append(cp);el.append(defs);el.style.clipPath=`url(#${id})`;
  }
  if(n.type==='shape')el.append(shape(n));else if(n.type==='text'){
    if (n.text?.rawText) textLabels.set(el, n.text.rawText);
    el.append(text(n));
  }else {
    const states=u.states;
    if(states?.length){
      stats.components++;
      const alternatives=[n,...states],byState=new Map(alternatives.map(s=>[ux(s).stateId||ux(s).symbolId,s] as const));
      const originalLabels = singleLabels(children(n));
      let persistent=u.stateId||u.symbolId,current=persistent;
      let stateAnimations: Animation[] = [];
      const mount=document.createElement('div');mount.className='state-content';el.append(mount);
      function entries(state: string | undefined): Interaction[]{return (ux(byState.get(state)||n).interactions||[]).filter((e: Interaction)=>e.enabled!==false&&e.valid!==false).map((e: Interaction)=>events.get(e.guid||'')||e.data?.interaction).filter((e): e is Interaction => Boolean(e));}
      function hitChild(point: Point) {
        const hit = document.elementFromPoint(point.x, point.y)?.closest('[data-xd-state]');
        return hit && mount.contains(hit) ? controls.find(control => control.el === hit) : undefined;
      }
      function draw(state: StateId, interaction?: Interaction, hover?: HoverDraw): void {
        if (state === current && mount.hasChildNodes()) return;
        const timing = verifyingStateHandlers || hover?.animate === false ? undefined : animationTiming(interaction?.properties);
        const previous = timing && el.isConnected ? snapshotLayers(el) : undefined;
        for (const effect of stateAnimations) effect.cancel();
        stateAnimations = [];
        for (let i = controls.length - 1; i >= 0; i--) {
          if (mount.contains(controls[i].el)) controls.splice(i, 1);
        }
        current = state;
        el.dataset.xdState = state || '';
        const variant = byState.get(state) || n;
        const variantLayout = ux(variant);
        const width = variantLayout.width ?? u.width;
        const height = variantLayout.height ?? u.height;
        el.style.width = width === undefined ? '' : `${width}px`;
        el.style.height = height === undefined ? '' : `${height}px`;
        // Each state is drawn from its own frame origin, which sits at its symbol padding. Shift a
        // state whose padding differs from the instance's so both frames line up, as XD does.
        const shiftX = variant === n ? 0 : (u.symbolPaddingLeft ?? 0) - (variantLayout.symbolPaddingLeft ?? 0);
        const shiftY = variant === n ? 0 : (u.symbolPaddingTop ?? 0) - (variantLayout.symbolPaddingTop ?? 0);
        frameShifts.set(el, [shiftX, shiftY]);
        el.style.left = `${t.a * shiftX + t.c * shiftY}px`;
        el.style.top = `${t.b * shiftX + t.d * shiftY}px`;
        el.style.opacity = String(variant.style?.opacity ?? n.style?.opacity ?? 1);
        mount.replaceChildren(...children(variant).map(c => render(c)));
        attachNavigation(mount, variant, n);
        measurePendingBaselines(mount);
        if (variant !== n && el.isConnected && originalLabels.size) removeOverlappingCopies(el, originalLabels);
        if (hover) hitChild(hover.point)?.enter({ point: hover.point, animate: false });
        if (previous && timing) stateAnimations = animateLayers(el, previous, timing);
      }
      function transition(event?: Interaction, hover?: HoverDraw): boolean {
        const destination = event?.properties?.destination;
        if (!destination || !byState.has(destination)) return false;
        draw(destination, event, hover);
        return true;
      }
      const supported: Transition[]=[...byState.keys()].flatMap((state: string | undefined)=>entries(state).filter((e: Interaction)=>e.action==='state-transition').map((e: Interaction)=>({state,trigger:e.triggerEvent,target:e.properties?.destination,resolved:Boolean(e.properties?.destination&&byState.has(e.properties.destination))})));
      for(const e of supported)if(!e.resolved)stats.unresolved.push({id:n.id,...e});
      const hasHover=supported.some(e=>e.trigger==='hover'&&e.resolved),hasTap=supported.some(e=>e.trigger==='tap'&&e.resolved);
      if(hasHover)stats.hover++;if(hasTap)stats.tap++;
      if(hasHover||hasTap){el.style.pointerEvents='auto';el.style.cursor='pointer';}
      const hoverInteraction = (): Interaction | undefined => entries(persistent).find(event => event.triggerEvent === 'hover');
      function enter(hover?: HoverDraw): void {
        if (document.documentElement.hasAttribute('data-xd-inspect') || current !== persistent ||
          !transition(hoverInteraction(), hover) || !mousePosition || verifyingStateHandlers || hover?.animate === false ||
          !controls.some(control => mount.contains(control.el))) return;
        const entered = current;
        const childrenSettled = el.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}));
        void Promise.all(childrenSettled).then(() => {
          if (!mousePosition || !el.isConnected || current !== entered) return;
          const child = hitChild(mousePosition);
          if (child && child.current === child.persistent) child.enter();
        });
      }
      el.addEventListener('pointerenter', event => {
        const point = event.isTrusted && event.pointerType === 'mouse' ? { x: event.clientX, y: event.clientY } : undefined;
        if (point) mousePosition = point;
        enter(point && { point, animate: true });
      });
      // Inspect pins states on purpose; leaving the layer must not undo that.
      el.addEventListener('pointerleave', () => {
        if (!document.documentElement.hasAttribute('data-xd-inspect')) draw(persistent, hoverInteraction());
      });
      el.addEventListener('click',(event: MouseEvent)=>{event.stopPropagation();const action=entries(current).find((e: Interaction)=>e.triggerEvent==='tap')||entries(persistent).find((e: Interaction)=>e.triggerEvent==='tap');if(transition(action))persistent=current;});
      draw(persistent);controls.push({el,node:n,byState,entries,get persistent(){return persistent},get current(){return current},supported,draw,enter,reset(state: string | undefined){persistent=state;draw(state);}});
    }else children(n).forEach(c=>el.append(render(c, maskOffset)));
  }
  if (!u.states?.length) attachNavigation(el, n);
  return el;
}
function setupPreviewViewer(bounds: { width: number; height: number; viewportHeight?: number }, reference?: string): () => void {
  const stage = element<HTMLDivElement>('#stage');
  enableCanvasPan(stage);
  const canvas = element<HTMLDivElement>('#canvas');
  const zoomOut = element<HTMLButtonElement>('#zoom-out');
  const zoomFit = element<HTMLButtonElement>('#zoom-fit');
  const zoomIn = element<HTMLButtonElement>('#zoom-in');
  const modes = element<HTMLDivElement>('#preview-mode').querySelectorAll<HTMLButtonElement>('button[data-mode]');
  const original = element<HTMLImageElement>('#original');
  const referencePane = element<HTMLElement>('#reference-pane');
  const referenceBoard = element<HTMLDivElement>('.reference-artboard');
  const previewViewport = element<HTMLDivElement>('.board-viewport');
  const referenceViewport = element<HTMLDivElement>('#reference-pane .board-viewport');
  const height = Math.min(bounds.height, bounds.viewportHeight || bounds.height);
  const scrolls = height < bounds.height;
  canvas.toggleAttribute('data-xd-scrollable-board', scrolls);
  if (reference) {
    original.addEventListener('load', () => {
      const size = element<HTMLParagraphElement>('#reference-size');
      size.textContent = `Adobe reference: ${original.naturalWidth} × ${original.naturalHeight} px`;
      size.hidden = false;
    }, { once: true });
    original.src = reference;
  } else original.remove();
  referenceBoard.style.width = bounds.width + 'px';
  referenceBoard.style.height = bounds.height + 'px';
  const levels = [0.05, 0.1, 0.125, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2];
  let manualZoom: number | undefined;
  let zoom = 1;
  function renderZoom() {
    const split = canvas.dataset.view === 'split';
    const fitting = manualZoom === undefined;
    stage.toggleAttribute('data-xd-fit', fitting);
    // The inner vertical scrollbar takes space beside the scaled artboard.
    const gutter = scrolls ? previewViewport.offsetWidth - previewViewport.clientWidth : 0;
    const referenceGutter = split && scrolls ? referenceViewport.offsetWidth - referenceViewport.clientWidth : 0;
    const availableWidth = Math.max(1, stage.clientWidth - (split ? 48 : 32) - gutter - referenceGutter);
    const availableHeight = Math.max(1, stage.clientHeight - (split ? 58 : 32));
    zoom = manualZoom ?? Math.min(1, availableWidth / (bounds.width * (split ? 2 : 1)), availableHeight / height);
    canvas.style.setProperty('--xd-zoom', String(zoom));
    if (scrolls) canvas.style.setProperty('--xd-board-viewport', height * zoom + 'px');
    const percent = Math.round(zoom * 100) + '%';
    zoomFit.textContent = manualZoom === undefined ? 'Fit' : percent;
    zoomFit.title = 'Fit to window · ' + percent;
    zoomFit.setAttribute('aria-pressed', String(manualZoom === undefined));
    zoomOut.disabled = zoom <= levels[0];
    zoomIn.disabled = zoom >= levels[levels.length - 1];
  }
  function zoomByStep(direction: 'in' | 'out') {
    const level = direction === 'in' ? levels.find(level => level > zoom) : levels.filter(level => level < zoom).at(-1);
    if (level !== undefined) manualZoom = level;
    renderZoom();
  }
  const overlay = element<HTMLInputElement>('#overlay-toggle');
  overlay.addEventListener('change', () => {
    canvas.dataset.view = overlay.checked ? 'overlay' : 'preview';
    renderZoom();
  });
  for (const button of modes) button.addEventListener('click', event => {
    const split = button.dataset.mode === 'split';
    const wasSplit = !referencePane.hidden;
    canvas.dataset.view = button.dataset.mode;
    for (const mode of modes) mode.setAttribute('aria-pressed', String(mode === button));
    // Overlay is an option of the preview, not a separate view.
    overlay.checked = false;
    overlay.disabled = button.dataset.mode !== 'preview';
    referencePane.hidden = !split;
    if (split && reference && !referenceBoard.firstChild) {
      const image = document.createElement('img');
      image.alt = 'Adobe reference';
      image.draggable = false;
      image.src = reference;
      referenceBoard.append(image);
    }
    renderZoom();
    if (split && !wasSplit) referenceViewport.scrollTop = previewViewport.scrollTop;
    if (event.detail > 0) stage.focus({ preventScroll: true });
  });
  for (const [viewport, other] of [[previewViewport, referenceViewport], [referenceViewport, previewViewport]]) {
    viewport.addEventListener('scroll', () => {
      if (!referencePane.hidden && other.scrollTop !== viewport.scrollTop) other.scrollTop = viewport.scrollTop;
    });
  }
  zoomOut.addEventListener('click', event => {
    zoomByStep('out');
    if (event.detail > 0) stage.focus({ preventScroll: true });
  });
  zoomIn.addEventListener('click', event => {
    zoomByStep('in');
    if (event.detail > 0) stage.focus({ preventScroll: true });
  });
  zoomFit.addEventListener('click', event => {
    manualZoom = undefined;
    renderZoom();
    if (event.detail > 0) stage.focus({ preventScroll: true });
  });
  stage.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const pane = event.target instanceof Element && event.target.closest('#reference-pane') ? referenceBoard : element<HTMLDivElement>('#artboard');
    const before = pane.getBoundingClientRect();
    const x = (event.clientX - before.left) / zoom;
    const y = (event.clientY - before.top) / zoom;
    const wheelPixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
    manualZoom = Math.max(levels[0], Math.min(levels[levels.length - 1], zoom * Math.exp(-wheelPixels / 500)));
    renderZoom();
    const viewport = pane === referenceBoard ? referenceViewport : previewViewport;
    const after = pane.getBoundingClientRect();
    stage.scrollLeft += after.left + x * zoom - event.clientX;
    const vertical = after.top + y * zoom - event.clientY;
    const innerScroll = viewport.scrollTop;
    viewport.scrollTop += vertical;
    stage.scrollTop += vertical - (viewport.scrollTop - innerScroll);
  }, { passive: false });
  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey ||
      (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]'))) return;
    const direction = event.key === '+' || event.key === '=' ? 'in' : event.key === '-' ? 'out' : undefined;
    if (!direction && event.key !== '0') return;
    event.preventDefault();
    if (direction) zoomByStep(direction);
    else {
      manualZoom = undefined;
      renderZoom();
    }
  });
  new ResizeObserver(renderZoom).observe(stage);
  renderZoom();
  return renderZoom;
}

async function initializePreview(): Promise<void> {
 previewFonts = await loadPreviewFonts(collectFontUsages(agc.children));
 const fontWarnings = element<HTMLUListElement>('#font-warnings');
 for (const warning of previewFonts.warnings) {
  const item = document.createElement('li');
  item.textContent = `${warning.resource} — ${warning.error}`;
  fontWarnings.append(item);
 }
 fontWarnings.hidden = !previewFonts.warnings.length;
const art=agc.children[0];if(!art)throw Error('XD artboard is missing.');const bounds=agc.artboards[art.id];if(!bounds)throw Error('XD artboard bounds are missing.');const host=element<HTMLDivElement>('#artboard');
host.style.width=bounds.width+'px';host.style.height=bounds.height+'px';host.style.background=color(art.style?.fill?.color);
const renderZoom = setupPreviewViewer(bounds, images.reference);
const origin=document.createElement('div');Object.assign(origin.style,{position:'absolute',transform:`translate(${-bounds.x}px,${-bounds.y}px)`});host.append(origin);
children(art).forEach(c=>origin.append(render(c)));
measurePendingBaselines(origin);
enableSpecs(host, specs ?? {}, {
  show(el, state) { const control = controls.find(c => c.el === el); if (control?.byState.has(state)) control.draw(state); },
  restore(el) { const control = controls.find(c => c.el === el); control?.draw(control.persistent); },
}, renderZoom);
persistViewInUrl();
element<HTMLDivElement>('#status').textContent=`${bounds.name} \u00B7 ${bounds.width} \u00D7 ${bounds.height} \u00B7 ${stats.components} stateful components \u00B7 ${stats.hover} hover bindings \u00B7 ${stats.tap} click bindings`;
window.xdPreview={stats:JSON.parse(JSON.stringify(stats)),controls};
// Exercise the exact same DOM handlers without focusing or opening any visible window.
async function verify(): Promise<VerificationReport>{
 await window.xdRendererReady;
 await Promise.all([...document.images].map(i=>i.decode().catch(()=>{})));
 const initialStats=JSON.parse(JSON.stringify(stats));
 const results: VerificationReport['results']=[];
 verifyingStateHandlers = true;
 try { for (const c of [...controls]) {
  if (!c.el.isConnected) continue;
  const before=c.current,mount=c.el.querySelector('.state-content');if(!mount)continue;const markup=mount.innerHTML, style=c.el.style.cssText;
  const hover=c.supported.find(e=>e.state===before&&e.trigger==='hover'&&e.resolved);
  if(hover){c.el.dispatchEvent(new Event('pointerenter'));const after=c.current,changed=markup!==mount.innerHTML||style!==c.el.style.cssText;c.el.dispatchEvent(new Event('pointerleave'));results.push({id:c.node.id,name:c.node.name,test:'hover',pass:after===hover.target&&changed&&c.current===before,from:before,to:after});}
  const click=c.supported.find(e=>e.state===before&&e.trigger==='tap'&&e.resolved);
  if(click){c.el.click();const after=c.current;const reverse=c.supported.find(e=>e.state===after&&e.trigger==='tap'&&e.target===before);if(reverse)c.el.click();results.push({id:c.node.id,test:'tap',pass:after===click.target&&(!reverse||c.current===before),from:before,to:after});}
  c.reset(before);
 } } finally { verifyingStateHandlers = false; }
 const report={stats:initialStats,results,pass:results.every(r=>r.pass),brokenImages:[...document.images].filter(i=>!i.complete||!i.naturalWidth).map(i=>i.src.slice(0,100)),...(previewFonts.warnings.length && { warnings: previewFonts.warnings })};
 const pre=document.createElement('pre');pre.id='verification';pre.textContent=JSON.stringify(report);document.body.append(pre);return report;
}
window.xdVerify=verify;
}
window.xdRendererReady=initializePreview();
