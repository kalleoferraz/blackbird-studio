CREATE TABLE `assistant` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`nickname` varchar(60) NOT NULL,
	`colour` char(7) character set ascii collate ascii_bin NOT NULL,
	`model_id` char(26) character set ascii collate ascii_bin,
	`prompt` text NOT NULL,
	`context` json NOT NULL,
	`removed_at` datetime(3),
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `assistant_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `project` ADD `ai_prompt` text;--> statement-breakpoint
ALTER TABLE `assistant` ADD CONSTRAINT `assistant_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `assistant` ADD CONSTRAINT `assistant_model_id_llm_model_id_fk` FOREIGN KEY (`model_id`) REFERENCES `llm_model`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `assistant_project_idx` ON `assistant` (`project_id`);