/**
 * Convert Ghost's Lexical JSON to Obsidian Markdown.
 *
 * This is the inverse of markdown-to-lexical.ts: it writes the Markdown
 * syntax that converter reads, so a note pulled from Ghost syncs back to the
 * same post content. It reads Lexical (Ghost's source format) instead of the
 * rendered HTML, so nested lists, inline formats, links and the paywall
 * survive.
 *
 * Ghost cards the plugin's Markdown cannot express (bookmark, gallery,
 * callout, HTML card, image caption...) are written as close as possible and
 * listed in `unsupported`, so the caller can warn the user.
 *
 * ghostPostToMarkdown() is the one entry point for Ghost → Markdown (import,
 * link, overwrite Obsidian version).
 */

import { htmlToMarkdown } from './html-to-markdown';

interface LexicalJsonNode {
	type?: string;
	text?: string;
	format?: number | string;
	url?: string;
	src?: string;
	alt?: string;
	caption?: string;
	code?: string;
	language?: string;
	html?: string;
	title?: string;
	tag?: string;
	listType?: string;
	start?: number;
	children?: LexicalJsonNode[];
	metadata?: { title?: string; url?: string };
	images?: Array<{ src?: string; alt?: string }>;
}

export interface LexicalToMarkdownResult {
	markdown: string;
	/** Ghost content the Markdown cannot fully express, e.g. "image caption", "bookmark card". */
	unsupported: string[];
}

// Lexical text format bit flags
const BOLD = 1;
const ITALIC = 2;
const STRIKETHROUGH = 4;
const CODE = 16;
const HIGHLIGHT = 128;

const normalizeType = (type: string | undefined): string => (type ?? '').replace(/^extended-/, '');

/** Plain text of an HTML fragment (Ghost stores captions as HTML). */
function htmlText(html: string): string {
	return html
		.replace(/<[^>]+>/g, '')
		.replace(/&nbsp;/g, ' ')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&')
		.trim();
}

/**
 * Wrap text in Markdown markers. Spaces at the edges stay outside the
 * markers, because `** bold**` is not bold in Markdown.
 */
function wrap(text: string, format: number): string {
	if (!text.trim() || !format) return text;
	const lead = text.match(/^\s*/)?.[0] ?? '';
	const trail = text.match(/\s*$/)?.[0] ?? '';
	let core = text.trim();
	if (format & CODE) return `${lead}\`${core}\`${trail}`;
	if (format & HIGHLIGHT) core = `==${core}==`;
	if (format & STRIKETHROUGH) core = `~~${core}~~`;
	if (format & ITALIC) core = `*${core}*`;
	if (format & BOLD) core = `**${core}**`;
	return `${lead}${core}${trail}`;
}

function inline(nodes: LexicalJsonNode[] | undefined): string {
	let out = '';
	for (const node of nodes ?? []) {
		const type = normalizeType(node.type);
		if (type === 'text') {
			out += wrap(node.text ?? '', typeof node.format === 'number' ? node.format : 0);
		} else if (type === 'linebreak') {
			out += '\n';
		} else if (type === 'link') {
			out += `[${inline(node.children)}](${node.url ?? ''})`;
		} else if (node.children) {
			out += inline(node.children);
		} else if (node.text) {
			out += node.text;
		}
	}
	return out;
}

class Writer {
	readonly blocks: string[] = [];
	readonly unsupported: string[] = [];

	note(what: string): void {
		if (!this.unsupported.includes(what)) this.unsupported.push(what);
	}

	list(node: LexicalJsonNode, depth: number, lines: string[]): void {
		const ordered = node.listType === 'number' || node.tag === 'ol';
		let number = typeof node.start === 'number' ? node.start : 1;
		const indent = '\t'.repeat(depth);
		for (const item of node.children ?? []) {
			const children = item.children ?? [];
			const nested = children.filter(c => normalizeType(c.type) === 'list');
			const text = inline(children.filter(c => normalizeType(c.type) !== 'list'));
			if (text.trim() || nested.length === 0) {
				const marker = ordered ? `${number++}. ` : '- ';
				// Lines after a line break continue the item, indented under it
				const [first, ...rest] = text.split('\n');
				lines.push(`${indent}${marker}${first.trim()}`);
				for (const line of rest) lines.push(`${indent}${' '.repeat(marker.length)}${line.trim()}`);
			}
			for (const sub of nested) this.list(sub, depth + 1, lines);
		}
	}

