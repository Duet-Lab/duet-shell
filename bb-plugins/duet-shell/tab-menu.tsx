import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const GAP = 6;
const MARGIN = 8;

/**
 * A menu under its button or at the pointer. It takes the focus, moves through
 * its items with the arrow keys, and gives the focus back when it closes. The web
 * viewer hides BB's browser while a menu is in the document: a website is drawn
 * over the window and would cover it.
 */
export function TabMenu({ anchor, opener = anchor, label, align = "start", dialog = false, close, children }: {
  /** What the menu hangs under. */
  anchor: HTMLElement;
  /** What gets the focus back; the anchor itself may not be focusable. */
  opener?: HTMLElement;
  label: string;
  align?: "start" | "end";
  /** A settings popover has its own focusable controls rather than menu items. */
  dialog?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const closing = useRef(close);
  closing.current = close;

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const put = () => {
      const box = anchor.getBoundingClientRect();
      const width = menu.offsetWidth;
      const left = align === "end" ? box.right - width : box.left;
      setPlace({ left: Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN)), top: box.bottom + GAP });
    };
    put();
    window.addEventListener("resize", put);
    return () => window.removeEventListener("resize", put);
  }, [anchor, align]);

  // A hidden element can't take the focus, so this waits until the menu has its place.
  const isPlaced = place !== null;
  useEffect(() => {
    if (!isPlaced) return;
    const first = dialog ? 'button:not([disabled]):not([tabindex="-1"])' : "[data-duet-menu-item]";
    (ref.current?.querySelector<HTMLElement>(first) ?? ref.current)?.focus();
  }, [isPlaced, dialog]);

  useEffect(() => {
    const menu = ref.current;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu?.contains(event.target) && !anchor.contains(event.target)) closing.current();
    };
    const leave = () => closing.current();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", leave);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", leave);
      // Not when the person already put the focus somewhere else.
      if (!document.activeElement || document.activeElement === document.body) opener.focus();
    };
  }, [anchor, opener]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (dialog && event.key !== "Escape") {
      if (event.key !== "Tab") return;
      const items = ref.current?.querySelectorAll('button:not([disabled]):not([tabindex="-1"])');
      if (items?.length && event.target !== items[event.shiftKey ? 0 : items.length - 1]) return;
    }
    if (event.key === "Escape" || event.key === "Tab") {
      // Escape would also send BB back from the navigator.
      event.preventDefault();
      event.stopPropagation();
      opener.focus();
      close();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-duet-menu-item]") ?? []);
    if (!items.length || (!step && event.key !== "Home" && event.key !== "End")) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      (at + step! + items.length) % items.length;
    items[next].focus();
  };

  return createPortal(
    <div ref={ref} role={dialog ? "dialog" : "menu"} aria-label={label} tabIndex={-1} data-duet-menu="" onKeyDown={onKeyDown}
      style={place ?? { left: 0, top: 0, visibility: "hidden" }}>
      {children}
    </div>,
    document.body,
  );
}

export function TabMenuItem({ children, onSelect, current, title }: {
  children: ReactNode;
  onSelect: () => void;
  current?: boolean;
  title?: string;
}) {
  return (
    <button type="button" role="menuitem" data-duet-menu-item="" tabIndex={-1} title={title}
      aria-current={current || undefined} onClick={onSelect}>
      {children}
    </button>
  );
}
