# Ghost Writer Manager

Write in Obsidian and publish to Ghost CMS: sync notes to Ghost posts with post scheduling, YAML metadata control, conflict detection, import from Ghost and an editorial calendar view.

## Features

- 🔄 **Sync to Ghost** - Your notes are the source; Ghost is your publishing platform
- ⚠️ **Conflict detection** - Asks before overwriting edits made in Ghost, with a backup when the note is replaced
- 📥 **Import from Ghost** - Create a note from a Ghost post, or link a note to an existing post
- 📅 **Editorial calendar** - Sidebar view of all scheduled and published posts for the month
- 📝 **YAML frontmatter control** - Manage all Ghost metadata directly in Obsidian
- 🕐 **Post scheduling** - Schedule posts for future publication with `g_published_at`
- ⏰ **Periodic sync** - Updates the posts your notes are linked to at a set interval (it never creates, publishes or emails a post)
- ✨ **Markdown to Lexical conversion** - Headings, lists (nested too), quotes, code, images, horizontal rules
- 🔒 **Paywall marker** - Control the public preview line with `--members-only--`
- 🔐 **Secure credentials** - API keys stored in Obsidian's secure keychain
- 🔑 **JWT authentication** - Secure Ghost Admin API integration
- 📊 **Status bar indicator** - Visual feedback on sync status
- 🎯 **Flexible configuration** - Custom sync folder, prefix, and intervals

## Installation

### From GitHub Releases (Recommended)

