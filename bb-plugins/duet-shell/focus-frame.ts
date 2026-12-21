import { useLayoutEffect, type RefObject } from "react";
import { classicPaint, type Paint } from "./wardrobe";

// The light follows the tab when a neighbor changes size, the row scrolls,
// or a tab is being dragged. Never measure the whole BB document in a loop.
export function useTabLight(ref: RefObject<HTMLDivElement | null>, selection: string | null) {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || !selection) return;
    const frame = document.querySelector<HTMLElement>('[data-testid="app-layout-root"]');
    if (!frame) return;
    const update = () => {
      const active = bar.querySelector<HTMLElement>(".dit-tab[data-active]");
      if (!active) return;
      const box = active.getBoundingClientRect();
      frame.style.setProperty("--dit-light-x", `${box.left + box.width / 2}px`);
    };
    const resize = new ResizeObserver(update);
    const watch = () => {
      resize.disconnect();
      resize.observe(bar);
      bar.querySelectorAll(".dit-tab,.dit-side,.dit-row").forEach(el => resize.observe(el));
      update();
    };
    const changes = new MutationObserver(records => {
      if (records.some(record => record.type === "childList")) watch();
      else update();
    });
    changes.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-active"] });
    bar.addEventListener("scroll", update, true);
    bar.addEventListener("transitionend", update);
    watch();
    return () => {
      resize.disconnect();
      changes.disconnect();
      bar.removeEventListener("scroll", update, true);
      bar.removeEventListener("transitionend", update);
      frame.style.removeProperty("--dit-light-x");
    };
  }, [ref, selection]);
}

// Classic keeps the rail. Only the navigation column changes; the light,
// both headers and the rest of the window use the same frame as a ticket.
const withRail = `
body.bb-app-shell [data-testid="app-layout-root"] {
  --dit-rail: ${classicPaint.rail};
  --dit-rail-current: ${classicPaint.current};
}
html.dark body.bb-app-shell [data-testid="app-layout-root"] {
  --dit-rail: var(--sidebar);
  --dit-rail-current: var(--sidebar-accent);
}
body.bb-app-shell :is([data-sidebar-navigation-placement="rail"], [data-testid="nav-rail-sidebar-body"] + .col-start-1) {
  background: var(--dit-rail) !important;
  --foreground: var(--dit-on-header);
  --sidebar-foreground: var(--foreground);
  --muted-foreground: color-mix(in srgb, var(--foreground) 86%, transparent);
  --subtle-foreground: var(--muted-foreground);
  color: var(--foreground);
}
body.bb-app-shell [data-sidebar-navigation-placement="rail"] [aria-current="page"] {
  background-color: var(--dit-rail-current) !important;
  color: var(--dit-on-header);
  border-radius: 16px;
}
@media (min-width: 768px) {
  body.bb-app-shell [data-sidebar-navigation-placement="rail"] {
    border-radius: 0;
  }
  body.bb-app-shell [data-testid="nav-rail-sidebar-body"] + .col-start-1 {
    border-bottom-left-radius: 10px;
  }
  body.bb-app-shell [data-testid="app-layout-root"] [data-testid="sidebar-footer-body"] {
    border-bottom-left-radius: 0 !important;
  }
  body.bb-app-shell [data-framed] [data-collapsible="rail"] [data-sidebar="panel"]::before {
    display: none;
  }
  body.bb-app-shell [data-collapsible="rail"] :is([data-sidebar-navigation-placement="rail"], [data-testid="nav-rail-sidebar-body"] + .col-start-1) {
    width: calc(var(--bb-sidebar-control-size) + 2 * var(--bb-sidebar-rail-padding) - 6px);
  }
  body.bb-app-shell [data-collapsible="rail"] [data-sidebar-navigation-placement="rail"] {
    border-radius: 16px 16px 0 0;
  }
  body.bb-app-shell [data-collapsible="rail"] [data-testid="nav-rail-sidebar-body"] + .col-start-1 {
    border-bottom-right-radius: 10px;
  }
  body.bb-app-shell [data-framed]:has([data-collapsible="rail"]) [data-testid="app-window-title-bar"] {
    left: calc(var(--bb-sidebar-control-size) + 2 * var(--bb-sidebar-rail-padding) + 7px) !important;
  }
  /* In a browser the sidebar toggle occupies the top of the rail. */
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) [data-sidebar-navigation-placement="rail"] {
    background: linear-gradient(var(--dit-frost) var(--bb-app-chrome-row-height), var(--dit-rail) var(--bb-app-chrome-row-height)) !important;
    border-top-left-radius: 16px;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) [data-testid="nav-rail-sidebar-body"] {
    border-top-left-radius: 0 !important;
  }
}
`;

