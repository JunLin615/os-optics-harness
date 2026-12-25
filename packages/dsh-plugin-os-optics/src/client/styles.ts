/**
 * Workbench stylesheet. The conversation occurrence keeps one fixed DOM
 * position in every presentation; docked, floating and minimized differ
 * only by attributes and these rules, so React never remounts the composer.
 *
 * Host visual coordination (contract C4). The workbench uses the DeepSeek Harness design tokens the host publishes
 * on `body` (ui-theme `design-platform.css`, `base.css`, `gradient-shadow-text.css`; ui-primitives `Button`,
 * `SegmentedControl`; ui-conversation `ConversationRoot` header), read at dsh 0.3.0-rc.2. The Kit's embedded
 * workspace layout mirrors these values in its own served CSS file; the fallbacks below are the light-theme values.
 *
 * | Role | Host token | Light | Dark |
 * | --- | --- | --- | --- |
 * | Page base | --dsw-alias-bg-base | rgb(255 255 255) | rgb(21 21 23) |
 * | Surface (toolbar, panels) | --dsw-alias-bg-layer-1 | rgb(255 255 255) | rgb(35 35 36) |
 * | Raised surface | --dsw-alias-bg-layer-2 | rgb(255 255 255) | rgb(44 44 46) |
 * | Toolbar and panel rule | --dsw-alias-border-l3, 0.5px | rgba(0 0 0 / .12) | rgba(255 255 255 / .16) |
 * | Control outline | --dsw-alias-border-l3, inset 0.5px | as above | as above |
 * | Text primary / secondary / tertiary | --dsw-alias-label-primary / -secondary / -tertiary | rgb(15 17 21) / rgb(97 102 107) / rgb(129 133 140) | rgb(249 250 251) / rgb(207 211 214) / rgb(173 178 184) |
 * | Hover / pressed fill | --dsw-alias-interactive-bg-hover / -active | rgba(38 49 72 / .06) / .1 | rgba(255 255 255 / .08) / .14 |
 * | Accent (state) | --dsw-alias-state-business-primary | rgb(65 118 230) | rgb(65 118 230) |
 *
 * | Metric | Host value | Source |
 * | --- | --- | --- |
 * | Toolbar height | 50px: 10px block padding around a 30px row | ConversationRoot `.header` / `.titleRow` |
 * | Toolbar inline padding | 20px | ConversationRoot `.header` |
 * | Compact control | 28px high, 0 10px padding, radius 8px (--dsw-radius-sm), 12px/18px | Button `.sm` |
 * | Segmented control | track 2px padding, radius 10px, items radius 8px, selected item on bg-layer-1 | SegmentedControl |
 * | Radii | 4 / 8 / 12 / 16 / 20px (--dsw-radius-xs/sm/md/lg/xl) | base.css |
 * | Type | 14px/20px title (500), 13px/20px body (--dsw-font-xs-13), 12px/18px controls (--dsw-font-xxs-12), 11px/14px caption | gradient-shadow-text.css |
 * | Spacing | 4px grid: 4, 8, 12, 16, 20px; 8px between controls, 12px between groups | ConversationRoot, Button |
 * | Font | --dsw-font-family | base.css |
 *
 * The header never truncates its own words: below the widths named in the container queries a control shows its
 * icon (its text stays the accessible name and tooltip), and what still does not fit wraps to a second row.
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
  /* The host's toolbar and control rule (0.5px). */
  --osw-rule: var(--dsw-alias-border-l3, rgba(0,0,0,.12));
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
[data-os-optics-workbench] { container: osw / inline-size; }
/* On Windows, AppFrame already reserves the native caption above the main panel. */
:root[data-windows-titlebar] [data-os-optics-workbench] { padding-top: 0; }
[data-os-optics-workbench] *, [data-os-optics-workbench] *::before, [data-os-optics-workbench] *::after { box-sizing: border-box; }
.osw-header {
  position: relative; z-index: 3;
  display: flex; flex-wrap: wrap; align-items: center; column-gap: 12px; row-gap: 6px; flex: none;
  min-height: 50px; padding: 10px 20px 10px calc(20px + var(--dsh-frame-leading-clearance, 0px));
  border-bottom: 0.5px solid var(--osw-rule); background: var(--osw-surface);
  font-family: var(--dsw-font-family, inherit); font-size: 13px; line-height: 20px;
}
/*
 * Layers. The header and the stage share one stacking context: the stage's own overlays stay below 40 (the Viewer
 * overlay 1, the docked or floating chat 2, the save notice 3, the Start view 30). The header is a stacking context
 * of its own (3), so its popovers (About, the agent's reason, 20 inside it) could never paint over the Start view:
 * while one is open the header layer rises to 40, above all of them (and still below the host's own overlays, 65 and
 * up). A modal dialog inside the workbench (the Start view's confirmations: a backdrop over the whole window) keeps
 * the header below it.
 */
