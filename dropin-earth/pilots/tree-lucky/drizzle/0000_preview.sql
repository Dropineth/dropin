CREATE TABLE `tree_lucky_rehearsals` (
	`lookup` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`created` integer NOT NULL,
	`receipt` text,
	`selected` integer,
	`confirmed` integer,
	`reversed` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_rehearsal_order` ON `tree_lucky_rehearsals` (`order_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_rehearsal_receipt` ON `tree_lucky_rehearsals` (`receipt`);