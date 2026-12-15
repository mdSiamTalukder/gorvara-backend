import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomBytes } from "node:crypto";

// Must be set before app modules load
process.env.NODE_ENV = process.env.NODE_ENV ?? "test";
process.env.JWT_SECRET =
  process.env.JWT_SECRET ?? randomBytes(32).toString("hex");
process.env.BCRYPT_ROUNDS = process.env.BCRYPT_ROUNDS ?? "4";
process.env.AUTH_COOKIE_NAME = "gorvara_session";

import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { hashPassword } from "../src/lib/password.js";

const app = createApp();

const runId = randomBytes(4).toString("hex");
const unique = (label: string) => `${label}-${runId}@test.local`.toLowerCase();

const createdEmails: string[] = [];
const createdTenantIds: string[] = [];
const createdPropertyIds: string[] = [];
const createdUnitIds: string[] = [];
const createdLeaseIds: string[] = [];

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  return session.split(";")[0]!;
}

async function createUserWithTenant(opts: {
  email: string;
  name?: string;
  role?: string;
  linkTenant?: boolean;
  phone?: string;
}) {
  const email = opts.email.toLowerCase();
  const user = await prisma.user.create({
    data: {
      email,
      name: opts.name ?? "Tenant User",
      passwordHash: await hashPassword("Password123!"),
      role: (opts.role ?? "TENANT") as "TENANT" | "LANDLORD" | "STAFF" | "ADMIN",
    },
  });
  createdEmails.push(email);

  let tenantId: string | null = null;
  if (opts.linkTenant !== false) {
    const tenant = await prisma.crmTenant.create({
      data: {
        userId: user.id,
        name: opts.name ?? "Tenant User",
        phone: opts.phone ?? "01700000000",
        address: "123 Test St",
        status: "ACTIVE",
      },
    });
    createdTenantIds.push(tenant.id);
    tenantId = tenant.id;
  }

  const login = await request(app)
    .post("/api/auth/login")
    .send({ email, password: "Password123!" });

  return { user, tenantId, login };
}

async function createPropertyUnit() {
  const property = await prisma.crmProperty.create({
    data: {
      name: `Prop-${runId}`,
      address: "10 Main St",
      city: "Dhaka",
      type: "APARTMENT",
      totalUnits: 1,
      isActive: true,
    },
  });
  createdPropertyIds.push(property.id);

  const unit = await prisma.crmUnit.create({
    data: {
      propertyId: property.id,
      name: `U-${runId}`,
      floor: "3",
      bedrooms: 2,
      bathrooms: 1,
      area: 850,
      rent: 15000,
      status: "OCCUPIED",
    },
  });
  createdUnitIds.push(unit.id);

  return { property, unit };
}

async function createLease(opts: {
  tenantId: string;
  propertyId: string;
  unitId: string;
  startDate: Date;
  endDate?: Date | null;
  monthlyRent?: number;
  deposit?: number;
  status?: string;
  notes?: string | null;
}) {
  const lease = await prisma.crmLease.create({
    data: {
      tenantId: opts.tenantId,
      propertyId: opts.propertyId,
      unitId: opts.unitId,
      startDate: opts.startDate,
      endDate: opts.endDate ?? null,
      monthlyRent: opts.monthlyRent ?? 15000,
      deposit: opts.deposit ?? 30000,
      status: (opts.status ?? "ACTIVE") as
        | "DRAFT"
        | "ACTIVE"
        | "EXPIRED"
        | "TERMINATED",
      notes: opts.notes ?? null,
    },
  });
  createdLeaseIds.push(lease.id);
  return lease;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdLeaseIds.length > 0) {
    await prisma.crmLease.deleteMany({
      where: { id: { in: createdLeaseIds } },
    });
  }
  if (createdUnitIds.length > 0) {
    await prisma.crmUnit.deleteMany({
      where: { id: { in: createdUnitIds } },
    });
  }
  if (createdPropertyIds.length > 0) {
    await prisma.crmProperty.deleteMany({
      where: { id: { in: createdPropertyIds } },
    });
  }
  if (createdTenantIds.length > 0) {
    await prisma.crmTenant.deleteMany({
      where: { id: { in: createdTenantIds } },
    });
  }
  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({
      where: {
        email: { in: [...new Set(createdEmails.map((e) => e.toLowerCase()))] },
      },
    });
  }
  await prisma.$disconnect();
});

