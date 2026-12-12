CREATE TYPE "maintenance"."notice_request_status" AS ENUM('PENDING', 'DELIVERED', 'FAILED');--> statement-breakpoint
CREATE TABLE "maintenance"."notification_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_key" varchar(150) NOT NULL,
	"notification_type" varchar(80) NOT NULL,
	"reference_type" varchar(40) NOT NULL,
	"reference_id" uuid NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "maintenance"."notice_request_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "notification_requests_request_key_unique" UNIQUE("request_key")
);
--> statement-breakpoint
CREATE INDEX "notification_requests_due_idx" ON "maintenance"."notification_requests" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "notification_requests_reference_idx" ON "maintenance"."notification_requests" USING btree ("reference_type","reference_id");