.osw-header[data-os-optics-popover="open"] { z-index: 40; }
[data-os-optics-workbench]:has([aria-modal="true"]) .osw-header { z-index: 3; }
.osw-hgroup { display: flex; align-items: center; gap: 8px; }
.osw-hlead { flex: 0 1 auto; min-width: 0; flex-wrap: wrap; gap: 12px; }
/* Fills the row between the lead and the tools; never narrower than its content, so it wraps instead of clipping. */
.osw-hstatus { flex: 1 1 auto; min-width: 0; flex-wrap: wrap; justify-content: flex-end; }
/* One row where it fits; in a very narrow workbench the tools take two. */
.osw-htools { flex: 0 1 auto; min-width: 0; flex-wrap: wrap; justify-content: flex-end; margin-left: auto; }
.osw-brand { display: flex; align-items: center; gap: 8px; flex: none; color: var(--osw-label); }
.osw-brand > svg { flex: none; }
.osw-brand-name { font-weight: 500; font-size: 14px; line-height: 20px; white-space: nowrap; }
.osw-brand-sub { display: none; font-size: 12px; line-height: 18px; color: var(--osw-label-3); white-space: nowrap; }
.osw-spacer { flex: 1; }
.osw-hicon { flex: none; display: block; }
.osw-badge {
  display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--osw-label-2);
  height: 24px; padding: 0 8px; border-radius: 999px; box-shadow: inset 0 0 0 0.5px var(--osw-rule); white-space: nowrap; flex: none;
}
.osw-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--osw-label-3); flex: none; }
[data-os-optics-viewer-badge="connected"] .osw-dot, [data-os-optics-run-status="finished"] .osw-dot { background: var(--dsw-alias-state-success-primary, #2e9d5b); }
[data-os-optics-viewer-badge="connecting"] .osw-dot, [data-os-optics-run-status="running"] .osw-dot { background: var(--dsw-alias-state-business-primary, #4176e6); }
[data-os-optics-viewer-badge="disconnected"] .osw-dot, [data-os-optics-viewer-badge="refused"] .osw-dot,
[data-os-optics-run-status="failed"] .osw-dot { background: var(--dsw-alias-state-error-primary, #d64545); }
[data-os-optics-run-status="needs-input"] .osw-dot, [data-os-optics-run-status="waiting"] .osw-dot { background: var(--dsw-alias-state-warn-primary, #f59e0b); }
/* A connected Viewer needs no words: its state is the dot, the tooltip and the accessible name (diagnostics in About). */
.osw-header [data-os-optics-viewer-badge="connected"] { width: 24px; padding: 0; justify-content: center; }
.osw-header [data-os-optics-viewer-badge="connected"] .osw-badge-text { display: none; }
/* Names and ids are shown whole: an item wider than the whole row breaks inside its words instead of being cut. */
.osw-context {
  font-size: 13px; line-height: 20px; color: var(--osw-label-2); flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere;
}
.osw-header .osw-layout-reason { color: var(--osw-label-2); }
.osw-header .osw-layout-reason[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(38,49,72,.1)); color: var(--osw-label); }
/* The agent's whole reason, on demand: below the toolbar, over the stage, never resizing the header. */
.osw-reason-panel {
  position: absolute; top: calc(100% + 6px); right: 12px; z-index: 20;
  width: min(48ch, calc(100% - 24px)); padding: 10px 14px; border-radius: 10px;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label);
  box-shadow: 0 12px 32px rgba(0,0,0,.18); font-size: 12px; line-height: 18px;
}
.osw-reason-title { margin: 0 0 4px; color: var(--osw-label-3); }
.osw-reason-text { margin: 0; overflow-wrap: anywhere; }
.osw-selection {
  display: inline-flex; align-items: center; gap: 6px; flex: 0 1 auto; min-width: 0; min-height: 24px; padding: 3px 8px; border-radius: 8px;
  font-size: 12px; line-height: 18px; color: var(--osw-label-2); background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
}
.osw-selection-label { display: none; white-space: nowrap; }
.osw-selection-value { min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--osw-label); overflow-wrap: anywhere; }
.osw-hbtn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; box-sizing: border-box;
  height: 28px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm, 8px);
  box-shadow: inset 0 0 0 0.5px var(--osw-rule); background: transparent; color: var(--osw-label);
  font: inherit; font-size: 12px; line-height: 18px; white-space: nowrap; cursor: pointer;
}
.osw-hbtn-icon { width: 28px; padding: 0; }
.osw-hbtn-icon .osw-btn-text { display: none; }
.osw-hbtn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06)); }
.osw-hbtn[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(38,49,72,.1)); }
.osw-hbtn:focus-visible, .osw-modes button:focus-visible, .osw-views button:focus-visible, .osw-design select:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: 1px; }
.osw-follow[data-held="true"] { box-shadow: inset 0 0 0 1px var(--osw-accent); }
.osw-follow, .osw-reset { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); cursor: pointer; white-space: nowrap; }
.osw-header .osw-follow { padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm, 8px); }
/* Below 1240px Follow agent shows the agent icon; its words are its name and tooltip. */
.osw-header .osw-follow { width: 28px; padding: 0; }
.osw-header .osw-follow .osw-btn-text { display: none; }
.osw-follow:hover, .osw-reset:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
.osw-design { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--osw-label-2); flex: none; white-space: nowrap; }
.osw-design-label { display: none; }
.osw-design select {
  font: inherit; font-size: 12px; line-height: 18px; height: 28px; padding: 0 6px; border-radius: var(--dsw-radius-sm, 8px);
  border: 0; box-shadow: inset 0 0 0 0.5px var(--osw-rule); background: transparent; color: var(--osw-label); cursor: pointer;
}
.osw-design select option { background: var(--osw-surface); color: var(--osw-label); }
.osw-design select:disabled { cursor: default; opacity: .7; }
/* The view switch and the chat presentations: the host's segmented control. */
.osw-modes, .osw-views { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 10px; background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06)); flex: none; }
.osw-modes button, .osw-views button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; box-sizing: border-box;
  height: 24px; min-width: 28px; padding: 0 6px; border: 0; border-radius: var(--dsw-radius-sm, 8px);
  font: inherit; font-size: 12px; line-height: 18px; color: var(--osw-label-2); background: transparent; cursor: pointer; white-space: nowrap;
}
.osw-modes .osw-btn-text { display: none; }
/* The view switch: the current view is named at every width, the others show their icon (the name is the accessible
   label and tooltip) until every name fits, from 1400px (below). */
