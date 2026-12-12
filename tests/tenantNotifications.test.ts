import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomBytes } from "node:crypto";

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
const createdNotificationIds: string[] = [];

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  return session.split(";")[0]!;
}

async function createUserWithTenant(opts: { email: string; role?: string; linkTenant?: boolean }) {
  const email = opts.email.toLowerCase();
  const user = await prisma.user.create({
    data: {
      email,
      name: "Tenant User",
      passwordHash: await hashPassword("Password123!"),
      role: (opts.role ?? "TENANT") as "TENANT" | "LANDLORD" | "STAFF" | "ADMIN",
    },
  });
  createdEmails.push(email);
  let tenantId: string | null = null;
  if (opts.linkTenant !== false) {
    const tenant = await prisma.crmTenant.create({
      data: { userId: user.id, name: "Tenant User", phone: "01700000000", address: "123 Test St", status: "ACTIVE" },
    });
    createdTenantIds.push(tenant.id);
    tenantId = tenant.id;
  }
  const login = await request(app).post("/api/auth/login").send({ email, password: "Password123!" });
  return { user, tenantId, login };
}

before(async () => { await prisma.$connect(); });
after(async () => {
  if (createdNotificationIds.length > 0) {
    await prisma.crmTenantNotification.deleteMany({ where: { id: { in: createdNotificationIds } } });
  }
  if (createdTenantIds.length > 0) {
    await prisma.crmTenant.deleteMany({ where: { id: { in: createdTenantIds } } });
  }
  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({ where: { email: { in: [...new Set(createdEmails.map((e) => e.toLowerCase()))] } } });
  }
  await prisma.$disconnect();
});

describe("Tenant Notifications API", () => {
  it("returns 401 when unauthenticated", async () => {
    const res = await request(app).get("/api/tenant/notifications");
    assert.equal(res.status, 401);
  });

  it("returns 403 for non-TENANT role", async () => {
    const { login } = await createUserWithTenant({ email: unique("notif-staff"), role: "STAFF", linkTenant: false });
    const cookie = extractCookie(login);
    const res = await request(app).get("/api/tenant/notifications").set("Cookie", cookie);
    assert.equal(res.status, 403);
  });

  it("lists own notifications and marks as read with isolation", async () => {
    const a = await createUserWithTenant({ email: unique("notif-a") });
    const b = await createUserWithTenant({ email: unique("notif-b") });
    assert.ok(a.tenantId && b.tenantId);
    const cookieA = extractCookie(a.login);
    const nA = await prisma.crmTenantNotification.create({ data: { tenantId: a.tenantId!, title: "T", message: "M", isRead: false } });
    const nB = await prisma.crmTenantNotification.create({ data: { tenantId: b.tenantId!, title: "T2", message: "M2", isRead: false } });
    createdNotificationIds.push(nA.id, nB.id);

    const list = await request(app).get("/api/tenant/notifications").set("Cookie", cookieA);
    assert.equal(list.status, 200);
    assert.equal(list.body.total, 1);
    assert.equal(list.body.notifications[0].id, nA.id);

    const notFound = await request(app).patch(`/api/tenant/notifications/${nB.id}/read`).set("Cookie", cookieA);
    assert.equal(notFound.status, 404);

    const read = await request(app).patch(`/api/tenant/notifications/${nA.id}/read`).set("Cookie", cookieA);
    assert.equal(read.status, 200);
    assert.equal(read.body.notification.isRead, true);
  });
});
