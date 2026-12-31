/** How the editor looks. Sizes and colors come from BB, so its text settings and themes apply here too. */
export const EDITOR_CSS = `
.duet-editor { --hl-red: oklch(0.5 0.16 18); --hl-blue: oklch(0.48 0.13 250); --hl-green: oklch(0.48 0.1 155); --hl-gold: oklch(0.52 0.11 70); --hl-violet: oklch(0.48 0.14 300); }
.dark .duet-editor { --hl-red: oklch(0.76 0.12 18); --hl-blue: oklch(0.78 0.1 250); --hl-green: oklch(0.8 0.1 155); --hl-gold: oklch(0.82 0.1 80); --hl-violet: oklch(0.79 0.1 300); }
.duet-editor .cm-editor { height: 100%; background: transparent; color: var(--foreground); outline: none; }
.duet-editor .cm-scroller { font-family: inherit; line-height: inherit; overflow: auto; }
.duet-editor .cm-content { caret-color: var(--foreground); }
.duet-editor .cm-cursor, .duet-editor .cm-dropCursor { border-left: 2px solid var(--foreground); margin-left: -1px; }
.duet-editor .cm-selectionBackground, .duet-editor .cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground { background: color-mix(in oklab, var(--hl-blue) 24%, transparent); }
.duet-editor .cm-searchMatch { background: color-mix(in oklab, var(--hl-gold) 32%, transparent); border-radius: 2px; }
.duet-editor .cm-searchMatch-selected { background: color-mix(in oklab, var(--hl-gold) 62%, transparent); }
.duet-editor .cm-matchingBracket { background: var(--muted); outline: none; }
.duet-editor .cm-specialChar { color: var(--destructive); }
.duet-editor .cm-panels { background: var(--background); color: var(--foreground); border-bottom: 1px solid var(--border); }

.duet-editor .cm-hl-keyword { color: var(--hl-red); }
.duet-editor .cm-hl-type { color: var(--hl-gold); }
.duet-editor .cm-hl-string { color: var(--hl-green); }
.duet-editor .cm-hl-number { color: var(--hl-violet); }
.duet-editor .cm-hl-property, .duet-editor .cm-hl-function { color: var(--hl-blue); }
.duet-editor .cm-hl-comment, .duet-editor .cm-hl-punctuation { color: var(--muted-foreground); }
.duet-editor .cm-hl-invalid { color: var(--destructive); }
.duet-editor .cm-hl-heading, .duet-editor .cm-hl-strong { font-weight: 650; }
.duet-editor .cm-hl-emphasis { font-style: italic; }
.duet-editor .cm-hl-strike { text-decoration: line-through; }
.duet-editor .cm-hl-link { text-decoration: underline; text-underline-offset: 3px; }

.duet-editor .cm-duet-source { font-family: var(--font-mono); font-size: 0.8125rem; line-height: 1.6; }
.duet-editor .cm-duet-source .cm-content { padding: 10px 0 40vh; }
.duet-editor .cm-duet-source .cm-line { padding: 0 16px 0 8px; }
.duet-editor .cm-gutters { background: transparent; border: none; color: color-mix(in oklab, var(--muted-foreground) 62%, transparent); }
.duet-editor .cm-gutters .cm-gutterElement { padding: 0 8px 0 14px; }
.duet-editor .cm-activeLine { background: color-mix(in oklab, var(--foreground) 3.5%, transparent); }
.duet-editor .cm-activeLineGutter { background: transparent; color: var(--foreground); }

.duet-editor .cm-duet-preview .cm-content { box-sizing: border-box; max-width: 48rem; margin: 0 auto; padding: 28px 40px 40vh; }
@container (max-width: 640px) { .duet-editor .cm-duet-preview .cm-content { padding-left: 24px; padding-right: 24px; } }
.duet-editor .cm-duet-preview .cm-line { padding: 0; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-blank { line-height: 1.05; }
.duet-editor .cm-lp-heading { letter-spacing: -0.01em; }
.duet-editor .cm-duet-preview .cm-lp-heading .cm-hl-heading { font-weight: inherit; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-h1 { font-size: 1.65rem; line-height: 1.25; font-weight: 700; letter-spacing: -0.015em; padding: 0.25rem 0 0.1rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-h2 { font-size: 1.25rem; line-height: 1.35; font-weight: 650; padding-top: 1.05rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-h3 { font-size: 1.05rem; line-height: 1.4; font-weight: 600; padding-top: 0.5rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-h4, .duet-editor .cm-duet-preview .cm-line.cm-lp-h5, .duet-editor .cm-duet-preview .cm-line.cm-lp-h6 { font-weight: 600; padding-top: 0.25rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-collapsed { font-size: 0; line-height: 0; }
.duet-editor .cm-lp-strong { font-weight: 650; }
.duet-editor .cm-lp-emphasis { font-style: italic; }
.duet-editor .cm-lp-strike { text-decoration: line-through; }
.duet-editor .cm-lp-dim { color: color-mix(in oklab, var(--muted-foreground) 70%, transparent); font-weight: 400; }
.duet-editor .cm-lp-note { vertical-align: super; font-size: 0.75em; color: var(--muted-foreground); }
.duet-editor .cm-lp-note .cm-hl-link { text-decoration: none; }
.duet-editor .cm-lp-code { font-family: var(--font-mono); font-size: 0.92em; background: color-mix(in oklab, var(--muted) 70%, transparent); border-radius: 0.25rem; padding: 0.125rem 0.375rem; }
.duet-editor .cm-lp-link, .duet-editor .cm-lp-address { text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.duet-editor .cm-lp-underline { text-decoration: underline; text-underline-offset: 3px; }
.duet-editor .cm-lp-link { color: var(--foreground); }
.duet-editor .cm-lp-address { color: var(--primary); }
.duet-editor .cm-duet-preview .cm-line.cm-lp-item { padding-left: calc(var(--depth) * 1.6em); text-indent: -1.6em; padding-bottom: 0.25rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-item.cm-lp-rest, .duet-editor .cm-duet-preview .cm-line.cm-lp-item.cm-lp-blank { text-indent: 0; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-item.cm-lp-blank { padding-bottom: 0; }
.duet-editor .cm-lp-lead { display: inline-block; box-sizing: border-box; min-width: 1.6em; padding-right: 0.35em; text-indent: 0; text-align: right; white-space: pre; }
.duet-editor .cm-lp-lead input { width: 0.95em; height: 0.95em; margin: 0; vertical-align: -0.1em; accent-color: var(--primary); cursor: pointer; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-quote { border-left: 2px solid color-mix(in oklab, var(--foreground) 45%, transparent); background: var(--surface-recessed); color: var(--muted-foreground); padding: 0 18px 0 16px; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-quote.cm-lp-item { padding-left: calc(16px + var(--depth) * 1.6em); }
.duet-editor .cm-duet-preview .cm-line.cm-lp-quote.cm-lp-first { padding-top: 11px; border-top-right-radius: 0.5rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-quote.cm-lp-last { padding-bottom: 11px; border-bottom-right-radius: 0.5rem; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-codeline, .duet-editor .cm-duet-preview .cm-line.cm-lp-raw { font-family: var(--font-mono); font-size: 0.75rem; line-height: 1.45; font-variant-ligatures: none; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-codeline { background: var(--surface-recessed); border: 0 solid var(--border); border-left-width: 1px; border-right-width: 1px; padding: 0 14px; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-codeline.cm-lp-first { border-top-width: 1px; border-top-left-radius: 0.5rem; border-top-right-radius: 0.5rem; padding-top: 7px; padding-bottom: 5px; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-codeline.cm-lp-last { border-bottom-width: 1px; border-bottom-left-radius: 0.5rem; border-bottom-right-radius: 0.5rem; line-height: 1; }
.duet-editor .cm-duet-preview .cm-line.cm-lp-codeline.cm-lp-item { text-indent: 0; margin-left: calc(var(--depth) * 1.6em); padding: 0 14px; }
.duet-editor .cm-lp-fence { display: inline-flex; width: 100%; justify-content: space-between; align-items: center; color: var(--muted-foreground); font-family: var(--font-sans, inherit); }
.duet-editor .cm-lp-fence button { border-radius: 0.25rem; padding: 0 0.375rem; cursor: pointer; }
.duet-editor .cm-lp-fence button:hover { background: var(--muted); color: var(--foreground); }
.duet-editor .cm-lp-rule { display: inline-block; width: 100%; height: 1px; vertical-align: middle; background: var(--border); }
.duet-editor .cm-lp-image { display: inline-block; max-width: 100%; border-radius: 0.6rem; border: 1px solid var(--border); margin: 0.35rem 0; vertical-align: top; }
.duet-editor .cm-lp-missing { color: var(--muted-foreground); font-style: italic; }
/* A block is a piece of a page, drawn by BB. The editor keeps every line break of its own text and
   lets a word break anywhere; a block would inherit both. BB leaves line breaks between the rows and
   cells of a table that mean nothing on a page, and here each of them would stand as an empty line. */
.duet-editor .cm-lp-block { padding: 2px 0; white-space: normal; word-break: normal; }
.duet-editor .cm-lp-block > .duet-md-doc > :last-child, .duet-editor .cm-lp-block > .duet-md-doc > div > :last-child { margin-bottom: 0; }

.cm-duet-search { display: flex; flex-direction: column; gap: 6px; padding: 7px 12px; font-size: 0.75rem; font-family: var(--font-sans, inherit); }
.cm-duet-search > div { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.cm-duet-search > div[hidden] { display: none; }
.cm-duet-search input { width: 15rem; max-width: 100%; height: 1.5rem; padding: 0 0.5rem; border: 1px solid var(--border); border-radius: 0.375rem; background: transparent; color: var(--foreground); outline: none; }
.cm-duet-search input:focus { border-color: var(--ring); }
.cm-duet-search button { height: 1.5rem; min-width: 1.5rem; padding: 0 0.4rem; border: 1px solid var(--border); border-radius: 0.375rem; color: var(--muted-foreground); cursor: pointer; }
.cm-duet-search button:hover, .cm-duet-search button[aria-pressed="true"] { background: var(--muted); color: var(--foreground); }
.cm-duet-count { color: var(--muted-foreground); padding: 0 0.35rem; }

.duet-editor .cm-insertedLine, .duet-editor .cm-changedLine { background: color-mix(in oklab, var(--hl-green) 12%, transparent) !important; }
.duet-editor .cm-deletedChunk { background: color-mix(in oklab, var(--hl-red) 10%, transparent) !important; padding-left: 8px; }
.duet-editor .cm-insertedLine .cm-changedText, .duet-editor .cm-changedLine .cm-changedText { background: color-mix(in oklab, var(--hl-green) 28%, transparent) !important; }
.duet-editor .cm-deletedChunk .cm-deletedText { background: color-mix(in oklab, var(--hl-red) 26%, transparent) !important; }
.duet-editor .cm-collapsedLines { background: var(--muted); color: var(--muted-foreground); padding: 3px 12px; }
`;
