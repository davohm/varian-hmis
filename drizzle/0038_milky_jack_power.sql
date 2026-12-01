CREATE TYPE "public"."appointment_source" AS ENUM('walk_in', 'phone', 'online', 'referral', 'recall');--> statement-breakpoint
CREATE TYPE "public"."appointment_status" AS ENUM('scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show');--> statement-breakpoint
CREATE TYPE "public"."recall_status" AS ENUM('pending', 'contacted', 'booked', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "appointments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"appointment_no" varchar(40) NOT NULL,
	"status" "appointment_status" DEFAULT 'scheduled' NOT NULL,
	"source" "appointment_source" DEFAULT 'phone' NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"duration_minutes" integer DEFAULT 20 NOT NULL,
	"department" text DEFAULT 'Triage' NOT NULL,
	"room_id" uuid,
	"practitioner_id" uuid,
	"reason" text,
	"notes" text,
	"encounter_id" uuid,
	"checked_in_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_reason" text,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "patient_recalls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"facility_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"reason" text NOT NULL,
	"department" text DEFAULT 'Triage' NOT NULL,
	"practitioner_id" uuid,
	"status" "recall_status" DEFAULT 'pending' NOT NULL,
	"appointment_id" uuid,
	"last_contacted_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_reason" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_practitioner_id_staff_profiles_id_fk" FOREIGN KEY ("practitioner_id") REFERENCES "public"."staff_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_encounter_id_encounters_id_fk" FOREIGN KEY ("encounter_id") REFERENCES "public"."encounters"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_practitioner_id_staff_profiles_id_fk" FOREIGN KEY ("practitioner_id") REFERENCES "public"."staff_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_facility_no_idx" ON "appointments" USING btree ("facility_id","appointment_no");--> statement-breakpoint
CREATE INDEX "appointments_facility_schedule_idx" ON "appointments" USING btree ("facility_id","branch_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "appointments_facility_status_idx" ON "appointments" USING btree ("facility_id","status","scheduled_for");--> statement-breakpoint
CREATE INDEX "appointments_facility_patient_idx" ON "appointments" USING btree ("facility_id","patient_id");--> statement-breakpoint
CREATE INDEX "patient_recalls_facility_due_idx" ON "patient_recalls" USING btree ("facility_id","status","due_on");--> statement-breakpoint
CREATE INDEX "patient_recalls_facility_patient_idx" ON "patient_recalls" USING btree ("facility_id","patient_id");
-- Scheduling and recall history are part of the patient chart: synced with
-- outbox capture and never hard-deleted.
INSERT INTO sync_tables (table_name, append_only, business_key, capture, enabled, no_hard_delete) VALUES
  ('appointments', false, NULL, true, true, true),
  ('patient_recalls', false, NULL, true, true, true)
ON CONFLICT (table_name) DO UPDATE SET
  append_only = EXCLUDED.append_only,
  capture = EXCLUDED.capture,
  enabled = EXCLUDED.enabled,
  no_hard_delete = true;--> statement-breakpoint
DO $$
DECLARE
  protected_table text;
BEGIN
  FOREACH protected_table IN ARRAY ARRAY['appointments', 'patient_recalls']::text[]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS protected_record_no_delete_trigger ON %I', protected_table);
    EXECUTE format(
      'CREATE TRIGGER protected_record_no_delete_trigger BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION protected_record_no_delete()',
      protected_table
    );
    EXECUTE format('DROP TRIGGER IF EXISTS capture_change_trigger ON %I', protected_table);
    EXECUTE format(
      'CREATE TRIGGER capture_change_trigger AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION capture_change()',
      protected_table
    );
  END LOOP;
END;
$$;
