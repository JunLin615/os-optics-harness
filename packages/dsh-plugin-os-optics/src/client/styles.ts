/**
 * Workbench stylesheet. The conversation occurrence keeps one fixed DOM
 * position in every presentation; docked, floating and minimized differ
 * only by attributes and these rules, so React never remounts the composer.
 */
import { DOCK_SEPARATOR_WIDTH } from './layout.ts'

export const WORKBENCH_CSS = `
[data-os-optics-workbench], .osw-card-test {
  --osw-accent: var(--dsw-alias-brand-primary, #3b6fd8);
  --osw-border: var(--dsw-alias-border-l2, rgba(127,127,127,.25));
  --osw-surface: var(--dsw-alias-bg-layer-1, #fff);
  --osw-base: var(--dsw-alias-bg-base, #f6f7f9);
  --osw-label: var(--dsw-alias-label-primary, #1b1d21);
  --osw-label-2: var(--dsw-alias-label-secondary, #555b66);
  --osw-label-3: var(--dsw-alias-label-tertiary, #80858f);
  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  padding-top: var(--dsh-frame-top-clearance, 0px);
  background: var(--osw-base);
  color: var(--osw-label);
}
[data-os-optics-workbench] *, [data-os-optics-workbench] *::before, [data-os-optics-workbench] *::after { box-sizing: border-box; }
.osw-header {
  display: flex; align-items: center; gap: 12px; flex: none;
  min-height: 44px; padding: 6px 12px 6px calc(12px + var(--dsh-frame-leading-clearance, 0px));
  border-bottom: 1px solid var(--osw-border); background: var(--osw-surface);
}
.osw-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
.osw-brand-name { font-weight: 600; font-size: 14px; white-space: nowrap; }
.osw-brand-sub { font-size: 12px; color: var(--osw-label-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.osw-spacer { flex: 1; }
.osw-badge {
  display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--osw-label-2);
  padding: 2px 8px; border-radius: 999px; border: 1px solid var(--osw-border); white-space: nowrap;
}
.osw-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--osw-label-3); flex: none; }
[data-os-optics-viewer-badge="connected"] .osw-dot, [data-os-optics-run-status="finished"] .osw-dot { background: var(--dsw-alias-state-success-primary, #2e9d5b); }
[data-os-optics-viewer-badge="connecting"] .osw-dot, [data-os-optics-run-status="running"] .osw-dot { background: var(--dsw-alias-state-business-primary, #3b6fd8); }
[data-os-optics-viewer-badge="disconnected"] .osw-dot, [data-os-optics-viewer-badge="refused"] .osw-dot,
[data-os-optics-run-status="failed"] .osw-dot { background: var(--dsw-alias-state-error-primary, #d64545); }
[data-os-optics-run-status="needs-input"] .osw-dot { background: var(--dsw-alias-state-warn-primary, #d98a00); }
.osw-context { font-size: 12px; color: var(--osw-label-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }
.osw-layout-reason { font-size: 12px; color: var(--osw-label-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }
.osw-follow, .osw-reset { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); cursor: pointer; white-space: nowrap; }
.osw-follow[data-held="true"] { border-color: var(--dsw-alias-interactive-fg, #3b6fd8); }
.osw-follow:hover, .osw-reset:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.osw-selection { font-size: 12px; color: var(--osw-label-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 240px; }
.osw-design { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--osw-label); flex: none; white-space: nowrap; }
.osw-design select { font: inherit; font-size: 12px; padding: 2px 6px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); cursor: pointer; }
.osw-design select:disabled { cursor: default; opacity: .7; }
.osw-modes { display: inline-flex; border: 1px solid var(--osw-border); border-radius: 8px; overflow: hidden; flex: none; }
.osw-modes button, .osw-iconbtn, .osw-pill button {
  font: inherit; font-size: 12px; color: var(--osw-label-2); background: transparent; border: 0;
  padding: 4px 10px; cursor: pointer;
}
.osw-modes button + button { border-left: 1px solid var(--osw-border); }
.osw-modes button[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(59,111,216,.12)); color: var(--osw-label); }
.osw-modes button:hover, .osw-iconbtn:hover, .osw-pill button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }

.osw-stage {
  position: relative; flex: 1; min-height: 0; min-width: 0;
  display: grid; grid-template-rows: minmax(0, 1fr);
  grid-template-columns: var(--osw-dock-width, 440px) ${DOCK_SEPARATOR_WIDTH}px minmax(0, 1fr);
}
[data-presentation="floating"] .osw-stage, [data-presentation="minimized"] .osw-stage { grid-template-columns: minmax(0, 1fr); }

.osw-viewer { position: relative; grid-row: 1; grid-column: 3; min-width: 0; min-height: 0; background: var(--osw-base); }
[data-presentation="floating"] .osw-viewer, [data-presentation="minimized"] .osw-viewer { grid-column: 1 / -1; }
.osw-pool-slot { position: absolute; inset: 0; }
/* Cached Viewers stay laid out at full size (no resize, no unload) but are invisible and inert. */
.osw-pool-slot[data-visible="false"] { visibility: hidden; pointer-events: none; }
.osw-viewer iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: var(--osw-base); }
.osw-viewer-overlay {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px;
  text-align: center; font-size: 13px; color: var(--osw-label-2); background: var(--osw-base); z-index: 1;
}
[data-os-optics-viewer-state="disconnected"] .osw-viewer-overlay { background: color-mix(in srgb, var(--osw-base) 86%, transparent); }
.osw-viewer-overlay[hidden] { display: none; }
.osw-viewer-overlay { flex-direction: column; gap: 6px; }
.osw-overlay-text { max-width: 520px; }
.osw-overlay-code { font-size: 11px; color: var(--osw-label-3); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

.osw-separator { grid-row: 1; grid-column: 2; cursor: col-resize; background: transparent; border-left: 1px solid var(--osw-border); touch-action: none; }
.osw-separator:hover, .osw-separator:focus-visible { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); outline: none; }
[data-presentation="floating"] .osw-separator, [data-presentation="minimized"] .osw-separator { display: none; }

.osw-chat {
  grid-row: 1; grid-column: 1; position: relative; z-index: 2; min-width: 0; min-height: 0;
  display: flex; flex-direction: column; background: var(--osw-surface); overflow: hidden;
}
[data-presentation="floating"] .osw-chat {
  position: absolute; left: var(--osw-float-x); top: var(--osw-float-y);
  width: var(--osw-float-w); height: var(--osw-float-h);
  border: 1px solid var(--osw-border); border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.08);
}
[data-presentation="minimized"] .osw-chat {
  position: absolute; left: 12px; bottom: 12px; width: auto; height: auto;
  border: 1px solid var(--osw-border); border-radius: 999px; box-shadow: 0 6px 18px rgba(0,0,0,.16);
}
.osw-chat-header {
  display: flex; align-items: center; gap: 8px; flex: none; min-height: 38px; padding: 4px 8px 4px 12px;
  border-bottom: 1px solid var(--osw-border); user-select: none;
}
[data-presentation="floating"] .osw-chat-header { cursor: grab; touch-action: none; }
[data-presentation="minimized"] .osw-chat-header { display: none; }
.osw-chat-title { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.osw-chat-body { position: relative; z-index: 0; isolation: isolate; flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.osw-chat-body > * { flex: 1; min-height: 0; }
[data-presentation="minimized"] .osw-chat-body { display: none; }
.osw-pill { display: none; align-items: center; gap: 8px; padding: 6px 6px 6px 12px; font-size: 12px; white-space: nowrap; }
[data-presentation="minimized"] .osw-pill { display: flex; }
.osw-corner { position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; cursor: nwse-resize; touch-action: none; display: none; z-index: 10;
  background: linear-gradient(135deg, transparent 50%, var(--osw-border) 50%); }
[data-presentation="floating"] .osw-corner { display: block; }
.osw-corner:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: -2px; }
.osw-about {
  position: absolute; top: calc(var(--dsh-frame-top-clearance, 0px) + 50px); right: 12px; z-index: 20;
  width: min(360px, calc(100% - 24px)); padding: 14px 16px; border-radius: 10px;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label);
  box-shadow: 0 12px 32px rgba(0,0,0,.18); font-size: 12px;
}
.osw-about-title { margin: 0 0 10px; font-size: 13px; font-weight: 600; }
.osw-about-facts { margin: 0; display: grid; gap: 4px; }
.osw-about-facts > div { display: grid; grid-template-columns: 9em minmax(0, 1fr); gap: 8px; }
.osw-about-facts dt { color: var(--osw-label-3); }
.osw-about-facts dd { margin: 0; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.osw-about-hint { margin: 10px 0 0; color: var(--osw-label-2); }
.osw-about-actions { display: flex; gap: 8px; margin-top: 10px; }
.osw-about-status { margin: 8px 0 0; min-height: 1em; color: var(--osw-label-2); }
.osw-about-status:empty { display: none; }
.osw-about-text { width: 100%; height: 120px; margin-top: 6px; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; }
/* ---- Start view: over the stage (the conversation and Viewers stay mounted underneath) ---- */
.osw-start-toggle[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(59,111,216,.12)); }
.osw-start {
  position: absolute; inset: 0; z-index: 30; overflow: auto; background: var(--osw-base); color: var(--osw-label);
  font-size: 13px; line-height: 1.5;
}
.osw-start-inner { max-width: 860px; margin: 0 auto; padding: 24px 20px 40px; display: flex; flex-direction: column; gap: 16px; }
.osw-start-hero { display: flex; align-items: flex-start; gap: 14px; }
.osw-start-mark { color: var(--osw-accent); flex: none; display: inline-flex; }
.osw-start-heading { flex: 1; min-width: 0; }
.osw-start-heading h1 { margin: 0; font-size: 20px; font-weight: 650; }
.osw-start-heading p { margin: 4px 0 0; color: var(--osw-label-2); }
.osw-start-card { padding: 16px 18px; border-radius: 12px; border: 1px solid var(--osw-border); background: var(--osw-surface); }
.osw-start-card h2 { margin: 0 0 8px; font-size: 15px; font-weight: 600; }
.osw-start-h3 { margin: 16px 0 8px; font-size: 13px; font-weight: 600; }
.osw-start-status { margin: 0; color: var(--osw-label); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.osw-start-ok .osw-dot { background: var(--dsw-alias-state-success-primary, #2e9d5b); }
.osw-start-warn { padding: 6px 10px; border-radius: 8px; font-weight: 550;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d98a00) 16%, transparent); }
.osw-start-note { margin: 6px 0 0; color: var(--osw-label-2); font-size: 12px; }
.osw-start-note summary { cursor: pointer; }
.osw-start-notice { margin: 8px 0 0; padding: 6px 10px; border-radius: 8px; font-size: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d98a00) 14%, transparent); }
.osw-start-actions { display: flex; gap: 8px; margin-top: 10px; }
.osw-primary { font: inherit; font-size: 13px; padding: 6px 14px; border-radius: 8px; border: 1px solid transparent; cursor: pointer;
  background: var(--dsw-alias-button-primary-fill, var(--osw-accent)); color: var(--dsw-alias-label-primary-inverted, #fff); }
.osw-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--osw-accent)); }
.osw-primary:disabled { opacity: .6; cursor: default; }
.osw-reset:disabled { opacity: .6; cursor: default; }
.osw-test-result { margin: 10px 0 0; padding: 8px 12px; border-radius: 8px; border: 1px solid var(--osw-border); font-size: 12px; }
.osw-test-result[data-os-optics-test-state="ok"] { border-color: var(--dsw-alias-state-success-primary, #2e9d5b); }
.osw-test-result[data-os-optics-test-state="failed"] { border-color: var(--dsw-alias-state-error-primary, #d64545); }
.osw-test-title { margin: 0; font-weight: 600; color: var(--osw-label); }
.osw-test-hint { margin: 4px 0 0; color: var(--osw-label-2); }
.osw-test-details { margin-top: 6px; color: var(--osw-label-2); }
.osw-test-details summary { cursor: pointer; }
.osw-test-details code, .osw-preset code, .osw-copy code {
  font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.osw-test-details code { display: block; margin-top: 4px; }
.osw-test-steps { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 2px; }
.osw-test-steps li { display: flex; justify-content: space-between; gap: 12px; }
.osw-test-steps li[data-status="fail"] span:last-child { color: var(--dsw-alias-state-error-primary, #d64545); }
.osw-test-steps li[data-status="pass"] span:last-child { color: var(--dsw-alias-state-success-primary, #2e9d5b); }
.osw-choices, .osw-entries { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; }
.osw-choice, .osw-entry {
  font: inherit; text-align: left; display: flex; flex-direction: column; gap: 2px; width: 100%; padding: 10px 12px;
  border-radius: 10px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); cursor: pointer;
}
.osw-choice:hover, .osw-entry:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.osw-choice[aria-pressed="true"] { border-color: var(--osw-accent); background: var(--dsw-alias-interactive-bg-active, rgba(59,111,216,.12)); }
.osw-entry:disabled { opacity: .6; cursor: default; }
.osw-choice-title { font-weight: 600; font-size: 13px; }
.osw-choice-hint { font-size: 12px; color: var(--osw-label-2); }
.osw-entry-wrap { display: flex; flex-direction: column; gap: 4px; }
.osw-entry-menu { display: flex; flex-direction: column; gap: 4px; }
.osw-entry-menu .osw-reset { text-align: left; white-space: normal; }
.osw-guide { margin-top: 10px; }
.osw-steps { margin: 0; padding-left: 20px; display: grid; gap: 4px; }
.osw-segment { display: inline-flex; border: 1px solid var(--osw-border); border-radius: 8px; overflow: hidden; margin-bottom: 8px; }
.osw-segment button { font: inherit; font-size: 12px; padding: 4px 12px; border: 0; background: transparent; color: var(--osw-label-2); cursor: pointer; }
.osw-segment button + button { border-left: 1px solid var(--osw-border); }
.osw-segment button[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(59,111,216,.12)); color: var(--osw-label); }
.osw-preset { margin: 6px 0 2px; display: grid; gap: 4px; }
.osw-preset > div { display: grid; grid-template-columns: 8em minmax(0, 1fr); gap: 8px; align-items: center; }
.osw-preset dt { color: var(--osw-label-3); }
.osw-preset dd { margin: 0; }
.osw-copy { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.osw-copy .osw-reset { padding: 1px 8px; }
.osw-start-models { margin-top: 4px; border-top: 1px solid var(--osw-border); padding-top: 8px; }
.osw-start-change { margin-top: 12px; }
.osw-start-change > summary { cursor: pointer; color: var(--osw-label-2); }
.osw-start-workspace { display: inline-flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 12px; }
.osw-start-workspace select { font: inherit; font-size: 12px; padding: 2px 6px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); }
.osw-card-test { margin-top: 8px; color: var(--osw-label); font-size: 12px; display: flex; flex-direction: column; align-items: flex-start; gap: 0; }
.osw-card-test > .osw-test-result { align-self: stretch; }
.osw-card-test .osw-reset { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); cursor: pointer; }
/* A mode change the agent asked for fades in; with reduced motion it simply happens. */
@keyframes osw-layout-in { from { opacity: .4; } to { opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  .osw-chat { transition: box-shadow .15s ease; }
  [data-layout-source="layout"] .osw-chat { animation: osw-layout-in .2s ease-out; }
}
`
