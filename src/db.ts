import { Pool } from "pg";

const PGHOST = process.env.PGHOST ?? "127.0.0.1";
const PGPORT = Number(process.env.PGPORT ?? "5440");
const PGDATABASE = process.env.PGDATABASE ?? "commerce_demo";

export function createAdminPool(): Pool {
  return new Pool({
    host: PGHOST,
    port: PGPORT,
    database: PGDATABASE,
    user: process.env.PGADMIN_USER ?? "postgres",
    password: process.env.PGADMIN_PASSWORD ?? "postgres",
    max: 5,
  });
}

export function createCustomersAppPool(): Pool {
  return new Pool({
    host: PGHOST,
    port: PGPORT,
    database: PGDATABASE,
    user: "customers_app",
    password: process.env.CUSTOMERS_APP_PASSWORD ?? "customers_secret",
    max: 5,
  });
}

export function createOrdersAppPool(): Pool {
  return new Pool({
    host: PGHOST,
    port: PGPORT,
    database: PGDATABASE,
    user: "orders_app",
    password: process.env.ORDERS_APP_PASSWORD ?? "orders_secret",
    max: 5,
  });
}

export async function resetServiceTables(adminPool: Pool): Promise<void> {
  await adminPool.query(
    "TRUNCATE TABLE customers.customer, orders.orders, orders.customer_read_model RESTART IDENTITY"
  );
}
