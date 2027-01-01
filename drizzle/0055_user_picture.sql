CREATE TABLE `user_picture` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`media_type` varchar(32) character set ascii collate ascii_bin NOT NULL,
	`data` mediumblob NOT NULL,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `user_picture_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_picture_user_uq` UNIQUE(`user_id`)
);
--> statement-breakpoint
ALTER TABLE `user` ADD `picture_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `user_picture` ADD CONSTRAINT `user_picture_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;