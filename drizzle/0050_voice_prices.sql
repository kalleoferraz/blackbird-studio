-- ElevenLabs' API list prices of 2026-12-26, in US dollars (speech per 1,000 characters, the rest per minute), for every
-- account with a key that has no prices yet; prices already set stay.
INSERT IGNORE INTO `user_setting` (`user_id`, `key`, `value`, `updated_at`)
SELECT `user_id`, 'ELEVENLABS_PRICES', '{"eleven_v4":0.08,"eleven_v4_turbo":0.04,"eleven_v3":0.08,"eleven_multilingual_v2":0.08,"eleven_flash_v2_5":0.04,"sfx":0.12,"music":0.15,"voice_change":0.12}', NOW(3)
FROM `user_setting` WHERE `key` = 'ELEVENLABS_API_KEY';--> statement-breakpoint
UPDATE `user_setting` SET `value` = JSON_MERGE_PATCH('{"eleven_v4":0.08,"eleven_v4_turbo":0.04,"eleven_v3":0.08,"eleven_multilingual_v2":0.08,"eleven_flash_v2_5":0.04,"sfx":0.12,"music":0.15,"voice_change":0.12}', `value`)
WHERE `key` = 'ELEVENLABS_PRICES' AND JSON_VALID(`value`);
