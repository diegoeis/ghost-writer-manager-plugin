import { App, Modal, Setting } from 'obsidian';
import { ConflictChoice } from '../sync/sync-engine';

/**
 * Asks which version wins when the post changed in Ghost since the last sync.
 * Closing the modal (Esc or ×) is the same as Cancel.
 */
export class SyncConflictModal extends Modal {
	private choice: ConflictChoice = 'cancel';
	private resolve?: (choice: ConflictChoice) => void;

	constructor(app: App, private postTitle: string, private hasHistory: boolean) {
		super(app);
	}

	/** Open the modal and wait for the user's choice. */
	choose(): Promise<ConflictChoice> {
		return new Promise(resolve => {
			this.resolve = resolve;
			this.open();
		});
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.titleEl.setText('We found differences between the Obsidian and ghost versions');

		contentEl.createEl('p', {
			text: this.hasHistory
				? `The post "${this.postTitle}" changed in ghost since the last sync. Syncing now would replace those changes.`
				: `The text of "${this.postTitle}" in ghost is different from this note, and there is no record of a previous sync to tell which one changed.`,
			cls: 'ghost-modal-description'
		});
		contentEl.createEl('p', {
			text: 'Choose the version to keep. Before the plugin replaces the note, it saves a copy of it.',
			cls: 'ghost-modal-description'
		});

		const buttons = new Setting(contentEl)
			.addButton(btn => {
				btn.setButtonText('Cancel').onClick(() => this.pick('cancel'));
				btn.buttonEl.setAttribute('aria-label', 'Cancel: change nothing');
			})
			.addButton(btn => {
				btn.setButtonText('Overwrite ghost version').setWarning().onClick(() => this.pick('overwrite-ghost'));
				btn.buttonEl.setAttribute('aria-label', 'Send the Obsidian note to ghost and replace the post');
			})
			.addButton(btn => {
				btn.setButtonText('Overwrite Obsidian version').setWarning().onClick(() => this.pick('overwrite-obsidian'));
				btn.buttonEl.setAttribute('aria-label', 'Replace the note with the ghost post');
			});
		buttons.settingEl.addClass('ghost-modal-button-row');
	}

	private pick(choice: ConflictChoice): void {
		this.choice = choice;
		this.close();
	}

	onClose() {
		this.contentEl.empty();
		this.resolve?.(this.choice);
		this.resolve = undefined;
	}
}
