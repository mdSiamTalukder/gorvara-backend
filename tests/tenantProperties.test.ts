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
const createdApplicationIds: string[] = [];
const createdInvoiceIds: string[] = [];

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  return session.split(";")[0]!;
}

async function createUserWithLogin(opts: {
  email: string;
  role?: "TENANT" | "LANDLORD";
  linkTenant?: boolean;
}) {
  const email = opts.email.toLowerCase();
  const user = await prisma.user.create({
    data: {
      email,
      name: "Props User",
      passwordHash: await hashPassword("Password123!"),
      role: opts.role ?? "TENANT",
      isActive: true,
    },
  });
  createdEmails.push(email);

  let tenantId: string | null = null;
  if (opts.linkTenant !== false && (opts.role ?? "TENANT") === "TENANT") {
    const tenant = await prisma.crmTenant.create({
      data: {
        userId: user.id,
        name: "Props User",
        phone: "01700000000",
        status: "ACTIVE",
      },
    });
    createdTenantIds.push(tenant.id);
    tenantId = tenant.id;
  }

  const login = await request(app)
    .post("/api/auth/login")
    .send({ email, password: "Password123!" });
  assert.equal(login.status, 200);

  return {
    userId: user.id,
    tenantId,
    token: login.body.token as string,
    cookie: extractCookie(login),
  };
}

async function createProperty(label: string): Promise<string> {
  const property = await prisma.crmProperty.create({
    data: {
      name: `Prop-${label}-${runId}`,
      address: "10 Main St",
      city: "Dhaka",
      type: "APARTMENT",
      totalUnits: 1,
      isActive: true,
    },
  });
  createdPropertyIds.push(property.id);
  return property.id;
}

async function createUnit(propertyId: string): Promise<string> {
  const unit = await prisma.crmUnit.create({
    data: {
      propertyId,
      name: `Unit-${runId}`,
      rent: 500,
    },
  });
  createdUnitIds.push(unit.id);
  return unit.id;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdInvoiceIds.length > 0) {
    await prisma.crmInvoice.deleteMany({
      where: { id: { in: createdInvoiceIds } },
    });
  }
  if (createdApplicationIds.length > 0) {
    await prisma.crmRentalApplication.deleteMany({
      where: { id: { in: createdApplicationIds } },
    });
  }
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
  if (createdTenantIds.length > 0) {
    await prisma.crmTenant.deleteMany({
      where: { id: { in: createdTenantIds } },
    });
  }
  if (createdPropertyIds.length > 0) {
    await prisma.crmProperty.deleteMany({
      where: { id: { in: createdPropertyIds } },
    });
  }
  if (createdEmails.length > 0) {
    const emails = [...new Set(createdEmails)];
    const users = await prisma.user.findMany({
      where: { email: { in: emails } },
      select: { id: true },
    });
    const userIds = users.map((u) => u.id);
    if (userIds.length > 0) {
      await prisma.crmLandlord.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.crmStaff.deleteMany({ where: { userId: { in: userIds } } });
    }
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
  }
  await prisma.$disconnect();
});

describe("Bearer token login response", () => {
  it("login returns a JSON token usable as Authorization: Bearer", async () => {
    const { token, userId } = await createUserWithLogin({
      email: unique("bearer"),
    });

    assert.equal(typeof token, "string");
    assert.ok(token.length > 0);

    const me = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.id, userId);
  });

  it("login still sets the session cookie for existing cookie clients", async () => {
    const { cookie } = await createUserWithLogin({
      email: unique("cookie"),
    });
    assert.ok(cookie.startsWith("gorvara_session="));

    const me = await request(app).get("/api/auth/me").set("Cookie", cookie);
    assert.equal(me.status, 200);
  });

  it("logout revokes a bearer token", async () => {
    const { token } = await createUserWithLogin({
      email: unique("logout"),
    });

    const ok = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(ok.status, 200);

    const me = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(me.status, 401);
  });
});

