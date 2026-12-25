UPDATE `llm_model` SET `enabled` = `enabled` AND `added`;--> statement-breakpoint
ALTER TABLE `llm_model` MODIFY COLUMN `enabled` boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE `llm_model` DROP COLUMN `added`;