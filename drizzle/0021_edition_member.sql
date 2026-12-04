CREATE TABLE `edition_member` (
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`edition_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`role` enum('editor','voice_actor','translator','reviewer','reader') NOT NULL,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `edition_member_user_id_edition_id_pk` PRIMARY KEY(`user_id`,`edition_id`)
);
--> statement-breakpoint
ALTER TABLE `edition_member` ADD CONSTRAINT `edition_member_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `edition_member` ADD CONSTRAINT `edition_member_edition_id_edition_id_fk` FOREIGN KEY (`edition_id`) REFERENCES `edition`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `edition_member` ADD CONSTRAINT `edition_member_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `edition_member_edition_idx` ON `edition_member` (`edition_id`);--> statement-breakpoint
CREATE INDEX `edition_member_project_user_idx` ON `edition_member` (`project_id`,`user_id`);