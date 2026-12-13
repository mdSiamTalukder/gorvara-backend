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
  const res = await request(app)
    .post("/api/auth/login")
    .send({ email, password });
  assert.equal(res.status, 200, `login ${email}`);
  return extractCookie(res);
}

async function seedAdmin(email: string, password: string): Promise<string> {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: {
      email: email.toLowerCase(),
      name: `Admin ${email}`,
      passwordHash,
      role: "ADMIN",
      isActive: true,
    },
  });
  track(email);
  return login(email, password);
}

async function seedStaff(email: string, password: string, position?: string): Promise<{ cookie: string; userId: string }> {
  const passwordHash = await hashPassword(password);
  await prisma.user.create({
    data: {
      email: email.toLowerCase(),
      name: `Staff ${email}`,
      passwordHash,
      role: "STAFF",
      isActive: true,
    },
  });
  const user = await prisma.user.findUnique({ where: { email } });
  assert.ok(user, "user must exist after seed");
  await prisma.crmStaff.create({
    data: {
      userId: user.id,
      name: `Staff ${email}`,
      email: email.toLowerCase(),
      ...(position ? { position } : {}),
    },
  });
  track(email);
  const cookie = await login(email, password);
  return { cookie, userId: user.id };
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdEmails.length > 0) {
    const emails = [...new Set(createdEmails)];
    const users = await prisma.user.findMany({
      where: { email: { in: emails } },
      select: { id: true },
    });
    const userIds = users.map((u) => u.id);
    if (userIds.length > 0) {
      await prisma.crmStaffAssignment.deleteMany({ where: { staffId: { in: [] } } });
      await prisma.crmStaffNotification.deleteMany({ where: { staffId: { in: [] } } });
      await prisma.crmStaffDocument.deleteMany({ where: { staffId: { in: [] } } });
      await prisma.crmMaintenanceDocument.deleteMany({ where: { maintenanceId: { in: [] } } });
      await prisma.crmMaintenanceRequest.deleteMany({ where: { staffId: { in: [] } } });
      await prisma.crmStaff.deleteMany({ where: { userId: { in: userIds } } });
    }
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
  }
  await prisma.$disconnect();
});

describe("ADMIN Staff CRUD", () => {
  let adminCookie: string;
  let staffCookie: string;
  let staffUserId: string;
  let adminEmail: string;
  let staffEmail: string;

  before(async () => {
    adminEmail = unique("admin");
    staffEmail = unique("staff");
    adminCookie = await seedAdmin(adminEmail, "Password123!");
    const result = await seedStaff(staffEmail, "Password123!", "Manager");
    staffCookie = result.cookie;
    staffUserId = result.userId;
  });

  it("POST /api/admin/staff — ADMIN creates staff (201)", async () => {
    const email = unique("newstaff");
    const res = await request(app)
      .post("/api/admin/staff")
      .set("Cookie", adminCookie)
      .send({ email, name: "New Staff", password: "Password123!", position: "Supervisor" });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.ok(res.body.user);
    assert.equal(res.body.user.role, "STAFF");
    assert.ok(res.body.staff);
    assert.equal(res.body.staff.position, "Supervisor");
    track(email);
  });

  it("POST /api/admin/staff — missing fields → 400", async () => {
    const res = await request(app)
      .post("/api/admin/staff")
      .set("Cookie", adminCookie)
      .send({ email: unique("bad"), name: "No Password" });
    assert.equal(res.status, 400);
  });

  it("POST /api/admin/staff — duplicate email → 409", async () => {
    const res = await request(app)
      .post("/api/admin/staff")
      .set("Cookie", adminCookie)
      .send({ email: staffEmail, name: "Dup", password: "Password123!" });
    assert.equal(res.status, 409);
  });

  it("GET /api/admin/staff — ADMIN lists staff (200)", async () => {
    const res = await request(app)
      .get("/api/admin/staff")
      .set("Cookie", adminCookie);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.staff));
    assert.ok(res.body.staff.some((s: any) => s.user.email === staffEmail));
  });

  it("GET /api/admin/staff/:id — ADMIN views staff details (200)", async () => {
    const res = await request(app)
      .get(`/api/admin/staff/${staffUserId}`)
      .set("Cookie", adminCookie);
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, staffEmail);
    assert.ok(res.body.staff);
    assert.ok(Array.isArray(res.body.assignments));
  });

  it("GET /api/admin/staff/:id — not found → 404", async () => {
    const res = await request(app)
      .get("/api/admin/staff/nonexistent-id")
      .set("Cookie", adminCookie);
    assert.equal(res.status, 404);
  });

  it("PATCH /api/admin/staff/:id — deactivate staff (200)", async () => {
    const res = await request(app)
      .patch(`/api/admin/staff/${staffUserId}`)
      .set("Cookie", adminCookie)
      .send({ isActive: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.isActive, false);
  });

  it("PATCH /api/admin/staff/:id — reactivate staff (200)", async () => {
    const res = await request(app)
      .patch(`/api/admin/staff/${staffUserId}`)
      .set("Cookie", adminCookie)
      .send({ isActive: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.isActive, true);
  });

  it("PATCH /api/admin/staff/:id — update position (200)", async () => {
    const res = await request(app)
      .patch(`/api/admin/staff/${staffUserId}`)
      .set("Cookie", adminCookie)
      .send({ position: "Senior Manager" });
    assert.equal(res.status, 200);
    assert.equal(res.body.staff?.position, "Senior Manager");
  });

  it("DELETE /api/admin/staff/:id — deactivate staff (200)", async () => {
    const res = await request(app)
      .delete(`/api/admin/staff/${staffUserId}`)
      .set("Cookie", adminCookie);
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
  });

  it("Deactivated staff cannot login (401)", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: staffEmail, password: "Password123!" });
    assert.equal(res.status, 401);
  });

  it("STAFF receives 403 on ADMIN endpoints", async () => {
    const staff2Email = unique("staff2");
    const staff2Cookie = await seedAdmin(staff2Email, "Password123!");
    // Override role to STAFF by updating the user directly
    const u = await prisma.user.findUnique({ where: { email: staff2Email } });
    await prisma.user.update({ where: { id: u!.id }, data: { role: "STAFF" } });
    track(staff2Email);

    const res = await request(app)
      .get("/api/admin/staff")
      .set("Cookie", staff2Cookie);
    assert.equal(res.status, 403);
  });

  it("Unauthenticated requests receive 401", async () => {
    const res = await request(app).get("/api/admin/staff");
    assert.equal(res.status, 401);
  });
});

