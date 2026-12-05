CREATE TABLE "game_players" (
	"game_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"money" integer DEFAULT 800 NOT NULL,
	"banned" boolean DEFAULT false NOT NULL,
	"points" integer,
	"place" integer,
	CONSTRAINT "game_players_game_id_user_id_pk" PRIMARY KEY("game_id","user_id"),
	CONSTRAINT "game_players_money_nonnegative" CHECK (money >= 0)
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "games_status" CHECK (status IN ('running', 'finished', 'abandoned'))
);
--> statement-breakpoint
ALTER TABLE "room_wallets" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "room_wallets" CASCADE;--> statement-breakpoint
ALTER TABLE "sales" DROP CONSTRAINT "sales_room_item_key";--> statement-breakpoint
-- Hand edit: the items already exist (0005), so add the column, fill it by rarity from the price, then require it.
-- A price outside the four rarities leaves NULL, and SET NOT NULL fails the migration instead of guessing.
ALTER TABLE "items" ADD COLUMN "points" integer;--> statement-breakpoint
UPDATE "items" SET "points" = CASE "starting_price" WHEN 40 THEN 20 WHEN 70 THEN 40 WHEN 100 THEN 60 WHEN 140 THEN 80 END;--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "points" SET NOT NULL;--> statement-breakpoint
-- Hand edit: spec 003's sales belong to no game; spec 004 approves deleting them (development data only).
DELETE FROM "sales";--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "game_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_players" ADD CONSTRAINT "game_players_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "games_running_room_key" ON "games" USING btree ("room_id") WHERE status = 'running';--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_game_item_key" UNIQUE("game_id","item_id");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_points_positive" CHECK (points > 0);