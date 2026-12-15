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
const createdLandlordIds: string[] = [];
const createdPropertyIds: string[] = [];
const createdUnitIds: string[] = [];
const createdTenantIds: string[] = [];
const createdLeaseIds: string[] = [];
const createdInvoiceIds: string[] = [];
const createdPaymentIds: string[] = [];
const createdCollectionIds: string[] = [];

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  return session.split(";")[0]!;
}

async function createStaffUser(label: string, role: string = "STAFF") {
  const email = unique(label);
  const user = await prisma.user.create({
    data: {
      email,
      name: "Staff User",
      passwordHash: await hashPassword("Password123!"),
      role: role as any,
      isActive: true,
    },
  });
  createdEmails.push(email);
  const staff = await prisma.crmStaff.create({
    data: { userId: user.id, name: "Staff User", email, phone: "01700000000" },
  });
  const login = await request(app).post("/api/auth/login").send({ email, password: "Password123!" });
  return { user, staff, cookie: extractCookie(login) };
}

async function assignStaffToProperty(staffId: string, propertyId: string, landlordId: string) {
  await prisma.crmStaffAssignment.create({
    data: { staffId, propertyId, landlordId, isActive: true },
  });
}

async function createLandlord(label: string) {
  const email = unique(label);
  const user = await prisma.user.create({
    data: { email, name: "Landlord", passwordHash: await hashPassword("Password123!"), role: "LANDLORD", isActive: true },
  });
  createdEmails.push(email);
  const landlord = await prisma.crmLandlord.create({ data: { userId: user.id, name: "Landlord User" } });
  createdLandlordIds.push(landlord.id);
  return landlord;
}

async function createProperty(landlordId: string, label: string = "Prop") {
  const property = await prisma.crmProperty.create({
    data: { ownerId: landlordId, name: `${label}-${runId}`, address: "123 St", city: "Dhaka", totalUnits: 1, isActive: true },
  });
  createdPropertyIds.push(property.id);
  return property;
}

async function createUnit(propertyId: string, label: string = "Unit") {
  const unit = await prisma.crmUnit.create({
    data: { propertyId, name: `${label}-${runId}`, floor: "1", bedrooms: 2, bathrooms: 2, area: 1000, rent: 1200, status: "OCCUPIED" },
  });
  createdUnitIds.push(unit.id);
  return unit;
}

async function createTenant(label: string) {
  const email = unique(label);
  const user = await prisma.user.create({
    data: { email, name: "Tenant", passwordHash: await hashPassword("Password123!"), role: "TENANT", isActive: true },
  });
  createdEmails.push(email);
  const tenant = await prisma.crmTenant.create({ data: { userId: user.id, name: "Tenant User", phone: "01711111111", address: "123 St", status: "ACTIVE" } });
  createdTenantIds.push(tenant.id);
  return tenant;
}

async function createLease(tenantId: string, propertyId: string, unitId: string) {
  const lease = await prisma.crmLease.create({
    data: { tenantId, propertyId, unitId, startDate: new Date("2026-01-01"), endDate: null, monthlyRent: 1200, deposit: 2400, status: "ACTIVE" },
  });
  createdLeaseIds.push(lease.id);
  return lease;
}

async function createInvoice(tenantId: string, propertyId: string, label: string, amount: number, paidAmount: number = 0, status: string = "UNPAID") {
  const invoice = await prisma.crmInvoice.create({
    data: { tenantId, propertyId, leaseId: null, invoiceNumber: `INV-${label}-${runId}`, title: `Invoice ${label}`, amount, paidAmount, dueDate: new Date("2027-01-15"), issueDate: new Date("2027-01-01"), status: status as any },
  });
  createdInvoiceIds.push(invoice.id);
  return invoice;
}

async function createPayment(invoiceId: string, amount: number, method: string = "CASH", status: string = "PENDING") {
  const payment = await prisma.crmPayment.create({
    data: { invoiceId, amount, method: method as any, status: status as any, transactionId: `TXN-${runId}`, reference: `REF-${runId}`, paidAt: new Date() },
  });
  createdPaymentIds.push(payment.id);
  return payment;
}

before(async () => { await prisma.$connect(); });

after(async () => {
  if (createdPaymentIds.length > 0) {
    await prisma.crmCollection.deleteMany({ where: { paymentId: { in: createdPaymentIds } } });
    await prisma.crmPayment.deleteMany({ where: { id: { in: createdPaymentIds } } });
  }
  if (createdCollectionIds.length > 0) {
    await prisma.crmCollection.deleteMany({ where: { id: { in: createdCollectionIds } } });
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
  if (createdTenantIds.length > 0) {
    await prisma.crmTenant.deleteMany({ where: { id: { in: createdTenantIds } } });
  }
  if (createdLandlordIds.length > 0) {
    await prisma.crmLandlord.deleteMany({ where: { id: { in: createdLandlordIds } } });
  }
  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({ where: { email: { in: [...new Set(createdEmails.map((e) => e.toLowerCase()))] } } });
  }
  await prisma.$disconnect();
});

