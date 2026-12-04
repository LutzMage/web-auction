CREATE TABLE "items" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"family" text NOT NULL,
	"starting_price" integer NOT NULL,
	CONSTRAINT "items_starting_price_positive" CHECK (starting_price > 0)
);
--> statement-breakpoint
CREATE TABLE "room_wallets" (
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"money" integer DEFAULT 500 NOT NULL,
	CONSTRAINT "room_wallets_room_id_user_id_pk" PRIMARY KEY("room_id","user_id"),
	CONSTRAINT "room_wallets_money_nonnegative" CHECK (money >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"buyer_id" uuid NOT NULL,
	"marked_id" uuid NOT NULL,
	"price" integer NOT NULL,
	"sold_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_room_item_key" UNIQUE("room_id","item_id"),
	CONSTRAINT "sales_price_positive" CHECK (price > 0)
);
--> statement-breakpoint
ALTER TABLE "room_wallets" ADD CONSTRAINT "room_wallets_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_wallets" ADD CONSTRAINT "room_wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_marked_id_users_id_fk" FOREIGN KEY ("marked_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;