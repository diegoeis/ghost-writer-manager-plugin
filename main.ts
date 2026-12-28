import { App, Plugin, PluginSettingTab, Setting, Notice, TFile, debounce, Modal, ButtonComponent } from 'obsidian';
import { GhostWriterSettings, DEFAULT_SETTINGS, GhostPost } from './src/types';
import { GhostAPIClient } from './src/ghost/api-client';
import { generateNewPostTemplate, addGhostPropertiesToContent } from './src/templates';
import { SyncEngine, noticeUnsupported } from './src/sync/sync-engine';
import { CalendarView, CALENDAR_VIEW_TYPE } from './src/views/calendar-view';
import { ImportFromGhostModal } from './src/modals/import-from-ghost-modal';
import { LinkToGhostModal } from './src/modals/link-to-ghost-modal';
import { SyncConflictModal } from './src/modals/sync-conflict-modal';
import { DeletePostModal } from './src/modals/delete-post-modal';
import { updateFrontmatterWithGhostUrl, updateFrontmatterWithGhostId, upsertGhostMetadata, splitFrontmatter, joinFrontmatter, upsertFrontmatterKeys, ghostPostFields } from './src/frontmatter-parser';
import { ghostPostToMarkdown } from './src/converters/lexical-to-markdown';
import { paywallDecorationPlugin, paywallDeduplicateExtension } from './src/editor/paywall-decoration';
import { syncFolderPath, isInSyncFolder, pathInSyncFolder } from './src/sync/sync-folder';

// ⚠️ IMPORTANT: Set to false before production build/release
// Development mode flag - enables auto-sync on file changes (2s debounce)
// Production mode - no sync on save; the periodic sync and the commands run the sync
const DEV_MODE = false;

export default class GhostWriterManagerPlugin extends Plugin {
	settings: GhostWriterSettings;
	ghostClient: GhostAPIClient;
	syncEngine: SyncEngine;
	private syncDebounced?: (file: TFile) => void;
	private statusBarItem: HTMLElement;
	private periodicSyncInterval: number;
	/** Linked notes deleted in the last moments, waiting for the delete confirmation. */
	private pendingDeletes: Array<{ postId: string; name: string }> = [];
	private confirmDeletesDebounced?: () => void;

