-- The chapter's project foreign key needs an index of its own before the old unique (project, position) index goes.
CREATE INDEX `chapter_project_idx` ON `chapter` (`project_id`);--> statement-breakpoint
ALTER TABLE `chapter` DROP INDEX `chapter_project_position_uq`;--> statement-breakpoint
ALTER TABLE `chapter` ADD `edition_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `chapter` ADD `source_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `cue` ADD `source_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `cue` ADD `to_translate` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `scene` ADD `source_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `segment` ADD `source_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `chapter` ADD CONSTRAINT `chapter_edition_position_uq` UNIQUE(`edition_id`,`position`);--> statement-breakpoint
ALTER TABLE `chapter` ADD CONSTRAINT `chapter_edition_id_edition_id_fk` FOREIGN KEY (`edition_id`) REFERENCES `edition`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `chapter_source_idx` ON `chapter` (`source_id`);--> statement-breakpoint
CREATE INDEX `cue_source_idx` ON `cue` (`source_id`);--> statement-breakpoint
CREATE INDEX `scene_source_idx` ON `scene` (`source_id`);--> statement-breakpoint
CREATE INDEX `segment_source_idx` ON `segment` (`source_id`);
