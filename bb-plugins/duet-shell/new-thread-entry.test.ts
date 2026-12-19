import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { openNewThread } from "./intent-pages.ts";
import {
  registerIntentDraft,
  sectionIdForNewThreadButton,
  type ElementLike,
} from "./new-thread-entry.ts";

test("opening the same intent focuses its draft without reopening it", () => {
  const events: string[] = [];
  const navigate = {
    toPluginPanel(path: string) { events.push(path); },
    toCompose() { events.push("native"); },
  };
  const sun = { id: "Sun", ticket: "LABX01", sectionId: "s" };
  openNewThread(navigate, sun);
  const unmount = registerIntentDraft(sun.id, () => events.push("focus Sun"));
  try {
    openNewThread(navigate, sun);
    openNewThread(navigate, { id: "Moon", ticket: "LABX02", sectionId: "m" });
    openNewThread(navigate, { id: "Legacy", sectionId: "l" });
  } finally {
    unmount();
  }
  openNewThread(navigate, sun);
  deepStrictEqual(events, ["new-thread", "focus Sun", "new-thread", "native", "new-thread"]);
});

test("section + buttons resolve their sidebar section ID while ignoring disabled or non-section controls", () => {
  function fakeTarget(opts: {
    hasButton: boolean;
    disabled?: boolean;
    sectionId?: string | null;
  }): ElementLike {
    const section: ElementLike = {
      getAttribute: (name) => (name === "data-sidebar-section-id" ? (opts.sectionId ?? null) : null),
      closest: () => null,
    };
    const button: ElementLike = {
      disabled: opts.disabled,
      getAttribute: () => null,
      closest: <T extends ElementLike>(selector: string) =>
        (selector === "[data-sidebar-section-id]" && opts.sectionId !== undefined
          ? section
          : null) as T | null,
    };
    return {
      getAttribute: () => null,
      closest: <T extends ElementLike>(selector: string) =>
        (selector === 'button[aria-label^="New thread in "]' && opts.hasButton
          ? button
          : null) as T | null,
    };
  }

  equal(sectionIdForNewThreadButton(fakeTarget({ hasButton: true, sectionId: "sec_alpha" })), "sec_alpha");
  equal(sectionIdForNewThreadButton(fakeTarget({ hasButton: true, disabled: true, sectionId: "sec_alpha" })), null);
  equal(sectionIdForNewThreadButton(fakeTarget({ hasButton: true })), null);
  equal(sectionIdForNewThreadButton(fakeTarget({ hasButton: false, sectionId: "sec_alpha" })), null);
});