.osw-views .osw-btn-text { display: none; }
.osw-views button[aria-pressed="true"] { padding: 0 10px; }
.osw-views button[aria-pressed="true"] .osw-btn-text { display: inline; }
.osw-modes button[aria-pressed="true"], .osw-views button[aria-pressed="true"] { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--osw-label); box-shadow: 0 0 0 0.5px var(--osw-rule), 0 1px 2px rgba(0,0,0,.08); }
.osw-modes button:hover:not([aria-pressed="true"]), .osw-views button:hover:not([aria-pressed="true"]) { background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06)); }
.osw-iconbtn, .osw-pill button {
  font: inherit; font-size: 12px; color: var(--osw-label-2); background: transparent; border: 0;
  padding: 4px 10px; cursor: pointer;
}
.osw-iconbtn:hover, .osw-pill button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
/* Priority showing: words come back as the workbench gets wider (the container is the whole workbench). */
@container osw (min-width: 1080px) {
  .osw-design-label { display: inline; }
}
@container osw (min-width: 1240px) {
  .osw-header .osw-follow { width: auto; padding: 0 10px; }
  .osw-header .osw-follow .osw-btn-text { display: inline; }
  .osw-htools > .osw-hbtn-icon { width: auto; padding: 0 10px; }
  .osw-htools > .osw-hbtn-icon .osw-btn-text { display: inline; }
}
@container osw (min-width: 1400px) {
  .osw-views button { padding: 0 10px; }
  .osw-views .osw-btn-text { display: inline; }
  .osw-selection-label { display: inline; }
}
@container osw (min-width: 1560px) {
  .osw-modes button { padding: 0 10px; }
  .osw-modes .osw-btn-text { display: inline; }
  .osw-brand-sub { display: inline; }
  .osw-header [data-os-optics-viewer-badge="connected"] { width: auto; padding: 0 8px; }
  .osw-header [data-os-optics-viewer-badge="connected"] .osw-badge-text { display: inline; }
}
/* Narrow workbench: the agent's reason control keeps its icon; its name, tooltip and panel carry the words. A long
   selection id leaves room for the current view's name: it takes two small lines, whole. */
