/**
 * Stylesheet of the Start view and the in-app import (lane P1), injected beside the workbench stylesheet. Colours,
 * borders and type come from the runtime's theme tokens (`--dsw-alias-*`, through the workbench's `--osw-*`), so
 * light and dark follow the host. Columns are sized from the content and the view's own width (container queries),
 * never from the viewport.
 */
export const START_CSS = `
.oss-scope {
  --osw-accent: var(--dsw-alias-brand-primary, #3b6fd8);
  --osw-border: var(--dsw-alias-border-l2, rgba(127,127,127,.25));
  --osw-surface: var(--dsw-alias-bg-layer-1, #fff);
  --osw-base: var(--dsw-alias-bg-base, #f6f7f9);
  --osw-label: var(--dsw-alias-label-primary, #1b1d21);
  --osw-label-2: var(--dsw-alias-label-secondary, #555b66);
  --osw-label-3: var(--dsw-alias-label-tertiary, #80858f);
  color: var(--osw-label); font-size: 13px; line-height: 1.5;
}
.oss-start, .oss-scope {
  --oss-ok: var(--dsw-alias-state-success-primary, #2e9d5b);
  --oss-warn: var(--dsw-alias-state-warn-primary, #d98a00);
  --oss-error: var(--dsw-alias-state-error-primary, #d64545);
  --oss-ray-1: var(--dsw-alias-state-business-primary, #3b6fd8);
  --oss-ray-2: var(--dsw-alias-state-success-primary, #2e9d5b);
  --oss-ray-3: var(--dsw-alias-state-warn-primary, #d98a00);
}
.oss-start *, .oss-scope * { box-sizing: border-box; }
.oss-inner { max-width: 1120px; margin: 0 auto; padding: 18px 22px 28px; display: flex; flex-direction: column; gap: 14px; container-type: inline-size; }
.oss-hero { display: flex; align-items: center; gap: 12px; }
.oss-mark { color: var(--osw-accent); flex: none; display: inline-flex; }
.oss-heading { flex: 1; min-width: 0; }
.oss-heading h1 { margin: 0; font-size: 20px; font-weight: 650; line-height: 1.3; }
.oss-heading p { margin: 2px 0 0; color: var(--osw-label-2); }
.oss-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(250px, 340px); gap: 14px; align-items: start; }
@container (max-width: 700px) { .oss-grid { grid-template-columns: minmax(0, 1fr); } }
.oss-main { display: flex; flex-direction: column; gap: 10px; min-width: 0; container-type: inline-size; }
.oss-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.oss-card { padding: 14px 16px; border-radius: 12px; border: 1px solid var(--osw-border); background: var(--osw-surface); min-width: 0; }
.oss-example { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 16px; align-items: center; }
@container (max-width: 520px) { .oss-example { grid-template-columns: minmax(0, 1fr); } }
.oss-preview { border-radius: 10px; border: 1px solid var(--osw-border); background: var(--osw-base); padding: 6px; color: var(--osw-label-2); min-width: 0; }
.oss-preview-svg { display: block; width: 100%; height: auto; max-height: 200px; }
.oss-axis { stroke: currentColor; stroke-width: 1; stroke-dasharray: 4 4; opacity: .7; }
.oss-ray path { fill: none; stroke-width: 1.3; stroke-linejoin: round; opacity: .9; }
.oss-ray-1 { stroke: var(--oss-ray-1); }
.oss-ray-2 { stroke: var(--oss-ray-2); }
.oss-ray-3 { stroke: var(--oss-ray-3); }
.oss-lens { fill: color-mix(in srgb, var(--osw-accent) 22%, transparent); stroke: var(--osw-label); stroke-width: 1.4; }
.oss-stop { stroke: var(--osw-label); stroke-width: 3; stroke-linecap: round; }
.oss-image { stroke: var(--osw-label-2); stroke-width: 2; }
.oss-preview-figure { margin: 0; }
.oss-optics-block { stroke-dasharray: 5 4; fill: color-mix(in srgb, var(--osw-accent) 16%, transparent); }
.oss-preview-caption { margin: 4px 2px 0; font-size: 12px; color: var(--osw-label-2); overflow-wrap: anywhere; }
.oss-picked { margin: 4px 0 0; font-size: 12px; color: var(--osw-label-2); overflow-wrap: anywhere; }
.oss-example-text { min-width: 0; }
.oss-h2 { margin: 0 0 4px; font-size: 15px; font-weight: 600; line-height: 1.35; }
.oss-h3 { margin: 16px 0 8px; font-size: 13px; font-weight: 600; }
.oss-h4 { margin: 14px 0 4px; font-size: 12px; font-weight: 600; color: var(--osw-label); }
.oss-note { margin: 6px 0 0; color: var(--osw-label-2); font-size: 12px; }
.oss-block { display: block; margin: 2px 0 0; }
.oss-strong { margin: 0; font-weight: 600; color: var(--osw-label); }
.oss-mt { margin-top: 14px; }
.oss-path { display: block; margin: 2px 0 0; font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--osw-label-3); overflow-wrap: anywhere; }
.oss-row { display: flex; gap: 8px; align-items: center; margin-top: 10px; }
.oss-wrap { flex-wrap: wrap; }
.oss-between { justify-content: space-between; }
.oss-row-end { justify-content: flex-end; }
.oss-grow { flex: 1 1 200px; }
.oss-warn { margin: 8px 0 0; padding: 6px 10px; border-radius: 8px; font-size: 12px; color: var(--osw-label);
  background: color-mix(in srgb, var(--oss-warn) 16%, transparent); }
.oss-ok { margin: 8px 0 0; padding: 6px 10px; border-radius: 8px; font-size: 12px; color: var(--osw-label);
  background: color-mix(in srgb, var(--oss-ok) 16%, transparent); }
.oss-warn-text { color: var(--osw-label); text-decoration: underline; text-decoration-color: var(--oss-warn); text-underline-offset: 3px; }
.oss-link { font: inherit; font-size: 12px; background: none; border: 0; padding: 2px 0; cursor: pointer;
  color: var(--dsw-alias-interactive-fg, var(--osw-accent)); text-decoration: underline; text-underline-offset: 2px; }
.oss-chip { font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--osw-border); color: var(--osw-label-2); white-space: nowrap; }
.oss-chip[data-state="continued"], .oss-chip[data-state="current"] { border-color: var(--oss-ok); color: var(--osw-label); }
.oss-chip[data-state="failed"] { border-color: var(--oss-error); color: var(--osw-label); }
.oss-chip[data-state="pending"] { border-color: var(--oss-ray-1); }
.oss-actions { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.oss-action { border: 1px solid var(--osw-border); border-radius: 10px; background: var(--osw-surface); min-width: 0; }
.oss-action[data-expanded="true"] { border-color: color-mix(in srgb, var(--osw-accent) 55%, var(--osw-border)); }
.oss-action-button { font: inherit; color: inherit; width: 100%; display: flex; align-items: center; gap: 12px; padding: 10px 14px;
  background: transparent; border: 0; border-radius: 10px; cursor: pointer; text-align: left; }
.oss-action-button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.oss-action-button:focus-visible, .oss-start button:focus-visible, .oss-scope button:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: 1px; }
.oss-action-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.oss-action-title { font-weight: 600; font-size: 13px; }
.oss-action-hint { font-size: 12px; color: var(--osw-label-2); }
.oss-action-chevron { color: var(--osw-label-3); flex: none; }
.oss-action-body { padding: 2px 14px 14px; border-top: 1px solid var(--osw-border); }
.oss-more > summary { cursor: pointer; color: var(--osw-label-2); font-size: 12px; padding: 2px 0; }
.oss-status { display: flex; gap: 8px; align-items: flex-start; margin: 4px 0 10px; }
.oss-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 7px; flex: none; background: var(--osw-label-3); }
.oss-dot[data-state="ready"] { background: var(--oss-ok); }
.oss-dot[data-state="unusable"] { background: var(--oss-warn); }
.oss-dot[data-state="error"] { background: var(--oss-error); }
.oss-model-setup { margin-top: 12px; border-top: 1px solid var(--osw-border); padding-top: 10px; }
.oss-side .osw-choices { grid-template-columns: minmax(0, 1fr); }
.oss-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1 1 220px; }
.oss-field-label { font-size: 12px; color: var(--osw-label-2); }
.oss-field input, .oss-field select { font: inherit; font-size: 13px; padding: 5px 8px; border-radius: 6px; width: 100%; min-width: 0;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label); }
.oss-field input:focus-visible, .oss-field select:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: 0; }
.oss-visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.oss-project-list, .oss-convs, .oss-plain { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.oss-plain li { font-size: 12px; }
.oss-project, .oss-conv { display: flex; align-items: center; gap: 10px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--osw-border); min-width: 0; }
.oss-project-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.oss-conv { flex-wrap: wrap; }
.oss-conv-title { flex: 1 1 180px; min-width: 0; font-weight: 550; overflow-wrap: anywhere; }
.oss-conv-line { flex: 1 0 100%; min-width: 0; margin: 0; }
.oss-check { display: flex; gap: 8px; align-items: flex-start; margin-top: 10px; cursor: pointer; }
.oss-check input { margin-top: 3px; }
.oss-inline-list { list-style: none; display: flex; flex-wrap: wrap; gap: 2px 0; margin: 4px 0 0; padding: 0; font-size: 12px; }
.oss-inline-list li + li::before { content: "·"; margin: 0 8px; color: var(--osw-label-3); }
.oss-found, .oss-pending, .oss-result { margin-top: 10px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--osw-border); background: var(--osw-base); min-width: 0; }
.oss-result .oss-h3 { margin: 0; }
.oss-result p { margin: 4px 0 0; }
.oss-result .oss-warn, .oss-result .oss-ok { margin-top: 8px; }
.oss-details { margin-top: 6px; }
.oss-details summary { cursor: pointer; font-size: 12px; color: var(--osw-label-2); }
.oss-details code { display: block; margin-top: 4px; font: 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
.oss-advanced { margin-top: 14px; }
.oss-advanced > summary { cursor: pointer; font-weight: 550; color: var(--osw-label); }
.oss-inline-confirm { margin-top: 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--oss-warn); }
.oss-inline-confirm p { margin: 0; }
.oss-dialog-backdrop { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px;
  background: rgba(0, 0, 0, .4); }
.oss-dialog { width: min(460px, 100%); max-height: calc(100% - 32px); overflow: auto; padding: 16px 18px; border-radius: 12px;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label); box-shadow: 0 12px 40px rgba(0,0,0,.3);
  font-size: 13px; line-height: 1.5; }
.oss-dialog h3 { margin: 0 0 6px; font-size: 15px; }
.oss-dialog p { margin: 6px 0 0; }
.oss-settings { padding: 4px 0 16px; }
.oss-notice { align-items: center; gap: 8px; margin: 6px 0; }
.oss-notice .oss-warn { margin: 0; flex: 1 1 240px; }
/* The More menu row lives in the runtime's menu (outside the workbench): the runtime's own menu-row tokens. */
.oss-menu-row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: var(--dsh-menu-row-height, 32px); padding: 6px 8px;
  border: none; border-radius: var(--dsw-radius-md, 6px); background: transparent; cursor: pointer; font: inherit; font-size: 13px;
  line-height: 20px; color: var(--dsw-alias-label-primary, inherit); text-align: left; }
.oss-menu-row:focus-visible { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.15)); outline: none; }
@media (hover: hover) { .oss-menu-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.15)); } }
.oss-menu-icon { display: inline-flex; flex: none; width: 16px; height: 16px; color: var(--dsw-alias-label-secondary, currentColor); }
.oss-menu-label { min-width: 0; overflow-wrap: anywhere; }
`
