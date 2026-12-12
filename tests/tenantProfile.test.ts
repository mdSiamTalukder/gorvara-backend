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
const unique = (label: string) => `${label}-${runId}@test.local`;

const createdEmails: string[] = [];
const createdTenantIds: string[] = [];

async function createUserWithTenant(opts: {
  email: string;
  name?: string;
  role?: string;
  linkTenant?: boolean;
  phone?: string;
  address?: string | null;
  nid?: string | null;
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
        address: opts.address === undefined ? "123 Test St" : opts.address,
        nid: opts.nid ?? null,
        passport: null,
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

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  return session.split(";")[0]!;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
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

describe("Tenant Profile API", () => {
  describe("GET /api/tenant/profile", () => {
    it("returns safe user and tenant fields for authenticated TENANT", async () => {
      const email = unique("get-ok");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/profile")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.ok(res.body.user);
      assert.ok(res.body.tenant);
      assert.equal(res.body.user.email, email);
      assert.equal(res.body.user.role, "TENANT");
      assert.equal("passwordHash" in res.body.user, false);
      assert.equal("password" in res.body.user, false);
      assert.equal("nid" in res.body.tenant, false);
      assert.equal("passport" in res.body.tenant, false);
      assert.ok(res.body.tenant.id);
      assert.equal(res.body.tenant.userId, res.body.user.id);
      assert.equal(res.body.tenant.phone, "01700000000");
    });

    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/profile");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("get-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/profile")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant profile", async () => {
      const email = unique("get-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/profile")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("never exposes another tenant's data (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("iso-b"),
        phone: "02222222222",
      });
      const cookieA = extractCookie(a.login);

      const res = await request(app)
        .get("/api/tenant/profile")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.tenant.phone, "01111111111");
      assert.notEqual(res.body.tenant.id, b.tenantId);
      assert.equal(res.body.user.id, a.user.id);
    });
  });

  describe("PATCH /api/tenant/profile", () => {
    it("updates allowed fields name, email, phone, address", async () => {
      const email = unique("patch-ok");
      const { login, user, tenantId } = await createUserWithTenant({
        email,
        name: "Before Name",
      });
      const cookie = extractCookie(login);

      const newEmail = unique("patch-ok-new");
      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({
          name: "After Name",
          email: newEmail,
          phone: "01999999999",
          address: "456 New Ave",
        });

      assert.equal(res.status, 200);
      assert.equal(res.body.user.name, "After Name");
      assert.equal(res.body.user.email, newEmail);
      assert.equal(res.body.tenant.name, "After Name");
      assert.equal(res.body.tenant.phone, "01999999999");
      assert.equal(res.body.tenant.address, "456 New Ave");

      // Email policy: User.email updated; CrmTenant.email not written
      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      const dbTenant = await prisma.crmTenant.findUnique({
        where: { id: tenantId! },
      });
      assert.equal(dbUser!.email, newEmail);
      assert.equal(dbTenant!.email, null);

      // Update tracking email for cleanup (old email may still exist if renamed)
      createdEmails.push(newEmail);
    });

    it("updates phone only without touching User.email", async () => {
      const email = unique("patch-phone");
      const { login, user, tenantId } = await createUserWithTenant({
        email,
        phone: "01333333333",
      });
      const cookie = extractCookie(login);

      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ phone: "01444444444" });

      assert.equal(res.status, 200);
      assert.equal(res.body.tenant.phone, "01444444444");
      assert.equal(res.body.user.email, email);

      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      const dbTenant = await prisma.crmTenant.findUnique({
        where: { id: tenantId! },
      });
      assert.equal(dbUser!.email, email);
      assert.equal(dbTenant!.phone, "01444444444");
      assert.equal(dbTenant!.email, null);
    });

    it("rejects forbidden fields (userId, role, status, passwordHash, nid, etc.)", async () => {
      const email = unique("patch-forbidden");
      const { login } = await createUserWithTenant({ email });
      const cookie = extractCookie(login);

      const forbiddenBodies: Array<Record<string, unknown>> = [
        { userId: "cmxother" },
        { tenantId: "cmxother" },
        { role: "ADMIN" },
        { status: "INACTIVE" },
        { passwordHash: "x" },
        { nid: "123456789012" },
        { passport: "AB1234567" },
        { unitId: "cmxunit" },
        { isActive: false },
        { name: "OK", role: "ADMIN" },
      ];

      for (const body of forbiddenBodies) {
        const res = await request(app)
          .patch("/api/tenant/profile")
          .set("Cookie", cookie)
          .send(body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.equal(res.body.error, "Validation failed");
        assert.ok(Array.isArray(res.body.details));
        assert.ok(
          res.body.details.some((d: string) => d.includes("forbidden")),
          `expected forbidden error for ${JSON.stringify(body)}`
        );
      }
    });

    it("rejects empty body and invalid values with 400", async () => {
      const email = unique("patch-invalid");
      const { login } = await createUserWithTenant({ email });
      const cookie = extractCookie(login);

      const empty = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({});
      assert.equal(empty.status, 400);

      const badEmail = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ email: "not-an-email" });
      assert.equal(badEmail.status, 400);
      assert.ok(badEmail.body.details.some((d: string) => d.includes("email")));

      const shortName = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ name: "A" });
      assert.equal(shortName.status, 400);

      const badPhone = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ phone: "12" });
      assert.equal(badPhone.status, 400);
    });

    it("returns 401 when unauthenticated", async () => {
      const res = await request(app)
        .patch("/api/tenant/profile")
        .send({ phone: "01700000001" });
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("patch-staff");
      const { login } = await createUserWithTenant({ email, role: "STAFF" });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ phone: "01700000002" });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("patch-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      const cookie = extractCookie(login);

      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ phone: "01700000003" });

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });

    it("ignores client-supplied tenantId for authz (IDOR / cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("idor-a"),
        phone: "01555555555",
      });
      const b = await createUserWithTenant({
        email: unique("idor-b"),
        phone: "01666666666",
      });
      const cookieA = extractCookie(a.login);

      // Attempt to pass B's tenantId — must be rejected as forbidden field
      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookieA)
        .send({ tenantId: b.tenantId, phone: "01000000000" });

      assert.equal(res.status, 400);

      // Without tenantId, A can only update own profile
      const res2 = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookieA)
        .send({ phone: "01555555556" });

      assert.equal(res2.status, 200);
      assert.equal(res2.body.tenant.id, a.tenantId);
      assert.equal(res2.body.tenant.phone, "01555555556");

      const bTenant = await prisma.crmTenant.findUnique({
        where: { id: b.tenantId! },
      });
      assert.equal(bTenant!.phone, "01666666666", "B must be untouched");
    });

    it("returns 409 when email is already taken by another user", async () => {
      const existing = await createUserWithTenant({
        email: unique("taken-owner"),
      });
      const { login } = await createUserWithTenant({
        email: unique("taken-attempter"),
      });
      const cookie = extractCookie(login);

      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ email: existing.user.email });

      assert.equal(res.status, 409);
      assert.equal(res.body.error, "Unable to update profile");
    });

    it("does not change role, isActive, or passwordHash", async () => {
      const email = unique("patch-immutable");
      const { login, user } = await createUserWithTenant({ email });
      const cookie = extractCookie(login);

      const res = await request(app)
        .patch("/api/tenant/profile")
        .set("Cookie", cookie)
        .send({ name: "Renamed Tenant" });

      assert.equal(res.status, 200);

      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      assert.equal(dbUser!.role, "TENANT");
      assert.equal(dbUser!.isActive, true);
      assert.ok(dbUser!.passwordHash.startsWith("$2"));
    });
  });
});
