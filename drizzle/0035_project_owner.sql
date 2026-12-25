ALTER TABLE `project` ADD `owner_user_id` char(26) character set ascii collate ascii_bin;--> statement-breakpoint
ALTER TABLE `project` ADD CONSTRAINT `project_owner_user_id_user_id_fk` FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE `project` SET `owner_user_id` = (SELECT m.`user_id` FROM `membership` m WHERE m.`project_id` = `project`.`id` AND m.`role` = 'author' ORDER BY m.`created_at`, m.`user_id` LIMIT 1) WHERE `owner_user_id` IS NULL;
