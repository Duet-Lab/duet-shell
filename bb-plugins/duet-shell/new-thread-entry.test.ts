import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { openNewThread } from "./intent-pages.ts";
import {
  mainNewThreadButton,
  registerIntentDraft,
  sectionIdForNewThreadButton,
  type ElementLike,
} from "./new-thread-entry.ts";

test("opening the same intent focuses its draft without reopening it", () => {
  const events: string[] = [];
  const navigate = {
    toPluginPanel(path: string) { events.push(path); },
  };
  openNewThread(navigate, { id: "LABX01" });
  const unmount = registerIntentDraft("LABX01", () => events.push("focus LABX01"));
  try {
    openNewThread(navigate, { id: "LABX01" });
    openNewThread(navigate, { id: "LABX02" });
  } finally {
    unmount();
  }
  openNewThread(navigate, { id: "LABX01" });
  deepStrictEqual(events, ["new-thread", "focus LABX01", "new-thread", "new-thread"]);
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

type Attributes = Record<string, string>;

/** A click target inside nested elements, outermost first, as BB 0.52.0 renders them. */
function nested(text: string, ...path: [tag: string, attributes?: Attributes][]): ElementLike {
  let parent: ElementLike | null = null;
  for (const [tag, attributes = {}] of path) {
    const outer: ElementLike | null = parent;
    const element: ElementLike = {
      textContent: text,
      getAttribute: (name) => attributes[name] ?? null,
      closest: <T extends ElementLike>(selector: string) => {
        const [, name, value] = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(selector) ?? [];
        const matches = name
          ? name in attributes && (value === undefined || attributes[name] === value)
          : tag === selector;
        return (matches ? element : outer?.closest(selector) ?? null) as T | null;
      },
    };
    parent = element;
  }
  return parent!;
}

const railHeader: [string, Attributes][] = [
  ["div", { "data-testid": "app-sidebar-top-reserve-row" }],
  ["div", { "data-testid": "sidebar-header-slot", "data-sidebar-header-slot": "" }],
  ["div", { "data-bb-plugin-root": "", "data-bb-plugin": "navigation" }],
];
const topListItem: [string, Attributes][] = [
  ["nav", { "data-sidebar-navigation-placement": "list" }],
  ["div", { "data-sidebar-navigation-item": "__bb__/new-thread", "data-state": "closed" }],
];
const withShortcut = { "aria-keyshortcuts": "Meta+N", "aria-label": "New thread (\u2318 N)" };

test("BB's main New thread button is found with and without a shortcut, in the rail and the top list", () => {
  for (const place of [railHeader, topListItem]) {
    for (const attributes of [withShortcut, {}]) {
      const target = nested("New thread", ...place, ["button", { type: "button", ...attributes }], ["span"]);
      equal(mainNewThreadButton(target), target.closest("button"));
    }
  }
});

test("buttons next to New thread stay with BB", () => {
  const menu = { "aria-label": "New thread options", "aria-haspopup": "menu" };
  equal(mainNewThreadButton(nested("", ...topListItem, ["button", menu])), null);
  equal(mainNewThreadButton(nested("", ...railHeader, ["button", { "aria-label": "Go back" }])), null);
  equal(mainNewThreadButton(nested("New thread", ["main"], ["button"])), null);
});
