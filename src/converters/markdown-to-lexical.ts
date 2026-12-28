/**
 * Convert Markdown to Ghost's Lexical format
 * Lexical is a JSON-based editor format used by Ghost
 */

interface LexicalNode {
	type: string;
	version?: number;
	format?: string | number;
	indent?: number;
	direction?: string | null;
	children?: LexicalNode[];
	text?: string;
	mode?: string;
	detail?: number;
	style?: string;
	tag?: string;
	url?: string;
	rel?: string | null;
	target?: string | null;
	title?: string | null;
	listType?: string;
	start?: number;
	value?: number;
	// Image fields
	src?: string;
	alt?: string;
	width?: number | null;
	height?: number | null;
	// Code block card fields
	code?: string;
	language?: string;
	caption?: string;
	// Paywall card fields
	paywall?: boolean;
}

interface LexicalDocument {
	root: LexicalNode;
}

/**
 * Convert markdown to Lexical format
 * Skips the first H1 heading (as it's used for the title field)
 */
export function markdownToLexical(markdown: string): string {
	const nodes: LexicalNode[] = [];
	const lines = markdown.split('\n');

	let i = 0;
	let skippedFirstH1 = false;
	// Index of the line that produced the last node, when that node is a paragraph
	let paragraphLine = -1;

	while (i < lines.length) {
		const line = lines[i];

		// Skip empty lines
		if (line.trim() === '') {
			i++;
			continue;
		}

		// Members-only paywall marker
		if (line.trim() === '--members-only--') {
			nodes.push(createPaywall());
			i++;
			continue;
		}

		// Horizontal rule: ---, ***, ___ (spaces between allowed)
		if (isThematicBreak(line)) {
			if (i > 0 && paragraphLine === i - 1 && /^ {0,3}-/.test(line)) {
				// `text` + `---` right below it is a level-2 heading (setext), as Obsidian shows it
				nodes.pop();
				nodes.push(createHeading(lines[i - 1].trim(), 2));
			} else {
				nodes.push(createHorizontalRule());
			}
			paragraphLine = -1;
			i++;
			continue;
		}

		// Heading
		const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const text = headingMatch[2];

			// Skip the first H1 (it's the title)
			if (level === 1 && !skippedFirstH1) {
				skippedFirstH1 = true;
				i++;
				continue;
			}

			nodes.push(createHeading(text, level));
			i++;
			continue;
		}

		// List (bullet or numbered, with nested sub-lists and continuation lines)
		if (isTopLevelListItem(line)) {
			const parsed = parseList(lines, i);
			nodes.push(...buildLists(parsed.items, 0));
			i = parsed.next;
			continue;
		}

		// Code block
		if (line.startsWith('```')) {
			// Extract language from opening fence (e.g., ```javascript)
			const language = line.slice(3).trim();
			const codeLines: string[] = [];
			i++; // Skip opening ```
			while (i < lines.length && lines[i].trimEnd() !== '```') {
				codeLines.push(lines[i]);
				i++;
			}
			// Only skip closing ``` if we found it (not end of file)
			if (i < lines.length) {
				i++; // Skip closing ```
			}
			nodes.push(createCodeBlock(codeLines.join('\n'), language));
			continue;
		}

		// Quote
		if (line.startsWith('>')) {
			const quoteLines: string[] = [];
			while (i < lines.length && lines[i].startsWith('>')) {
				quoteLines.push(lines[i].replace(/^>\s*/, ''));
				i++;
			}
			nodes.push(createQuote(quoteLines.join(' ')));
			continue;
		}

		// Image (standalone on its own line)
		const imageMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
		if (imageMatch) {
			const alt = imageMatch[1] || '';
			const src = imageMatch[2];
			nodes.push(createImage(src, alt));
			i++;
			continue;
		}

		// Regular paragraph
		nodes.push(createParagraph(line));
		paragraphLine = i;
		i++;
	}

	const lexical: LexicalDocument = {
		root: {
			type: 'root',
			format: '',
			indent: 0,
			version: 1,
			children: nodes,
			direction: 'ltr'
		}
	};

	return JSON.stringify(lexical);
}

