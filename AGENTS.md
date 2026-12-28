# AGENTS.md

This file provides guidance for AI agents working with the Ghost Writer Manager Plugin codebase.

## Project Overview

**Ghost Writer Manager** is an Obsidian plugin that provides bidirectional synchronization between Obsidian vaults and Ghost CMS. It enables content creators to write in Obsidian and manage Ghost publications directly from their vault, with full editorial control via YAML frontmatter and an integrated editorial calendar.

**Current Status**: v0.3.2 - Sync to Ghost with conflict detection (modal + pull from Ghost with backup), import/link from Ghost (Lexical → Markdown), editorial calendar. Automatic syncs only update linked posts; deleting a linked note asks first. Listed in the Obsidian community store.

## Quick Context

- **Language**: TypeScript
- **Platform**: Obsidian plugin (Electron-based desktop app, iOS/Android mobile)
- **Build System**: esbuild with hot reload for development
- **Target API**: Ghost Admin API (JWT authentication)
- **Key Dependencies**: obsidian, jsonwebtoken, gray-matter

## Architecture Overview

### Core Modules

```
src/
├── ghost/                      # Ghost Admin API integration
│   └── api-client.ts          # JWT auth, CRUD operations for posts
├── sync/                       # Synchronization engine
│   ├── sync-engine.ts         # Sync, status rules, conflict detection, pull from Ghost
│   ├── content-fingerprint.ts # Normalised post content + hash, to detect edits made in Ghost
│   └── sync-folder.ts         # Sync folder path rules ('/', '.', '' = whole vault)
├── converters/                 # Content format conversion
│   ├── markdown-to-lexical.ts # Obsidian → Ghost format
│   ├── lexical-to-markdown.ts # Ghost → Obsidian format (inverse of markdown-to-lexical)
│   └── html-to-markdown.ts    # Fallback for legacy mobiledoc posts (no Lexical); only lexical-to-markdown calls it
├── modals/                     # Import, link, sync-conflict and delete-post modals
├── metadata/                   # YAML frontmatter management
├── views/                      # UI components
│   └── calendar-view.ts       # Editorial calendar sidebar (ItemView)
├── frontmatter-parser.ts      # YAML parsing and validation
├── templates.ts               # Post templates with Ghost properties
└── types.ts                   # TypeScript interfaces
```

### Key Design Decisions

1. **Authentication**: Ghost Admin API with JWT tokens, stored securely in Obsidian Keychain
2. **Sync Strategy**: the note is the source; Ghost → note only by user choice (conflict modal, import, link). Only an interactive sync (`SyncOptions.interactive`: sync current note, schedule, link) creates, publishes/schedules or emails. The periodic sync, "Sync with ghost" and sync on save only update linked posts (`g_id`). Empty or missing note properties are not sent. Deleting a linked note asks (Keep is the default; batch delete keeps all)
3. **Conflict Resolution**: no merge. `data.json` → `syncState[postId]` keeps the Ghost status, `updated_at` and content hash after each sync. If the post content changed in Ghost since then, a manual sync asks (cancel / overwrite Ghost / overwrite Obsidian) and automatic syncs skip the note. Status is symmetric: Ghost's status wins unless the note's `published` field changed since the last sync (see `resolveStatus`, `statusToSend`)
4. **YAML Control**: All Ghost metadata managed via configurable prefixed YAML properties (default: `g_`)
5. **Sync Folder**: folder for Ghost-synced posts, subfolders included; `/`, `.` or empty = the whole vault (`sync-folder.ts`)
6. **Calendar View**: `ItemView` in sidebar, loads posts via Ghost API filtered by month, status dots via CSS pseudo-elements

## Development Workflow

### Environment Setup

```bash
# Install dependencies
npm install

# Configure vault path for hot reload
cp dev.config.example.json dev.config.json
# Edit dev.config.json with your test vault path

# Start development with hot reload
npm run dev

# Production build
npm run build

# Lint check
npm run lint
```

