import { App, TFile, Notice } from 'obsidian';
import { GhostAPIClient } from '../ghost/api-client';
import { GhostWriterSettings, GhostPost, GhostPostStatus } from '../types';
import { parseGhostMetadata, extractContent, updateFrontmatterWithGhostId, updateFrontmatterWithGhostUrl, upsertFrontmatterKeys } from '../frontmatter-parser';
import { extractTitle, generateSlug, normalizePaywallMarker } from '../converters/markdown-to-html';
import { markdownToLexical } from '../converters/markdown-to-lexical';

const isLive = (status: GhostPostStatus | undefined): boolean => status === 'published' || status === 'scheduled';

/**
 * Status to send to Ghost.
 *
 * The note's `published` field asks for draft, but Ghost has the post
 * published or scheduled. Two cases:
 * - The last sync left the post live, so the note said published then and
 *   the user changed it since: a deliberate unpublish. Send draft.
 * - Otherwise the post went live outside the plugin (for example with
 *   Ghost's publish button) and the note is stale: keep Ghost's status
 *   (`status: undefined` = do not send it) and `keptGhostStatus` tells the
 *   caller to write Ghost's status back to the note.
 */
export function resolveStatus(
	requested: GhostPostStatus,
	ghostStatus: GhostPostStatus | undefined,
	lastSyncedStatus: GhostPostStatus | undefined
): { status: GhostPostStatus | undefined; keptGhostStatus: boolean } {
	if (requested === 'draft' && isLive(ghostStatus) && !isLive(lastSyncedStatus)) {
		return { status: undefined, keptGhostStatus: true };
	}
	return { status: requested, keptGhostStatus: false };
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

	constructor(app: App, settings: GhostWriterSettings, ghostClient: GhostAPIClient) {
		this.app = app;
		this.settings = settings;
		this.ghostClient = ghostClient;
	}

	/**
	 * Sync a single file to Ghost
	 */
	async syncFileToGhost(file: TFile): Promise<boolean> {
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
				return false;
			}

			// Extract Ghost metadata
			const metadata = parseGhostMetadata(cache.frontmatter, this.settings.yamlPrefix);
			if (!metadata) {
				// Silently skip files without Ghost properties (not an error)
				return false;
			}

			// Check if sync is disabled
			if (metadata.prevent_sync) {
				return false;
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

			// Generate or use existing slug
			const slug = metadata.slug || generateSlug(title);
			console.debug('[Ghost Sync] Slug:', slug);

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
			// The sync never drops a live post to draft by itself: see resolveStatus().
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
			const resolved = resolveStatus(status, currentPost?.status, metadata.ghost_id ? this.settings.syncState[metadata.ghost_id]?.status : undefined);
			if (resolved.keptGhostStatus) {
				console.debug(`[Ghost Sync] Post is ${currentPost?.status} in Ghost and the note is stale; keeping Ghost's status`);
				publishedAt = undefined;
			}

			console.debug('[Ghost Sync] Final status:', resolved.status ?? `${currentPost?.status} (kept)`);

			// Prepare Ghost post data
			const postData: Record<string, unknown> = {
				title,
				lexical,
				visibility: metadata.post_access,
				featured: metadata.featured,
				slug
			};
			if (resolved.status) {
				postData.status = resolved.status;
			}

			// Add published_at only when scheduling (future date).
			// Never sent for already-published posts to avoid overwriting Ghost's
			// real publication timestamp with the original scheduling date.
			if (publishedAt) {
				postData.published_at = publishedAt;
			}

			// Add optional fields — send null to explicitly clear values in Ghost
			//
			// NOTE: Ghost's Admin API `excerpt` field is read-only/auto-generated
			// (a plain-text truncation of the post content) and is silently
			// ignored on create/update. The writable field — and the one shown
			// as "Excerpt" in Ghost's admin UI — is `custom_excerpt`.
			postData.custom_excerpt = metadata.excerpt || null;
			postData.feature_image = metadata.feature_image || null;
			if (metadata.tags.length > 0) {
				postData.tags = metadata.tags.map(name => ({ name }));
			}

			// Debug logging
			console.debug('[Ghost Sync] Post data to send:', {
				title,
				lexical: lexical.substring(0, 200) + '...',
				lexicalLength: lexical.length,
				custom_excerpt: metadata.excerpt,
				tags: metadata.tags,
				status,
				published_at: publishedAt,
				visibility: metadata.post_access,
				featured: metadata.featured,
				slug
			});

			// Scheduled/published posts go to site + email unless the note sets <prefix>email: false
			const email = metadata.email && isLive(resolved.status)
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
				if (resolved.keptGhostStatus) {
					// The note now says what Ghost has: published (or scheduled, with its date)
					updates[`${prefix}published`] = 'true';
					updates[`${prefix}published_at`] = `"${ghostPost.published_at ?? ''}"`;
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

			// Update last sync time and what the plugin now knows about the post
			this.settings.lastSync = Date.now();
			this.settings.syncState[ghostPost.id] = { status: ghostPost.status };
			await this.persistState?.();

			this.onStatusChange?.('success', `Synced: ${title}`);
			return true;
		} catch (error) {
			console.error(`[Ghost Sync] Error syncing ${file.path}:`, error);
			if (this.settings.showSyncNotifications) {
				new Notice(`Failed to sync ${file.name}: ${(error as Error).message}`);
			}
			this.onStatusChange?.('error', `Error: ${(error as Error).message}`);
			return false;
		}
	}

	/**
	 * Sync all files in sync folder
	 */
	async syncAllFiles(): Promise<{ success: number; failed: number }> {
		const results = { success: 0, failed: 0 };

		try {
			// Get all files in sync folder
			const syncFolder = this.app.vault.getAbstractFileByPath(this.settings.syncFolder);
			if (!syncFolder) {
				new Notice(`Sync folder not found: ${this.settings.syncFolder}`);
				return results;
			}

			// Get all markdown files recursively
			const files = this.app.vault.getMarkdownFiles().filter(file =>
				file.path.startsWith(this.settings.syncFolder)
			);

			if (files.length === 0) {
				new Notice('No files to sync');
				return results;
			}

			new Notice(`Syncing ${files.length} file(s)...`);

			// Sync each file
			for (const file of files) {
				const success = await this.syncFileToGhost(file);
				if (success) {
					results.success++;
				} else {
					results.failed++;
				}
			}

			new Notice(`Sync complete: ${results.success} succeeded, ${results.failed} skipped/failed`);
		} catch (error) {
			console.error('[Ghost Sync] Error in syncAllFiles:', error);
			new Notice(`Sync failed: ${(error as Error).message}`);
		}

		return results;
	}

	/**
	 * Delete the Ghost post associated with a deleted Obsidian note.
	 * Only acts if the file has a ghost_id in its frontmatter.
	 */
	async deletePostForFile(file: TFile): Promise<void> {
		const cache = this.app.metadataCache.getFileCache(file);
		const frontmatter = cache?.frontmatter;
		if (!frontmatter) return;

		const postId = frontmatter[`${this.settings.yamlPrefix}id`] as string | undefined;
		if (!postId) return;

		await this.ghostClient.deletePost(postId);
		delete this.settings.syncState[postId];
		await this.persistState?.();
		new Notice(`Post deletado no Ghost: "${file.basename}"`);
	}

	/**
	 * Check if file should be synced
	 */
	shouldSyncFile(file: TFile): boolean {
		// Must be in sync folder
		if (!file.path.startsWith(this.settings.syncFolder)) {
			return false;
		}

		// Must be markdown
		if (file.extension !== 'md') {
			return false;
		}

		return true;
	}
}
