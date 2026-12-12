CREATE TYPE "maintenance"."report_type" AS ENUM('FAILURES_BY_ASSET', 'AVG_RESPONSE_TIME', 'AVG_REPAIR_TIME', 'TICKETS_BY_STATUS', 'PREVENTIVE_COMPLIANCE');--> statement-breakpoint
CREATE TABLE "maintenance"."report_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(150) NOT NULL,
	"type" "maintenance"."report_type" NOT NULL,
	"params" jsonb NOT NULL,
	"owner_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"deactivation_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "maintenance"."report_definitions" ADD CONSTRAINT "report_definitions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;