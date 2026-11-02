-- Add cancelled_by column to orders table for tracking who cancelled an order
-- Values: 'customer', 'vendor', or NULL
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
