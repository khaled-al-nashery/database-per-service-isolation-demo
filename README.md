# database-per-service-isolation-demo

[![CI](https://github.com/khaled-al-nashery/database-per-service-isolation-demo/actions/workflows/ci.yml/badge.svg)](https://github.com/khaled-al-nashery/database-per-service-isolation-demo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Reproducible **Database per Service** lab on **PostgreSQL 16** demonstrating least-privilege schema and role isolation, automated system catalog ownership audits (`pg_auth_members` + `information_schema.role_table_grants`), and a side-by-side comparison of **API Composition** vs. an **event-fed local read model (CQRS)**—including real outage isolation.

Companion repository for **[Database per Service Microservices: Ownership and Isolation](https://alnashiri.dev/posts/database-per-service-microservices/)** on [Alnashiri.dev](https://alnashiri.dev/).

---

## Architecture & Ownership Boundaries

```mermaid
flowchart LR
    CS["Customer Service\n(role: customers_app)"] -->|"DML only"| CSCH[("schema: customers\ncustomers.customer")]
    OS["Order Service\n(role: orders_app)"] -->|"DML only"| OSCH[("schema: orders\norders.orders\norders.customer_read_model")]
    OS -.->|"42501 DENIED"| CSCH
    CS -.->|"42501 DENIED"| OSCH
    CS -->|"CustomerUpdated event"| OSCH
    OS -->|"GET /composed (HTTP)"| CS
```

---

## Verified Execution Output (PostgreSQL 16.16)

All checks below ran against real `postgres:16-alpine` (Docker) on Node.js `v24.16.0`, and are re-verified on every push by GitHub Actions CI:

![Verified PostgreSQL 16 Role Isolation & CQRS Output](docs/demo-output.png)

### Ownership Matrix Enforced

| Owning Service | Schema / Table | Runtime Role | Migration Owner (`NOLOGIN`) | Allowed Access | Blocked Cross-Schema / DDL |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Customer Service** | `customers.customer` | `customers_app` | `customers_owner` | `SELECT, INSERT, UPDATE, DELETE` + sequence | `orders_app` read → `42501`, runtime DDL → `42501` |
| **Order Service** | `orders.orders` | `orders_app` | `orders_owner` | `SELECT, INSERT, UPDATE, DELETE` + sequence | `customers_app` read → `42501`, runtime DDL → `42501` |
| **Order Service** | `orders.customer_read_model` | `orders_app` | `orders_owner` | `SELECT, INSERT, UPDATE, DELETE` | `customers_app` read → `42501` |

---

## Quickstart

### Prerequisites
- **Node.js `>= 22.5.0`** (tested on `v24.16.0`)
- **Docker** with Compose

```bash
npm ci
npm run typecheck
docker compose up -d --wait
npm run audit:grants
npm test
npm run demo
docker compose down -v
```

---

## Project Structure

| Path | Purpose |
| :--- | :--- |
| `db/migrations/001-role-isolation.sql` | Non-login owners, least-privilege runtime logins, `REVOKE PUBLIC`, and `ALTER DEFAULT PRIVILEGES` |
| `db/migrations/002-service-tables.sql` | Service tables created strictly under owner roles (proves default privileges cover `BIGSERIAL` sequences) |
| `db/checks/verify-isolation.sql` | Standalone negative cross-schema SQL check |
| `db/checks/audit-role-grants.sql` | Standalone system catalog audit SQL |
| `src/audit-grants.ts` | Automated CI gate querying `pg_auth_members` and `information_schema.role_table_grants` |
| `src/services.ts` | Minimal `Customer Service` and `Order Service` comparing API Composition vs. local CQRS read model |
| `src/demo.ts` | End-to-end verification (42501 checks, catalog audit, 50-request latency comparison, outage test) |
| `test/isolation.test.ts` | Integration tests for default privileges, negative isolation, and catalog audit |
| `test/cross-service-reads.test.ts` | Integration test proving `503` vs `200 OK` when Customer Service stops |
| `.github/workflows/ci.yml` | GitHub Actions CI with a real PostgreSQL 16 service container |

---

## Author & References

- **Author:** [Khaled Al-Nashery](https://alnashiri.dev/about/) · [GitHub](https://github.com/khaled-al-nashery) · [LinkedIn](https://www.linkedin.com/in/khaled-al-nashery/)
- **Article:** [Database per Service Microservices: Ownership and Isolation](https://alnashiri.dev/posts/database-per-service-microservices/)
- **PostgreSQL Docs:** [Chapter 5.7 — Privileges](https://www.postgresql.org/docs/current/ddl-priv.html)
- **License:** [MIT](LICENSE)
