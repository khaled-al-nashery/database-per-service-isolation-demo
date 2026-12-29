-- Created AFTER 001-role-isolation.sql as each non-login owner role to prove
-- ALTER DEFAULT PRIVILEGES automatically grants runtime DML + sequence access.

SET ROLE customers_owner;

CREATE TABLE customers.customer (
  id BIGSERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  shipping_tier TEXT NOT NULL DEFAULT 'STANDARD',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

RESET ROLE;

SET ROLE orders_owner;

-- Deliberately NO foreign key referencing customers.customer across service boundaries.
CREATE TABLE orders.orders (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  sku TEXT NOT NULL,
  total_cents INTEGER NOT NULL CHECK (total_cents > 0),
  status TEXT NOT NULL DEFAULT 'CONFIRMED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Event-fed local projection (CQRS read model) owned strictly by Order Service.
CREATE TABLE orders.customer_read_model (
  customer_id BIGINT PRIMARY KEY,
  full_name TEXT NOT NULL,
  shipping_tier TEXT NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

RESET ROLE;
