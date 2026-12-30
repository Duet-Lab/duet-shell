import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, Facet, type Line, type Range, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { parseAlphaLink } from "./alpha-links.ts";
import { parseMarkdownDocument } from "./frontmatter.ts";
import { joinsLines } from "./search-panel.ts";

// Markdown that is read formatted and edited in the same place. The text of the document stays the
// text of the file: formatting only hides marks and dresses what is between them. Marks show where
// the cursor is. What this doesn't know how to format stays on screen as it is written.

/** A block drawn by React: BB's own renderer for tables and HTML, and the card of the frontmatter. */
export interface Block {
  kind: "markdown" | "frontmatter";
  source: string;
}

/** What the preview needs of the page around it. */
export interface PreviewHost {
  /** Draw a block inside an element, and take it away. */
  mount(element: HTMLElement, block: Block): void;
  unmount(element: HTMLElement): void;
  openLink(href: string): void;
  openAddress(address: string): void;
  imageUrl(source: string): string;
  /** Whether Duet knows where an alpha path leads. Asking about new ones ends in `addressesKnown`. */
  isKnownAddress(address: string): boolean;
  askAddresses(addresses: string[]): void;
}

const silent: PreviewHost = {
  mount() {}, unmount() {}, openLink() {}, openAddress() {}, imageUrl: (source) => source, isKnownAddress: () => false, askAddresses() {},
};

export const previewHost = Facet.define<PreviewHost, PreviewHost>({ combine: (hosts) => hosts[0] ?? silent });
export const addressesKnown = StateEffect.define<null>();

// -- Where marks show ---------------------------------------------------------

/** Where the keyboard is: in the text, in the search above it, or somewhere else. */
type Focus = "text" | "panel" | null;
const setFocused = StateEffect.define<Focus>();
const setPressed = StateEffect.define<boolean>();

interface Reveal {
  focused: Focus;
  /** The mouse button is down. Marks wait until it is up, or the text would move under the pointer. */
  pressed: boolean;
  points: readonly number[];
}

/** The ends of the selection. What lies between them stays formatted, so selecting doesn't shake the page. */
const pointsOf = (state: EditorState, focused: Focus) => state.selection.ranges.flatMap(({ anchor, head }) =>
  // From the search, only a match it has found counts: the cursor itself is where it was left.
  anchor !== head ? [anchor, head] : focused === "text" ? [head] : []);

export const reveal = StateField.define<Reveal>({
  create: () => ({ focused: null, pressed: false, points: [] }),
  update(value, transaction) {
    let { focused, pressed } = value;
    for (const effect of transaction.effects) {
      if (effect.is(setFocused)) focused = effect.value;
      if (effect.is(setPressed)) pressed = effect.value;
    }
    if (focused === value.focused && pressed === value.pressed && !transaction.docChanged && !transaction.selection) return value;
    const points = !focused || transaction.state.readOnly ? []
      : pressed ? value.points.map((point) => transaction.changes.mapPos(point)) : pointsOf(transaction.state, focused);
    return { focused, pressed, points };
  },
});

const isRevealed = (state: EditorState, from: number, to: number) =>
  state.field(reveal).points.some((point) => point >= from && point <= to);

const focusWatcher = ViewPlugin.define((view) => {
  const update = () => queueMicrotask(() => {
    const active = view.root.activeElement;
    const focused = view.contentDOM.contains(active) ? "text" : view.dom.contains(active) ? "panel" : null;
    if (focused !== view.state.field(reveal, false)?.focused) view.dispatch({ effects: setFocused.of(focused) });
  });
  const down = (event: MouseEvent) => {
    if (event.button === 0 && view.contentDOM.contains(event.target as Node)) view.dispatch({ effects: setPressed.of(true) });
  };
  const up = () => {
    // After the click handlers of links and widgets.
    if (view.state.field(reveal, false)?.pressed) setTimeout(() => view.dispatch({ effects: setPressed.of(false) }), 0);
  };
  const document = view.dom.ownerDocument;
  view.dom.addEventListener("focusin", update);
  view.dom.addEventListener("focusout", update);
  view.dom.addEventListener("mousedown", down, true);
  document.addEventListener("mouseup", up, true);
  document.addEventListener("dragend", up, true);
  update();
  return {
    destroy() {
      view.dom.removeEventListener("focusin", update);
      view.dom.removeEventListener("focusout", update);
      view.dom.removeEventListener("mousedown", down, true);
      document.removeEventListener("mouseup", up, true);
      document.removeEventListener("dragend", up, true);
    },
  };
});

