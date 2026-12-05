CREATE TABLE "telegram_invites" (
	"chat_id" bigint NOT NULL,
	"message_id" integer NOT NULL,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_invites_chat_id_message_id_pk" PRIMARY KEY("chat_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "telegram_invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "telegram_login_requests" (
	"code" text PRIMARY KEY NOT NULL,
	"secret_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"user_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "telegram_login_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "post_members" DROP CONSTRAINT "post_members_telegram_user_id_unique";--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "telegram_id" bigint;--> statement-breakpoint
-- Hand-written: move linked Telegram accounts from post_members before the column is dropped.
UPDATE "user" u SET "telegram_id" = m."telegram_user_id" FROM "post_members" m WHERE m."user_id" = u."id" AND m."telegram_user_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "telegram_invites" ADD CONSTRAINT "telegram_invites_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_login_requests" ADD CONSTRAINT "telegram_login_requests_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_members" DROP COLUMN "telegram_user_id";--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_telegram_id_unique" UNIQUE("telegram_id");