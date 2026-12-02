CREATE TABLE `accounts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text DEFAULT 'Akun Facebook Personal' NOT NULL,
	`cookies_encrypted` text,
	`proxy_url` text,
	`fb_language` text DEFAULT 'id' NOT NULL,
	`status` text DEFAULT 'STOPPED' NOT NULL,
	`last_error` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`level` text DEFAULT 'INFO' NOT NULL,
	`message` text NOT NULL,
	`post_url` text,
	`screenshot_path` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `interacted_posts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`post_url` text NOT NULL,
	`post_snippet` text,
	`action` text NOT NULL,
	`comment_text` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `interacted_posts_post_url_unique` ON `interacted_posts` (`post_url`);--> statement-breakpoint
CREATE TABLE `llm_configs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text DEFAULT 'deepseek' NOT NULL,
	`model` text DEFAULT 'deepseek-chat' NOT NULL,
	`base_url` text,
	`api_key_encrypted` text,
	`system_prompt` text DEFAULT 'Kamu adalah teman Facebook pribadi yang ramah, santai, dan natural dalam Bahasa Indonesia sehari-hari. Buat satu komentar singkat (1 kalimat, maksimal 18 kata) yang relevan dengan isi postingan teman. Jangan terdengar seperti bot atau AI, jangan gunakan hashtag, jangan gunakan tanda kutip pembuka/penutup, dan jangan berlebihan.' NOT NULL,
	`temperature` real DEFAULT 0.7 NOT NULL,
	`is_active` integer DEFAULT false NOT NULL,
	`is_fallback` integer DEFAULT false NOT NULL,
	`fallback_action` text DEFAULT 'like_only' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`is_enabled` integer DEFAULT false NOT NULL,
	`max_likes_per_day` integer DEFAULT 25 NOT NULL,
	`max_comments_per_day` integer DEFAULT 8 NOT NULL,
	`comment_probability` integer DEFAULT 30 NOT NULL,
	`active_start_hour` integer DEFAULT 7 NOT NULL,
	`active_end_hour` integer DEFAULT 22 NOT NULL,
	`min_delay_sec` integer DEFAULT 25 NOT NULL,
	`max_delay_sec` integer DEFAULT 75 NOT NULL,
	`blacklist_keywords` text DEFAULT '["berita duka","innalillahi","turut berduka","meninggal dunia","rip","open bo","slot gacor","judi","pinjol","politik","kampanye"]' NOT NULL,
	`telegram_bot_token` text,
	`telegram_chat_id` text
);
