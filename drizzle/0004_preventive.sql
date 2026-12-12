CREATE TYPE "maintenance"."execution_status" AS ENUM('PLANNED', 'IN_PROGRESS', 'DONE', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "maintenance"."preventive_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"scheduled_for" date NOT NULL,
	"status" "maintenance"."execution_status" DEFAULT 'PLANNED' NOT NULL,
	"technician_id" uuid NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "preventive_executions_plan_date_uq" UNIQUE("plan_id","scheduled_for")
);
--> statement-breakpoint
CREATE TABLE "maintenance"."preventive_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"execution_id" uuid,
	"action" varchar(40) NOT NULL,
	"change_data" jsonb NOT NULL,
	"actor_id" varchar(100) NOT NULL,
	"request_id" varchar(100),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "maintenance"."preventive_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(150) NOT NULL,
	"description" text,
	"asset_id" uuid NOT NULL,
	"asset_code" varchar(30) NOT NULL,
	"asset_name" varchar(120) NOT NULL,
	"frequency_days" integer NOT NULL,
	"start_date" date NOT NULL,
	"assigned_technician_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"cancellation_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "maintenance"."preventive_executions" ADD CONSTRAINT "preventive_executions_plan_id_preventive_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "maintenance"."preventive_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."preventive_executions" ADD CONSTRAINT "preventive_executions_technician_id_users_id_fk" FOREIGN KEY ("technician_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."preventive_history" ADD CONSTRAINT "preventive_history_plan_id_preventive_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "maintenance"."preventive_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."preventive_history" ADD CONSTRAINT "preventive_history_execution_id_preventive_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "maintenance"."preventive_executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."preventive_plans" ADD CONSTRAINT "preventive_plans_assigned_technician_id_users_id_fk" FOREIGN KEY ("assigned_technician_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "preventive_executions_date_idx" ON "maintenance"."preventive_executions" USING btree ("scheduled_for","status");--> statement-breakpoint
CREATE INDEX "preventive_history_plan_idx" ON "maintenance"."preventive_history" USING btree ("plan_id","occurred_at");