	block(node: LexicalJsonNode): void {
		const type = normalizeType(node.type);
		switch (type) {
			case 'paragraph': {
				const text = inline(node.children).trim();
				if (text) this.blocks.push(text);
				return;
			}
			case 'heading': {
				const level = Number((node.tag ?? 'h2').replace(/\D/g, '')) || 2;
				this.blocks.push(`${'#'.repeat(level)} ${inline(node.children).replace(/\n/g, ' ').trim()}`);
				return;
			}
			case 'quote':
			case 'aside': {
				const parts = (node.children ?? []).some(c => c.children)
					? (node.children ?? []).map(c => (c.children ? inline(c.children) : inline([c])))
					: [inline(node.children)];
				const text = parts.join('\n').trim();
				if (text) this.blocks.push(text.split('\n').map(l => `> ${l.trim()}`).join('\n'));
				return;
			}
			case 'list': {
				const lines: string[] = [];
				this.list(node, 0, lines);
				if (lines.length) this.blocks.push(lines.join('\n'));
				return;
			}
			case 'image': {
				this.blocks.push(`![${node.alt ?? ''}](${node.src ?? ''})`);
				const caption = htmlText(node.caption ?? '');
				if (caption) {
					this.blocks.push(`*${caption}*`);
					this.note('image caption');
				}
				return;
			}
			case 'codeblock':
				this.blocks.push(`\`\`\`${node.language ?? ''}\n${node.code ?? ''}\n\`\`\``);
				return;
			case 'paywall':
				this.blocks.push('--members-only--');
				return;
			case 'horizontalrule':
				this.blocks.push('---');
				return;
			case 'gallery':
				for (const image of node.images ?? []) this.blocks.push(`![${image.alt ?? ''}](${image.src ?? ''})`);
				this.note('gallery card');
				return;
			case 'html':
				if (node.html?.trim()) this.blocks.push(node.html.trim());
				this.note('HTML card');
				return;
			default: {
				// Other Ghost cards: keep what a reader would need
				const url = node.url ?? node.metadata?.url ?? node.src;
				if (node.children) {
					const text = inline(node.children).trim();
					if (text) this.blocks.push(text);
				} else if (url) {
					const label = node.metadata?.title ?? node.title ?? url;
					this.blocks.push(`[${label}](${url})`);
				}
				this.note(`${type || 'unknown'} card`);
			}
		}
	}
}

/**
 * Convert a Ghost post (title + Lexical JSON) to a Markdown note body.
 * The title becomes the first H1, as markdown-to-lexical expects.
 */
export function lexicalToMarkdown(title: string, lexical: string | null | undefined): LexicalToMarkdownResult {
	const writer = new Writer();
	let children: LexicalJsonNode[] = [];
	try {
		children = (JSON.parse(lexical || '{}') as { root?: LexicalJsonNode }).root?.children ?? [];
	} catch {
		writer.note('unreadable Lexical content');
	}
	for (const node of children) writer.block(node);
	const body = writer.blocks.join('\n\n');
	return {
		markdown: `# ${title}\n\n${body}${body ? '\n' : ''}`,
		unsupported: writer.unsupported
	};
}

/**
 * Convert a Ghost post to a Markdown note body (title as the first H1).
 *
 * Reads the post's Lexical. Posts written in Ghost's legacy editor
 * (mobiledoc) have no Lexical until someone edits them in Ghost, so their
 * rendered HTML is converted instead; that conversion is listed in
 * `unsupported` because it can lose structure.
 */
export function ghostPostToMarkdown(post: { title: string; lexical?: string | null; html?: string | null }): LexicalToMarkdownResult {
	if (post.lexical) return lexicalToMarkdown(post.title, post.lexical);
	const body = htmlToMarkdown(post.html ?? '').trim();
	return {
		markdown: `# ${post.title}\n\n${body}${body ? '\n' : ''}`,
		unsupported: body ? ['content from the legacy ghost editor (converted from HTML)'] : []
	};
}
