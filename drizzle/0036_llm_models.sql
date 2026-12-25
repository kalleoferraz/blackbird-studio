CREATE TABLE `llm_model` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`provider` varchar(16) character set ascii collate ascii_bin NOT NULL,
	`model` varchar(128) character set ascii collate ascii_bin NOT NULL,
	`name` varchar(100) NOT NULL,
	`context_tokens` int unsigned,
	`max_output` int unsigned,
	`enabled` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `llm_model_id` PRIMARY KEY(`id`),
	CONSTRAINT `llm_model_uq` UNIQUE(`provider`,`model`)
);
--> statement-breakpoint
CREATE TABLE `llm_price` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`model_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`valid_from` datetime(3) NOT NULL,
	`currency` varchar(3) character set ascii collate ascii_bin NOT NULL,
	`input` decimal(14,6) NOT NULL,
	`cached` decimal(14,6),
	`cache_write` decimal(14,6),
	`output` decimal(14,6) NOT NULL,
	`long_from` int unsigned,
	`long_input` decimal(14,6),
	`long_cached` decimal(14,6),
	`long_cache_write` decimal(14,6),
	`long_output` decimal(14,6),
	`web_search` decimal(14,6),
	CONSTRAINT `llm_price_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `llm_price` ADD CONSTRAINT `llm_price_model_id_llm_model_id_fk` FOREIGN KEY (`model_id`) REFERENCES `llm_model`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `llm_price_model_idx` ON `llm_price` (`model_id`,`valid_from`);