	async onload() {
		await this.loadSettings();

		// Get API key from secure keychain
		const apiKey = this.loadApiKey();

		// Initialize Ghost API client
		this.ghostClient = new GhostAPIClient(
			this.settings.ghostUrl,
			apiKey,
			this.app
		);

		// Initialize sync engine
		this.syncEngine = new SyncEngine(this.app, this.settings, this.ghostClient);
		// Sync state lives in data.json; save it without restarting the periodic sync
		this.syncEngine.persistState = () => this.saveData(this.settings);
		// Copies of notes replaced by "Overwrite Obsidian version" (outside the vault's notes, never synced)
		this.syncEngine.backupDir = `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/backups`;

		// Connect sync engine to status bar
		this.syncEngine.onStatusChange = (status, message) => {
			this.updateStatusBar(status, message);
		};

		// Development mode: Enable auto-sync on file changes with debounce
		if (DEV_MODE) {
			console.debug('[Ghost] DEV_MODE enabled: Auto-sync on file changes (2s debounce)');
			this.syncDebounced = debounce(
				async (file: TFile) => {
					if (this.syncEngine.shouldSyncFile(file)) {
						await this.syncEngine.syncFileToGhost(file);
					}
				},
				2000,
				true  // Reset timer on each change
			);

			// Watch for file modifications in dev mode
			this.registerEvent(
				this.app.vault.on('modify', (file) => {
					if (file instanceof TFile && this.syncDebounced) {
						this.syncDebounced(file);
					}
				})
			);
		}

		// Watch for note deletions: ask before deleting the Ghost post of a linked note.
		// The metadata cache event carries the deleted note's last frontmatter;
		// the vault 'delete' event fires after the cache has already forgotten it.
		this.registerEvent(
			this.app.metadataCache.on('deleted', (file, prevCache) => {
				if (!(file instanceof TFile)) return;
				if (!isInSyncFolder(file.path, syncFolderPath(this.settings.syncFolder))) return;
				if (file.extension !== 'md') return;
				const postId = this.syncEngine.linkedPostId(prevCache?.frontmatter);
				if (!postId) return;
				this.pendingDeletes.push({ postId, name: file.basename });
				this.confirmDeletesDebounced?.();
			})
		);
		this.confirmDeletesDebounced = debounce(() => { void this.confirmPendingDeletes(); }, 500, true);

		// Add status bar item
		this.statusBarItem = this.addStatusBarItem();
		this.updateStatusBar('idle');

		// Setup periodic sync
		void this.setupPeriodicSync();

		// Register editorial calendar view
		this.registerView(
			CALENDAR_VIEW_TYPE,
			(leaf) => new CalendarView(leaf, this.settings, this.ghostClient)
		);

		// Ribbon icon to open editorial calendar
		this.addRibbonIcon('calendar-days', 'Open ghost editorial calendar', () => {
			void this.activateCalendarView();
		});

		// Register editor extensions for --members-only-- line decoration and deduplication
		this.registerEditorExtension([paywallDecorationPlugin, paywallDeduplicateExtension]);

		// Add settings tab
		this.addSettingTab(new GhostWriterSettingTab(this.app, this));

		// Add command to open editorial calendar
		this.addCommand({
			id: 'open-editorial-calendar',
			name: 'Open editorial calendar',
			callback: () => { void this.activateCalendarView(); }
		});

		// Sync every linked note in the sync folder (updates only: creates, publishes and emails nothing)
		this.addCommand({
			id: 'sync-ghost-posts',
			name: 'Sync with ghost',
			callback: async () => {
				await this.syncWithGhost();
			}
		});

		// Add command to test connection
		this.addCommand({
			id: 'test-ghost-connection',
			name: 'Test ghost connection',
			callback: async () => {
				await this.testGhostConnection();
			}
		});

		// Add command to create new Ghost post
		this.addCommand({
			id: 'create-new-ghost-post',
			name: 'Create new ghost post',
			callback: async () => {
				await this.createNewGhostPost();
			}
		});

		// Add command to add Ghost properties to current note
		this.addCommand({
			id: 'add-ghost-properties',
			name: 'Add ghost properties to current note',
			editorCallback: (_editor, view) => {
				void this.addGhostPropertiesToCurrentNote(view.file);
			}
		});

		// Add command to sync current note
		this.addCommand({
			id: 'sync-current-note',
			name: 'Sync current note to ghost',
			editorCallback: (_editor, view) => {
				void this.syncCurrentNote(view.file);
			}
		});

		// Add command to import a Ghost post as a new note
		this.addCommand({
			id: 'import-post-from-ghost',
			name: 'Import post from ghost',
			callback: () => { this.openImportFromGhostModal(); }
		});

		// Add command to link an existing note to an existing Ghost post
		this.addCommand({
			id: 'link-note-to-ghost',
			name: 'Link note to ghost post',
			callback: () => { this.openLinkToGhostModal(); }
		});

		// Add command to insert the paywall marker at the cursor
		this.addCommand({
			id: 'insert-paywall-marker',
			name: 'Insert paywall marker (members-only)',
			editorCallback: (editor) => {
				const cursor = editor.getCursor();
				const line = editor.getLine(cursor.line);
				const prefix = line.length > 0 ? '\n\n' : '';
				const suffix = '\n\n';
				editor.replaceRange(`${prefix}--members-only--${suffix}`, cursor);
			}
		});

		// Add debug command to check file properties
		this.addCommand({
			id: 'debug-ghost-properties',
			name: 'Debug: show ghost properties in current note',
			editorCallback: (_editor, view) => {
				if (!view.file) {
					new Notice('No active file');
					return;
				}

				const cache = this.app.metadataCache.getFileCache(view.file);
				if (!cache?.frontmatter) {
					new Notice('No frontmatter found');
					console.debug('[Ghost Debug] No frontmatter');
					return;
				}

				console.debug('[Ghost Debug] Frontmatter:', cache.frontmatter);
				console.debug('[Ghost Debug] YAML prefix:', this.settings.yamlPrefix);

				const ghostKeys = Object.keys(cache.frontmatter).filter(key =>
					key.startsWith(this.settings.yamlPrefix)
				);

				if (ghostKeys.length === 0) {
					new Notice(`No properties with prefix "${this.settings.yamlPrefix}" found`);
					console.debug('[Ghost Debug] Available keys:', Object.keys(cache.frontmatter));
				} else {
					new Notice(`Found ${ghostKeys.length} Ghost properties`);
					console.debug('[Ghost Debug] Ghost properties:', ghostKeys);
				}
			}
		});

		// Add debug command to test JWT token
		this.addCommand({
			id: 'debug-test-jwt',
			name: 'Debug: test JWT token generation',
			callback: async () => {
				const apiKey = this.loadApiKey();
				if (!this.settings.ghostUrl || !apiKey) {
					new Notice('Please configure ghost URL and admin API key first');
					return;
				}

				try {
					console.debug('[Ghost Debug] Testing JWT generation...');
					console.debug('[Ghost Debug] Ghost URL:', this.settings.ghostUrl);
					console.debug('[Ghost Debug] API key format:', apiKey.includes(':') ? 'Valid (contains :)' : 'Invalid (missing :)');

					// Test connection which will generate and use a JWT
					const result = await this.ghostClient.testConnection();
					if (result) {
						new Notice('JWT generation successful! Connection works.');
						console.debug('[Ghost Debug] JWT and connection working');
					} else {
						new Notice('Connection failed - check console for details');
						console.debug('[Ghost Debug] Connection failed');
					}
				} catch (error) {
					console.error('[Ghost Debug] Error:', error);
					new Notice(`Error: ${(error as Error).message}`);
				}
			}
		});

		// Add debug command to show file content and metadata
		this.addCommand({
			id: 'debug-show-file-data',
			name: 'Debug: show file content and metadata',
			editorCallback: (_editor, view) => {
				const file = view.file;
				if (!file) {
					new Notice('No active file');
					return;
				}

				void this.app.vault.read(file).then((content) => {
					const cache = this.app.metadataCache.getFileCache(file);

					console.debug('[Ghost Debug] ===== FILE DEBUG =====');
					console.debug('[Ghost Debug] File path:', file.path);
					console.debug('[Ghost Debug] File content:', content);
					console.debug('[Ghost Debug] Frontmatter:', cache?.frontmatter);
					console.debug('[Ghost Debug] Content length:', content.length);
					console.debug('[Ghost Debug] ===== END DEBUG =====');

					new Notice('File data logged to console');
				}).catch((error: Error) => {
					console.error('[Ghost Debug] Error reading file:', error);
					new Notice(`Error reading file: ${error.message}`);
				});
			}
		});

		this.addCommand({
			id: 'schedule-current-note',
			name: 'Schedule current note',
			editorCheckCallback: (checking, _editor, ctx) => {
				if (ctx.file) {
					if (!checking) void this.scheduleCurrentNote(ctx.file);
					return true;
				}
				return false;
			}
		});
	}

