CREATE TABLE `user_setting` (
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`key` varchar(64) character set ascii collate ascii_bin NOT NULL,
	`value` text NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `user_setting_user_id_key_pk` PRIMARY KEY(`user_id`,`key`)
);
--> statement-breakpoint
ALTER TABLE `user_setting` ADD CONSTRAINT `user_setting_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;