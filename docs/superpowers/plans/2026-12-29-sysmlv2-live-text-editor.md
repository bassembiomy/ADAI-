# Live SysML v2 text editor

User request (2026-12-29): the text window reacts while typing. A mistake gets a red zigzag line under it, and the
editor predicts what is typed. Opus plans, writes the acceptance tests and verifies; Sonnet executes.

## 1. Behaviour

1. **Live check.** 300 ms after the last keystroke the unapplied text goes to the kernel (`client.preview`, all files
   with their drafts). One check at a time, the newest text wins, an answer for older text is dropped. The model does not
   change until Apply. Without drafts the diagnostics of the model are shown, no request is sent.
2. **Zigzag lines.** Red for errors, amber for warnings, none for information. Under the word that is wrong, also when the
   kernel reports the word after it. While newer text waits for its check, the lines move with their text; a line whose
   own text was edited disappears.
3. **Explanation.** Pointing at a line, or placing the caret in it and pressing Ctrl+. (Cmd+.), opens a card with title,
   message, reason, how to fix, and a button for each repair of the kernel ("Replace 'prat' with 'part'"). The button
   changes the draft only. F8 / Shift+F8 go to the next / previous error.
4. **Line numbers** of lines with an error are red. A status line says "Checking…", "2 errors, 1 warning" or "No errors".
   The list below shows the live diagnostics.
5. **Colours** for keywords, names of types, strings, numbers and comments, in light and dark.
6. **Prediction.** A list opens while a word is typed, after `:`, `:>`, `:>>`, `.`, `::` and `[`, and with Ctrl+Space.
   Up/Down choose, Enter or Tab accept, Escape closes, a click accepts. It never opens while a new name is declared, in a
   comment or in a string, and it never opens for Enter to swallow a line break: with nothing typed in a statement it
   opens only on Ctrl+Space. Everything it offers must be accepted by the kernel at that place.
7. **Typing help.** Enter keeps the indentation and adds a tab after `{`; `{` `(` `[` close themselves when nothing but
   white space or a closing bracket follows; typing the closing bracket steps over it; Tab indents, with a selection of several lines
   Tab and Shift+Tab indent and unindent them. Native undo (Ctrl+Z) takes back every inserted text.

A plain `<textarea data-testid="v2-text-editor">` stays the input; colours and zigzags are a layer behind it with the same
font, that draws only the visible lines. No new dependency. Read-only library files get colours, no check, no prediction.

## 2. Modules (interfaces are fixed)

`src/features/sysmlv2/ui/editor/`

```ts
// syntax.ts: the kernel's Lexer.java and Keywords.java
type TokenKind = 'keyword' | 'name' | 'quoted' | 'string' | 'number' | 'comment' | 'symbol' | 'invalid';
interface SyntaxToken { kind: TokenKind; start: number; end: number }   // white space is left out, line notes are comments
const SYSML_KEYWORDS: ReadonlySet<string>; const KERML_KEYWORDS: ReadonlySet<string>;
function tokenize(text: string, language?: 'sysml' | 'kerml'): SyntaxToken[];
const languageOf: (path: string) => 'sysml' | 'kerml';

// marks.ts
interface TextMark { start: number; end: number; severity: 'error' | 'warning'; diagnostic: Diagnostic }
function marksOf(text: string, diagnostics: Diagnostic[]): TextMark[];      // text = the checked text; diagnostics of this file
function moveMarks(marks: TextMark[], from: string, to: string): TextMark[]; // drops marks whose own text changed
function moveOffset(from: string, to: string, offset: number): number | null; // null inside the changed part
function repairedText(text: string, repair: Repair): string;

// completion.ts
interface CompletionModel { path: string; kinds: KindInfo[]; elements: KernelElement[] /* of all files, incl. used libraries */ }
interface Completion { label: string; detail: string; kind: 'element' | 'keyword' | 'type' | 'feature' | 'package' | 'unit';
  insert: string; start: number; end: number;           // insert replaces text[start, end)
  select?: [number, number] }                            // selection inside insert afterwards; absent: caret behind it
interface CompletionList { items: Completion[]; /** search the library for this and ask again */ libraryQuery: string | null;
  /** open without Ctrl+Space */ auto: boolean }
function completionsAt(text: string, caret: number, model: CompletionModel, library?: KernelElement[]): CompletionList;

// useLiveCheck.ts
interface LiveCheck { state: 'applied' | 'checking' | 'checked' | 'failed'; text: string /* checked text of this file */;
  diagnostics: Diagnostic[] /* all files */; elements: KernelElement[] }
function useLiveCheck(store: ModelStore, model: ModelState, file: KernelFile | undefined): LiveCheck;

// CodeEditor.tsx: textarea, layer, list, card. TextEditor.tsx keeps files, toolbar, Apply, diagnostics list.
```

