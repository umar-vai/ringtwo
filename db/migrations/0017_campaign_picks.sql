CREATE TABLE `campaign_picks` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign` text NOT NULL,
	`channel` text NOT NULL,
	`items` text NOT NULL,
	`item_count` integer NOT NULL,
	`total_minor` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT "campaign_picks_channel_check" CHECK("campaign_picks"."channel" IN ('whatsapp', 'website'))
);
--> statement-breakpoint
CREATE INDEX `campaign_picks_created_idx` ON `campaign_picks` (`campaign`,`created_at`);
