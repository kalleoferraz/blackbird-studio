ALTER TABLE `edition` ADD `speech_units` double DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `edition` ADD `speech_ms` bigint unsigned DEFAULT 0 NOT NULL;--> statement-breakpoint
-- The original edition takes over what its project learned so far.
UPDATE `edition` e JOIN `project` p ON p.`id` = e.`project_id` SET e.`speech_units` = p.`speech_units`, e.`speech_ms` = p.`speech_ms` WHERE e.`is_original` = true;