### Testing Changes

1. Make code changes
2. Files automatically rebuild (hot reload)
3. Reload Obsidian (Ctrl/Cmd + R)
4. Test functionality in Obsidian

### Development Mode Flag

In `main.ts`, there's a `DEV_MODE` flag:
- `true`: Auto-sync on file save (2s debounce)
- `false`: Manual sync only (production)

**Always set to `false` before releasing!**

## Critical Rules & Constraints

### Obsidian Plugin Requirements

**MUST follow all 27 ESLint rules** documented in `.claude/rules/obsidian-plugin-rules.md`:

1. **Memory Management**: Use `registerEvent()`, clean up in `onunload()`
2. **Type Safety**: Use `instanceof`, avoid `any` types
3. **API Best Practices**: Use `requestUrl()` not `fetch()`, use `normalizePath()` for paths
4. **UI/UX**: Sentence case, no default hotkeys, accessible keyboard navigation
5. **Security**: No `innerHTML`, store secrets in Keychain
6. **Compatibility**: No regex lookbehind (iOS < 16.4)

### Ghost API Constraints

1. **Authentication**: Admin API Key format: `id:secret` (split on first colon only)
2. **JWT Generation**: HMAC-SHA256 signature with proper header/payload structure (`src/ghost/jwt.ts`). Use web APIs only (Web Crypto, `TextEncoder`, Obsidian `arrayBufferToBase64`): no Node `Buffer` (the mobile app has no Node, 0.2.15–0.3.1 broke there) and no `atob`/`btoa` (the store scanner flags them)
3. **API Endpoints**: Use Ghost Admin API v5 endpoints
4. **Rate Limiting**: Respect Ghost API rate limits (implement backoff if needed)
5. **Sync Timing**: Only sync posts created after plugin installation (v1 limitation)

### Content Format

1. **Markdown → Lexical**: Convert all Obsidian markdown to Ghost's Lexical format
2. **Preserve Formatting**: Maintain headers, lists, links, images, code blocks
3. **Handle Wikilinks**: Convert Obsidian `[[links]]` to appropriate format
4. **Image Handling**: Convert Obsidian image paths to Ghost-compatible URLs

## Common Tasks & Patterns

### Adding a New Ghost Property

1. Update `GhostPostProperties` interface in `src/types.ts`
2. Add property to template in `src/templates.ts`
3. Update frontmatter parser in `src/frontmatter-parser.ts`
4. Update API client mapping in `src/ghost/api-client.ts`
5. Test with sample post

### Adding a New Command

```typescript
this.addCommand({
  id: 'your-command-id',        // No "command" suffix
  name: 'Your command name',    // Sentence case, no "command"
  callback: async () => {
    // Implementation
  }
});
```

### Accessing Settings

```typescript
// Read settings
const syncFolder = this.settings.syncFolder;

// Update settings
this.settings.syncInterval = 30;
await this.saveSettings();
```

### Working with Files

```typescript
// Get files in sync folder
const files = this.app.vault.getMarkdownFiles()
  .filter(f => f.path.startsWith(this.settings.syncFolder));

// Read file content
const content = await this.app.vault.read(file);

// Parse frontmatter
const { metadata, content: bodyContent } = parseFrontmatter(content);

// Modify file (background)
await this.app.vault.process(file, (content) => {
  return updatedContent;
});
```

### Making Ghost API Calls

```typescript
// Use the GhostAPIClient
const client = new GhostAPIClient(
  this.settings.ghostUrl,
  apiKey
);

// Create/update post
const post = await client.createOrUpdatePost({
  title: 'Post Title',
  lexical: lexicalContent,
  status: 'draft',
  tags: ['obsidian', 'ghost']
});
```

## File Locations & Paths

### User-Visible Files
- **Sync Folder**: Configured by user (default: `Ghost Posts/`)
- **Post Files**: Markdown files with `g_*` YAML properties

