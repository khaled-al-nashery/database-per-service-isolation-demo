-- Check for unexpected role inheritance (e.g., orders_app inheriting customers_app)
SELECT r.rolname AS member_role, m.rolname AS granted_role
FROM pg_auth_members am
JOIN pg_roles r ON r.oid = am.member
JOIN pg_roles m ON m.oid = am.roleid
WHERE r.rolname IN ('orders_app', 'customers_app');

-- Check explicit table grants across service schemas
SELECT grantee, table_schema, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema IN ('customers', 'orders')
ORDER BY table_schema, grantee, table_name, privilege_type;
