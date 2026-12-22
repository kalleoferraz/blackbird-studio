CREATE TABLE `trashed_file` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`asset_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`original_path` varchar(255) NOT NULL,
	`path` varchar(255) NOT NULL,
	`lightweight_path` varchar(255),
	`size` bigint unsigned NOT NULL,
	`row` json NOT NULL,
	`deleted_by_user_id` char(26) character set ascii collate ascii_bin,
	`deleted_at` datetime(3) NOT NULL,
	CONSTRAINT `trashed_file_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `project` ADD `trash_hours` smallint unsigned DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE `trashed_file` ADD CONSTRAINT `trashed_file_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `trashed_file` ADD CONSTRAINT `trashed_file_deleted_by_user_id_user_id_fk` FOREIGN KEY (`deleted_by_user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `trashed_file_project_idx` ON `trashed_file` (`project_id`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `trashed_file_asset_idx` ON `trashed_file` (`asset_id`);