-- Removes bank-synced booking lines of exactly 0.00 (#467). Banks publish account notices such as a thank-you or terms message as such lines; they move no money and a sync no longer imports them.
-- Only lines without a person's edits are removed: a manual category or type, a payee or description override, a transfer link, split parts or a trade settlement keep the line. Hiding does not keep it, since hiding was the workaround for exactly these lines. No balance changes, since every removed amount is zero.
DELETE FROM `transactions`
WHERE `provider_reference` LIKE 'bank:%'
  AND `amount_minor` = 0
  AND `category_source` = 'rule'
  AND `type_source` = 'auto'
  AND `transfer_id` IS NULL
  AND `counterparty_override` IS NULL
  AND `description_override` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `transaction_splits` WHERE `transaction_splits`.`transaction_id` = `transactions`.`id`)
  AND NOT EXISTS (SELECT 1 FROM `security_trades` WHERE `security_trades`.`settlement_transaction_id` = `transactions`.`id`);