describe("Tenant Leases API", () => {
  describe("GET /api/tenant/leases — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/leases");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("lease-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/leases")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("lease-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/leases")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("lease list", () => {
    it("returns empty lease list with total 0", async () => {
      const email = unique("lease-empty");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/leases")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { leases: [], total: 0 });
    });

    it("returns own leases with correct fields, money format, property and unit", async () => {
      const email = unique("lease-own");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();

      const active = await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-01-01T00:00:00.000Z"),
        endDate: new Date("2027-01-01T00:00:00.000Z"),
        monthlyRent: 15000,
        deposit: 30000,
        status: "ACTIVE",
        notes: "Main lease",
      });
      await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        status: "TERMINATED",
      });

      const res = await request(app)
        .get("/api/tenant/leases")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 2);
      assert.equal(res.body.leases.length, 2);

      const lease = res.body.leases.find(
        (l: { id: string }) => l.id === active.id
      );
      assert.ok(lease);
      assert.equal(lease.propertyId, property.id);
      assert.equal(lease.unitId, unit.id);
      assert.equal(lease.monthlyRent, "15000.00");
      assert.equal(lease.deposit, "30000.00");
      assert.equal(lease.status, "ACTIVE");
      assert.equal(lease.notes, "Main lease");
      assert.equal(
        new Date(lease.startDate).toISOString(),
        "2026-01-01T00:00:00.000Z"
      );
      assert.equal(
        new Date(lease.endDate).toISOString(),
        "2027-01-01T00:00:00.000Z"
      );
      assert.equal(typeof lease.monthlyRent, "string");
      assert.equal(typeof lease.deposit, "string");
      assert.ok(lease.createdAt);
      assert.ok(lease.updatedAt);

      assert.ok(lease.property);
      assert.equal(lease.property.id, property.id);
      assert.equal(lease.property.name, property.name);
      assert.equal(lease.property.address, "10 Main St");
      assert.equal(lease.property.city, "Dhaka");
      assert.equal(lease.property.type, "APARTMENT");

      assert.ok(lease.unit);
      assert.equal(lease.unit.id, unit.id);
      assert.equal(lease.unit.name, unit.name);
      assert.equal(lease.unit.floor, "3");
      assert.equal(lease.unit.bedrooms, 2);
      assert.equal(lease.unit.bathrooms, 1);
      assert.equal(lease.unit.area, 850);
      assert.equal(lease.unit.rent, "15000.00");
      assert.equal(lease.unit.status, "OCCUPIED");
    });

    it("never returns another tenant's leases (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("lease-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("lease-iso-b"),
        phone: "02222222222",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property, unit } = await createPropertyUnit();
      const leaseB = await createLease({
        tenantId: b.tenantId!,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-02-01T00:00:00.000Z"),
      });

      const res = await request(app)
        .get("/api/tenant/leases")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.leases, []);
      assert.ok(
        !res.body.leases.some((l: { id: string }) => l.id === leaseB.id)
      );
    });

    it("ignores client-supplied tenantId query param", async () => {
      const a = await createUserWithTenant({
        email: unique("lease-idor-a"),
        phone: "01333333333",
      });
      const b = await createUserWithTenant({
        email: unique("lease-idor-b"),
        phone: "01444444444",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property, unit } = await createPropertyUnit();
      const leaseB = await createLease({
        tenantId: b.tenantId!,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-03-01T00:00:00.000Z"),
      });

      const res = await request(app)
        .get(`/api/tenant/leases?tenantId=${b.tenantId}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.leases, []);
      assert.ok(
        !res.body.leases.some((l: { id: string }) => l.id === leaseB.id)
      );
    });
  });

  describe("GET /api/tenant/leases/:id — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/leases/some-id");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("lease-d-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/leases/some-id")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("lease-d-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/leases/some-id")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("lease detail", () => {
    it("returns own lease with property and unit details", async () => {
      const email = unique("lease-d-own");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();

      const lease = await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-04-01T00:00:00.000Z"),
        endDate: new Date("2027-04-01T00:00:00.000Z"),
        monthlyRent: 1234.5,
        deposit: 5000,
        status: "ACTIVE",
        notes: "Detail lease",
      });

      const res = await request(app)
        .get(`/api/tenant/leases/${lease.id}`)
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      const body = res.body.lease;
      assert.ok(body);
      assert.equal(body.id, lease.id);
      assert.equal(body.propertyId, property.id);
      assert.equal(body.unitId, unit.id);
      assert.equal(body.monthlyRent, "1234.50");
      assert.equal(body.deposit, "5000.00");
      assert.equal(body.status, "ACTIVE");
      assert.equal(body.notes, "Detail lease");
      assert.equal(
        new Date(body.startDate).toISOString(),
        "2026-04-01T00:00:00.000Z"
      );
      assert.equal(
        new Date(body.endDate).toISOString(),
        "2027-04-01T00:00:00.000Z"
      );
      assert.ok(body.property);
      assert.equal(body.property.id, property.id);
      assert.equal(body.property.name, property.name);
      assert.ok(body.unit);
      assert.equal(body.unit.id, unit.id);
      assert.equal(body.unit.rent, "15000.00");
    });

    it("returns 404 for a non-existent id", async () => {
      const email = unique("lease-d-404");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/leases/nonexistent-id")
        .set("Cookie", cookie);

      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Lease not found");
    });

    it("returns 404 for another tenant's lease (IDOR)", async () => {
      const a = await createUserWithTenant({
        email: unique("lease-d-idor-a"),
        phone: "01555555555",
      });
      const b = await createUserWithTenant({
        email: unique("lease-d-idor-b"),
        phone: "01666666666",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property, unit } = await createPropertyUnit();
      const leaseB = await createLease({
        tenantId: b.tenantId!,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-05-01T00:00:00.000Z"),
      });

      const res = await request(app)
        .get(`/api/tenant/leases/${leaseB.id}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Lease not found");
    });
  });
});
