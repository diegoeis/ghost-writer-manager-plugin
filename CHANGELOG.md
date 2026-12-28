# Changelog

All notable changes to the Ghost Writer Manager plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.2] - 2026-12-28

### Fixed
- Mobile (iOS and Android): the Ghost connection failed because the Admin API token used Node's `Buffer`, which the mobile app does not have. The token now uses Web Crypto, `TextEncoder` and Obsidian's `arrayBufferToBase64`. It is the same token as before, byte for byte
- The token is no longer written to the developer console

## [0.3.1] - 2026-12-28

### Changed
- The periodic sync, **Sync with ghost** and the sync on save (dev mode) only update posts already linked to a note (`g_id`). They never create a post, never change a post to published or scheduled and never send the email. Notes without a post are skipped with a notice. **Sync current note to ghost**, **Schedule current note** and **Link note to ghost post** still create, publish and schedule
- Deleting a linked note asks "Delete the ghost post too?" (**Keep post** is the default). A batch delete, or a delete while Obsidian is not in view, keeps all the posts
- An empty or missing property (`excerpt`, `feature_image`, `featured`, `post_access`, `slug`) is no longer sent, so it no longer clears or changes the value in Ghost. A value set in the note is still sent. The schedule date is sent only when it changed
- Ghost's status wins in both directions: a post unpublished or unscheduled in Ghost is no longer published again by a stale `g_published: true`. The sync keeps the draft and writes `g_published: false` to the note, unless you changed the field in the note since the last sync
- Import and link read the post's Lexical content (same converter as **Overwrite Obsidian version**): nested lists, the paywall marker and horizontal rules are kept. Posts from Ghost's old editor (mobiledoc) fall back to the HTML conversion, with a notice
- Import copies only the post's own excerpt (`custom_excerpt`), never Ghost's auto-generated one, with YAML-safe quoting
- **Sync with ghost** is back in the command palette (removed in 0.2.4 while the sync folder detection was broken)

### Fixed
- Sync folder `/`, `.` or empty means the whole vault. Before, `/` matched no note, so the periodic sync and **Sync with ghost** synced nothing. Leading and trailing slashes are ignored, and `Ghost` no longer matches `GhostX`. A note in a subfolder of the sync folder is no longer moved to its top
- `---`, `***` and `___` sync as Ghost horizontal rules instead of paragraphs, and come back as `---`. `text` followed by `---` is still a heading
- Deleting a linked note never reached Ghost: the handler read the note's id after Obsidian had already removed it from the metadata cache. It now reads the id from the deleted note's last metadata (and asks first, see above)
- Delete notices in English

## [0.3.0] - 2026-12-28

