import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomBytes } from "node:crypto";

process.env.NODE_ENV = process.env.NODE_ENV ?? "test";
process.env.JWT_SECRET = process.env.JWT_SECRET ?? randomBytes(32).toString("hex");
process.env.BCRYPT_ROUNDS = process.env.BCRYPT_ROUNDS ?? "4";
process.env.AUTH_COOKIE_NAME = "gorvara_session";

import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { hashPassword } from "../src/lib/password.js";

const app = createApp();

const runId = randomBytes(4).toString("hex");
const unique = (label: string) => `${label}-${runId}@test.local`.toLowerCase();

const createdEmails: string[] = [];
const createdInvoiceIds: string[] = [];
const createdPaymentIds: string[] = [];
const createdCollectionIds: string[] = [];
const createdLeaseIds: string[] = [];
const createdUnitIds: string[] = [];
const createdPropertyIds: string[] = [];

function track(email: string) {
  createdEmails.push(email.toLowerCase());
}

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  assert.match(session, /HttpOnly/i, "cookie must be HttpOnly");
  return session.split(";")[0]!;
}

async function login(email: string, password: string): Promise<string> {
  const res = await request(app).post("/api/auth/login").send({ email, password });
  assert.equal(res.status, 200, `login ${email}`);
  return extractCookie(res);
}

async function seedAdmin(email: string, password: string): Promise<string> {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: { email: email.toLowerCase(), name: `Admin ${email}`, passwordHash, role: "ADMIN", isActive: true },
  });
  track(email);
  return login(email, password);
}

async function seedUser(
  email: string,
  password: string,
  role: "ADMIN" | "LANDLORD" | "TENANT" | "STAFF",
  isActive = true
): Promise<string> {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: { email: email.toLowerCase(), name: `User ${email}`, passwordHash, role, isActive },
  });
  track(email);
  return login(email, password);
}

async function seedLandlord(email: string, password: string): Promise<{ cookie: string; userId: string }> {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: { email: email.toLowerCase(), name: `Landlord ${email}`, passwordHash, role: "LANDLORD", isActive: true },
  });
  const user = await prisma.user.findUnique({ where: { email } });
  assert.ok(user, "user must exist after seed");
  await prisma.crmLandlord.create({ data: { userId: user.id, name: `Landlord ${email}`, email: email.toLowerCase() } });
  track(email);
  const cookie = await login(email, password);
  return { cookie, userId: user.id };
}

async function seedTenant(email: string, password: string): Promise<{ cookie: string; userId: string }> {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: { email: email.toLowerCase(), name: `Tenant ${email}`, passwordHash, role: "TENANT", isActive: true },
  });
  const user = await prisma.user.findUnique({ where: { email } });
  assert.ok(user, "user must exist after seed");
  await prisma.crmTenant.create({
    data: { userId: user.id, name: `Tenant ${email}`, email: email.toLowerCase(), phone: "01711111111", status: "ACTIVE" },
  });
  track(email);
  const cookie = await login(email, password);
  return { cookie, userId: user.id };
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdCollectionIds.length > 0) {
    await prisma.crmCollection.deleteMany({ where: { id: { in: createdCollectionIds } } });
  }
  if (createdPaymentIds.length > 0) {
    await prisma.crmPayment.deleteMany({ where: { id: { in: createdPaymentIds } } });
  }
  if (createdInvoiceIds.length > 0) {
    await prisma.crmInvoice.deleteMany({ where: { id: { in: createdInvoiceIds } } });
  }
  if (createdLeaseIds.length > 0) {
    await prisma.crmLease.deleteMany({ where: { id: { in: createdLeaseIds } } });
  }
  if (createdUnitIds.length > 0) {
    await prisma.crmUnit.deleteMany({ where: { id: { in: createdUnitIds } } });
  }
  if (createdPropertyIds.length > 0) {
    await prisma.crmProperty.deleteMany({ where: { id: { in: createdPropertyIds } } });
  }
  if (createdEmails.length > 0) {
    const emails = [...new Set(createdEmails)];
    const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    if (userIds.length > 0) {
      const tenants = await prisma.crmTenant.findMany({ where: { userId: { in: userIds } }, select: { id: true } });
      const tenantIds = tenants.map((t) => t.id);
      if (tenantIds.length > 0) {
        await prisma.crmLease.deleteMany({ where: { tenantId: { in: tenantIds } } });
      }
      await prisma.crmTenant.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.crmLandlord.deleteMany({ where: { userId: { in: userIds } } });
    }
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
  }
  await prisma.$disconnect();
});

