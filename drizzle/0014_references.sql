CREATE TABLE `reference` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`ref_key` varchar(24) character set utf8mb4 collate utf8mb4_unicode_ci NOT NULL,
	`link` varchar(2048),
	`text_md` text NOT NULL,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `reference_id` PRIMARY KEY(`id`),
	CONSTRAINT `reference_project_ref_key_uq` UNIQUE(`project_id`,`ref_key`)
);
--> statement-breakpoint
ALTER TABLE `note` ADD `reference_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `note` ADD `character_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `reference` ADD CONSTRAINT `reference_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `note` ADD CONSTRAINT `note_reference_id_reference_id_fk` FOREIGN KEY (`reference_id`) REFERENCES `reference`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `note` ADD CONSTRAINT `note_character_id_character_id_fk` FOREIGN KEY (`character_id`) REFERENCES `character`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `note_character_idx` ON `note` (`character_id`);--> statement-breakpoint
CREATE INDEX `note_reference_idx` ON `note` (`reference_id`);