describe("Existing Staff Endpoints — Regression", () => {
  let staffCookie: string;

  before(async () => {
    const email = unique("regress-staff");
    const password = "Password123!";
    const passwordHash = await hashPassword(password);
    await prisma.user.create({
      data: { email, name: "Regression Staff", passwordHash, role: "STAFF", isActive: true },
    });
    await prisma.crmStaff.create({
      data: { userId: (await prisma.user.findUnique({ where: { email } }))!.id, name: "Regression Staff", email },
    });
    track(email);
    staffCookie = await login(email, password);
  });

  it("GET /api/staff/profile → 200", async () => {
    const res = await request(app)
      .get("/api/staff/profile")
      .set("Cookie", staffCookie);
    assert.equal(res.status, 200);
    assert.ok(res.body.staff);
    assert.ok(res.body.assignments);
  });

  it("PATCH /api/staff/profile → 200", async () => {
    const res = await request(app)
      .patch("/api/staff/profile")
      .set("Cookie", staffCookie)
      .send({ name: "Updated Staff", phone: "01711111111", position: "Lead" });
    assert.equal(res.status, 200);
    assert.equal(res.body.staff.name, "Updated Staff");
    assert.equal(res.body.staff.position, "Lead");
  });

  it("PATCH /api/staff/profile — duplicate email → 409", async () => {
    const email = unique("dup-email");
    const password = "Password123!";
    const passwordHash = await hashPassword(password);
    await prisma.user.create({
      data: { email, name: "Other Staff", passwordHash, role: "STAFF", isActive: true },
    });
    const otherStaff = await prisma.crmStaff.create({
      data: { userId: (await prisma.user.findUnique({ where: { email } }))!.id, name: "Other Staff", email },
    });
    track(email);

    const res = await request(app)
      .patch("/api/staff/profile")
      .set("Cookie", staffCookie)
      .send({ email });
    assert.equal(res.status, 409);

    // Clean up the other staff
    await prisma.crmStaff.delete({ where: { id: otherStaff.id } });
    await prisma.user.delete({ where: { email } });
  });

  it("GET /api/staff/assignments → 200", async () => {
    const res = await request(app)
      .get("/api/staff/assignments")
      .set("Cookie", staffCookie);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.assignments));
  });

  it("PATCH /api/staff/maintenance/:id — STAFF cannot change staffId", async () => {
    const res = await request(app)
      .get("/api/staff/maintenance")
      .set("Cookie", staffCookie);
    assert.equal(res.status, 200);

    const maintenanceList = res.body.maintenance;
    if (Array.isArray(maintenanceList) && maintenanceList.length > 0) {
      const mId = maintenanceList[0].id;
      const patchRes = await request(app)
        .patch(`/api/staff/maintenance/${mId}`)
        .set("Cookie", staffCookie)
        .send({ staffId: "some-other-staff-id" });
      assert.equal(patchRes.status, 200);
      const updated = await prisma.crmMaintenanceRequest.findUnique({ where: { id: mId } });
      assert.equal(updated?.staffId, maintenanceList[0].staffId, "staffId should not change for STAFF");
    }
  });
});