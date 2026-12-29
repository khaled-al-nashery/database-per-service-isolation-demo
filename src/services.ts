import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";

export interface CustomerRecord {
  id: string;
  email: string;
  full_name: string;
  shipping_tier: string;
}

export interface CustomerUpdatedEvent {
  eventId: string;
  customerId: string;
  fullName: string;
  shippingTier: string;
}

export interface RunningService {
  baseUrl: string;
  close: () => Promise<void>;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function listenOnEphemeralPort(server: http.Server): Promise<RunningService> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

/**
 * Customer Service connects strictly as `customers_app` and owns `customers.customer`.
 */
export async function startCustomerService(
  customersPool: Pool,
  onCustomerUpdated: (event: CustomerUpdatedEvent) => Promise<void>
): Promise<RunningService> {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "POST" && url.pathname === "/customers") {
        const body = await readJsonBody(req);
        const { rows } = await customersPool.query<CustomerRecord>(
          `INSERT INTO customers.customer (email, full_name, shipping_tier)
           VALUES ($1, $2, $3)
           RETURNING id::text, email, full_name, shipping_tier`,
          [body.email, body.fullName, body.shippingTier ?? "STANDARD"]
        );
        const customer = rows[0];
        await onCustomerUpdated({
          eventId: `evt-cust-${customer.id}-create`,
          customerId: customer.id,
          fullName: customer.full_name,
          shippingTier: customer.shipping_tier,
        });
        sendJson(res, 201, customer);
        return;
      }

      const customerMatch = url.pathname.match(/^\/customers\/(\d+)$/);
      if (customerMatch && req.method === "GET") {
        const { rows } = await customersPool.query<CustomerRecord>(
          `SELECT id::text, email, full_name, shipping_tier
           FROM customers.customer
           WHERE id = $1`,
          [customerMatch[1]]
        );
        if (rows.length === 0) {
          sendJson(res, 404, { error: "customer_not_found" });
          return;
        }
        sendJson(res, 200, rows[0]);
        return;
      }

      if (customerMatch && req.method === "PATCH") {
        const body = await readJsonBody(req);
        const { rows } = await customersPool.query<CustomerRecord>(
          `UPDATE customers.customer
           SET full_name = COALESCE($1, full_name),
               shipping_tier = COALESCE($2, shipping_tier),
               updated_at = now()
           WHERE id = $3
           RETURNING id::text, email, full_name, shipping_tier`,
          [body.fullName ?? null, body.shippingTier ?? null, customerMatch[1]]
        );
        if (rows.length === 0) {
          sendJson(res, 404, { error: "customer_not_found" });
          return;
        }
        const customer = rows[0];
        await onCustomerUpdated({
          eventId: `evt-cust-${customer.id}-update-${Date.now()}`,
          customerId: customer.id,
          fullName: customer.full_name,
          shippingTier: customer.shipping_tier,
        });
        sendJson(res, 200, customer);
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      sendJson(res, 500, { error: (error as Error).message });
    }
  });

  return listenOnEphemeralPort(server);
}

/**
 * Idempotently updates Order Service's private read projection from CustomerUpdated events.
 */
export async function applyCustomerUpdatedEvent(
  ordersPool: Pool,
  event: CustomerUpdatedEvent
): Promise<void> {
  await ordersPool.query(
    `INSERT INTO orders.customer_read_model (customer_id, full_name, shipping_tier, synced_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (customer_id) DO UPDATE
       SET full_name = EXCLUDED.full_name,
           shipping_tier = EXCLUDED.shipping_tier,
           synced_at = now()`,
    [event.customerId, event.fullName, event.shippingTier]
  );
}

/**
 * Order Service connects strictly as `orders_app` and owns `orders.orders` and
 * `orders.customer_read_model`. It CANNOT query `customers.customer` directly.
 */
export async function startOrderService(
  ordersPool: Pool,
  customerServiceBaseUrl: string
): Promise<RunningService> {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "POST" && url.pathname === "/orders") {
        const body = await readJsonBody(req);
        const { rows } = await ordersPool.query<{
          id: string;
          customer_id: string;
          sku: string;
          total_cents: number;
          status: string;
        }>(
          `INSERT INTO orders.orders (customer_id, sku, total_cents)
           VALUES ($1, $2, $3)
           RETURNING id::text, customer_id::text, sku, total_cents, status`,
          [body.customerId, body.sku, body.totalCents]
        );
        sendJson(res, 201, rows[0]);
        return;
      }

      // Pattern 1: API Composition (live HTTP call to Customer Service)
      const composedMatch = url.pathname.match(/^\/orders\/(\d+)\/composed$/);
      if (composedMatch && req.method === "GET") {
        const { rows } = await ordersPool.query<{
          id: string;
          customer_id: string;
          sku: string;
          total_cents: number;
          status: string;
        }>(
          `SELECT id::text, customer_id::text, sku, total_cents, status
           FROM orders.orders
           WHERE id = $1`,
          [composedMatch[1]]
        );
        if (rows.length === 0) {
          sendJson(res, 404, { error: "order_not_found" });
          return;
        }
        const order = rows[0];
        let customerRes: Response;
        try {
          customerRes = await fetch(
            `${customerServiceBaseUrl}/customers/${order.customer_id}`,
            { signal: AbortSignal.timeout(500) }
          );
        } catch {
          sendJson(res, 503, {
            error: "customer_service_unavailable",
            strategy: "api_composition",
          });
          return;
        }
        if (!customerRes.ok) {
          sendJson(res, 502, { error: "customer_lookup_failed" });
          return;
        }
        const customer = (await customerRes.json()) as CustomerRecord;
        sendJson(res, 200, {
          strategy: "api_composition",
          orderId: order.id,
          sku: order.sku,
          totalCents: order.total_cents,
          customerName: customer.full_name,
          shippingTier: customer.shipping_tier,
        });
        return;
      }

      // Pattern 2: Event-Fed Local Read Model (CQRS single local SQL query)
      const projectedMatch = url.pathname.match(/^\/orders\/(\d+)\/projected$/);
      if (projectedMatch && req.method === "GET") {
        const { rows } = await ordersPool.query<{
          id: string;
          sku: string;
          total_cents: number;
          full_name: string | null;
          shipping_tier: string | null;
        }>(
          `SELECT o.id::text, o.sku, o.total_cents, c.full_name, c.shipping_tier
           FROM orders.orders o
           LEFT JOIN orders.customer_read_model c ON c.customer_id = o.customer_id
           WHERE o.id = $1`,
          [projectedMatch[1]]
        );
        if (rows.length === 0) {
          sendJson(res, 404, { error: "order_not_found" });
          return;
        }
        const row = rows[0];
        sendJson(res, 200, {
          strategy: "local_read_model",
          orderId: row.id,
          sku: row.sku,
          totalCents: row.total_cents,
          customerName: row.full_name,
          shippingTier: row.shipping_tier,
        });
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      sendJson(res, 500, { error: (error as Error).message });
    }
  });

  return listenOnEphemeralPort(server);
}
