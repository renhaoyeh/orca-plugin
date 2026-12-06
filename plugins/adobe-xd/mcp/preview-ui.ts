export const viewerStyles = `
:root{color-scheme:light;--chrome:#fff;--ground:#f6f7f9;--ink:#23262e;--muted:#596174;--border:#dde1e8;--accent:#3159c7;--selected:#e8efff}
body{margin:0;background:var(--ground);color:var(--ink);font:13px system-ui,sans-serif}
[hidden]{display:none!important}
.toolbar{display:flex;align-items:center;gap:16px;min-height:52px;padding:8px 16px;box-sizing:border-box;background:var(--chrome);border-bottom:1px solid var(--border)}
.toolbar h1{font-size:14px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toolbar-title{min-width:0;flex:1}
.toolbar-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;max-width:100%}
.toolbar a,.toolbar button,.toolbar summary,#specs-panel button{display:block;box-sizing:border-box;color:inherit;background:var(--chrome);border:1px solid var(--border);border-radius:6px;padding:6px 9px;font:inherit;white-space:nowrap;cursor:pointer;text-decoration:none}
.toolbar :is(a,button,summary):hover,#specs-panel button:hover{background:#edf1f7}
.toolbar-group{display:flex;align-items:center;gap:2px;padding:2px;border:1px solid var(--border);border-radius:7px;background:var(--ground)}
.toolbar-group button{min-height:30px;border:0;background:transparent;border-radius:4px;padding:4px 9px}
.toolbar-group button[aria-pressed=true]{background:var(--selected);color:var(--accent)}
.toolbar-group button:disabled{opacity:.38;cursor:default}
#zoom-fit{min-width:54px;font-variant-numeric:tabular-nums}
.breadcrumb{display:flex!important;align-items:center;gap:8px;border:0!important;padding:6px 4px!important;color:var(--muted)!important;min-width:0}
.breadcrumb span{overflow:hidden;text-overflow:ellipsis;max-width:28vw}
.breadcrumb:hover{color:var(--ink)!important}
.breadcrumb-sep{color:var(--muted);margin:0 -8px}
.screen-switch{display:flex;justify-content:center;padding:6px 16px;border-top:1px solid var(--border);background:var(--chrome)}
.screen-switch nav{display:flex;align-items:center;gap:6px;position:relative}
.screen-switch nav>a,.screen-switch .switch-end,.screen-switch summary{display:grid;place-items:center;min-width:30px;height:30px;box-sizing:border-box;padding:0 6px;border-radius:6px;color:var(--muted);font-size:18px;line-height:1;text-decoration:none}
.screen-switch .switch-end{color:var(--border)}
.screen-switch nav>a:hover,.screen-switch summary:hover{background:#edf1f7;color:var(--ink)}
.screen-switch summary{list-style:none;cursor:pointer;font-size:13px;font-variant-numeric:tabular-nums;color:var(--ink);padding:0 10px}
.screen-switch summary::-webkit-details-marker{display:none}
.screen-switch details[open] summary{background:var(--selected);color:var(--accent)}
.screen-switch ol{position:absolute;z-index:20;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);margin:0;padding:4px;list-style:none;min-width:240px;max-height:70vh;overflow:auto;background:var(--chrome);border:1px solid var(--border);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12)}
.screen-switch ol a{display:flex;gap:10px;border-radius:5px;padding:6px 8px;color:inherit;text-decoration:none}
.screen-switch ol a:hover{background:#edf1f7}
.screen-switch ol a span{min-width:2ch;color:var(--muted);font-variant-numeric:tabular-nums;text-align:right}
.screen-switch ol a[aria-current=page]{background:var(--selected);color:var(--accent)}
html[data-xd-native] .screen-switch{display:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#status,#reference-size,#font-warnings{line-height:1.5;margin:0 0 8px}
#font-warnings{padding-left:18px;color:#895407}
#stage{display:flex;overflow:auto;height:100%;box-sizing:border-box;min-width:0;min-height:0}
#stage[data-xd-fit]{overflow:hidden}
#stage[data-pan=ready]{cursor:grab}
#stage[data-pan=dragging]{cursor:grabbing}
#stage[data-pan] #canvas{user-select:none}
#stage[data-pan] :is(#artboard,.reference-artboard),#stage[data-pan] :is(#artboard,.reference-artboard) *{pointer-events:none!important}
.pan-help{margin:0 0 8px;color:var(--muted)}
.pan-help kbd{font:inherit;color:var(--ink);border:1px solid var(--border);border-radius:3px;padding:0 4px}
.viewer{display:grid;grid-template-rows:auto minmax(0,1fr) auto;height:100vh;height:100dvh}
.workspace{display:grid;grid-template-columns:minmax(0,1fr) auto 62px;min-height:0}
.viewer-rail{grid-column:3;display:flex;flex-direction:column;align-items:stretch;gap:4px;padding:7px 5px;box-sizing:border-box;border-left:1px solid var(--border);background:var(--chrome)}
.viewer-rail button{display:grid;justify-items:center;align-content:center;gap:4px;min-height:54px;padding:5px 0;border:0;border-radius:7px;background:transparent;color:var(--muted);font:600 10px system-ui,sans-serif;cursor:pointer}
.viewer-rail button:hover{background:#edf1f7;color:var(--ink)}
.viewer-rail button[aria-pressed=true]{background:var(--selected);color:var(--accent)}
.rail-code{font:700 15px ui-monospace,monospace;line-height:15px}
.rail-play{width:0;height:0;margin-left:2px;border-width:6px 0 6px 9px;border-style:solid;border-color:transparent transparent transparent currentColor}
.rail-palette{width:13px;height:13px;background:radial-gradient(circle,currentColor 2px,transparent 2.5px) 0 0/6px 6px}
#canvas{display:flex;align-items:flex-start;gap:16px;flex:none;margin:auto;padding:16px}
.pane{flex:none;min-width:0}
.pane-label{display:none;margin:0 0 8px;color:var(--muted);font-size:12px}
.board-viewport{overflow:auto;max-height:var(--xd-board-viewport,none);overscroll-behavior:contain;box-shadow:0 6px 20px #25334a26;background:var(--chrome)}
#canvas[data-xd-scrollable-board] .board-viewport{scrollbar-gutter:stable}
#artboard,.reference-artboard{position:relative;overflow:hidden;zoom:var(--xd-zoom,1);-webkit-user-select:none;user-select:none}
.xd-node{pointer-events:none}
.state-content{position:absolute;inset:0}
#original,.reference-artboard img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
#original{display:none;z-index:5}
#canvas[data-view=overlay] #original{display:block;opacity:.5}
.toolbar-check{display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;user-select:none}
.toolbar-check:has(input:disabled){opacity:.45;cursor:default}
.toolbar-check input{margin:0;accent-color:var(--accent)}
#canvas[data-view=reference] #original{display:block}
#canvas[data-view=reference] #artboard>div{visibility:hidden}
#canvas[data-view=split] .pane-label{display:block}
html[data-xd-inspect] #artboard{cursor:crosshair}
html[data-xd-inspect] #artboard :is(a[data-xd-navigation],.xd-node[data-xd-state]){pointer-events:none!important}
html[data-xd-inspect] #artboard :is(.xd-node[data-xd-type=shape]>img,.xd-node[data-xd-type=shape]>div,.xd-node[data-xd-type=shape]>svg> :is(rect,path,circle,line,polygon),.xd-node[data-xd-type=text] span){pointer-events:auto;cursor:crosshair}
.specs-outline{position:absolute;box-sizing:border-box;outline:1px solid #6388ff;outline-offset:0;z-index:8;pointer-events:none}
#specs-panel{box-sizing:border-box;width:clamp(280px,29vw,352px);overflow:auto;min-height:0;background:var(--chrome);border-left:1px solid var(--border);scrollbar-width:thin}
.specs-header,.specs-code-header{display:flex;align-items:center;gap:8px;justify-content:space-between}
.specs-header{position:sticky;top:0;z-index:1;padding:10px 18px;background:var(--chrome);border-bottom:1px solid var(--border)}
.specs-section,.specs-details{padding:14px 18px;border-bottom:1px solid var(--border)}
#specs-panel h2{margin:0;font-size:14px;font-weight:650}
#specs-panel h3{margin:0;font-size:12px;font-weight:650;overflow-wrap:anywhere}
#specs-panel #specs-name{font-size:15px}
#specs-panel #specs-close{border:0;padding:2px 6px;font-size:19px;font-weight:400;line-height:1}
#specs-kind{margin:0 0 4px;color:var(--muted);text-transform:capitalize;font-size:11px}
#specs-empty{color:var(--muted);margin:0;padding:16px 18px}
.inspect-hint,#palette-status{margin:8px 0 0;font-size:11px;color:var(--muted);line-height:1.45}
.palette-format{font:600 11px ui-monospace,monospace;color:var(--muted)}
#specs-swatches{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:5px;list-style:none;margin:12px 0 0;padding:0}
#specs-panel .palette-swatch{display:block;width:100%;aspect-ratio:1;padding:0;border-radius:5px;border-color:#1a283526;background:var(--swatch)}
#specs-panel .palette-swatch:hover{background:var(--swatch);border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
#specs-copy-status{color:var(--muted);margin:8px 0 0}
#specs-panel #specs-component-name,#specs-font{margin:7px 0 0;font-weight:550;overflow-wrap:anywhere}
#specs-panel #specs-component-name{padding:0;border:0;color:var(--accent);text-align:left;white-space:normal}
#specs-panel #specs-component-name:disabled{color:var(--ink);background:transparent;cursor:default}
#specs-states{list-style:none;margin:8px 0 0;padding:0;color:var(--muted)}
#specs-states li{padding:4px 8px;border-left:2px solid transparent}
#specs-states [aria-current=true]{background:var(--selected);color:#274b9c;border-left-color:var(--accent)}
#specs-states li:has(button){padding:0}
#specs-states button{display:block;width:100%;padding:4px 8px;border:0;border-radius:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
#specs-states button:hover{background:var(--selected)}
.specs-values{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px;margin:10px 0 0}
.specs-values div{display:flex;align-items:center;gap:6px;min-width:0}
.specs-values dt{color:var(--muted);font-size:11px;white-space:nowrap}
.specs-values dd{display:flex;align-items:center;gap:5px;margin:0;font-size:12px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.specs-swatch{display:inline-block;width:13px;height:13px;flex:none;border:1px solid #18233f24;border-radius:3px}
#specs-ancestors{margin-top:6px;min-width:0}
#specs-ancestors button{max-width:100%;overflow:hidden;text-overflow:ellipsis;padding:3px 0;border:0;color:var(--accent);font-size:11px;text-align:left}
#specs-text{margin:8px 0 0;padding:7px 9px;background:var(--ground);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
#specs-panel #specs-copy{padding:4px 7px;font-size:11px}
#specs-variable-label{display:flex;align-items:center;gap:4px;margin-top:7px;color:var(--muted);font-size:11px}
#specs-variable-label input{margin-left:0}
#specs-code{margin:8px 0 0;box-sizing:border-box;max-height:44vh;overflow:auto;min-width:0;padding:10px 11px;border:1px solid #e5e9f0;border-radius:4px;background:#f6f8fc;color:#2b4068;font:11px/1.55 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
#specs-copy-status:empty,#specs-ancestors:empty,#specs-geometry:empty{display:none}
.specs-details summary{cursor:pointer;font-weight:600}
.specs-details>div{padding-top:10px}
html[data-xd-native] .viewer{display:block;height:auto}
html[data-xd-native] .workspace{display:block}
html[data-xd-native] .viewer-rail{display:none}
html[data-xd-native] #stage,html[data-xd-native] .board-viewport{display:block;height:auto;max-height:none;overflow:visible}
html[data-xd-native] #canvas[data-xd-scrollable-board] .board-viewport{scrollbar-gutter:auto}
html[data-xd-native] #canvas{display:block;margin:0}
html[data-xd-native] #artboard{zoom:1}
@media(max-width:700px){
 .toolbar{gap:8px;padding:8px 10px;flex-wrap:wrap}
 .toolbar-title{flex:1 1 60%}
 .toolbar-actions{width:100%}
}
@media(max-width:760px){
 .workspace{grid-template-columns:minmax(0,1fr) 58px}
 .viewer-rail{grid-column:2;grid-row:1/-1}
 html[data-xd-sidebar] .workspace{grid-template-rows:minmax(0,1fr) min(45vh,360px)}
 #specs-panel{grid-column:1;grid-row:2;width:100%;border-left:0;border-top:1px solid var(--border)}
}
`;

