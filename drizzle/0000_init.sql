CREATE SCHEMA "maintenance";
--> statement-breakpoint
CREATE TYPE "maintenance"."user_role" AS ENUM('ADMIN', 'TECHNICIAN', 'AUDITOR');--> statement-breakpoint
CREATE TABLE "maintenance"."users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entra_oid" varchar(64),
	"email" varchar(254) NOT NULL,
	"display_name" varchar(120) NOT NULL,
	"role" "maintenance"."user_role" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_entra_oid_unique" UNIQUE("entra_oid"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