/**
 * Create a heading node
 */
function createHeading(text: string, level: number): LexicalNode {
	return {
		type: 'heading',
		tag: `h${level}`,
		version: 1,
		children: parseInlineFormatting(text),
		direction: 'ltr',
		format: '',
		indent: 0
	};
}

/**
 * Create a paragraph node
 */
function createParagraph(text: string): LexicalNode {
	return {
		type: 'paragraph',
		version: 1,
		children: parseInlineFormatting(text),
		direction: 'ltr',
		format: '',
		indent: 0
	};
}

/**
 * A list item parsed from Markdown, before it becomes Lexical nodes.
 * `lines` holds the item text: the first line, then each indented
 * continuation line. An empty entry marks a blank line between them.
 */
interface MarkdownListItem {
	indent: number;
	ordered: boolean;
	number: number;
	lines: string[];
	children: MarkdownListItem[];
}

// `- item`, `* item`, `+ item`, `1. item`, `1) item`, at any indentation
const LIST_ITEM_PATTERN = /^([ \t]*)([*+-]|\d{1,9}[.)])[ \t]+(.*)$/;

/**
 * Indentation width in columns. A tab advances to the next multiple of 4,
 * as in CommonMark, so tabs and 4 spaces nest the same way.
 */
function indentWidth(whitespace: string): number {
	let width = 0;
	for (const char of whitespace) {
		width = char === '\t' ? width + 4 - (width % 4) : width + 1;
	}
	return width;
}

function leadingWhitespace(line: string): string {
	return line.match(/^[ \t]*/)?.[0] ?? '';
}

/**
 * A list starts only at the left margin (up to 3 spaces, as in CommonMark);
 * deeper indentation is a sub-list and is handled inside parseList.
 */
function isTopLevelListItem(line: string): boolean {
	const match = line.match(LIST_ITEM_PATTERN);
	return match !== null && indentWidth(match[1]) <= 3;
}

/**
 * Lines that start a new block end a list item instead of continuing it.
 */
function isBlockStart(line: string): boolean {
	const trimmed = line.trim();
	return /^#{1,6}\s/.test(trimmed)
		|| trimmed.startsWith('>')
		|| trimmed.startsWith('```')
		|| trimmed === '--members-only--'
		|| /^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)
		|| isThematicBreak(line);
}

/**
 * A horizontal rule line (CommonMark thematic break): 3 or more `-`, `*` or
 * `_`, optionally with spaces between, indented up to 3 spaces. The
 * `--members-only--` marker and frontmatter fences never reach this check
 * (the marker has letters; the frontmatter is removed before conversion).
 */
function isThematicBreak(line: string): boolean {
	return /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

/**
 * Parse a list block that starts at lines[start].
 *
 * Nesting follows indentation: an item indented deeper than the item above
 * becomes its child, so 2 spaces, 4 spaces and tabs all produce sub-lists.
 * An indented non-item line continues the current item as a new line
 * (after a blank line, with an empty line before it).
 * A line at the left margin ends the list, so a paragraph written right
 * below a list stays a paragraph.
 */
function parseList(lines: string[], start: number): { items: MarkdownListItem[]; next: number } {
	const root: MarkdownListItem = { indent: -1, ordered: false, number: 0, lines: [], children: [] };
	const stack: MarkdownListItem[] = [root];
	let afterBlank = false;
	let i = start;

	while (i < lines.length) {
		const line = lines[i];

		if (line.trim() === '') {
			afterBlank = true;
			i++;
			continue;
		}

		// `- - -` and `* * *` are horizontal rules, not list items
		if (isThematicBreak(line)) break;

		const match = line.match(LIST_ITEM_PATTERN);
		if (match) {
			const indent = indentWidth(match[1]);
			while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
				stack.pop();
			}
			const marker = match[2];
			const ordered = /^\d/.test(marker);
			const item: MarkdownListItem = {
				indent,
				ordered,
				number: ordered ? parseInt(marker, 10) : 1,
				lines: [match[3].trim()],
				children: []
			};
			stack[stack.length - 1].children.push(item);
			stack.push(item);
			afterBlank = false;
			i++;
			continue;
		}

		const current = stack[stack.length - 1];
		const indented = indentWidth(leadingWhitespace(line)) >= 2;

		if (!indented || isBlockStart(line)) break;
		if (afterBlank) current.lines.push('');
		current.lines.push(line.trim());
		afterBlank = false;
		i++;
	}

	return { items: root.children, next: i };
}

