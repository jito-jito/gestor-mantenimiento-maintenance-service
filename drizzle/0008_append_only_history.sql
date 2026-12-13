-- H06: the history tables are append-only by the database itself, not only by convention.
-- Any UPDATE, DELETE or TRUNCATE on them fails, from the service or from a manual session.
-- Only a migration (explicit DDL by the schema owner) could drop these triggers.
CREATE OR REPLACE FUNCTION "maintenance"."reject_history_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El historial es de solo inserción: % sobre %.% no está permitido', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER "user_history_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "maintenance"."user_history"
  FOR EACH STATEMENT EXECUTE FUNCTION "maintenance"."reject_history_change"();
--> statement-breakpoint
CREATE TRIGGER "ticket_history_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "maintenance"."ticket_history"
  FOR EACH STATEMENT EXECUTE FUNCTION "maintenance"."reject_history_change"();
--> statement-breakpoint
CREATE TRIGGER "ticket_approvals_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "maintenance"."ticket_approvals"
  FOR EACH STATEMENT EXECUTE FUNCTION "maintenance"."reject_history_change"();
--> statement-breakpoint
CREATE TRIGGER "preventive_history_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "maintenance"."preventive_history"
  FOR EACH STATEMENT EXECUTE FUNCTION "maintenance"."reject_history_change"();
--> statement-breakpoint
CREATE TRIGGER "work_log_revisions_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "maintenance"."work_log_revisions"
  FOR EACH STATEMENT EXECUTE FUNCTION "maintenance"."reject_history_change"();