describe("GET /api/tenant/properties", () => {
  it("returns 401 without authentication", async () => {
    const res = await request(app).get("/api/tenant/properties");
    assert.equal(res.status, 401);
  });

  it("returns 403 for non-TENANT role", async () => {
    const { token } = await createUserWithLogin({
      email: unique("landlord"),
      role: "LANDLORD",
      linkTenant: false,
    });
    const res = await request(app)
      .get("/api/tenant/properties")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 403);
  });

  it("returns 403 when tenant profile is not linked", async () => {
    const { token } = await createUserWithLogin({
      email: unique("nolink"),
      linkTenant: false,
    });
    const res = await request(app)
      .get("/api/tenant/properties")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "Tenant profile not linked");
  });

  it("returns only properties linked to the authenticated tenant", async () => {
    const a = await createUserWithLogin({ email: unique("tena") });
    const b = await createUserWithLogin({ email: unique("tenb") });
    assert.ok(a.tenantId);
    assert.ok(b.tenantId);

    // Tenant A links: lease, application, invoice, assigned unit
    const viaLease = await createProperty("lease");
    const leaseUnit = await createUnit(viaLease);
    const viaApplication = await createProperty("app");
    const viaInvoice = await createProperty("inv");
    const viaUnitProp = await createProperty("unit");
    const viaUnit = await createUnit(viaUnitProp);
    await prisma.crmTenant.update({
      where: { id: a.tenantId },
      data: { unitId: viaUnit },
    });

    const lease = await prisma.crmLease.create({
      data: {
        tenantId: a.tenantId,
        propertyId: viaLease,
        unitId: leaseUnit,
        startDate: new Date(),
        monthlyRent: 1000,
      },
    });
    createdLeaseIds.push(lease.id);

    const application = await prisma.crmRentalApplication.create({
      data: {
        tenantId: a.tenantId,
        propertyId: viaApplication,
        applicantName: "A",
        mobile: "01700000001",
      },
    });
    createdApplicationIds.push(application.id);

    const invoice = await prisma.crmInvoice.create({
      data: {
        invoiceNumber: `INV-${runId}-props`,
        tenantId: a.tenantId,
        propertyId: viaInvoice,
        title: "Rent",
        amount: 100,
        dueDate: new Date(),
      },
    });
    createdInvoiceIds.push(invoice.id);

    // Tenant B links a different property that must never appear for A
    const bProp = await createProperty("other");
    const bUnit = await createUnit(bProp);
    const bLease = await prisma.crmLease.create({
      data: {
        tenantId: b.tenantId,
        propertyId: bProp,
        unitId: bUnit,
        startDate: new Date(),
        monthlyRent: 900,
      },
    });
    createdLeaseIds.push(bLease.id);

    const resA = await request(app)
      .get("/api/tenant/properties")
      .set("Authorization", `Bearer ${a.token}`);
    assert.equal(resA.status, 200);
    assert.equal(resA.body.total, 4);
    const idsA = resA.body.properties
      .map((p: { id: string }) => p.id)
      .sort();
    assert.deepEqual(
      idsA,
      [viaLease, viaApplication, viaInvoice, viaUnitProp].sort()
    );
    for (const p of resA.body.properties) {
      assert.ok(p.id);
      assert.ok(p.name);
      assert.equal("ownerId" in p, false, "ownerId must not be exposed");
      assert.equal("passwordHash" in p, false);
    }

    const resB = await request(app)
      .get("/api/tenant/properties")
      .set("Authorization", `Bearer ${b.token}`);
    assert.equal(resB.status, 200);
    assert.equal(resB.body.total, 1);
    assert.equal(resB.body.properties[0].id, bProp);
  });

  it("returns an empty list when the tenant has no property links", async () => {
    const c = await createUserWithLogin({ email: unique("tenc") });
    const res = await request(app)
      .get("/api/tenant/properties")
      .set("Authorization", `Bearer ${c.token}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { properties: [], total: 0 });
  });

  it("accepts cookie-based auth for existing clients", async () => {
    const d = await createUserWithLogin({ email: unique("tend") });
    const res = await request(app)
      .get("/api/tenant/properties")
      .set("Cookie", d.cookie);
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 0);
  });
});
