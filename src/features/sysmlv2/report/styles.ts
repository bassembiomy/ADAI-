/** What the v2 report adds to the stylesheet of the system report. */
export const V2_REPORT_CSS = `
.verdict { display:inline-block; padding:0 7px; border-radius:10px; font-size:8.5pt; font-weight:700; white-space:nowrap; border:1px solid; vertical-align:middle; }
.v-pass { background:#dcfce7; color:#14532d; border-color:#86efac; }
.v-fail { background:#fee2e2; color:#991b1b; border-color:#fca5a5; }
.v-undetermined { background:#fef3c7; color:#92400e; border-color:#fcd34d; }
.v-stale { background:#ede9fe; color:#5b21b6; border-color:#c4b5fd; }
.v-not-verified { background:#eef1f4; color:#475569; border-color:#cbd5e1; }
.report td .verdict { white-space:nowrap; overflow-wrap:normal; }
/* headers and names break between words, not inside them */
.report table.data th, .report table.data td:nth-child(-n+2), .report table.data.overview td { overflow-wrap:break-word; }
.counts { display:flex; flex-wrap:wrap; gap:8px; margin:10px 0 16px; }
.count { flex:1 1 26mm; border:1px solid var(--rule); border-top:3px solid var(--navy); padding:6px 10px; break-inside:avoid; }
.count b { display:block; font-size:18pt; color:var(--navy); }
.count span { font-size:8.5pt; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; }
.count.pass { border-top-color:var(--ok); } .count.fail { border-top-color:var(--bad); } .count.undetermined { border-top-color:var(--warn); } .count.stale { border-top-color:#7c3aed; }
.alert { border:1px solid #fcd34d; border-left:5px solid var(--warn); background:#fffbeb; padding:7px 12px; margin:8px 0; break-inside:avoid; }
.alert.error { border-color:#fca5a5; border-left-color:var(--bad); background:#fef2f2; }
.attention { list-style:none; padding:0; margin:6px 0 14px; }
.attention li { padding:4px 0; border-bottom:1px solid var(--rule); break-inside:avoid; }
.card { border:1px solid var(--rule); border-left:4px solid var(--navy); border-radius:3px; padding:6px 12px; margin:10px 0; break-inside:avoid; page-break-inside:avoid; }
.card h4 { margin:2px 0 6px; }
.kind { font-weight:400; font-size:9pt; color:var(--muted); }
.statement { background:var(--band); padding:5px 8px; }
.why { color:var(--warn); }
.note { color:var(--muted); font-style:italic; }
.facts { display:grid; grid-template-columns:max-content 1fr; gap:1px 12px; margin:6px 0; font-size:9.5pt; }
.facts dt { color:var(--muted); }
.facts dd { margin:0; overflow-wrap:anywhere; }
.constraints, .evidence { margin:4px 0; padding-left:18px; }
.depth-1 { margin-left:7mm; } .depth-2 { margin-left:14mm; } .depth-3, .depth-4 { margin-left:21mm; }
.ind-1, .ind-2, .ind-3, .ind-4 { display:inline-block; }
.ind-1 { padding-left:1em; } .ind-2 { padding-left:2em; } .ind-3 { padding-left:3em; } .ind-4 { padding-left:4em; }
table.data.overview td:nth-child(1) { white-space:nowrap; }
.report table.data.overview td:nth-child(2) { overflow-wrap:break-word; min-width:8em; }
table.data.matrix td { text-align:center; } table.data.matrix td:first-child { text-align:left; }
.full-text { font-size:9pt; color:var(--muted); margin:0 0 14px; }
.full-text ul { margin:2px 0; }
.view h3 { break-after:avoid; }
.keep { break-inside:avoid; page-break-inside:avoid; }
.keep.wide, figure.report-figure.figure-wide { page:wide; }
@page wide { size:A4 landscape; }
table.data.short { break-inside:avoid; page-break-inside:avoid; }
table.data thead, table.data caption { break-after:avoid; }
table.data tbody tr:first-child { break-before:avoid; }
section[data-chapter] > h2 { margin-top:28px; }
.places { margin:4px 0; padding-left:18px; }
.place { color:var(--muted); font-size:9pt; }
@media print {
  section[data-chapter] > h2 { margin-top:0; }
  /* a border on the very edge of the page is clipped away */
  .report { padding-right:1px; }
  figure.report-figure svg { max-height:200mm; }
  figure.report-figure.figure-wide svg { max-height:125mm; }
}
@media screen { .report { overflow-x:auto; } .cover { min-height:0; padding-top:10mm; padding-bottom:10mm; margin-bottom:12mm; } }
@media screen and (max-width:600px) { .facts { grid-template-columns:1fr; } .depth-1, .depth-2, .depth-3, .depth-4 { margin-left:3mm; } }
`;