/**
 * Inline content of a list item: its lines separated by line breaks, as
 * Obsidian shows them (Ghost list items hold inline nodes, not paragraphs).
 */
function listItemContent(lines: string[]): LexicalNode[] {
	const content: LexicalNode[] = [];
	lines.forEach((line, index) => {
		if (index > 0) content.push({ type: 'linebreak', version: 1 });
		if (line !== '') content.push(...parseInlineFormatting(line));
	});
	return content;
}

/**
 * Build Lexical list nodes in the shape Ghost's editor (Koenig) stores:
 * a sub-list sits in its own list item right after its parent item, and
 * nested items carry `indent` = depth. Ghost renders this as
 * `<li>parent<ul><li>child</li></ul></li>`.
 * Consecutive items of a different type (bullet vs numbered) start a new list.
 */
function buildLists(items: MarkdownListItem[], depth: number): LexicalNode[] {
	const lists: LexicalNode[] = [];
	let run: MarkdownListItem[] = [];

	const flush = () => {
		if (run.length === 0) return;
		const ordered = run[0].ordered;
		const start = ordered ? run[0].number : 1;
		const children: LexicalNode[] = [];
		let value = start;
		for (const item of run) {
			children.push({
				type: 'listitem',
				version: 1,
				value,
				children: listItemContent(item.lines),
				direction: 'ltr',
				format: '',
				indent: depth
			});
			value++;
			for (const subList of buildLists(item.children, depth + 1)) {
				children.push({
					type: 'listitem',
					version: 1,
					value,
					children: [subList],
					direction: 'ltr',
					format: '',
					indent: depth
				});
			}
		}
		lists.push({
			type: 'list',
			listType: ordered ? 'number' : 'bullet',
			tag: ordered ? 'ol' : 'ul',
			start,
			version: 1,
			children,
			direction: 'ltr',
			format: '',
			indent: 0
		});
		run = [];
	};

	for (const item of items) {
		if (run.length > 0 && run[0].ordered !== item.ordered) flush();
		run.push(item);
	}
	flush();
	return lists;
}

/**
 * Create a code block node using Ghost's codeblock card format
 */
function createCodeBlock(code: string, language: string): LexicalNode {
	return {
		type: 'codeblock',
		version: 1,
		code,
		language: language || '',
		caption: ''
	};
}

/**
 * Create a quote node
 */
function createQuote(text: string): LexicalNode {
	return {
		type: 'quote',
		version: 1,
		children: [{
			type: 'paragraph',
			version: 1,
			children: parseInlineFormatting(text),
			direction: 'ltr',
			format: '',
			indent: 0
		}],
		direction: 'ltr',
		format: '',
		indent: 0
	};
}

/**
 * Create an image node
 */
function createImage(src: string, alt: string): LexicalNode {
	return {
		type: 'image',
		version: 1,
		src,
		alt,
		width: null,
		height: null,
		title: null,
		format: '',
		indent: 0,
		direction: null
	};
}

/**
 * Create a horizontal rule node (Ghost/Koenig `horizontalrule`, rendered as <hr>)
 */
function createHorizontalRule(): LexicalNode {
	return {
		type: 'horizontalrule',
		version: 1
	};
}

/**
 * Create a paywall (members-only) node
 */
function createPaywall(): LexicalNode {
	return {
		type: 'paywall',
		version: 1
	};
}

/**
 * Parse inline formatting (bold, italic, code, links)
 */
