ALTER TABLE `ai_run` ADD `cost_parts` json;--> statement-breakpoint
UPDATE `ai_run` r
JOIN `llm_price` p ON p.`model_id` = r.`model_id` AND p.`valid_from` = (SELECT MAX(q.`valid_from`) FROM `llm_price` q WHERE q.`model_id` = r.`model_id` AND q.`valid_from` <= r.`created_at`)
SET r.`cost_parts` = JSON_OBJECT(
  'input', COALESCE(r.`input`, 0) * p.`input` / 1000000,
  'cacheRead', COALESCE(r.`cached`, 0) * COALESCE(p.`cached`, p.`input`) / 1000000,
  'cacheWrite', COALESCE(r.`cache_write`, 0) * COALESCE(p.`cache_write`, p.`input`) / 1000000,
  'output', COALESCE(r.`output`, 0) * p.`output` / 1000000,
  'webSearch', 0)
WHERE r.`cost` > 0 AND ABS(r.`cost` - (COALESCE(r.`input`, 0) * p.`input` + COALESCE(r.`cached`, 0) * COALESCE(p.`cached`, p.`input`) + COALESCE(r.`cache_write`, 0) * COALESCE(p.`cache_write`, p.`input`) + COALESCE(r.`output`, 0) * p.`output`) / 1000000) <= r.`cost` * 0.01 + 0.00000001;
