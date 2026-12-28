import { App, TFile, Notice, normalizePath } from 'obsidian';
import { GhostAPIClient } from '../ghost/api-client';
import { GhostWriterSettings, GhostPost, GhostPostStatus, PostSyncState } from '../types';
import { GhostMetadata, parseGhostMetadata, extractContent, updateFrontmatterWithGhostId, updateFrontmatterWithGhostUrl, upsertFrontmatterKeys, upsertGhostMetadata, ghostPostFields, splitFrontmatter, joinFrontmatter } from '../frontmatter-parser';
import { extractTitle, generateSlug, normalizePaywallMarker } from '../converters/markdown-to-html';
import { markdownToLexical } from '../converters/markdown-to-lexical';
import { ghostPostToMarkdown } from '../converters/lexical-to-markdown';
import { contentHash } from './content-fingerprint';
import { syncFolderPath, isInSyncFolder } from './sync-folder';

/** What the user picked in the conflict modal. */
export type ConflictChoice = 'cancel' | 'overwrite-ghost' | 'overwrite-obsidian';

export interface SyncConflict {
	file: TFile;
	/** Post title in Ghost. */
	title: string;
	/** False when the plugin has no record of a previous sync of this post. */
	hasHistory: boolean;
}

export interface SyncOptions {
	/**
	 * Asks the user what to do when the post changed in Ghost. Only manual
	 * syncs pass it; without it (automatic syncs) the note is skipped.
	 */
	onConflict?: (conflict: SyncConflict) => Promise<ConflictChoice>;
	/**
	 * The user asked to sync this one note ("Sync current note to ghost",
	 * "Link note to ghost post"). Only then can the sync create a post,
	 * publish or schedule it, and send the email.
	 * Without it (periodic sync, "Sync with ghost", sync on save) the sync
	 * only updates posts the note is already linked to (it has an id) and
	 * never changes their status to published or scheduled.
	 */
	interactive?: boolean;
}

/**
 * - synced: note sent to Ghost
 * - pulled: note replaced with the Ghost version
 * - cancelled: user cancelled the conflict modal
 * - conflict: post changed in Ghost, automatic sync skipped the note
 * - unlinked: the note has no Ghost post yet; only an interactive sync creates one
 * - skipped: not a Ghost note, or prevent_sync
 * - failed: error
 */
export type SyncOutcome = 'synced' | 'pulled' | 'cancelled' | 'conflict' | 'unlinked' | 'skipped' | 'failed';

/**
 * True when the post content in Ghost changed since the plugin's last sync,
 * so sending the note would overwrite edits made in Ghost.
 *
 * - Ghost has the same content as the note: no conflict.
 * - No record of a previous sync: conflict (the contents differ and the
 *   plugin cannot tell which side changed).
 * - Same updated_at as after the last sync: Ghost did not change.
 * - Otherwise: conflict only if the content changed (a change to tags or
 *   status alone is not a conflict).
 */
export function ghostChangedSinceSync(post: GhostPost, state: PostSyncState | undefined, localHash: string): boolean {
	const ghostHash = contentHash(post.title, post.lexical);
	if (ghostHash === localHash) return false;
	if (!state?.contentHash) return true;
	if (state.updatedAt && post.updated_at === state.updatedAt) return false;
	return ghostHash !== state.contentHash;
}

/**
 * Tell the user which Ghost content the Markdown note cannot fully express.
 */
export function noticeUnsupported(path: string, unsupported: string[]): void {
	if (unsupported.length === 0) return;
	console.warn(`[Ghost Sync] ${path}: Markdown cannot fully express: ${unsupported.join(', ')}`);
	new Notice(`Check the note: ${unsupported.join(', ')} from ghost could not be fully converted to Markdown. Syncing the note back would change them in ghost.`, 10000);
}

const isLive = (status: GhostPostStatus | undefined): boolean => status === 'published' || status === 'scheduled';

/**
 * Status to send to Ghost.
 *
 * Ghost's status wins, unless the user changed the note's `published` field
 * since the last sync. Only live (published/scheduled) vs draft counts.
 * - Note and Ghost agree (both live or both draft): send what the note asks
 *   (for example a new schedule date).
 * - They disagree and the note changed since the last sync (the last sync
 *   left the post live and the note now asks for draft, or the reverse): a
 *   deliberate publish or unpublish. Send the note's status.
 * - They disagree and the note did not change, or there is no record of a
 *   last sync: the status changed in Ghost (publish button, unpublish,
 *   unschedule) and the note is stale. Keep Ghost's status
 *   (`status: undefined` = do not send it); `keptGhostStatus` tells the
 *   caller to write Ghost's status back to the note.
 */