	/**
	 * Ask whether to delete the Ghost post of a deleted note. Keep is the default.
	 * When several linked notes go at once (folder or batch delete), or the app is
	 * not visible, no modal can ask about each one: all the posts are kept.
	 */
	private async confirmPendingDeletes(): Promise<void> {
		const batch = this.pendingDeletes.splice(0);
		if (batch.length === 0) return;
		if (batch.length > 1 || activeDocument.visibilityState !== 'visible') {
			console.debug('[Ghost] Notes deleted without confirmation; kept their Ghost posts:', batch.map(b => b.name));
			new Notice(`Kept ${batch.length} ghost post(s) of the deleted note(s). Delete them in ghost if you want them gone.`, 10000);
			return;
		}
		const { postId, name } = batch[0];
		const confirmed = await new DeletePostModal(this.app, name).confirm();
		if (!confirmed) {
			console.debug(`[Ghost] Kept Ghost post ${postId} of deleted note ${name}`);
			return;
		}
		try {
			await this.syncEngine.deletePost(postId, name);
		} catch (error) {
			new Notice(`Failed to delete the ghost post: ${(error as Error).message}`);
		}
	}

	async activateCalendarView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(CALENDAR_VIEW_TYPE);
		if (existing.length > 0) {
			void this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		await leaf.setViewState({ type: CALENDAR_VIEW_TYPE, active: true });
		void this.app.workspace.revealLeaf(leaf);
	}

	onunload() {
		// Clear periodic sync interval
		if (this.periodicSyncInterval) {
			window.clearInterval(this.periodicSyncInterval);
		}
	}

	setupPeriodicSync() {
		// Clear existing interval if any
		if (this.periodicSyncInterval) {
			window.clearInterval(this.periodicSyncInterval);
		}

		// Only setup periodic sync if credentials are configured
		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			return;
		}

		// Convert minutes to milliseconds
		const intervalMs = this.settings.syncInterval * 60 * 1000;

		console.debug(`[Ghost Sync] Setting up periodic sync every ${this.settings.syncInterval} minutes`);

