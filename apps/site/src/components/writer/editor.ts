import { history, defaultKeymap, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { closeSearchPanel, openSearchPanel, search, searchKeymap, searchPanelOpen } from "@codemirror/search";
import { EditorState, RangeSetBuilder } from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	drawSelection,
	EditorView,
	keymap,
	placeholder,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

// The writing surface: CodeMirror 6, with the Markdown left as you type it
// and coloured the way Fold MD colours it (FoldMD/Theme.swift,
// MarkdownHighlighter.swift): headings bold and larger, the marks (#, *, `,
// >) faint, maths teal, code in mono, links in the accent. Only class names
// here; the colours are in styles/writer.css, so light and dark follow the
// site's theme.

const markdownStyle = HighlightStyle.define([
	{ tag: t.heading1, class: "md-h md-h1" },
	{ tag: t.heading2, class: "md-h md-h2" },
	{ tag: t.heading3, class: "md-h md-h3" },
	{ tag: [t.heading4, t.heading5, t.heading6], class: "md-h md-h4" },
	{ tag: [t.processingInstruction, t.contentSeparator], class: "md-mark" },
	{ tag: t.emphasis, class: "md-em" },
	{ tag: t.strong, class: "md-strong" },
	{ tag: t.strikethrough, class: "md-strike" },
	{ tag: t.monospace, class: "md-code" },
	{ tag: [t.link, t.url], class: "md-link" },
	{ tag: t.quote, class: "md-quote" },
	{ tag: t.labelName, class: "md-mark" },
]);

// Maths: $…$ inline and $$…$$ blocks, teal and in mono, as in Fold MD.
// Display blocks ($$…$$) are matched across the whole document so viewport
// boundaries can't invert their pairing; inline maths ($…$, single-line) and
// decorations are built only for visible lines, skipping code nodes.
const INLINE_MATH = /(?<![\\$\w])\$(?![\s$])[^$\n]+?(?<![\s\\])\$(?![\w$])/g;
const mathMark = Decoration.mark({ class: "md-math" });
const CODE_NODES = new Set(["FencedCode", "CodeBlock", "InlineCode", "CodeText"]);

type Span = { from: number; to: number };

function inCode(state: EditorState, pos: number): boolean {
	let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, 1);
	while (node) {
		if (CODE_NODES.has(node.name)) return true;
		node = node.parent;
	}
	return false;
}

function findDisplayMath(state: EditorState): Span[] {
	const spans: Span[] = [];
	const text = state.doc.toString();
	let i = 0;
	while (true) {
		const open = text.indexOf("$$", i);
		if (open < 0) break;
		if (inCode(state, open)) {
			i = open + 2;
			continue;
		}
		// Match /\$\$[\s\S]+?\$\$/: at least one character between opening and closing $$.
		let search = open + 3;
		let close = -1;
		while (true) {
			close = text.indexOf("$$", search);
			if (close < 0) break;
			if (!inCode(state, close)) break;
			search = close + 2;
		}
		if (close < 0) break;
		spans.push({ from: open, to: close + 2 });
		i = close + 2;
	}
	return spans;
}

/** Visible ranges expanded to full lines and merged, so inline $…$ is never clipped mid-line. */
function visibleLineRanges(view: EditorView): Span[] {
	const ranges: Span[] = [];
	const { doc } = view.state;
	for (const { from, to } of view.visibleRanges) {
		const start = doc.lineAt(from).from;
		const end = doc.lineAt(to).to;
		const prev = ranges[ranges.length - 1];
		if (prev && start <= prev.to) prev.to = Math.max(prev.to, end);
		else ranges.push({ from: start, to: end });
	}
	return ranges;
}

