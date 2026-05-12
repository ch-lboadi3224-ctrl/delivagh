-- Add Kora payment columns to orders table
-- These columns support Kora mobile money payments for MTN and Telecel

ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS momo_number TEXT,
ADD COLUMN IF NOT EXISTS momo_network TEXT,
ADD COLUMN IF NOT EXISTS kora_reference TEXT;

-- Add comments
COMMENT ON COLUMN orders.momo_number IS 'Customer mobile money number used for payment';
COMMENT ON COLUMN orders.momo_network IS 'Mobile network provider (mtn, telecel, airteltigo)';
COMMENT ON COLUMN orders.kora_reference IS 'Kora transaction reference for payment tracking';

-- Create index for efficient queries on Kora references
CREATE INDEX IF NOT EXISTS idx_orders_kora_reference 
ON orders(kora_reference) 
WHERE kora_reference IS NOT NULL;
