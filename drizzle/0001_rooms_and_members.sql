CREATE TABLE "room_members" (
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	"left_at" timestamp,
	CONSTRAINT "room_members_room_id_user_id_joined_at_pk" PRIMARY KEY("room_id","user_id","joined_at")
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"master_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"closed_at" timestamp,
	CONSTRAINT "rooms_code_format" CHECK (code ~ '^[2-9A-HJKMNP-Z]{6}$')
);
--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_master_id_users_id_fk" FOREIGN KEY ("master_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_members_seated_user_key" ON "room_members" USING btree ("user_id") WHERE left_at IS NULL;--> statement-breakpoint
CREATE INDEX "room_members_seated_room_idx" ON "room_members" USING btree ("room_id","joined_at") WHERE left_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rooms_open_code_key" ON "rooms" USING btree ("code") WHERE closed_at IS NULL;