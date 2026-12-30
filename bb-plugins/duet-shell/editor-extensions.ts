import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { bracketMatching, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, type Extension, Prec } from "@codemirror/state";
import {
  crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap,
  lineNumbers, rectangularSelection,
} from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { tags } from "@lezer/highlight";
import { livePreview } from "./live-preview";
import { searchPanel } from "./search-panel";

export type EditorMode = "preview" | "source";

// The document keeps its state while no view shows it, so what a view brings along sits in compartments.
export const modeOf = new Compartment();
export const languageOf = new Compartment();
/** The page around the editor: its callbacks belong to one view. */
export const pageOf = new Compartment();

const highlighting = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], class: "cm-hl-keyword" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], class: "cm-hl-type" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.character], class: "cm-hl-string" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.unit, tags.color], class: "cm-hl-number" },
  { tag: [tags.comment, tags.docComment, tags.meta, tags.processingInstruction], class: "cm-hl-comment" },
  { tag: [tags.propertyName, tags.attributeName, tags.definition(tags.propertyName)], class: "cm-hl-property" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName], class: "cm-hl-function" },
  { tag: [tags.punctuation, tags.bracket, tags.separator, tags.operator], class: "cm-hl-punctuation" },
  { tag: tags.invalid, class: "cm-hl-invalid" },
  { tag: tags.heading, class: "cm-hl-heading" },
  { tag: tags.strong, class: "cm-hl-strong" },
  { tag: tags.emphasis, class: "cm-hl-emphasis" },
  { tag: tags.strikethrough, class: "cm-hl-strike" },
  { tag: [tags.link, tags.url], class: "cm-hl-link" },
]);

/** What every text gets. `save` answers the shortcut people press out of habit. */
export function baseExtensions(save: () => void): Extension {
  return [
    history(),
    // The mark of a broken byte should catch the eye among ordinary letters.
    highlightSpecialChars({ addSpecialChars: /\ufffd/g }),
    drawSelection(),
    dropCursor(),
    rectangularSelection(),
    crosshairCursor(),
    indentOnInput(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.lineWrapping,
    syntaxHighlighting(highlighting),
    searchPanel,
    Prec.highest(keymap.of([{ key: "Mod-s", preventDefault: true, stopPropagation: true, run: () => { save(); return true; } }])),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    modeOf.of([]),
    languageOf.of([]),
    pageOf.of([]),
  ];
}

/** `numbered` is false for the end of a long text, whose line numbers nobody has counted. */
export function modeExtensions(mode: EditorMode, numbered = true): Extension {
  return mode === "preview"
    ? [livePreview, EditorView.editorAttributes.of({ class: "cm-duet-preview" })]
    : [
        numbered ? [lineNumbers(), highlightActiveLineGutter()] : [], highlightActiveLine(), bracketMatching(),
        EditorView.editorAttributes.of({ class: "cm-duet-source" }),
      ];
}

export const isPageName = (name: string): boolean => /\.html?$/i.test(name);
export const isMarkdownName = (name: string): boolean => /\.(?:md|mdx|markdown)$/i.test(name);

const OTHER_NAMES: Record<string, string> = { jsonl: "JSON", ndjson: "JSON", json5: "JSON", webmanifest: "JSON", env: "Properties files", conf: "Properties files", zsh: "Shell", kts: "Kotlin" };

/** The language of a file by its name. Everything but Markdown is loaded when it is first needed. */
export async function languageFor(name: string): Promise<Extension> {
  if (isMarkdownName(name)) {
    return yamlFrontmatter({ content: markdown({ base: commonmarkLanguage, extensions: [GFM], codeLanguages: languages }) });
  }
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const found = LanguageDescription.matchFilename(languages, name) ??
    (OTHER_NAMES[extension] ? LanguageDescription.matchLanguageName(languages, OTHER_NAMES[extension], false) : null);
  return found ? found.load() : [];
}
