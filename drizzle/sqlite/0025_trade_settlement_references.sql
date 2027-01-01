-- Cash bookings a trade created carry `trade:<trade id>` instead of the `manual:<id>` reference of bookings entered by hand (#509), as created transfer counterparts carry `transfer:<id>`.
-- Only the reference of `manual:` bookings that are a trade's cash side changes. A trade never links a booking entered by hand, so every such booking was created by its trade. Amounts, dates, texts, types, links and balances stay; linked imported or synced bookings keep their own reference.
UPDATE `transactions`
SET `provider_reference` = 'trade:' || (SELECT `security_trades`.`id` FROM `security_trades` WHERE `security_trades`.`settlement_transaction_id` = `transactions`.`id`)
WHERE `provider_reference` LIKE 'manual:%'
  AND EXISTS (SELECT 1 FROM `security_trades` WHERE `security_trades`.`settlement_transaction_id` = `transactions`.`id`);
