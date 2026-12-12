CREATE TYPE "maintenance"."approval_decision" AS ENUM('APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "maintenance"."ticket_priority" AS ENUM('NORMAL', 'URGENT', 'EMERGENCY');--> statement-breakpoint
CREATE TYPE "maintenance"."ticket_status" AS ENUM('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_APPROVAL', 'CLOSED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "maintenance"."ticket_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"decision" "maintenance"."approval_decision" NOT NULL,
	"reason" text,
	"decided_by_id" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "maintenance"."ticket_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"action" varchar(40) NOT NULL,
	"from_status" "maintenance"."ticket_status",
	"to_status" "maintenance"."ticket_status",
	"change_data" jsonb NOT NULL,
	"actor_id" varchar(100) NOT NULL,
	"request_id" varchar(100),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "maintenance"."tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" serial NOT NULL,
	"title" varchar(150) NOT NULL,
	"description" text NOT NULL,
	"priority" "maintenance"."ticket_priority" NOT NULL,
	"status" "maintenance"."ticket_status" DEFAULT 'OPEN' NOT NULL,
	"asset_id" uuid NOT NULL,
	"asset_code" varchar(30) NOT NULL,
	"asset_name" varchar(120) NOT NULL,
	"reported_by_id" uuid NOT NULL,
	"assigned_technician_id" uuid,
	"started_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"cancellation_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_number_unique" UNIQUE("number")
);
--> statement-breakpoint
ALTER TABLE "maintenance"."ticket_approvals" ADD CONSTRAINT "ticket_approvals_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "maintenance"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."ticket_approvals" ADD CONSTRAINT "ticket_approvals_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."ticket_history" ADD CONSTRAINT "ticket_history_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "maintenance"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."tickets" ADD CONSTRAINT "tickets_reported_by_id_users_id_fk" FOREIGN KEY ("reported_by_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."tickets" ADD CONSTRAINT "tickets_assigned_technician_id_users_id_fk" FOREIGN KEY ("assigned_technician_id") REFERENCES "maintenance"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_history_ticket_idx" ON "maintenance"."ticket_history" USING btree ("ticket_id","occurred_at");--> statement-breakpoint
CREATE INDEX "tickets_technician_status_idx" ON "maintenance"."tickets" USING btree ("assigned_technician_id","status");--> statement-breakpoint
CREATE INDEX "tickets_asset_created_idx" ON "maintenance"."tickets" USING btree ("asset_id","created_at");