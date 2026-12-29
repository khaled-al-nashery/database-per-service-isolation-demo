import assert from "node:assert/strict";
import test from "node:test";
import {
  createAdminPool,
  createCustomersAppPool,
  createOrdersAppPool,
  resetServiceTables,
} from "../src/db.ts";
import {
  applyCustomerUpdatedEvent,
  startCustomerService,
  startOrderService,
} from "../src/services.ts";

test("API Composition fails with 503 while local CQRS read model stays 200 OK during outage", async () => {
  const adminPool = createAdminPool();
  const customersPool = createCustomersAppPool();
  const ordersPool = createOrdersAppPool();
  await resetServiceTables(adminPool);

  const customerSvc = await startCustomerService(customersPool, (event) =>
    applyCustomerUpdatedEvent(ordersPool, event)
  );
  const orderSvc = await startOrderService(ordersPool, customerSvc.baseUrl);

  try {
    const cRes = await fetch(`${customerSvc.baseUrl}/customers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dana@example.com",
        fullName: "Dana Park",
        shippingTier: "EXPRESS",
      }),
    });
    assert.equal(cRes.status, 201);
    const customer = (await cRes.json()) as { id: string };

    const oRes = await fetch(`${orderSvc.baseUrl}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        customerId: Number(customer.id),
        sku: "SKU-KEYB",
        totalCents: 12900,
      }),
    });
    assert.equal(oRes.status, 201);
    const order = (await oRes.json()) as { id: string };

    // Both endpoints work while Customer Service is healthy
    const healthyComposed = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/composed`);
    assert.equal(healthyComposed.status, 200);
    const healthyBody = (await healthyComposed.json()) as { customerName: string };
    assert.equal(healthyBody.customerName, "Dana Park");

    // Update customer tier and confirm local projection refreshes
    const patchRes = await fetch(`${customerSvc.baseUrl}/customers/${customer.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shippingTier: "VIP" }),
    });
    assert.equal(patchRes.status, 200);

    // Simulate Customer Service outage
    await customerSvc.close();

    const downComposed = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/composed`);
    assert.equal(downComposed.status, 503);

    const downProjected = await fetch(`${orderSvc.baseUrl}/orders/${order.id}/projected`);
    assert.equal(downProjected.status, 200);
    const projectedBody = (await downProjected.json()) as {
      customerName: string;
      shippingTier: string;
    };
    assert.equal(projectedBody.customerName, "Dana Park");
    assert.equal(projectedBody.shippingTier, "VIP");
  } finally {
    await orderSvc.close();
    await Promise.all([adminPool.end(), customersPool.end(), ordersPool.end()]);
  }
});