// -- Widgets --------------------------------------------------------------------

/** Where in the source of a table a cell begins. Rows count from the head; the line of dashes has no row. */
export function tableCellOffset(source: string, row: number, cell: number): number {
  const lines = source.split("\n");
  const number = Math.min(row === 0 ? 0 : row + 1, lines.length - 1);
  const start = lines.slice(0, number).reduce((sum, text) => sum + text.length + 1, 0);
  const text = lines[number]!;
  let at = /^\s*\|?/.exec(text)![0].length;
  for (let passed = 0; passed < cell; passed++) {
    const next = /(?:\\.|[^|\\])*\|/y;
    next.lastIndex = at;
    if (!next.exec(text)) break;
    at = next.lastIndex;
  }
  return start + at + /^\s*/.exec(text.slice(at))![0].length;
}

/** The place in the source of a block that a click on the drawn block means. */
function clickedOffset(kind: Block["kind"], source: string, target: Element): number {
  if (kind === "frontmatter") {
    const key = target.closest("div")?.querySelector("dt")?.textContent;
    const line = key ? source.split("\n").findIndex((text) => text.replace(/["']/g, "").startsWith(key)) : -1;
    return line < 0 ? Math.min(4, source.length) : source.split("\n").slice(0, line + 1).join("\n").length;
  }
  const cell = target.closest("td,th");
  const row = cell?.closest("tr");
  const table = row?.closest("table");
  if (!cell || !row || !table) return 0;
  return tableCellOffset(source, Array.from(table.querySelectorAll("tr")).indexOf(row), Array.from(row.children).indexOf(cell));
}

const WORKS_BY_ITSELF = "a,button,summary,input,[data-duet-address]";

/** A block of a list item without the indentation of the item: drawn alone, it would read as code. */
function withoutIndent(source: string): string {
  const indent = /^[ \t]*/.exec(source)![0].length;
  return indent === 0 ? source : source.split("\n").map((text) => text.slice(Math.min(indent, /^[ \t]*/.exec(text)![0].length))).join("\n");
}

class BlockWidget extends WidgetType {
  readonly kind: Block["kind"];
  readonly source: string;
  constructor(kind: Block["kind"], source: string) {
    super();
    this.kind = kind;
    this.source = source;
  }
  override eq(other: BlockWidget) {
    return other.kind === this.kind && other.source === this.source;
  }
  override get estimatedHeight() {
    const lines = this.source.split("\n").length;
    return this.kind === "frontmatter" ? 40 + lines * 9 : lines * 32;
  }
  toDOM(view: EditorView) {
    const element = document.createElement("div");
    element.className = "cm-lp-block";
    view.state.facet(previewHost).mount(element, { kind: this.kind, source: withoutIndent(this.source) });
    element.addEventListener("mousedown", (event) => {
      // Links, buttons and folds inside work by themselves; a click anywhere else opens the source there.
      if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest(WORKS_BY_ITSELF) || view.state.readOnly) return;
      event.preventDefault();
      const from = view.posAtDOM(element);
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(from + clickedOffset(this.kind, this.source, event.target), view.state.doc.length) } });
    });
    // BB's renderer knows websites, but not which file a relative link is written in.
    element.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      const href = link?.getAttribute("href");
      if (!href || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) return;
      event.preventDefault();
      event.stopPropagation();
      view.state.facet(previewHost).openLink(href);
    }, true);
    // React draws later, and pictures load later still: the editor has to learn the new height.
    const observer = new ResizeObserver(() => view.requestMeasure());
    observer.observe(element);
    observers.set(element, () => {
      observer.disconnect();
      view.state.facet(previewHost).unmount(element);
    });
    return element;
  }
  override destroy(element: HTMLElement) {
    observers.get(element)?.();
    observers.delete(element);
  }
  override ignoreEvent() {
    return true;
  }
}
const observers = new WeakMap<HTMLElement, () => void>();

