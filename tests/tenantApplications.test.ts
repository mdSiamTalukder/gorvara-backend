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
const createdApplicationIds: string[] = [];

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
      status: "AVAILABLE",
    },
  });
  createdUnitIds.push(unit.id);

  return { property, unit };
}

async function createApplication(opts: {
  tenantId: string;
  propertyId?: string | null;
  unitId?: string | null;
  applicantName?: string;
  email?: string | null;
  mobile?: string;
  status?: string;
  moveInDate?: Date | null;
  submittedAt?: Date | null;
}) {
  const appRow = await prisma.crmRentalApplication.create({
    data: {
      tenantId: opts.tenantId,
      propertyId: opts.propertyId ?? null,
      unitId: opts.unitId ?? null,
      applicantName: opts.applicantName ?? "Applicant",
      email: opts.email ?? "applicant@test.local",
      mobile: opts.mobile ?? "01711111111",
      moveInDate: opts.moveInDate ?? new Date("2027-02-01T00:00:00.000Z"),
      status: (opts.status ?? "SUBMITTED") as
        | "DRAFT"
        | "SUBMITTED"
        | "UNDER_REVIEW"
        | "APPROVED"
        | "REJECTED",
      submittedAt:
        opts.submittedAt ?? new Date("2027-01-10T00:00:00.000Z"),
    },
  });
  createdApplicationIds.push(appRow.id);
  return appRow;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdApplicationIds.length > 0) {
    await prisma.crmRentalApplication.deleteMany({
      where: { id: { in: createdApplicationIds } },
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

describe("Tenant Applications API", () => {
  describe("GET /api/tenant/applications — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/applications");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("app-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/applications")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("app-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/applications")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("application list", () => {
    it("returns empty application list with total 0", async () => {
      const email = unique("app-empty");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/applications")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { applications: [], total: 0 });
    });

    it("returns own applications with correct fields and property/unit", async () => {
      const email = unique("app-own");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();

      await createApplication({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        applicantName: "Own Applicant",
        status: "APPROVED",
      });

      const res = await request(app)
        .get("/api/tenant/applications")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const application = res.body.applications[0];
      assert.ok(application.id);
      assert.equal(application.applicantName, "Own Applicant");
      assert.equal(typeof application.mobile, "string");
      assert.equal(application.status, "APPROVED");
      assert.ok(application.createdAt);
      assert.ok(application.updatedAt);
      assert.ok(application.submittedAt);
      assert.ok(application.moveInDate);
      assert.equal(application.propertyId, property.id);
      assert.equal(application.unitId, unit.id);
      assert.ok(application.property);
      assert.equal(application.property.id, property.id);
      assert.equal(application.property.name, `Prop-${runId}`);
      assert.ok(application.unit);
      assert.equal(application.unit.id, unit.id);
      assert.equal(application.unit.rent, "15000.00");
      assert.equal(application.unit.status, "AVAILABLE");
    });

    it("never returns another tenant's applications (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("app-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("app-iso-b"),
        phone: "02222222222",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const invB = await createApplication({
        tenantId: b.tenantId!,
        applicantName: "Tenant B",
      });

      const res = await request(app)
        .get("/api/tenant/applications")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.applications, []);
      assert.ok(
        !res.body.applications.some((x: { id: string }) => x.id === invB.id)
      );
    });

    it("ignores client-supplied tenantId query param", async () => {
      const a = await createUserWithTenant({
        email: unique("app-idor-a"),
        phone: "01333333333",
      });
      const b = await createUserWithTenant({
        email: unique("app-idor-b"),
        phone: "01444444444",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const invB = await createApplication({
        tenantId: b.tenantId!,
        applicantName: "IDOR Target",
      });

      const res = await request(app)
        .get(`/api/tenant/applications?tenantId=${b.tenantId}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.applications, []);
      assert.ok(
        !res.body.applications.some((x: { id: string }) => x.id === invB.id)
      );
    });

    it("serializes dates and status correctly", async () => {
      const email = unique("app-fmt");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      const moveIn = new Date("2027-04-01T00:00:00.000Z");
      const submitted = new Date("2027-03-15T12:00:00.000Z");
      await createApplication({
        tenantId,
        status: "UNDER_REVIEW",
        moveInDate: moveIn,
        submittedAt: submitted,
      });

      const res = await request(app)
        .get("/api/tenant/applications")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const application = res.body.applications[0];
      assert.equal(application.status, "UNDER_REVIEW");
      assert.equal(new Date(application.moveInDate).toISOString(), moveIn.toISOString());
      assert.equal(
        new Date(application.submittedAt).toISOString(),
        submitted.toISOString()
      );
      assert.equal(new Date(application.createdAt).toString() !== "Invalid Date", true);
      assert.equal(typeof application.status, "string");
    });

  describe("POST /api/tenant/applications", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).post("/api/tenant/applications").send({ applicantName: "A", mobile: "1" });
      assert.equal(res.status, 401);
    });

    it("returns 403 for non-TENANT role", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-post-staff"), role: "STAFF", linkTenant: false });
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({ applicantName: "A", mobile: "1" });
      assert.equal(res.status, 403);
    });

    it("rejects missing applicantName", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-post-noname") });
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({ mobile: "1" });
      assert.equal(res.status, 400);
    });

    it("rejects missing mobile", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-post-nomobile") });
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({ applicantName: "A" });
      assert.equal(res.status, 400);
    });

    it("creates application owned by authenticated tenant with DRAFT status", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-post-ok") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "Apply Applicant",
        mobile: "01700000000",
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.application.applicantName, "Apply Applicant");
      assert.equal(res.body.application.tenantId, tenantId);
      assert.equal(res.body.application.status, "DRAFT");
      createdApplicationIds.push(res.body.application.id);
    });

    it("rejects client-supplied tenantId and status", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-post-forbidden") });
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "A",
        mobile: "1",
        tenantId: "evil",
        status: "APPROVED",
      });
      assert.equal(res.status, 400);
    });

    it("rejects invalid relation ids", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-post-badrel") });
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "A",
        mobile: "1",
        propertyId: "does-not-exist",
      });
      assert.equal(res.status, 400);
    });

    it("rejects duplicate application for same property+unit (no listing)", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-post-dup") });
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();

      const first = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "Dup Applicant",
        mobile: "01700000000",
        propertyId: property.id,
        unitId: unit.id,
      });
      assert.equal(first.status, 201);

      const second = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "Dup Applicant Again",
        mobile: "01700000000",
        propertyId: property.id,
        unitId: unit.id,
      });
      assert.equal(second.status, 409);
      assert.equal(second.body.error, "Application already exists");
    });

    it("allows same property+unit for a different tenant", async () => {
      const a = await createUserWithTenant({ email: unique("app-dup-a"), phone: "03111111111" });
      const b = await createUserWithTenant({ email: unique("app-dup-b"), phone: "03222222222" });
      const cookieA = extractCookie(a.login);
      const cookieB = extractCookie(b.login);
      const { property, unit } = await createPropertyUnit();

      const first = await request(app).post("/api/tenant/applications").set("Cookie", cookieA).send({
        applicantName: "A",
        mobile: "01700000001",
        propertyId: property.id,
        unitId: unit.id,
      });
      assert.equal(first.status, 201);

      const second = await request(app).post("/api/tenant/applications").set("Cookie", cookieB).send({
        applicantName: "B",
        mobile: "01700000002",
        propertyId: property.id,
        unitId: unit.id,
      });
      assert.equal(second.status, 201);
    });

    it("allows same tenant to apply for a different unit", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-post-diffunit") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();
      const unit2 = await prisma.crmUnit.create({
        data: {
          propertyId: property.id,
          name: `U2-${runId}`,
          rent: 16000,
          status: "AVAILABLE",
        },
      });
      createdUnitIds.push(unit2.id);

      const first = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "A",
        mobile: "01700000003",
        propertyId: property.id,
        unitId: unit.id,
      });
      assert.equal(first.status, 201);

      const second = await request(app).post("/api/tenant/applications").set("Cookie", cookie).send({
        applicantName: "A",
        mobile: "01700000003",
        propertyId: property.id,
        unitId: unit2.id,
      });
      assert.equal(second.status, 201);
    });
  });

  describe("GET /api/tenant/applications/:id", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/applications/some-id");
      assert.equal(res.status, 401);
    });

    it("returns 403 for non-TENANT role", async () => {
      const { login } = await createUserWithTenant({
        email: unique("app-detail-ll"),
        role: "LANDLORD",
        linkTenant: false,
      });
      const cookie = extractCookie(login);
      const res = await request(app)
        .get("/api/tenant/applications/some-id")
        .set("Cookie", cookie);
      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const { login } = await createUserWithTenant({
        email: unique("app-detail-nolink"),
        linkTenant: false,
      });
      const cookie = extractCookie(login);
      const res = await request(app)
        .get("/api/tenant/applications/some-id")
        .set("Cookie", cookie);
      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("returns own application with property and unit", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-detail-own") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const { property, unit } = await createPropertyUnit();
      const appRow = await createApplication({
        tenantId,
        propertyId: property.id,
        unitId: unit.id,
        applicantName: "Detail Applicant",
        status: "UNDER_REVIEW",
      });

      const res = await request(app)
        .get(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      const application = res.body.application;
      assert.equal(application.id, appRow.id);
      assert.equal(application.applicantName, "Detail Applicant");
      assert.equal(application.status, "UNDER_REVIEW");
      assert.equal(application.propertyId, property.id);
      assert.equal(application.unitId, unit.id);
      assert.equal(application.property.id, property.id);
      assert.equal(application.unit.id, unit.id);
      assert.equal(application.unit.rent, "15000.00");
    });

    it("returns 404 for another tenant's application (IDOR)", async () => {
      const a = await createUserWithTenant({ email: unique("app-detail-isoa"), phone: "04111111111" });
      const b = await createUserWithTenant({ email: unique("app-detail-isob"), phone: "04222222222" });
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);
      const appB = await createApplication({ tenantId: b.tenantId!, applicantName: "B" });

      const res = await request(app)
        .get(`/api/tenant/applications/${appB.id}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Application not found");
    });

    it("returns 404 for a non-existent id", async () => {
      const { login } = await createUserWithTenant({ email: unique("app-detail-404") });
      const cookie = extractCookie(login);
      const res = await request(app)
        .get("/api/tenant/applications/does-not-exist")
        .set("Cookie", cookie);
      assert.equal(res.status, 404);
    });
  });

  describe("POST /api/tenant/applications/:id/submit", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).post("/api/tenant/applications/some-id/submit");
      assert.equal(res.status, 401);
    });

    it("returns 404 for another tenant's application", async () => {
      const a = await createUserWithTenant({ email: unique("app-submit-isoa"), phone: "05111111111" });
      const b = await createUserWithTenant({ email: unique("app-submit-isob"), phone: "05222222222" });
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);
      const appB = await createApplication({ tenantId: b.tenantId!, status: "DRAFT", submittedAt: null });

      const res = await request(app)
        .post(`/api/tenant/applications/${appB.id}/submit`)
        .set("Cookie", cookieA);
      assert.equal(res.status, 404);
    });

    it("submits a DRAFT application and sets submittedAt", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-submit-ok") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({
        tenantId,
        status: "DRAFT",
        submittedAt: null,
      });

      const res = await request(app)
        .post(`/api/tenant/applications/${appRow.id}/submit`)
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.application.status, "SUBMITTED");
      assert.ok(res.body.application.submittedAt, "submittedAt must be set");

      const row = await prisma.crmRentalApplication.findUnique({ where: { id: appRow.id } });
      assert.equal(String(row?.status), "SUBMITTED");
      assert.ok(row?.submittedAt);
    });

    it("preserves an existing submittedAt", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-submit-preserve") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const fixed = new Date("2027-02-02T00:00:00.000Z");
      const appRow = await createApplication({
        tenantId,
        status: "DRAFT",
        submittedAt: fixed,
      });

      const res = await request(app)
        .post(`/api/tenant/applications/${appRow.id}/submit`)
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(
        new Date(res.body.application.submittedAt).toISOString(),
        fixed.toISOString()
      );
    });

    it("returns 409 when already SUBMITTED", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-submit-again") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "SUBMITTED" });

      const res = await request(app)
        .post(`/api/tenant/applications/${appRow.id}/submit`)
        .set("Cookie", cookie);
      assert.equal(res.status, 409);
      assert.equal(res.body.error, "Invalid status transition");
    });

    it("returns 409 when APPROVED", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-submit-appr") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "APPROVED" });

      const res = await request(app)
        .post(`/api/tenant/applications/${appRow.id}/submit`)
        .set("Cookie", cookie);
      assert.equal(res.status, 409);
    });
  });

  describe("PATCH /api/tenant/applications/:id", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).patch("/api/tenant/applications/some-id").send({ applicantName: "X" });
      assert.equal(res.status, 401);
    });

    it("returns 404 for another tenant's application", async () => {
      const a = await createUserWithTenant({ email: unique("app-patch-isoa"), phone: "06111111111" });
      const b = await createUserWithTenant({ email: unique("app-patch-isob"), phone: "06222222222" });
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);
      const appB = await createApplication({ tenantId: b.tenantId!, status: "DRAFT", submittedAt: null });

      const res = await request(app)
        .patch(`/api/tenant/applications/${appB.id}`)
        .set("Cookie", cookieA)
        .send({ applicantName: "Hacked" });
      assert.equal(res.status, 404);
    });

    it("edits editable fields while DRAFT", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-patch-ok") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({
        tenantId,
        applicantName: "Before Name",
        status: "DRAFT",
        submittedAt: null,
      });

      const res = await request(app)
        .patch(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie)
        .send({ applicantName: "After Name", occupation: "Engineer" });

      assert.equal(res.status, 200);
      assert.equal(res.body.application.applicantName, "After Name");
      assert.equal(res.body.application.occupation, "Engineer");
      assert.equal(res.body.application.status, "DRAFT");
      assert.equal(res.body.application.tenantId, tenantId);
    });

    it("returns 409 when application is not DRAFT", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-patch-submitted") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "SUBMITTED" });

      const res = await request(app)
        .patch(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie)
        .send({ applicantName: "Nope" });

      assert.equal(res.status, 409);
      assert.equal(res.body.error, "Application cannot be edited");
    });

    it("rejects forbidden fields", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-patch-forbidden") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "DRAFT", submittedAt: null });

      const res = await request(app)
        .patch(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie)
        .send({ status: "APPROVED" });

      assert.equal(res.status, 400);
      assert.ok(res.body.details.some((d: string) => d.includes("status")));
    });

    it("rejects an empty body", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-patch-empty") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "DRAFT", submittedAt: null });

      const res = await request(app)
        .patch(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie)
        .send({});

      assert.equal(res.status, 400);
    });

    it("rejects an invalid relation id", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-patch-badrel") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "DRAFT", submittedAt: null });

      const res = await request(app)
        .patch(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie)
        .send({ propertyId: "does-not-exist" });

      assert.equal(res.status, 400);
      assert.ok(res.body.details.some((d: string) => d.includes("propertyId")));
    });
  });

  describe("DELETE /api/tenant/applications/:id", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).delete("/api/tenant/applications/some-id");
      assert.equal(res.status, 401);
    });

    it("returns 404 for another tenant's application", async () => {
      const a = await createUserWithTenant({ email: unique("app-del-isoa"), phone: "07111111111" });
      const b = await createUserWithTenant({ email: unique("app-del-isob"), phone: "07222222222" });
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);
      const appB = await createApplication({ tenantId: b.tenantId!, status: "DRAFT", submittedAt: null });

      const res = await request(app)
        .delete(`/api/tenant/applications/${appB.id}`)
        .set("Cookie", cookieA);
      assert.equal(res.status, 404);

      const row = await prisma.crmRentalApplication.findUnique({ where: { id: appB.id } });
      assert.ok(row, "application must still exist");
    });

    it("deletes a DRAFT application", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-del-draft") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({
        tenantId,
        status: "DRAFT",
        submittedAt: null,
      });

      const res = await request(app)
        .delete(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);

      const row = await prisma.crmRentalApplication.findUnique({ where: { id: appRow.id } });
      assert.equal(row, null);

      const get = await request(app)
        .get(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie);
      assert.equal(get.status, 404);
    });

    it("deletes a SUBMITTED application", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-del-sub") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "SUBMITTED" });

      const res = await request(app)
        .delete(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie);
      assert.equal(res.status, 200);

      const row = await prisma.crmRentalApplication.findUnique({ where: { id: appRow.id } });
      assert.equal(row, null);
    });

    it("returns 409 when APPROVED", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-del-appr") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "APPROVED" });

      const res = await request(app)
        .delete(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie);
      assert.equal(res.status, 409);
      assert.equal(res.body.error, "Application cannot be deleted");

      const row = await prisma.crmRentalApplication.findUnique({ where: { id: appRow.id } });
      assert.ok(row, "approved application must not be deleted");
    });

    it("returns 409 when REJECTED", async () => {
      const { tenantId, login } = await createUserWithTenant({ email: unique("app-del-rej") });
      assert.ok(tenantId);
      const cookie = extractCookie(login);
      const appRow = await createApplication({ tenantId, status: "REJECTED" });

      const res = await request(app)
        .delete(`/api/tenant/applications/${appRow.id}`)
        .set("Cookie", cookie);
      assert.equal(res.status, 409);

      const row = await prisma.crmRentalApplication.findUnique({ where: { id: appRow.id } });
      assert.ok(row);
    });
  });
  });
});
