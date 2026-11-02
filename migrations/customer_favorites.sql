-- Customer Favorites Table
-- Tracks items that customers order frequently for personalized recommendations

CREATE TABLE IF NOT EXISTS customer_favorites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_phone TEXT NOT NULL,
    business_name TEXT NOT NULL,
    item_name TEXT NOT NULL,
    order_count INTEGER DEFAULT 1,
    last_ordered TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    
    -- Ensure one entry per customer-business-item combination
    UNIQUE(customer_phone, business_name, item_name)
);

-- Index for fast lookups by customer and business
CREATE INDEX IF NOT EXISTS idx_customer_favorites_lookup 
ON customer_favorites(customer_phone, business_name, order_count DESC);

-- Index for cleanup queries (optional - for removing old favorites)
CREATE INDEX IF NOT EXISTS idx_customer_favorites_last_ordered 
ON customer_favorites(last_ordered);

-- Add comment
COMMENT ON TABLE customer_favorites IS 'Tracks customer favorite items for personalized recommendations';