export function resolveStatus(
	requested: GhostPostStatus,
	ghostStatus: GhostPostStatus | undefined,
	lastSyncedStatus: GhostPostStatus | undefined
): { status: GhostPostStatus | undefined; keptGhostStatus: boolean } {
	const noteLive = isLive(requested);
	if (ghostStatus === undefined || noteLive === isLive(ghostStatus)) {
		return { status: requested, keptGhostStatus: false };
	}
	const noteChanged = lastSyncedStatus !== undefined && isLive(lastSyncedStatus) !== noteLive;
	if (noteChanged) {
		return { status: requested, keptGhostStatus: false };
	}
	return { status: undefined, keptGhostStatus: true };
}

/**
 * Status to put in the request, from the status resolveStatus() chose.
 * - The same status Ghost already has: not sent by a non-interactive sync
 *   (nothing changes, and no email can go out).
 * - A change to published or scheduled: only an interactive sync sends it.
 *   A non-interactive sync keeps Ghost's status (`blockedPromotion`).
 * - A change to draft (the user unpublished in the note): sent.
 */
export function statusToSend(
	resolved: GhostPostStatus | undefined,
	ghostStatus: GhostPostStatus | undefined,
	interactive: boolean
): { status: GhostPostStatus | undefined; blockedPromotion: boolean } {
	if (resolved === undefined || interactive) return { status: resolved, blockedPromotion: false };
	if (resolved === ghostStatus) return { status: undefined, blockedPromotion: false };
	if (isLive(resolved)) return { status: undefined, blockedPromotion: true };
	return { status: resolved, blockedPromotion: false };
}

/**
 * Schedule date to send: only when it differs from the date Ghost has.
 */
export function scheduleDateToSend(publishedAt: string | undefined, ghostPublishedAt: string | null | undefined): string | undefined {
	if (!publishedAt) return undefined;
	if (ghostPublishedAt && new Date(ghostPublishedAt).getTime() === new Date(publishedAt).getTime()) return undefined;
	return publishedAt;
}

/**
 * Post fields that come from the note's properties.
 * An empty or missing property is not sent, so it never clears or changes
 * the value in Ghost. A value set in the note is sent.
 * A new post (`isNew`) gets the defaults: paid access and a slug from the title.
 */
export function notePostFields(metadata: GhostMetadata, title: string, isNew: boolean): Record<string, unknown> {
	const fields: Record<string, unknown> = {};
	const visibility = metadata.post_access ?? (isNew ? 'paid' : undefined);
	if (visibility) fields.visibility = visibility;
	if (metadata.featured !== undefined) fields.featured = metadata.featured;
	const slug = metadata.slug || (isNew ? generateSlug(title) : undefined);
	if (slug) fields.slug = slug;
	// Ghost's `excerpt` is read-only; the writable "Excerpt" field is `custom_excerpt`.
	if (metadata.excerpt) fields.custom_excerpt = metadata.excerpt;
	if (metadata.feature_image) fields.feature_image = metadata.feature_image;
	if (metadata.tags.length > 0) fields.tags = metadata.tags.map(name => ({ name }));
	return fields;
}

/**
 * Sync Engine - Handles synchronization from Obsidian to Ghost
 */
export class SyncEngine {
	private app: App;
	private settings: GhostWriterSettings;
	private ghostClient: GhostAPIClient;
	public onStatusChange?: (status: 'idle' | 'syncing' | 'success' | 'error', message?: string) => void;
	/** Saves the plugin data (sync state included). */
	public persistState?: () => Promise<void>;
	/** Vault-relative folder for copies of notes replaced by the Ghost version. */
	public backupDir?: string;

	constructor(app: App, settings: GhostWriterSettings, ghostClient: GhostAPIClient) {
		this.app = app;
		this.settings = settings;
		this.ghostClient = ghostClient;
	}