`client.preview(files, method = false)` gets the method checks like `analyze`.

### Where a mark goes (`marksOf`)
- A repair that replaces a non-empty text: that text, if it lies on the line of the diagnostic (`prat wheel` → `prat`).
- "expected … but found X" where X is on a later line than the token before it, or the end of the file: the last token before X
  (`part wheel : Engine⏎}` → `Engine`; `part wheel : ⏎}` → `:`).
- A range over several lines: its first line only, without trailing white space. Never an empty mark, except in an empty text.
- The same range and message twice: once. Sorted by start.

### What is predicted (`completionsAt`)
| Place | Offered |
|---|---|
| start of a statement (after `{` `}` `;`, start of file) | kinds the owner may hold (`offeredKinds`, `commonFor` first), plus modifiers `abstract`, `in`, `out`, `inout`, `private import`, `:>>` where they fit |
| after a kind keyword where a new name is written | nothing |
| after `:` (also `: ~`, a comma) | definitions that fit the usage: part/item → part, item definitions; port → port definitions; attribute → attribute definitions, enumerations and the types of the library (`Real`, `Integer`, `Boolean`, `String` first); action → action definitions; and so on. Never packages or usages |
| after `:>`, `specializes`, `subsets` | definitions of the same kind for a definition; features for a usage |
| after `:>>`, `redefines` | features the owner inherits and has not redefined yet |
| after `a.` | members of `a` and of its types, inherited ones included |
| after `A::` | members of the namespace A |
| in an expression, after `connect`, `to`, `from`, `by`, `first`, `then`, `satisfy`, `verify` … | features visible there, inner ones first (requirements after `satisfy` and `verify`) |
| after `import` | packages of the model and of the library |
| after a number and `[` | units of SI: `mm`, `cm`, `m`, `km`, `g`, `kg`, `s`, `min`, `h`, `A`, `V`, `W`, `kW`, `N`, `Pa`, `K`, `°C`, `Hz`, `rad`, `J`, `kJ`, `Ω`, `F`, `H`, `L`, `C`, `m/s` |

Names: simple when visible at the place, otherwise qualified (`resolveTypeName`, `referenceName`, `quoteName`; a library
name is simple when a `::*` import of its package is in an enclosing scope of the text). Ranking: same start of the word
(case ignored), then a word inside the name (`cv` → `ControlValve`, `valve` → `ControlValve`), then letters in order; model before library; nearer scope first. A word
that already is the only match in full is not offered again. At most 50 items.

An element inserts its `template`: a definition or package with a body on three lines (`part def Name {`, indented empty line, `}`),
others as the template says. `{name}` becomes `name` (`Name` for a definition or package) and is selected; without `{name}`, the first of
`{source}` / `{target}` is written as `source` / `target` and selected.

The owner is found from the brackets of the text before the caret, not from offsets, so it is right while the text is broken.
Elements are those of the last check; a missing owner only makes the offer wider.

## 3. Work packages

| WP | Content | Acceptance |
|---|---|---|
| E1 (Sonnet) | `syntax.ts`, `marks.ts`, `completion.ts` | `ui/editor/language.acceptance.test.ts`, `kernel/kernelEditor.acceptance.test.ts` |
| E2 (Sonnet) | `useLiveCheck.ts`, `CodeEditor.tsx`, `TextEditor.tsx`, CSS, `client.preview` | `ui/editor/codeEditor.acceptance.test.tsx`, existing tests of the text tab |
| E3 (Opus) | real app: `tests/e2e/sysmlv2/textEditor.acceptance.spec.ts`, screenshots, help page, PROGRESS | all of the above |

Rules for the executors: never change, skip or weaken an existing or acceptance test; no new dependency; all text in English;
theme colours from CSS variables (`npm run lint:theme`); controls inside need a `data-help-topic` (inherit the one of `.v2-text`);
do not commit.

## 4. Names in the page (used by the tests)

`v2-text-editor` the textarea · `v2-squiggle` a marked piece of text in the layer, class `v2-squiggle-error` / `-warning` · `v2-line-error` class of a
line number with an error · `v2-tok-<kind>` classes of the colours · `v2-live-status` the status line (`role="status"`) · `v2-mark-card` the
explanation · `v2-draft-fix` a repair button in the card and in the list below · `v2-completions` the list (`role="listbox"`, entries `role="option"` with
`aria-selected`; the textarea has `aria-expanded`, `aria-controls`, `aria-activedescendant`, `aria-autocomplete="list"`).
In jsdom sizes are 0: the layer then draws at least 60 lines. Text is inserted with `document.execCommand('insertText')` so
that Ctrl+Z works; without it (jsdom) with `setRangeText` and the draft is set.
