CREATE TABLE `ai_trace` (
	`run_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`request` mediumtext,
	`response` mediumtext,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `ai_trace_run_id` PRIMARY KEY(`run_id`)
);
--> statement-breakpoint
ALTER TABLE `ai_run` ADD `traced` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_trace` ADD CONSTRAINT `ai_trace_run_id_ai_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `ai_run`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `ai_trace_created_idx` ON `ai_trace` (`created_at`);