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
const createdDocumentIds: string[] = [];
const createdRequestIds: string[] = [];
const createdNotificationIds: string[] = [];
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
  endDate?: Date | null;
  status?: string;
  monthlyRent?: number;
}) {
  const lease = await prisma.crmLease.create({
    data: {
      tenantId: opts.tenantId,
      propertyId: opts.propertyId,
      unitId: opts.unitId,
      startDate: opts.startDate,
      endDate: opts.endDate ?? null,
      monthlyRent: opts.monthlyRent ?? 15000,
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
      title: `Inv ${opts.invoiceNumber}`,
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
  if (createdPaymentIds.length > 0) {
    await prisma.crmPayment.deleteMany({
      where: { id: { in: createdPaymentIds } },
    });
  }
  if (createdNotificationIds.length > 0) {
    await prisma.crmTenantNotification.deleteMany({
      where: { id: { in: createdNotificationIds } },
    });
  }
  if (createdRequestIds.length > 0) {
    await prisma.crmTenantRequest.deleteMany({
      where: { id: { in: createdRequestIds } },
    });
  }
  if (createdDocumentIds.length > 0) {
    await prisma.crmDocument.deleteMany({
      where: { id: { in: createdDocumentIds } },
    });
  }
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

describe("Tenant Dashboard API", () => {
  describe("GET /api/tenant/dashboard — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/dashboard");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("dash-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("dash-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("empty state (rule 6)", () => {
    it("returns full shape with null lease, zero summary, empty lists", async () => {
      const email = unique("dash-empty");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.lease, null);
      assert.deepEqual(res.body.openInvoices, []);
      assert.deepEqual(res.body.pendingRequests, []);
      assert.deepEqual(res.body.summary, {
        totalPaid: "0.00",
        outstandingAmount: "0.00",
        openInvoiceCount: 0,
        documentCount: 0,
        pendingRequestCount: 0,
        unreadNotificationCount: 0,
      });
      // No current-month invoice section (rule 4)
      assert.equal("currentMonthInvoice" in res.body, false);
      assert.equal("currentMonth" in res.body, false);
    });
  });

  describe("current lease (rule 1)", () => {
    it("returns newest ACTIVE lease by startDate desc with property/unit", async () => {
      const email = unique("dash-lease");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();

      const older = await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2025-01-01T00:00:00.000Z"),
        status: "ACTIVE",
      });
      const newer = await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2026-06-01T00:00:00.000Z"),
        status: "ACTIVE",
      });
      // Non-ACTIVE must be ignored
      await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2027-12-01T00:00:00.000Z"),
        status: "EXPIRED",
      });

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.ok(res.body.lease);
      assert.equal(res.body.lease.id, newer.id);
      assert.notEqual(res.body.lease.id, older.id);
      assert.equal(res.body.lease.status, "ACTIVE");
      assert.equal(res.body.lease.monthlyRent, "15000.00");
      assert.equal(res.body.lease.deposit, "30000.00");
      assert.ok(res.body.lease.property);
      assert.equal(res.body.lease.property.id, property.id);
      assert.equal(res.body.lease.property.name, property.name);
      assert.ok(res.body.lease.unit);
      assert.equal(res.body.lease.unit.id, unit.id);
      assert.equal(res.body.lease.unit.rent, "15000.00");
    });

    it("returns lease null when only non-ACTIVE leases exist", async () => {
      const email = unique("dash-lease-none");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();

      await createLease({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        startDate: new Date("2024-01-01T00:00:00.000Z"),
        status: "TERMINATED",
      });

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.lease, null);
    });
  });

  describe("invoices — paidAmount source of truth (rules 2–3)", () => {
    it("computes totalPaid from paidAmount and outstanding from open invoices only", async () => {
      const email = unique("dash-inv");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();

      // totalPaid sums paidAmount across ALL invoices (rule 2)
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-PAID-${runId}`,
        amount: 10000,
        paidAmount: 10000,
        status: "PAID",
      });
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-PART-${runId}`,
        amount: 5000,
        paidAmount: 2000,
        status: "PARTIALLY_PAID",
      });
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-UNPAID-${runId}`,
        amount: 3000,
        paidAmount: 0,
        status: "UNPAID",
      });
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-OVER-${runId}`,
        amount: 4000,
        paidAmount: 1000,
        status: "OVERDUE",
      });
      // Excluded from open list (rule 3)
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-DRAFT-${runId}`,
        amount: 9999,
        paidAmount: 0,
        status: "DRAFT",
      });
      await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-CANCEL-${runId}`,
        amount: 8888,
        paidAmount: 0,
        status: "CANCELLED",
      });

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);

      // totalPaid = 10000 + 2000 + 0 + 1000 + 0 + 0 = 13000
      assert.equal(res.body.summary.totalPaid, "13000.00");

      // Open: PARTIALLY_PAID remaining 3000, UNPAID 3000, OVERDUE 3000 → 9000
      assert.equal(res.body.summary.outstandingAmount, "9000.00");
      assert.equal(res.body.summary.openInvoiceCount, 3);

      const openNumbers = res.body.openInvoices.map(
        (i: { invoiceNumber: string }) => i.invoiceNumber
      );
      assert.ok(openNumbers.includes(`INV-PART-${runId}`));
      assert.ok(openNumbers.includes(`INV-UNPAID-${runId}`));
      assert.ok(openNumbers.includes(`INV-OVER-${runId}`));
      assert.equal(openNumbers.includes(`INV-PAID-${runId}`), false);
      assert.equal(openNumbers.includes(`INV-DRAFT-${runId}`), false);
      assert.equal(openNumbers.includes(`INV-CANCEL-${runId}`), false);

      // Money serialized as strings
      assert.equal(typeof res.body.summary.totalPaid, "string");
      assert.equal(typeof res.body.openInvoices[0].amount, "string");
    });

    it("does not treat CrmPayment sums as paidAmount (rule 2)", async () => {
      const email = unique("dash-pay");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property } = await createPropertyUnit();

      const invoice = await createInvoice({
        tenantId,
        propertyId: property.id,
        invoiceNumber: `INV-DRIFT-${runId}`,
        amount: 10000,
        paidAmount: 4000,
        status: "PARTIALLY_PAID",
      });

      // Payment row exists but paidAmount stays source of truth
      const payment = await prisma.crmPayment.create({
        data: {
          invoiceId: invoice.id,
          amount: 9000,
          method: "BANK_TRANSFER",
          status: "COMPLETED",
          paidAt: new Date("2027-01-10T00:00:00.000Z"),
        },
      });
      createdPaymentIds.push(payment.id);

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      // paidAmount 4000, not payment amount 9000
      assert.equal(res.body.summary.totalPaid, "4000.00");
      // outstanding = 10000 - 4000 = 6000, not 10000 - 9000
      assert.equal(res.body.summary.outstandingAmount, "6000.00");
    });
  });

  describe("pending requests (rule 5)", () => {
    it("includes only SUBMITTED, IN_REVIEW, IN_PROGRESS", async () => {
      const email = unique("dash-req");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      const mk = async (status: string, subject: string) => {
        const r = await prisma.crmTenantRequest.create({
          data: {
            tenantId: tenantId!,
            subject,
            description: "test",
            type: "OTHER",
            status: status as
              | "SUBMITTED"
              | "IN_REVIEW"
              | "IN_PROGRESS"
              | "COMPLETED"
              | "REJECTED",
          },
        });
        createdRequestIds.push(r.id);
        return r;
      };

      await mk("SUBMITTED", "Leak kitchen");
      await mk("IN_REVIEW", "AC broken");
      await mk("IN_PROGRESS", "Paint walls");
      await mk("COMPLETED", "Done thing");
      await mk("REJECTED", "Rejected thing");

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.summary.pendingRequestCount, 3);
      assert.equal(res.body.pendingRequests.length, 3);
      const subjects = res.body.pendingRequests.map(
        (r: { subject: string }) => r.subject
      );
      assert.ok(subjects.includes("Leak kitchen"));
      assert.ok(subjects.includes("AC broken"));
      assert.ok(subjects.includes("Paint walls"));
      assert.equal(subjects.includes("Done thing"), false);
      assert.equal(subjects.includes("Rejected thing"), false);
    });
  });

  describe("document & notification counts", () => {
    it("counts documents and unread notifications for the tenant only", async () => {
      const email = unique("dash-doc");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      const doc = await prisma.crmDocument.create({
        data: {
          tenantId: tenantId!,
          name: "nid.pdf",
          fileUrl: "https://example.com/nid.pdf",
          mimeType: "application/pdf",
          fileSize: 1024,
        },
      });
      createdDocumentIds.push(doc.id);

      const unread = await prisma.crmTenantNotification.create({
        data: {
          tenantId: tenantId!,
          title: "Rent due",
          message: "Please pay",
          isRead: false,
        },
      });
      createdNotificationIds.push(unread.id);

      const read = await prisma.crmTenantNotification.create({
        data: {
          tenantId: tenantId!,
          title: "Seen",
          message: "Already read",
          isRead: true,
        },
      });
      createdNotificationIds.push(read.id);

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.summary.documentCount, 1);
      assert.equal(res.body.summary.unreadNotificationCount, 1);
    });
  });

  describe("cross-tenant isolation", () => {
    it("never returns another tenant's lease, invoices, or requests", async () => {
      const a = await createUserWithTenant({
        email: unique("dash-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("dash-iso-b"),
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
        startDate: new Date("2026-01-01T00:00:00.000Z"),
        status: "ACTIVE",
      });
      const invB = await createInvoice({
        tenantId: b.tenantId!,
        propertyId: property.id,
        invoiceNumber: `INV-ISO-${runId}`,
        amount: 7777,
        paidAmount: 7777,
        status: "PAID",
      });
      const reqB = await prisma.crmTenantRequest.create({
        data: {
          tenantId: b.tenantId!,
          subject: "B secret request",
          description: "x",
          type: "OTHER",
          status: "SUBMITTED",
        },
      });
      createdRequestIds.push(reqB.id);

      const res = await request(app)
        .get("/api/tenant/dashboard")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.lease, null);
      assert.equal(res.body.summary.totalPaid, "0.00");
      assert.equal(res.body.summary.openInvoiceCount, 0);
      assert.equal(res.body.summary.pendingRequestCount, 0);
      assert.deepEqual(res.body.openInvoices, []);
      assert.deepEqual(res.body.pendingRequests, []);

      // Sanity: B still has data (cleanup will remove)
      assert.ok(leaseB.id);
      assert.ok(invB.id);
    });
  });
});
