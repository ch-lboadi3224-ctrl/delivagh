-- Add pending_item column to customer_sessions table
-- This column stores the item name when AI asks "How many X would you like?"
-- Used by the quantity-fallback shortcut to handle natural language quantity responses

ALTER TABLE customer_sessions 
ADD COLUMN IF NOT EXISTS pending_item TEXT;

-- Add comment to document the column's purpose
COMMENT ON COLUMN customer_sessions.pending_item IS 'Item name when bot asks for quantity (e.g., "Kelewele" from "How many Kelewele would you like?"). Cleared after cart update.';
