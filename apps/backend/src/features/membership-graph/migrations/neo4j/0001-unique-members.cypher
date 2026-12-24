// One node per (tenantId, id) for both labels the membership projection
// merges. Without it a MERGE scans every node of the label, and two at once of
// the same key both miss and create a duplicate; the constraint gives MERGE an
// index and a lock. It fails on a graph that holds duplicates already: clean
// them up first. (A node key would also require the properties to exist, but
// only Neo4j Enterprise has it.)
CREATE CONSTRAINT Tenant_tenant_id IF NOT EXISTS
FOR (n:Tenant) REQUIRE (n.tenantId, n.id) IS UNIQUE;

CREATE CONSTRAINT User_tenant_id IF NOT EXISTS
FOR (n:User) REQUIRE (n.tenantId, n.id) IS UNIQUE;