describe("Super Admin Invoice & Payment API", () => {
  let adminCookie: string;
  let landlordCookie: string;
  let tenantCookie: string;
  let staffCookie: string;

  let propertyId: string;
  let unitId: string;
  let tenantId: string;
  let leaseId: string;
  let invoiceId: string;
  let paymentId: string;
  let collectionId: string;

  before(async () => {
    adminCookie = await seedAdmin(unique("superadmin"), "Password123!");
    const landlord = await seedLandlord(unique("landlord"), "Password123!");
    landlordCookie = landlord.cookie;
    const tenant = await seedTenant(unique("tenant"), "Password123!");
    tenantCookie = tenant.cookie;
    const tenantRow = await prisma.crmTenant.findUnique({ where: { userId: tenant.userId } });
    assert.ok(tenantRow, "tenant row must exist");
    tenantId = tenantRow.id;
    staffCookie = await seedUser(unique("staff"), "Password123!", "STAFF");

    const property = await prisma.crmProperty.create({
      data: { name: "Invoice Test Property", address: "123 Invoice St", city: "Dhaka", isActive: true },
    });
    propertyId = property.id;
    createdPropertyIds.push(propertyId);

    const unit = await prisma.crmUnit.create({
      data: { propertyId, name: "Unit A1", status: "OCCUPIED", rent: 10000 },
    });
    unitId = unit.id;
    createdUnitIds.push(unitId);

    const lease = await prisma.crmLease.create({
      data: {
        tenantId,
        propertyId,
        unitId,
        startDate: new Date("2026-01-01"),
        endDate: new Date("2026-12-31"),
        monthlyRent: 10000,
        deposit: 20000,
        status: "ACTIVE",
      },
    });
    leaseId = lease.id;
    createdLeaseIds.push(leaseId);

    const invoice = await prisma.crmInvoice.create({
      data: {
        invoiceNumber: `INV-${runId}-001`,
        tenantId,
        propertyId,
        leaseId,
        title: "Monthly Rent January",
        description: "Rent for January 2026",
        amount: 10000,
        paidAmount: 4000,
        issueDate: new Date("2026-01-01"),
        dueDate: new Date("2026-01-15"),
        status: "PARTIALLY_PAID",
        notes: "Partial payment received",
      },
    });
    invoiceId = invoice.id;
    createdInvoiceIds.push(invoiceId);

    const payment = await prisma.crmPayment.create({
      data: {
        invoiceId,
        amount: 4000,
        method: "CASH",
        status: "COMPLETED",
        transactionId: `TXN-${runId}-001`,
        reference: "REF-001",
        paidAt: new Date("2026-01-05"),
        notes: "Cash payment",
      },
    });
    paymentId = payment.id;
    createdPaymentIds.push(paymentId);

    const collection = await prisma.crmCollection.create({
      data: {
        invoiceId,
        paymentId,
        collectedById: tenant.userId,
        amount: 4000,
        reference: "COLL-001",
        notes: "Collection record",
      },
    });
    collectionId = collection.id;
    createdCollectionIds.push(collectionId);
  });

  describe("Authentication & Authorization", () => {
    it("GET /api/super-admin/invoices — unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/invoices");
      assert.equal(res.status, 401);
    });

    it("GET /api/super-admin/invoices — LANDLORD → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/invoices — TENANT → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", tenantCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/invoices — STAFF → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", staffCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/invoices — ADMIN → 200", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
    });

    it("GET /api/super-admin/invoices/:id — unauthenticated → 401", async () => {
      const res = await request(app).get(`/api/super-admin/invoices/${invoiceId}`);
      assert.equal(res.status, 401);
    });

    it("GET /api/super-admin/invoices/:id — LANDLORD → 403", async () => {
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/invoices/:id — TENANT → 403", async () => {
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", tenantCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/invoices/:id — STAFF → 403", async () => {
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", staffCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/invoices/:id — ADMIN → 200", async () => {
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
    });

    it("GET /api/super-admin/payments — unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/payments");
      assert.equal(res.status, 401);
    });

    it("GET /api/super-admin/payments — LANDLORD → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/payments — TENANT → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", tenantCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/payments — STAFF → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", staffCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/payments — ADMIN → 200", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
    });
  });

  describe("GET /api/super-admin/invoices", () => {
    it("returns empty invoice list when no invoices exist (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ propertyId: "nonexistent-id" });
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body.invoices));
      assert.equal(res.body.invoices.length, 0);
      assert.equal(res.body.total, 0);
    });

    it("returns successful invoice list with pagination metadata (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body.invoices));
      assert.equal(res.body.invoices.length >= 1, true);
      assert.equal(typeof res.body.total, "number");
      assert.equal(typeof res.body.page, "number");
      assert.equal(typeof res.body.limit, "number");
      assert.equal(typeof res.body.totalPages, "number");
    });

    it("pagination works — page 1 limit 1 (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ page: 1, limit: 1 });
      assert.equal(res.status, 200);
      assert.equal(res.body.invoices.length, 1);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 1);
      assert.equal(res.body.totalPages, Math.ceil(res.body.total / 1));
    });

    it("status filter works — PARTIALLY_PAID (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ status: "PARTIALLY_PAID" });
      assert.equal(res.status, 200);
      assert.ok(res.body.invoices.length >= 1);
      for (const inv of res.body.invoices) {
        assert.equal(inv.status, "PARTIALLY_PAID");
      }
    });

    it("tenantId filter works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ tenantId });
      assert.equal(res.status, 200);
      assert.ok(res.body.invoices.length >= 1);
      for (const inv of res.body.invoices) {
        assert.equal(inv.tenant?.id, tenantId);
      }
    });

    it("propertyId filter works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ propertyId });
      assert.equal(res.status, 200);
      assert.ok(res.body.invoices.length >= 1);
      for (const inv of res.body.invoices) {
        assert.equal(inv.property?.id, propertyId);
      }
    });

    it("search by invoice number works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ search: `INV-${runId}` });
      assert.equal(res.status, 200);
      assert.ok(res.body.invoices.length >= 1);
      for (const inv of res.body.invoices) {
        assert.ok(inv.invoiceNumber.includes(`INV-${runId}`));
      }
    });

    it("date range filter works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ fromDate: "2026-01-01", toDate: "2026-01-31" });
      assert.equal(res.status, 200);
      assert.ok(res.body.invoices.length >= 1);
    });

    it("returns correct outstanding amount (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ invoiceNumber: `INV-${runId}-001` });
      assert.equal(res.status, 200);
      assert.equal(res.body.invoices.length, 1);
      const inv = res.body.invoices[0];
      assert.equal(inv.amount, "10000.00");
      assert.equal(inv.paidAmount, "4000.00");
      assert.equal(inv.outstandingAmount, "6000.00");
    });

    it("includes tenant, property, and lease information (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie)
        .query({ propertyId });
      assert.equal(res.status, 200);
      assert.ok(res.body.invoices.length >= 1);
      const inv = res.body.invoices[0];
      assert.ok(inv.tenant);
      assert.equal(inv.tenant.id, tenantId);
      assert.ok(inv.property);
      assert.equal(inv.property.id, propertyId);
      assert.ok(inv.lease);
      assert.equal(inv.lease.id, leaseId);
    });

    it("does not return duplicate invoices (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const ids = res.body.invoices.map((i: any) => i.id);
      assert.equal(new Set(ids).size, ids.length, "no duplicate invoice IDs");
    });
  });

  describe("GET /api/super-admin/invoices/:id", () => {
    it("returns successful invoice detail with payments and collections (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const inv = res.body.invoice;
      assert.equal(inv.id, invoiceId);
      assert.equal(inv.invoiceNumber, `INV-${runId}-001`);
      assert.equal(inv.title, "Monthly Rent January");
      assert.equal(inv.amount, "10000.00");
      assert.equal(inv.paidAmount, "4000.00");
      assert.equal(inv.outstandingAmount, "6000.00");
      assert.equal(inv.status, "PARTIALLY_PAID");
      assert.ok(inv.tenant);
      assert.equal(inv.tenant.id, tenantId);
      assert.ok(inv.property);
      assert.equal(inv.property.id, propertyId);
      assert.ok(inv.lease);
      assert.equal(inv.lease.id, leaseId);
      assert.ok(Array.isArray(inv.payments));
      assert.equal(inv.payments.length, 1);
      assert.equal(inv.payments[0].id, paymentId);
      assert.equal(inv.payments[0].amount, "4000.00");
      assert.equal(inv.payments[0].method, "CASH");
      assert.equal(inv.payments[0].status, "COMPLETED");
      assert.ok(Array.isArray(inv.collections));
      assert.equal(inv.collections.length, 1);
      assert.equal(inv.collections[0].id, collectionId);
      assert.equal(inv.collections[0].amount, "4000.00");
    });

    it("non-existent invoice ID → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/invoices/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Invoice not found");
    });

    it("returns correct financial values (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const inv = res.body.invoice;
      const amount = Number(inv.amount);
      const paid = Number(inv.paidAmount);
      const outstanding = Number(inv.outstandingAmount);
      assert.equal(outstanding, amount - paid);
    });
  });

  describe("GET /api/super-admin/payments", () => {
    it("returns empty payment list when no payments exist (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ invoiceId: "nonexistent-id" });
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body.payments));
      assert.equal(res.body.payments.length, 0);
      assert.equal(res.body.total, 0);
    });

    it("returns successful payment list with pagination metadata (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body.payments));
      assert.equal(res.body.payments.length >= 1, true);
      assert.equal(typeof res.body.total, "number");
      assert.equal(typeof res.body.page, "number");
      assert.equal(typeof res.body.limit, "number");
      assert.equal(typeof res.body.totalPages, "number");
    });

    it("pagination works — page 1 limit 1 (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ page: 1, limit: 1 });
      assert.equal(res.status, 200);
      assert.equal(res.body.payments.length, 1);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 1);
    });

    it("status filter works — COMPLETED (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ status: "COMPLETED" });
      assert.equal(res.status, 200);
      assert.ok(res.body.payments.length >= 1);
      for (const p of res.body.payments) {
        assert.equal(p.status, "COMPLETED");
      }
    });

    it("method filter works — CASH (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ method: "CASH" });
      assert.equal(res.status, 200);
      assert.ok(res.body.payments.length >= 1);
      for (const p of res.body.payments) {
        assert.equal(p.method, "CASH");
      }
    });

    it("invoiceId filter works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ invoiceId });
      assert.equal(res.status, 200);
      assert.ok(res.body.payments.length >= 1);
      for (const p of res.body.payments) {
        assert.equal(p.invoiceId, invoiceId);
      }
    });

    it("tenantId filter works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ tenantId });
      assert.equal(res.status, 200);
      assert.ok(res.body.payments.length >= 1);
      for (const p of res.body.payments) {
        assert.equal(p.invoice.tenantId, tenantId);
      }
    });

    it("includes related invoice, tenant, and property information (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ invoiceId });
      assert.equal(res.status, 200);
      assert.ok(res.body.payments.length >= 1);
      const p = res.body.payments[0];
      assert.ok(p.invoice);
      assert.equal(p.invoice.id, invoiceId);
      assert.ok(p.tenant);
      assert.equal(p.tenant.id, tenantId);
      assert.ok(p.property);
      assert.equal(p.property.id, propertyId);
    });

    it("does not return duplicate payments (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const ids = res.body.payments.map((p: any) => p.id);
      assert.equal(new Set(ids).size, ids.length, "no duplicate payment IDs");
    });

    it("date range filter works (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie)
        .query({ fromDate: "2026-01-01", toDate: "2026-01-31" });
      assert.equal(res.status, 200);
      assert.ok(res.body.payments.length >= 1);
    });
  });

  describe("Read-only verification", () => {
    it("GET /api/super-admin/invoices does not modify data (200)", async () => {
      const before = await prisma.crmInvoice.count({ where: { id: invoiceId } });
      const res = await request(app)
        .get("/api/super-admin/invoices")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const after = await prisma.crmInvoice.count({ where: { id: invoiceId } });
      assert.equal(before, after);
      const invoiceAfter = await prisma.crmInvoice.findUnique({ where: { id: invoiceId } });
      assert.ok(invoiceAfter);
      assert.equal(Number(invoiceAfter.paidAmount), 4000);
      assert.equal(invoiceAfter.status, "PARTIALLY_PAID");
    });

    it("GET /api/super-admin/invoices/:id does not modify data (200)", async () => {
      const before = await prisma.crmInvoice.findUnique({ where: { id: invoiceId } });
      const res = await request(app)
        .get(`/api/super-admin/invoices/${invoiceId}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const after = await prisma.crmInvoice.findUnique({ where: { id: invoiceId } });
      assert.equal(Number(before?.paidAmount), Number(after?.paidAmount));
      assert.equal(before?.status, after?.status);
    });

    it("GET /api/super-admin/payments does not modify data (200)", async () => {
      const before = await prisma.crmPayment.count({ where: { id: paymentId } });
      const res = await request(app)
        .get("/api/super-admin/payments")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      const after = await prisma.crmPayment.count({ where: { id: paymentId } });
      assert.equal(before, after);
      const paymentAfter = await prisma.crmPayment.findUnique({ where: { id: paymentId } });
      assert.ok(paymentAfter);
      assert.equal(Number(paymentAfter.amount), 4000);
      assert.equal(paymentAfter.status, "COMPLETED");
    });
  });
});