1. Go to the [Releases page](https://github.com/diegoeis/ghost-writer-manager-plugin/releases)
2. Download the latest release files:
   - `main.js`
   - `manifest.json`
   - `styles.css`
3. In your vault, navigate to `.obsidian/plugins/` folder
4. Create a new folder called `ghost-writer-manager`
5. Move the downloaded files into `.obsidian/plugins/ghost-writer-manager/`
6. Restart Obsidian or reload the app
7. Go to **Settings** → **Community Plugins**
8. Enable **Ghost Writer Manager**

### From Source (For Development)

1. Clone this repository:
   ```bash
   git clone https://github.com/diegoeis/ghost-writer-manager-plugin.git
   cd ghost-writer-manager-plugin
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Configure your vault path for hot reload:
   ```bash
   cp dev.config.example.json dev.config.json
   # Edit dev.config.json with your vault path
   ```

4. Start dev mode with hot reload:
   ```bash
   npm run dev
   ```
   This will automatically:
   - Watch for file changes
   - Build on every change
   - Copy `main.js`, `manifest.json`, and `styles.css` to your vault
   - No manual copying needed!

5. Enable the plugin in Obsidian settings

6. Reload Obsidian (Ctrl/Cmd + R) to see changes

## Configuration

### Getting Your Ghost Admin API Key

1. Log in to your Ghost Admin panel
2. Navigate to **Settings** → **Integrations**
3. Click **Add custom integration**
4. Give it a name (e.g., "Obsidian Sync")
5. Copy the **Admin API Key** (format: `id:secret`)

### Plugin Settings

1. Open Obsidian Settings
2. Navigate to **Ghost Writer Manager** under Community Plugins
3. Configure the following:
   - **Ghost URL**: Your Ghost site URL (e.g., `https://yourblog.ghost.io`)
   - **Admin API Key**: The key you copied from Ghost (stored securely in Obsidian's keychain)
   - **Sync Folder**: Where Ghost posts are stored in your vault, subfolders included (default: `Ghost Posts`). Leave it empty or use `/` for the whole vault
   - **Sync Interval**: How often, in minutes, the periodic sync updates linked posts (default: 15)
   - **YAML Prefix**: Prefix for Ghost metadata fields (default: `g_`)

4. Click **Test Connection** to verify your credentials

> **Note**: Your Admin API Key is stored securely using Obsidian's keychain and is not saved in plain text.

## Usage

### Editorial Calendar

Open the editorial calendar from the ribbon icon or via `Cmd/Ctrl + P` → "Open Ghost editorial calendar". The sidebar shows all published and scheduled posts for the current month:

- **Purple dot** — post is published
- **Green dot** — post is scheduled
- **Both dots** — day has both published and scheduled posts
- Click a day to filter the post list to that day; click again to show all
- Click a post title to open the linked vault note in a new tab
- Click the external link icon to open the post directly in Ghost Admin
- Use the **Today** button to return to the current month

### Commands

Available commands (Cmd/Ctrl + P):

- **Sync current note to Ghost** - Sync the active file. Creates the post if the note has none yet, and publishes or schedules it when the note says so. If the post changed in Ghost since the last sync, asks which version to keep
- **Sync with Ghost** - Update every linked note in the sync folder (see [What each sync can do](#what-each-sync-can-do))
- **Create new Ghost post** - Create a note with the Ghost properties template. Run **Sync current note to Ghost** on it to create the post
- **Import post from Ghost** - Create a note from a Ghost post
- **Link note to Ghost post** - Link the active note to an existing post. You choose which side overwrites the other
- **Schedule current note** - Schedule the note after the last scheduled post, at the configured interval
- **Add Ghost properties to current note** - Add Ghost properties to existing note
- **Insert paywall marker (members-only)** - Insert `--members-only--` at the cursor
- **Test Ghost connection** - Verify your Ghost credentials
- **Open Ghost editorial calendar** - Open the calendar sidebar view
- **Debug commands** - Show properties, test JWT, view file data

### What each sync can do

| | Update a linked post | Create a post | Publish or schedule | Send the email |
|---|---|---|---|---|
| **Sync current note to Ghost**, **Schedule current note**, **Link note to Ghost post** | Yes | Yes | Yes | Yes (unless `g_email: false`) |
| **Sync with Ghost**, periodic sync | Yes | No | No | No |

- A linked note has a `g_id`. The periodic sync and **Sync with Ghost** skip notes without one and show how many they skipped.
- When a linked note asks to publish or schedule (for example, you changed `g_published` to `true`), the periodic sync and **Sync with Ghost** update the rest of the post, keep its status and show a notice. Run **Sync current note to Ghost** to publish it.
- They can still move a post to draft when you change `g_published` from `true` to `false`, and move the date of a post that is already scheduled.
- A property that is empty or missing in the note (`g_excerpt`, `g_feature_image`, `g_featured`, `g_post_access`, `g_slug`, `g_tags`) is not sent, so the value in Ghost stays. A value you set in the note is sent. The schedule date is sent only when it changed.

### Deleting a note

When you delete a linked note, the plugin asks **Delete the Ghost post too?** **Keep post** is the default (Esc keeps it too). If several linked notes go at once (for example, you delete a folder), or Obsidian is not in view, the plugin keeps all the posts and shows a notice.

### Import and link

- **Import post from Ghost** creates a note in the sync folder with the post's Ghost properties and its content converted to Markdown (nested lists, paywall marker and horizontal rules included).
- **Link note to Ghost post** with Ghost as the source replaces the note body with the post and updates its Ghost properties. Your other properties stay.
- Only the post's own excerpt (`custom_excerpt`) goes to `g_excerpt`, never the excerpt Ghost generates from the text.
- Posts written in Ghost's old editor (mobiledoc) have no Lexical content. The plugin converts their HTML instead and shows a notice: check the note, because the conversion is simpler.

### YAML Frontmatter

Control all Ghost post metadata using YAML frontmatter:

```yaml
---
g_post_access: paid              # Visibility: public, members, or paid
g_published: false               # Draft (false) or published (true)
g_published_at: ""               # Schedule: ISO date (e.g., "2026-12-25T10:00:00.000Z")
g_featured: false                # Mark as featured post
g_tags: [obsidian, ghost]        # Post tags
g_excerpt: "Post summary"        # Custom excerpt/description
g_feature_image: ""              # Featured image URL
g_slug: "custom-url"             # Custom URL slug
g_prevent_sync: false            # Disable sync for this post (old name: g_no_sync)
g_email: true                    # Send the email when published or scheduled (false = site only)
---

# Your Post Title

Your post content here...
```

### Paywall marker

Control where the public preview ends for members-only posts. Add `--members-only--` on its own line anywhere in the post body:

```markdown
# My Post

This paragraph is visible to everyone.

--members-only--

This content is only visible to paying members.
```

- The marker is rendered as a styled banner in the Obsidian editor (uses your theme's accent color)
- Everything above the marker is the public preview; everything below is behind the Ghost paywall
- Only one marker is allowed — if you add a second one, the first is removed automatically
- Works together with `g_post_access: paid` or `g_post_access: members`

### Post Scheduling

Control when posts are published:

- **Draft**: `g_published: false` (ignores `g_published_at`)
- **Publish now**: `g_published: true` + `g_published_at: ""`
- **Schedule**: `g_published: true` + `g_published_at: "2026-12-25T10:00:00.000Z"` (future date)
- **Backdate**: `g_published: true` + `g_published_at: "2020-01-01T10:00:00.000Z"` (past date)
- **Unpublish**: change `g_published` from `true` to `false` and sync. The post goes back to draft.

**Ghost's status wins, unless you changed `g_published` in the note since the last sync.** The plugin remembers the status of each post after each sync:

- You published, unpublished or scheduled in Ghost and the note did not change: the sync keeps Ghost's status and writes it back to the note (`g_published` and, for a scheduled or published post, `g_published_at`).
- You changed `g_published` in the note since the last sync: the sync sends the note's status (only **Sync current note to Ghost** publishes or schedules; see the table above).
- No record of a previous sync: the sync keeps Ghost's status and writes it to the note. It never publishes a draft or unpublishes a live post on its own.

### Edits made in Ghost (conflicts)

The sync sends the note to Ghost. Before it overwrites a post, it checks if the post content (title and body) changed in Ghost since the plugin's last sync of it. A change to tags, status or other settings in Ghost is not a conflict.

- Only the note changed: the sync sends the note, as usual.
- The post changed in Ghost: **Sync current note to Ghost** opens a modal with three options:
  - **Cancel**: nothing changes, in the note or in Ghost.
  - **Overwrite ghost version**: sends the note to Ghost and replaces the post (draft or published).
  - **Overwrite Obsidian version**: replaces the note body with the Ghost post, converted to Markdown, and updates the note's Ghost properties (other properties stay). Before that, the plugin saves a copy of the old note to `.obsidian/plugins/ghost-writer-manager/backups/` (a notice shows the full path).
- Automatic syncs (periodic sync, **Sync with Ghost**) never open the modal. They skip the note, show a notice and log it in the console. Run **Sync current note to Ghost** on the note to choose a version.
- A note with no sync record yet (for example, the first sync after you update the plugin) is compared with the Ghost post. If the texts differ, the plugin asks (or skips, in automatic syncs).

The plugin keeps what it saw in Ghost after each sync (status, `updated_at` and a hash of the content) in its `data.json`, keyed by the Ghost post id. Nothing is added to your notes.

The Markdown conversion keeps headings, paragraphs, bold, italic, code, links, nested lists, quotes, code blocks, images and the paywall marker. Ghost content that the plugin's Markdown cannot express (image captions, galleries, bookmarks, HTML cards and other cards) is converted as well as possible and listed in a notice: if you sync the note back, these change in Ghost.

## Development

### Project Structure

```
ghost-writer-manager-plugin/
├── main.ts                       # Plugin: commands, settings, delete confirmation
├── src/
│   ├── types.ts                  # TypeScript interfaces and default settings
│   ├── frontmatter-parser.ts     # YAML properties: parse, write back
│   ├── templates.ts              # Ghost properties template
│   ├── ghost/
│   │   └── api-client.ts         # Ghost Admin API client (JWT)
│   ├── sync/
│   │   ├── sync-engine.ts        # Sync, status rules, conflicts, pull from Ghost
│   │   ├── content-fingerprint.ts # Content hash to detect edits made in Ghost
│   │   └── sync-folder.ts        # Sync folder path rules ('/' = whole vault)
│   ├── converters/
│   │   ├── markdown-to-lexical.ts # Note → Ghost
│   │   ├── lexical-to-markdown.ts # Ghost → note (import, link, overwrite Obsidian version)
│   │   ├── html-to-markdown.ts   # Fallback for posts from Ghost's old editor
│   │   └── markdown-to-html.ts   # Title, slug and paywall marker helpers
│   ├── modals/                   # Import, link, conflict and delete modals
│   ├── editor/
│   │   └── paywall-decoration.ts # --members-only-- banner in the editor
│   └── views/
│       └── calendar-view.ts      # Editorial calendar sidebar
├── styles.css             # Plugin styles
├── manifest.json          # Plugin manifest
├── package.json           # Dependencies
└── tsconfig.json          # TypeScript config
```

### Commands

- `npm run dev` - Build in development mode with watch
- `npm run build` - Build for production
- `npm run lint` - Run ESLint

### Development Mode

The plugin includes a `DEV_MODE` flag in `main.ts` that enables auto-sync on file changes:

```typescript
const DEV_MODE = true; // Set to false for production builds
```

**When `DEV_MODE = true`:**
- Files auto-sync 2 seconds after last change (debounced). Like the periodic sync, this only updates linked posts
- Useful for testing during development

**When `DEV_MODE = false` (production):**
- No sync on save: the periodic sync and the commands run the sync

**Important:** Always set `DEV_MODE = false` before building for production/release.

## Roadmap

### ✅ Completed (v0.1.0)
- [x] Ghost API authentication (JWT with HMAC-SHA256)
- [x] Settings interface
- [x] Connection testing
- [x] Sync engine (Obsidian → Ghost)
- [x] YAML metadata control (full Ghost properties support)
- [x] Markdown to Lexical format conversion
- [x] Periodic sync (configurable interval)
- [x] Post scheduling system
- [x] Status bar indicator
- [x] Manual sync commands
- [x] Development mode with auto-sync (debounced)

### ✅ Completed (v0.2.0)
- [x] Editorial calendar sidebar view

### ✅ Completed (v0.2.7)
- [x] Paywall marker (`--members-only--`) with live editor decoration and auto-deduplication

### ✅ Completed (v0.3.0)
- [x] Conflict detection: ask before overwriting edits made in Ghost, with a backup of the note
- [x] Pull a post from Ghost into its note (**Overwrite Obsidian version**)

### ✅ Completed (v0.3.1)
- [x] Sync folder `/` or empty = the whole vault
- [x] Horizontal rules sync both ways
- [x] Import and link from Ghost's Lexical content
- [x] Ghost's status wins unless the note changed it
- [x] Automatic syncs only update linked posts; delete asks before removing the post

### ✅ Completed (v0.3.2)
- [x] Ghost connection works on mobile (iOS and Android)

### 🚧 Future Features
- [ ] Automatic sync of Ghost edits into the note (today you choose in the conflict modal)
- [ ] Ghost pages support
- [ ] Media upload support
- [ ] Bulk operations
- [ ] Post templates

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

MIT

## Support

If you encounter any issues or have questions, please [open an issue](https://github.com/diegoeis/ghost-writer-manager-plugin/issues).





