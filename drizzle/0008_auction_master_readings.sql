CREATE TABLE "readings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "readings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"message_id" bigint NOT NULL,
	"game_id" uuid NOT NULL,
	"result" text NOT NULL,
	"failure" text,
	"amount" integer,
	"language" text,
	"verdict" text,
	"input_tokens" integer,
	"cache_read_tokens" integer,
	"output_tokens" integer,
	"latency_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "readings_message_key" UNIQUE("message_id"),
	CONSTRAINT "readings_result" CHECK (result IN ('offer', 'not_offer', 'unclear', 'failed')),
	CONSTRAINT "readings_failure" CHECK ((result = 'failed') = (failure IS NOT NULL)),
	CONSTRAINT "readings_language" CHECK ((result = 'failed') = (language IS NULL) AND (language IS NULL OR language IN ('en', 'es'))),
	CONSTRAINT "readings_offer_amount" CHECK (result <> 'offer' OR (amount IS NOT NULL AND amount > 0)),
	CONSTRAINT "readings_verdict" CHECK (verdict IS NULL OR result = 'offer'),
	CONSTRAINT "readings_counts" CHECK (latency_ms >= 0 AND (input_tokens IS NULL OR input_tokens >= 0) AND (cache_read_tokens IS NULL OR cache_read_tokens >= 0) AND (output_tokens IS NULL OR output_tokens >= 0))
);
--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "readings_game_id_idx" ON "readings" USING btree ("game_id");