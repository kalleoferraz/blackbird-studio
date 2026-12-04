CREATE TABLE `edition_member_character` (
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`edition_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`character_id` char(26) character set ascii collate ascii_bin NOT NULL,
	CONSTRAINT `edition_member_character_user_id_edition_id_character_id_pk` PRIMARY KEY(`user_id`,`edition_id`,`character_id`)
);
--> statement-breakpoint
ALTER TABLE `edition_member_character` ADD CONSTRAINT `edition_member_character_character_id_character_id_fk` FOREIGN KEY (`character_id`) REFERENCES `character`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `edition_member_character` ADD CONSTRAINT `emc_member_fk` FOREIGN KEY (`user_id`,`edition_id`) REFERENCES `edition_member`(`user_id`,`edition_id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `edition_member_character_character_idx` ON `edition_member_character` (`character_id`);