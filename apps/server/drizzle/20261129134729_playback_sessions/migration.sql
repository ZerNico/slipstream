CREATE TABLE `playback_sessions` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`sign_in_id` text NOT NULL,
	`request` text NOT NULL,
	`device_name` text,
	`origin` text NOT NULL,
	`created_at` integer NOT NULL,
	`seen_at` integer NOT NULL,
	CONSTRAINT `fk_playback_sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_playback_sessions_sign_in_id_sessions_id_fk` FOREIGN KEY (`sign_in_id`) REFERENCES `sessions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `playback_sessions_sign_in_idx` ON `playback_sessions` (`sign_in_id`);--> statement-breakpoint
CREATE INDEX `playback_sessions_user_idx` ON `playback_sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `playback_sessions_seen_idx` ON `playback_sessions` (`seen_at`);