CREATE TABLE `cue_version` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`cue_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`text_md` text NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin,
	`assistant_id` char(26) character set ascii collate ascii_bin,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `cue_version_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `removed_cue` (
	`cue_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`kept` boolean NOT NULL,
	`segment_id` char(26) character set ascii collate ascii_bin,
	`scene_id` char(26) character set ascii collate ascii_bin,
	`after_cue_id` char(26) character set ascii collate ascii_bin,
	`data` mediumblob,
	`removed_by_user_id` char(26) character set ascii collate ascii_bin,
	`removed_at` datetime(3) NOT NULL,
	CONSTRAINT `removed_cue_cue_id` PRIMARY KEY(`cue_id`)
);
--> statement-breakpoint
ALTER TABLE `cue_version` ADD CONSTRAINT `cue_version_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cue_version` ADD CONSTRAINT `cue_version_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cue_version` ADD CONSTRAINT `cue_version_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `removed_cue` ADD CONSTRAINT `removed_cue_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `removed_cue` ADD CONSTRAINT `removed_cue_removed_by_user_id_user_id_fk` FOREIGN KEY (`removed_by_user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `cue_version_cue_idx` ON `cue_version` (`cue_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `removed_cue_segment_idx` ON `removed_cue` (`segment_id`,`removed_at`);--> statement-breakpoint
CREATE INDEX `removed_cue_project_idx` ON `removed_cue` (`project_id`,`removed_at`);