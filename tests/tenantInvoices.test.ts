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
  title?: string;
  description?: string | null;
  amount: number;
  paidAmount?: number;
  status: string;
  dueDate?: Date;
  issueDate?: Date;
}) {
  const invoice = await prisma.crmInvoice.create({
    data: {
      tenantId: opts.tenantId,
      propertyId: opts.propertyId,
      leaseId: opts.leaseId ?? null,
      invoiceNumber: opts.invoiceNumber,
      title: opts.title ?? `Inv ${opts.invoiceNumber}`,
      description: opts.description ?? null,
      amount: opts.amount,
      paidAmount: opts.paidAmount ?? 0,
      dueDate: opts.dueDate ?? new Date("2027-01-15T00:00:00.000Z"),
      issueDate: opts.issueDate ?? new Date("2027-01-01T00:00:00.000Z"),
      status: opts.status as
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

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdInvoiceIds.length > 0) {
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

describe("Tenant Invoices API", () => {
  describe("GET /api/tenant/invoices — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/invoices");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("inv-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("inv-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("invoice list", () => {
    it("returns empty invoice list with total 0", async () => {
      const email = unique("inv-empty");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { invoices: [], total: 0 });
    });

    it("returns own invoices with correct fields, money format, and outstanding", async () => {
      const email = unique("inv-own");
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

      await createInvoice({
        tenantId,
        propertyId: property.id,
        leaseId: lease.id,
        invoiceNumber: `INV-OWN-${runId}`,
        title: "Rent January",
        description: "Monthly rent",
        amount: 10000,
        paidAmount: 4000,
        status: "PARTIALLY_PAID",
        issueDate: new Date("2027-01-01T00:00:00.000Z"),
        dueDate: new Date("2027-01-15T00:00:00.000Z"),
      });
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-PAID-${runId}`,
        amount: 5000,
        paidAmount: 5000,
        status: "PAID",
      });

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 2);
      assert.equal(res.body.invoices.length, 2);

      const partial = res.body.invoices.find(
        (i: { invoiceNumber: string }) => i.invoiceNumber === `INV-OWN-${runId}`
      );
      assert.ok(partial);
      assert.equal(partial.title, "Rent January");
      assert.equal(partial.description, "Monthly rent");
      assert.equal(partial.amount, "10000.00");
      assert.equal(partial.paidAmount, "4000.00");
      assert.equal(partial.outstandingAmount, "6000.00");
      assert.equal(partial.status, "PARTIALLY_PAID");
      assert.equal(partial.leaseId, lease.id);
      assert.equal(partial.propertyId, property.id);
      assert.ok(partial.id);
      assert.ok(partial.issueDate);
      assert.ok(partial.dueDate);

      const paid = res.body.invoices.find(
        (i: { invoiceNumber: string }) => i.invoiceNumber === `INV-PAID-${runId}`
      );
      assert.ok(paid);
      assert.equal(paid.amount, "5000.00");
      assert.equal(paid.paidAmount, "5000.00");
      assert.equal(paid.outstandingAmount, "0.00");
      assert.equal(paid.status, "PAID");
      assert.equal(paid.leaseId, null);
    });

    it("never returns another tenant's invoices (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("inv-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("inv-iso-b"),
        phone: "02222222222",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const { property } = await createPropertyUnit();
      const invB = await createInvoice({
        tenantId: b.tenantId!,
        propertyId: property.id,
        invoiceNumber: `INV-ISO-B-${runId}`,
        amount: 7777,
        paidAmount: 0,
        status: "UNPAID",
      });

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.invoices, []);
      assert.ok(
        !res.body.invoices.some((i: { id: string }) => i.id === invB.id)
      );
    });

    it("ignores client-supplied tenantId query param", async () => {
      const a = await createUserWithTenant({
        email: unique("inv-idor-a"),
        phone: "01333333333",
      });
      const b = await createUserWithTenant({
        email: unique("inv-idor-b"),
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
        paidAmount: 0,
        status: "UNPAID",
      });

      const res = await request(app)
        .get(`/api/tenant/invoices?tenantId=${b.tenantId}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.invoices, []);
      assert.ok(
        !res.body.invoices.some((i: { id: string }) => i.id === invB.id)
      );
    });
  });

  describe("outstanding & status details", () => {
    it("computes outstandingAmount as max(amount - paidAmount, 0)", async () => {
      const email = unique("inv-out");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();

      // overpaid → outstanding clamps to 0
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-OVERPAID-${runId}`,
        amount: 1000,
        paidAmount: 1500,
        status: "PAID",
      });
      // unpaid
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-UNPAID-${runId}`,
        amount: 3000,
        paidAmount: 0,
        status: "UNPAID",
      });
      // partial
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-PART-${runId}`,
        amount: 8000,
        paidAmount: 2000,
        status: "PARTIALLY_PAID",
      });

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 3);

      const byNumber = Object.fromEntries(
        res.body.invoices.map((i: { invoiceNumber: string }) => [
          i.invoiceNumber,
          i,
        ])
      );
      assert.equal(byNumber[`INV-OVERPAID-${runId}`].outstandingAmount, "0.00");
      assert.equal(byNumber[`INV-UNPAID-${runId}`].outstandingAmount, "3000.00");
      assert.equal(byNumber[`INV-PART-${runId}`].outstandingAmount, "6000.00");
    });

    it("returns money as fixed 2-decimal strings and status/dates correctly", async () => {
      const email = unique("inv-fmt");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();

      const due = new Date("2027-03-10T00:00:00.000Z");
      const issue = new Date("2027-03-01T00:00:00.000Z");
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-FMT-${runId}`,
        amount: 1234.5,
        paidAmount: 0,
        status: "OVERDUE",
        dueDate: due,
        issueDate: issue,
      });

      const res = await request(app)
        .get("/api/tenant/invoices")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const inv = res.body.invoices[0];
      assert.equal(inv.amount, "1234.50");
      assert.equal(inv.paidAmount, "0.00");
      assert.equal(inv.outstandingAmount, "1234.50");
      assert.equal(inv.status, "OVERDUE");
      assert.equal(new Date(inv.dueDate).toISOString(), due.toISOString());
      assert.equal(new Date(inv.issueDate).toISOString(), issue.toISOString());
      assert.equal(typeof inv.amount, "string");
      assert.equal(typeof inv.paidAmount, "string");
      assert.equal(typeof inv.outstandingAmount, "string");
    });
  });
});
