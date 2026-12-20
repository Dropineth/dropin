CREATE TABLE `tree_lucky_preview_rounds` (
	`round_no` integer PRIMARY KEY NOT NULL,
	`winner` integer,
	`sealed` integer,
	`frozen` integer
);
--> statement-breakpoint
ALTER TABLE `tree_lucky_rehearsals` ADD `round_no` integer;--> statement-breakpoint
ALTER TABLE `tree_lucky_rehearsals` ADD `seat` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `one_slot_per_preview_round` ON `tree_lucky_rehearsals` (`round_no`,`seat`);