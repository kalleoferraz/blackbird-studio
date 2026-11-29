CREATE TABLE `document` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`group_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`title` varchar(200) NOT NULL,
	`position` int NOT NULL,
	`text_md` mediumtext NOT NULL,
	`revision` int NOT NULL,
	`created_by_user_id` char(26) character set ascii collate ascii_bin,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `document_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `document_group` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`name` varchar(80) character set utf8mb4 collate utf8mb4_unicode_ci NOT NULL,
	`position` int NOT NULL,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `document_group_id` PRIMARY KEY(`id`),
	CONSTRAINT `document_group_name_uq` UNIQUE(`project_id`,`name`)
);
--> statement-breakpoint
ALTER TABLE `note` ADD `document_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `project` ADD `documents_ready` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `reference` ADD `document_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `document` ADD CONSTRAINT `document_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document` ADD CONSTRAINT `document_group_id_document_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `document_group`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document` ADD CONSTRAINT `document_created_by_user_id_user_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_group` ADD CONSTRAINT `document_group_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `document_group_idx` ON `document` (`group_id`);--> statement-breakpoint
CREATE INDEX `document_project_idx` ON `document` (`project_id`);--> statement-breakpoint
ALTER TABLE `note` ADD CONSTRAINT `note_document_id_document_id_fk` FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reference` ADD CONSTRAINT `reference_document_id_document_id_fk` FOREIGN KEY (`document_id`) REFERENCES `document`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `note_document_idx` ON `note` (`document_id`);