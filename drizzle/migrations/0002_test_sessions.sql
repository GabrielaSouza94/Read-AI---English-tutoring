ALTER TABLE `attempts` ADD `session_id` text;--> statement-breakpoint
CREATE INDEX `attempts_session_idx` ON `attempts` (`session_id`);--> statement-breakpoint
ALTER TABLE `test_results` ADD `session_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `test_results_participant_test_session_idx` ON `test_results` (`participant_id`,`test_id`,`session_id`);