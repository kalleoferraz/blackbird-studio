ALTER TABLE `ai_thread` ADD `context` json;--> statement-breakpoint
UPDATE `ai_thread` t JOIN `assistant` a ON a.`id` = COALESCE(t.`assistant_id`, t.`lead_id`, (SELECT MIN(m.`assistant_id`) FROM `ai_thread_assistant` m WHERE m.`thread_id` = t.`id`)) SET t.`context` = a.`context`;