const withoutRail = `
body.bb-app-shell [data-testid="app-layout-root"]:has([data-testid="app-sidebar-trigger-overlay"]) [data-testid="app-sidebar-top-reserve-row"] {
  padding-left: 44px;
}
body.bb-app-shell [data-sidebar-navigation-placement="rail"],
body.bb-app-shell [data-testid="nav-rail-sidebar-body"] + .col-start-1 {
  display: none !important;
}
body.bb-app-shell [data-sidebar="sidebar"] > div:has(> [data-sidebar-navigation-placement="rail"]) {
  grid-template-columns: 0 minmax(0, 1fr) !important;
}
body.bb-app-shell :is([data-testid="nav-rail-sidebar-body"], [data-testid="sidebar-footer-body"]) {
  grid-column: 2;
  min-width: 0;
}
/* BB subtracts the rail from the inner list and footer with inline styles. */
body.bb-app-shell :is([data-testid="nav-rail-sidebar-body"], [data-testid="sidebar-footer-body"]) > div[style*="--bb-sidebar-control-size"] {
  width: 100% !important;
}
@media (min-width: 768px) {
  body.bb-app-shell [data-collapsible="rail"]:has([data-sidebar-navigation-placement="rail"]) {
    display: none !important;
  }
  body.bb-app-shell [data-collapsible=""]:has([data-sidebar-navigation-placement="rail"]) :is([data-sidebar="gap"], [data-sidebar="panel"]) {
    width: calc(var(--sidebar-width) - var(--bb-sidebar-control-size) - 2 * var(--bb-sidebar-rail-padding)) !important;
  }
}
`;