class TextWidget extends WidgetType {
  readonly text: string;
  readonly className: string;
  constructor(text: string, className: string) {
    super();
    this.text = text;
    this.className = className;
  }
  override eq(other: TextWidget) {
    return other.text === this.text && other.className === this.className;
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = this.className;
    element.textContent = this.text;
    return element;
  }
  override ignoreEvent() {
    return false;
  }
}

class CheckboxWidget extends WidgetType {
  readonly checked: boolean;
  readonly locked: boolean;
  constructor(checked: boolean, locked: boolean) {
    super();
    this.checked = checked;
    this.locked = locked;
  }
  override eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.locked === this.locked;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = "cm-lp-lead";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.disabled = this.locked;
    input.setAttribute("aria-label", this.checked ? "Done" : "Not done");
    input.addEventListener("mousedown", (event) => event.preventDefault());
    input.addEventListener("click", (event) => {
      event.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(box));
      const at = /\[[ xX]\]/.exec(line.text)?.index;
      if (at === undefined || view.state.readOnly) return;
      const from = line.from + at + 1;
      view.dispatch({ changes: { from, to: from + 1, insert: this.checked ? " " : "x" }, userEvent: "input" });
    });
    box.append(input);
    return box;
  }
  override ignoreEvent() {
    return true;
  }
}

class ImageWidget extends WidgetType {
  readonly source: string;
  readonly alt: string;
  readonly title: string;
  constructor(source: string, alt: string, title: string) {
    super();
    this.source = source;
    this.alt = alt;
    this.title = title;
  }
  override eq(other: ImageWidget) {
    return other.source === this.source && other.alt === this.alt && other.title === this.title;
  }
  toDOM(view: EditorView) {
    const image = document.createElement("img");
    image.className = "cm-lp-image";
    image.alt = this.alt;
    if (this.title) image.title = this.title;
    image.addEventListener("load", () => view.requestMeasure());
    image.addEventListener("error", () => {
      const missing = document.createElement("span");
      missing.className = "cm-lp-missing";
      missing.textContent = `Image not found: ${this.alt || this.source}`;
      image.replaceWith(missing);
    });
    image.src = view.state.facet(previewHost).imageUrl(this.source);
    return image;
  }
  override ignoreEvent() {
    return false;
  }
}

class FenceWidget extends WidgetType {
  readonly language: string;
  readonly code: string;
  constructor(language: string, code: string) {
    super();
    this.language = language;
    this.code = code;
  }
  override eq(other: FenceWidget) {
    return other.language === this.language && other.code === this.code;
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-lp-fence";
    const name = document.createElement("span");
    name.textContent = this.language.toUpperCase();
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy";
    copy.addEventListener("mousedown", (event) => event.preventDefault());
    copy.addEventListener("click", () => {
      navigator.clipboard.writeText(this.code).then(() => { copy.textContent = "Copied"; }, () => { copy.textContent = "Not copied"; });
      setTimeout(() => { copy.textContent = "Copy"; }, 1_500);
    });
    element.append(name, copy);
    return element;
  }
  override ignoreEvent(event: Event) {
    return event.target instanceof Element && event.target.closest("button") !== null;
  }
}

class RuleWidget extends WidgetType {
  override eq() {
    return true;
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-lp-rule";
    return element;
  }
  override ignoreEvent() {
    return false;
  }
}

