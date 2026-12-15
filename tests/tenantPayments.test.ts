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
const createdInvoiceIds: string[] = [];
const createdPaymentIds: string[] = [];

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
  status?: string;
}) {
  const lease = await prisma.crmLease.create({
    data: {
      tenantId: opts.tenantId,
      propertyId: opts.propertyId,
      unitId: opts.unitId,
      startDate: opts.startDate,
      endDate: null,
      monthlyRent: 15000,
      deposit: 30000,
      status: (opts.status ?? "ACTIVE") as
        | "DRAFT"
        | "ACTIVE"
        | "EXPIRED"
        | "TERMINATED",
    },
  });
  createdLeaseIds.push(lease.id);
  return lease;
}

async function createInvoice(opts: {
  tenantId: string;
  propertyId: string;
  leaseId?: string | null;
  invoiceNumber: string;
  amount: number;
  paidAmount?: number;
  status?: string;
}) {
  const invoice = await prisma.crmInvoice.create({
    data: {
      tenantId: opts.tenantId,
      propertyId: opts.propertyId,
      leaseId: opts.leaseId ?? null,
      invoiceNumber: opts.invoiceNumber,
      title: `Inv ${opts.invoiceNumber}`,
      amount: opts.amount,
      paidAmount: opts.paidAmount ?? 0,
      dueDate: new Date("2027-01-15T00:00:00.000Z"),
      issueDate: new Date("2027-01-01T00:00:00.000Z"),
      status: (opts.status ?? "PAID") as
        | "DRAFT"
        | "UNPAID"
        | "PARTIALLY_PAID"
        | "PAID"
        | "OVERDUE"
        | "CANCELLED",
    },
  });
  createdInvoiceIds.push(invoice.id);
  return invoice;
}

