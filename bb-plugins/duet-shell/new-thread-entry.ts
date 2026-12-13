// BB's built-in navigation renders New thread in the rail header or the top list.
// Don't redirect the compose route itself: handoffs and explicit environments use it too.
const NEW_THREAD_SELECTOR = [
  '[data-sidebar-navigation-item="__bb__/new-thread"] button',
  '[data-sidebar-header-slot] button[aria-label^="New thread ("]',
].join(", ");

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

export function isNewThreadKey(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">,
  shortcut: string | null,
) {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  return (shortcut === "Meta+N" && event.metaKey && !event.ctrlKey) ||
    (shortcut === "Control+N" && event.ctrlKey && !event.metaKey);
}

export function bindNewThread(
  open: () => void,
  matchesKey: (event: KeyboardEvent, key: string) => boolean,
) {
  const activate = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    open();
  };
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>(NEW_THREAD_SELECTOR);
    if (button && !button.disabled) activate(event);
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || !(event.metaKey || event.ctrlKey) ||
        !matchesKey(event, "n")) return;
    const button = document.querySelector<HTMLButtonElement>(NEW_THREAD_SELECTOR);
    if (!button || button.disabled || !isNewThreadKey(event, button.getAttribute("aria-keyshortcuts"))) return;
    if (document.querySelector('[aria-modal="true"]:not([inert]), [role="dialog"][data-state="open"]')) return;
    activate(event);
  };
  window.addEventListener("click", click, true);
  window.addEventListener("keydown", keydown, true);
  return () => {
    window.removeEventListener("click", click, true);
    window.removeEventListener("keydown", keydown, true);
  };
}
