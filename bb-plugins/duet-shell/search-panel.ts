import {
  closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, search, searchKeymap, SearchQuery, setSearchQuery,
} from "@codemirror/search";
import { type Extension, Facet } from "@codemirror/state";
import { type EditorView, keymap, type Panel, runScopeHandlers, type ViewUpdate } from "@codemirror/view";

/** Only a part of the file is on screen, and the search has to say so. */
export const partOnly = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

/** The lines of a paragraph are shown joined, so words that stand side by side may be on two lines of the file. */
export const joinsLines = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

const COUNT_UP_TO = 5_000;

/** What the panel shows. The editor may search for something wider. */
interface Wanted {
  search: string;
  replace: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}
const wantedOf = new WeakMap<SearchQuery, Wanted>();

/**
 * The query for what the person typed. Where lines are shown `joined`, a space also finds the one
 * line break that is drawn as a space, and never an empty line or a tab. Everywhere else the text
 * means itself: replacing must not eat line breaks nobody has seen.
 */
export function toQuery(wanted: Wanted, joined: boolean): SearchQuery {
  const { search: text, replace, caseSensitive, wholeWord, regexp } = wanted;
  const wide = joined && !regexp && /\S +\S/.test(text);
  const query = new SearchQuery({
    search: wide ? text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, "(?:$&|[ \\t]*\\n[ \\t>]*)") : text,
    replace: wide ? replace.replace(/\$/g, "$$$$") : replace,
    caseSensitive, wholeWord, regexp: regexp || wide,
    // Without it `\n` in a plain search would mean a line break.
    literal: !regexp,
  });
  wantedOf.set(query, wanted);
  return query;
}

function button(label: string, title: string, run: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.title = title;
  element.setAttribute("aria-label", title);
  element.addEventListener("click", run);
  return element;
}

function createPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = "cm-duet-search";
  const field = (placeholder: string, main = false) => {
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = placeholder;
    input.setAttribute("aria-label", placeholder);
    if (main) input.setAttribute("main-field", "true");
    return input;
  };
  const find = field("Find", true);
  const replace = field("Replace with");
  const count = document.createElement("span");
  count.className = "cm-duet-count";
  count.setAttribute("role", "status");
  let query = getSearchQuery(view.state);
  let wanted: Wanted = wantedOf.get(query) ?? { search: query.search, replace: query.replace, caseSensitive: query.caseSensitive, wholeWord: query.wholeWord, regexp: false };

  const toggle = (label: string, title: string, key: "caseSensitive" | "wholeWord" | "regexp") => {
    const element = button(label, title, () => {
      element.setAttribute("aria-pressed", String(element.getAttribute("aria-pressed") !== "true"));
      commit();
    });
    element.setAttribute("aria-pressed", String(wanted[key]));
    return element;
  };
  const matchCase = toggle("Aa", "Match case", "caseSensitive");
  const word = toggle("W", "Whole words", "wholeWord");
  const regexp = toggle(".*", "Regular expression", "regexp");
  const pressed = (element: HTMLElement) => element.getAttribute("aria-pressed") === "true";

  const commit = () => {
    wanted = { search: find.value, replace: replace.value, caseSensitive: pressed(matchCase), wholeWord: pressed(word), regexp: pressed(regexp) };
    const next = toQuery(wanted, view.state.facet(joinsLines));
    if (next.eq(query)) return;
    query = next;
    view.dispatch({ effects: setSearchQuery.of(next) });
  };
  const showCount = () => {
    if (!query.search) {
      count.textContent = view.state.facet(partOnly) ? "Searches the shown part only" : "";
      return;
    }
    if (!query.valid) {
      count.textContent = "Not a valid expression";
      return;
    }
    const { from, to } = view.state.selection.main;
    const cursor = query.getCursor(view.state);
    let total = 0;
    let current = 0;
    for (let item = cursor.next(); !item.done && total < COUNT_UP_TO; item = cursor.next()) {
      total++;
      if (item.value.from === from && item.value.to === to) current = total;
    }
    const all = total >= COUNT_UP_TO ? `${COUNT_UP_TO}+` : String(total);
    const part = view.state.facet(partOnly) ? " in the shown part" : "";
    count.textContent = total === 0 ? `Not found${part}` : current ? `${current} of ${all}${part}` : `${all} found${part}`;
  };
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const countSoon = () => {
    if (waiting) clearTimeout(waiting);
    waiting = setTimeout(showCount, 80);
  };

  find.addEventListener("input", commit);
  replace.addEventListener("input", commit);
  const second = document.createElement("div");
  second.append(replace, button("Replace", "Replace this one", () => replaceNext(view)), button("All", "Replace all", () => replaceAll(view)));
  const first = document.createElement("div");
  first.append(find, matchCase, word, regexp, button("↑", "Previous", () => findPrevious(view)), button("↓", "Next", () => findNext(view)), count,
    button("×", "Close", () => closeSearchPanel(view)));
  dom.append(first, second);
  dom.addEventListener("keydown", (event) => {
    if (runScopeHandlers(view, event, "search-panel")) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === "Enter" && event.target === find) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === "Enter" && event.target === replace) {
      event.preventDefault();
      replaceNext(view);
    }
  });
  const fill = () => {
    find.value = wanted.search;
    replace.value = wanted.replace;
    matchCase.setAttribute("aria-pressed", String(wanted.caseSensitive));
    word.setAttribute("aria-pressed", String(wanted.wholeWord));
    regexp.setAttribute("aria-pressed", String(wanted.regexp));
    second.hidden = view.state.readOnly;
  };
  fill();
  return {
    dom,
    top: true,
    mount() {
      find.select();
      commit();
      showCount();
    },
    update(update: ViewUpdate) {
      for (const transaction of update.transactions) for (const effect of transaction.effects) {
        if (effect.is(setSearchQuery) && effect.value !== query) {
          query = effect.value;
          // The editor itself fills in the selected words when the search opens.
          wanted = wantedOf.get(query) ?? { ...wanted, search: query.search };
          fill();
          if (!wantedOf.has(query)) queueMicrotask(commit);
        }
      }
      if (update.state.facet(joinsLines) !== update.startState.facet(joinsLines)) queueMicrotask(commit);
      if (update.docChanged || update.selectionSet || update.transactions.some((one) => one.effects.some((effect) => effect.is(setSearchQuery)))) countSoon();
      if (update.state.readOnly !== update.startState.readOnly) second.hidden = update.state.readOnly;
    },
    destroy() {
      if (waiting) clearTimeout(waiting);
    },
  };
}

export const searchPanel: Extension = [search({ createPanel, top: true }), keymap.of(searchKeymap)];
export { openSearchPanel };
