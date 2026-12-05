CREATE TABLE IF NOT EXISTS `chat_embeddings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chatId` text NOT NULL,
	`messageId` text NOT NULL,
	`kind` text NOT NULL,
	`chunk` integer NOT NULL,
	`text` text NOT NULL,
	`revision` text NOT NULL,
	`model` text NOT NULL,
	`dim` integer NOT NULL,
	`vector` blob NOT NULL,
	`updatedAt` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `chat_embeddings_unique` ON `chat_embeddings` (`chatId`,`messageId`,`kind`,`chunk`,`model`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chat_embeddings_chat` ON `chat_embeddings` (`chatId`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `messages_chat_id` ON `messages` (`chatId`);
