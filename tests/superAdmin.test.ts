import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomBytes } from "node:crypto";

// Must be set before app modules load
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
const createdApplicationIds: string[] = [];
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
  if (createdApplicationIds.length > 0) {
    await prisma.crmRentalApplication.deleteMany({
      where: { id: { in: createdApplicationIds } },
    });
  }
  if (createdUnitIds.length > 0) {
    await prisma.crmUnit.deleteMany({ where: { id: { in: createdUnitIds } } });
  }
  if (createdPropertyIds.length > 0) {
    await prisma.crmProperty.deleteMany({
      where: { id: { in: createdPropertyIds } },
    });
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
      await prisma.crmStaff.deleteMany({ where: { userId: { in: userIds } } });
    }
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
  }
  await prisma.$disconnect();
});

describe("Super Admin API", () => {
  let adminCookie: string;
  let adminEmail: string;
  let landlordCookie: string;
  let tenantCookie: string;

  before(async () => {
    adminEmail = unique("superadmin");
    adminCookie = await seedAdmin(adminEmail, "Password123!");
    const landlord = await seedLandlord(unique("landlord"), "Password123!");
    landlordCookie = landlord.cookie;
    const tenant = await seedTenant(unique("tenant"), "Password123!");
    tenantCookie = tenant.cookie;
  });

  describe("Authentication & Authorization", () => {
    it("GET /api/super-admin/roles — unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/roles");
      assert.equal(res.status, 401);
    });

    it("GET /api/super-admin/roles — LANDLORD → 403", async () => {
      const res = await request(app).get("/api/super-admin/roles").set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/roles — TENANT → 403", async () => {
      const res = await request(app).get("/api/super-admin/roles").set("Cookie", tenantCookie);
      assert.equal(res.status, 403);
    });

    it("GET /api/super-admin/users — unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/users");
      assert.equal(res.status, 401);
    });

    it("PATCH /api/super-admin/users/:id — unauthenticated → 401", async () => {
      const res = await request(app).patch("/api/super-admin/users/any-id").send({ name: "X" });
      assert.equal(res.status, 401);
    });
  });

  describe("GET /api/super-admin/roles", () => {
    it("returns all roles with counts (200)", async () => {
      const res = await request(app).get("/api/super-admin/roles").set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.roles));
      const roleMap = new Map(res.body.roles.map((r: any) => [r.role, r.count]));
      assert.ok(roleMap.has("ADMIN"));
      assert.ok(roleMap.has("LANDLORD"));
      assert.ok(roleMap.has("TENANT"));
      assert.ok(roleMap.has("STAFF"));
      assert.ok(roleMap.get("ADMIN")! >= 1);
      assert.ok(roleMap.get("LANDLORD")! >= 1);
      assert.ok(roleMap.get("TENANT")! >= 1);
    });
  });

  describe("GET /api/super-admin/users", () => {
    it("lists all users with pagination (200)", async () => {
      const res = await request(app).get("/api/super-admin/users").set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.users));
      assert.ok(res.body.total >= 1);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 20);
      assert.ok(res.body.users.some((u: any) => u.role === "ADMIN"));
      assert.ok(res.body.users.some((u: any) => u.role === "LANDLORD"));
      assert.ok(res.body.users.some((u: any) => u.role === "TENANT"));
    });

    it("filters by role (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/users?role=LANDLORD")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.users.every((u: any) => u.role === "LANDLORD"));
    });

    it("filters by isActive (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/users?isActive=true")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.users.every((u: any) => u.isActive === true));
    });

    it("searches by email/name (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/users?search=admin`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.users.length > 0);
      assert.ok(res.body.users.some((u: any) => u.email.includes("admin")));
    });

    it("pagination page 2 with limit 1 (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/users?page=2&limit=1")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.page, 2);
      assert.equal(res.body.limit, 1);
      assert.ok(res.body.users.length <= 1);
    });
  });

  describe("GET /api/super-admin/users/:id", () => {
    it("returns user detail with linked profile (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "LANDLORD" }, take: 1 });
      assert.ok(allUsers.length > 0, "need at least one landlord user");
      const landlordUser = allUsers[0];

      const res = await request(app)
        .get(`/api/super-admin/users/${landlordUser.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.id, landlordUser.id);
      assert.equal(res.body.user.role, "LANDLORD");
    });

    it("non-existent user → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/users/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });
  });

  describe("PATCH /api/super-admin/users/:id", () => {
    it("updates name and isActive (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT" }, take: 1 });
      assert.ok(allUsers.length > 0, "need at least one tenant user");
      const tenantUser = allUsers[0];

      const res = await request(app)
        .patch(`/api/super-admin/users/${tenantUser.id}`)
        .set("Cookie", adminCookie)
        .send({ name: "Updated Tenant Name", isActive: false });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.name, "Updated Tenant Name");
      assert.equal(res.body.user.isActive, false);
    });

    it("updates email (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT", isActive: false }, take: 1 });
      assert.ok(allUsers.length > 0, "need the inactive tenant user");
      const tenantUser = allUsers[0];
      const newEmail = unique("updatedemail");

      const res = await request(app)
        .patch(`/api/super-admin/users/${tenantUser.id}`)
        .set("Cookie", adminCookie)
        .send({ email: newEmail });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.email, newEmail);
    });

    it("duplicate email → 409", async () => {
      const users = await prisma.user.findMany({ take: 2 });
      assert.ok(users.length >= 2, "need at least two users");
      const targetUser = users[0];
      const otherEmail = users[1].email;

      const res = await request(app)
        .patch(`/api/super-admin/users/${targetUser.id}`)
        .set("Cookie", adminCookie)
        .send({ email: otherEmail });
      assert.equal(res.status, 409);
    });

    it("non-existent user → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/users/nonexistent-id")
        .set("Cookie", adminCookie)
        .send({ name: "X" });
      assert.equal(res.status, 404);
    });

    it("cannot deactivate last active ADMIN → 409", async () => {
      const allAdmins = await prisma.user.findMany({
        where: { role: "ADMIN", isActive: true },
      });
      assert.ok(allAdmins.length >= 1, "expected at least one active admin");

      // Deactivate every admin except the cookie user
      const deactivatedIds: string[] = [];
      for (const a of allAdmins) {
        if (a.email !== adminEmail) {
          await prisma.user.update({ where: { id: a.id }, data: { isActive: false } });
          deactivatedIds.push(a.id);
        }
      }

      const remaining = await prisma.user.count({
        where: { role: "ADMIN", isActive: true },
      });
      assert.equal(remaining, 1, "expected exactly one active admin (the cookie user)");

      const cookieUser = await prisma.user.findUnique({ where: { email: adminEmail } });
      assert.ok(cookieUser, "cookie user must exist");

      const res = await request(app)
        .patch(`/api/super-admin/users/${cookieUser.id}`)
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 409);
      assert.match(res.body.error, /last active ADMIN/i);

      // Reactivate all deactivated admins
      for (const id of deactivatedIds) {
        await prisma.user.update({ where: { id }, data: { isActive: true } });
      }
    });
  });

  describe("GET /api/super-admin/landlords", () => {
    it("lists all landlords (200)", async () => {
      const res = await request(app).get("/api/super-admin/landlords").set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.landlords));
      assert.ok(res.body.landlords.length >= 1);
      assert.ok(res.body.landlords.some((l: any) => l.user?.role === "LANDLORD"));
    });

    it("pagination and total (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/landlords?page=1&limit=5")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 5);
      assert.ok(typeof res.body.total === "number");
      assert.ok(typeof res.body.totalPages === "number");
    });

    it("search by name (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/landlords?search=landlord")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.landlords.length > 0);
    });
  });

  describe("GET /api/super-admin/landlords/:id", () => {
    it("returns landlord detail with user and properties (200)", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0, "need at least one landlord");
      const landlord = landlords[0];

      const res = await request(app)
        .get(`/api/super-admin/landlords/${landlord.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.landlord.id, landlord.id);
      assert.equal(res.body.landlord.name, landlord.name);
      assert.ok(res.body.landlord.user);
      assert.ok(Array.isArray(res.body.landlord.properties));
    });

    it("non-existent landlord → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/landlords/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });
  });

  describe("PATCH /api/super-admin/landlords/:id", () => {
    it("updates landlord name, email, phone, address (200)", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0, "need at least one landlord");
      const landlord = landlords[0];
      const newEmail = unique("updatedlandlord");

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${landlord.id}`)
        .set("Cookie", adminCookie)
        .send({ name: "Updated Landlord Name", email: newEmail, phone: "01711111111", address: "123 Updated St" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.landlord.name, "Updated Landlord Name");
      assert.equal(res.body.landlord.email, newEmail);
      assert.equal(res.body.landlord.phone, "01711111111");
      assert.equal(res.body.landlord.address, "123 Updated St");
      track(newEmail);
    });

    it("rejects invalid email → 400", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${landlords[0].id}`)
        .set("Cookie", adminCookie)
        .send({ email: "not-an-email" });
      assert.equal(res.status, 400);
    });

    it("rejects duplicate email → 409", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0);
      const targetLandlord = landlords[0];

      const otherUsers = await prisma.user.findMany({ take: 2 });
      assert.ok(otherUsers.length >= 2, "need at least two users");
      const otherEmail = otherUsers[1].email;

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${targetLandlord.id}`)
        .set("Cookie", adminCookie)
        .send({ email: otherEmail });
      assert.equal(res.status, 409);
    });

    it("rejects missing fields (empty body) → 400", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${landlords[0].id}`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("non-existent landlord → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/landlords/nonexistent-id")
        .set("Cookie", adminCookie)
        .send({ name: "Nonexistent Landlord" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .patch("/api/super-admin/landlords/some-id")
        .send({ name: "X" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .patch("/api/super-admin/landlords/some-id")
        .set("Cookie", landlordCookie)
        .send({ name: "X" });
      assert.equal(res.status, 403);
    });
  });

  describe("PATCH /api/super-admin/landlords/:id/status", () => {
    it("deactivates landlord's linked user (200)", async () => {
      const landlords = await prisma.crmLandlord.findMany({
        where: { user: { isActive: true } },
        include: { user: true },
        take: 1,
      });
      assert.ok(landlords.length > 0, "need at least one landlord with active linked user");
      const landlord = landlords[0];

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${landlord.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.isActive, false);

      // Reactivate for cleanup
      await prisma.user.update({ where: { id: landlord.user.id }, data: { isActive: true } });
    });

    it("activates landlord's linked user (200)", async () => {
      const landlords = await prisma.crmLandlord.findMany({
        where: { user: { isActive: false } },
        include: { user: true },
        take: 1,
      });
      if (landlords.length === 0) {
        // Create an inactive user + landlord for this test
        const email = unique("inactivelandlord");
        const passwordHash = await hashPassword("Password123!");
        await prisma.user.create({
          data: { email, name: "Inactive Landlord", passwordHash, role: "LANDLORD", isActive: false },
        });
        track(email);
        const user = await prisma.user.findUnique({ where: { email } });
        assert.ok(user);
        await prisma.crmLandlord.create({ data: { userId: user.id, name: "Inactive Landlord", email } });
      }

      const allLandlords = await prisma.crmLandlord.findMany({
        where: { user: { isActive: false } },
        include: { user: true },
        take: 1,
      });
      assert.ok(allLandlords.length > 0, "need at least one landlord with inactive linked user");
      const landlord = allLandlords[0];

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${landlord.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: true });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.isActive, true);
    });

    it("rejects missing isActive → 400", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/landlords/${landlords[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("non-existent landlord → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/landlords/nonexistent-id/status")
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .patch("/api/super-admin/landlords/some-id/status")
        .send({ isActive: false });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .patch("/api/super-admin/landlords/some-id/status")
        .set("Cookie", landlordCookie)
        .send({ isActive: false });
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/tenants", () => {
    it("lists all tenants (200)", async () => {
      const res = await request(app).get("/api/super-admin/tenants").set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.tenants));
      assert.ok(res.body.tenants.length >= 1);
      assert.ok(res.body.tenants.some((t: any) => t.user?.role === "TENANT"));
    });

    it("filters by status (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/tenants?status=ACTIVE")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.tenants.every((t: any) => t.status === "ACTIVE"));
    });

    it("pagination and total (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/tenants?page=1&limit=10")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 10);
      assert.ok(typeof res.body.total === "number");
    });
  });

  describe("GET /api/super-admin/tenants/:id", () => {
    it("returns tenant detail with user and unit (200)", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0, "need at least one tenant");
      const tenant = tenants[0];

      const res = await request(app)
        .get(`/api/super-admin/tenants/${tenant.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenant.id, tenant.id);
      assert.equal(res.body.tenant.name, tenant.name);
      assert.ok(res.body.tenant.user);
    });

    it("non-existent tenant → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/tenants/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });
  });

  describe("PATCH /api/super-admin/tenants/:id", () => {
    it("updates tenant name, email, phone, address (200)", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0, "need at least one tenant");
      const tenant = tenants[0];
      const newEmail = unique("updatedtenant");

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenant.id}`)
        .set("Cookie", adminCookie)
        .send({ name: "Updated Tenant Name", email: newEmail, phone: "01711111111", address: "456 Updated Ave" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenant.name, "Updated Tenant Name");
      assert.equal(res.body.tenant.email, newEmail);
      assert.equal(res.body.tenant.phone, "01711111111");
      assert.equal(res.body.tenant.address, "456 Updated Ave");
      track(newEmail);
    });

    it("rejects empty body → 400", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenants[0].id}`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("rejects invalid email → 400", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenants[0].id}`)
        .set("Cookie", adminCookie)
        .send({ email: "not-an-email" });
      assert.equal(res.status, 400);
    });

    it("rejects duplicate email → 409", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);
      const targetTenant = tenants[0];

      const otherUsers = await prisma.user.findMany({ take: 2 });
      assert.ok(otherUsers.length >= 2, "need at least two users");
      const otherEmail = otherUsers[1].email;

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${targetTenant.id}`)
        .set("Cookie", adminCookie)
        .send({ email: otherEmail });
      assert.equal(res.status, 409);
    });

    it("non-existent tenant → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/tenants/nonexistent-id")
        .set("Cookie", adminCookie)
        .send({ name: "Nonexistent Tenant" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .patch("/api/super-admin/tenants/some-id")
        .send({ name: "X" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .patch("/api/super-admin/tenants/some-id")
        .set("Cookie", landlordCookie)
        .send({ name: "X" });
      assert.equal(res.status, 403);
    });
  });

  describe("PATCH /api/super-admin/tenants/:id/status", () => {
    it("updates tenant status to INACTIVE (200)", async () => {
      const tenants = await prisma.crmTenant.findMany({ where: { status: "ACTIVE" }, take: 1 });
      assert.ok(tenants.length > 0, "need at least one active tenant");
      const tenant = tenants[0];
      const originalUserIsActive = tenant.user?.isActive;

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenant.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "INACTIVE" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenant.status, "INACTIVE");
      assert.equal(res.body.previousStatus, "ACTIVE");
      assert.equal(res.body.newStatus, "INACTIVE");

      // User.isActive should not be changed
      if (tenant.user) {
        const user = await prisma.user.findUnique({ where: { id: tenant.user.id } });
        assert.equal(user.isActive, originalUserIsActive);
      }
    });

    it("updates tenant status to PENDING (200)", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);
      const tenant = tenants[0];

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenant.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "PENDING" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenant.status, "PENDING");
    });

    it("restores tenant status to ACTIVE after test (200)", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);
      const tenant = tenants[0];

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenant.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "ACTIVE" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenant.status, "ACTIVE");
    });

    it("rejects invalid status → 400", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenants[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "INVALID_STATUS" });
      assert.equal(res.status, 400);
    });

    it("rejects missing status → 400", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/tenants/${tenants[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("non-existent tenant → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/tenants/nonexistent-id/status")
        .set("Cookie", adminCookie)
        .send({ status: "INACTIVE" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .patch("/api/super-admin/tenants/some-id/status")
        .send({ status: "INACTIVE" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .patch("/api/super-admin/tenants/some-id/status")
        .set("Cookie", landlordCookie)
        .send({ status: "INACTIVE" });
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/tenants/:id/leases", () => {
    it("returns leases for a tenant with leases (200)", async () => {
      const tenants = await prisma.crmTenant.findMany({ take: 1 });
      assert.ok(tenants.length > 0, "need at least one tenant");
      const tenant = tenants[0];

      // Create a property and unit if none exist
      let property = await prisma.crmProperty.findFirst();
      if (!property) {
        property = await prisma.crmProperty.create({
          data: { name: "Test Property", address: "123 Test St", isActive: true },
        });
      }
      let unit = await prisma.crmUnit.findFirst({ where: { propertyId: property.id } });
      if (!unit) {
        unit = await prisma.crmUnit.create({
          data: { propertyId: property.id, name: "Unit 101", status: "OCCUPIED", rent: 1000 },
        });
      }

      // Create a lease for this tenant if none exists
      const existingLease = await prisma.crmLease.findFirst({ where: { tenantId: tenant.id } });
      if (!existingLease) {
        await prisma.crmLease.create({
          data: {
            tenantId: tenant.id,
            propertyId: property.id,
            unitId: unit.id,
            startDate: new Date("2026-01-01"),
            endDate: new Date("2026-12-31"),
            monthlyRent: 1000,
            deposit: 2000,
            status: "ACTIVE",
          },
        });
      }

      const res = await request(app)
        .get(`/api/super-admin/tenants/${tenant.id}/leases`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenantId, tenant.id);
      assert.equal(res.body.tenantName, tenant.name);
      assert.ok(Array.isArray(res.body.leases));
      assert.ok(res.body.total >= 1);
      const lease = res.body.leases[0];
      assert.ok(lease.id);
      assert.ok(lease.monthlyRent);
      assert.ok(lease.deposit);
      assert.ok(lease.status);
      assert.ok(lease.property);
      assert.ok(lease.unit);
    });

    it("returns empty array for tenant with no leases (200)", async () => {
      // Find or create a tenant with no leases
      const allTenants = await prisma.crmTenant.findMany({ take: 5 });
      let targetTenant = allTenants.find((t) => {
        return !allTenants.some((other) => other.id === t.id);
      });
      // Check each tenant for leases
      for (const t of allTenants) {
        const leaseCount = await prisma.crmLease.count({ where: { tenantId: t.id } });
        if (leaseCount === 0) {
          targetTenant = t;
          break;
        }
      }
      assert.ok(targetTenant, "need at least one tenant with no leases");

      const res = await request(app)
        .get(`/api/super-admin/tenants/${targetTenant.id}/leases`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.tenantId, targetTenant.id);
      assert.ok(Array.isArray(res.body.leases));
      assert.equal(res.body.leases.length, 0);
      assert.equal(res.body.total, 0);
    });

    it("non-existent tenant → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/tenants/nonexistent-id/leases")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/tenants/some-id/leases");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/tenants/some-id/leases")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/dashboard", () => {
    it("returns dashboard statistics (200)", async () => {
      const res = await request(app).get("/api/super-admin/dashboard").set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(res.body.usersByRole);
      assert.ok(res.body.usersByRole.ADMIN >= 1);
      assert.ok(res.body.usersByRole.LANDLORD >= 1);
      assert.ok(res.body.usersByRole.TENANT >= 1);
      assert.ok(typeof res.body.propertyCount === "number");
      assert.ok(typeof res.body.unitsByStatus === "object");
      assert.ok(typeof res.body.leasesByStatus === "object");
      assert.ok(typeof res.body.totalInvoiced === "string");
      assert.ok(typeof res.body.totalPaid === "string");
      assert.ok(typeof res.body.outstandingAmount === "string");
    });
  });

  describe("GET /api/super-admin/financial-report", () => {
    it("returns financial overview (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/financial-report")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(typeof res.body.totalInvoiced === "string");
      assert.ok(typeof res.body.totalPaid === "string");
      assert.ok(typeof res.body.outstandingAmount === "string");
      assert.ok(typeof res.body.totalCollected === "string");
      assert.ok(typeof res.body.totalExpenses === "string");
      assert.ok(typeof res.body.netCashFlow === "string");
      assert.ok(typeof res.body.invoiceCount === "number");
      assert.ok(typeof res.body.collectionCount === "number");
      assert.ok(typeof res.body.expenseCount === "number");
    });
  });

  describe("GET /api/super-admin/occupancy-report", () => {
    it("returns occupancy overview (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/occupancy-report")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(typeof res.body.totalUnits === "number");
      assert.ok(typeof res.body.propertyCount === "number");
      assert.ok(typeof res.body.unitsByStatus === "object");
      assert.ok(typeof res.body.occupiedUnits === "number");
      assert.ok(typeof res.body.occupancyRate === "number");
    });
  });

  describe("POST /api/super-admin/users", () => {
    it("creates a new user (201)", async () => {
      const email = unique("newuser");
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email, name: "New User", password: "Password123!", role: "STAFF" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.ok(res.body.user);
      assert.equal(res.body.user.email, email);
      assert.equal(res.body.user.name, "New User");
      assert.equal(res.body.user.role, "STAFF");
      track(email);
    });

    it("rejects missing fields → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ name: "No Password" });
      assert.equal(res.status, 400);
    });

    it("rejects invalid email → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email: "not-an-email", name: "Bad Email", password: "Password123!" });
      assert.equal(res.status, 400);
    });

    it("rejects short password → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email: unique("shortpw"), name: "Short Pw", password: "short" });
      assert.equal(res.status, 400);
    });

    it("rejects invalid role → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email: unique("badrole"), name: "Bad Role", password: "Password123!", role: "SUPER_USER" });
      assert.equal(res.status, 400);
    });

    it("rejects duplicate email → 409", async () => {
      const email = unique("dupe");
      await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email, name: "Dup User", password: "Password123!" });
      track(email);

      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email, name: "Dup User 2", password: "Password123!" });
      assert.equal(res.status, 409);
    });

    it("rejects unauthenticated → 401", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .send({ email: unique("noauth"), name: "No Auth", password: "Password123!" });
      assert.equal(res.status, 401);
    });

    it("rejects non-ADMIN → 403", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", landlordCookie)
        .send({ email: unique("nolandlord"), name: "Landlord", password: "Password123!" });
      assert.equal(res.status, 403);
    });

    it("rejects TENANT without phone → 400 (not 500)", async () => {
      const res = await request(app)
        .post("/api/super-admin/users")
        .set("Cookie", adminCookie)
        .send({ email: unique("tenant"), name: "Postman Test User", password: "TestUser@12345", role: "TENANT" });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.ok(res.body.details.some((d: string) => d.includes("phone")));
    });
  });

  describe("PATCH /api/super-admin/users/:id/status", () => {
    it("activates a user (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT", isActive: false }, take: 1 });
      assert.ok(allUsers.length > 0, "need at least one inactive tenant user");
      const tenantUser = allUsers[0];

      const res = await request(app)
        .patch(`/api/super-admin/users/${tenantUser.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: true });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.isActive, true);
    });

    it("deactivates a non-ADMIN user (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT", isActive: true }, take: 1 });
      assert.ok(allUsers.length > 0, "need at least one active tenant user");
      const tenantUser = allUsers[0];

      const res = await request(app)
        .patch(`/api/super-admin/users/${tenantUser.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.isActive, false);
    });

    it("rejects missing isActive → 400", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT", isActive: true }, take: 1 });
      assert.ok(allUsers.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/users/${allUsers[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("cannot deactivate last active ADMIN → 409", async () => {
      const allAdmins = await prisma.user.findMany({
        where: { role: "ADMIN", isActive: true },
      });
      assert.ok(allAdmins.length >= 1, "expected at least one active admin");

      // Deactivate every admin except the cookie user
      const deactivatedIds: string[] = [];
      for (const a of allAdmins) {
        if (a.email !== adminEmail) {
          await prisma.user.update({ where: { id: a.id }, data: { isActive: false } });
          deactivatedIds.push(a.id);
        }
      }

      const remaining = await prisma.user.count({
        where: { role: "ADMIN", isActive: true },
      });
      assert.equal(remaining, 1, "expected exactly one active admin (the cookie user)");

      const cookieUser = await prisma.user.findUnique({ where: { email: adminEmail } });
      assert.ok(cookieUser, "cookie user must exist");

      const res = await request(app)
        .patch(`/api/super-admin/users/${cookieUser.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 409);
      assert.match(res.body.error, /last active ADMIN/i);

      // Reactivate all deactivated admins
      for (const id of deactivatedIds) {
        await prisma.user.update({ where: { id }, data: { isActive: true } });
      }
    });

    it("non-existent user → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/users/nonexistent-id/status")
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 404);
    });
  });

  describe("PATCH /api/super-admin/users/:id/role", () => {
    it("changes user role (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT" }, take: 1 });
      assert.ok(allUsers.length > 0, "need at least one tenant user");
      const tenantUser = allUsers[0];

      const res = await request(app)
        .patch(`/api/super-admin/users/${tenantUser.id}/role`)
        .set("Cookie", adminCookie)
        .send({ role: "STAFF" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.user.role, "STAFF");
    });

    it("rejects invalid role → 400", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT" }, take: 1 });
      assert.ok(allUsers.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/users/${allUsers[0].id}/role`)
        .set("Cookie", adminCookie)
        .send({ role: "SUPER_USER" });
      assert.equal(res.status, 400);
    });

    it("rejects missing role → 400", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "TENANT" }, take: 1 });
      assert.ok(allUsers.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/users/${allUsers[0].id}/role`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("cannot change role of last active ADMIN → 409", async () => {
      const allAdmins = await prisma.user.findMany({
        where: { role: "ADMIN", isActive: true },
      });
      assert.ok(allAdmins.length >= 1, "expected at least one active admin");

      // Deactivate every admin except the cookie user
      const deactivatedIds: string[] = [];
      for (const a of allAdmins) {
        if (a.email !== adminEmail) {
          await prisma.user.update({ where: { id: a.id }, data: { isActive: false } });
          deactivatedIds.push(a.id);
        }
      }

      const remaining = await prisma.user.count({
        where: { role: "ADMIN", isActive: true },
      });
      assert.equal(remaining, 1, "expected exactly one active admin");

      const cookieUser = await prisma.user.findUnique({ where: { email: adminEmail } });
      assert.ok(cookieUser, "cookie user must exist");

      const res = await request(app)
        .patch(`/api/super-admin/users/${cookieUser.id}/role`)
        .set("Cookie", adminCookie)
        .send({ role: "STAFF" });
      assert.equal(res.status, 409);
      assert.match(res.body.error, /last active ADMIN/i);

      // Reactivate all deactivated admins
      for (const id of deactivatedIds) {
        await prisma.user.update({ where: { id }, data: { isActive: true } });
      }
    });

    it("non-existent user → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/users/nonexistent-id/role")
        .set("Cookie", adminCookie)
        .send({ role: "STAFF" });
      assert.equal(res.status, 404);
    });
  });

  describe("DELETE /api/super-admin/users/:id", () => {
    it("deletes a user with no related records (200)", async () => {
      const email = unique("todelete");
      const passwordHash = await hashPassword("Password123!");
      await prisma.user.create({
        data: { email, name: "To Delete", passwordHash, role: "STAFF", isActive: true },
      });
      track(email);
      const user = await prisma.user.findUnique({ where: { email } });
      assert.ok(user, "user must exist");

      const res = await request(app)
        .delete(`/api/super-admin/users/${user.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.success, true);

      const deleted = await prisma.user.findUnique({ where: { id: user.id } });
      assert.equal(deleted, null);
    });

    it("cannot delete last active ADMIN → 409", async () => {
      const allAdmins = await prisma.user.findMany({
        where: { role: "ADMIN", isActive: true },
      });
      assert.ok(allAdmins.length >= 1, "expected at least one active admin");

      // Deactivate every admin except the cookie user
      const deactivatedIds: string[] = [];
      for (const a of allAdmins) {
        if (a.email !== adminEmail) {
          await prisma.user.update({ where: { id: a.id }, data: { isActive: false } });
          deactivatedIds.push(a.id);
        }
      }

      const remaining = await prisma.user.count({
        where: { role: "ADMIN", isActive: true },
      });
      assert.equal(remaining, 1, "expected exactly one active admin");

      const cookieUser = await prisma.user.findUnique({ where: { email: adminEmail } });
      assert.ok(cookieUser, "cookie user must exist");

      const res = await request(app)
        .delete(`/api/super-admin/users/${cookieUser.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 409);
      assert.match(res.body.error, /last active ADMIN/i);

      // Reactivate all deactivated admins
      for (const id of deactivatedIds) {
        await prisma.user.update({ where: { id }, data: { isActive: true } });
      }
    });

    it("non-existent user → 404", async () => {
      const res = await request(app)
        .delete("/api/super-admin/users/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });
  });

  describe("GET /api/super-admin/users/:id/activity", () => {
    it("returns activity history for a user (200)", async () => {
      const allUsers = await prisma.user.findMany({ where: { role: "ADMIN", isActive: true }, take: 1 });
      assert.ok(allUsers.length > 0, "need at least one active admin user");
      const adminUser = allUsers[0];

      const res = await request(app)
        .get(`/api/super-admin/users/${adminUser.id}/activity`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.userId, adminUser.id);
      assert.ok(Array.isArray(res.body.activity));
      assert.ok(typeof res.body.total === "number");
    });

    it("non-existent user → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/users/nonexistent-id/activity")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });
  });

  describe("GET /api/super-admin/properties", () => {
    it("lists all properties with pagination (200)", async () => {
      // Create a property if none exists
      let property = await prisma.crmProperty.findFirst();
      if (!property) {
        property = await prisma.crmProperty.create({
          data: { name: "Test Property", address: "123 Test St", isActive: true },
        });
      }

      const res = await request(app)
        .get("/api/super-admin/properties")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.properties));
      assert.ok(res.body.total >= 1);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 20);
      assert.ok(typeof res.body.totalPages === "number");
    });

    it("filters by isActive (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/properties?isActive=true")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.properties.every((p: any) => p.isActive === true));
    });

    it("searches by name (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/properties?search=property")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.properties.length > 0);
      assert.ok(res.body.properties.some((p: any) => p.name.toLowerCase().includes("property")));
    });

    it("pagination page 2 with limit 1 (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/properties?page=2&limit=1")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.page, 2);
      assert.equal(res.body.limit, 1);
      assert.ok(res.body.properties.length <= 1);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/properties");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/properties")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/properties/:id", () => {
    it("returns property detail with landlord and units (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0, "need at least one property");
      const property = properties[0];

      const res = await request(app)
        .get(`/api/super-admin/properties/${property.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.property.id, property.id);
      assert.equal(res.body.property.name, property.name);
      assert.ok(res.body.property.unitCount >= 0);
      assert.ok(Array.isArray(res.body.property.units));
      assert.ok(Array.isArray(res.body.property.leases));
    });

    it("non-existent property → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/properties/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/properties/some-id");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/properties/some-id")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/units", () => {
    it("lists all units with pagination (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/units")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(Array.isArray(res.body.units));
      assert.ok(typeof res.body.total === "number");
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 20);
      assert.ok(typeof res.body.totalPages === "number");
    });

    it("filters by status (200)", async () => {
      const res = await request(app)
        .get("/api/super-admin/units?status=AVAILABLE")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.units.every((u: any) => u.status === "AVAILABLE"));
    });

    it("filters by propertyId (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0, "need at least one property");

      const res = await request(app)
        .get(`/api/super-admin/units?propertyId=${properties[0].id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.units.every((u: any) => u.propertyId === properties[0].id));
    });

    it("searches by unit name (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0, "need at least one property");
      let unit = await prisma.crmUnit.findFirst({
        where: { propertyId: properties[0].id, name: "Searchable Test Unit" },
      });
      if (!unit) {
        unit = await prisma.crmUnit.create({
          data: { propertyId: properties[0].id, name: "Searchable Test Unit", status: "AVAILABLE", rent: 500 },
        });
      }

      const res = await request(app)
        .get("/api/super-admin/units?search=Searchable")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.ok(res.body.units.length > 0);
      assert.ok(res.body.units.some((u: any) => u.name.includes("Searchable")));
    });

    it("includes property and landlord info (200)", async () => {
      // Create a property with an owner (landlord) and a unit
      const landlordUser = await prisma.user.create({
        data: { email: unique("unitlandlord"), name: "Unit Landlord", passwordHash: "hash", role: "LANDLORD", isActive: true },
      });
      track(landlordUser.email);

      const landlord = await prisma.crmLandlord.create({
        data: { userId: landlordUser.id, name: "Unit Test Landlord", email: landlordUser.email, phone: "01711111111" },
      });

      const property = await prisma.crmProperty.create({
        data: { name: "Unit Test Property", address: "777 Unit St", isActive: true, ownerId: landlord.id },
      });

      await prisma.crmUnit.create({
        data: { propertyId: property.id, name: "Unit Test Unit", status: "AVAILABLE", rent: 750 },
      });

      const res = await request(app)
        .get("/api/super-admin/units?limit=1")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      if (res.body.units.length > 0) {
        assert.ok(res.body.units[0].property);
        if (res.body.units[0].property.landlord) {
          assert.ok(res.body.units[0].property.landlord.id);
        }
      }
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/units");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/units")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/units/:id", () => {
    it("returns unit detail with property, landlord, tenant, lease (200)", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0, "need at least one unit");
      const unit = units[0];

      const res = await request(app)
        .get(`/api/super-admin/units/${unit.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.unit.id, unit.id);
      assert.equal(res.body.unit.name, unit.name);
      assert.equal(res.body.unit.status, unit.status);
      assert.ok(res.body.unit.property);
      assert.ok(Array.isArray(res.body.unit.tenants));
      assert.ok(Array.isArray(res.body.unit.leases));
    });

    it("non-existent unit → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/units/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/units/some-id");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/units/some-id")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("PATCH /api/super-admin/units/:id/status", () => {
    it("updates unit status to OCCUPIED (200)", async () => {
      const units = await prisma.crmUnit.findMany({ where: { status: "AVAILABLE" }, take: 1 });
      assert.ok(units.length > 0, "need at least one available unit");
      const unit = units[0];

      const res = await request(app)
        .patch(`/api/super-admin/units/${unit.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "OCCUPIED" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.unit.status, "OCCUPIED");
      assert.equal(res.body.previousStatus, "AVAILABLE");
      assert.equal(res.body.newStatus, "OCCUPIED");
    });

    it("updates unit status to MAINTENANCE (200)", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);
      const unit = units[0];

      const res = await request(app)
        .patch(`/api/super-admin/units/${unit.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "MAINTENANCE" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.unit.status, "MAINTENANCE");
    });

    it("updates unit status to RESERVED (200)", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);
      const unit = units[0];

      const res = await request(app)
        .patch(`/api/super-admin/units/${unit.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "RESERVED" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.unit.status, "RESERVED");
    });

    it("updates unit status back to AVAILABLE (200)", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);
      const unit = units[0];

      const res = await request(app)
        .patch(`/api/super-admin/units/${unit.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "AVAILABLE" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.unit.status, "AVAILABLE");
    });

    it("rejects invalid status → 400", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/units/${units[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "INVALID_STATUS" });
      assert.equal(res.status, 400);
    });

    it("rejects missing status → 400", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/units/${units[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("cannot set AVAILABLE when active lease exists → 409", async () => {
      // Create a property, unit, tenant, lease with ACTIVE status
      const property = await prisma.crmProperty.create({
        data: { name: "Lease Test Property", address: "999 Lease St", isActive: true },
      });
      track(property.name);

      const unit = await prisma.crmUnit.create({
        data: { propertyId: property.id, name: "Lease Unit", status: "OCCUPIED", rent: 1000 },
      });

      const tenantUser = await prisma.user.create({
        data: { email: unique("leasetenant"), name: "Lease Tenant", passwordHash: "hash", role: "TENANT", isActive: true },
      });
      track(tenantUser.email);

      const tenant = await prisma.crmTenant.create({
        data: { userId: tenantUser.id, name: "Lease Tenant", email: tenantUser.email, phone: "01711111111", status: "ACTIVE", unitId: unit.id },
      });

      await prisma.crmLease.create({
        data: {
          tenantId: tenant.id,
          propertyId: property.id,
          unitId: unit.id,
          startDate: new Date("2026-01-01"),
          endDate: new Date("2026-12-31"),
          monthlyRent: 1000,
          deposit: 2000,
          status: "ACTIVE",
        },
      });

      const res = await request(app)
        .patch(`/api/super-admin/units/${unit.id}/status`)
        .set("Cookie", adminCookie)
        .send({ status: "AVAILABLE" });
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /active lease/i);
    });

    it("non-existent unit → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/units/nonexistent-id/status")
        .set("Cookie", adminCookie)
        .send({ status: "AVAILABLE" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .patch("/api/super-admin/units/some-id/status")
        .send({ status: "AVAILABLE" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .patch("/api/super-admin/units/some-id/status")
        .set("Cookie", landlordCookie)
        .send({ status: "AVAILABLE" });
      assert.equal(res.status, 403);
    });
  });

  describe("POST /api/super-admin/properties", () => {
    it("creates a property with landlord owner (201)", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0, "need at least one landlord");
      const landlord = landlords[0];

      const res = await request(app)
        .post("/api/super-admin/properties")
        .set("Cookie", adminCookie)
        .send({ name: "Super Admin Test Property", ownerId: landlord.id, address: "123 Super Admin St", city: "Test City", isActive: true });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.ok(res.body.property);
      assert.equal(res.body.property.name, "Super Admin Test Property");
      assert.equal(res.body.property.ownerId, landlord.id);
      assert.equal(res.body.property.isActive, true);
    });

    it("rejects missing name → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/properties")
        .set("Cookie", adminCookie)
        .send({ ownerId: "some-id" });
      assert.equal(res.status, 400);
    });

    it("rejects missing ownerId → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/properties")
        .set("Cookie", adminCookie)
        .send({ name: "Test Property" });
      assert.equal(res.status, 400);
    });

    it("rejects nonexistent landlord → 404", async () => {
      const res = await request(app)
        .post("/api/super-admin/properties")
        .set("Cookie", adminCookie)
        .send({ name: "Test Property", ownerId: "nonexistent-landlord-id" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .post("/api/super-admin/properties")
        .send({ name: "Test Property", ownerId: "some-id" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .post("/api/super-admin/properties")
        .set("Cookie", landlordCookie)
        .send({ name: "Test Property", ownerId: "some-id" });
      assert.equal(res.status, 403);
    });
  });

  describe("PATCH /api/super-admin/properties/:id", () => {
    it("updates property fields (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0, "need at least one property");
      const property = properties[0];

      const res = await request(app)
        .patch(`/api/super-admin/properties/${property.id}`)
        .set("Cookie", adminCookie)
        .send({ name: "Updated Super Admin Property", address: "456 Updated Ave", city: "Updated City" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.property.name, "Updated Super Admin Property");
      assert.equal(res.body.property.address, "456 Updated Ave");
      assert.equal(res.body.property.city, "Updated City");
    });

    it("rejects empty body → 400", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/properties/${properties[0].id}`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("rejects invalid totalUnits → 400", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/properties/${properties[0].id}`)
        .set("Cookie", adminCookie)
        .send({ totalUnits: -5 });
      assert.equal(res.status, 400);
    });

    it("non-existent property → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/properties/nonexistent-id")
        .set("Cookie", adminCookie)
        .send({ name: "X" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).patch("/api/super-admin/properties/some-id").send({ name: "X" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app).patch("/api/super-admin/properties/some-id").set("Cookie", landlordCookie).send({ name: "X" });
      assert.equal(res.status, 403);
    });
  });

  describe("PATCH /api/super-admin/properties/:id/status", () => {
    it("deactivates property (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ where: { isActive: true }, take: 1 });
      assert.ok(properties.length > 0, "need at least one active property");
      const property = properties[0];

      const res = await request(app)
        .patch(`/api/super-admin/properties/${property.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.property.isActive, false);
      assert.equal(res.body.previousIsActive, true);
      assert.equal(res.body.newIsActive, false);
    });

    it("reactivates property (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ where: { isActive: false }, take: 1 });
      assert.ok(properties.length > 0, "need at least one inactive property");
      const property = properties[0];

      const res = await request(app)
        .patch(`/api/super-admin/properties/${property.id}/status`)
        .set("Cookie", adminCookie)
        .send({ isActive: true });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.property.isActive, true);
    });

    it("rejects missing isActive → 400", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/properties/${properties[0].id}/status`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("non-existent property → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/properties/nonexistent-id/status")
        .set("Cookie", adminCookie)
        .send({ isActive: false });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).patch("/api/super-admin/properties/some-id/status").send({ isActive: false });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .patch("/api/super-admin/properties/some-id/status")
        .set("Cookie", landlordCookie)
        .send({ isActive: false });
      assert.equal(res.status, 403);
    });
  });

  describe("DELETE /api/super-admin/properties/:id", () => {
    it("deletes property with no related records (200)", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0, "need at least one landlord");
      const landlord = landlords[0];

      const property = await prisma.crmProperty.create({
        data: { name: "To Delete Property", address: "Delete St", isActive: true, ownerId: landlord.id },
      });

      const res = await request(app)
        .delete(`/api/super-admin/properties/${property.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.success, true);

      const deleted = await prisma.crmProperty.findUnique({ where: { id: property.id } });
      assert.equal(deleted, null);
    });

    it("blocks deletion when units exist → 409", async () => {
      const landlords = await prisma.crmLandlord.findMany({ take: 1 });
      assert.ok(landlords.length > 0);
      const landlord = landlords[0];

      const property = await prisma.crmProperty.create({
        data: { name: "Has Units Property", address: "Has Units St", isActive: true, ownerId: landlord.id },
      });

      await prisma.crmUnit.create({
        data: { propertyId: property.id, name: "Blocker Unit", status: "AVAILABLE", rent: 500 },
      });

      const res = await request(app)
        .delete(`/api/super-admin/properties/${property.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /related records/i);

      // Cleanup
      await prisma.crmUnit.deleteMany({ where: { propertyId: property.id } });
      await prisma.crmProperty.delete({ where: { id: property.id } });
    });

    it("non-existent property → 404", async () => {
      const res = await request(app)
        .delete("/api/super-admin/properties/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).delete("/api/super-admin/properties/some-id");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .delete("/api/super-admin/properties/some-id")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("POST /api/super-admin/units", () => {
    it("creates a unit under a property (201)", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0, "need at least one property");
      const property = properties[0];

      const unitName = `SuperAdminTestUnit-${runId}`;
      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", adminCookie)
        .send({ propertyId: property.id, name: unitName, rent: 1200, status: "AVAILABLE", floor: "1", bedrooms: 2, bathrooms: 2, area: 1000 });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.ok(res.body.unit);
      assert.equal(res.body.unit.name, unitName);
      assert.equal(res.body.unit.propertyId, property.id);
      assert.equal(res.body.unit.status, "AVAILABLE");
    });

    it("rejects missing required fields → 400", async () => {
      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("rejects invalid rent → 400", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);

      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", adminCookie)
        .send({ propertyId: properties[0].id, name: "Bad Rent Unit", rent: -100 });
      assert.equal(res.status, 400);
    });

    it("rejects invalid status → 400", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);

      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", adminCookie)
        .send({ propertyId: properties[0].id, name: "Bad Status Unit", rent: 500, status: "INVALID" });
      assert.equal(res.status, 400);
    });

    it("rejects nonexistent property → 404", async () => {
      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", adminCookie)
        .send({ propertyId: "nonexistent-property-id", name: "Orphan Unit", rent: 500 });
      assert.equal(res.status, 404);
    });

    it("rejects duplicate unit name under same property → 409", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);
      const property = properties[0];

      const dupName = `DupUnit-${runId}`;
      await prisma.crmUnit.create({
        data: { propertyId: property.id, name: dupName, status: "AVAILABLE", rent: 500 },
      });

      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", adminCookie)
        .send({ propertyId: property.id, name: dupName, rent: 600 });
      assert.equal(res.status, 409);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app)
        .post("/api/super-admin/units")
        .send({ propertyId: "some-id", name: "X", rent: 500 });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .post("/api/super-admin/units")
        .set("Cookie", landlordCookie)
        .send({ propertyId: "some-id", name: "X", rent: 500 });
      assert.equal(res.status, 403);
    });
  });

  describe("PATCH /api/super-admin/units/:id", () => {
    it("updates unit fields (200)", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0, "need at least one unit");
      const unit = units[0];

      const res = await request(app)
        .patch(`/api/super-admin/units/${unit.id}`)
        .set("Cookie", adminCookie)
        .send({ name: "Updated Unit Name", rent: 1500, bedrooms: 3, bathrooms: 2, area: 1200 });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.unit.name, "Updated Unit Name");
      assert.equal(res.body.unit.rent, "1500.00");
      assert.equal(res.body.unit.bedrooms, 3);
      assert.equal(res.body.unit.bathrooms, 2);
      assert.equal(res.body.unit.area, 1200);
    });

    it("rejects empty body → 400", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/units/${units[0].id}`)
        .set("Cookie", adminCookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("rejects invalid rent → 400", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/units/${units[0].id}`)
        .set("Cookie", adminCookie)
        .send({ rent: -500 });
      assert.equal(res.status, 400);
    });

    it("rejects invalid status → 400", async () => {
      const units = await prisma.crmUnit.findMany({ take: 1 });
      assert.ok(units.length > 0);

      const res = await request(app)
        .patch(`/api/super-admin/units/${units[0].id}`)
        .set("Cookie", adminCookie)
        .send({ status: "INVALID_STATUS" });
      assert.equal(res.status, 400);
    });

    it("non-existent unit → 404", async () => {
      const res = await request(app)
        .patch("/api/super-admin/units/nonexistent-id")
        .set("Cookie", adminCookie)
        .send({ name: "X" });
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).patch("/api/super-admin/units/some-id").send({ name: "X" });
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app).patch("/api/super-admin/units/some-id").set("Cookie", landlordCookie).send({ name: "X" });
      assert.equal(res.status, 403);
    });
  });

  describe("DELETE /api/super-admin/units/:id", () => {
    it("deletes unit with no related records (200)", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0, "need at least one property");

      const unitName = `ToDeleteUnit-${runId}`;
      const unit = await prisma.crmUnit.create({
        data: { propertyId: properties[0].id, name: unitName, status: "AVAILABLE", rent: 500 },
      });

      const res = await request(app)
        .delete(`/api/super-admin/units/${unit.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.success, true);

      const deleted = await prisma.crmUnit.findUnique({ where: { id: unit.id } });
      assert.equal(deleted, null);
    });

    it("blocks deletion when lease exists → 409", async () => {
      const properties = await prisma.crmProperty.findMany({ take: 1 });
      assert.ok(properties.length > 0);
      const property = properties[0];

      const unitName = `HasLeaseUnit-${runId}`;
      const unit = await prisma.crmUnit.create({
        data: { propertyId: property.id, name: unitName, status: "OCCUPIED", rent: 1000 },
      });

      // Create a tenant user and tenant, then a lease
      const tenantUser = await prisma.user.create({
        data: { email: unique("unitlease"), name: "Unit Lease Tenant", passwordHash: "hash", role: "TENANT", isActive: true },
      });
      track(tenantUser.email);

      const tenant = await prisma.crmTenant.create({
        data: { userId: tenantUser.id, name: "Unit Lease Tenant", email: tenantUser.email, phone: "01711111111", status: "ACTIVE" },
      });

      await prisma.crmLease.create({
        data: { tenantId: tenant.id, propertyId: property.id, unitId: unit.id, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), monthlyRent: 1000, deposit: 2000, status: "ACTIVE" },
      });

      const res = await request(app)
        .delete(`/api/super-admin/units/${unit.id}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /related records/i);

      // Cleanup
      await prisma.crmLease.deleteMany({ where: { unitId: unit.id } });
      await prisma.crmTenant.deleteMany({ where: { id: tenant.id } });
      await prisma.user.deleteMany({ where: { id: tenantUser.id } });
      await prisma.crmUnit.delete({ where: { id: unit.id } });
    });

    it("non-existent unit → 404", async () => {
      const res = await request(app)
        .delete("/api/super-admin/units/nonexistent-id")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).delete("/api/super-admin/units/some-id");
      assert.equal(res.status, 401);
    });

    it("non-ADMIN → 403", async () => {
      const res = await request(app)
        .delete("/api/super-admin/units/some-id")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });
  });

  describe("GET /api/super-admin/applications", () => {
    let draftAppId: string;
    let submittedAppId: string;
    let approvedAppId: string;
    let searchToken: string;

    before(async () => {
      searchToken = `SuperApp-${runId}`;

      const llEmail = unique("applandlord");
      const llUser = await prisma.user.create({
        data: {
          email: llEmail,
          name: "App Landlord",
          passwordHash: await hashPassword("Password123!"),
          role: "LANDLORD",
          isActive: true,
        },
      });
      track(llEmail);
      const ll = await prisma.crmLandlord.create({
        data: { userId: llUser.id, name: "App Landlord", email: llEmail },
      });

      const tenantUser = await prisma.user.create({
        data: {
          email: unique("apptenant"),
          name: "App Tenant",
          passwordHash: await hashPassword("Password123!"),
          role: "TENANT",
          isActive: true,
        },
      });
      track(tenantUser.email);
      const tenantRow = await prisma.crmTenant.create({
        data: {
          userId: tenantUser.id,
          name: "App Tenant",
          email: tenantUser.email,
          phone: "01788888888",
          status: "ACTIVE",
        },
      });

      const property = await prisma.crmProperty.create({
        data: {
          name: `AppProp-${runId}`,
          address: "5 App St",
          city: "Dhaka",
          isActive: true,
          ownerId: ll.id,
        },
      });
      createdPropertyIds.push(property.id);

      const unit = await prisma.crmUnit.create({
        data: {
          propertyId: property.id,
          name: `AppUnit-${runId}`,
          status: "AVAILABLE",
          rent: 15000,
        },
      });
      createdUnitIds.push(unit.id);

      const base = {
        tenantId: tenantRow.id,
        propertyId: property.id,
        unitId: unit.id,
        mobile: "01777777777",
      };

      const draft = await prisma.crmRentalApplication.create({
        data: {
          ...base,
          applicantName: `${searchToken} Draft`,
          status: "DRAFT",
        },
      });
      createdApplicationIds.push(draft.id);
      draftAppId = draft.id;

      const submitted = await prisma.crmRentalApplication.create({
        data: {
          ...base,
          applicantName: `${searchToken} Submitted`,
          status: "SUBMITTED",
          submittedAt: new Date("2027-01-01T00:00:00.000Z"),
        },
      });
      createdApplicationIds.push(submitted.id);
      submittedAppId = submitted.id;

      const approved = await prisma.crmRentalApplication.create({
        data: {
          ...base,
          applicantName: `${searchToken} Approved`,
          status: "APPROVED",
          submittedAt: new Date("2027-01-02T00:00:00.000Z"),
        },
      });
      createdApplicationIds.push(approved.id);
      approvedAppId = approved.id;
    });

    it("unauthenticated → 401", async () => {
      const res = await request(app).get("/api/super-admin/applications");
      assert.equal(res.status, 401);
    });

    it("LANDLORD → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/applications")
        .set("Cookie", landlordCookie);
      assert.equal(res.status, 403);
    });

    it("TENANT → 403", async () => {
      const res = await request(app)
        .get("/api/super-admin/applications")
        .set("Cookie", tenantCookie);
      assert.equal(res.status, 403);
    });

    it("lists applications with pagination metadata (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/applications?search=${searchToken}&limit=2&page=1`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.total, 3);
      assert.equal(res.body.page, 1);
      assert.equal(res.body.limit, 2);
      assert.equal(res.body.totalPages, 2);
      assert.equal(res.body.applications.length, 2);
      assert.ok(res.body.applications.every((a: { status: string }) => typeof a.status === "string"));
    });

    it("filters by status (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/applications?search=${searchToken}&status=SUBMITTED`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      assert.equal(res.body.applications[0].id, submittedAppId);
      assert.equal(res.body.applications[0].status, "SUBMITTED");
    });

    it("returns application detail with tenant, property, unit (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/applications/${draftAppId}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const application = res.body.application;
      assert.equal(application.id, draftAppId);
      assert.equal(application.status, "DRAFT");
      assert.equal(application.applicantName, `${searchToken} Draft`);
      assert.ok(application.tenant);
      assert.ok(application.tenant.id);
      assert.ok(application.property);
      assert.equal(application.property.name, `AppProp-${runId}`);
      assert.ok(application.unit);
      assert.equal(application.unit.rent, "15000.00");
    });

    it("approved application detail is reachable (200)", async () => {
      const res = await request(app)
        .get(`/api/super-admin/applications/${approvedAppId}`)
        .set("Cookie", adminCookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.application.status, "APPROVED");
      assert.ok(res.body.application.submittedAt);
    });

    it("non-existent application → 404", async () => {
      const res = await request(app)
        .get("/api/super-admin/applications/does-not-exist")
        .set("Cookie", adminCookie);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Application not found");
    });

    it("unauthenticated detail → 401", async () => {
      const res = await request(app).get("/api/super-admin/applications/some-id");
      assert.equal(res.status, 401);
    });
  });
});