@container osw (max-width: 1079px) {
  .osw-selection { max-width: 136px; padding: 0 8px; }
  .osw-views button[aria-pressed="true"] { padding: 0 8px; }
  .osw-selection-value { font-size: 11px; line-height: 14px; }
  .osw-header .osw-layout-reason { width: 28px; padding: 0; }
  .osw-header .osw-layout-reason .osw-btn-text { display: none; }
}

/* The low-memory notice, between the header and the stage. */
.osw-memory {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; flex: none; padding: 8px 20px;
  border-bottom: 0.5px solid var(--osw-rule); font-size: 13px; line-height: 20px; color: var(--osw-label);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d98a00) 12%, var(--osw-surface));
}
.osw-memory-text { flex: 1 1 24em; min-width: 0; overflow-wrap: anywhere; }

.osw-stage {
  position: relative; flex: 1; min-height: 0; min-width: 0;
  display: grid; grid-template-rows: minmax(0, 1fr);
  grid-template-columns: var(--osw-dock-width, 440px) ${DOCK_SEPARATOR_WIDTH}px minmax(0, 1fr);
}
[data-presentation="floating"] .osw-stage, [data-presentation="minimized"] .osw-stage { grid-template-columns: minmax(0, 1fr); }

.osw-viewer { position: relative; grid-row: 1; grid-column: 3; min-width: 0; min-height: 0; background: var(--osw-base); }
[data-presentation="floating"] .osw-viewer, [data-presentation="minimized"] .osw-viewer { grid-column: 1 / -1; }
.osw-pool, .osw-pool-slot { position: absolute; inset: 0; }
/* Cached Viewers stay laid out at full size (no resize, no unload) but are invisible and inert. */
.osw-pool-slot[data-visible="false"] { visibility: hidden; pointer-events: none; }
.osw-pool iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: var(--osw-base); }
.osw-viewer-overlay {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px;
  text-align: center; font-size: 13px; color: var(--osw-label-2); background: var(--osw-base); z-index: 1;
}
[data-os-optics-viewer-state="disconnected"] .osw-viewer-overlay { background: color-mix(in srgb, var(--osw-base) 86%, transparent); }
.osw-viewer-overlay[hidden] { display: none; }
.osw-viewer-overlay { flex-direction: column; gap: 6px; }
.osw-overlay-text { max-width: 520px; }
.osw-overlay-status { max-width: 520px; font-size: 12px; color: var(--osw-label-2); }
.osw-overlay-hint { max-width: 520px; font-size: 12px; color: var(--osw-label-3); }
.osw-overlay-details { max-width: 520px; font-size: 12px; color: var(--osw-label-2); }
.osw-overlay-details summary { cursor: pointer; }
.osw-overlay-code { display: block; margin-top: 4px; font-size: 12px; color: var(--osw-label-2); overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
/* A save from the Viewer that was not made (C8): said briefly over the top of the pane, never covering the controls. */
.osw-save-notice {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 3; box-sizing: border-box;
  width: max-content; max-width: min(48ch, calc(100% - 24px)); margin: 0; padding: 8px 12px; border-radius: 10px;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label);
  box-shadow: 0 12px 32px rgba(0,0,0,.18); font-size: 12px; line-height: 18px; text-align: center; overflow-wrap: anywhere;
}
.osw-save-notice[hidden] { display: none; }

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
/* Chat Only: the conversation alone at the stage's full width, whatever the chat presentation; no Viewer pane. */
[data-os-optics-view="chat"] .osw-stage { grid-template-columns: minmax(0, 1fr); }
[data-os-optics-view="chat"] .osw-chat {
  position: relative; grid-column: 1 / -1; left: auto; top: auto; bottom: auto; width: auto; height: auto;
  border: 0; border-radius: 0; box-shadow: none;
}
[data-os-optics-view="chat"] .osw-chat-header { display: flex; cursor: default; }
[data-os-optics-view="chat"] .osw-chat-body { display: flex; }
[data-os-optics-view="chat"] .osw-pill, [data-os-optics-view="chat"] .osw-corner { display: none; }
.osw-corner:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: -2px; }
.osw-about {
  position: absolute; top: calc(100% + 6px); right: 12px; z-index: 20;
  width: min(360px, calc(100% - 24px)); padding: 14px 16px; border-radius: 10px;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label);
  box-shadow: 0 12px 32px rgba(0,0,0,.18); font-size: 12px;
}
.osw-about-title { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 15px; line-height: 22px; font-weight: 600; }
.osw-about-title > svg { flex: none; }
.osw-about-subtitle { margin: 2px 0 10px; color: var(--osw-label-2); }
/* One grid per list, so the values line up whatever the label's length (5em at least, the longest label at most). */
.osw-about-facts { margin: 0; display: grid; grid-template-columns: minmax(5em, max-content) minmax(0, 1fr); gap: 4px 8px; }
.osw-about-facts > div { display: contents; }
.osw-about-facts dt { color: var(--osw-label-3); }
.osw-about-facts dd { margin: 0; overflow-wrap: anywhere; }
/* The version and the technical facts are identifiers: monospace, so 1.1.0-rc.1 or an instance id reads exactly. */
.osw-about-main [data-os-optics-about-fact="product-version"], .osw-about-technical dd { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.osw-about-note { margin: 6px 0 0; color: var(--osw-label-2); }
.osw-about-details { margin-top: 10px; border-top: 1px solid var(--osw-border); padding-top: 8px; }
.osw-about-details > summary { cursor: pointer; color: var(--osw-label-2); width: fit-content; min-height: 24px; display: list-item; line-height: 24px; border-radius: 4px; }
.osw-about-details > summary:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: 2px; }
.osw-about-details[open] > summary { margin-bottom: 6px; }
.osw-about-hint { margin: 10px 0 0; color: var(--osw-label-2); }
.osw-about-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.osw-about-actions .osw-reset { min-height: 28px; }
.osw-about .osw-reset:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: 1px; }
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
/* The line above the composer for messages that were not read yet (outside the workbench's own scope, as the next). */
.osw-waiting { box-sizing: border-box; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; flex: none; width: calc(100% - 48px); max-width: calc(var(--dsh-composer-card-max-width, 100%) - 32px); margin: 0 auto; padding: 0 4px;
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #555b66); }
.osw-waiting > span { flex: 1 1 14em; min-width: 0; overflow-wrap: anywhere; }
.osw-waiting-send { flex: none; font: inherit; font-weight: 500; padding: 3px 10px; border-radius: 6px; cursor: pointer; white-space: nowrap;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25)); background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1b1d21); }
/* While a queued message is edited in the strip below, Send now would send its old text: the runtime hides its own icon then too. */
[data-composer-seat]:has([data-queue-dock] textarea) .osw-waiting-send { display: none; }
.osw-waiting-send:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06)); }
.osw-waiting-send:disabled { cursor: progress; opacity: .7; }
.osw-waiting-send:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #3b6fd8); outline-offset: 1px; }
/* A failed turn in the chat. It is drawn outside the workbench's own scope, so it sets the variables it uses. */
.osw-turn-error { --osw-border: var(--dsw-alias-border-l2, rgba(127,127,127,.25)); --osw-label: var(--dsw-alias-label-primary, #1b1d21); --osw-label-2: var(--dsw-alias-label-secondary, #555b66);
  margin: 2px 0; padding: 2px 0 2px 12px; border-left: 2px solid var(--dsw-alias-state-error-primary, #d64545); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: 1.55; color: var(--osw-label); overflow-wrap: anywhere; }
.osw-turn-error p { margin: 0; }
.osw-turn-error strong { margin-right: 6px; font-weight: 600; color: var(--dsw-alias-state-error-primary, #d64545); }
/* A repeated model request: the same row, calm. */
.osw-turn-error[data-os-optics-model-retry] { border-left-color: var(--dsw-alias-state-warn-primary, #f59e0b); }
.osw-turn-error[data-os-optics-model-retry] strong { color: var(--osw-label); }
.osw-turn-error[data-os-optics-model-retry="started"], .osw-turn-error[data-os-optics-model-retry="cancelled"] { border-left-color: var(--osw-border); color: var(--osw-label-2); }
.osw-turn-error-hint { color: var(--osw-label-2); }
.osw-turn-error p.osw-turn-error-hint { margin-top: 4px; }
.osw-turn-error-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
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
/* The runtime's Models page in this narrow column: the two ways to add a provider share the width and wrap, where the
   page's own one-line tabs were wider than the card and the second one was cut. */
.osw-start-models [role="tablist"] { max-width: 100%; }
.osw-start-models [role="tab"] { min-width: 0; height: auto; min-height: 28px; padding: 4px 8px; white-space: normal; overflow-wrap: break-word; }
.osw-start-change { margin-top: 12px; }
.osw-start-change > summary { cursor: pointer; color: var(--osw-label-2); }
.osw-start-workspace { display: inline-flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 12px; }
.osw-start-workspace select { font: inherit; font-size: 12px; padding: 2px 6px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); }
.osw-card-test { margin-top: 8px; color: var(--osw-label); font-size: 12px; display: flex; flex-direction: column; align-items: flex-start; gap: 0; }
.osw-card-test > .osw-test-result { align-self: stretch; }
.osw-card-test .osw-reset { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 6px; border: 1px solid var(--osw-border); background: transparent; color: var(--osw-label); cursor: pointer; }
/* Settings -> General -> version row (the runtime's row metrics: 16px block padding, 14px/22px). */
.osw-version-row { display: flex; flex-direction: column; padding: 16px 0; overflow-wrap: anywhere; }
.osw-version-primary { color: var(--dsw-alias-label-primary, #0f1115); font-size: 14px; line-height: 22px; }
/* A mode change the agent asked for fades in; with reduced motion it simply happens. */
@keyframes osw-layout-in { from { opacity: .4; } to { opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  .osw-chat { transition: box-shadow .15s ease; }
  [data-layout-source="layout"] .osw-chat { animation: osw-layout-in .2s ease-out; }
}
`
