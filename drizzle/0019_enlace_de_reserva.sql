CREATE TABLE "reserva_enlace" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"codigo_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"booking_id" text,
	"mensaje" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "reserva_enlace_codigo_hash_unique" UNIQUE("codigo_hash")
);
--> statement-breakpoint
ALTER TABLE "reserva_enlace" ADD CONSTRAINT "reserva_enlace_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserva_enlace" ADD CONSTRAINT "reserva_enlace_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reserva_enlace" ADD CONSTRAINT "reserva_enlace_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reserva_enlace_conv_idx" ON "reserva_enlace" USING btree ("conversation_id");
