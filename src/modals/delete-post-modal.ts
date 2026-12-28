import { App, Modal, Setting } from 'obsidian';

/**
 * Asks whether to delete the Ghost post of a note the user deleted.
 * Keep is the default: closing the modal (Esc or ×) keeps the post.
 */
export class DeletePostModal extends Modal {
	private deletePost = false;
	private resolve?: (deletePost: boolean) => void;

	constructor(app: App, private noteName: string) {
		super(app);
	}

	/** Open the modal and wait. Resolves true only if the user chose Delete post. */
	confirm(): Promise<boolean> {
		return new Promise(resolve => {
			this.resolve = resolve;
			this.open();
		});
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.titleEl.setText('Delete the ghost post too?');

		contentEl.createEl('p', {
			text: `You deleted the note "${this.noteName}". Its post is still in ghost.`,
			cls: 'ghost-modal-description'
		});
		contentEl.createEl('p', {
			text: 'Deleting the post removes it from your site. You cannot undo this.',
			cls: 'ghost-modal-description'
		});

		let keepButton: HTMLButtonElement | undefined;
		const buttons = new Setting(contentEl)
			.addButton(btn => {
				btn.setButtonText('Keep post').setCta().onClick(() => this.pick(false));
				btn.buttonEl.setAttribute('aria-label', 'Keep the post in ghost');
				keepButton = btn.buttonEl;
			})
			.addButton(btn => {
				btn.setButtonText('Delete post').setWarning().onClick(() => this.pick(true));
				btn.buttonEl.setAttribute('aria-label', 'Delete the post in ghost');
			});
		buttons.settingEl.addClass('ghost-modal-button-row');
		keepButton?.focus();
	}

	private pick(deletePost: boolean): void {
		this.deletePost = deletePost;
		this.close();
	}

	onClose() {
		this.contentEl.empty();
		this.resolve?.(this.deletePost);
		this.resolve = undefined;
	}
}