export const galleryStyles = `
:root{color-scheme:light}
body{margin:0;background:#f6f7f9;color:#23262e;font:13px system-ui,sans-serif}
main{max-width:1480px;margin:auto;padding:clamp(20px,4vw,56px)}
.gallery-heading{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap;margin-bottom:24px}
.gallery-heading .adobe-link{margin-left:auto;color:inherit;border:1px solid #dde1e8;border-radius:6px;padding:6px 10px;text-decoration:none;background:#fff}
h1{margin:0;font-size:clamp(22px,4vw,32px);font-weight:650;letter-spacing:-.035em}
.count,small{color:#596174;font-variant-numeric:tabular-nums}
ul{padding:0;margin:0;list-style:none;display:grid;gap:20px;grid-template-columns:repeat(auto-fill,minmax(min(100%,265px),1fr))}
a{display:block;overflow:hidden;color:inherit;text-decoration:none;background:#fff;border:1px solid #d9dfe8;border-radius:9px;transition:border-color .15s,transform .15s}
a:hover,a:focus-visible{border-color:#3159c7}
a:hover{transform:translateY(-2px)}
a:focus-visible{outline:2px solid #3159c7;outline-offset:3px}
.thumbnail{display:grid;place-items:center;aspect-ratio:16/9;background:#e9edf3;overflow:hidden;color:#596174}
img{display:block;width:100%;height:100%;min-height:0;object-fit:contain}
.card-label{display:flex;gap:8px;align-items:baseline;justify-content:space-between;padding:12px}
strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
small{white-space:nowrap}
@media(prefers-reduced-motion:reduce){a{transition:none}a:hover{transform:none}}
`;
