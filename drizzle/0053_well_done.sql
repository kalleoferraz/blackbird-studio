ALTER TABLE `ai_message` ADD `well_done` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_message` ADD `well_done_at` datetime(3);--> statement-breakpoint
ALTER TABLE `ai_message` ADD `well_done_by` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `ai_message` ADD CONSTRAINT `ai_message_well_done_by_user_id_fk` FOREIGN KEY (`well_done_by`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;