	/**
	 * Sync a single file to Ghost. Returns true when the note was sent.
	 * Without `options.onConflict`, a note whose post changed in Ghost is
	 * skipped with a notice.
	 */
	async syncFileToGhost(file: TFile, options: SyncOptions = {}): Promise<boolean> {
		const outcome = await this.syncFile(file, options);
		if (outcome === 'conflict') {
			new Notice(`Skipped "${file.basename}": the post changed in ghost since the last sync. Run "sync current note to ghost" on it to choose a version.`);
		}
		if (outcome === 'unlinked') {
			new Notice(`Skipped "${file.basename}": it has no ghost post yet. Run "sync current note to ghost" on it to create the post.`);
		}
		return outcome === 'synced';
	}

	/**
	 * Sync a single file to Ghost and tell what happened.
	 */
	async syncFile(file: TFile, options: SyncOptions = {}): Promise<SyncOutcome> {
		try {
			// Read file content
			const content = await this.app.vault.read(file);

			// Parse frontmatter - need to wait for cache to be ready
			let cache = this.app.metadataCache.getFileCache(file);

			// If cache is not ready, wait a bit
			if (!cache) {
				await new Promise(resolve => activeWindow.setTimeout(resolve, 100));
				cache = this.app.metadataCache.getFileCache(file);
			}

			if (!cache?.frontmatter) {
				// Silently skip files without frontmatter (not an error)
				return 'skipped';
			}

			// Extract Ghost metadata
			const metadata = parseGhostMetadata(cache.frontmatter, this.settings.yamlPrefix);
			if (!metadata) {
				// Silently skip files without Ghost properties (not an error)
				return 'skipped';
			}

			// Check if sync is disabled
			if (metadata.prevent_sync) {
				return 'skipped';
			}

			// Only a sync the user ran on this note creates a post
			if (!metadata.ghost_id && !options.interactive) {
				console.debug(`[Ghost Sync] Skipped ${file.path}: no Ghost post linked; run "Sync current note to ghost" to create it`);
				return 'unlinked';
			}

			// Log that we're starting sync
			console.debug(`[Ghost Sync] Starting sync for ${file.path}`);
			this.onStatusChange?.('syncing', 'Syncing...');

			// Extract markdown content (without frontmatter)
			const rawMarkdown = extractContent(content);
			const markdownContent = normalizePaywallMarker(rawMarkdown);
			console.debug('[Ghost Sync] Markdown content length:', markdownContent.length);
			console.debug('[Ghost Sync] Markdown preview:', markdownContent.substring(0, 200));

			// Convert to Lexical format (Ghost's editor format)
			const lexical = markdownToLexical(markdownContent);
			console.debug('[Ghost Sync] Lexical length:', lexical.length);
			console.debug('[Ghost Sync] Lexical preview:', lexical.substring(0, 200));

			// Extract title
			const title = extractTitle(markdownContent);
			console.debug('[Ghost Sync] Extracted title:', title);

			// Determine status based on g_published and g_published_at
			//
			// g_published_at is used ONLY for scheduling (future date). When a
			// scheduled post's date has passed, we do NOT re-send published_at so
			// Ghost preserves its actual publication timestamp instead of
			// overwriting it with the original scheduling date.
			//
			// Rules:
			//   g_published: false                         → draft (ignore g_published_at)
			//   g_published: true, no g_published_at       → publish now (no published_at sent)
			//   g_published: true, g_published_at in future → schedule (send published_at)
			//   g_published: true, g_published_at in past   → publish now (do NOT send
			//       published_at — let Ghost keep its real publication timestamp)
			// Ghost's status wins unless the note's field changed since the last sync: see resolveStatus().
			let status: GhostPostStatus = 'draft';
			let publishedAt: string | undefined;

			if (metadata.published) {
				if (metadata.published_at) {
					const scheduledDate = new Date(metadata.published_at);
					const now = new Date();

					if (scheduledDate > now) {
						// Future date → schedule the post
						status = 'scheduled';
						publishedAt = scheduledDate.toISOString();
						console.debug('[Ghost Sync] Scheduling post for:', publishedAt);
					} else {
						// Past date → scheduling window passed; publish now without
						// overwriting Ghost's real publication timestamp.
						status = 'published';
						publishedAt = undefined;
						console.debug('[Ghost Sync] Scheduled date is in the past — publishing now without custom published_at');
					}
				} else {
					// No scheduling date → publish immediately
					status = 'published';
					console.debug('[Ghost Sync] Publishing post immediately');
				}
			} else {
				// g_published is false, keep as draft regardless of date
				console.debug('[Ghost Sync] Keeping post as draft (g_published: false)');
			}

			// For an existing post, read Ghost's current state before deciding what to send
			const currentPost = metadata.ghost_id ? await this.ghostClient.getPost(metadata.ghost_id) : undefined;

			// Never overwrite edits made in Ghost without asking
			if (currentPost && metadata.ghost_id) {
				const state = this.settings.syncState[metadata.ghost_id];
				if (ghostChangedSinceSync(currentPost, state, contentHash(title, lexical))) {
					const conflict: SyncConflict = { file, title: currentPost.title, hasHistory: Boolean(state?.contentHash) };
					if (!options.onConflict) {
						console.warn(`[Ghost Sync] Skipped ${file.path}: post ${currentPost.id} changed in Ghost since the last sync`);
						this.onStatusChange?.('idle');
						return 'conflict';
					}
					const choice = await options.onConflict(conflict);
					console.debug(`[Ghost Sync] Conflict on ${file.path}: user chose ${choice}`);
					if (choice === 'cancel') {
						new Notice('Sync cancelled. The note and the ghost post did not change.');
						this.onStatusChange?.('idle');
						return 'cancelled';
					}
					if (choice === 'overwrite-obsidian') {
						await this.pullFromGhost(file, currentPost);
						this.onStatusChange?.('success', `Pulled: ${currentPost.title}`);
						return 'pulled';
					}
					// overwrite-ghost: continue and send the note
				}
			}
			const interactive = options.interactive === true;
			const resolved = resolveStatus(status, currentPost?.status, metadata.ghost_id ? this.settings.syncState[metadata.ghost_id]?.status : undefined);
			if (resolved.keptGhostStatus) {
				console.debug(`[Ghost Sync] Post is ${currentPost?.status} in Ghost and the note did not change its status; keeping Ghost's status`);
				publishedAt = undefined;
			}
			const sent = statusToSend(resolved.status, currentPost?.status, interactive);
			if (sent.blockedPromotion) {
				console.debug(`[Ghost Sync] ${file.path}: the note asks for ${resolved.status ?? ''}; automatic syncs never publish or schedule, keeping ${currentPost?.status ?? ''}`);
				publishedAt = undefined;
				new Notice(`"${title}" was not published or scheduled: only "sync current note to ghost" does that. The rest of the note was synced.`);
			}
			// Only a scheduled post takes a date; never re-send the date Ghost already has
			publishedAt = (sent.status ?? currentPost?.status) === 'scheduled'
				? scheduleDateToSend(publishedAt, currentPost?.published_at)
				: undefined;

			console.debug('[Ghost Sync] Final status:', sent.status ?? `${currentPost?.status} (kept)`);

			// Prepare Ghost post data. Empty or missing properties are not sent (see notePostFields).
			const postData: Record<string, unknown> = {
				title,
				lexical,
				...notePostFields(metadata, title, !metadata.ghost_id)
			};
			if (sent.status) {
				postData.status = sent.status;
			}

			// Add published_at only when scheduling (future date) to a new date.
			// Never sent for already-published posts to avoid overwriting Ghost's
			// real publication timestamp with the original scheduling date.
			if (publishedAt) {
				postData.published_at = publishedAt;
			}

			console.debug('[Ghost Sync] Post data to send:', {
				...postData,
				lexical: lexical.substring(0, 200) + '...',
				lexicalLength: lexical.length
			});

			// Scheduled/published posts go to site + email unless the note sets <prefix>email: false.
			// Only an interactive sync can send the email.
			const email = interactive && metadata.email && isLive(sent.status)
				? { newsletter: await this.ghostClient.getDefaultNewsletterSlug(), segment: 'all' }
				: undefined;

			// Check if this is an update or create
			let ghostPost: GhostPost;
			if (metadata.ghost_id) {
				// Update existing post
				console.debug(`[Ghost Sync] Updating post ${metadata.ghost_id}`);
				ghostPost = await this.ghostClient.updatePost(metadata.ghost_id, postData, email, currentPost);
				if (this.settings.showSyncNotifications) {
					new Notice(`Updated in ghost: ${title}`);
				}
				console.debug(`[Ghost Sync] Updated: ${title}`);
				console.debug('[Ghost Sync] Ghost returned post:', {
					id: ghostPost.id,
					title: ghostPost.title,
					htmlLength: ghostPost.html?.length || 0,
					lexicalLength: ghostPost.lexical?.length || 0
				});

				// Write back to the note what changed on the Ghost side
				const prefix = this.settings.yamlPrefix;
				const updates: Record<string, string> = {};
				if (!metadata.ghost_url) {
					const baseUrl = this.settings.ghostUrl.replace(/\/$/, '');
					updates[`${prefix}url`] = `${baseUrl}/ghost/#/editor/post/${metadata.ghost_id}`;
				}
				if (resolved.keptGhostStatus && isLive(ghostPost.status)) {
					// The note now says what Ghost has: published (or scheduled, with its date)
					updates[`${prefix}published`] = 'true';
					updates[`${prefix}published_at`] = `"${ghostPost.published_at ?? ''}"`;
				} else if (resolved.keptGhostStatus) {
					// Draft in Ghost: the note now says draft (its date is ignored for drafts)
					updates[`${prefix}published`] = 'false';
				}
				if (resolved.keptGhostStatus) {
					new Notice(`"${title}" is ${ghostPost.status} in ghost. Kept it ${ghostPost.status} and updated the note.`);
				}
				if (Object.keys(updates).length > 0) {
					await this.app.vault.process(file, current => upsertFrontmatterKeys(current, updates));
					console.debug('[Ghost Sync] Frontmatter updated from Ghost:', Object.keys(updates));
				}
			} else {
				// Create new post
				console.debug('[Ghost Sync] Creating new post');
				ghostPost = await this.ghostClient.createPost(postData, email);
				if (this.settings.showSyncNotifications) {
					new Notice(`Created in ghost: ${title}`);
				}
				console.debug(`[Ghost Sync] Created: ${title}`, ghostPost);

				// IMPORTANT: Don't trigger another sync by modifying the file immediately
				// Wait a bit to avoid the debounced sync from being called again
				const capturedGhostPost = ghostPost;
				activeWindow.setTimeout(() => {
					// Update file with Ghost ID, slug and editor URL
					const baseUrl = this.settings.ghostUrl.replace(/\/$/, '');
					const ghostEditorUrl = `${baseUrl}/ghost/#/editor/post/${capturedGhostPost.id}`;
					let updatedContent = updateFrontmatterWithGhostId(
						content,
						capturedGhostPost.id,
						capturedGhostPost.slug,
						this.settings.yamlPrefix
					);
					updatedContent = updateFrontmatterWithGhostUrl(updatedContent, ghostEditorUrl, this.settings.yamlPrefix);
					void this.app.vault.modify(file, updatedContent).then(() => {
						console.debug('[Ghost Sync] Frontmatter updated with Ghost ID and editor URL');
					}).catch((err: Error) => {
						console.error('[Ghost Sync] Failed to update frontmatter:', err);
					});
				}, 3000); // Wait 3 seconds (longer than debounce timeout)
			}

			// Update last sync time and what the plugin now knows about the post.
			// Hash what Ghost stored; fall back to what was sent if the response has no Lexical.
			this.settings.lastSync = Date.now();
			await this.recordSync(ghostPost, ghostPost.lexical ? undefined : lexical);

			this.onStatusChange?.('success', `Synced: ${title}`);
			return 'synced';
		} catch (error) {
			console.error(`[Ghost Sync] Error syncing ${file.path}:`, error);
			if (this.settings.showSyncNotifications) {
				new Notice(`Failed to sync ${file.name}: ${(error as Error).message}`);
			}
			this.onStatusChange?.('error', `Error: ${(error as Error).message}`);
			return 'failed';
		}
	}

