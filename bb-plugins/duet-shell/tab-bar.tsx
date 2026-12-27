import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { TabMenu, TabMenuItem } from "./tab-menu";
import { classicPaint, paintFor, type Mood, type Paint } from "./wardrobe";
import type { IntentTab } from "./tabs";
import {
  activeTabs, CLASSIC, dropIndex, makeRoom, neighborAfter, pausedAgo, pinnedTabs, visiblePins,
  type Box, type Selection,
} from "./window-tabs";

const DRAG_THRESHOLD_PX = 4;
export const CLASSIC_NAME = "Classic BB";

export interface BarActions {
  select(id: Selection): void;
  /** A double click or Enter on the selected tab. */
  newThread(tab: IntentTab): void;
  /** Off the bar, into the Basket. A New intent tab is gone. */
  putAway(tab: IntentTab): void;
  pin(tab: IntentTab): void;
  unpin(tab: IntentTab): void;
  move(tab: IntentTab, before: string | null): void;
  bringBack(tab: IntentTab): void;
}

const problem = (tab: IntentTab) => tab.errors.length
  ? <span className="dit-warning" role="img" aria-label={`Problem: ${tab.errors[0]}`}>⚠</span> : null;

/** Two solid bars. BB's own Pause icon is two empty outlines. */
const PauseBars = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <rect x="5.1" y="4" width="1.9" height="8" rx="0.95" />
    <rect x="9" y="4" width="1.9" height="8" rx="0.95" />
  </svg>
);

const Cross = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M5 5l6 6M11 5l-6 6" />
  </svg>
);

function tabColor(paint: Paint): CSSProperties {
  return { "--dit-tab-color": paint.tab, "--dit-tab-text": paint.text } as CSSProperties;
}

const hint = (tab: IntentTab, ...more: string[]) => [tab.isNew || tab.name === tab.id ? tab.name : `${tab.id} ${tab.name}`, ...tab.errors, ...more].join("\n");

/** A menu of one action on a tab, opened with the right mouse button or the context menu key. */
function useTabMenu(label: string, run: (tab: IntentTab) => void) {
  const [open, setOpen] = useState<{ tab: IntentTab; anchor: HTMLElement; opener: HTMLElement } | null>(null);
  return {
    onContextMenu: (tab: IntentTab) => (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      setOpen({ tab, anchor: event.currentTarget, opener: event.currentTarget.querySelector<HTMLElement>(".dit-label") ?? event.currentTarget });
    },
    menu: open && (
      <TabMenu anchor={open.anchor} opener={open.opener} label={open.tab.name} close={() => setOpen(null)}>
        <TabMenuItem onSelect={() => { setOpen(null); run(open.tab); }}>{label}</TabMenuItem>
      </TabMenu>
    ),
  };
}

