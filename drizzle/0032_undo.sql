CREATE TABLE `undo_step` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`edition_id` char(26) character set ascii collate ascii_bin,
	`need` varchar(40) character set ascii collate ascii_bin NOT NULL,
	`data` mediumblob NOT NULL,
	`undone` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `undo_step_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `undo_step` ADD CONSTRAINT `undo_step_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `undo_step` ADD CONSTRAINT `undo_step_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `undo_step_project_idx` ON `undo_step` (`project_id`,`created_at`);