const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new TextWidget("•", "cm-lp-lead cm-lp-bullet") });
const space = Decoration.replace({ widget: new TextWidget(" ", "") });
const rule = Decoration.replace({ widget: new RuleWidget() });
const mark = (className: string) => Decoration.mark({ class: className });
const strong = mark("cm-lp-strong");
const emphasis = mark("cm-lp-emphasis");
const strike = mark("cm-lp-strike");
const code = mark("cm-lp-code");
const lead = mark("cm-lp-lead");
const dim = mark("cm-lp-dim");
const note = mark("cm-lp-note");
const line = (className: string) => Decoration.line({ class: className });

/** The end of a line that Markdown breaks on purpose. */
const HARD_BREAK = /(?:\\| {2,})$/;

// -- Blocks and joined lines ----------------------------------------------------

interface Blocks {
  tree: Tree;
  decorations: DecorationSet;
  /** Blocks and paragraphs that turn into their source when the cursor comes in, and whether they have. */
  spans: readonly { from: number; to: number; open: boolean }[];
}

/** The frontmatter at the start of the document, as lines from 0 to `to`. */
function frontmatterEnd(doc: Text): number {
  if (doc.line(1).text !== "---") return 0;
  for (let number = 2; number <= Math.min(doc.lines, 2_000); number++) {
    const { text, to } = doc.line(number);
    if (text !== "---") continue;
    const { body } = parseMarkdownDocument(doc.sliceString(0, to));
    return body === "" ? to : 0;
  }
  return 0;
}

function buildBlocks(state: EditorState): Blocks {
  const tree = syntaxTree(state);
  const { doc } = state;
  const ranges: Range<Decoration>[] = [];
  const spans: { from: number; to: number; open: boolean }[] = [];
  const block = (from: number, to: number, kind: Block["kind"]) => {
    const open = isRevealed(state, from, to);
    spans.push({ from, to, open });
    if (open) return;
    const source = doc.sliceString(from, to);
    ranges.push(Decoration.replace({ widget: new BlockWidget(kind, source), block: true }).range(from, to));
  };
  const head = frontmatterEnd(doc);
  if (head > 0) block(0, head, "frontmatter");
  tree.iterate({
    from: head,
    enter(node) {
      if (node.name === "Table" || node.name === "HTMLBlock") {
        const first = doc.lineAt(node.from);
        const last = doc.lineAt(node.to);
        // Inside a quote the block has marks of the quote on each line, and it stays as written.
        if (/^\s*$/.test(first.text.slice(0, node.from - first.from)) && node.from >= head) block(first.from, last.to, "markdown");
        return false;
      }
      if (node.name === "Paragraph" || node.name === "Task") {
        // One paragraph on several lines reads as one, as Markdown means it. Its line breaks are
        // marks like any other: they show while the cursor is inside, so Enter does what it looks like.
        if (doc.lineAt(node.from).to >= node.to) return false;
        const open = isRevealed(state, node.from, node.to);
        spans.push({ from: node.from, to: node.to, open });
        if (open) return false;
        for (let current = doc.lineAt(node.from); current.to < node.to; current = doc.line(current.number + 1)) {
          if (HARD_BREAK.test(current.text)) continue;
          const next = doc.line(current.number + 1);
          const prefix = /^[\s>]*/.exec(next.text)![0].length;
          ranges.push(space.range(current.to, Math.min(next.from + prefix, node.to)));
        }
        return false;
      }
      return undefined;
    },
  });
  return { tree, decorations: Decoration.set(ranges, true), spans };
}

const blocks = StateField.define<Blocks>({
  create: buildBlocks,
  update(value, transaction) {
    const { state } = transaction;
    if (!transaction.docChanged && syntaxTree(state) === value.tree &&
      value.spans.every(({ from, to, open }) => isRevealed(state, from, to) === open)) return value;
    return buildBlocks(state);
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({ decorations }) => decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field, false)?.decorations ?? RangeSet.empty),
  ],
});

// -- Everything inside a line -----------------------------------------------------

const references = new WeakMap<Text, Map<string, string>>();
const labelKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();

