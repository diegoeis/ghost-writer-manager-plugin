/**
 * Content fingerprint of a Ghost post body.
 *
 * Ghost stores the body as Lexical JSON, and its editor re-saves the same
 * content with different node names (`heading` → `extended-heading`, `text` →
 * `extended-text`), extra keys and split or merged text runs. A raw string
 * compare would flag every post as changed. The fingerprint keeps only what a
 * reader sees: block type, text with inline format and link URLs, image
 * sources and cards. The plugin's own Markdown → Lexical output and the
 * Lexical that Ghost returns for the same content give the same fingerprint.
 */

interface LexicalJsonNode {
	type?: string;
	text?: string;
	format?: number | string;
	url?: string;
	src?: string;
	code?: string;
	language?: string;
	html?: string;
	listType?: string;
	tag?: string;
	children?: LexicalJsonNode[];
}

/** Inline node types that hold text inside a block. */
const TEXT_TYPES = new Set(['text', 'extended-text']);

/** Ghost renames some nodes when its editor saves a post. */
function normalizeType(type: string | undefined): string {
	return (type ?? '').replace(/^extended-/, '');
}

function collapse(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/**
 * Inline text of a block. Adjacent runs with the same format merge, so a run
 * Ghost splits (or joins) does not change the result.
 */
function inlineText(nodes: LexicalJsonNode[]): string {
	const runs: Array<{ format: number; text: string }> = [];
	const push = (format: number, text: string) => {
		if (!text) return;
		const last = runs[runs.length - 1];
		if (last && last.format === format) last.text += text;
		else runs.push({ format, text });
	};
	const walk = (list: LexicalJsonNode[]) => {
		for (const node of list) {
			if (TEXT_TYPES.has(node.type ?? '')) {
				push(typeof node.format === 'number' ? node.format : 0, node.text ?? '');
			} else if (node.type === 'linebreak') {
				push(0, ' ');
			} else if (node.type === 'link') {
				push(-1, `[`);
				walk(node.children ?? []);
				push(-1, `](${node.url ?? ''})`);
			} else if (node.children) {
				walk(node.children);
			}
		}
	};
	walk(nodes);
	// Spaces at the edges of a formatted run count as plain text
	const render = (r: { format: number; text: string }): string => {
		if (r.format <= 0 || !r.text.trim()) return r.text;
		const lead = r.text.match(/^\s*/)?.[0] ?? '';
		const trail = r.text.match(/\s*$/)?.[0] ?? '';
		return `${lead}{${r.format}:${r.text.trim()}}${trail}`;
	};
	return collapse(runs.map(render).join(''));
}

function blocks(nodes: LexicalJsonNode[], depth: number, out: string[]): void {
	for (const node of nodes) {
		const type = normalizeType(node.type);
		switch (type) {
			case 'list':
				blocks(node.children ?? [], depth + 1, out);
				break;
			case 'listitem': {
				const children = node.children ?? [];
				// A nested list sits in its own listitem; its text is empty.
				const nested = children.filter(c => normalizeType(c.type) === 'list');
				const text = inlineText(children.filter(c => normalizeType(c.type) !== 'list'));
				if (text) out.push(`li${depth}|${text}`);
				blocks(nested, depth, out);
				break;
			}
			case 'image':
				out.push(`image|${node.src ?? ''}`);
				break;
			case 'codeblock':
				out.push(`code|${(node.code ?? '').trim()}`);
				break;
			case 'html':
				out.push(`html|${collapse(node.html ?? '')}`);
				break;
			case 'paywall':
			case 'horizontalrule':
				out.push(type);
				break;
			default: {
				const text = inlineText(node.children ?? []);
				// Empty paragraphs are spacing, not content.
				if (text) out.push(`${type}${node.tag ?? ''}|${text}`);
				else if (!['paragraph', 'heading', 'quote'].includes(type)) out.push(type);
			}
		}
	}
}

/**
 * Normalised, comparable text of a post: title plus body blocks.
 */
export function contentFingerprint(title: string, lexical: string | null | undefined): string {
	let rootChildren: LexicalJsonNode[] = [];
	try {
		const parsed = JSON.parse(lexical || '{}') as { root?: LexicalJsonNode };
		rootChildren = parsed.root?.children ?? [];
	} catch {
		rootChildren = [];
	}
	const out: string[] = [`title|${collapse(title)}`];
	blocks(rootChildren, 0, out);
	return out.join('\n');
}

/**
 * Short, stable hash of a string (cyrb53). Not cryptographic: it only tells
 * whether the content changed since the last sync.
 */
export function hashString(text: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Hash of the post content as Ghost stores it. */
export function contentHash(title: string, lexical: string | null | undefined): string {
	return hashString(contentFingerprint(title, lexical));
}
