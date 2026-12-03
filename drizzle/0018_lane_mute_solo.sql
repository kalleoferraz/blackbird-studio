-- Mute and solo of a lane. Only added when missing: a database that ran this branch's first version (as 0017) has them already.
SET @has := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'lane' AND column_name = 'muted');
--> statement-breakpoint
SET @sql := IF(@has = 0, 'ALTER TABLE `lane` ADD `muted` boolean DEFAULT false NOT NULL', 'DO 0');
--> statement-breakpoint
PREPARE add_col FROM @sql;
--> statement-breakpoint
EXECUTE add_col;
--> statement-breakpoint
DEALLOCATE PREPARE add_col;
--> statement-breakpoint
SET @has := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'lane' AND column_name = 'solo');
--> statement-breakpoint
SET @sql := IF(@has = 0, 'ALTER TABLE `lane` ADD `solo` boolean DEFAULT false NOT NULL', 'DO 0');
--> statement-breakpoint
PREPARE add_col FROM @sql;
--> statement-breakpoint
EXECUTE add_col;
--> statement-breakpoint
DEALLOCATE PREPARE add_col;