function addInlineMath(
	state: EditorState,
	builder: RangeSetBuilder<Decoration>,
	from: number,
	to: number,
	lineFrom: number,
	lineTo: number,
) {
	if (from >= to) return;
	// Pad by one character when abutting a $$ span so lookbehind/lookahead see the real neighbours.
	const sliceFrom = from > lineFrom ? from - 1 : from;
	const sliceTo = to < lineTo ? to + 1 : to;
	const slice = state.sliceDoc(sliceFrom, sliceTo);
	for (const match of slice.matchAll(INLINE_MATH)) {
		const start = sliceFrom + match.index;
		const end = start + match[0].length;
		if (start >= from && end <= to && !inCode(state, start)) builder.add(start, end, mathMark);
	}
}

function buildMath(view: EditorView, display: Span[]): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>();
	const { state } = view;
	let d = 0;
	for (const { from, to } of visibleLineRanges(view)) {
		while (d < display.length && display[d].to <= from) d++;
		let cursor = from;
		while (d < display.length && display[d].from < to) {
			const span = display[d];
			if (span.from > cursor) addInlineMath(state, builder, cursor, span.from, from, to);
			const markFrom = Math.max(span.from, cursor);
			const markTo = Math.min(span.to, to);
			if (markFrom < markTo) builder.add(markFrom, markTo, mathMark);
			cursor = markTo;
			if (span.to <= to) d++;
			else break;
		}
		if (cursor < to) addInlineMath(state, builder, cursor, to, from, to);
	}
	return builder.finish();
}

const maths = ViewPlugin.fromClass(
	class {
		display: Span[];
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.display = findDisplayMath(view.state);
			this.decorations = buildMath(view, this.display);
		}
		update(update: ViewUpdate) {
			const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
			if (update.docChanged || treeChanged) {
				this.display = findDisplayMath(update.state);
				this.decorations = buildMath(update.view, this.display);
			} else if (update.viewportChanged) {
				this.decorations = buildMath(update.view, this.display);
			}
		}
	},
	{ decorations: (plugin) => plugin.decorations },
);

export type EditorEvents = {
	/** The text changed. */
	change: (text: string) => void;
	/** The cursor moved to another source line (0-based). */
	cursor: (line: number) => void;
};

/** `covered`: how far the sheet reaches over the top of the editor (px), so the cursor is kept below it. */
export function createEditor(parent: HTMLElement, text: string, covered: () => number, events: EditorEvents): EditorView {
	let lastLine = -1;
	return new EditorView({
		parent,
		state: EditorState.create({
			doc: text,
			extensions: [
				history(),
				drawSelection(),
				EditorView.lineWrapping,
				markdown({ base: markdownLanguage }),
				syntaxHighlighting(markdownStyle),
				maths,
				search(),
				keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
				EditorView.scrollMargins.of(() => ({ top: covered() + 12 })),
				placeholder("# A title\n\nThen write. What you write stays in this browser until you publish it."),
				EditorView.contentAttributes.of({
					spellcheck: "true",
					autocorrect: "on",
					autocapitalize: "sentences",
					"aria-label": "Your post, in Markdown",
				}),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) events.change(update.state.doc.toString());
					if (update.docChanged || update.selectionSet) {
						const line = update.state.doc.lineAt(update.state.selection.main.head).number - 1;
						if (line !== lastLine || update.docChanged) {
							lastLine = line;
							events.cursor(line);
						}
					}
				}),
			],
		}),
	});
}

export { closeSearchPanel, openSearchPanel, searchPanelOpen };

/**
 * The source line (0-based, fractional) at the sheet's bottom edge, `edge`
 * px below the top of the editor's view: what's above it has slid under
 * the sheet.
 */
export function topLine(view: EditorView, edge: number): number {
	const height = view.scrollDOM.getBoundingClientRect().top + edge - view.documentTop;
	if (height <= 0) return 0;
	const block = view.lineBlockAtHeight(height);
	const line = view.state.doc.lineAt(block.from).number - 1;
	if (block.top > height) return line;
	return line + Math.min(1, (height - block.top) / Math.max(1, block.height));
}
