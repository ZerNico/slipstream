CREATE TABLE `capture_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`capture_id` text NOT NULL,
	`at` integer NOT NULL,
	`level` text NOT NULL,
	`message` text NOT NULL,
	CONSTRAINT `fk_capture_logs_capture_id_captures_id_fk` FOREIGN KEY (`capture_id`) REFERENCES `captures`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `captures` (
	`id` text PRIMARY KEY,
	`channel_id` text NOT NULL,
	`source_stream_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`state` text NOT NULL,
	`error` text,
	`stats` text NOT NULL,
	`stream_info` text,
	`directory` text NOT NULL,
	`sequence_base` integer,
	`discontinuity_base` integer,
	CONSTRAINT `fk_captures_channel_id_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `channel_streams` (
	`id` text PRIMARY KEY,
	`channel_id` text NOT NULL,
	`source_stream_id` text NOT NULL,
	`priority` integer NOT NULL,
	CONSTRAINT `fk_channel_streams_channel_id_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_channel_streams_source_stream_id_source_streams_id_fk` FOREIGN KEY (`source_stream_id`) REFERENCES `source_streams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `channels` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`number` integer,
	`logo_url` text,
	`guide_channel_id` text,
	`favourite` integer NOT NULL,
	`hidden` integer NOT NULL,
	`removed_at` integer,
	`merged_into` text
);
--> statement-breakpoint
CREATE TABLE `channels_apart` (
	`channel_a` text NOT NULL,
	`channel_b` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `channels_apart_pk` PRIMARY KEY(`channel_a`, `channel_b`),
	CONSTRAINT `fk_channels_apart_channel_a_channels_id_fk` FOREIGN KEY (`channel_a`) REFERENCES `channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_channels_apart_channel_b_channels_id_fk` FOREIGN KEY (`channel_b`) REFERENCES `channels`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `collections` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`rank` integer NOT NULL,
	`matcher` text NOT NULL,
	`labels` text NOT NULL,
	`layout` text NOT NULL,
	`retention` text,
	`rule_id` text REFERENCES rules(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `device_codes` (
	`device_code_hash` text PRIMARY KEY,
	`user_code` text NOT NULL,
	`device_name` text NOT NULL,
	`device_kind` text NOT NULL,
	`status` text NOT NULL,
	`user_id` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_polled_at` integer,
	`household` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_device_codes_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer,
	`revoked_at` integer,
	`household` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_devices_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `episode_history` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`rule_id` text,
	`show_key` text NOT NULL,
	`season` integer,
	`episode` integer,
	`subtitle_key` text,
	`film_year` integer,
	`class` text NOT NULL,
	`aired_at` integer NOT NULL,
	`channel_id` text NOT NULL,
	`title` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_episode_history_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_episode_history_rule_id_rules_id_fk` FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `guide_channels` (
	`source_id` text NOT NULL,
	`xmltv_id` text NOT NULL,
	`display_name` text NOT NULL,
	`icon_url` text,
	CONSTRAINT `guide_channels_pk` PRIMARY KEY(`source_id`, `xmltv_id`),
	CONSTRAINT `fk_guide_channels_source_id_sources_id_fk` FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `invites` (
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
	`accepted_by` text,
	CONSTRAINT `fk_invites_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_invites_accepted_by_users_id_fk` FOREIGN KEY (`accepted_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `online_artwork` (
	`title_key` text PRIMARY KEY,
	`image_url` text,
	`looked_up_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `playback_states` (
	`user_id` text NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`position_millis` integer NOT NULL,
	`watched` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `playback_states_pk` PRIMARY KEY(`user_id`, `target_kind`, `target_id`),
	CONSTRAINT `fk_playback_states_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `programmes` (
	`rowid` integer PRIMARY KEY AUTOINCREMENT,
	`id` text NOT NULL,
	`source_id` text NOT NULL,
	`guide_channel_id` text NOT NULL,
	`start` integer NOT NULL,
	`end` integer NOT NULL,
	`title` text NOT NULL,
	`subtitle` text,
	`description` text,
	`categories` text NOT NULL,
	`episode` text,
	`original_air_date` text,
	`repeat` integer NOT NULL,
	`live` integer NOT NULL,
	`image_url` text,
	`online_image_url` text,
	CONSTRAINT `fk_programmes_source_id_sources_id_fk` FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `recording_declines` (
	`recording_id` text NOT NULL,
	`user_id` text NOT NULL,
	`declined_at` integer NOT NULL,
	CONSTRAINT `recording_declines_pk` PRIMARY KEY(`recording_id`, `user_id`),
	CONSTRAINT `fk_recording_declines_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_recording_declines_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `recording_file_segments` (
	`recording_id` text NOT NULL,
	`capture_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`offset` integer NOT NULL,
	`bytes` integer NOT NULL,
	CONSTRAINT `recording_file_segments_pk` PRIMARY KEY(`recording_id`, `capture_id`, `sequence`)
);
--> statement-breakpoint
CREATE TABLE `recording_files` (
	`recording_id` text PRIMARY KEY,
	`path` text NOT NULL,
	`bytes` integer NOT NULL,
	`created_at` integer NOT NULL,
	`retimed` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `recording_labels` (
	`recording_id` text NOT NULL,
	`label` text NOT NULL,
	CONSTRAINT `recording_labels_pk` PRIMARY KEY(`recording_id`, `label`),
	CONSTRAINT `fk_recording_labels_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `recording_owners` (
	`recording_id` text NOT NULL,
	`user_id` text NOT NULL,
	`added_at` integer NOT NULL,
	`added_by_rule_id` text REFERENCES rules(id) ON DELETE SET NULL,
	CONSTRAINT `recording_owners_pk` PRIMARY KEY(`recording_id`, `user_id`),
	CONSTRAINT `fk_recording_owners_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_recording_owners_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `recordings` (
	`id` text PRIMARY KEY,
	`programme_id` text,
	`channel_id` text NOT NULL,
	`start` integer NOT NULL,
	`end` integer NOT NULL,
	`title` text NOT NULL,
	`subtitle` text,
	`description` text,
	`categories` text NOT NULL,
	`episode` text,
	`original_air_date` text,
	`repeat` integer NOT NULL,
	`live` integer NOT NULL,
	`image_url` text,
	`padding_before_minutes` integer NOT NULL,
	`padding_after_minutes` integer NOT NULL,
	`state` text NOT NULL,
	`problems` text NOT NULL,
	`rule_id` text,
	`protected` integer NOT NULL,
	`pinned_collection_id` text,
	`export_status` text NOT NULL,
	`stopped_at` integer,
	`created_at` integer NOT NULL,
	`frame_at` integer,
	`frame_failures` integer DEFAULT 0 NOT NULL,
	`padding_source` text,
	`replaces_id` text REFERENCES recordings(id) ON DELETE SET NULL,
	`replaced_by_id` text REFERENCES recordings(id) ON DELETE SET NULL,
	`hidden_at` integer,
	`rerun_outcome` text,
	`rerun_until` integer,
	`rerun_attempts` integer DEFAULT 0 NOT NULL,
	`hidden_reason` text,
	`online_image_url` text,
	CONSTRAINT `fk_recordings_channel_id_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_recordings_rule_id_rules_id_fk` FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_recordings_pinned_collection_id_collections_id_fk` FOREIGN KEY (`pinned_collection_id`) REFERENCES `collections`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `rules` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`enabled` integer NOT NULL,
	`owner_id` text NOT NULL,
	`matcher` text NOT NULL,
	`padding_before_minutes` integer NOT NULL,
	`padding_after_minutes` integer NOT NULL,
	`retention` text NOT NULL,
	`collection_id` text,
	`export_template` text,
	`created_at` integer NOT NULL,
	`skip_repeats` integer DEFAULT true NOT NULL,
	`offer_declined` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_rules_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_rules_collection_id_collections_id_fk` FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `run_shifts` (
	`run_id` text PRIMARY KEY,
	`ticks` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `segments` (
	`capture_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`run_id` text NOT NULL,
	`start_ms` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	`bytes` integer NOT NULL,
	`path` text NOT NULL,
	`evicted` integer DEFAULT false NOT NULL,
	CONSTRAINT `segments_pk` PRIMARY KEY(`capture_id`, `sequence`),
	CONSTRAINT `fk_segments_capture_id_captures_id_fk` FOREIGN KEY (`capture_id`) REFERENCES `captures`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY,
	`token_hash` text NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	CONSTRAINT `fk_sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_sessions_device_id_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `source_streams` (
	`id` text PRIMARY KEY,
	`source_id` text NOT NULL,
	`upstream_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`tvg_id` text,
	`logo_url` text,
	`group` text,
	`channel_number` text,
	`last_seen_at` integer NOT NULL,
	`user_agent` text,
	`referrer` text,
	`first_seen_at` integer DEFAULT 0 NOT NULL,
	`ignored_at` integer,
	CONSTRAINT `fk_source_streams_source_id_sources_id_fk` FOREIGN KEY (`source_id`) REFERENCES `sources`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sources` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`config` text NOT NULL,
	`refresh_interval_minutes` integer NOT NULL,
	`max_streams` integer,
	`user_agent` text,
	`headers` text NOT NULL,
	`guide_cleanup` text NOT NULL,
	`enabled` integer NOT NULL,
	`health` text NOT NULL,
	`last_refresh_at` integer,
	`secret_headers` text,
	`kept_for_recordings` integer,
	`reviewed_at` integer,
	`auto_add_new` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY,
	`username` text NOT NULL,
	`display_name` text NOT NULL,
	`role` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`kind` text DEFAULT 'household' NOT NULL,
	`avatar_tone` text DEFAULT 'amber' NOT NULL,
	`pin_hash` text,
	`access` text,
	`last_seen_at` integer,
	`last_seen_from` text
);
--> statement-breakpoint
CREATE INDEX `capture_logs_capture_idx` ON `capture_logs` (`capture_id`,`at`);--> statement-breakpoint
CREATE INDEX `captures_channel_idx` ON `captures` (`channel_id`,`started_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_streams_unique` ON `channel_streams` (`channel_id`,`source_stream_id`);--> statement-breakpoint
CREATE INDEX `channel_streams_stream_idx` ON `channel_streams` (`source_stream_id`);--> statement-breakpoint
CREATE INDEX `channels_guide_idx` ON `channels` (`guide_channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `collections_rule_unique` ON `collections` (`rule_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `device_codes_user_code_unique` ON `device_codes` (`user_code`);--> statement-breakpoint
CREATE INDEX `devices_user_idx` ON `devices` (`user_id`);--> statement-breakpoint
CREATE INDEX `episode_history_user_show_idx` ON `episode_history` (`user_id`,`show_key`);--> statement-breakpoint
CREATE INDEX `episode_history_rule_idx` ON `episode_history` (`rule_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `invites_token_hash_unique` ON `invites` (`token_hash`);--> statement-breakpoint
CREATE INDEX `playback_states_updated_idx` ON `playback_states` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `programmes_id_unique` ON `programmes` (`id`);--> statement-breakpoint
CREATE INDEX `programmes_channel_time_idx` ON `programmes` (`guide_channel_id`,`start`);--> statement-breakpoint
CREATE INDEX `programmes_source_idx` ON `programmes` (`source_id`);--> statement-breakpoint
CREATE INDEX `programmes_end_idx` ON `programmes` (`end`);--> statement-breakpoint
CREATE INDEX `recording_file_segments_segment_idx` ON `recording_file_segments` (`capture_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `recording_labels_label_idx` ON `recording_labels` (`label`);--> statement-breakpoint
CREATE INDEX `recording_owners_user_idx` ON `recording_owners` (`user_id`);--> statement-breakpoint
CREATE INDEX `recordings_channel_time_idx` ON `recordings` (`channel_id`,`start`);--> statement-breakpoint
CREATE INDEX `recordings_state_idx` ON `recordings` (`state`);--> statement-breakpoint
CREATE INDEX `recordings_programme_idx` ON `recordings` (`programme_id`);--> statement-breakpoint
CREATE INDEX `rules_owner_idx` ON `rules` (`owner_id`);--> statement-breakpoint
CREATE INDEX `segments_capture_start_idx` ON `segments` (`capture_id`,`start_ms`);--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_hash_unique` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `source_streams_upstream_unique` ON `source_streams` (`source_id`,`upstream_id`);--> statement-breakpoint
CREATE INDEX `source_streams_tvg_idx` ON `source_streams` (`tvg_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
-- Full-text guide search. An external-content FTS5 table over programmes, kept in
-- sync by triggers so guide imports need no extra work. `remove_diacritics 2` makes "Ubersicht"
-- find "Übersicht".
CREATE VIRTUAL TABLE `programmes_fts` USING fts5(
	title,
	subtitle,
	description,
	content='programmes',
	content_rowid='rowid',
	tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `programmes_fts_insert` AFTER INSERT ON `programmes` BEGIN
	INSERT INTO `programmes_fts`(rowid, title, subtitle, description)
	VALUES (new.rowid, new.title, new.subtitle, new.description);
END;
--> statement-breakpoint
CREATE TRIGGER `programmes_fts_delete` AFTER DELETE ON `programmes` BEGIN
	INSERT INTO `programmes_fts`(`programmes_fts`, rowid, title, subtitle, description)
	VALUES ('delete', old.rowid, old.title, old.subtitle, old.description);
END;
--> statement-breakpoint
CREATE TRIGGER `programmes_fts_update` AFTER UPDATE ON `programmes` BEGIN
	INSERT INTO `programmes_fts`(`programmes_fts`, rowid, title, subtitle, description)
	VALUES ('delete', old.rowid, old.title, old.subtitle, old.description);
	INSERT INTO `programmes_fts`(rowid, title, subtitle, description)
	VALUES (new.rowid, new.title, new.subtitle, new.description);
END;