export function focusFrameCss(paint: Paint): string {
  return `
/* Moving the light must not invalidate the styles of every message. */
@property --dit-light-x {
  syntax: "<length-percentage>";
  inherits: false;
  initial-value: 50%;
}
body.bb-app-shell [data-testid="app-layout-root"] {
  --dit-stone: ${paint.ground};
  --dit-frost: color-mix(in srgb, ${paint.header} 58%, transparent);
  --dit-side: ${paint.sidebar};
  --dit-picked: ${paint.selected};
  --dit-on-header: #191922;
}
html.dark body.bb-app-shell [data-testid="app-layout-root"] {
  /* Keep BB's dark surfaces legible until there is a dedicated dark palette. */
  --dit-stone: var(--background);
  --dit-side: var(--sidebar);
  --dit-frost: color-mix(in srgb, var(--background) 84%, transparent);
  --dit-picked: var(--sidebar-accent);
  --dit-on-header: #f7f7f8;
}
@media (min-width: 768px) {
  body.bb-app-shell [data-testid="app-layout-root"] {
    background: var(--dit-stone) radial-gradient(ellipse 46% 330px at var(--dit-light-x, 50%) -6px,
      ${paint.tab} 12%, color-mix(in oklab, ${paint.tab} 55%, transparent) 48%, transparent 100%) 0 0 / 100% 100% no-repeat !important;
    --bb-window-frame-lip: 6px;
    --bb-frame-card-radius: 0px;
  }
  body.bb-app-shell [data-framed] [data-sidebar="sidebar"] > div:has(> [data-sidebar-navigation-placement="rail"]) {
    padding-left: 6px;
  }
  body.bb-app-shell [data-testid="app-layout-root"] :is([data-testid="nav-rail-sidebar-body"], [data-testid="sidebar-footer-body"]) {
    background: var(--dit-side) !important;
    border-color: transparent !important;
    clip-path: none !important;
    border-radius: 0 !important;
  }
  body.bb-app-shell [data-testid="app-layout-root"] [data-testid="sidebar-footer-body"] {
    border-radius: 0 0 10px 10px !important;
    overflow: clip;
  }
  html:not(.dark) body.bb-app-shell [data-testid="app-layout-root"] :is([data-testid="nav-rail-sidebar-body"], [data-testid="sidebar-footer-body"]) * {
    --sidebar: var(--dit-side);
  }
  body.bb-app-shell [data-testid="app-layout-root"] [data-sidebar-rename-row].bb-sidebar-selected-row {
    background-color: var(--dit-picked);
    border-radius: 15px;
  }
  body.bb-app-shell [data-framed] [data-sidebar="panel"]::before {
    content: "";
    position: absolute;
    z-index: -1;
    pointer-events: none;
    inset: calc(6px - var(--bb-window-title-bar-height)) 0 100% 6px;
    background: var(--dit-frost);
    border-radius: 16px 16px 0 0;
    box-shadow: inset 0 -1px #0001;
  }
  body.bb-app-shell [data-framed] [data-testid="app-window-title-bar"] {
    --bb-macos-traffic-light-reserve: 16px !important;
    left: 0 !important;
    padding-left: 16px !important;
    z-index: 15 !important;
  }
  body.bb-app-shell [data-framed] [data-testid="app-window-title-bar"] > div:first-child {
    padding-left: 0 !important;
    margin-left: 0 !important;
  }
  body.bb-app-shell [data-framed] main[data-sidebar="inset"] {
    margin-left: 6px !important;
    mask-image: none !important;
    clip-path: inset(6px 0 0 0 round 16px 16px 10px 10px);
    background: linear-gradient(var(--dit-frost) 0 var(--bb-window-title-bar-height), var(--background) var(--bb-window-title-bar-height)) !important;
  }
  /* Remove both segments of BB's old seam: the vertical rule through the
     translucent header and the outline over the edge of the white sheet. */
  body.bb-app-shell [data-framed] main[data-sidebar="inset"]::after {
    background: transparent !important;
  }
  body.bb-app-shell [data-framed] main[data-sidebar="inset"] > [data-sidebar="inset-edge"] {
    border-color: transparent !important;
  }
  body.bb-app-shell [data-framed] main[data-sidebar="inset"]::before {
    border-radius: 0 0 10px 10px !important;
  }
  body.bb-app-shell [data-framed] main[data-sidebar="inset"] header:has([data-testid="app-page-header-content-row"]) {
    border-bottom: 0 !important;
    background-image: none !important;
    box-shadow: none !important;
  }
  body.bb-app-shell [data-framed] :is([data-testid="app-window-title-bar"], [data-testid="app-page-header-content-row"], [data-testid="thread-secondary-panel-top-chrome"]) {
    translate: 0 2px;
  }

  /* Browser BB lays its controls inside each pane rather than on the frame. */
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) {
    /* The 6px gap is outside the header here, inside its 44px on desktop. */
    --bb-app-chrome-row-height: 38px;
    padding: 6px 6px 6px 0;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) main[data-sidebar="inset"] {
    background: linear-gradient(transparent var(--bb-app-chrome-row-height), var(--background) var(--bb-app-chrome-row-height));
    border-radius: 16px 16px 10px 10px;
    margin-left: 6px;
    overflow: clip;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) [data-sidebar="panel"] {
    inset-block: 6px !important;
    height: auto !important;
    padding-left: 6px;
    border-right: 0;
    background: transparent;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) [data-sidebar="sidebar"] {
    background: transparent;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) aside:has([data-testid="thread-secondary-panel-top-chrome"]) {
    background: linear-gradient(transparent var(--bb-app-chrome-row-height), var(--sidebar) var(--bb-app-chrome-row-height));
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) div:has(> [data-testid="thread-secondary-panel-top-chrome"]) {
    background: transparent;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) [data-testid="nav-rail-sidebar-body"] {
    border-radius: 16px 16px 0 0 !important;
    overflow: clip;
    background: linear-gradient(transparent var(--bb-app-chrome-row-height), var(--dit-side) var(--bb-app-chrome-row-height)) !important;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) :is([data-testid="app-sidebar-top-reserve-row"], header:has([data-testid="app-page-header-content-row"]), [data-testid="thread-secondary-panel-top-chrome"]) {
    background: var(--dit-frost) !important;
    border-bottom: 0;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]):has([data-collapsible="rail"]) [data-testid="app-page-header-content-row"] {
    padding-left: 32px;
  }
  body.bb-app-shell [data-testid="app-layout-root"]:not([data-framed]) [data-testid="app-sidebar-trigger-overlay"] {
    translate: 6px 6px;
  }

  body.bb-app-shell [data-testid="app-layout-root"] :is([data-testid="app-window-title-bar"], [data-testid="app-page-header-content-row"], [data-testid="thread-secondary-panel-top-chrome"], [data-testid="app-sidebar-trigger-overlay"], [data-testid="app-sidebar-top-reserve-row"]) {
    --foreground: var(--dit-on-header) !important;
    --sidebar-foreground: var(--foreground);
    --muted-foreground: color-mix(in srgb, var(--dit-on-header) 88%, transparent) !important;
    --subtle-foreground: var(--muted-foreground);
    --state-hover: color-mix(in srgb, var(--dit-on-header) 8%, transparent);
    --state-active: color-mix(in srgb, var(--dit-on-header) 15%, transparent);
    color: var(--foreground);
  }
}
${"rail" in paint ? withRail : withoutRail}
`;
}
