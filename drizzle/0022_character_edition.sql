CREATE TABLE `character_edition` (
	`character_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`edition_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` text,
	`to_translate` boolean NOT NULL DEFAULT true,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `character_edition_character_id_edition_id_pk` PRIMARY KEY(`character_id`,`edition_id`)
);
--> statement-breakpoint
ALTER TABLE `character_edition` ADD CONSTRAINT `character_edition_character_id_character_id_fk` FOREIGN KEY (`character_id`) REFERENCES `character`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `character_edition` ADD CONSTRAINT `character_edition_edition_id_edition_id_fk` FOREIGN KEY (`edition_id`) REFERENCES `edition`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `character_edition_edition_idx` ON `character_edition` (`edition_id`);