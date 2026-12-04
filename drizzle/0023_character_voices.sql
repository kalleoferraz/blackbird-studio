CREATE TABLE `character_voice` (
	`character_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`voice_id` varchar(64) character set ascii collate ascii_bin NOT NULL,
	`voice_name` varchar(100) NOT NULL,
	`voice_source` enum('account','public','clone','designed'),
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `character_voice_character_id_voice_id_pk` PRIMARY KEY(`character_id`,`voice_id`)
);
--> statement-breakpoint
ALTER TABLE `character_edition` ADD `voice_id` varchar(64) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `character_edition` ADD `voice_name` varchar(100);--> statement-breakpoint
ALTER TABLE `character_edition` ADD `voice_source` enum('account','public','clone','designed');--> statement-breakpoint
ALTER TABLE `character_voice` ADD CONSTRAINT `character_voice_character_id_character_id_fk` FOREIGN KEY (`character_id`) REFERENCES `character`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Each character's current voice starts its list.
INSERT IGNORE INTO `character_voice` (`character_id`, `voice_id`, `voice_name`, `voice_source`, `created_at`)
  SELECT `id`, `voice_id`, COALESCE(`voice_name`, `voice_id`), `voice_source`, `updated_at` FROM `character` WHERE `voice_id` IS NOT NULL;
