-- Checked against the providers' own pages on 2026-12-25. Values the admin has set stay as they are.
UPDATE `llm_model` SET `context_tokens` = COALESCE(`context_tokens`, 1050000), `max_output` = COALESCE(`max_output`, 128000) WHERE `provider` = 'openai' AND `model` IN ('gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna');
--> statement-breakpoint
UPDATE `llm_model` SET `context_tokens` = COALESCE(`context_tokens`, 1048576) WHERE `provider` = 'google' AND `model` IN ('gemini-3.8-flash', 'gemini-3.1-pro-preview');
--> statement-breakpoint
UPDATE `llm_price` p JOIN `llm_model` m ON m.`id` = p.`model_id` SET p.`web_search` = 14 WHERE m.`provider` = 'google' AND m.`model` IN ('gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-4-argon') AND p.`web_search` IS NULL;
--> statement-breakpoint
-- Google answers Argon's requests with Carbon since 2026-12-15 and closed it to new projects.
DELETE FROM `llm_model` WHERE `provider` = 'google' AND `model` = 'gemini-4-argon' AND `added` = false;
--> statement-breakpoint
INSERT IGNORE INTO `llm_model` (`id`, `provider`, `model`, `name`, `context_tokens`, `max_output`, `added`, `enabled`, `priced_at`, `created_at`, `updated_at`) VALUES ('01MAQF1KQQVX47T19R0DF1K6J8', 'google', 'gemini-helium', 'Gemini Helium', 1048576, 65536, false, false, '2026-12-25 00:00:00', '2026-12-25 00:00:00', '2026-12-25 00:00:00');
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQEEMNP1ZS7WEF1ZCV', `id`, '2026-12-25 00:00:00', 'USD', 1.5, 0.075, NULL, 7.5, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQVX47T19R0DF1K6J8';
--> statement-breakpoint
INSERT IGNORE INTO `llm_model` (`id`, `provider`, `model`, `name`, `context_tokens`, `max_output`, `added`, `enabled`, `priced_at`, `created_at`, `updated_at`) VALUES ('01MAQF1KQQGAPFK7GSBAYG61VB', 'google', 'gemini-4-carbon', 'Gemini 4 Carbon', 1048576, 65536, false, false, '2026-12-25 00:00:00', '2026-12-25 00:00:00', '2026-12-25 00:00:00');
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQJ6HEF2Y1BBTQKQGJ', `id`, '2026-12-25 00:00:00', 'USD', 4, 0.2, NULL, 20, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQGAPFK7GSBAYG61VB';
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQC4H5RMXWKQMAQBV2', `id`, '2027-01-12 00:00:00', 'USD', 4, 0.2, 5, 20, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQGAPFK7GSBAYG61VB';
--> statement-breakpoint
INSERT IGNORE INTO `llm_model` (`id`, `provider`, `model`, `name`, `context_tokens`, `max_output`, `added`, `enabled`, `priced_at`, `created_at`, `updated_at`) VALUES ('01MAQF1KQQKWDQZYGCZ4KK1HY8', 'google', 'gemini-4-neon', 'Gemini 4 Neon', 1048576, 65536, false, false, '2026-12-25 00:00:00', '2026-12-25 00:00:00', '2026-12-25 00:00:00');
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQHD6ASWGBPEX22VSR', `id`, '2026-12-25 00:00:00', 'USD', 3, 0.15, NULL, 15, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQKWDQZYGCZ4KK1HY8';
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQQCM10DFX38VAC9V0', `id`, '2027-01-12 00:00:00', 'USD', 3, 0.15, 3.75, 15, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQKWDQZYGCZ4KK1HY8';
--> statement-breakpoint
INSERT IGNORE INTO `llm_model` (`id`, `provider`, `model`, `name`, `context_tokens`, `max_output`, `added`, `enabled`, `priced_at`, `created_at`, `updated_at`) VALUES ('01MAQF1KQQT6K529YDP8WR32X0', 'google', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', 1048576, 65536, false, false, '2026-12-25 00:00:00', '2026-12-25 00:00:00', '2026-12-25 00:00:00');
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQ3TECC58890S0M8W4', `id`, '2026-12-25 00:00:00', 'USD', 1.5, 0.075, NULL, 7.5, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQT6K529YDP8WR32X0';
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQ42YD37SRAPQ8DF7Z', `id`, '2027-01-12 00:00:00', 'USD', 1.5, 0.075, 1.875, 7.5, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQT6K529YDP8WR32X0';
--> statement-breakpoint
INSERT IGNORE INTO `llm_model` (`id`, `provider`, `model`, `name`, `context_tokens`, `max_output`, `added`, `enabled`, `priced_at`, `created_at`, `updated_at`) VALUES ('01MAQF1KQQG334EMW8SB1S9QRK', 'google', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', 1048576, 65536, false, false, '2026-12-25 00:00:00', '2026-12-25 00:00:00', '2026-12-25 00:00:00');
--> statement-breakpoint
INSERT INTO `llm_price` (`id`, `model_id`, `valid_from`, `currency`, `input`, `cached`, `cache_write`, `output`, `web_search`) SELECT '01MAQF1KQQ0P6N7G56KGGV29AE', `id`, '2026-12-25 00:00:00', 'USD', 0.3, 0.03, NULL, 2.5, 14 FROM `llm_model` WHERE `id` = '01MAQF1KQQG334EMW8SB1S9QRK';
