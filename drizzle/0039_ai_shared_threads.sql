CREATE TABLE `ai_thread_assistant` (
	`thread_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`assistant_id` char(26) character set ascii collate ascii_bin NOT NULL,
	CONSTRAINT `ai_thread_assistant_thread_id_assistant_id_pk` PRIMARY KEY(`thread_id`,`assistant_id`)
);
--> statement-breakpoint
CREATE TABLE `ai_thread_cue` (
	`thread_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`cue_id` char(26) character set ascii collate ascii_bin NOT NULL,
	CONSTRAINT `ai_thread_cue_thread_id_cue_id_pk` PRIMARY KEY(`thread_id`,`cue_id`)
);
--> statement-breakpoint
CREATE TABLE `ai_thread_read` (
	`thread_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`read_at` datetime(3) NOT NULL,
	CONSTRAINT `ai_thread_read_thread_id_user_id_pk` PRIMARY KEY(`thread_id`,`user_id`)
);
--> statement-breakpoint
ALTER TABLE `ai_message` ADD `as_lead` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_message` ADD `moved_at` datetime(3);--> statement-breakpoint
ALTER TABLE `ai_message` ADD `removed_at` datetime(3);--> statement-breakpoint
ALTER TABLE `ai_message` ADD `removed_by` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_run` ADD `after_prompt_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `edition_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `title` varchar(200);--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `prompt` text;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `lead_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `started_by` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `origin` enum('brainstorm','cues','private','thread','note');--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `from_thread_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD `note_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_thread_assistant` ADD CONSTRAINT `ai_thread_assistant_thread_id_ai_thread_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `ai_thread`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread_assistant` ADD CONSTRAINT `ai_thread_assistant_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread_cue` ADD CONSTRAINT `ai_thread_cue_thread_id_ai_thread_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `ai_thread`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread_cue` ADD CONSTRAINT `ai_thread_cue_cue_id_cue_id_fk` FOREIGN KEY (`cue_id`) REFERENCES `cue`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread_read` ADD CONSTRAINT `ai_thread_read_thread_id_ai_thread_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `ai_thread`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread_read` ADD CONSTRAINT `ai_thread_read_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `ai_thread_cue_cue_idx` ON `ai_thread_cue` (`cue_id`);--> statement-breakpoint
ALTER TABLE `ai_message` ADD CONSTRAINT `ai_message_removed_by_user_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_edition_id_edition_id_fk` FOREIGN KEY (`edition_id`) REFERENCES `edition`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_lead_id_assistant_id_fk` FOREIGN KEY (`lead_id`) REFERENCES `assistant`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_started_by_user_id_fk` FOREIGN KEY (`started_by`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_from_thread_id_ai_thread_id_fk` FOREIGN KEY (`from_thread_id`) REFERENCES `ai_thread`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_note_id_note_id_fk` FOREIGN KEY (`note_id`) REFERENCES `note`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `ai_thread_edition_idx` ON `ai_thread` (`edition_id`,`updated_at`);