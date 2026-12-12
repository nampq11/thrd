// Inlined by the server so the packaged CLI needs no static assets.
export const pageStyles = `
:root {
  color-scheme: light;
  --canvas: #f3f5f7;
  --paper: #fff;
  --ink: #151b25;
  --muted: #536174;
  --line: #dce2ea;
  --brand: #234677;
  --accent: #e9eff8;
  --focus: #3169b5;
  --radius: 1rem;
  --gutter: clamp(1rem, 4vw, 2rem);
}
* { box-sizing: border-box; }
html { scrollbar-gutter: stable; }
body {
  margin: 0;
  background: var(--canvas);
  color: var(--ink);
  font: 1rem/1.55 system-ui, sans-serif;
  overflow-wrap: anywhere;
}
a { color: var(--brand); text-underline-offset: .2em; }
:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
.site-header { border-bottom: 1px solid var(--line); background: var(--paper); }
.site-header > div, main { max-width: 72rem; margin-inline: auto; padding-inline: var(--gutter); }
.site-header > div {
  min-height: 4.25rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
.site-header form { margin: 0; }
.brand {
  display: inline-flex;
  align-items: center;
  gap: .65rem;
  color: var(--ink);
  font-size: 1.3rem;
  font-weight: 800;
  letter-spacing: -.06em;
  text-decoration: none;
}
.brand svg { width: 2rem; height: 2rem; padding: .375rem; color: #fff; background: var(--ink); border-radius: .65rem; }
main { padding-block: clamp(1.5rem, 4vw, 2.75rem) 4rem; }
h1, h2, h3 { line-height: 1.2; letter-spacing: -.025em; }
h1 { font-size: clamp(1.8rem, 4vw, 2.65rem); margin: 0 0 1rem; }
h2 { font-size: 1.2rem; margin: 0 0 .75rem; }
h3 { font-size: 1rem; margin: 0; }
p { margin: .75rem 0; }
section, article, .panel {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  margin: 1rem 0;
  padding: clamp(1rem, 3vw, 1.5rem);
}
:is(section, article, .panel) > :last-child { margin-bottom: 0; }
nav { display: flex; flex-wrap: wrap; gap: .35rem 1rem; }
.page-nav {
  gap: .25rem;
  margin: 1.25rem 0;
  padding: .375rem;
  border: 1px solid var(--line);
  border-radius: .75rem;
  background: var(--paper);
}
.page-nav a, .quick-links a {
  display: inline-flex;
  align-items: center;
  min-height: 2.5rem;
  padding: .35rem .75rem;
  border-radius: .5rem;
  font-size: .9rem;
  font-weight: 650;
  text-decoration: none;
}
.page-nav a[aria-current], .quick-links a { background: var(--accent); }
.quick-links { gap: .375rem; margin-top: .75rem; }
.split-layout, .admin-stack, .task-grid { display: grid; gap: 1rem; align-items: start; }
.split-layout > *, .admin-stack > *, .task-grid > * { min-width: 0; margin: 0; }
.task-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr)); }
.task-grid > section { height: 100%; }
.panel-heading, .item-row, .list-link {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .35rem .75rem;
}
.panel-heading, .panel-heading h2 { margin: 0; }
.item-list { list-style: none; padding: 0; margin: .75rem 0 0; }
.item-list > li { padding: .85rem 0; border-top: 1px solid var(--line); margin: 0; }
.item-list > li:last-child { padding-bottom: 0; }
.item-list .linked-row { padding: 0; }
.list-link { padding: .85rem 0; color: var(--ink); text-decoration: none; }
.list-link svg, .attachment-link svg { flex: none; width: 1rem; height: 1rem; }
.row-title { flex: 1 1 10rem; min-width: 0; font-weight: 650; }
.list-link + small { display: block; margin: -.5rem 0 .75rem; }
.badge {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: .2rem .6rem;
  border-radius: 1rem;
  background: var(--accent);
  color: var(--brand);
  font-size: .8rem;
  font-weight: 650;
}
.badge-warning { background: #fbefd8; color: #704400; }
.badge-success { background: #e1f2e9; color: #1a593d; }
form { display: grid; gap: .75rem; max-width: 40rem; margin: 1rem 0; }
label { font-weight: 600; display: grid; gap: .25rem; min-width: 0; }
input, textarea, select, button { font: inherit; }
input:not([type=checkbox]), textarea, select {
  width: 100%;
  min-width: 0;
  background: var(--paper);
  color: var(--ink);
  font-weight: 400;
  border: 1px solid #8794a5;
  border-radius: .5rem;
  padding: .55rem .65rem;
}
textarea { min-height: 5rem; resize: vertical; }
input[type=checkbox] { accent-color: var(--brand); }
button, .button-link {
  justify-self: start;
  cursor: pointer;
  min-height: 2.75rem;
  background: var(--brand);
  color: var(--paper);
  border: 1px solid var(--brand);
  border-radius: .55rem;
  padding: .5rem .85rem;
  font-weight: 650;
  touch-action: manipulation;
}
.button-link { display: inline-flex; align-items: center; font-size: .9rem; text-decoration: none; }
button.secondary { background: var(--paper); color: var(--brand); border-color: var(--line); }
.muted, small { color: var(--muted); }
pre { white-space: pre-wrap; background: var(--accent); padding: .9rem; border-radius: .5rem; }
.post-text { white-space: pre-wrap; }
li + li { margin-top: .45rem; }
.table { overflow: auto; border: 1px solid var(--line); border-radius: .75rem; background: var(--paper); }
table { border-collapse: collapse; width: 100%; min-width: 34rem; }
td, th { text-align: left; padding: .65rem; border-bottom: 1px solid var(--line); }
th { background: var(--accent); }
fieldset { min-width: 0; border: 1px solid var(--line); border-radius: .5rem; padding: .85rem; }
legend { font-weight: 700; }
dd { margin: 0 0 .5rem; }
dt { font-weight: 650; }
.preview-panel { background: #e9edf2; }
.preview-heading h2 { margin: 0; }
.preview-heading p { margin: .25rem 0 1rem; font-size: .875rem; }
.thread-preview { background: #fff; color: #101010; border-color: #d5d8dc; margin-bottom: 0; padding: 0; }
.thread-preview-label { padding: .65rem 1rem; text-align: center; font-weight: 700; border-bottom: 1px solid #e7e7e7; }
.thread-post { display: grid; grid-template-columns: 2.5rem minmax(0, 1fr); gap: .75rem; padding: 1rem; }
.thread-avatar {
  display: grid;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 50%;
  background: #101010;
  color: #fff;
  font-weight: 700;
}
.thread-preview .post-text { margin: .25rem 0 0; line-height: 1.45; }
.attachment-link {
  display: inline-flex;
  align-items: center;
  gap: .5rem;
  min-height: 2.75rem;
  margin-top: .75rem;
  padding: .35rem .65rem;
  border: 1px solid #d5d8dc;
  border-radius: .65rem;
  color: #101010;
  font-size: .875rem;
  font-weight: 650;
}
.thread-actions { display: flex; flex-wrap: wrap; gap: .9rem; color: #424242; margin-top: .85rem; }
.thread-actions svg { width: 1.15rem; height: 1.15rem; }
.notice { padding: .65rem .85rem; border-radius: .5rem; background: #fbefd8; color: #704400; }
@media (max-width: 36rem) {
  .preview-panel { background: none; border: 0; padding: 0; }
  .thread-preview { margin-top: 0; }
}
@media (min-width: 48rem) {
  .split-layout { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }
  .draft-layout { grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); }
}
@media (hover: hover) {
  .page-nav a:hover, .quick-links a:hover, button.secondary:hover { background: var(--accent); }
  button:not(.secondary):hover, .button-link:hover { background: #19365e; }
  .list-link:hover .row-title { text-decoration: underline; }
}
`;
