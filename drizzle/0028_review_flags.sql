ALTER TABLE `character` ADD `removed_in_original` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `character_edition` ADD `review` enum('removed','translation','audio','consistency') DEFAULT 'translation';--> statement-breakpoint
ALTER TABLE `character_edition` ADD `review_info` json;--> statement-breakpoint
ALTER TABLE `character_edition` ADD `removed` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `cue` ADD `review` enum('removed','translation','audio','consistency');--> statement-breakpoint
ALTER TABLE `cue` ADD `review_info` json;--> statement-breakpoint
UPDATE `character_edition` SET `review` = IF(`to_translate`, 'translation', NULL);--> statement-breakpoint
UPDATE `cue` SET `review` = 'translation' WHERE `to_translate` = 1;