export function Pins({ tabs, selected, third, actions, mood }: {
  mood: Mood;
  tabs: readonly IntentTab[];
  selected: Selection;
  /** What has the third place. */
  third: Selection | null;
  actions: BarActions;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { onContextMenu, menu } = useTabMenu("Unpin", actions.unpin);
  const choose = (id: Selection) => { setOpen(false); actions.select(id); };
  // Only the highlight changes shape. The icon and its hit target stay fixed.
  const pin = (id: string, emoji: ReactNode, title: string, paint: Paint, extra: object = {}) => {
    const on = id === selected;
    return (
      <button key={id} type="button" className={on ? "dit-pin dit-slot dit-tab" : "dit-pin dit-slot"} title={title} aria-label={title}
        style={tabColor(paint)} data-classic={id === CLASSIC ? "" : undefined}
        aria-pressed={on} data-selected={on ? "" : undefined} data-active={on ? "" : undefined} data-tinted={on ? "" : undefined} {...extra}>
        <span data-pin-icon="">{emoji}</span>
        {on && id !== CLASSIC ? <span className="dit-ticket">{id}</span> : null}
      </button>
    );
  };
  return (
    <div className="dit-side" role="group" aria-label="Pinned tabs">
      <button ref={button} type="button" className="dit-pin" aria-label="All pinned tabs" aria-haspopup="menu"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="ChevronDown" className="size-4" aria-hidden="true" />
      </button>
      {visiblePins(tabs, third).map((tab) => pin(tab.id, <>{tab.emoji}{problem(tab)}</>, hint(tab), paintFor(tab.color, mood), {
        onClick: () => actions.select(tab.id), onContextMenu: onContextMenu(tab),
        onDoubleClick: () => { if (tab.id === selected) actions.newThread(tab); },
      }))}
      {third === CLASSIC && pin(CLASSIC, <Icon name="Home" className="size-4" aria-hidden="true" />, CLASSIC_NAME, classicPaint, {
        onClick: () => actions.select(CLASSIC),
      })}
      {menu}
      {open && button.current && (
        <TabMenu anchor={button.current} label="Pinned tabs" close={() => setOpen(false)}>
          {pinnedTabs(tabs).map((tab) => (
            <TabMenuItem key={tab.id} current={tab.id === selected} title={hint(tab)} onSelect={() => choose(tab.id)}>
              <span className="dit-emoji" aria-hidden="true">{tab.emoji}</span>
              <span className="dit-name">{tab.name}</span>{problem(tab)}
            </TabMenuItem>
          ))}
          <TabMenuItem current={selected === CLASSIC} title="Threads and sections made outside Duet tabs" onSelect={() => choose(CLASSIC)}>
            <Icon name="Home" className="size-4" aria-hidden="true" /><span className="dit-name">{CLASSIC_NAME}</span>
          </TabMenuItem>
        </TabMenu>
      )}
    </div>
  );
}

interface Drag { id: string; from: number; to: number; shift: number; boxes: Box[] }

export function ActiveRow({ tabs, selected, actions, badge, mood }: {
  mood: Mood;
  tabs: readonly IntentTab[];
  selected: Selection;
  actions: BarActions;
  /** The shortcut hint of a position. */
  badge: (index: number) => ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const active = activeTabs(tabs);
  const { onContextMenu, menu } = useTabMenu("Pin", actions.pin);
  const [drag, setDrag] = useState<Drag | null>(null);
  const pressed = useRef<{ id: string; x: number; scroll: number } | null>(null);
  const suppressClick = useRef(false);
  const ids = active.map(({ id }) => id);

  // The tab that is dragged can leave the row: paused in another window, for one.
  useEffect(() => {
    if (drag && ids[drag.from] !== drag.id) { pressed.current = null; setDrag(null); }
  }, [drag, ids]);
  useEffect(() => {
    row.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  const onPointerDown = (tab: IntentTab) => (event: PointerEvent<HTMLElement>) => {
    suppressClick.current = false;
    // A finger scrolls the row instead.
    if (event.button !== 0 || event.pointerType === "touch") return;
    pressed.current = { id: tab.id, x: event.clientX, scroll: row.current?.scrollLeft ?? 0 };
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = pressed.current;
    if (!start || !row.current) return;
    if (!drag && !(event.buttons & 1)) {
      // The button was released outside the tab, before it was dragged.
      pressed.current = null;
      return;
    }
    const shift = event.clientX - start.x + row.current.scrollLeft - start.scroll;
    if (!drag) {
      if (Math.abs(shift) < DRAG_THRESHOLD_PX) return;
      const boxes = Array.from(row.current.querySelectorAll<HTMLElement>(".dit-tab")).map(({ offsetLeft, offsetWidth }) =>
        ({ left: offsetLeft, width: offsetWidth }));
      const from = ids.indexOf(start.id);
      if (from < 0 || boxes.length !== ids.length) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ id: start.id, from, to: dropIndex(boxes, from, shift), shift, boxes });
      return;
    }
    const last = drag.boxes.at(-1)!;
    const box = drag.boxes[drag.from];
    const kept = Math.max(drag.boxes[0].left - box.left, Math.min(shift, last.left + last.width - box.width - box.left));
    setDrag({ ...drag, shift: kept, to: dropIndex(drag.boxes, drag.from, kept) });
  };
  const finish = (drop: boolean) => {
    pressed.current = null;
    if (!drag) return;
    setDrag(null);
    suppressClick.current = true;
    if (drop && drag.to !== drag.from) actions.move(active[drag.from], neighborAfter(ids, drag.from, drag.to));
  };

  return (
    <div ref={row} className="dit-row" role="tablist" aria-label="Focus tabs" data-duet-active-row=""
      data-dragging={drag ? "" : undefined} onKeyDown={(event) => { if (event.key === "Escape" && drag) finish(false); }}>
      {active.map((tab, index) => {
        const isActive = tab.id === selected;
        const style: CSSProperties = {
          ...tabColor(paintFor(tab.color, mood)),
          transform: drag ? `translateX(${index === drag.from ? drag.shift : makeRoom(drag.boxes, drag.from, drag.to, index)}px)` : undefined,
        };
        const [away, awayHint, awayIcon] = tab.isNew ? ["Close", "Close", <Cross />]
          : tab.archived ? ["Archive", "Archive: the ticket is closed, put its tab away", <Icon name="Archive" className="dit-archive" aria-hidden="true" />]
            : ["Pause", "Pause: put the tab in the Basket", <PauseBars />];
        return (
          <div key={tab.id} role="presentation" className="dit-tab" style={style} title={hint(tab, ...(isActive && !tab.isNew ? ["Double-click for a new thread"] : []))}
            data-active={isActive ? "" : undefined} data-tinted=""
            data-dragged={drag?.id === tab.id ? "" : undefined} data-closed={tab.sectionId === null && !tab.isNew ? "" : undefined}
            data-no-sep={isActive || active[index + 1]?.id === selected || index === active.length - 1 ? "" : undefined}
            onPointerDown={onPointerDown(tab)} onPointerMove={onPointerMove}
            onPointerUp={() => finish(true)} onPointerCancel={() => finish(false)} onContextMenu={tab.isNew ? undefined : onContextMenu(tab)}>
            <button type="button" role="tab" className="dit-label" aria-selected={isActive} data-intent-id={tab.id}
              data-active={isActive ? "" : undefined}
              onKeyDown={(event) => {
                if (event.key === "Enter" && isActive) { event.preventDefault(); actions.newThread(tab); }
              }}
              onClick={() => { if (!suppressClick.current) actions.select(tab.id); }}
              onDoubleClick={() => { if (isActive) actions.newThread(tab); }}>
              <span className="dit-emoji" aria-hidden="true">{tab.emoji}</span>
              <span className="dit-caption">
                <span className="dit-name">{tab.name}</span>
                {isActive && !tab.isNew ? <span className="dit-ticket">{tab.id}</span> : null}
              </span>
              {problem(tab)}
              {badge(index)}
            </button>
            <button type="button" className="dit-away" aria-label={`${away} ${tab.name}`}
              title={awayHint}
              onPointerDown={(event) => event.stopPropagation()} onClick={() => actions.putAway(tab)}>
              {awayIcon}
            </button>
          </div>
        );
      })}
      {menu}
    </div>
  );
}

export const PlusButton = ({ add }: { add: () => void }) => (
  <button type="button" className="dit-plus" aria-label="New workspace" title="New workspace" onClick={add}>
    <Icon name="Plus" aria-hidden="true" />
  </button>
);

const BasketIcon = () => (
  <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 7h13l-1.4 7.2a1.5 1.5 0 0 1-1.5 1.3H5.4a1.5 1.5 0 0 1-1.5-1.3L2.5 7z" />
    <path d="M6 7l3-4.5L12 7" />
  </svg>
);

/** The containing group also holds the Wardrobe. */
export function Basket({ tabs, actions, notice }: { tabs: readonly IntentTab[]; actions: BarActions; notice?: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [archive, setArchive] = useState(false);
  const away = tabs.filter(({ place }) => place === "basket");
  const paused = away.filter(({ archived }) => !archived);
  const closed = away.filter(({ archived }) => archived);
  const now = Date.now();
  const line = (tab: IntentTab) => (
    <TabMenuItem key={tab.id} title={hint(tab)} onSelect={() => { setOpen(false); actions.bringBack(tab); }}>
      <span className="dit-emoji" aria-hidden="true">{tab.emoji}</span>
      <span className="dit-name">{tab.name}</span>{problem(tab)}
      <span className="dit-ago">{pausedAgo(tab.paused, now)}</span>
      <Icon name="Play" className="size-3.5" aria-label="Bring back" />
    </TabMenuItem>
  );
  return (
    <>
      {notice}
      <button ref={button} type="button" className="dit-basket" aria-haspopup="menu" aria-expanded={open}
        aria-label={`Basket, ${paused.length} paused`} onClick={() => { setArchive(false); setOpen(!open); }}>
        <BasketIcon />
        <span className="dit-basket-name">Basket</span>
        <span className="dit-count" data-empty={paused.length ? undefined : ""}>{paused.length}</span>
      </button>
      {open && button.current && (
        <TabMenu key={String(archive)} anchor={button.current} align="end" label={archive ? "Archive" : "Basket"} close={() => setOpen(false)}>
          <div className="dit-menu-list">
            {(archive ? closed : paused).map(line)}
            {(archive ? closed : paused).length === 0 && (
              <p className="dit-empty">{archive ? "No tabs of closed tickets." : "Nothing is paused."}</p>)}
          </div>
          <div className="dit-menu-foot">
            <TabMenuItem onSelect={() => setArchive(!archive)}>
              {archive ? "Back to the Basket" : `Archive (${closed.length})`}
            </TabMenuItem>
          </div>
        </TabMenu>
      )}
    </>
  );
}
