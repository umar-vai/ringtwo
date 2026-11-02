CREATE TABLE `customers` (
	`id` text PRIMARY KEY NOT NULL,
	`google_sub` text NOT NULL,
	`email` text NOT NULL,
	`email_hash` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`last_login_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `customers_google_sub_unique` ON `customers` (`google_sub`);--> statement-breakpoint
CREATE TABLE `legacy_order_lines` (
	`woo_id` integer NOT NULL,
	`line_no` integer NOT NULL,
	`product_id` text,
	`title` text NOT NULL,
	`ring_size` text,
	`quantity` integer NOT NULL,
	`line_total_minor` integer NOT NULL,
	PRIMARY KEY(`woo_id`, `line_no`),
	FOREIGN KEY (`woo_id`) REFERENCES `legacy_orders`(`woo_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `legacy_order_lines_product_idx` ON `legacy_order_lines` (`product_id`);--> statement-breakpoint
CREATE TABLE `legacy_orders` (
	`woo_id` integer PRIMARY KEY NOT NULL,
	`number` text NOT NULL,
	`status` text NOT NULL,
	`total_minor` integer NOT NULL,
	`shipping_minor` integer DEFAULT 0 NOT NULL,
	`discount_minor` integer DEFAULT 0 NOT NULL,
	`payment_method` text DEFAULT '' NOT NULL,
	`district_code` text,
	`customer_cipher` text NOT NULL,
	`phone_hash` text,
	`email_hash` text,
	`created_at` text NOT NULL,
	`imported_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `legacy_orders_created_idx` ON `legacy_orders` (`created_at`);--> statement-breakpoint
CREATE INDEX `legacy_orders_phone_idx` ON `legacy_orders` (`phone_hash`);--> statement-breakpoint
CREATE INDEX `legacy_orders_email_idx` ON `legacy_orders` (`email_hash`);--> statement-breakpoint
ALTER TABLE `orders` ADD `customer_id` text REFERENCES customers(id);--> statement-breakpoint
CREATE INDEX `orders_customer_idx` ON `orders` (`customer_id`,`created_at`);