function parseInlineFormatting(text: string): LexicalNode[] {
	const nodes: LexicalNode[] = [];
	let current = text;

	// Simple parser for inline formatting
	// This is a basic implementation - can be enhanced later

	// Replace [text](url) FIRST, before bold/italic/code.
	//
	// URLs routinely contain underscores and asterisks (e.g. PDF filenames
	// like "jm_vargo_lusch_2004.pdf"). If the bold/italic regexes below ran
	// first, a pair of underscores inside the URL would be misread as an
	// `_italic_` marker, splicing `{{ITALIC}}...{{/ITALIC}}` tags into the
	// middle of the URL and corrupting the link. To avoid that, the URL is
	// pulled out into `linkUrls` and replaced with a numeric-only token
	// (`{{LINK:0}}`) that no later regex can misinterpret; the link text
	// stays inline so bold/italic/code can still apply to it.
	const linkUrls: string[] = [];
	current = current.replace(/\[(.+?)\]\((.+?)\)/g, (_, linkText: string, url: string) => {
		const index = linkUrls.push(url) - 1;
		return `{{LINK:${index}}}${linkText}{{/LINK}}`;
	});

	// Replace **bold** and __bold__
	current = current.replace(/\*\*(.+?)\*\*/g, (_, content) => {
		return `{{BOLD}}${content}{{/BOLD}}`;
	});
	current = current.replace(/__(.+?)__/g, (_, content) => {
		return `{{BOLD}}${content}{{/BOLD}}`;
	});

	// Replace *italic* and _italic_
	current = current.replace(/\*(.+?)\*/g, (_, content) => {
		return `{{ITALIC}}${content}{{/ITALIC}}`;
	});
	current = current.replace(/_(.+?)_/g, (_, content) => {
		return `{{ITALIC}}${content}{{/ITALIC}}`;
	});

	// Replace `code`
	current = current.replace(/`(.+?)`/g, (_, content) => {
		return `{{CODE}}${content}{{/CODE}}`;
	});

	// Parse the marked-up text
	const segments = current.split(/(\{\{[^}]+\}\})/g);

	let i = 0;
	while (i < segments.length) {
		const segment = segments[i];

		if (segment.startsWith('{{BOLD}}')) {
			i++;
			nodes.push({
				type: 'extended-text',
				text: segments[i],
				version: 1,
				format: 1, // Bold
				detail: 0,
				mode: 'normal',
				style: ''
			});
			i += 2; // Skip {{/BOLD}}
		} else if (segment.startsWith('{{ITALIC}}')) {
			i++;
			nodes.push({
				type: 'extended-text',
				text: segments[i],
				version: 1,
				format: 2, // Italic
				detail: 0,
				mode: 'normal',
				style: ''
			});
			i += 2; // Skip {{/ITALIC}}
		} else if (segment.startsWith('{{CODE}}')) {
			i++;
			nodes.push({
				type: 'extended-text',
				text: segments[i],
				version: 1,
				format: 16, // Code
				detail: 0,
				mode: 'normal',
				style: ''
			});
			i += 2; // Skip {{/CODE}}
		} else if (segment.startsWith('{{LINK:')) {
			const linkIndex = Number(segment.match(/\{\{LINK:(\d+)\}\}/)?.[1]);
			const url = linkUrls[linkIndex] || '';
			i++;
			nodes.push({
				type: 'link',
				url,
				rel: null,
				target: null,
				title: null,
				version: 1,
				children: [{
					type: 'extended-text',
					text: segments[i],
					version: 1,
					format: 0,
					detail: 0,
					mode: 'normal',
					style: ''
				}],
				direction: 'ltr'
			});
			i += 2; // Skip {{/LINK}}
		} else if (segment && !segment.startsWith('{{')) {
			// Regular text
			nodes.push({
				type: 'extended-text',
				text: segment,
				version: 1,
				format: 0,
				detail: 0,
				mode: 'normal',
				style: ''
			});
			i++;
		} else {
			i++;
		}
	}

	// If no nodes were created, add a simple text node
	if (nodes.length === 0) {
		nodes.push({
			type: 'extended-text',
			text: text,
			version: 1,
			format: 0,
			detail: 0,
			mode: 'normal',
			style: ''
		});
	}

	return nodes;
}
