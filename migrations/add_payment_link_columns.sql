-- Add payment link columns to orders table
-- These columns support the payment link fallback for AirtelTigo and Telecel

ALTER TABLE orders 
ADD COLUMN IF NOT EXISTS payment_link TEXT,
ADD COLUMN IF NOT EXISTS payment_link_sent_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

-- Add comments
COMMENT ON COLUMN orders.payment_link IS 'Paystack payment link URL for non-MTN networks';
COMMENT ON COLUMN orders.payment_link_sent_at IS 'When payment link was sent to customer';
COMMENT ON COLUMN orders.paid_at IS 'When payment was confirmed';

-- Create index for efficient queries on pending payment links
CREATE INDEX IF NOT EXISTS idx_orders_payment_link_status 
ON orders(payment_status, payment_link_sent_at) 
WHERE payment_status = 'pending_link';
