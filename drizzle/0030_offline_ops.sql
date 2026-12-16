CREATE TABLE `applied_op` (
	`id` char(26) character set ascii collate ascii_bin NOT NULL,
	`user_id` char(26) character set ascii collate ascii_bin NOT NULL,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `applied_op_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `applied_op` ADD CONSTRAINT `applied_op_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `applied_op_created_idx` ON `applied_op` (`created_at`);