describe("Staff Payments API", () => {
  describe("GET /api/staff/payments — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/staff/payments");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-STAFF role", async () => {
      const { cookie } = await createStaffUser("landlord-pay", "LANDLORD");
      const res = await request(app).get("/api/staff/payments").set("Cookie", cookie);
      assert.equal(res.status, 403);
    });

    it("returns 403 when STAFF has no linked profile", async () => {
      const email = unique("staff-noprof");
      const user = await prisma.user.create({
        data: { email, name: "NoProfile", passwordHash: await hashPassword("Password123!"), role: "STAFF", isActive: true },
      });
      createdEmails.push(email);
      const login = await request(app).post("/api/auth/login").send({ email, password: "Password123!" });
      const cookie = extractCookie(login);
      const res = await request(app).get("/api/staff/payments").set("Cookie", cookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/staff/payments — payment list", () => {
    it("returns empty list when staff has no assigned properties", async () => {
      const { cookie } = await createStaffUser("staff-noprop");
      const res = await request(app).get("/api/staff/payments").set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.payments, []);
      assert.equal(res.body.total, 0);
    });

    it("returns payments for assigned properties", async () => {
      const { cookie, staff } = await createStaffUser("staff-pay");
      const landlord = await createLandlord("ll-pay");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-pay");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "PAY", 1200, 0, "UNPAID");
      const payment = await createPayment(invoice.id, 1200, "CASH", "COMPLETED");

      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app).get("/api/staff/payments").set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      assert.equal(res.body.payments[0].id, payment.id);
      assert.equal(res.body.payments[0].invoiceId, invoice.id);
      assert.equal(res.body.payments[0].invoiceNumber, invoice.invoiceNumber);
      assert.equal(res.body.payments[0].amount, 1200);
      assert.equal(res.body.payments[0].method, "CASH");
      assert.equal(res.body.payments[0].status, "COMPLETED");
      assert.ok(res.body.payments[0].invoice);
      assert.equal(res.body.payments[0].invoice.propertyId, property.id);
    });

    it("pagination works", async () => {
      const { cookie, staff } = await createStaffUser("staff-pag");
      const landlord = await createLandlord("ll-pag");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-pag");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "PAG", 1000, 0, "UNPAID");
      await createPayment(invoice.id, 500, "CASH", "COMPLETED");
      await createPayment(invoice.id, 500, "CASH", "COMPLETED");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const page1 = await request(app).get("/api/staff/payments?page=1&limit=1").set("Cookie", cookie);
      assert.equal(page1.status, 200);
      assert.equal(page1.body.payments.length, 1);
      assert.equal(page1.body.total, 2);
      assert.equal(page1.body.totalPages, 2);
    });

    it("status filter works", async () => {
      const { cookie, staff } = await createStaffUser("staff-filt");
      const landlord = await createLandlord("ll-filt");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-filt");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "FILT", 1000, 0, "UNPAID");
      await createPayment(invoice.id, 500, "CASH", "COMPLETED");
      await createPayment(invoice.id, 500, "MOBILE_BANKING", "PENDING");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const completed = await request(app).get("/api/staff/payments?status=COMPLETED").set("Cookie", cookie);
      assert.equal(completed.status, 200);
      assert.equal(completed.body.total, 1);
      assert.equal(completed.body.payments[0].status, "COMPLETED");

      const pending = await request(app).get("/api/staff/payments?status=PENDING").set("Cookie", cookie);
      assert.equal(pending.status, 200);
      assert.equal(pending.body.total, 1);
      assert.equal(pending.body.payments[0].status, "PENDING");
    });

    it("method filter works", async () => {
      const { cookie, staff } = await createStaffUser("staff-mfilt");
      const landlord = await createLandlord("ll-mfilt");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-mfilt");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "MFILT", 1000, 0, "UNPAID");
      await createPayment(invoice.id, 500, "CASH", "COMPLETED");
      await createPayment(invoice.id, 500, "MOBILE_BANKING", "COMPLETED");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const cash = await request(app).get("/api/staff/payments?method=CASH").set("Cookie", cookie);
      assert.equal(cash.status, 200);
      assert.equal(cash.body.total, 1);
      assert.equal(cash.body.payments[0].method, "CASH");
    });

    it("staff cannot see payments of unassigned properties", async () => {
      const { cookie: cookieA, staff: staffA } = await createStaffUser("staff-iso-a");
      const { cookie: cookieB, staff: staffB } = await createStaffUser("staff-iso-b");
      const landlordA = await createLandlord("ll-iso-a");
      const landlordB = await createLandlord("ll-iso-b");
      const propertyA = await createProperty(landlordA.id, "PropA");
      const propertyB = await createProperty(landlordB.id, "PropB");
      const unitA = await createUnit(propertyA.id);
      const unitB = await createUnit(propertyB.id);
      const tenantA = await createTenant("t-iso-a");
      const tenantB = await createTenant("t-iso-b");
      const leaseA = await createLease(tenantA.id, propertyA.id, unitA.id);
      const leaseB = await createLease(tenantB.id, propertyB.id, unitB.id);
      const invoiceA = await createInvoice(tenantA.id, propertyA.id, "ISOA", 1000, 0, "UNPAID");
      const invoiceB = await createInvoice(tenantB.id, propertyB.id, "ISOB", 2000, 0, "UNPAID");
      await createPayment(invoiceA.id, 1000, "CASH", "COMPLETED");
      await createPayment(invoiceB.id, 2000, "CASH", "COMPLETED");

      assignStaffToProperty(staffA.id, propertyA.id, landlordA.id);
      assignStaffToProperty(staffB.id, propertyB.id, landlordB.id);

      const resA = await request(app).get("/api/staff/payments").set("Cookie", cookieA);
      assert.equal(resA.status, 200);
      assert.equal(resA.body.total, 1);
      assert.equal(resA.body.payments[0].invoiceId, invoiceA.id);

      const resB = await request(app).get("/api/staff/payments").set("Cookie", cookieB);
      assert.equal(resB.status, 200);
      assert.equal(resB.body.total, 1);
      assert.equal(resB.body.payments[0].invoiceId, invoiceB.id);
    });
  });

  describe("PATCH /api/staff/payments/:id/status — status update", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).patch("/api/staff/payments/some-id/status").send({ status: "COMPLETED" });
      assert.equal(res.status, 401);
    });

    it("returns 403 for non-STAFF role", async () => {
      const { cookie } = await createStaffUser("landlord-patch", "LANDLORD");
      const res = await request(app).patch("/api/staff/payments/some-id/status").set("Cookie", cookie).send({ status: "COMPLETED" });
      assert.equal(res.status, 403);
    });

    it("returns 400 for invalid status", async () => {
      const { cookie } = await createStaffUser("staff-invalid");
      const res = await request(app).patch("/api/staff/payments/some-id/status").set("Cookie", cookie).send({ status: "REFUNDED" });
      assert.equal(res.status, 400);
    });

    it("returns 404 for missing payment", async () => {
      const { cookie } = await createStaffUser("staff-missing");
      const res = await request(app).patch("/api/staff/payments/nonexistent-id/status").set("Cookie", cookie).send({ status: "COMPLETED" });
      assert.equal(res.status, 404);
    });

    it("PENDING → COMPLETED updates invoice balance and status → 200", async () => {
      const { cookie, staff } = await createStaffUser("staff-complete");
      const landlord = await createLandlord("ll-complete");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-complete");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "COMP", 1000, 0, "UNPAID");
      const payment = await createPayment(invoice.id, 1000, "CASH", "PENDING");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app)
        .patch(`/api/staff/payments/${payment.id}/status`)
        .set("Cookie", cookie)
        .send({ status: "COMPLETED" });

      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.payment.status, "COMPLETED");

      const invoiceAfter = await prisma.crmInvoice.findUnique({ where: { id: invoice.id } });
      assert.ok(invoiceAfter);
      assert.equal(Number(invoiceAfter.paidAmount), 1000);
      assert.equal(invoiceAfter.status, "PAID");

      const collection = await prisma.crmCollection.findUnique({ where: { paymentId: payment.id } });
      assert.ok(collection);
      assert.equal(Number(collection.amount), 1000);
      createdPaymentIds.push(payment.id);
    });

    it("PENDING → FAILED does not change invoice balance → 200", async () => {
      const { cookie, staff } = await createStaffUser("staff-failed");
      const landlord = await createLandlord("ll-failed");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-failed");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "FAIL", 1000, 0, "UNPAID");
      const payment = await createPayment(invoice.id, 1000, "CASH", "PENDING");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app)
        .patch(`/api/staff/payments/${payment.id}/status`)
        .set("Cookie", cookie)
        .send({ status: "FAILED" });

      assert.equal(res.status, 200);
      assert.equal(res.body.payment.status, "FAILED");

      const invoiceAfter = await prisma.crmInvoice.findUnique({ where: { id: invoice.id } });
      assert.ok(invoiceAfter);
      assert.equal(Number(invoiceAfter.paidAmount), 0);
      assert.equal(invoiceAfter.status, "UNPAID");

      const collection = await prisma.crmCollection.findUnique({ where: { paymentId: payment.id } });
      assert.equal(collection, null);
      createdPaymentIds.push(payment.id);
    });

    it("Repeated COMPLETED does not double-count → 200", async () => {
      const { cookie, staff } = await createStaffUser("staff-dup");
      const landlord = await createLandlord("ll-dup");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-dup");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "DUP", 1000, 0, "UNPAID");
      const payment = await createPayment(invoice.id, 1000, "CASH", "PENDING");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      // First COMPLETED
      const res1 = await request(app)
        .patch(`/api/staff/payments/${payment.id}/status`)
        .set("Cookie", cookie)
        .send({ status: "COMPLETED" });
      assert.equal(res1.status, 200);

      // Repeated COMPLETED - idempotent
      const res2 = await request(app)
        .patch(`/api/staff/payments/${payment.id}/status`)
        .set("Cookie", cookie)
        .send({ status: "COMPLETED" });

      assert.equal(res2.status, 200);
      assert.equal(res2.body.payment.status, "COMPLETED");

      const invoiceAfter = await prisma.crmInvoice.findUnique({ where: { id: invoice.id } });
      assert.ok(invoiceAfter);
      assert.equal(Number(invoiceAfter.paidAmount), 1000);
      assert.equal(invoiceAfter.status, "PAID");

      const collections = await prisma.crmCollection.count({ where: { paymentId: payment.id } });
      assert.equal(collections, 1);
      createdPaymentIds.push(payment.id);
    });

    it("COMPLETED → FAILED returns 400", async () => {
      const { cookie, staff } = await createStaffUser("staff-rev");
      const landlord = await createLandlord("ll-rev");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-rev");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "REV", 1000, 0, "UNPAID");
      const payment = await createPayment(invoice.id, 1000, "CASH", "COMPLETED");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app)
        .patch(`/api/staff/payments/${payment.id}/status`)
        .set("Cookie", cookie)
        .send({ status: "FAILED" });

      assert.equal(res.status, 400);
      createdPaymentIds.push(payment.id);
    });

    it("Payment outside assigned properties → 404", async () => {
      const { cookie: cookieA, staff: staffA } = await createStaffUser("staff-out-a");
      const { cookie: cookieB, staff: staffB } = await createStaffUser("staff-out-b");
      const landlordA = await createLandlord("ll-out-a");
      const landlordB = await createLandlord("ll-out-b");
      const propertyA = await createProperty(landlordA.id, "OutA");
      const propertyB = await createProperty(landlordB.id, "OutB");
      const unitA = await createUnit(propertyA.id);
      const unitB = await createUnit(propertyB.id);
      const tenantA = await createTenant("t-out-a");
      const tenantB = await createTenant("t-out-b");
      const leaseA = await createLease(tenantA.id, propertyA.id, unitA.id);
      const leaseB = await createLease(tenantB.id, propertyB.id, unitB.id);
      const invoiceB = await createInvoice(tenantB.id, propertyB.id, "OUTB", 2000, 0, "UNPAID");
      const paymentB = await createPayment(invoiceB.id, 2000, "CASH", "PENDING");
      assignStaffToProperty(staffA.id, propertyA.id, landlordA.id);
      assignStaffToProperty(staffB.id, propertyB.id, landlordB.id);

      const res = await request(app)
        .patch(`/api/staff/payments/${paymentB.id}/status`)
        .set("Cookie", cookieA)
        .send({ status: "COMPLETED" });

      assert.equal(res.status, 404);
      createdPaymentIds.push(paymentB.id);
    });

    it("FAILED → COMPLETED retry works → 200", async () => {
      const { cookie, staff } = await createStaffUser("staff-retry");
      const landlord = await createLandlord("ll-retry");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-retry");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "RETRY", 1000, 0, "UNPAID");
      const payment = await createPayment(invoice.id, 1000, "CASH", "FAILED");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app)
        .patch(`/api/staff/payments/${payment.id}/status`)
        .set("Cookie", cookie)
        .send({ status: "COMPLETED" });

      assert.equal(res.status, 200);
      assert.equal(res.body.payment.status, "COMPLETED");

      const invoiceAfter = await prisma.crmInvoice.findUnique({ where: { id: invoice.id } });
      assert.ok(invoiceAfter);
      assert.equal(Number(invoiceAfter.paidAmount), 1000);
      assert.equal(invoiceAfter.status, "PAID");
      createdPaymentIds.push(payment.id);
    });
  });
});