### Added
- Conflict modal: when the post content changed in Ghost since the last sync, "Sync current note to ghost" asks to cancel, overwrite the Ghost version or overwrite the Obsidian version (#2)
- "Overwrite Obsidian version" converts the post's Lexical to Markdown (new `lexical-to-markdown.ts`, the inverse of the Markdown → Lexical converter) and saves a copy of the old note to `.obsidian/plugins/ghost-writer-manager/backups/` first
- Automatic syncs skip a note whose post changed in Ghost, with a notice and a console log, instead of overwriting the post
- Per-post sync state (status, `updated_at`, content hash) in `data.json`

### Fixed
- Writing Ghost data into a note no longer copies Ghost's auto-generated excerpt into the excerpt property, and quotes or line breaks in the excerpt and tags no longer break the YAML (link note to Ghost post)
- Sync no longer moves a published or scheduled post back to draft when the note is stale (`g_published: false`, for example after publishing with Ghost's button). The sync keeps Ghost's status and writes it back to the note. Changing `g_published` from `true` to `false` still unpublishes (#2)

## [0.2.16] - 2026-12-27

### Fixed
- Indented sub-items (2 spaces, 4 spaces or tab; bullet and numbered; any depth) now sync to Ghost as nested lists instead of paragraphs with a literal `- `
- An indented line right below a list item continues that item
- Trailing spaces in list items are trimmed
- Two lists separated only by a blank line now become one list
- Send `custom_excerpt` (Ghost's writable excerpt field) instead of the read-only `excerpt`
- Rename the `no_sync` property to `prevent_sync`, keeping `no_sync` as a legacy fallback
- Link URLs with underscores or asterisks are no longer parsed as bold/italic
- Schedule command creates the post in Ghost first when it has no id, pushes the schedule to Ghost and refreshes the calendar
- Rescheduling a published post reverts it to draft first (Ghost rejects published → scheduled)
- Schedule command no longer uses the note's own scheduled post as the anchor
- Scheduled/published posts go to site + email; `<prefix>email: false` publishes to the site only

## [0.2.15] - 2026-05-16

### Changed
- JWT base64url encoding uses `Buffer` instead of `btoa()`

## [0.2.14] - 2026-05-16

### Changed
- Replace `builtin-modules` with `node:module` in the build
- Release workflow (GitHub Actions) with build attestations

## [0.2.13] - 2026-05-16

Versions 0.2.10 to 0.2.12 were never tagged or released; their changes shipped in 0.2.13.

### Added
- `ghost_url` write-back: the note gets the post's Ghost editor URL
- Ghost properties are added automatically when you sync a note without them
- **Schedule current note** command
- Deleting a note with a Ghost id deletes its Ghost post

### Fixed
- Obsidian validator errors and lint warnings: `minAppVersion` raised from 1.0.0 to 1.11.4 to match the APIs in use, `activeWindow.setTimeout` for popout windows, `createDiv()`/`createSpan()` helpers, a CSS class instead of the deprecated `setCssProps`

## [0.2.9] - 2026-04-25

### Fixed
- Obsidian submission bot issues: sentence case in all UI text, no `async` without `await` in the import and link modal openers, no forbidden `eslint-disable` directives, local lint rules match the bot's defaults

## [0.2.8] - 2026-04-19

### Changed
- Prep for the Obsidian community plugin submission: `package.json` description aligned with the manifest, reserved keyword removed

## [0.2.7] - 2026-03-09

### Added
- Members-only paywall marker (`--members-only--`)

## [0.2.6] - 2026-03-08

### Fixed
- Sentence case in UI text, ESLint ignore config and all errors from the obsidianmd ESLint rules

## [0.2.5] - 2026-03-01

Version bump only.

## [0.2.4] - 2026-03-01

### Added
- Import Ghost post content into Obsidian notes, with more robust frontmatter handling

### Changed
- "Sync with ghost" removed from the command palette (sync folder detection was failing to find notes)

### Fixed
- `published_at` is not sent when the scheduled date has passed
- `g_published` is set to true for scheduled posts when importing or linking
- Accented characters are normalised in generated slugs
- Ghost client credentials refresh on every API key load, and no longer fail during plugin load
- Warning label uses a subtle left border instead of a solid red background
- Sentence case and acronym capitalisation in UI strings; all ESLint obsidianmd warnings fixed

## [0.2.3] - 2026-02-22

Version bump and README update.

## [0.2.2] - 2026-02-21

### Fixed
- Lint errors; sentence case in settings labels

## [0.2.1] - 2026-02-19

### Fixed
- Replace `TFile` type cast with safe `instanceof` narrowing when opening vault notes from calendar
- Remove unnecessary `async` from `onClose` (no await expression)
- Add explicit `void` operator to unhandled `revealLeaf` promises in `activateCalendarView`

## [0.2.0] - 2026-02-19

### Added
- Editorial calendar sidebar view (`CalendarView`) showing all published and scheduled posts for the current month
- Monthly grid with navigation buttons (previous/next month and year)
- Status dots on day cells via CSS pseudo-elements: purple for published posts, green for scheduled, both when mixed
- Bold day numbers for days that have posts
- Click a day cell to filter the post list to that day; click again to deselect and show all
- Today button to return to the current month
- Current day highlighted with a subtle grey border
- Post list grouped by day, each entry showing status badge, title and external link to Ghost Admin
- Post titles with linked vault notes open in a new Obsidian tab
- Full keyboard navigation and ARIA labels for accessibility
- "Open Ghost editorial calendar" command

## [0.1.2] - 2026-02-18

### Fixed
- Replace all `console.log` calls with `console.debug` for production compliance (60+ occurrences)
- Resolve floating promises with `void` operator and `.then()/.catch()` patterns
- Fix async `editorCallback` functions that had no `await` (made synchronous)
- Replace deprecated `substr()` with `substring()` in API client
- Fix unnecessary regex escape characters in markdown-to-lexical converter
- Remove unsafe `as BufferSource` type assertion; use `keyData.buffer as ArrayBuffer` instead
- Fix potential `[object Object]` stringification in frontmatter parser for excerpt, feature_image, and published_at
- Remove unused imports (`TFolder`, `hasGhostProperties`, `GhostPostStatus`, `markdownToHtml`)
- Fix emoji characters in Notice messages (replaced with plain text)
- Fix `error.message` references to use proper `(error as Error).message` casting
- Enforce sentence case in all UI command names and placeholders
- Add `aria-label` to Keychain icon button for screen reader accessibility (Rule 22)

## [0.1.0] - 2026-02-09

### Added
- Initial release of Ghost Writer Manager
- Obsidian to Ghost synchronization (one-way sync)
- Automatic sync on file modification (debounced 2 seconds)
- Periodic sync based on configurable interval (default: 15 minutes)
- Post scheduling system with `g_published_at` property
  - Schedule posts for future dates
  - Publish posts with custom dates
  - Automatic status detection (draft/published/scheduled)
- YAML frontmatter-based metadata control with customizable prefix
- Ghost properties:
  - `g_post_access` - Control post visibility (public/members/paid)
  - `g_published` - Boolean to control draft/published state
  - `g_published_at` - ISO date for scheduling posts
  - `g_featured` - Mark posts as featured
  - `g_tags` - Array of tags
  - `g_excerpt` - Post excerpt/description
  - `g_feature_image` - Featured image URL
  - `g_no_sync` - Disable sync for specific posts
  - `g_slug` - Custom slug for posts
- Markdown to Lexical format conversion
  - Full markdown support (headings, lists, blockquotes, code blocks)
  - Image rendering
  - Link support
  - Inline formatting (bold, italic, code)
- JWT authentication with Ghost Admin API
- Commands:
  - "Sync with Ghost" - Manual sync of all files
  - "Test Ghost connection" - Verify credentials
  - "Create new Ghost post" - Create template with properties
  - "Add Ghost properties to current note" - Add missing properties
  - "Sync current note to Ghost" - Manual sync of active file
  - Debug commands for troubleshooting
- Status bar indicator showing sync status
- Configurable sync folder
- Optional sync notifications
- Hot reload system for development

### Technical Details
- Uses Obsidian's `requestUrl` to bypass CORS
- Implements HMAC-SHA256 JWT token generation
- Debounced file watching to prevent excessive API calls
- Proper error handling and logging
- TypeScript-based with full type safety

### Known Limitations
- One-way sync only (Obsidian → Ghost)
- Excerpt field may not persist in Ghost (Ghost API limitation)
- No support for Ghost pages (posts only)
- No media upload support yet

[0.2.1]: https://github.com/diegoeis/ghost-writer-manager-plugin/compare/0.2.0...0.2.1
[0.2.0]: https://github.com/diegoeis/ghost-writer-manager-plugin/compare/0.1.2...0.2.0
[0.1.2]: https://github.com/diegoeis/ghost-writer-manager-plugin/compare/0.1.0...0.1.2
[0.1.0]: https://github.com/diegoeis/ghost-writer-manager-plugin/releases/tag/0.1.0
