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

async function createCollection(invoiceId: string, collectedById: string, amount: number, reference?: string, notes?: string) {
  const collection = await prisma.crmCollection.create({
    data: { invoiceId, collectedById, amount, reference: reference ?? null, notes: notes ?? null },
  });
  createdCollectionIds.push(collection.id);
  return collection;
}

before(async () => { await prisma.$connect(); });

after(async () => {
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

describe("Staff Collections API", () => {
  describe("GET /api/staff/collections/:id — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/staff/collections/whatever");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-STAFF role", async () => {
      const { cookie } = await createStaffUser("coll-landlord", "LANDLORD");
      const res = await request(app).get("/api/staff/collections/whatever").set("Cookie", cookie);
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
      const res = await request(app).get("/api/staff/collections/whatever").set("Cookie", cookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/staff/collections/:id — detail", () => {
    it("returns collection detail with invoice, payment, property, collector info", async () => {
      const { cookie, staff, user } = await createStaffUser("staff-coll");
      const landlord = await createLandlord("ll-coll");
      const property = await createProperty(landlord.id);
      const unit = await createUnit(property.id);
      const tenant = await createTenant("t-coll");
      const lease = await createLease(tenant.id, property.id, unit.id);
      const invoice = await createInvoice(tenant.id, property.id, "COLL", 1200, 0, "UNPAID");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const collection = await createCollection(invoice.id, user.id, 600, "REF-1", "First collection");
      createdCollectionIds.push(collection.id);

      const res = await request(app).get(`/api/staff/collections/${collection.id}`).set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.collection.id, collection.id);
      assert.equal(res.body.collection.invoice.id, invoice.id);
      assert.equal(res.body.collection.invoice.invoiceNumber, invoice.invoiceNumber);
      assert.equal(res.body.collection.invoice.property.id, property.id);
      assert.equal(res.body.collection.collectedBy.id, user.id);
      assert.equal(res.body.collection.collectedBy.email, staff.email);
    });

    it("returns 404 when collection does not exist", async () => {
      const { cookie } = await createStaffUser("staff-coll2");
      const res = await request(app).get("/api/staff/collections/000000000000000000000000").set("Cookie", cookie);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Collection not found or not authorized");
    });

    it("returns 404 for cross-staff/cross-property access", async () => {
      const { cookie: cookieA } = await createStaffUser("staff-coll-a");
      const { staff: ownerStaffB, user: ownerUserB } = await createStaffUser("owner-coll-b");
      const landlordB = await createLandlord("ll-coll-b");
      const propertyB = await createProperty(landlordB.id);
      const tenantB = await createTenant("t-coll-b");
      const invoiceB = await createInvoice(tenantB.id, propertyB.id, "COLLB", 1200, 0, "UNPAID");
      assignStaffToProperty(ownerStaffB.id, propertyB.id, landlordB.id);
      const collectionB = await createCollection(invoiceB.id, ownerUserB.id, 600);

      const res = await request(app).get(`/api/staff/collections/${collectionB.id}`).set("Cookie", cookieA);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Collection not found or not authorized");
    });
  });

  describe("PATCH /api/staff/collections/:id — update", () => {
    it("updates reference and notes successfully", async () => {
      const { cookie, staff, user } = await createStaffUser("staff-upd");
      const landlord = await createLandlord("ll-upd");
      const property = await createProperty(landlord.id);
      const tenant = await createTenant("t-upd");
      const invoice = await createInvoice(tenant.id, property.id, "UPD", 1200, 0, "UNPAID");
      const collection = await createCollection(invoice.id, user.id, 600, "OLD", "OLD");
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app)
        .patch(`/api/staff/collections/${collection.id}`)
        .set("Cookie", cookie)
        .send({ reference: "NEW-REF", notes: "NEW notes" });
      assert.equal(res.status, 200);
      assert.equal(res.body.collection.reference, "NEW-REF");
      assert.equal(res.body.collection.notes, "NEW notes");
    });

    it("returns 400 when no editable fields provided", async () => {
      const { cookie, staff, user } = await createStaffUser("staff-upd2");
      const landlord = await createLandlord("ll-upd2");
      const property = await createProperty(landlord.id);
      const tenant = await createTenant("t-upd2");
      const invoice = await createInvoice(tenant.id, property.id, "UPD2", 1200, 0, "UNPAID");
      const collection = await createCollection(invoice.id, user.id, 600);
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app)
        .patch(`/api/staff/collections/${collection.id}`)
        .set("Cookie", cookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("returns 404 for cross-property collection", async () => {
      const { cookie: cookieA } = await createStaffUser("staff-upd3");
      const { staff: ownerStaff, user: ownerUser } = await createStaffUser("owner-upd3");
      const landlord = await createLandlord("ll-upd3");
      const property = await createProperty(landlord.id);
      const tenant = await createTenant("t-upd3");
      const invoice = await createInvoice(tenant.id, property.id, "UPD3", 1200, 0, "UNPAID");
      assignStaffToProperty(ownerStaff.id, property.id, landlord.id);
      const collection = await createCollection(invoice.id, ownerUser.id, 600);

      const res = await request(app)
        .patch(`/api/staff/collections/${collection.id}`)
        .set("Cookie", cookieA)
        .send({ notes: "try" });
      assert.equal(res.status, 404);
    });
  });

  describe("DELETE /api/staff/collections/:id — delete", () => {
    it("deletes collection safely and reverses invoice paidAmount", async () => {
      const { cookie, staff, user } = await createStaffUser("staff-del");
      const landlord = await createLandlord("ll-del");
      const property = await createProperty(landlord.id);
      const tenant = await createTenant("t-del");
      const invoice = await createInvoice(tenant.id, property.id, "DEL", 1200, 600, "PARTIALLY_PAID");
      const collection = await createCollection(invoice.id, user.id, 600);
      assignStaffToProperty(staff.id, property.id, landlord.id);

      const res = await request(app).delete(`/api/staff/collections/${collection.id}`).set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.message, "Collection deleted");

      const remaining = await prisma.crmInvoice.findUnique({ where: { id: invoice.id } });
      assert.equal(Number(remaining!.paidAmount), 0);
      assert.equal(remaining!.status, "UNPAID");
    });

    it("returns 404 when collection does not exist", async () => {
      const { cookie } = await createStaffUser("staff-del2");
      const res = await request(app).delete("/api/staff/collections/000000000000000000000000").set("Cookie", cookie);
      assert.equal(res.status, 404);
    });

    it("returns 404 for cross-property collection deletion", async () => {
      const { cookie: cookieA } = await createStaffUser("staff-del3");
      const { staff: ownerStaff, user: ownerUser } = await createStaffUser("owner-del3");
      const landlord = await createLandlord("ll-del3");
      const property = await createProperty(landlord.id);
      const tenant = await createTenant("t-del3");
      const invoice = await createInvoice(tenant.id, property.id, "DEL3", 1200, 0, "UNPAID");
      assignStaffToProperty(ownerStaff.id, property.id, landlord.id);
      const collection = await createCollection(invoice.id, ownerUser.id, 600);

      const res = await request(app).delete(`/api/staff/collections/${collection.id}`).set("Cookie", cookieA);
      assert.equal(res.status, 404);
    });
  });
});

async function assignStaffToProperty(staffId: string, propertyId: string, landlordId: string) {
  await prisma.crmStaffAssignment.create({
    data: { staffId, propertyId, landlordId, isActive: true },
  });
}
