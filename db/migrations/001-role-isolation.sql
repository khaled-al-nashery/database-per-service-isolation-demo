-- 1. Create non-login schema owners for migrations (DDL identity separated from runtime)
CREATE ROLE customers_owner NOLOGIN;
CREATE ROLE orders_owner NOLOGIN;

-- 2. Create least-privilege runtime login roles (DML only inside owning schema)
CREATE ROLE customers_app LOGIN PASSWORD 'customers_secret';
CREATE ROLE orders_app LOGIN PASSWORD 'orders_secret';

-- 3. Create isolated schemas owned by each non-login migration role
CREATE SCHEMA customers AUTHORIZATION customers_owner;
CREATE SCHEMA orders AUTHORIZATION orders_owner;

-- 4. Lock down PUBLIC access across service schemas and default public schema
REVOKE ALL ON SCHEMA customers FROM PUBLIC;
REVOKE ALL ON SCHEMA orders FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- 5. Grant schema usage strictly to the owning runtime role
GRANT USAGE ON SCHEMA customers TO customers_app;
GRANT USAGE ON SCHEMA orders TO orders_app;

-- 6. Automatically apply DML & sequence grants to tables created by each migration owner
ALTER DEFAULT PRIVILEGES FOR ROLE customers_owner IN SCHEMA customers
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO customers_app;
ALTER DEFAULT PRIVILEGES FOR ROLE customers_owner IN SCHEMA customers
  GRANT USAGE, SELECT ON SEQUENCES TO customers_app;

ALTER DEFAULT PRIVILEGES FOR ROLE orders_owner IN SCHEMA orders
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO orders_app;
ALTER DEFAULT PRIVILEGES FOR ROLE orders_owner IN SCHEMA orders
  GRANT USAGE, SELECT ON SEQUENCES TO orders_app;
