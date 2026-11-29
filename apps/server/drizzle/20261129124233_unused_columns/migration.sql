PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_invites` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL,
	`sealed_token` text NOT NULL,
	`name` text NOT NULL,
	`access` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer,
	`used_at` integer,
	`revoked_at` integer,
	CONSTRAINT `fk_invites_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_invites`(`id`, `token_hash`, `sealed_token`, `name`, `access`, `created_by`, `created_at`, `expires_at`, `used_at`, `revoked_at`) SELECT `id`, `token_hash`, `sealed_token`, `name`, `access`, `created_by`, `created_at`, `expires_at`, `used_at`, `revoked_at` FROM `invites`;--> statement-breakpoint
DROP TABLE `invites`;--> statement-breakpoint
ALTER TABLE `__new_invites` RENAME TO `invites`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `invites_token_hash_unique` ON `invites` (`token_hash`);--> statement-breakpoint
ALTER TABLE `channels` DROP COLUMN `merged_into`;--> statement-breakpoint
ALTER TABLE `recording_files` DROP COLUMN `retimed`;--> statement-breakpoint
ALTER TABLE `recordings` DROP COLUMN `export_status`;--> statement-breakpoint
ALTER TABLE `rules` DROP COLUMN `export_template`;--> statement-breakpoint
ALTER TABLE `source_streams` DROP COLUMN `ignored_at`;