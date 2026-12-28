import { normalizePath } from 'obsidian';

/**
 * The sync folder setting as a vault-relative folder path.
 *
 * Vault paths never start with a slash, so the setting is normalised before
 * any compare: slashes at the start and end are removed, and `/`, `.` or an
 * empty value mean the vault root (returned as `''`).
 */
export function syncFolderPath(setting: string | undefined): string {
	const folder = (setting ?? '')
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/{2,}/g, '/')
		.replace(/^(\.\/)+/, '')
		.replace(/^\/+|\/+$/g, '');
	if (folder === '' || folder === '.') return '';
	return normalizePath(folder);
}

/**
 * True when the file is inside the sync folder, at any depth.
 * `folder` is the output of syncFolderPath(); `''` (vault root) holds every file.
 * `Ghost` holds `Ghost/a.md` and `Ghost/sub/b.md`, not `GhostX/c.md`.
 */
export function isInSyncFolder(filePath: string, folder: string): boolean {
	return folder === '' || filePath.startsWith(`${folder}/`);
}

/** Vault path of a file directly inside the sync folder. */
export function pathInSyncFolder(folder: string, fileName: string): string {
	return normalizePath(folder === '' ? fileName : `${folder}/${fileName}`);
}