async function createPayment(opts: {
  invoiceId: string;
  amount: number;
  method?: string;
  status?: string;
  transactionId?: string | null;
  reference?: string | null;
  paidAt?: Date;
}) {
  const payment = await prisma.crmPayment.create({
    data: {
      invoiceId: opts.invoiceId,
      amount: opts.amount,
      method: (opts.method ?? "BANK_TRANSFER") as
        | "CASH"
        | "BANK_TRANSFER"
        | "MOBILE_BANKING"
        | "CARD"
        | "CHEQUE"
        | "OTHER",
      status: (opts.status ?? "COMPLETED") as
        | "PENDING"
        | "COMPLETED"
        | "FAILED"
        | "REFUNDED",
      transactionId: opts.transactionId ?? null,
      reference: opts.reference ?? null,
      paidAt: opts.paidAt ?? new Date("2027-01-12T10:00:00.000Z"),
    },
  });
  createdPaymentIds.push(payment.id);
  return payment;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdInvoiceIds.length > 0) {
    await prisma.crmPayment.deleteMany({
      where: { invoiceId: { in: createdInvoiceIds } },
    });
    await prisma.crmInvoice.deleteMany({
      where: { id: { in: createdInvoiceIds } },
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

describe("Tenant Payments API", () => {
  describe("GET /api/tenant/payments — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/payments");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("pay-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/payments")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("pay-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/payments")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("payment list", () => {
    it("returns empty payment list with total 0", async () => {
      const email = unique("pay-empty");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/payments")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { payments: [], total: 0 });
    });

    it("returns own payments with correct fields, money format, and invoice relation", async () => {
      const email = unique("pay-own");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();
      const lease = await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-01-01T00:00:00.000Z"),
      });

      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        leaseId: lease.id,
        invoiceNumber: `INV-PAY-${runId}`,
        amount: 10000,
        paidAmount: 10000,
        status: "PAID",
      });

      const paidAt = new Date("2027-01-12T10:00:00.000Z");
      await createPayment({
        invoiceId: invoice.id,
        amount: 10000,
        method: "BANK_TRANSFER",
        status: "COMPLETED",
        transactionId: `TXN-${runId}`,
        reference: `REF-${runId}`,
        paidAt,
      });

      const res = await request(app)
        .get("/api/tenant/payments")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const p = res.body.payments[0];
      assert.ok(p.id);
      assert.equal(p.invoiceId, invoice.id);
      assert.equal(p.amount, "10000.00");
      assert.equal(p.method, "BANK_TRANSFER");
      assert.equal(p.status, "COMPLETED");
      assert.equal(p.transactionId, `TXN-${runId}`);
      assert.equal(p.reference, `REF-${runId}`);
      assert.equal(new Date(p.paidAt).toISOString(), paidAt.toISOString());
      assert.ok(p.createdAt);
      assert.ok(p.updatedAt);
      assert.equal(typeof p.amount, "string");

      assert.ok(p.invoice);
      assert.equal(p.invoice.invoiceNumber, `INV-PAY-${runId}`);
      assert.equal(p.invoice.leaseId, lease.id);
      assert.equal(p.invoice.propertyId, property.id);
      assert.ok(p.invoice.property);
      assert.equal(p.invoice.property.id, property.id);
      assert.ok(p.invoice.lease);
      assert.equal(p.invoice.lease.id, lease.id);
      assert.equal(p.invoice.lease.monthlyRent, "15000.00");
      assert.ok(p.invoice.lease.unit);
      assert.equal(p.invoice.lease.unit.id, unit.id);
    });

    it("never returns another tenant's payments (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("pay-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("pay-iso-b"),
        phone: "02222222222",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property } = await createPropertyUnit();
      const invB = await createInvoice({
        tenantId: b.tenantId!,
        propertyId: property.id,
        invoiceNumber: `INV-ISO-${runId}`,
        amount: 5000,
        paidAmount: 5000,
      });
      const payB = await createPayment({
        invoiceId: invB.id,
        amount: 5000,
      });

      const res = await request(app)
        .get("/api/tenant/payments")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.payments, []);
      assert.ok(
        !res.body.payments.some((x: { id: string }) => x.id === payB.id)
      );
    });

    it("ignores client-supplied tenantId query param", async () => {
      const a = await createUserWithTenant({
        email: unique("pay-idor-a"),
        phone: "01333333333",
      });
      const b = await createUserWithTenant({
        email: unique("pay-idor-b"),
        phone: "01444444444",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property } = await createPropertyUnit();
      const invB = await createInvoice({
        tenantId: b.tenantId!,
        propertyId: property.id,
        invoiceNumber: `INV-IDOR-${runId}`,
        amount: 100,
        paidAmount: 100,
      });
      const payB = await createPayment({
        invoiceId: invB.id,
        amount: 100,
      });

      const res = await request(app)
        .get(`/api/tenant/payments?tenantId=${b.tenantId}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.payments, []);
      assert.ok(
        !res.body.payments.some((x: { id: string }) => x.id === payB.id)
      );
    });

    it("does not recompute amount or status (schema values as stored)", async () => {
      const email = unique("pay-raw");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();

      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-RAW-${runId}`,
        amount: 9999.99,
        paidAmount: 0,
        status: "UNPAID",
      });

      // PENDING payment with non-round amount — must be returned as-is
      await createPayment({
        invoiceId: invoice.id,
        amount: 1234.56,
        method: "MOBILE_BANKING",
        status: "PENDING",
        transactionId: null,
        reference: null,
      });

      const res = await request(app)
        .get("/api/tenant/payments")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const p = res.body.payments[0];
      assert.equal(p.amount, "1234.56");
      assert.equal(p.status, "PENDING");
      assert.equal(p.method, "MOBILE_BANKING");
      assert.equal(p.transactionId, null);
      assert.equal(p.reference, null);
    });
  });

  describe("POST /api/tenant/payments — initiation", () => {
    it("initiates a payment with PENDING status → 201", async () => {
      const email = unique("pay-init");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();
      const lease = await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-01-01T00:00:00.000Z"),
      });

      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        leaseId: lease.id,
        invoiceNumber: `INV-INIT-${runId}`,
        amount: 10000,
        paidAmount: 0,
        status: "UNPAID",
      });

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({
          invoiceId: invoice.id,
          amount: 5000,
          method: "BANK_TRANSFER",
          transactionId: `TXN-${runId}`,
          reference: `REF-${runId}`,
        });

      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.payment.status, "PENDING");
      assert.equal(res.body.payment.invoiceId, invoice.id);
      assert.equal(res.body.payment.amount, "5000.00");
      assert.equal(res.body.payment.method, "BANK_TRANSFER");
      assert.equal(res.body.payment.transactionId, `TXN-${runId}`);
      assert.equal(res.body.payment.reference, `REF-${runId}`);
      assert.equal(res.body.message, "Payment initiated. Status: PENDING.");
      createdPaymentIds.push(res.body.payment.id);
    });

    it("returns 401 when unauthenticated", async () => {
      const res = await request(app)
        .post("/api/tenant/payments")
        .send({ invoiceId: "some-id", amount: 100, method: "CASH" });
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("pay-landlord2");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: "some-id", amount: 100, method: "CASH" });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("pay-no-link2");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: "some-id", amount: 100, method: "CASH" });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("rejects payment for another tenant's invoice → 404", async () => {
      const a = await createUserWithTenant({
        email: unique("pay-iso-a2"),
        phone: "01555555555",
      });
      const b = await createUserWithTenant({
        email: unique("pay-iso-b2"),
        phone: "01666666666",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property } = await createPropertyUnit();
      const invB = await createInvoice({
        tenantId: b.tenantId!,
        propertyId: property.id,
        invoiceNumber: `INV-ISO2-${runId}`,
        amount: 5000,
        paidAmount: 0,
      });

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookieA)
        .send({ invoiceId: invB.id, amount: 100, method: "CASH" });

      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Invoice not found");
    });

    it("returns 400 for invalid invoice ID", async () => {
      const email = unique("pay-inv");
      const { login } = await createUserWithTenant({ email });
      assert.ok(login.status === 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: "", amount: 100, method: "CASH" });

      assert.equal(res.status, 400);
      assert.equal(res.body.error, "Validation failed");
      assert.ok(res.body.details.some((d: string) => d.includes("invoiceId")));
    });

    it("returns 400 for zero amount", async () => {
      const email = unique("pay-zero");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-ZERO-${runId}`,
        amount: 1000,
        paidAmount: 0,
      });

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: invoice.id, amount: 0, method: "CASH" });

      assert.equal(res.status, 400);
      assert.ok(res.body.details.some((d: string) => d.includes("amount")));
    });

    it("returns 400 for negative amount", async () => {
      const email = unique("pay-neg");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-NEG-${runId}`,
        amount: 1000,
        paidAmount: 0,
      });

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: invoice.id, amount: -100, method: "CASH" });

      assert.equal(res.status, 400);
    });

    it("returns 400 for invalid payment method", async () => {
      const email = unique("pay-method");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-METHOD-${runId}`,
        amount: 1000,
        paidAmount: 0,
      });

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: invoice.id, amount: 100, method: "CRYPTO" });

      assert.equal(res.status, 400);
      assert.ok(res.body.details.some((d: string) => d.includes("method")));
    });

    it("returns 400 when amount exceeds remaining invoice balance", async () => {
      const email = unique("pay-excess");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-EXCESS-${runId}`,
        amount: 1000,
        paidAmount: 900,
      });

      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: invoice.id, amount: 200, method: "CASH" });

      assert.equal(res.status, 400);
      assert.ok(
        res.body.details.some((d: string) =>
          d.includes("remaining invoice balance")
        )
      );
    });

    it("does not change invoice paidAmount or status after initiation", async () => {
      const email = unique("pay-nochange");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-NOCHANGE-${runId}`,
        amount: 1000,
        paidAmount: 0,
        status: "UNPAID",
      });

      const before = await prisma.crmInvoice.findUnique({
        where: { id: invoice.id },
        select: { paidAmount: true, status: true },
      });
      assert.ok(before);
      assert.equal(Number(before.paidAmount), 0);
      assert.equal(before.status, "UNPAID");

      await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: invoice.id, amount: 500, method: "CASH" });

      const after = await prisma.crmInvoice.findUnique({
        where: { id: invoice.id },
        select: { paidAmount: true, status: true },
      });
      assert.ok(after);
      assert.equal(Number(after.paidAmount), 0);
      assert.equal(after.status, "UNPAID");
    });

    it("does not create a CrmCollection record", async () => {
      const email = unique("pay-nocollection");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-NOCOLL-${runId}`,
        amount: 1000,
        paidAmount: 0,
      });

      const collectionsBefore = await prisma.crmCollection.count({
        where: { invoiceId: invoice.id },
      });
      assert.equal(collectionsBefore, 0);

      await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({ invoiceId: invoice.id, amount: 500, method: "CASH" });

      const collectionsAfter = await prisma.crmCollection.count({
        where: { invoiceId: invoice.id },
      });
      assert.equal(collectionsAfter, 0);
    });

    it("ignores client-supplied tenantId in body (IDOR guard)", async () => {
      const email = unique("pay-idor-body");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();
      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-IDOR-BODY-${runId}`,
        amount: 1000,
        paidAmount: 0,
      });

      // Send a different tenantId in body - should be ignored
      const res = await request(app)
        .post("/api/tenant/payments")
        .set("Cookie", cookie)
        .send({
          invoiceId: invoice.id,
          amount: 100,
          method: "CASH",
          tenantId: "some-other-tenant-id",
        });

      assert.equal(res.status, 201);
      assert.equal(res.body.payment.invoiceId, invoice.id);
      createdPaymentIds.push(res.body.payment.id);
    });
  });
});
