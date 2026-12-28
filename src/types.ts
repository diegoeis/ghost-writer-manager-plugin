/**
 * Plugin settings interface
 * Note: ghostAdminApiKey is stored securely in Obsidian's Secrets (Keychain)
 */
export interface GhostWriterSettings {
	ghostUrl: string;
	ghostApiKeySecretName: string; // Name of the secret in Obsidian's Keychain
	syncFolder: string;
	syncInterval: number; // in minutes
	yamlPrefix: string;
	lastSync: number;
	showSyncNotifications: boolean;
	schedulingIntervalDays: number; // days between scheduled publications
	defaultPublishTime: string; // HH:MM (UTC) for scheduled posts
	/** What the plugin last saw in Ghost for each post it synced, keyed by Ghost post id. */
	syncState: Record<string, PostSyncState>;
}

/**
 * State of a post right after the plugin's last sync of it.
 * Stored in data.json (not in the note) so it never shows in the note and
 * survives note renames and moves.
 */
export interface PostSyncState {
	/** Ghost status after the last sync. A drop to draft is deliberate only if this was published/scheduled. */
	status: GhostPostStatus;
	/** Ghost's updated_at after the last sync. Same value = the post did not change in Ghost. */
	updatedAt?: string;
	/** Hash of the post content (title + body) after the last sync. See content-fingerprint.ts. */
	contentHash?: string;
}

/**
 * Default settings
 */
export const DEFAULT_SETTINGS: GhostWriterSettings = {
	ghostUrl: '',
	ghostApiKeySecretName: 'ghost-api-key',
	syncFolder: 'Ghost Posts',
	syncInterval: 15,
	yamlPrefix: 'ghost_',
	lastSync: 0,
	showSyncNotifications: true,
	schedulingIntervalDays: 7,
	defaultPublishTime: '09:00',
	syncState: {},
};

/**
 * Email delivery for a post: Ghost newsletter slug and member segment.
 */
export interface PostEmailOptions {
	newsletter: string;
	segment: string;
}

/**
 * Ghost post status
 */
export type GhostPostStatus = 'draft' | 'published' | 'scheduled';

/**
 * Ghost post access (visibility)
 */
export type GhostPostAccess = 'public' | 'members' | 'paid';

/**
 * Ghost post interface (simplified for now)
 */
export interface GhostPost {
	id: string;
	uuid: string;
	title: string;
	slug: string;
	html: string;
	lexical: string;
	status: GhostPostStatus;
	visibility: GhostPostAccess; // Ghost API uses 'visibility' field
	featured: boolean;
	feature_image: string | null;
	/**
	 * Auto-generated, read-only excerpt derived by Ghost from the post's
	 * content. Ghost ignores this field if sent in a create/update request —
	 * it cannot be set directly. Use `custom_excerpt` to control the excerpt.
	 */
	excerpt: string | null;
	/**
	 * Writable excerpt field. This is what the "Excerpt" field in Ghost's
	 * admin UI actually maps to, and the only excerpt field the Admin API
	 * accepts on create/update.
	 */
	custom_excerpt: string | null;
	tags: Array<{ name: string }>;
	published_at: string | null;
	updated_at: string;
	created_at: string;
}