		// Setup periodic sync
		this.periodicSyncInterval = window.setInterval(() => {
			console.debug('[Ghost Sync] Running periodic sync...');
			void this.syncEngine.syncAllFiles();
		}, intervalMs);
	}

	updateStatusBar(status: 'idle' | 'syncing' | 'success' | 'error', message?: string) {
		const icons = {
			idle: '⚪',
			syncing: '🔄',
			success: '✅',
			error: '❌'
		};

		const texts = {
			idle: 'Ghost: Ready',
			syncing: 'Ghost: Syncing...',
			success: 'Ghost: Synced',
			error: 'Ghost: Error'
		};

		this.statusBarItem.setText(`${icons[status]} ${message || texts[status]}`);

		// Auto-reset to idle after success/error
		if (status === 'success' || status === 'error') {
			activeWindow.setTimeout(() => this.updateStatusBar('idle'), 3000);
		}
	}

	async loadSettings() {
		const savedData = await this.loadData() as Partial<GhostWriterSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, savedData);
		// Own copy: never mutate the shared DEFAULT_SETTINGS object
		this.settings.syncState = { ...(savedData?.syncState ?? {}) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
		// Restart periodic sync with new settings
		void this.setupPeriodicSync();
	}

	/**
	 * Load Ghost Admin API Key from Obsidian Secrets
	 */
	loadApiKey(): string {
		if (!this.settings.ghostApiKeySecretName) {
			console.warn('[Ghost] No secret name configured');
			return '';
		}

		console.debug('[Ghost] Attempting to load secret:', this.settings.ghostApiKeySecretName);

		try {
			// Use the correct API: app.secretStorage.getSecret()
			if (!this.app.secretStorage) {
				console.error('[Ghost] app.secretStorage is not available. Obsidian version may be too old.');
				new Notice('Obsidian secrets API not available. Please update Obsidian to the latest version.');
				return '';
			}

			const apiKey = this.app.secretStorage.getSecret(this.settings.ghostApiKeySecretName);

			if (!apiKey) {
				console.error('[Ghost] Secret not found or empty:', this.settings.ghostApiKeySecretName);
				new Notice(`Secret "${this.settings.ghostApiKeySecretName}" not found in Keychain. Please create it in settings → Keychain.`);
				return '';
			}

			console.debug('[Ghost] Successfully loaded secret (length:', apiKey.length, ')');

			// Always keep the ghost client in sync with the current credentials
			// so that any command invoked after plugin load uses the latest key.
			// Guard: ghostClient may not exist yet when loadApiKey() is called
			// during onload() before the client is instantiated.
			this.ghostClient?.updateCredentials(this.settings.ghostUrl, apiKey);

			return apiKey;
		} catch (error) {
			console.error('[Ghost] Error loading API key from secrets:', error);
			new Notice(`Error loading secret: ${(error as Error).message}`);
			return '';
		}
	}

	async testGhostConnection(): Promise<void> {
		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			new Notice('Please configure ghost URL and admin API key first');
			return;
		}

		try {
			const isValid = await this.ghostClient.testConnection();
			if (isValid) {
				new Notice('Successfully connected to ghost!');
			} else {
				new Notice('Failed to connect to ghost. Please check your credentials.');
			}
		} catch (error) {
			console.error('Ghost connection test failed:', error);
			new Notice(`Connection failed: ${(error as Error).message}`);
		}
	}

	async syncWithGhost(): Promise<void> {
		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			new Notice('Please configure ghost URL and admin API key first');
			return;
		}

		try {
			await this.syncEngine.syncAllFiles();
		} catch (error) {
			console.error('Sync failed:', error);
			new Notice(`Sync failed: ${(error as Error).message}`);
		}
	}

	async createNewGhostPost(): Promise<void> {
		try {
			// Ensure sync folder exists
			const folder = await this.ensureSyncFolder();

			// Generate unique filename
			const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
			const fileName = `ghost-post-${timestamp}.md`;
			const filePath = pathInSyncFolder(folder, fileName);

			// Generate content with Ghost properties
			const content = generateNewPostTemplate(this.settings);

			// Create the file
			const file = await this.app.vault.create(filePath, content);

			// Open the file
			const leaf = this.app.workspace.getLeaf(false);
			await leaf.openFile(file);

			new Notice('New ghost post created!');
		} catch (error) {
			console.error('Error creating new Ghost post:', error);
			new Notice(`Failed to create new post: ${(error as Error).message}`);
		}
	}

	/**
	 * Open the "Import post from Ghost" modal and handle the import.
	 * Creates a new note in the sync folder with the post content and YAML.
	 */
	openImportFromGhostModal(): void {
		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			new Notice('Please configure ghost URL and admin API key first');
			return;
		}

		new ImportFromGhostModal(
			this.app,
			this.ghostClient,
			this.settings,
			async (post: GhostPost, ghostUrl: string) => {
				await this.importPostAsNote(post, ghostUrl);
			}
		).open();
	}

	/**
	 * Create a new Obsidian note from a fetched Ghost post.
	 */
	private async importPostAsNote(post: GhostPost, ghostUrl: string): Promise<void> {
		try {
			const prefix = this.settings.yamlPrefix;

			// Ensure sync folder exists
			const folder = await this.ensureSyncFolder();

			// Build YAML frontmatter from Ghost post data (same fields as link and overwrite Obsidian version)
			const fields: Record<string, string> = {
				...ghostPostFields(post),
				prevent_sync: 'false',
				id: post.id,
				url: ghostUrl
			};
			const frontmatter = Object.entries(fields).map(([key, value]) => `${prefix}${key}: ${value}`).join('\n');

			// Use the post title as the note title/filename
			const title = post.title || 'Untitled Post';
			const safeFileName = title.replace(/[\\/:*?"<>|]/g, '-').trim();
			const filePath = pathInSyncFolder(folder, `${safeFileName}.md`);

			// Convert the post (Lexical) to Markdown for the note body: title as H1, then the body
			const { markdown, unsupported } = ghostPostToMarkdown({ ...post, title });
			const content = `---\n${frontmatter}\n---\n\n${markdown}`;

			// Avoid overwriting an existing file
			let finalPath = filePath;
			if (this.app.vault.getAbstractFileByPath(filePath)) {
				const ts = Date.now();
				finalPath = pathInSyncFolder(folder, `${safeFileName}-${ts}.md`);
			}

			const file = await this.app.vault.create(finalPath, content);

			// Open the new note
			const leaf = this.app.workspace.getLeaf(false);
			await leaf.openFile(file);

			new Notice(`Imported: "${title}"`);
			noticeUnsupported(file.path, unsupported);
		} catch (error) {
			console.error('[Ghost Import] Error importing post:', error);
			new Notice(`Failed to import post: ${(error as Error).message}`);
		}
	}

	/**
	 * Open the "Link note to Ghost post" modal and handle the linking.
	 */
	openLinkToGhostModal(): void {
		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			new Notice('Please configure ghost URL and admin API key first');
			return;
		}

		new LinkToGhostModal(
			this.app,
			this.ghostClient,
			this.settings,
			async ({ ghostPost, obsidianFile, source, ghostUrl }) => {
				await this.linkNoteToGhostPost(ghostPost, obsidianFile, source, ghostUrl);
			}
		).open();
	}

	/**
	 * Perform the actual linking between a Ghost post and an Obsidian note.
	 * The chosen source overwrites the destination.
	 */
	private async linkNoteToGhostPost(
		post: GhostPost,
		file: TFile,
		source: 'ghost' | 'obsidian',
		ghostUrl: string
	): Promise<void> {
		try {
			const prefix = this.settings.yamlPrefix;

			if (source === 'ghost') {
				// Ghost → Obsidian: upsert Ghost metadata into existing frontmatter.
				// All non-Ghost keys the user already has are preserved.
				const ghostFields: Record<string, string> = {
					...ghostPostFields(post),
					prevent_sync: 'false',
					id: post.id,
					url: ghostUrl
				};

				let content = await this.app.vault.read(file);
				content = upsertGhostMetadata(content, ghostFields, prefix);

				// Replace the note body with the Ghost post content (Lexical → Markdown).
				// We keep the frontmatter intact and only overwrite the body.
				const title = post.title || 'Untitled Post';
				const { markdown, unsupported } = ghostPostToMarkdown({ ...post, title });
				const parsed = splitFrontmatter(content);

				// Rebuild: frontmatter + title heading + converted body from Ghost
				// (no frontmatter block shouldn't happen after upsert, but be safe)
				content = parsed ? joinFrontmatter(parsed.raw, `\n${markdown}`) : markdown;

				await this.app.vault.modify(file, content);
				noticeUnsupported(file.path, unsupported);

				// Move to sync folder if necessary
				await this.ensureInSyncFolder(file);

				new Notice(`Linked and updated note from Ghost: "${title}"`);
			} else {
				// Obsidian → Ghost: update note's YAML with Ghost metadata, then sync
				let content = await this.app.vault.read(file);

				// Add Ghost properties if missing, and set the ghost_id + ghost_url
				content = addGhostPropertiesToContent(content, this.settings);
				content = updateFrontmatterWithGhostId(content, post.id, post.slug, prefix);
				content = updateFrontmatterWithGhostUrl(content, ghostUrl, prefix);

				await this.app.vault.modify(file, content);

				// Move to sync folder if necessary
				const movedFile = await this.ensureInSyncFolder(file);

				// Sync the note to Ghost (overwrites Ghost post): the user already chose Obsidian as the source
				await this.syncEngine.syncFileToGhost(movedFile, { interactive: true, onConflict: () => Promise.resolve('overwrite-ghost') });

				new Notice(`Linked and synced note to Ghost: "${file.basename}"`);
			}
		} catch (error) {
			console.error('[Ghost Link] Error linking note:', error);
			new Notice(`Failed to link note: ${(error as Error).message}`);
		}
	}

	/**
	 * Create the sync folder if it does not exist. Returns its vault path
	 * ('' = the vault root, which always exists).
	 */
	private async ensureSyncFolder(): Promise<string> {
		const folder = syncFolderPath(this.settings.syncFolder);
		if (folder !== '' && !this.app.vault.getAbstractFileByPath(folder)) {
			await this.app.vault.createFolder(folder);
		}
		return folder;
	}

	/**
	 * Ensure a file is inside the configured sync folder (at any depth).
	 * Moves it to the top of the sync folder if it isn't. Returns the file.
	 */
	private async ensureInSyncFolder(file: TFile): Promise<TFile> {
		if (isInSyncFolder(file.path, syncFolderPath(this.settings.syncFolder))) {
			return file; // Already in the right place
		}

		const folder = await this.ensureSyncFolder();
		const newPath = pathInSyncFolder(folder, file.name);
		await this.app.fileManager.renameFile(file, newPath);

		const movedFile = this.app.vault.getFileByPath(newPath);
		if (!movedFile) {
			throw new Error('Failed to move file to sync folder.');
		}
		new Notice(`Moved note to sync folder: ${folder}`);
		return movedFile;
	}

	async syncCurrentNote(file: TFile | null): Promise<void> {
		if (!file) {
			new Notice('No active file');
			return;
		}

		// Check credentials
		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			new Notice('Please configure ghost URL and admin API key first');
			return;
		}

		// Check if file has Ghost frontmatter — add properties automatically if missing
		let cache = this.app.metadataCache.getFileCache(file);
		const hasGhostProps = cache?.frontmatter && Object.keys(cache.frontmatter).some(key =>
			key.startsWith(this.settings.yamlPrefix)
		);

		if (!hasGhostProps) {
			const content = await this.app.vault.read(file);
			const newContent = addGhostPropertiesToContent(content, this.settings);
			await this.app.vault.modify(file, newContent);
			new Notice('Ghost properties added. Syncing…');
			// Wait for metadata cache to update before proceeding
			await new Promise(resolve => activeWindow.setTimeout(resolve, 300));
			cache = this.app.metadataCache.getFileCache(file);
		}

		// Check prevent_sync flag (falls back to the deprecated no_sync key for older notes)
		const preventSyncKey = `${this.settings.yamlPrefix}prevent_sync`;
		const legacyNoSyncKey = `${this.settings.yamlPrefix}no_sync`;
		const preventSyncValue: unknown = cache?.frontmatter?.[preventSyncKey] ?? cache?.frontmatter?.[legacyNoSyncKey];
		if (preventSyncValue === true || preventSyncValue === 'true') {
			new Notice('Sync is disabled for this note (prevent_sync: true).');
			return;
		}

		// Check if file is in sync folder — move it if needed
		let targetFile: TFile;
		try {
			targetFile = await this.ensureInSyncFolder(file);
		} catch (error) {
			new Notice((error as Error).message);
			return;
		}

		// Run sync with user feedback. If the post changed in Ghost, ask which version wins.
		new Notice(`Syncing "${targetFile.basename}"…`);
		const outcome = await this.syncEngine.syncFile(targetFile, {
			interactive: true,
			onConflict: ({ title, hasHistory }) => new SyncConflictModal(this.app, title, hasHistory).choose()
		});

		if (outcome === 'failed' || outcome === 'skipped') {
			new Notice(`Sync failed for "${targetFile.basename}". Check the console for details.`);
		}
	}

	async addGhostPropertiesToCurrentNote(file: TFile | null): Promise<void> {
		if (!file) {
			new Notice('No active file');
			return;
		}

		try {
			// Read current content
			const content = await this.app.vault.read(file);

			// Add Ghost properties (will add only missing ones)
			const newContent = addGhostPropertiesToContent(content, this.settings);

			// Check if anything was added
			if (newContent === content) {
				new Notice('This note already has all ghost properties');
				return;
			}

			// Write back to file
			await this.app.vault.modify(file, newContent);

			new Notice('Ghost properties added! This note will now sync with ghost.');

			// Move file to sync folder if not already there
			await this.ensureInSyncFolder(file);
		} catch (error) {
			console.error('Error adding Ghost properties:', error);
			new Notice(`Failed to add Ghost properties: ${(error as Error).message}`);
		}
	}

	async scheduleCurrentNote(file: TFile | null): Promise<void> {
		if (!file) {
			new Notice('No active file');
			return;
		}

		const apiKey = this.loadApiKey();
		if (!this.settings.ghostUrl || !apiKey) {
			new Notice('Please configure ghost URL and admin API key first');
			return;
		}

		// Respect prevent_sync — scheduling a note that opted out of sync makes no sense.
		let cache = this.app.metadataCache.getFileCache(file);
		const preventSyncKey = `${this.settings.yamlPrefix}prevent_sync`;
		const legacyNoSyncKey = `${this.settings.yamlPrefix}no_sync`;
		const preventSyncValue: unknown = cache?.frontmatter?.[preventSyncKey] ?? cache?.frontmatter?.[legacyNoSyncKey];
		if (preventSyncValue === true || preventSyncValue === 'true') {
			new Notice('Sync is disabled for this note (prevent_sync: true).');
			return;
		}

		// If the post hasn't been created in Ghost yet (no ghost_id in frontmatter),
		// sync it first so there is something to schedule.
		const idKey = `${this.settings.yamlPrefix}id`;
		if (!cache?.frontmatter?.[idKey]) {
			new Notice('Post not yet in ghost — syncing first…');
			await this.syncCurrentNote(file);

			// The sync engine writes the new ghost_id back to frontmatter a few
			// seconds after creating the post (to avoid retriggering auto-sync).
			// Poll briefly for it to land before continuing.
			for (let i = 0; i < 20; i++) {
				cache = this.app.metadataCache.getFileCache(file);
				if (cache?.frontmatter?.[idKey]) break;
				await new Promise(resolve => activeWindow.setTimeout(resolve, 300));
			}

			if (!cache?.frontmatter?.[idKey]) {
				new Notice('Could not confirm the post was created in ghost. Try scheduling again.');
				return;
			}
		}

		// Fetch the last post that is already scheduled in Ghost — the new post
		// must be slotted in after it, respecting the configured interval.
		// Exclude this note's own post: when rescheduling an already scheduled
		// post it would otherwise be used as its own anchor, pushing the new
		// date one interval past its current date.
		let lastScheduled: GhostPost | undefined;
		const ownId = String(cache?.frontmatter?.[idKey] ?? '');
		try {
			const posts = await this.ghostClient.getPosts(
				ownId ? `status:scheduled+id:-'${ownId}'` : 'status:scheduled',
				1,
				'published_at desc'
			);
			lastScheduled = posts[0];
		} catch (error) {
			new Notice(`Failed to fetch posts from Ghost: ${(error as Error).message}`);
			return;
		}

		// Calculate the new scheduled date: interval days after the last
		// scheduled post, or interval days from now if nothing is scheduled yet.
		// Never let it fall in the past (e.g. if the last "scheduled" post's
		// date has already elapsed).
		const now = new Date();
		const anchor = lastScheduled?.published_at && new Date(lastScheduled.published_at) > now
			? new Date(lastScheduled.published_at)
			: now;
		const base = new Date(anchor);
		base.setDate(base.getDate() + this.settings.schedulingIntervalDays);

		const [hh, mm] = this.settings.defaultPublishTime.split(':').map(Number);
		base.setUTCHours(hh, mm, 0, 0);

		const newIso = base.toISOString();
		const newDateLabel = base.toLocaleString();

		// Read current frontmatter to check for existing date
		const content = await this.app.vault.read(file);
		cache = this.app.metadataCache.getFileCache(file);
		const existingDate = cache?.frontmatter?.[`${this.settings.yamlPrefix}published_at`] as string | undefined;

		const applyDate = async (): Promise<void> => {
			const updated = upsertFrontmatterKeys(content, {
				[`${this.settings.yamlPrefix}published_at`]: newIso,
				[`${this.settings.yamlPrefix}published`]: 'true',
			});
			await this.app.vault.modify(file, updated);

			// Wait for the metadata cache to pick up the new frontmatter before
			// pushing to Ghost, otherwise the sync engine can read a stale cache
			// and send the old (or no) published_at.
			for (let i = 0; i < 20; i++) {
				const updatedCache = this.app.metadataCache.getFileCache(file);
				if (updatedCache?.frontmatter?.[`${this.settings.yamlPrefix}published_at`] === newIso) break;
				await new Promise(resolve => activeWindow.setTimeout(resolve, 150));
			}

			// Actually write the schedule to Ghost — updating the note's
			// frontmatter alone does nothing on its own.
			await this.syncCurrentNote(file);
			new Notice(`Scheduled for ${newDateLabel}`);

			// Refresh any open editorial calendar so the new schedule shows up
			// without the user having to click refresh.
			for (const leaf of this.app.workspace.getLeavesOfType(CALENDAR_VIEW_TYPE)) {
				if (leaf.view instanceof CalendarView) {
					await leaf.view.refresh();
				}
			}
		};

		if (existingDate) {
			const existingLabel = new Date(existingDate).toLocaleString();
			new ConfirmScheduleModal(this.app, existingLabel, newDateLabel, () => {
				void applyDate();
			}).open();
		} else {
			await applyDate();
		}
	}
}

