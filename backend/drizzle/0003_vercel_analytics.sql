CREATE TABLE "vercel_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"token_encrypted" text NOT NULL,
	"owner_name" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"projects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "websites" ADD COLUMN "vercel_account_id" uuid;--> statement-breakpoint
ALTER TABLE "websites" ADD COLUMN "vercel_project_id" text;--> statement-breakpoint
ALTER TABLE "websites" ADD COLUMN "vercel_team_id" text;--> statement-breakpoint
ALTER TABLE "websites" ADD COLUMN "vercel_project_name" text;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_vercel_account_id_vercel_accounts_id_fk" FOREIGN KEY ("vercel_account_id") REFERENCES "public"."vercel_accounts"("id") ON DELETE set null ON UPDATE no action;