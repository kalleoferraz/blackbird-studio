CREATE TABLE `edition` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`language` varchar(16) NOT NULL,
	`title` varchar(200) NOT NULL,
	`subtitle` varchar(200),
	`nickname` varchar(200),
	`source_edition_id` char(26) character set ascii collate ascii_bin,
	`is_original` boolean NOT NULL DEFAULT false,
	`folder` varchar(120),
	`cover_asset_id` char(26) character set ascii collate ascii_bin,
	`created_by_user_id` char(26) character set ascii collate ascii_bin,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `edition_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `edition` ADD CONSTRAINT `edition_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `edition` ADD CONSTRAINT `edition_cover_asset_id_asset_id_fk` FOREIGN KEY (`cover_asset_id`) REFERENCES `asset`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `edition` ADD CONSTRAINT `edition_created_by_user_id_user_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `edition_project_idx` ON `edition` (`project_id`);