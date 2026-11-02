CREATE TABLE `coupon_redemptions` (
	`order_id` text PRIMARY KEY NOT NULL,
	`coupon_code` text NOT NULL,
	`customer_key` text NOT NULL,
	`discount_minor` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`coupon_code`) REFERENCES `coupons`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coupon_redemptions_customer_unique` ON `coupon_redemptions` (`coupon_code`,`customer_key`);--> statement-breakpoint
CREATE TABLE `coupons` (
	`code` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`value` integer NOT NULL,
	`min_subtotal_minor` integer DEFAULT 0 NOT NULL,
	`max_discount_minor` integer,
	`category_id` text,
	`starts_at` text,
	`ends_at` text,
	`usage_limit` integer,
	`used_count` integer DEFAULT 0 NOT NULL,
	`once_per_customer` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "coupons_value_check" CHECK(("coupons"."type" = 'percent' AND "coupons"."value" BETWEEN 1 AND 90) OR ("coupons"."type" = 'fixed' AND "coupons"."value" > 0)),
	CONSTRAINT "coupons_usage_check" CHECK("coupons"."used_count" >= 0 AND ("coupons"."usage_limit" IS NULL OR "coupons"."used_count" <= "coupons"."usage_limit"))
);
--> statement-breakpoint
ALTER TABLE `orders` ADD `coupon_code` text;