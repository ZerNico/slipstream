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
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `segments` ADD `evicted` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `recording_file_segments_segment_idx` ON `recording_file_segments` (`capture_id`,`sequence`);