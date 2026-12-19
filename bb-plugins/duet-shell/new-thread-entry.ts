// BB's built-in navigation renders New thread in the rail header or the top list.
// Don't redirect the compose route itself: handoffs and explicit environments use it too.
const TOP_LIST_ITEM_SELECTOR = '[data-sidebar-navigation-item="__bb__/new-thread"]';
const RAIL_HEADER_SELECTOR = "[data-sidebar-header-slot]";

const SECTION_NEW_THREAD_BUTTON_SELECTOR = 'button[aria-label^="New thread in "]';

export interface ElementLike {
  disabled?: boolean;
  textContent?: string | null;
  getAttribute(name: string): string | null;
  closest<T extends ElementLike = ElementLike>(selector: string): T | null;
}

/**
 * BB's main New thread button, if the click landed on it. The rail's button has
 * an `aria-label` only while BB's own command has a shortcut, and the label ends
 * with that shortcut; without one, the text is all there is to go by. The top
 * list keeps an options menu next to its button, which stays with BB.
 */
export function mainNewThreadButton(target: ElementLike): ElementLike | null {
  const button = target.closest("button");
  if (!button || button.disabled || button.getAttribute("aria-haspopup")) return null;
  if (button.closest(TOP_LIST_ITEM_SELECTOR)) return button;
  if (!button.closest(RAIL_HEADER_SELECTOR)) return null;
  const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
  return /^New thread(?: \(|$)/.test(label.trim()) ? button : null;
}

export function sectionIdForNewThreadButton(target: ElementLike): string | null {
  const button = target.closest(SECTION_NEW_THREAD_BUTTON_SELECTOR);
  if (!button || button.disabled) return null;
  const section = button.closest("[data-sidebar-section-id]");
  const sectionId = section?.getAttribute("data-sidebar-section-id")?.trim();
  return sectionId || null;
}

// Opening an already mounted draft should focus it, not reset its pickers or push history.
let mounted: { intentId: string; focus: () => void } | undefined;

export function registerIntentDraft(intentId: string, focus: () => void) {
  const draft = { intentId, focus };
  mounted = draft;
  return () => {
    if (mounted === draft) mounted = undefined;
  };
}

export function focusIntentDraft(intentId: string) {
  if (mounted?.intentId !== intentId) return false;
  mounted.focus();
  return true;
}

export function bindNewThread(
  openActive: (() => void) | null,
  openSection?: (sectionId: string) => boolean,
) {
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    const sectionId = sectionIdForNewThreadButton(event.target);
    if (sectionId && openSection?.(sectionId)) {
      stop(event);
      return;
    }
    if (!openActive) return;
    if (mainNewThreadButton(event.target)) {
      stop(event);
      openActive();
    }
  };
  const capture = { capture: true };
  window.addEventListener("click", click, capture);
  return () => {
    window.removeEventListener("click", click, capture);
  };
}
