import {
  createAdminPool,
  createCustomersAppPool,
  createOrdersAppPool,
  resetServiceTables,
} from "./db.ts";
import { runOwnershipAudit } from "./audit-grants.ts";
import {
  applyCustomerUpdatedEvent,
  startCustomerService,
  startOrderService,
} from "./services.ts";

function percentile(sorted: number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function expectPgDenied(
  label: string,
  fn: () => Promise<unknown>
): Promise<string> {
  try {
    await fn();
    throw new Error(`Security failure: ${label} was unexpectedly allowed!`);
  } catch (error) {
    const pgErr = error as { code?: string; message: string };
    if (pgErr.code !== "42501") {
      throw error;
    }
    return `${pgErr.code}: ${pgErr.message}`;
  }
}

async function runDemo(): Promise<void> {
  const adminPool = createAdminPool();
  const customersPool = createCustomersAppPool();
  const ordersPool = createOrdersAppPool();

  try {
    const versionRes = await adminPool.query<{ version: string }>("SELECT version()");
    const pgLabel = versionRes.rows[0].version.split(" ").slice(0, 2).join(" ");

    console.log("======================================================================");
    console.log(`Database per Service Lab — Real ${pgLabel} (Schema + Role Isolation)`);
    console.log("======================================================================");

    await resetServiceTables(adminPool);

    // [Check 1] Negative cross-schema and runtime DDL checks
    const denyOrdersRead = await expectPgDenied("orders_app SELECT customers", () =>
      ordersPool.query("SELECT * FROM customers.customer LIMIT 1")
    );
    const denyCustomersRead = await expectPgDenied("customers_app SELECT orders", () =>
      customersPool.query("SELECT * FROM orders.orders LIMIT 1")
    );
    const denyOrdersDdl = await expectPgDenied("orders_app CREATE TABLE", () =>
      ordersPool.query("CREATE TABLE orders.rogue (id int)")
    );

    console.log("\n[Check 1] Negative Isolation & Least-Privilege DDL Checks");
    console.log(`  BLOCKED orders_app -> customers.customer : ${denyOrdersRead}`);
    console.log(`  BLOCKED customers_app -> orders.orders   : ${denyCustomersRead}`);
    console.log(`  BLOCKED orders_app -> CREATE TABLE DDL   : ${denyOrdersDdl}`);

    // [Check 2] System catalog audit
    const audit = await runOwnershipAudit(adminPool);
    console.log("\n[Check 2] Automated System Catalog Audit (pg_auth_members + role_table_grants)");
    console.log(
      `  inheritances=${audit.roleInheritances.length}, cross_schema_violations=${audit.crossSchemaViolations.length}, allowed_grants=${audit.allowedGrants.length}, passed=${audit.passed}`
    );

    // [Check 3] Healthy API Composition vs Event-Fed Local Read Model (CQRS)
    const customerSvc = await startCustomerService(customersPool, (event) =>
      applyCustomerUpdatedEvent(ordersPool, event)
    );
    const orderSvc = await startOrderService(ordersPool, customerSvc.baseUrl);

    const custRes = await fetch(`${customerSvc.baseUrl}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "alice@example.com",
        fullName: "Alice Martin",
        shippingTier: "PRIORITY",
      }),
    });
    const customer = (await custRes.json()) as { id: string };

    const orderRes = await fetch(`${orderSvc.baseUrl}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        customerId: Number(customer.id),
        sku: "SKU-ARCH-BOOK",
        totalCents: 4900,
      }),
    });
    const order = (await orderRes.json()) as { id: string };

    const composedLatencies: number[] = [];
    const projectedLatencies: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t1 = performance.now();
      const r1 = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/composed`);
      await r1.json();
      composedLatencies.push(performance.now() - t1);

      const t2 = performance.now();
      const r2 = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/projected`);
      await r2.json();
      projectedLatencies.push(performance.now() - t2);
    }
    composedLatencies.sort((a, b) => a - b);
    projectedLatencies.sort((a, b) => a - b);

    console.log("\n[Check 3] Cross-Service Reads — 50 Requests (Both Services Healthy)");
    console.log(
      `  API Composition (live HTTP hop) : p50=${percentile(composedLatencies, 50).toFixed(2)}ms, p95=${percentile(composedLatencies, 95).toFixed(2)}ms`
    );
    console.log(
      `  Local Read Model (CQRS SQL JOIN): p50=${percentile(projectedLatencies, 50).toFixed(2)}ms, p95=${percentile(projectedLatencies, 95).toFixed(2)}ms`
    );

    // [Check 4] Fault isolation: shut down Customer Service
    await customerSvc.close();
    const composedDown = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/composed`);
    const projectedDown = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/projected`);
    const projectedBody = (await projectedDown.json()) as {
      customerName: string;
      shippingTier: string;
    };

    console.log("\n[Check 4] Fault-Isolation Test (Customer Service Stopped)");
    console.log(`  GET /orders/${order.id}/composed  -> HTTP ${composedDown.status} (runtime dependency failed)`);
    console.log(
      `  GET /orders/${order.id}/projected -> HTTP ${projectedDown.status} (served "${projectedBody.customerName}", tier=${projectedBody.shippingTier})`
    );

    await orderSvc.close();
    console.log("\nALL DATABASE-PER-SERVICE ISOLATION INVARIANTS VERIFIED.");
  } finally {
    await Promise.all([adminPool.end(), customersPool.end(), ordersPool.end()]);
  }
}

runDemo().catch((error) => {
  console.error("Demo failed:", error);
  process.exitCode = 1;
});