	/**
	 * Remember the post as the plugin left it, to detect later edits in Ghost.
	 */
	private async recordSync(post: GhostPost, sentLexical?: string): Promise<void> {
		this.settings.syncState[post.id] = {
			status: post.status,
			updatedAt: post.updated_at,
			contentHash: contentHash(post.title, sentLexical ?? post.lexical)
		};
		await this.persistState?.();
	}

	/**
	 * Replace the note body with the Ghost version ("Overwrite Obsidian version").
	 * Saves a copy of the old note first, keeps the frontmatter and updates the
	 * Ghost fields in it.
	 */
	async pullFromGhost(file: TFile, post: GhostPost): Promise<void> {
		const oldContent = await this.app.vault.read(file);
		const backupPath = await this.backupNote(file, oldContent);
		const { markdown, unsupported } = ghostPostToMarkdown(post);
		const fields = ghostPostFields(post);

		await this.app.vault.process(file, current => {
			const withMetadata = upsertGhostMetadata(current, fields, this.settings.yamlPrefix);
			const parsed = splitFrontmatter(withMetadata);
			return parsed ? joinFrontmatter(parsed.raw, `\n${markdown}`) : markdown;
		});
		await this.recordSync(post);

		console.debug(`[Ghost Sync] Replaced ${file.path} with the Ghost version; old note saved to ${backupPath}`);
		new Notice(`Replaced the note with the ghost version. Old version saved to: ${backupPath}`, 10000);
		noticeUnsupported(file.path, unsupported);
	}