### Plugin Files
- **Settings**: `.obsidian/plugins/ghost-writer-manager/data.json`
- **Secrets**: Obsidian Keychain (not in filesystem)

### Development Files
- **Hot Reload Config**: `dev.config.json` (not in repo)
- **Build Output**: `main.js`, `styles.css`, `manifest.json`

## Troubleshooting

### Common Issues

1. **Sync not working**: Check Ghost URL format (no trailing slash), verify API key
2. **JWT errors**: Ensure API key is properly split on first colon only
3. **Hot reload not working**: Check `dev.config.json` vault path
4. **Memory leaks**: Verify all event handlers use `registerEvent()`
5. **iOS compatibility**: Check for regex lookbehind usage

### Debug Commands

Built-in debug commands (Cmd/Ctrl + P):
- "Show Ghost properties of current note"
- "Test JWT generation"
- "View current file data for Ghost sync"
- "Test Ghost connection"

## Documentation References

### External Documentation
- [Obsidian Plugin API](https://docs.obsidian.md/Reference/TypeScript+API/)
- [Obsidian Plugin Guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines)
- [Ghost Admin API](https://docs.ghost.org/admin-api/)
- [Ghost Content API](https://docs.ghost.org/content-api/)
- [Obsidian Secret Storage](https://docs.obsidian.md/plugins/guides/secret-storage)

### Internal Documentation
- `.claude/CLAUDE.md` - Project instructions for Claude
- `.claude/rules/obsidian-plugin-rules.md` - All 27 critical plugin rules
- `docs/prd-001-ghost-writer-manager-plugin.md` - Product requirements
- `docs/DEVELOPMENT_GUIDELINES.md` - Detailed dev guidelines
- `docs/KEYCHAIN_SETUP.md` - Secret storage implementation
- `docs/SUBMISSION_GUIDE.md` - Publishing to Obsidian community

## Product Requirements Summary

**Core Features**:
- ✅ Sync Obsidian → Ghost (automatic syncs update linked posts only)
- ✅ YAML metadata control (all Ghost properties)
- ✅ Post scheduling system
- ✅ Periodic sync with configurable interval
- ✅ Markdown to Lexical conversion
- ✅ Editorial calendar sidebar view (v0.2.0)
- ✅ Conflict modal + pull from Ghost with backup (v0.3.0); import/link from Lexical (v0.3.1)
- ⏳ Automatic Ghost → note sync (future)
- ⏳ Ghost Pages support (future)

**Out of Scope**:
- Ghost Pages (Posts only)
- Historical sync (only new posts created after plugin install)
- Member/newsletter/theme/analytics management
- Multi-CMS support (Ghost-specific)

## Success Metrics

- **Sync Success Rate**: ≥99% of syncs complete without error
- **Conflict Resolution**: ≥95% of conflicts auto-resolved
- **Data Integrity**: Zero content loss during sync (checksums validated)
- **Time Savings**: ≥10 minutes saved per post vs manual copy/paste

## Contributing Guidelines

1. Follow all 27 Obsidian plugin rules
2. Use TypeScript strict mode (no `any` types)
3. Test on both desktop and mobile if possible
4. Update tests when adding features
5. Update documentation (CLAUDE.md, AGENTS.md, README.md)
6. Set `DEV_MODE = false` before production builds
7. Follow semantic versioning for releases

## Quick Command Reference

```bash
# Development
npm install           # Install dependencies
npm run dev          # Build + watch + hot reload
npm run build        # Production build
npm run lint         # ESLint check

# Version/Release
npm version patch    # Bump patch version
npm version minor    # Bump minor version
git tag -a X.Y.Z     # Create release tag
git push --tags      # Push release
```

## Contact & Support

- **Repository**: https://github.com/diegoeis/ghost-writer-manager-plugin
- **Issues**: GitHub Issues
- **License**: MIT

---

Last Updated: 2026-02-19
Agent Version: 1.1.0