class ConfirmScheduleModal extends Modal {
	private currentDate: string;
	private newDate: string;
	private onConfirm: () => void;

	constructor(app: App, currentDate: string, newDate: string, onConfirm: () => void) {
		super(app);
		this.currentDate = currentDate;
		this.newDate = newDate;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl('h3', { text: 'Overwrite scheduled date?' });
		contentEl.createEl('p', {
			text: `This note already has a scheduled date: ${this.currentDate}`
		});
		contentEl.createEl('p', {
			text: `Replace with: ${this.newDate}`
		});

		const buttonRow = contentEl.createDiv({ cls: 'modal-button-container' });

		new ButtonComponent(buttonRow)
			.setButtonText('Overwrite')
			.setCta()
			.onClick(() => {
				this.onConfirm();
				this.close();
			});

		new ButtonComponent(buttonRow)
			.setButtonText('Cancel')
			.onClick(() => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class GhostWriterSettingTab extends PluginSettingTab {
	plugin: GhostWriterManagerPlugin;

	constructor(app: App, plugin: GhostWriterManagerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		// Ghost configuration heading
		new Setting(containerEl)
			.setHeading()
			.setName('Ghost configuration');

		new Setting(containerEl)
			.setName('Ghost URL')
			.setDesc('Your Ghost site URL (e.g., https://yourblog.ghost.io)')
			.addText(text => text
				.setPlaceholder('https://yourblog.ghost.io')
				.setValue(this.plugin.settings.ghostUrl)
				.onChange(async (value) => {
					this.plugin.settings.ghostUrl = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Admin API key secret name')
			.setDesc('Name of the secret in settings > keychain that contains your ghost admin API key (format: ID:secret)')
			.addText(text => text
				.setPlaceholder('Secret name')
				.setValue(this.plugin.settings.ghostApiKeySecretName)
				.onChange(async (value) => {
					this.plugin.settings.ghostApiKeySecretName = value.trim();
					await this.plugin.saveSettings();
				}))
			.then((setting) => {
				// Add a button to open Keychain settings
				setting.addExtraButton((button) => {
					button
						.setIcon('key')
						.setTooltip('Open keychain settings')
						.onClick(() => {
							// Access internal Obsidian settings API to navigate to Keychain tab
							const appWithSetting = this.app as unknown as { setting: { open: () => void; openTabById: (id: string) => void } };
							appWithSetting.setting.open();
							appWithSetting.setting.openTabById('keychain');
						});
					button.extraSettingsEl.setAttribute('aria-label', 'Open keychain settings');
				});
			});

		new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Verify that your ghost credentials are working')
			.addButton(button => button
				.setButtonText('Test connection')
				.setCta()
				.onClick(async () => {
					await this.plugin.testGhostConnection();
				}));

		// Sync settings heading
		new Setting(containerEl)
			.setHeading()
			.setName('Sync settings');

		new Setting(containerEl)
			.setName('Sync folder')
			.setDesc('Folder in your vault where ghost posts are stored, subfolders included. Leave empty or use / for the whole vault.')
			.addText(text => text
				.setPlaceholder('Ghost posts')
				.setValue(this.plugin.settings.syncFolder)
				.onChange(async (value) => {
					this.plugin.settings.syncFolder = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Sync interval')
			.setDesc('How often, in minutes, the periodic sync updates the posts your notes are linked to. It never creates, publishes or emails a post.')
			.addText(text => text
				.setPlaceholder('15')
				.setValue(String(this.plugin.settings.syncInterval))
				.onChange(async (value) => {
					const interval = parseInt(value);
					if (!isNaN(interval) && interval > 0) {
						this.plugin.settings.syncInterval = interval;
						await this.plugin.saveSettings();
					}
				}));

		new Setting(containerEl)
			.setName('YAML prefix')
			.setDesc('Prefix for ghost metadata in frontmatter (e.g., "ghost_" will create ghost_status, ghost_tags)')
			.addText(text => text
				.setPlaceholder('Prefix used in YAML keys')
				.setValue(this.plugin.settings.yamlPrefix)
				.onChange(async (value) => {
					this.plugin.settings.yamlPrefix = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Show sync notifications')
			.setDesc('Show notification popups when syncing files (status bar always shows sync status)')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showSyncNotifications)
				.onChange(async (value) => {
					this.plugin.settings.showSyncNotifications = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setHeading()
			.setName('Scheduling');

		new Setting(containerEl)
			.setName('Interval between posts')
			.setDesc('Number of days between scheduled publications')
			.addText(text => text
				.setPlaceholder('7')
				.setValue(String(this.plugin.settings.schedulingIntervalDays))
				.onChange(async (value) => {
					const days = parseInt(value);
					if (!isNaN(days) && days > 0) {
						this.plugin.settings.schedulingIntervalDays = days;
						await this.plugin.saveSettings();
					}
				}));

		new Setting(containerEl)
			.setName('Default publish time')
			.setDesc('Time of day for scheduled posts (e.g. 09:00).')
			.addText(text => text
				.setPlaceholder('09:00')
				.setValue(this.plugin.settings.defaultPublishTime)
				.onChange(async (value) => {
					if (/^\d{2}:\d{2}$/.test(value.trim())) {
						this.plugin.settings.defaultPublishTime = value.trim();
						await this.plugin.saveSettings();
					}
				}));
	}
}