	/**
	 * Write a copy of a note to the backup folder. Returns its vault path.
	 */
	private async backupNote(file: TFile, content: string): Promise<string> {
		if (!this.backupDir) {
			throw new Error('No backup folder set; the note was not replaced');
		}
		const adapter = this.app.vault.adapter;
		const dir = normalizePath(this.backupDir);
		if (!(await adapter.exists(dir))) {
			await adapter.mkdir(dir);
		}
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		const path = normalizePath(`${dir}/${file.basename} ${stamp}.md`);
		await adapter.write(path, content);
		return path;
	}

	/**
	 * Sync all files in sync folder
	 */
	async syncAllFiles(): Promise<{ success: number; failed: number }> {
		const results = { success: 0, failed: 0 };
		const conflicts: string[] = [];
		const unlinked: string[] = [];

		try {
			// Get all files in sync folder ('' = the whole vault)
			const folder = syncFolderPath(this.settings.syncFolder);
			if (folder !== '' && !this.app.vault.getAbstractFileByPath(folder)) {
				new Notice(`Sync folder not found: ${this.settings.syncFolder}`);
				return results;
			}

			// Get all markdown files recursively
			const files = this.app.vault.getMarkdownFiles().filter(file =>
				isInSyncFolder(file.path, folder)
			);

			if (files.length === 0) {
				new Notice('No files to sync');
				return results;
			}

			new Notice(`Syncing ${files.length} file(s)...`);

			// Sync each file. Not interactive: only posts already linked are updated,
			// nothing is created, published or emailed, and no conflict modal opens
			// (a note whose post changed in Ghost is skipped).
			for (const file of files) {
				const outcome = await this.syncFile(file);
				if (outcome === 'synced') {
					results.success++;
				} else {
					results.failed++;
					if (outcome === 'conflict') conflicts.push(file.basename);
					if (outcome === 'unlinked') unlinked.push(file.basename);
				}
			}

			new Notice(`Sync complete: ${results.success} succeeded, ${results.failed} skipped/failed`);
			if (unlinked.length > 0) {
				console.debug(`[Ghost Sync] Skipped ${unlinked.length} note(s) with no Ghost post linked:`, unlinked);
				new Notice(`Skipped ${unlinked.length} note(s) with no ghost post yet. Run "sync current note to ghost" on a note to create its post.`, 10000);
			}
			if (conflicts.length > 0) {
				new Notice(`Skipped ${conflicts.length} note(s) whose post changed in ghost since the last sync: ${conflicts.join(', ')}. Run "sync current note to ghost" on each to choose a version.`, 15000);
			}
		} catch (error) {
			console.error('[Ghost Sync] Error in syncAllFiles:', error);
			new Notice(`Sync failed: ${(error as Error).message}`);
		}

		return results;
	}

	/**
	 * Ghost post id in a note's frontmatter (undefined if the note is not linked).
	 */
	linkedPostId(frontmatter: Record<string, unknown> | undefined): string | undefined {
		const value = frontmatter?.[`${this.settings.yamlPrefix}id`];
		return typeof value === 'string' || typeof value === 'number' ? String(value) || undefined : undefined;
	}

	/**
	 * Delete a Ghost post. Only call it after the user confirmed it.
	 */
	async deletePost(postId: string, noteName: string): Promise<void> {
		await this.ghostClient.deletePost(postId);
		delete this.settings.syncState[postId];
		await this.persistState?.();
		new Notice(`Deleted the ghost post of "${noteName}"`);
	}

	/**
	 * Check if file should be synced
	 */
	shouldSyncFile(file: TFile): boolean {
		// Must be in sync folder
		if (!isInSyncFolder(file.path, syncFolderPath(this.settings.syncFolder))) {
			return false;
		}

		// Must be markdown
		if (file.extension !== 'md') {
			return false;
		}

		return true;
	}
}
