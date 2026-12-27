export const intentTabCommandIds = Array.from(
  { length: 9 }, (_, index) => `select-intent-${index + 1}`,
);

export type IntentModifier = "Meta" | "Alt";
export type DesktopPlatform = "mac" | "windows" | "linux";

export function desktopPlatform(): DesktopPlatform | undefined {
  if (typeof window === "undefined" || !("bbDesktop" in window)) return;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData?.platform || navigator.platform || navigator.userAgent;
  if (/mac|darwin/i.test(platform)) return "mac";
  if (/win/i.test(platform)) return "windows";
  if (/linux/i.test(platform)) return "linux";
}

/** Observe the modifier without consuming the shortcuts that BB handles. */
export function watchIntentModifier(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  show: (held: IntentModifier | null) => void,
) {
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Meta") show(event.metaKey ? "Meta" : null);
    if (event.key === "Alt") {
      // Some layouts report AltGr as Ctrl+Alt.
      show(event.altKey && !event.ctrlKey && !event.getModifierState("AltGraph") ? "Alt" : null);
    }
  };
  const hide = () => show(null);
  const capture = { capture: true };
  target.addEventListener("keydown", onKey, capture);
  target.addEventListener("keyup", onKey, capture);
  target.addEventListener("blur", hide);
  return () => {
    target.removeEventListener("keydown", onKey, capture);
    target.removeEventListener("keyup", onKey, capture);
    target.removeEventListener("blur", hide);
  };
}

/**
 * New thread in the Intent Tab on screen. BB's own New thread command holds the
 * same default shortcut, so it works once the person clears that one:
 * `bb settings keyboard set thread.new disabled`.
 */
export function newThreadCommand<Navigate>(open: (navigate: Navigate) => void, isAvailable: () => boolean = () => true) {
  return {
    id: "new-thread",
    title: "New thread in this Workspace Tab",
    defaultShortcut: { key: "n", mod: true },
    isAvailable,
    run: ({ navigate }: { navigate: Navigate }) => open(navigate),
  };
}

/** Resolve the position at invocation time so reordering tabs never changes the bindings. */
export function intentTabCommands(
  tabAt: (index: number) => Pick<HTMLButtonElement, "click"> | undefined,
  platform?: DesktopPlatform,
) {
  return intentTabCommandIds.map((id, index) => ({
    id,
    title: `Select Workspace Tab ${index + 1}`,
    // Use the key next to the space bar, not BB's platform-dependent Mod.
    defaultShortcut: platform && {
      key: String(index + 1),
      meta: platform === "mac",
      alt: platform !== "mac",
    },
    isAvailable: () => tabAt(index) !== undefined,
    run: () => tabAt(index)?.click(),
  }));
}
