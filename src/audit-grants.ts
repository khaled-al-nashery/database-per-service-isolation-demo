import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { createAdminPool } from "./db.ts";

export interface RoleInheritance {
  member_role: string;
  granted_role: string;
}

export interface TableGrantRow {
  grantee: string;
  table_schema: string;
  table_name: string;
  privilege_type: string;
}

export interface OwnershipAuditResult {
  roleInheritances: RoleInheritance[];
  crossSchemaViolations: TableGrantRow[];
  allowedGrants: TableGrantRow[];
  passed: boolean;
}

const EXPECTED_RUNTIME_SCHEMA: Record<string, string> = {
  customers_app: "customers",
  orders_app: "orders",
};

export async function runOwnershipAudit(adminPool: Pool): Promise<OwnershipAuditResult> {
  const inheritanceRes = await adminPool.query<RoleInheritance>(`
    SELECT r.rolname AS member_role, m.rolname AS granted_role
    FROM pg_auth_members am
    JOIN pg_roles r ON r.oid = am.member
    JOIN pg_roles m ON m.oid = am.roleid
    WHERE r.rolname IN ('orders_app', 'customers_app')
    ORDER BY r.rolname, m.rolname
  `);

  const grantsRes = await adminPool.query<TableGrantRow>(`
    SELECT grantee, table_schema, table_name, privilege_type
    FROM information_schema.role_table_grants
    WHERE table_schema IN ('customers', 'orders')
      AND grantee IN ('orders_app', 'customers_app', 'PUBLIC')
    ORDER BY table_schema, grantee, table_name, privilege_type
  `);

  const crossSchemaViolations: TableGrantRow[] = [];
  const allowedGrants: TableGrantRow[] = [];

  for (const row of grantsRes.rows) {
    const allowedSchema = EXPECTED_RUNTIME_SCHEMA[row.grantee];
    if (!allowedSchema || allowedSchema !== row.table_schema) {
      crossSchemaViolations.push(row);
    } else {
      allowedGrants.push(row);
    }
  }

  const passed = inheritanceRes.rows.length === 0 && crossSchemaViolations.length === 0;
  return {
    roleInheritances: inheritanceRes.rows,
    crossSchemaViolations,
    allowedGrants,
    passed,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const adminPool = createAdminPool();
  try {
    const audit = await runOwnershipAudit(adminPool);
    console.log("======================================================================");
    console.log("PostgreSQL System Catalog Ownership Audit");
    console.log("======================================================================");
    console.log(`Role inheritances found : ${audit.roleInheritances.length}`);
    console.log(`Cross-schema violations : ${audit.crossSchemaViolations.length}`);
    console.log(`Expected runtime grants : ${audit.allowedGrants.length}`);

    if (!audit.passed) {
      console.error("\nAUDIT FAILED:");
      console.error(JSON.stringify(audit, null, 2));
      process.exitCode = 1;
    } else {
      const summary = new Map<string, Set<string>>();
      for (const g of audit.allowedGrants) {
        const key = `${g.grantee} -> ${g.table_schema}.${g.table_name}`;
        if (!summary.has(key)) summary.set(key, new Set());
        summary.get(key)!.add(g.privilege_type);
      }
      for (const [target, privs] of summary.entries()) {
        console.log(`  OK  ${target} [${[...privs].join(", ")}]`);
      }
      console.log("\nOWNERSHIP AUDIT PASSED.");
    }
  } finally {
    await adminPool.end();
  }
}
