CREATE TABLE `ai_message` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`thread_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`kind` enum('user','assistant','topic') NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin,
	`assistant_id` char(26) character set ascii collate ascii_bin,
	`prompt_id` char(26) character set ascii collate ascii_bin,
	`text` mediumtext NOT NULL,
	`focus_cue_id` char(26) character set ascii collate ascii_bin,
	`state` enum('waiting','running','done','failed','stopped','interrupted') NOT NULL DEFAULT 'done',
	`ending` varchar(16) character set ascii collate ascii_bin,
	`error` varchar(1000),
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `ai_message_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `ai_run` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin,
	`message_id` char(26) character set ascii collate ascii_bin,
	`assistant_id` char(26) character set ascii collate ascii_bin,
	`user_id` char(26) character set ascii collate ascii_bin,
	`payer_id` char(26) character set ascii collate ascii_bin,
	`edition_id` char(26) character set ascii collate ascii_bin,
	`model_id` char(26) character set ascii collate ascii_bin,
	`provider` varchar(16) character set ascii collate ascii_bin NOT NULL,
	`model` varchar(128) character set ascii collate ascii_bin NOT NULL,
	`context` json NOT NULL,
	`state` enum('waiting','running','done','failed','stopped','interrupted') NOT NULL DEFAULT 'waiting',
	`rough_input` int unsigned,
	`input` int unsigned,
	`cached` int unsigned,
	`cache_write` int unsigned,
	`output` int unsigned,
	`reasoning` int unsigned,
	`web_searches` int unsigned,
	`currency` varchar(3) character set ascii collate ascii_bin,
	`cost` decimal(16,8),
	`guessed` boolean NOT NULL DEFAULT false,
	`claimed_by` varchar(80),
	`claimed_at` datetime(3),
	`created_at` datetime(3) NOT NULL,
	`finished_at` datetime(3),
	CONSTRAINT `ai_run_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `ai_thread` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`project_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`kind` enum('private','shared') NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin,
	`assistant_id` char(26) character set ascii collate ascii_bin,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `ai_thread_id` PRIMARY KEY(`id`),
	CONSTRAINT `ai_thread_private_uq` UNIQUE(`user_id`,`assistant_id`)
);
--> statement-breakpoint
ALTER TABLE `ai_message` ADD CONSTRAINT `ai_message_thread_id_ai_thread_id_fk` FOREIGN KEY (`thread_id`) REFERENCES `ai_thread`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_message` ADD CONSTRAINT `ai_message_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_message` ADD CONSTRAINT `ai_message_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_run` ADD CONSTRAINT `ai_run_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_run` ADD CONSTRAINT `ai_run_message_id_ai_message_id_fk` FOREIGN KEY (`message_id`) REFERENCES `ai_message`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_run` ADD CONSTRAINT `ai_run_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_run` ADD CONSTRAINT `ai_run_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_run` ADD CONSTRAINT `ai_run_payer_id_user_id_fk` FOREIGN KEY (`payer_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_run` ADD CONSTRAINT `ai_run_model_id_llm_model_id_fk` FOREIGN KEY (`model_id`) REFERENCES `llm_model`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ai_thread` ADD CONSTRAINT `ai_thread_assistant_id_assistant_id_fk` FOREIGN KEY (`assistant_id`) REFERENCES `assistant`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `ai_message_thread_idx` ON `ai_message` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_run_state_idx` ON `ai_run` (`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_run_payer_idx` ON `ai_run` (`payer_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_run_message_idx` ON `ai_run` (`message_id`);--> statement-breakpoint
CREATE INDEX `ai_run_model_idx` ON `ai_run` (`model_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_thread_project_idx` ON `ai_thread` (`project_id`,`kind`);