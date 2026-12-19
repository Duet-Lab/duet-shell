// BB's built-in navigation renders New thread in the rail header or the top list.
// The label of the rail's button ends with the shortcut when the command has one.
// Don't redirect the compose route itself: handoffs and explicit environments use it too.
const NEW_THREAD_SELECTOR = [
  '[data-sidebar-navigation-item="__bb__/new-thread"] button',
  '[data-sidebar-header-slot] button[aria-label="New thread"]',
  '[data-sidebar-header-slot] button[aria-label^="New thread ("]',
].join(", ");

const SECTION_NEW_THREAD_BUTTON_SELECTOR = 'button[aria-label^="New thread in "]';

export interface ElementLike {
  disabled?: boolean;
  getAttribute(name: string): string | null;
  closest<T extends ElementLike = ElementLike>(selector: string): T | null;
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
    const button = event.target.closest<HTMLButtonElement>(NEW_THREAD_SELECTOR);
    if (button && !button.disabled) {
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
