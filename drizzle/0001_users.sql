CREATE TYPE "maintenance"."history_operation" AS ENUM('CREATE', 'UPDATE', 'DEACTIVATE');--> statement-breakpoint
CREATE TABLE "maintenance"."user_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"operation" "maintenance"."history_operation" NOT NULL,
	"change_data" jsonb NOT NULL,
	"actor_id" varchar(100) NOT NULL,
	"request_id" varchar(100),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "maintenance"."users" ADD COLUMN "deactivation_reason" text;--> statement-breakpoint
ALTER TABLE "maintenance"."user_history" ADD CONSTRAINT "user_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_history_user_idx" ON "maintenance"."user_history" USING btree ("user_id","occurred_at");