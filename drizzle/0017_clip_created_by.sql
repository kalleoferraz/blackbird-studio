ALTER TABLE `clip` ADD `created_by_user_id` char(26) character set ascii collate ascii_bin;
--> statement-breakpoint
ALTER TABLE `clip` ADD CONSTRAINT `clip_created_by_user_id_user_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Generated takes: whoever generated them.
UPDATE `clip` c JOIN `generation` g ON g.`clip_id` = c.`id` SET c.`created_by_user_id` = g.`created_by_user_id` WHERE c.`created_by_user_id` IS NULL AND g.`created_by_user_id` IS NOT NULL;
--> statement-breakpoint
-- The other takes, in a project with a single author: that author (cues keep no creator of their own).
UPDATE `clip` c JOIN `cue` q ON q.`id` = c.`cue_id` JOIN `scene` s ON s.`id` = q.`scene_id` JOIN `segment` sg ON sg.`id` = s.`segment_id` JOIN `chapter` ch ON ch.`id` = sg.`chapter_id`
  JOIN (SELECT `project_id`, MIN(`user_id`) AS `user_id` FROM `membership` WHERE `role` = 'author' GROUP BY `project_id` HAVING COUNT(*) = 1) a ON a.`project_id` = ch.`project_id`
  SET c.`created_by_user_id` = a.`user_id` WHERE c.`created_by_user_id` IS NULL;