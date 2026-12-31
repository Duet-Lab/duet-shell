// The look of the tab bar and the window around it. BB has no slot above its
// header, so the bar moves BB's root down and paints the frame over its markup.

export const BAR_HEIGHT = 40;
export const MIN_WIDTH_PX = 640;
export const RESTING_TAB_TINT = 0.25;
const FRAME_INK = "#f7f7f8";
const BASKET_BLUE = "#3b78e7";

export function shellCss(
  mac: boolean,
  fullScreen: boolean,
): string {
  const h = `${BAR_HEIGHT}px`;
  // A Mac draws the window controls over the page, on the left.
  const leftInset = !mac
    ? "8px"
    : fullScreen
      ? "0px"
      : "calc(var(--bb-macos-traffic-light-reserve, 89px) - 10px)";

  return `
@media (min-width: ${MIN_WIDTH_PX}px) {
  body.bb-app-shell #root {
    --bb-shell-height: calc(100dvh - ${h}) !important;
    height: calc(100% - ${h}) !important;
    transform: translateY(${h});
  }
}
@media (max-width: ${MIN_WIDTH_PX - 1}px) {
  [data-duet-intent-tabs-bar] { display: none !important; }
}
[data-duet-intent-tabs-bar] {
  --dit-tab-height: 32px;
  --dit-inset: 4px;
  --dit-bar: var(--surface-recessed-solid, var(--muted));
  --dit-active: var(--background);
  --dit-active-tint: transparent;
  --dit-ink: var(--foreground);
  --dit-muted: var(--muted-foreground);
  --dit-hover: color-mix(in oklab, var(--foreground) 7%, transparent);
  --dit-sep: color-mix(in oklab, var(--foreground) 14%, transparent);
  position: fixed;
  inset: 0 0 auto 0;
  height: ${h};
  z-index: 40;
  /* The sides take equal shares while there is room, so the tabs center on the window. */
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) minmax(0, max-content) minmax(max-content, 1fr);
  align-items: stretch;
  background: var(--dit-bar);
  font: 500 12px/1 var(--font-sans, Inter, system-ui, sans-serif);
  color: var(--dit-muted);
  user-select: none;
  -webkit-user-select: none;
  app-region: drag;
  -webkit-app-region: drag;
  box-sizing: border-box;
}
[data-duet-intent-tabs-bar] *,
[data-duet-intent-tabs-bar] *::before,
[data-duet-intent-tabs-bar] *::after {
  box-sizing: border-box;
}
body:has([data-framed]) [data-duet-intent-tabs-bar] {
  --dit-active: var(--sidebar);
  --dit-active-tint: var(--surface-recessed, transparent);
}
[data-duet-intent-tabs-bar] .dit-center {
  min-width: 0;
  display: flex;
  justify-content: center;
  align-items: flex-end;
}
/* Names shrink first, then the row scrolls. The padding leaves room for the ticket
   number below the bar and the flared corners, which scrolling would clip. */
[data-duet-intent-tabs-bar] .dit-row {
  position: relative;
  min-width: 0;
  display: flex;
  align-items: flex-end;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: 8px 10px 12px;
  margin-bottom: -12px;
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-row > .dit-tab { pointer-events: auto; }
[data-duet-intent-tabs-bar] .dit-row[data-dragging] > .dit-tab { transition: transform 160ms ease; }
[data-duet-intent-tabs-bar] .dit-row[data-dragging] > .dit-tab[data-dragged] { transition: none; z-index: 3; cursor: grabbing; }
[data-duet-intent-tabs-bar] .dit-side {
  flex: none;
  display: flex;
  align-items: center;
  padding: 0 4px 0 ${leftInset};
}
[data-duet-intent-tabs-bar] .dit-end { justify-content: flex-end; padding: 0 8px 0 4px; }
[data-duet-intent-tabs-bar] :is(.dit-pin, .dit-plus, .dit-basket) {
  position: relative;
  flex: none;
  height: 28px;
  min-width: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dit-muted);
  font: inherit;
  cursor: pointer;
  app-region: no-drag;
  -webkit-app-region: no-drag;
}
[data-duet-intent-tabs-bar] .dit-pin { font-size: 15px; }
/* A circle as tall as the colored part of a tab, and on the same line. */
[data-duet-intent-tabs-bar] .dit-plus {
  width: 23px;
  min-width: 0;
  height: 23px;
  margin: 0 6px 5px -2px;
  padding: 0;
  border-radius: 50%;
}
[data-duet-intent-tabs-bar] .dit-plus > svg { width: 14px; height: 14px; stroke-width: 2.4; }
/* Easier to hit than it looks. */
[data-duet-intent-tabs-bar] .dit-plus::before { content: ""; position: absolute; inset: -5px; border-radius: 50%; }
[data-duet-intent-tabs-bar] :is(.dit-pin, .dit-plus, .dit-basket):hover { background: var(--dit-hover); color: var(--dit-ink); }
[data-duet-intent-tabs-bar] :is(.dit-pin, .dit-plus, .dit-basket, .dit-away, .dit-label):focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--ring, var(--dit-ink));
}
[data-duet-intent-tabs-bar] .dit-basket {
  height: 30px;
  padding: 0 8px 0 10px;
  gap: 7px;
  border-radius: 10px;
  background: var(--dit-active);
  color: var(--dit-ink);
}
[data-duet-intent-tabs-bar] .dit-basket:hover {
  background: color-mix(in oklab, var(--foreground) 6%, var(--dit-active));
}
[data-duet-intent-tabs-bar] .dit-basket > svg { flex: none; color: ${BASKET_BLUE}; }
[data-duet-intent-tabs-bar] .dit-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--foreground) 16%, transparent);
  color: var(--dit-ink);
  font: 600 11px/18px var(--font-sans, system-ui, sans-serif);
  text-align: center;
}
[data-duet-intent-tabs-bar] .dit-count:not([data-empty]) { background: ${BASKET_BLUE}; color: #fff; }
[data-duet-intent-tabs-bar] .dit-label {
  position: relative;
  min-width: 0;
  flex: 1 1 auto;
  align-self: stretch;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0 4px 0 12px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: inherit;
  outline: none;
}
/* A circle like that of the plus, only smaller, with an equal edge around it in the colored part of the tab. */
[data-duet-intent-tabs-bar] .dit-away {
  position: relative;
  flex: none;
  width: 17px;
  height: 17px;
  margin: 0 7px 1px 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  opacity: 0.65;
  cursor: pointer;
}
/* Odd sizes in an odd circle: the icon stands exactly in its center. */
[data-duet-intent-tabs-bar] .dit-away > svg { width: 15px; height: 15px; }
[data-duet-intent-tabs-bar] .dit-away > .dit-archive { width: 11px; height: 11px; }
[data-duet-intent-tabs-bar] .dit-away::before { content: ""; position: absolute; inset: -3px; border-radius: 50%; }
[data-duet-intent-tabs-bar] .dit-tab[data-active] .dit-away { opacity: 0.95; }
[data-duet-intent-tabs-bar] .dit-tab .dit-away:hover { opacity: 1; background: color-mix(in srgb, currentColor 18%, transparent); }
[data-duet-intent-tabs-bar] .dit-tab[data-closed] .dit-name { text-decoration: line-through; }
.dit-warning { flex: none; color: #f59e0b; font-size: 11px; }
[data-duet-intent-tabs-bar] .dit-notice { flex: none; align-self: center; padding: 0 6px; cursor: help; }
@media (max-width: 820px) {
  [data-duet-intent-tabs-bar] .dit-basket-name { display: none; }
}
/* A menu hangs over BB's title bar, where the system drags the window whatever
   the z-index. Without no-drag it would take the clicks meant for the items. */
[data-duet-menu] {
  app-region: no-drag;
  -webkit-app-region: no-drag;
  position: fixed;
  z-index: 60;
  min-width: 220px;
  max-width: min(420px, calc(100vw - 16px));
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--popover, var(--background));
  color: var(--popover-foreground, var(--foreground));
  box-shadow: 0 8px 28px rgb(0 0 0 / 22%);
  font: 400 13px/1.35 var(--font-sans, Inter, system-ui, sans-serif);
  outline: none;
}
[data-duet-menu] .dit-menu-list { max-height: min(60vh, 480px); overflow-y: auto; }
[data-duet-menu] .dit-menu-foot { margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--border); }
[data-duet-menu] .dit-menu-foot [data-duet-menu-item] { font-size: 12px; color: var(--muted-foreground); }
[data-duet-menu] .dit-empty { margin: 0; padding: 10px; color: var(--muted-foreground); }
[data-duet-menu] [data-duet-menu-item] {
  width: 100%;
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  outline: none;
}
[data-duet-menu] [data-duet-menu-item]:is(:hover, :focus) { background: var(--accent, color-mix(in oklab, var(--foreground) 8%, transparent)); }
[data-duet-menu] [data-duet-menu-item][aria-current] { font-weight: 600; }
[data-duet-menu] .dit-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-duet-menu] .dit-ago { flex: none; font-size: 12px; color: var(--muted-foreground); }
/* The Basket, two columns of 233px. In each the icons, the thread under a business and the icon of
   the Archive are centered at 16.5px; dots and names of enterprises start at 32px, names of tickets
   at 45px. Heights of lines are odd, so that a rule and a dot fall on whole pixels. */
[data-duet-menu]:has(> [data-basket]) { width: 488px; max-width: calc(100vw - 16px); padding: 6px; border-radius: 12px; }
[data-basket] {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 8px;
  align-items: start;
  /* Room for the ground of a business around its lines. */
  margin: 0 -3px;
  padding: 0 3px 3px;
}
[data-basket] > :not([data-half]) { grid-column: 1 / -1; }
[data-basket] .dit-enterprise { display: flex; align-items: center; height: 21px; margin-bottom: 2px; font-size: 12px; font-weight: 600; line-height: 15px; }
[data-basket] .dit-enterprise::before, [data-basket] .dit-enterprise::after { content: ""; height: 1px; background: var(--border); }
[data-basket] .dit-enterprise::before { flex: none; width: 6px; margin-right: 3px; }
[data-basket] .dit-enterprise::after { flex: 1; min-width: 12px; margin-left: 8px; }
[data-basket] .dit-enterprise-icon { flex: none; display: flex; justify-content: center; width: 15px; margin-right: 8px; font-size: 13px; line-height: 1; }
[data-basket] .dit-enterprise-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-basket] .dit-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 8px; align-items: start; }
[data-basket] [data-half] .dit-columns { grid-template-columns: minmax(0, 1fr); }
[data-basket] .dit-business { position: relative; display: grid; grid-template-columns: 27px minmax(0, 1fr); }
[data-basket] .dit-business + .dit-business { margin-top: 5px; }
[data-basket] .dit-rail { position: relative; }
[data-basket] .dit-business-icon { display: flex; align-items: center; justify-content: center; width: 21px; height: 25px; margin-left: 6px; font-size: 16.5px; line-height: 1; }
[data-basket] .dit-thread { position: absolute; left: 16px; top: 25px; bottom: 12px; width: 1px; background: color-mix(in srgb, var(--foreground) 16%, transparent); }
[data-basket] [data-duet-menu-item] { position: relative; min-height: 25px; gap: 6px; padding: 0 6px 0 5px; font-size: 12.5px; line-height: 15px; }
/* What is pointed at has a dense ground, and its business a faint one, so that the two never compete.
   Tickets of the enterprise itself have no icon to be tied to. The item that has the focus only
   because the menu took it stays plain. */
[data-basket] [data-duet-menu-item]:is(:hover, :focus) { background: transparent; }
[data-basket] [data-duet-menu-item]:is(:hover, :focus-visible) { background: color-mix(in srgb, var(--foreground) 11%, transparent); }
[data-basket] .dit-business:not([data-root]):has([data-duet-menu-item]:is(:hover, :focus-visible))::before {
  content: "";
  position: absolute;
  inset: -2px -2px -2px 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--foreground) 4%, transparent);
}
[data-basket] .dit-business:has([data-duet-menu-item]:is(:hover, :focus-visible)) .dit-thread { background: color-mix(in srgb, var(--foreground) 34%, transparent); }
[data-basket] .dit-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dit-tab-color); box-shadow: inset 0 0 0 1px rgb(0 0 0 / 14%); }
/* Navy and forest would be holes in a dark menu. */
.dark [data-basket] .dit-dot { background: oklch(from var(--dit-tab-color) max(l, 0.62) c h); box-shadow: none; }
[data-basket] .dit-loose { padding-left: 27px; }
[data-basket] > .dit-loose:not(:first-child) { border-top: 1px solid var(--border); padding-top: 4px; }
[data-basket] > .dit-empty { grid-column: 1 / -1; }
[data-basket] + .dit-menu-foot > [data-duet-menu-item] { min-height: 27px; gap: 8px; padding: 0 9px; }
[data-duet-menu] .dit-foot-icon { flex: none; width: 15px; height: 15px; }
.dit-paused-thread {
  position: fixed;
  z-index: 45;
  top: 52px;
  left: 50%;
  translate: -50% 0;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100vw - 24px);
  padding: 7px 8px 7px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--popover, var(--background));
  color: var(--foreground);
  box-shadow: 0 6px 20px rgb(0 0 0 / 16%);
  font: 400 13px/1.35 var(--font-sans, Inter, system-ui, sans-serif);
}
.dit-paused-thread button { flex: none; height: 28px; padding: 0 12px; border: 0; border-radius: 7px; background: var(--primary); color: var(--primary-foreground); font: inherit; cursor: pointer; }
[data-duet-intent-tabs-bar] .dit-tab {
  position: relative;
  /* Enough for the icon and a few letters. */
  min-width: 74px;
  flex: 0 1 auto;
  height: var(--dit-tab-height);
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: 0;
  border-radius: 9px 9px 0 0;
  background: transparent;
  color: var(--dit-muted);
  font: inherit;
  cursor: pointer;
  outline: none;
  app-region: no-drag;
  -webkit-app-region: no-drag;
  transition: background-color 120ms ease, color 120ms ease;
}
[data-duet-intent-tabs-bar] .dit-tab::after {
  content: "";
  position: absolute;
  right: 0;
  top: 9px;
  bottom: 9px;
  width: 1px;
  background: var(--dit-sep);
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-tab[data-no-sep]::after {
  display: none;
}
/* A pin carries half as much color as a named tab. Hover doubles both.
   Changing the tint never changes the hit target or the selected tab. */
[data-duet-intent-tabs-bar] :is(.dit-slot, .dit-tab):not([data-active]) {
  --dit-tint: ${RESTING_TAB_TINT * 100}%;
}
@media (hover: hover) {
  [data-duet-intent-tabs-bar] :is(.dit-slot, .dit-tab):not([data-active]):hover {
    --dit-tint: ${RESTING_TAB_TINT * 200}%;
  }
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active])::before {
  content: "";
  position: absolute;
  inset: var(--dit-inset);
  border-radius: 7px;
  background: color-mix(in srgb, var(--dit-tab-color) var(--dit-tint), var(--dit-bar));
  pointer-events: none;
  transition: background-color 120ms ease;
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active]) {
  color: var(--dit-ink);
}
html:not(.dark) [data-duet-intent-tabs-bar][data-mood="ink"] .dit-tab:not([data-active]) {
  color: black;
}
[data-duet-intent-tabs-bar] .dit-tab[data-active] {
  background: linear-gradient(var(--dit-active-tint), var(--dit-active-tint)), var(--dit-active);
  color: var(--dit-ink);
  font-weight: 600;
  cursor: default;
  z-index: 1;
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active] {
  --dit-frame: var(--dit-tab-color);
  background: var(--dit-frame);
  color: var(--dit-tab-text, ${FRAME_INK});
}
/* Every pin, including Classic BB, becomes a narrow tab when selected.
   A square slot with the same inset as a regular tab keeps both gaps equal. */
[data-duet-intent-tabs-bar] .dit-slot.dit-pin {
  align-self: flex-end;
  justify-content: center;
  width: var(--dit-tab-height);
  min-width: var(--dit-tab-height);
  height: var(--dit-tab-height);
  padding: 0;
  font-weight: 500;
}
[data-duet-intent-tabs-bar] [data-pin-icon] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: calc(100% - 2 * var(--dit-inset));
  aspect-ratio: 1;
  border-radius: 7px;
}
[data-duet-intent-tabs-bar] .dit-slot:not([data-selected]) { background: transparent; }
[data-duet-intent-tabs-bar] .dit-slot:not([data-selected]) [data-pin-icon] {
  background: color-mix(in srgb, var(--dit-tab-color, var(--dit-muted)) calc(var(--dit-tint) / 2), var(--dit-bar));
  transition: background-color 120ms ease;
}
[data-duet-intent-tabs-bar][data-mood="joy"] .dit-slot:not([data-selected]) [data-pin-icon] {
  border-radius: 50%;
}
[data-duet-intent-tabs-bar] .dit-slot .dit-warning {
  position: absolute;
  top: -3px;
  right: -3px;
}
[data-duet-intent-tabs-bar][data-mood="joy"] .dit-tab[data-active] {
  border-radius: 16px 16px 0 0;
}

/* Chrome-style flared bottom corners matching top-tabs. */
[data-duet-intent-tabs-bar] .dit-tab[data-active]::before,
[data-duet-intent-tabs-bar] .dit-tab[data-active]::after {
  content: "";
  display: block;
  position: absolute;
  top: auto;
  bottom: 0;
  width: 10px;
  height: 10px;
  pointer-events: none;
  background:
    radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-active-tint) 10px),
    radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-active) 10px);
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active]::before,
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active]::after {
  background: radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-frame) 10px);
}
[data-duet-intent-tabs-bar] .dit-tab[data-active]::before {
  left: -10px;
  --dit-cx: 0;
}
[data-duet-intent-tabs-bar] .dit-tab[data-active]::after {
  right: -10px;
  left: auto;
  --dit-cx: 100%;
}
[data-duet-intent-tabs-bar] .dit-shortcut {
  position: absolute;
  white-space: nowrap;
  top: -7px;
  right: 7px;
  padding: 0 4px;
  border-radius: 4px;
  font: 600 10px/14px var(--font-sans, system-ui, sans-serif);
  background: var(--background);
  color: var(--dit-ink);
  box-shadow: 0 0 0 1px var(--dit-sep);
  opacity: 1;
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-emoji,
[data-duet-intent-tabs-bar] [data-pin-icon] {
  position: relative;
  flex: none;
  font-size: 13px;
  line-height: 1;
}
[data-duet-intent-tabs-bar] .dit-caption {
  position: relative;
  min-width: 0;
  flex: 1;
  height: 100%;
  display: flex;
  align-items: center;
}
[data-duet-intent-tabs-bar] .dit-name {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
[data-duet-intent-tabs-bar] .dit-ticket {
  /* Paint over the frame without changing BB's layout or hit targets. */
  position: absolute;
  top: 100%;
  left: 0;
  translate: 0 -6px;
  white-space: nowrap;
  font: 400 8px/9px Menlo, Consolas, "Liberation Mono", monospace;
  color: var(--dit-ink);
  background: var(--dit-bar);
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted] .dit-ticket {
  background: var(--dit-frame);
  color: var(--dit-tab-text, white);
}
[data-duet-intent-tabs-bar][data-numbers="false"] .dit-ticket { display: none; }
[data-duet-intent-tabs-bar] .dit-pin .dit-ticket {
  left: 50%;
  translate: -50% -6px;
  font-variant-numeric: tabular-nums;
}
[data-duet-intent-tabs-bar] .dit-offline {
  grid-column: 1 / -1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px 0 calc(${leftInset} + 10px);
  color: var(--dit-ink);
}
[data-duet-intent-tabs-bar] .dit-offline-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #d97706;
  flex: none;
}
[data-duet-intent-tabs-bar] .dit-offline-msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-duet-intent-tabs-bar] .dit-retry {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dit-sep);
  background: transparent;
  color: var(--dit-ink);
  font: inherit;
  cursor: pointer;
  app-region: no-drag;
  -webkit-app-region: no-drag;
}
[data-duet-intent-tabs-bar] .dit-retry:hover {
  background: var(--dit-hover);
}
`;
}
