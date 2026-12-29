-- Negative cross-schema isolation check.
-- Run as admin or directly connected as orders_app.
SET ROLE orders_app;
SELECT * FROM customers.customer LIMIT 1;
-- Expected: ERROR: permission denied for schema customers
RESET ROLE;
