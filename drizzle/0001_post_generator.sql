CREATE TABLE "ai_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"post_id" uuid,
	"kind" text NOT NULL,
	"model" text,
	"cost_usd" double precision,
	"duration_ms" integer,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "post_cover_refs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post_cover_refs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "post_members" (
	"user_id" text PRIMARY KEY NOT NULL,
	"telegram_user_id" bigint,
	"link_code" text,
	"link_code_expires" timestamp with time zone,
	"channel" text,
	"prompt_editor" text,
	"prompt_factcheck" text,
	"prompt_cover" text,
	"openrouter_key_enc" text,
	"text_models" text,
	"image_models" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_members_telegram_user_id_unique" UNIQUE("telegram_user_id"),
	CONSTRAINT "post_members_link_code_unique" UNIQUE("link_code")
);
--> statement-breakpoint
ALTER TABLE "post_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"parent_id" uuid,
	"source" text NOT NULL,
	"request" text NOT NULL,
	"text" text NOT NULL,
	"check_text" text,
	"factcheck" text,
	"cover_prompt" text,
	"cover_path" text,
	"tg_chat_id" bigint,
	"tg_post_message_id" integer,
	"tg_cover_message_id" integer,
	"channel_message_id" integer,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "posts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_cover_refs" ADD CONSTRAINT "post_cover_refs_user_id_post_members_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."post_members"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_members" ADD CONSTRAINT "post_members_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_parent_id_posts_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;