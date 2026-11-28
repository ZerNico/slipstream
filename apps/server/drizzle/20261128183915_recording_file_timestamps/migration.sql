CREATE TABLE `run_shifts` (
	`run_id` text PRIMARY KEY,
	`ticks` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `recording_files` ADD `retimed` integer DEFAULT false NOT NULL;