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

// Scoped cleanup tracking: only records created by THIS file (unique runId).
const createdEmails: string[] = [];
const createdTenantIds: string[] = [];
const createdPropertyIds: string[] = [];
const createdUnitIds: string[] = [];

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  return session.split(";")[0]!;
}

async function createUserWithTenant(opts: {
  email: string;
  role?: string;
  linkTenant?: boolean;
}) {
  const email = opts.email.toLowerCase();
  const user = await prisma.user.create({
    data: {
      email,
      name: "Browsing Tenant",
      passwordHash: await hashPassword("Password123!"),
      role: (opts.role ?? "TENANT") as "TENANT" | "LANDLORD" | "STAFF" | "ADMIN",
      isActive: true,
    },
  });
  createdEmails.push(email);

  let tenantId: string | null = null;
  if (opts.linkTenant !== false) {
    const tenant = await prisma.crmTenant.create({
      data: {
        userId: user.id,
        name: "Browsing Tenant",
        phone: "01700000000",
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

  return { user, tenantId, cookie: extractCookie(login) };
}

async function createProperty(opts: { name: string; isActive?: boolean }) {
  const property = await prisma.crmProperty.create({
    data: {
      name: `${opts.name}-${runId}`,
      address: "10 Main St",
      city: "Dhaka",
      country: "Bangladesh",
      type: "APARTMENT",
      description: `Desc ${opts.name}`,
      totalUnits: 0,
      isActive: opts.isActive ?? true,
    },
  });
  createdPropertyIds.push(property.id);
  return property;
}

async function createUnit(opts: {
  propertyId: string;
  name: string;
  status?: string;
  rent?: number;
}) {
  const unit = await prisma.crmUnit.create({
    data: {
      propertyId: opts.propertyId,
      name: `${opts.name}-${runId}`,
      floor: "2",
      bedrooms: 2,
      bathrooms: 1,
      area: 850,
      rent: opts.rent ?? 15000,
      status: (opts.status ?? "AVAILABLE") as
        | "AVAILABLE"
        | "OCCUPIED"
        | "MAINTENANCE"
        | "RESERVED",
    },
  });
  createdUnitIds.push(unit.id);
  return unit;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  // Delete ONLY this file's fixtures, in FK-safe order.
  if (createdUnitIds.length > 0) {
    await prisma.crmUnit.deleteMany({ where: { id: { in: createdUnitIds } } });
  }
  if (createdPropertyIds.length > 0) {
    await prisma.crmProperty.deleteMany({ where: { id: { in: createdPropertyIds } } });
  }
  if (createdTenantIds.length > 0) {
    await prisma.crmTenant.deleteMany({ where: { id: { in: createdTenantIds } } });
  }
  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({
      where: { email: { in: [...new Set(createdEmails.map((e) => e.toLowerCase()))] } },
    });
  }
  await prisma.$disconnect();
});

describe("Tenant browsing APIs", () => {
  describe("GET /api/tenant/available-properties", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/available-properties");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const { cookie } = await createUserWithTenant({
        email: unique("browse-landlord"),
        role: "LANDLORD",
        linkTenant: false,
      });
      const res = await request(app)
        .get("/api/tenant/available-properties")
        .set("Cookie", cookie);
      assert.equal(res.status, 403);
    });

    it("returns 403 when TENANT has no linked profile", async () => {
      const { cookie } = await createUserWithTenant({
        email: unique("browse-noprofile"),
        linkTenant: false,
      });
      const res = await request(app)
        .get("/api/tenant/available-properties")
        .set("Cookie", cookie);
      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("lists active properties with available units and safe fields only", async () => {
      const { cookie } = await createUserWithTenant({ email: unique("browse-a") });

      const propActive = await createProperty({ name: "ActiveAvail", isActive: true });
      await createUnit({ propertyId: propActive.id, name: "A1", status: "AVAILABLE" });
      await createUnit({ propertyId: propActive.id, name: "A2", status: "AVAILABLE" });
      await createUnit({ propertyId: propActive.id, name: "A3", status: "OCCUPIED" });

      const propInactive = await createProperty({ name: "Inactive", isActive: false });
      await createUnit({ propertyId: propInactive.id, name: "B1", status: "AVAILABLE" });

      const propOccupiedOnly = await createProperty({ name: "OccupiedOnly", isActive: true });
      await createUnit({ propertyId: propOccupiedOnly.id, name: "C1", status: "OCCUPIED" });

      const propNoUnits = await createProperty({ name: "NoUnits", isActive: true });

      const res = await request(app)
        .get("/api/tenant/available-properties")
        .set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body.properties));
      assert.equal(res.body.total, res.body.properties.length);

      const byId = new Map(res.body.properties.map((p: any) => [p.id, p]));

      const mine = byId.get(propActive.id);
      assert.ok(mine, "active property with available units must be listed");
      assert.equal(mine.availableUnitCount, 2);
      assert.deepEqual(Object.keys(mine).sort(), [
        "address",
        "availableUnitCount",
        "city",
        "country",
        "description",
        "id",
        "name",
        "type",
      ]);
      assert.ok(!("ownerId" in mine), "ownerId must never be exposed");

      assert.ok(!byId.has(propInactive.id), "inactive property must be excluded");
      assert.ok(!byId.has(propOccupiedOnly.id), "property without AVAILABLE units must be excluded");
      assert.ok(!byId.has(propNoUnits.id), "property without units must be excluded");
    });
  });

  describe("GET /api/tenant/properties/:id/units", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/properties/whatever/units");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const { cookie } = await createUserWithTenant({
        email: unique("units-landlord"),
        role: "LANDLORD",
        linkTenant: false,
      });
      const property = await createProperty({ name: "RoleCheck" });
      const res = await request(app)
        .get(`/api/tenant/properties/${property.id}/units`)
        .set("Cookie", cookie);
      assert.equal(res.status, 403);
    });

    it("returns 403 when TENANT has no linked profile", async () => {
      const { cookie } = await createUserWithTenant({
        email: unique("units-noprofile"),
        linkTenant: false,
      });
      const property = await createProperty({ name: "NoProfileProp" });
      const res = await request(app)
        .get(`/api/tenant/properties/${property.id}/units`)
        .set("Cookie", cookie);
      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("returns only AVAILABLE units with money-formatted rent", async () => {
      const { cookie } = await createUserWithTenant({ email: unique("units-a") });
      const property = await createProperty({ name: "UnitsAvail", isActive: true });
      const u1 = await createUnit({ propertyId: property.id, name: "U1", status: "AVAILABLE", rent: 15000 });
      const u2 = await createUnit({ propertyId: property.id, name: "U2", status: "AVAILABLE", rent: 22500.5 });
      await createUnit({ propertyId: property.id, name: "U3", status: "OCCUPIED" });
      await createUnit({ propertyId: property.id, name: "U4", status: "MAINTENANCE" });

      const res = await request(app)
        .get(`/api/tenant/properties/${property.id}/units`)
        .set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.total, 2);

      const ids = res.body.units.map((u: any) => u.id).sort();
      assert.deepEqual(ids, [u1.id, u2.id].sort());

      const byId = new Map(res.body.units.map((u: any) => [u.id, u]));
      assert.equal(byId.get(u1.id).rent, "15000.00");
      assert.equal(byId.get(u2.id).rent, "22500.50");
      assert.equal(byId.get(u1.id).status, "AVAILABLE");
      assert.deepEqual(Object.keys(byId.get(u1.id)).sort(), [
        "area",
        "bathrooms",
        "bedrooms",
        "floor",
        "id",
        "name",
        "propertyId",
        "rent",
        "status",
      ]);
    });

    it("returns empty list for active property with no available units", async () => {
      const { cookie } = await createUserWithTenant({ email: unique("units-empty") });
      const property = await createProperty({ name: "EmptyAvail", isActive: true });
      await createUnit({ propertyId: property.id, name: "E1", status: "OCCUPIED" });

      const res = await request(app)
        .get(`/api/tenant/properties/${property.id}/units`)
        .set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.units, []);
      assert.equal(res.body.total, 0);
    });

    it("returns 404 for nonexistent property id", async () => {
      const { cookie } = await createUserWithTenant({ email: unique("units-missing") });
      const res = await request(app)
        .get("/api/tenant/properties/nonexistentid123/units")
        .set("Cookie", cookie);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Property not found");
    });

    it("returns 404 for inactive property even when it has available units", async () => {
      const { cookie } = await createUserWithTenant({ email: unique("units-inactive") });
      const property = await createProperty({ name: "InactiveUnits", isActive: false });
      await createUnit({ propertyId: property.id, name: "I1", status: "AVAILABLE" });

      const res = await request(app)
        .get(`/api/tenant/properties/${property.id}/units`)
        .set("Cookie", cookie);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Property not found");
    });

    it("does not expose another tenant's or owner's private data", async () => {
      const a = await createUserWithTenant({ email: unique("units-priv-a") });
      const b = await createUserWithTenant({ email: unique("units-priv-b") });
      const property = await createProperty({ name: "PrivacyProp", isActive: true });
      await createUnit({ propertyId: property.id, name: "P1", status: "AVAILABLE" });

      for (const cookie of [a.cookie, b.cookie]) {
        const res = await request(app)
          .get(`/api/tenant/properties/${property.id}/units`)
          .set("Cookie", cookie);
        assert.equal(res.status, 200);
        const raw = JSON.stringify(res.body);
        assert.ok(!raw.includes("ownerId"), "response must not contain ownerId");
        assert.ok(!raw.includes("tenantId"), "response must not contain tenantId");
        assert.ok(!raw.includes(b.user.id), "response must not leak other tenant user id");
      }
    });
  });
});
