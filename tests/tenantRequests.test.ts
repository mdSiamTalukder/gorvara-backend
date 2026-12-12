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
const createdRequestIds: string[] = [];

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

async function createRequestRow(opts: {
  tenantId: string;
  subject?: string;
  description?: string;
  type?: string;
  status?: string;
}) {
  const row = await prisma.crmTenantRequest.create({
    data: {
      tenantId: opts.tenantId,
      subject: opts.subject ?? "Existing request",
      description: opts.description ?? "Seeded for isolation test",
      type: (opts.type ?? "OTHER") as
        | "MAINTENANCE"
        | "REPAIR"
        | "PLUMBING"
        | "ELECTRICAL"
        | "OTHER",
      status: (opts.status ?? "SUBMITTED") as
        | "SUBMITTED"
        | "IN_REVIEW"
        | "IN_PROGRESS"
        | "COMPLETED"
        | "REJECTED",
    },
  });
  createdRequestIds.push(row.id);
  return row;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdRequestIds.length > 0) {
    await prisma.crmTenantRequest.deleteMany({
      where: { id: { in: createdRequestIds } },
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

describe("Tenant Requests API", () => {
  describe("GET /api/tenant/requests — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/requests");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("req-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/requests")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("req-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/requests")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("GET request list", () => {
    it("returns empty request list with total 0", async () => {
      const email = unique("req-empty");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/requests")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { requests: [], total: 0 });
    });

    it("returns own requests with correct fields", async () => {
      const email = unique("req-own");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      await createRequestRow({
        tenantId,
        subject: "Leaking tap",
        description: "Kitchen tap is leaking constantly",
        type: "PLUMBING",
        status: "IN_PROGRESS",
      });

      const res = await request(app)
        .get("/api/tenant/requests")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const r = res.body.requests[0];
      assert.ok(r.id);
      assert.equal(r.subject, "Leaking tap");
      assert.equal(r.description, "Kitchen tap is leaking constantly");
      assert.equal(r.type, "PLUMBING");
      assert.equal(r.status, "IN_PROGRESS");
      assert.ok(r.createdAt);
      assert.ok(r.updatedAt);
      assert.equal(typeof r.status, "string");
      assert.equal(typeof r.type, "string");
    });

    it("never returns another tenant's requests (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("req-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("req-iso-b"),
        phone: "02222222222",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const reqB = await createRequestRow({
        tenantId: b.tenantId!,
        subject: "Tenant B only",
      });

      const res = await request(app)
        .get("/api/tenant/requests")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.requests, []);
      assert.ok(
        !res.body.requests.some((x: { id: string }) => x.id === reqB.id)
      );
    });

    it("ignores client-supplied tenantId query param", async () => {
      const a = await createUserWithTenant({
        email: unique("req-idor-a"),
        phone: "01333333333",
      });
      const b = await createUserWithTenant({
        email: unique("req-idor-b"),
        phone: "01444444444",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const reqB = await createRequestRow({
        tenantId: b.tenantId!,
        subject: "IDOR request",
      });

      const res = await request(app)
        .get(`/api/tenant/requests?tenantId=${b.tenantId}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.requests, []);
      assert.ok(
        !res.body.requests.some((x: { id: string }) => x.id === reqB.id)
      );
    });
  });

  describe("POST /api/tenant/requests", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app)
        .post("/api/tenant/requests")
        .send({ subject: "Test", description: "Test description" });
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("req-post-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({ subject: "Hello", description: "World request" });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("req-post-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({ subject: "Hello", description: "World request" });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("validates required fields and rejects invalid input", async () => {
      const email = unique("req-post-validate");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const missing = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({});
      assert.equal(missing.status, 400);
      assert.equal(missing.body.error, "Validation failed");
      assert.ok(Array.isArray(missing.body.details));
      assert.ok(missing.body.details.some((e: string) => e.includes("subject")));
      assert.ok(
        missing.body.details.some((e: string) => e.includes("description"))
      );

      const badType = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({
          subject: "Ok subject",
          description: "Ok description",
          type: "NOT_A_TYPE",
        });
      assert.equal(badType.status, 400);
      assert.ok(
        badType.body.details.some((e: string) => e.includes("type"))
      );

      const forbidden = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({
          subject: "Ok subject",
          description: "Ok description",
          tenantId: "evil-tenant",
        });
      assert.equal(forbidden.status, 400);
      assert.ok(
        forbidden.body.details.some((e: string) => e.includes("tenantId"))
      );
    });

    it("creates a request owned by the authenticated tenant with default status", async () => {
      const email = unique("req-post-ok");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({
          subject: "Broken window",
          description: "Living room window cracked after storm",
          type: "REPAIR",
        });

      assert.equal(res.status, 201);
      assert.ok(res.body.request);
      const r = res.body.request;
      assert.ok(r.id);
      assert.equal(r.subject, "Broken window");
      assert.equal(
        r.description,
        "Living room window cracked after storm"
      );
      assert.equal(r.type, "REPAIR");
      // Schema default + existing workflow
      assert.equal(r.status, "SUBMITTED");
      assert.ok(r.createdAt);
      assert.ok(r.updatedAt);

      // Ownership verification: row belongs to authenticated tenant
      const row = await prisma.crmTenantRequest.findUnique({
        where: { id: r.id },
      });
      assert.ok(row);
      assert.equal(row!.tenantId, tenantId);
      assert.equal(row!.status, "SUBMITTED");
      createdRequestIds.push(r.id);

      // Visible only in own GET list
      const list = await request(app)
        .get("/api/tenant/requests")
        .set("Cookie", cookie);
      assert.equal(list.status, 200);
      assert.ok(
        list.body.requests.some((x: { id: string }) => x.id === r.id)
      );
    });

    it("ignores client-supplied tenantId and status on create", async () => {
      const a = await createUserWithTenant({
        email: unique("req-post-idor-a"),
        phone: "01555555555",
      });
      const b = await createUserWithTenant({
        email: unique("req-post-idor-b"),
        phone: "01666666666",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const res = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookieA)
        .send({
          subject: "Force status attempt",
          description: "Trying to set status and tenantId",
          type: "OTHER",
          tenantId: b.tenantId,
          status: "COMPLETED",
        });

      // tenantId / status are forbidden keys → 400
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "Validation failed");

      // If only status were ignored via allowlist it would be 201; ensure no write to B
      const countB = await prisma.crmTenantRequest.count({
        where: { tenantId: b.tenantId },
      });
      assert.equal(countB, 0);

      // Allowed create without forbidden keys still works and ignores any smuggled status via nested path
      const res2 = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookieA)
        .send({
          subject: "Legit request",
          description: "Created for tenant A only",
        });
      assert.equal(res2.status, 201);
      assert.equal(res2.body.request.status, "SUBMITTED");
      const row = await prisma.crmTenantRequest.findUnique({
        where: { id: res2.body.request.id },
      });
      assert.equal(row!.tenantId, a.tenantId);
      createdRequestIds.push(res2.body.request.id);
    });

    it("defaults type to OTHER when omitted", async () => {
      const email = unique("req-post-type");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .post("/api/tenant/requests")
        .set("Cookie", cookie)
        .send({
          subject: "General inquiry",
          description: "No specific category for this one",
        });

      assert.equal(res.status, 201);
      assert.equal(res.body.request.type, "OTHER");
      assert.equal(res.body.request.status, "SUBMITTED");
      createdRequestIds.push(res.body.request.id);
    });
  });
});
