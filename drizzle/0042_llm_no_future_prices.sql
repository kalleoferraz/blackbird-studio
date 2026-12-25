-- Prices are changed by hand on the day they change (2026-12-25): no price waits for a later day any more.
DELETE FROM `llm_price` WHERE `valid_from` > UTC_TIMESTAMP(3);
