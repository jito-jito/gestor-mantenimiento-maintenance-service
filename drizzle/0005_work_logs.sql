CREATE TABLE "maintenance"."work_log_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_log_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"operation" "maintenance"."history_operation" NOT NULL,
	"description" text NOT NULL,
	"minutes_spent" integer,
	"change_data" jsonb NOT NULL,
	"actor_id" varchar(100) NOT NULL,
	"request_id" varchar(100),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "maintenance"."work_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid,
	"ticket_id" uuid,
	"execution_id" uuid,
	"author_id" uuid NOT NULL,
	"description" text NOT NULL,
	"minutes_spent" integer,
	"is_active" boolean DEFAULT true NOT NULL,
	"deactivation_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_logs_has_link" CHECK ("maintenance"."work_logs"."asset_id" IS NOT NULL OR "maintenance"."work_logs"."ticket_id" IS NOT NULL OR "maintenance"."work_logs"."execution_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "maintenance"."work_log_revisions" ADD CONSTRAINT "work_log_revisions_work_log_id_work_logs_id_fk" FOREIGN KEY ("work_log_id") REFERENCES "maintenance"."work_logs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_logs" ADD CONSTRAINT "work_logs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "maintenance"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_logs" ADD CONSTRAINT "work_logs_execution_id_preventive_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "maintenance"."preventive_executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_logs" ADD CONSTRAINT "work_logs_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_log_revisions_log_idx" ON "maintenance"."work_log_revisions" USING btree ("work_log_id","revision");--> statement-breakpoint
CREATE INDEX "work_logs_asset_idx" ON "maintenance"."work_logs" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "work_logs_ticket_idx" ON "maintenance"."work_logs" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "work_logs_execution_idx" ON "maintenance"."work_logs" USING btree ("execution_id");