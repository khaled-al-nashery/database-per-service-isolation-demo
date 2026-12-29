import assert from "node:assert/strict";
import test from "node:test";
import {
  createAdminPool,
  createCustomersAppPool,
  createOrdersAppPool,
  resetServiceTables,
} from "../src/db.ts";
import { runOwnershipAudit } from "../src/audit-grants.ts";

test("ALTER DEFAULT PRIVILEGES allows owning runtime roles to insert into BIGSERIAL tables", async () => {
  const adminPool = createAdminPool();
  const customersPool = createCustomersAppPool();
  const ordersPool = createOrdersAppPool();
  try {
    await resetServiceTables(adminPool);
    const cust = await customersPool.query<{ id: string }>(
      "INSERT INTO customers.customer (email, full_name) VALUES ('bob@example.com', 'Bob Lee') RETURNING id::text"
    );
    const ord = await ordersPool.query<{ id: string }>(
      "INSERT INTO orders.orders (customer_id, sku, total_cents) VALUES ($1, 'SKU-1', 1500) RETURNING id::text",
      [cust.rows[0].id]
    );
    assert.equal(cust.rows[0].id, "1");
    assert.equal(ord.rows[0].id, "1");
  } finally {
    await Promise.all([adminPool.end(), customersPool.end(), ordersPool.end()]);
  }
});

test("cross-schema reads and runtime DDL are denied with PostgreSQL 42501", async () => {
  const customersPool = createCustomersAppPool();
  const ordersPool = createOrdersAppPool();
  try {
    await assert.rejects(
      () => ordersPool.query("SELECT * FROM customers.customer LIMIT 1"),
      (err: { code?: string }) => err.code === "42501"
    );
    await assert.rejects(
      () => customersPool.query("SELECT * FROM orders.orders LIMIT 1"),
      (err: { code?: string }) => err.code === "42501"
    );
    await assert.rejects(
      () => ordersPool.query("CREATE TABLE orders.rogue (id int)"),
      (err: { code?: string }) => err.code === "42501"
    );
  } finally {
    await Promise.all([customersPool.end(), ordersPool.end()]);
  }
});

test("system catalog audit detects zero role inheritances and zero cross-schema grants", async () => {
  const adminPool = createAdminPool();
  try {
    const audit = await runOwnershipAudit(adminPool);
    assert.equal(audit.roleInheritances.length, 0);
    assert.equal(audit.crossSchemaViolations.length, 0);
    assert.equal(audit.passed, true);
    assert.ok(audit.allowedGrants.length > 0);
  } finally {
    await adminPool.end();
  }
});