/** Where a reference such as `[text][name]` leads. */
function referenceTarget(doc: Text, label: string): string | null {
  let found = references.get(doc);
  if (!found) {
    found = new Map();
    for (const text of doc.iterLines()) {
      const match = /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)/.exec(text);
      if (match && !found.has(labelKey(match[1]!))) found.set(labelKey(match[1]!), match[2]!);
    }
    references.set(doc, found);
  }
  return found.get(labelKey(label)) ?? null;
}

/** A line that Markdown reads as the next words of the line above it, and that is shown joined to it. */
function isJoined(state: EditorState, tree: Tree, at: Line): boolean {
  const { doc } = state;
  if (at.number === 1 || HARD_BREAK.test(doc.line(at.number - 1).text)) return false;
  const start = at.from + /^[\s>]*/.exec(at.text)![0].length;
  for (let node: SyntaxNode | null = tree.resolveInner(Math.min(start, at.to), 1); node; node = node.parent) {
    if (node.name === "Paragraph" || node.name === "Task") return node.from < at.from && !isRevealed(state, node.from, node.to);
  }
  return false;
}

/** The text of a link whose marks are showing: it is being edited, and a click only moves the cursor. */
const underline = mark("cm-lp-underline");
const linkMark = (href: string) => Decoration.mark({ class: "cm-lp-link", attributes: { "data-href": href, title: href } });

interface Inline {
  decorations: DecorationSet;
  hidden: DecorationSet;
  unknown: string[];
}

