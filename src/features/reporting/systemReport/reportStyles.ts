/** Print-grade stylesheet for the system report (A4, navy headings, orange accent). */
export const SYSTEM_REPORT_CSS = `
:root { --navy:#0b3445; --ink:#1f2933; --muted:#64748b; --rule:#d5dde5; --band:#f3f6f9; --accent:#f97316; --ok:#15803d; --warn:#b45309; --bad:#b91c1c; --info:#075985; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin:0; background:#e9edf1; color:var(--ink); font-family:'Segoe UI','Helvetica Neue',Arial,sans-serif; font-size:10.5pt; line-height:1.5; }
.report { max-width:210mm; margin:24px auto; background:#fff; padding:18mm 16mm 22mm; box-shadow:0 2px 14px rgba(15,23,42,.18); }
h1,h2,h3,h4,h5,h6 { color:var(--navy); line-height:1.25; break-after:avoid; page-break-after:avoid; }
h2 { font-size:17pt; margin:0 0 12px; padding-bottom:6px; border-bottom:2px solid var(--navy); break-before:page; page-break-before:always; }
h3 { font-size:13pt; margin:22px 0 8px; border-bottom:1px solid var(--rule); padding-bottom:3px; }
h4 { font-size:11.5pt; margin:20px 0 6px; }
h5 { font-size:10.5pt; margin:16px 0 6px; }
h6 { font-size:10pt; margin:14px 0 4px; }
.sec-no { color:var(--accent); font-variant-numeric:tabular-nums; margin-right:.35em; }
h2.appendix-h, h2.first { break-before:auto; page-break-before:auto; }
p { margin:6px 0 10px; }
code { font-family:Consolas,'Courier New',monospace; font-size:.92em; background:var(--band); padding:0 3px; border-radius:2px; }
a { color:#0a5a8a; }
.muted { color:var(--muted); }
.not-modelled { color:var(--muted); font-style:italic; padding:8px 12px; border:1px dashed var(--rule); background:#fafbfc; }
.path-line { color:var(--muted); font-size:9.5pt; margin:0 0 8px; }
.path-line a { text-decoration:none; }

/* cover */
.cover { min-height:245mm; display:flex; flex-direction:column; justify-content:center; break-after:page; page-break-after:always; border-left:8px solid var(--accent); padding-left:18mm; }
.cover .kicker { color:var(--accent); font-weight:700; letter-spacing:.12em; text-transform:uppercase; font-size:10pt; }
.cover h1 { font-size:30pt; margin:6px 0 4px; border:0; color:var(--navy); }
.cover .subtitle { font-size:15pt; color:var(--muted); margin-bottom:32px; }
.cover table.meta { border-collapse:collapse; font-size:10.5pt; }
.cover table.meta th { text-align:left; color:var(--muted); font-weight:600; padding:4px 24px 4px 0; background:none; border:0; }
.cover table.meta td { padding:4px 0; border:0; }
.cover .classification { margin-top:40px; display:inline-block; border:1.5px solid var(--navy); color:var(--navy); padding:3px 14px; font-weight:700; letter-spacing:.1em; }

/* front matter */
.front { break-after:page; page-break-after:always; }
.front h2 { break-before:auto; page-break-before:auto; }
.toc, .lof, .lot { list-style:none; padding:0; margin:0; font-size:10pt; }
.toc li { padding:1px 0; }
.toc a, .lof a, .lot a { text-decoration:none; color:var(--ink); }
.toc a:hover, .lof a:hover, .lot a:hover { color:#0a5a8a; }
.toc-no { display:inline-block; min-width:3.2em; color:var(--accent); font-variant-numeric:tabular-nums; }
.toc-l2 { font-weight:700; margin-top:5px; }
.toc-l3 { padding-left:1.2em; }
.toc-l4 { padding-left:2.4em; font-size:9.5pt; }
.toc-l5 { padding-left:3.6em; font-size:9.5pt; }
.toc-l6 { padding-left:4.8em; font-size:9.5pt; }
.lof li, .lot li { padding:1px 0; }

/* tables */
table.data { width:100%; border-collapse:collapse; margin:10px 0 16px; font-size:9.5pt; }
table.data caption { caption-side:top; text-align:left; font-size:9.5pt; color:var(--navy); padding:0 0 4px; break-after:avoid; page-break-after:avoid; }
table.data th { background:var(--navy); color:#fff; text-align:left; font-weight:600; padding:5px 7px; border:1px solid var(--navy); vertical-align:bottom; }
table.data td { padding:4px 7px; border:1px solid var(--rule); vertical-align:top; }
table.data tbody tr:nth-child(even) td { background:var(--band); }
table.data thead { display:table-header-group; }
table.data tr { break-inside:avoid; page-break-inside:avoid; }
table.data td.num { text-align:right; font-variant-numeric:tabular-nums; }
/* every table stays inside the page: long identifiers and code wrap instead of widening the table */
.report table { max-width:100%; }
.report td, .report th { overflow-wrap:anywhere; }
.report td code, .report th code { white-space:normal; overflow-wrap:anywhere; }
.req-text { color:var(--muted); font-size:9pt; margin-top:2px; }
.tag { display:inline-block; background:var(--band); border:1px solid var(--rule); border-radius:3px; padding:0 5px; font-size:8.5pt; }
.tag-accent { background:var(--accent); border-color:var(--accent); color:#fff; }
table.summary { width:auto; min-width:55%; }
table.summary td.num { font-weight:700; }

/* figures */
figure.report-figure { margin:14px 0 18px; padding:10px; border:1px solid var(--rule); background:#fff; break-inside:avoid; page-break-inside:avoid; text-align:center; }
figure.report-figure svg { max-width:100%; height:auto; }
figure.report-figure a.diagram-node:hover rect { stroke:var(--accent); stroke-width:2; cursor:pointer; }
.report-figure-caption { margin-top:8px; font-size:9pt; color:var(--muted); text-align:center; }
.report-figure-caption strong { color:var(--navy); }
.report-figure-omitted { margin:6px 0 0; padding:5px 8px; font-size:8.5pt; color:var(--warn); background:#fffbeb; border:1px solid #fde68a; text-align:left; }
.report-figure-empty { color:var(--muted); font-style:italic; }

/* badges and status */
.badge { display:inline-block; padding:1px 7px; border-radius:10px; font-size:8.5pt; font-weight:700; white-space:nowrap; border:1px solid transparent; }
.badge-ok { background:#dcfce7; color:#14532d; border-color:#86efac; }
.badge-info { background:#e0f2fe; color:#075985; border-color:#7dd3fc; }
.badge-warn { background:#fef3c7; color:#92400e; border-color:#fcd34d; }
.badge-bad { background:#fee2e2; color:#991b1b; border-color:#fca5a5; }
.badge-muted { background:#eef1f4; color:#475569; border-color:#cbd5e1; }
.ev { font-size:8.5pt; font-weight:700; }
.ev-passed { color:var(--ok); } .ev-failed { color:var(--bad); } .ev-none { color:var(--muted); font-weight:400; }

/* RTM */
.rtm-cards { display:flex; flex-wrap:wrap; gap:8px; margin:8px 0 12px; }
.rtm-card { flex:1 1 22%; min-width:90px; border:1px solid var(--rule); border-top:3px solid var(--navy); padding:6px 10px; background:#fff; break-inside:avoid; }
.rtm-card-ok { border-top-color:var(--ok); } .rtm-card-warn { border-top-color:#d97706; } .rtm-card-bad { border-top-color:var(--bad); }
.rtm-card-value { font-size:17pt; font-weight:700; color:var(--navy); }
.rtm-card-label { font-size:8.5pt; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; }
.rtm-meta { font-size:9pt; color:var(--muted); }
.rtm-legend { font-size:9pt; border:1px solid var(--rule); padding:8px 10px; background:var(--band); break-inside:avoid; }
.rtm-legend-item { display:block; margin-top:3px; }
table.rtm-table { font-size:8.5pt; }
table.rtm-grid td { text-align:center; padding:3px 4px; }
table.rtm-grid td:first-child { text-align:left; min-width:34mm; }
table.rtm-grid th { font-weight:600; font-size:8pt; vertical-align:bottom; text-align:center; }
table.rtm-grid th:first-child { text-align:left; }
.grid-col { display:block; writing-mode:vertical-rl; transform:rotate(180deg); margin:0 auto; max-height:34mm; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.grid-col small { display:block; opacity:.7; font-weight:400; }
.glyph { display:inline-block; min-width:1.35em; padding:0 3px; margin:0 1px; border-radius:3px; font-weight:700; font-size:8.5pt; color:#fff; background:var(--navy); }
.glyph-S { background:#15803d; } .glyph-V { background:#0369a1; } .glyph-R { background:#7c3aed; } .glyph-D { background:#b45309; } .glyph-T { background:#64748b; }

/* analysis (state machine) */
.analysis-error { color:var(--bad); font-weight:700; }
.analysis-ok { color:#166534; background:#f0fdf4; border:1px solid #bbf7d0; padding:6px 10px; border-radius:3px; font-size:9.5pt; }
.scenario-card { border:1px solid var(--rule); border-radius:4px; padding:10px 12px; margin:12px 0; background:#fafbfc; break-inside:avoid-page; }
.scenario-head { font-weight:700; color:var(--navy); border-bottom:1px solid var(--rule); padding-bottom:4px; margin-bottom:6px; }
.scenario-id { float:right; font-weight:400; color:var(--muted); }
.consistency-summary { background:#eff6ff; border:1px solid #bfdbfe; color:#1e3a8a; padding:10px 14px; border-radius:4px; margin:10px 0; font-size:9.5pt; }
.doc-control .sig { height:30px; border-bottom:1px solid var(--ink); }
.glossary-sym { text-align:center; width:34mm; }

/* requirements (Cameo-style diagrams, table and specifications) */
figure.report-figure a.req-node:hover rect { stroke:var(--accent); stroke-width:2.2; }
.req-legend { font-size:8.5pt; color:var(--ink); border:1px solid var(--rule); background:var(--band); padding:6px 10px; margin:6px 0 10px; break-inside:avoid; }
.req-legend span { display:block; margin-top:3px; }
.req-legend svg { vertical-align:middle; margin-right:4px; }
.req-swatch { display:inline-block !important; width:22px; height:11px; margin:0 4px 0 0 !important; vertical-align:middle; background:#fff7ed; border:1.2px solid #c2410c; }
table.req-table td:nth-child(1) { width:2.4em; color:var(--muted); text-align:right; }
table.req-table a { text-decoration:none; color:inherit; }
table.req-table td:nth-child(2), table.req-only td:nth-child(1), table.req-by-element tr:not(.req-group) td:nth-child(1),
table.req-table td:nth-child(2) code, table.req-only td:nth-child(1) code, table.req-by-element tr:not(.req-group) td:nth-child(1) code { white-space:nowrap; word-break:keep-all; overflow-wrap:normal; }
table.req-table td:nth-child(n+5):nth-child(-n+6), table.req-table th:nth-child(n+5):nth-child(-n+6) { white-space:nowrap; word-break:normal; }
table.req-table td:nth-child(7), table.req-table th:nth-child(7) { white-space:normal; word-break:normal; overflow-wrap:normal; hyphens:manual; }
table.req-table td:nth-child(8), table.req-table th:nth-child(8) { white-space:normal; word-break:normal; overflow-wrap:anywhere; hyphens:manual; }
table.req-table td:nth-child(8) { width:24%; }
table.req-table td:nth-child(4) { width:40%; }
table.req-table td:nth-child(3) { min-width:7em; }
table.req-table { font-size:8pt; }
table.req-table th, table.req-table td { padding:3px 4px; }
table.req-table td:nth-child(5), table.req-table td:nth-child(6) { white-space:normal; }
table.req-by-element { font-size:8.5pt; }
table.req-by-element th, table.req-by-element td, table.req-by-element tr.req-group td { word-break:normal; overflow-wrap:normal; hyphens:manual; }
table.req-by-element tr.req-group td { white-space:normal; overflow-wrap:anywhere; }
table.req-by-element td:nth-child(3) { width:40%; overflow-wrap:break-word; }
table.req-table th, table.req-only th { word-break:normal; overflow-wrap:normal; }
table.req-table td:nth-child(3), table.req-only td:nth-child(2) { overflow-wrap:break-word; word-break:normal; }
table.req-by-block { font-size:8.5pt; }
table.req-by-block th, table.req-by-block td, table.req-by-block td code, table.req-by-block th code { word-break:normal; overflow-wrap:normal; hyphens:manual; white-space:normal; }
table.req-by-block td:nth-child(1), table.req-by-block td:nth-child(1) code { white-space:nowrap; }
table.req-by-block td:nth-child(3) { width:34%; overflow-wrap:break-word; }
table.req-by-block td:nth-child(4), table.req-by-block td:nth-child(6) { white-space:nowrap; }
.req-spec { border:1px solid var(--rule); border-left:4px solid #c2410c; padding:8px 12px; margin:10px 0; background:#fff; break-inside:avoid; page-break-inside:avoid; scroll-margin-top:12px; }
.req-spec:target { box-shadow:0 0 0 3px rgba(249,115,22,.35); }
.req-spec-head { font-size:11pt; color:var(--navy); }
.req-spec-head code { color:#c2410c; font-weight:700; background:#fff7ed; }
.req-spec-text { margin:4px 0 6px; padding:5px 8px; background:var(--band); border-radius:2px; }
.req-spec-facts { display:flex; flex-wrap:wrap; gap:4px 16px; font-size:9pt; }
.req-spec-facts em, .req-spec-rationale em { color:var(--muted); font-style:normal; }
.req-spec-rationale, .req-spec-attachments { font-size:9pt; margin-top:4px; }
.req-spec-attachments em { color:var(--muted); font-style:normal; }
.req-spec-attachments a.req-attachment { color:#c2410c; text-decoration:underline; }
table.req-spec-rel { border-collapse:collapse; margin:6px 0 4px; font-size:9pt; width:100%; }
table.req-spec-rel th { text-align:left; color:var(--muted); font-weight:600; width:34mm; padding:2px 8px 2px 0; vertical-align:top; }
table.req-spec-rel td { padding:2px 0; }
.req-spec-nav { font-size:8.5pt; color:var(--muted); border-top:1px dotted var(--rule); padding-top:3px; }

/* figures wider than the page: on screen they can be opened at full size */
.fig-zoom { display:inline-block; margin-top:4px; font-size:8.5pt; color:#0a5a8a; background:none; border:1px solid var(--rule); border-radius:3px; padding:1px 8px; cursor:pointer; }
figure.report-figure.fig-full { overflow-x:auto; }
figure.report-figure.fig-full svg { max-width:none !important; }

/* HMI: panels always fit inside the page width */
.hmi-design, .hmi-reference { max-width:100%; overflow:hidden; }
.hmi-reference svg { max-width:100%; height:auto; display:block; margin:0 auto; }
.hmi-sim-container { max-width:100%; overflow:hidden; }
.hmi-sim-header { flex-wrap:wrap; gap:8px; }
.hmi-fit { width:100%; overflow:hidden; margin:0 auto 20px; }
.hmi-fit > .hmi-canvas-wrapper { transform-origin:0 0; margin:0 !important; }

/* HMI design list (supplied by the app) */
.item { margin:0 0 8px; }
.item-header { font-weight:700; }
.props { color:var(--muted); margin-left:10px; font-size:9.5pt; }

/* running footer (fallback for engines without @page margin boxes) */
.print-footer { display:none; }

@page { size:A4; margin:18mm 15mm 20mm; @bottom-right { content:"Page " counter(page) " of " counter(pages); font-size:8pt; color:#64748b; } }
@media print {
  body { background:#fff; font-size:10pt; }
  .report { max-width:none; margin:0; padding:0; box-shadow:none; }
  .print-footer { display:block; position:fixed; bottom:-12mm; left:0; font-size:8pt; color:#64748b; }
  a { color:inherit; text-decoration:none; }
  figure.report-figure { border-color:#cbd5e1; }
  .hmi-sim-container { break-inside:auto; box-shadow:none; }
  .hmi-fit, .hmi-reference { break-inside:avoid; page-break-inside:avoid; }
  .fig-zoom { display:none; }
  figure.report-figure.fig-full svg { max-width:100% !important; }
}
@media screen and (max-width: 800px) { .report { margin:0; padding:14px; } .cover { padding-left:10px; } }
.report-nav { position:sticky; top:0; z-index:1000; display:flex; gap:6px; align-items:center; padding:6px 12px; background:var(--navy); border-bottom:2px solid var(--accent); box-shadow:0 1px 4px rgba(0,0,0,.25); font-family:'Segoe UI','Helvetica Neue',Arial,sans-serif; }
.report-nav button { font:inherit; font-size:9.5pt; line-height:1.2; padding:3px 10px; color:#fff; background:transparent; border:1px solid rgba(255,255,255,.45); border-radius:3px; cursor:pointer; }
.report-nav button:hover:not(:disabled) { background:var(--accent); border-color:var(--accent); }
.report-nav button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.report-nav button:disabled { opacity:.4; cursor:default; }
[id] { scroll-margin-top:56px; }
@keyframes nav-flash { from { background-color:rgba(249,115,22,.35); } to { background-color:transparent; } }
.nav-target { animation:nav-flash 1.8s ease-out; }
@media print { .report-nav { display:none; } }
a.req-ref { text-decoration:none; border-bottom:1px dotted var(--accent); white-space:nowrap; }
.req-ref-missing { color:#b91c1c; opacity:.8; }
.req-ref-self { font-weight:600; }
.req-return { margin-top:6px; padding:2px 8px; font-size:9pt; cursor:pointer; border:1px solid var(--rule); border-radius:3px; background:var(--band); color:var(--navy); }
.req-return:hover { border-color:var(--accent); }
@media print { .req-return { display:none; } }
table.req-by-block tr.req-group td { font-weight:700; background:var(--band); }
table.req-by-block tr.req-group-none td { color:var(--muted); }
`;