export function buildInline(state: EditorState, visible: readonly { from: number; to: number }[]): Inline {
  const { doc } = state;
  const tree = syntaxTree(state);
  const host = state.facet(previewHost);
  const all: Range<Decoration>[] = [];
  const gone: Range<Decoration>[] = [];
  const unknown = new Set<string>();
  const add = (from: number, to: number, decoration: Decoration) => { if (to > from) all.push(decoration.range(from, to)); };
  const replace = (from: number, to: number, decoration: Decoration = hidden) => {
    // The editor refuses a plugin that replaces a line break, so what spans lines is hidden line by
    // line, and a widget that would stand for several lines gives way to the source.
    for (let at = from; at < to;) {
      const end = Math.min(to, doc.lineAt(at).to);
      if (decoration !== hidden && end < to) {
        add(from, to, dim);
        return;
      }
      if (end > at) {
        all.push(decoration.range(at, end));
        gone.push(decoration.range(at, end));
      }
      at = end + 1;
    }
  };
  const style = (at: Line, decoration: Decoration) => { all.push(decoration.range(at.from)); };
  const entered = (from: number, to: number) => isRevealed(state, from, to);
  const head = frontmatterEnd(doc);
  const inFrontmatter = (at: number) => at < head;
  /** A mark and the space after it. */
  const withSpace = (to: number) => doc.sliceString(to, to + 1) === " " ? to + 1 : to;

  for (const { from, to } of visible) {
    for (let current = doc.lineAt(from); ; current = doc.line(current.number + 1)) {
      if (inFrontmatter(current.from)) style(current, line("cm-lp-codeline"));
      else {
        const indent = /^[\s>]*/.exec(current.text)![0].length;
        let depth = 0;
        let item: SyntaxNode | null = null;
        let inCode = false;
        for (let node: SyntaxNode | null = tree.resolveInner(Math.min(current.from + indent, current.to), 1); node; node = node.parent) {
          if (node.name === "ListItem") {
            depth++;
            item ??= node;
          }
          if (node.name === "FencedCode" || node.name === "CodeBlock") inCode = true;
        }
        if (current.text.trim() === "" && !inCode) style(current, line("cm-lp-blank"));
        if (item && depth > 0 && !isJoined(state, tree, current)) {
          style(current, Decoration.line({ class: "cm-lp-item", attributes: { style: `--depth:${depth}` } }));
          const marker = item.getChild("ListMark");
          if (marker && doc.lineAt(marker.from).number !== current.number) {
            // Another block of the same item: it stands under the item's text, not under its mark.
            const own = doc.lineAt(marker.from);
            const column = withSpace(marker.to) - own.from;
            const lead = Math.min(column, /^\s*/.exec(current.text)![0].length);
            if (lead > 0 && !entered(current.from, current.from + lead - 1)) replace(current.from, current.from + lead);
            style(current, line("cm-lp-rest"));
          }
        }
      }
      if (current.to >= to || current.number === doc.lines) break;
    }

    tree.iterate({
      from, to,
      enter(ref) {
        const { name, from: start, to: end } = ref;
        if (inFrontmatter(start) && end <= head) return false;
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          const first = doc.lineAt(start);
          style(first, line(`cm-lp-heading cm-lp-h${heading[1]}`));
          const open = entered(first.from, end);
          for (const child of ref.node.getChildren("HeaderMark")) {
            if (open) add(child.from, child.to, dim);
            else if (child.from === start) replace(child.from, withSpace(child.to));
            else if (name.startsWith("Setext")) {
              replace(child.from, child.to);
              style(doc.lineAt(child.from), line("cm-lp-collapsed"));
            } else {
              const before = /\s*$/.exec(doc.sliceString(start, child.from))![0].length;
              replace(child.from - before, child.to);
            }
          }
          return undefined;
        }
        switch (name) {
          case "Table":
          case "HTMLBlock":
            // Open for editing, or part of a quote: the source, in letters of one width.
            for (let at = doc.lineAt(Math.max(start, from)); ; at = doc.line(at.number + 1)) {
              style(at, line("cm-lp-raw"));
              if (at.to >= Math.min(end, to) || at.number === doc.lines) break;
            }
            return false;
          case "Blockquote": {
            const first = doc.lineAt(start).number;
            let last = doc.lineAt(end).number;
            while (last > first && isJoined(state, tree, doc.line(last))) last--;
            for (let number = Math.max(first, doc.lineAt(from).number); number <= Math.min(last, doc.lineAt(to).number); number++) {
              style(doc.line(number), line(`cm-lp-quote${number === first ? " cm-lp-first" : ""}${number === last ? " cm-lp-last" : ""}`));
            }
            return undefined;
          }
          case "QuoteMark":
            if (entered(start, withSpace(end))) add(start, end, dim);
            else replace(start, withSpace(end));
            return false;
          case "ListMark": {
            const at = doc.lineAt(start);
            const before = at.text.slice(0, start - at.from);
            if (!/^[\s>]*$/.test(before)) return false;
            const spaces = /\s*$/.exec(before)![0].length;
            const task = ref.node.nextSibling?.name === "Task" ? ref.node.nextSibling.getChild("TaskMarker") : null;
            const marker = task && task.to <= at.to ? task : null;
            const stop = withSpace(marker?.to ?? end);
            if (entered(start, stop - 1)) add(start, stop, lead);
            else if (marker) {
              const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
              replace(start, stop, Decoration.replace({ widget: new CheckboxWidget(checked, state.readOnly) }));
            } else if (/[-*+]/.test(doc.sliceString(start, end))) replace(start, stop, bullet);
            else add(start, stop, lead);
            if (spaces > 0) replace(start - spaces, start);
            return false;
          }
          case "FencedCode": {
            const open = entered(start, end);
            const marks = ref.node.getChildren("CodeMark");
            const first = doc.lineAt(start);
            const last = doc.lineAt(end);
            const closed = marks.length > 1;
            for (let at = doc.lineAt(Math.max(start, from)); ; at = doc.line(at.number + 1)) {
              const edge = at.number === first.number ? " cm-lp-first" : at.number === last.number ? " cm-lp-last" : "";
              style(at, line(`cm-lp-codeline${edge}`));
              if (at.to >= Math.min(end, to) || at.number === doc.lines) break;
            }
            if (open) for (const one of marks) add(one.from, one.to, dim);
            else {
              const info = ref.node.getChild("CodeInfo");
              const language = info ? doc.sliceString(info.from, info.to).split(/\s/)[0]! : "";
              const inner = first.number + 1 <= last.number - (closed ? 1 : 0)
                ? doc.sliceString(doc.line(first.number + 1).from, doc.line(last.number - (closed ? 1 : 0)).to) : "";
              replace(start, first.to, Decoration.replace({ widget: new FenceWidget(language, inner) }));
              if (closed && last.number > first.number) replace(marks.at(-1)!.from, last.to);
            }
            return undefined;
          }
          case "CodeBlock":
            for (let at = doc.lineAt(Math.max(start, from)); ; at = doc.line(at.number + 1)) {
              style(at, line("cm-lp-codeline"));
              if (at.to >= Math.min(end, to) || at.number === doc.lines) break;
            }
            return false;
          case "HorizontalRule":
            if (entered(start, end)) add(start, end, dim);
            else replace(start, end, rule);
            return false;
          case "StrongEmphasis":
          case "Emphasis":
          case "Strikethrough": {
            add(start, end, name === "Emphasis" ? emphasis : name === "Strikethrough" ? strike : strong);
            const open = entered(start, end);
            for (const child of ref.node.getChildren(name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark")) {
              if (open) add(child.from, child.to, dim);
              else replace(child.from, child.to);
            }
            return undefined;
          }
          case "InlineCode": {
            const marks = ref.node.getChildren("CodeMark");
            const inner = doc.sliceString(marks[0]?.to ?? start, marks.at(-1)?.from ?? end).trim();
            const open = entered(start, end);
            if (parseAlphaLink(inner)) {
              if (open) add(start, end, code);
              else if (host.isKnownAddress(inner)) {
                add(start, end, Decoration.mark({ class: "cm-lp-code cm-lp-address", attributes: { "data-address": inner, title: "Open in a side tab" } }));
              } else {
                unknown.add(inner);
                add(start, end, code);
              }
            } else add(start, end, code);
            for (const child of marks) {
              if (open) add(child.from, child.to, dim);
              else replace(child.from, child.to);
            }
            return false;
          }
          case "Link": {
            const marks = ref.node.getChildren("LinkMark");
            const label = marks[1] ? doc.sliceString(marks[0]!.to, marks[1].from) : "";
            if (label.startsWith("^")) {
              add(start, end, note);
              return false;
            }
            const url = ref.node.getChild("URL");
            const reference = ref.node.getChild("LinkLabel");
            const target = url ? doc.sliceString(url.from, url.to).replace(/^<|>$/g, "")
              : referenceTarget(doc, reference && reference.to - reference.from > 2 ? doc.sliceString(reference.from + 1, reference.to - 1) : label);
            // Brackets without an address are just brackets.
            if (!target || !marks[1]) return undefined;
            if (entered(start, end)) {
              add(marks[0]!.to, marks[1].from, underline);
              add(start, marks[0]!.to, dim);
              add(marks[1].from, end, dim);
            } else {
              add(marks[0]!.to, marks[1].from, linkMark(target));
              replace(start, marks[0]!.to);
              replace(marks[1].from, end);
            }
            return undefined;
          }
          case "Image": {
            const marks = ref.node.getChildren("LinkMark");
            const url = ref.node.getChild("URL");
            if (!url || !marks[1]) return false;
            if (entered(start, end)) {
              add(start, end, dim);
              return false;
            }
            const title = ref.node.getChild("LinkTitle");
            replace(start, end, Decoration.replace({
              widget: new ImageWidget(doc.sliceString(url.from, url.to).replace(/^<|>$/g, ""), doc.sliceString(marks[0]!.to, marks[1].from),
                title ? doc.sliceString(title.from + 1, title.to - 1) : ""),
            }));
            return false;
          }
          case "Autolink": {
            const url = ref.node.getChild("URL");
            if (!url) return false;
            const address = doc.sliceString(url.from, url.to);
            if (entered(start, end)) add(url.from, url.to, underline);
            else {
              add(url.from, url.to, linkMark(/^[^:/]+@/.test(address) ? `mailto:${address}` : address));
              replace(start, url.from);
              replace(url.to, end);
            }
            return false;
          }
          case "URL": {
            const address = doc.sliceString(start, end);
            add(start, end, entered(start, end) ? underline : linkMark(/^www\./i.test(address) ? `https://${address}` : /^[^:/]+@/.test(address) ? `mailto:${address}` : address));
            return false;
          }
          case "LinkReference":
          case "HTMLTag":
          case "Comment":
          case "CommentBlock":
          case "ProcessingInstruction":
            add(start, Math.min(end, to), dim);
            return false;
          case "Escape":
            if (!entered(start, end)) replace(start, start + 1);
            return false;
          case "HardBreak":
            if (doc.sliceString(start, start + 1) === "\\" && !entered(start, start + 1)) replace(start, start + 1);
            return false;
          case "Entity": {
            if (entered(start, end)) return false;
            const source = doc.sliceString(start, end);
            replace(start, end, Decoration.replace({ widget: new TextWidget(readEntity(source), "") }));
            return false;
          }
        }
        return undefined;
      },
    });
  }
  return { decorations: Decoration.set(all, true), hidden: Decoration.set(gone, true), unknown: [...unknown] };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0", copy: "©", mdash: "—", ndash: "–", hellip: "…", laquo: "«", raquo: "»" };

function readEntity(source: string): string {
  const name = source.slice(1, -1);
  const number = /^#(?:x([0-9a-f]+)|(\d+))$/i.exec(name);
  if (number) {
    const value = number[1] ? Number.parseInt(number[1], 16) : Number(number[2]);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : source;
  }
  if (ENTITIES[name]) return ENTITIES[name];
  if (typeof document === "undefined") return source;
  // A text area turns names into characters and runs nothing.
  const reader = document.createElement("textarea");
  reader.innerHTML = source;
  return reader.value;
}

const inline = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  hidden: DecorationSet;
  private tree: Tree;
  constructor(view: EditorView) {
    const built = this.build(view);
    this.decorations = built.decorations;
    this.hidden = built.hidden;
    this.tree = syntaxTree(view.state);
  }
  update(update: ViewUpdate) {
    const tree = syntaxTree(update.state);
    if (!update.docChanged && !update.viewportChanged && tree === this.tree &&
      update.state.field(reveal) === update.startState.field(reveal, false) &&
      !update.transactions.some((one) => one.effects.some((effect) => effect.is(addressesKnown))) &&
      update.state.readOnly === update.startState.readOnly) return;
    this.tree = tree;
    const built = this.build(update.view);
    this.decorations = built.decorations;
    this.hidden = built.hidden;
  }
  private build(view: EditorView): Inline {
    const built = buildInline(view.state, view.visibleRanges);
    if (built.unknown.length > 0) view.state.facet(previewHost).askAddresses(built.unknown);
    return built;
  }
}, {
  decorations: (plugin) => plugin.decorations,
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.hidden ?? RangeSet.empty),
});

/** The link under a plain click. While its marks are showing it isn't one, and a click moves the cursor. */
function clickedLink(event: MouseEvent, view: EditorView): HTMLElement | null {
  if (event.button !== 0 || event.altKey || event.shiftKey || !(event.target instanceof Element)) return null;
  const link = event.target.closest<HTMLElement>("[data-href],[data-address]");
  return link && view.contentDOM.contains(link) ? link : null;
}

/** A click opens a link and leaves the cursor where it is. To edit one, move the cursor into it. */
const clicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!clickedLink(event, view)) return false;
    event.preventDefault();
    return true;
  },
  click(event, view) {
    const link = clickedLink(event, view);
    if (!link) return false;
    const host = view.state.facet(previewHost);
    if (link.dataset.address) host.openAddress(link.dataset.address);
    else if (link.dataset.href) host.openLink(link.dataset.href);
    event.preventDefault();
    return true;
  },
});

export const livePreview: Extension = [joinsLines.of(true), reveal, blocks, inline, focusWatcher, clicks];
