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
import { createUserWithCrmProfile } from "../src/lib/register.js";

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
      await prisma.crmTenant.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.crmLandlord.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.crmStaff.deleteMany({ where: { userId: { in: userIds } } });
    }
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
  }
  await prisma.$disconnect();
});

async function register(body: Record<string, unknown>) {
  const res = await request(app).post("/api/auth/register").send(body);
  if (res.status === 201 && typeof body.email === "string") {
    track(body.email);
  }
  return res;
}

describe("Atomic Registration → CRM Profile", () => {
  it("TENANT registration creates linked CrmTenant with status PENDING", async () => {
    const email = unique("reg-tenant");
    const phone = "01711111111";
    const res = await register({
      email,
      name: "Reg Tenant",
      password: "Password123!",
      role: "TENANT",
      phone,
    });

    assert.equal(res.status, 201);
    assert.ok(res.body.user);
    assert.equal("passwordHash" in res.body.user, false);
    assert.equal("profile" in res.body, false);
    assert.equal(Object.keys(res.body).length, 1);
    assert.equal("password" in res.body.user, false);

    const cookie = extractCookie(res);
    assert.ok(cookie.includes("gorvara_session="));

    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(user);
    assert.equal(user.role, "TENANT");

    const tenant = await prisma.crmTenant.findUnique({
      where: { userId: user.id },
    });
    assert.ok(tenant, "CrmTenant must exist");
    assert.equal(tenant.userId, user.id);
    assert.equal(tenant.name, "Reg Tenant");
    assert.equal(tenant.phone, phone);
    assert.equal(tenant.status, "PENDING");
    assert.equal(tenant.email, null, "User.email is source of truth");

    // No wrong-role profiles
    assert.equal(
      await prisma.crmLandlord.findUnique({ where: { userId: user.id } }),
      null
    );
    assert.equal(
      await prisma.crmStaff.findUnique({ where: { userId: user.id } }),
      null
    );
  });

  it("TENANT phone missing → 400 and no User created", async () => {
    const email = unique("reg-tenant-nophone");
    const res = await register({
      email,
      name: "No Phone",
      password: "Password123!",
      role: "TENANT",
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.error, "Validation failed");
    assert.ok(
      res.body.details.some((d: string) => d.includes("phone")),
      "expected phone validation error"
    );
    assert.equal(
      await prisma.user.findUnique({ where: { email } }),
      null,
      "User must not be created"
    );
    assert.equal(
      await prisma.crmTenant.findFirst({ where: { email } }),
      null
    );
  });

  it("LANDLORD registration creates linked CrmLandlord (phone optional)", async () => {
    const email = unique("reg-landlord");
    const res = await register({
      email,
      name: "Reg Landlord",
      password: "Password123!",
      role: "LANDLORD",
    });

    assert.equal(res.status, 201);
    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(user);
    assert.equal(user.role, "LANDLORD");

    const landlord = await prisma.crmLandlord.findUnique({
      where: { userId: user.id },
    });
    assert.ok(landlord, "CrmLandlord must exist");
    assert.equal(landlord.userId, user.id);
    assert.equal(landlord.name, "Reg Landlord");
    assert.equal(landlord.email, null);

    assert.equal(
      await prisma.crmTenant.findUnique({ where: { userId: user.id } }),
      null
    );
    assert.equal(
      await prisma.crmStaff.findUnique({ where: { userId: user.id } }),
      null
    );
  });

  it("LANDLORD with optional phone stores phone on CrmLandlord", async () => {
    const email = unique("reg-landlord-phone");
    const phone = "01822222222";
    const res = await register({
      email,
      name: "Landlord Phone",
      password: "Password123!",
      role: "LANDLORD",
      phone,
    });

    assert.equal(res.status, 201);
    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(user);
    const landlord = await prisma.crmLandlord.findUnique({
      where: { userId: user.id },
    });
    assert.ok(landlord);
    assert.equal(landlord.phone, phone);
  });

  it("STAFF registration creates linked CrmStaff", async () => {
    const email = unique("reg-staff");
    const res = await register({
      email,
      name: "Reg Staff",
      password: "Password123!",
      role: "STAFF",
    });

    assert.equal(res.status, 201);
    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(user);
    assert.equal(user.role, "STAFF");

    const staff = await prisma.crmStaff.findUnique({
      where: { userId: user.id },
    });
    assert.ok(staff, "CrmStaff must exist");
    assert.equal(staff.userId, user.id);
    assert.equal(staff.name, "Reg Staff");
    assert.equal(staff.email, null);

    assert.equal(
      await prisma.crmTenant.findUnique({ where: { userId: user.id } }),
      null
    );
    assert.equal(
      await prisma.crmLandlord.findUnique({ where: { userId: user.id } }),
      null
    );
  });

  it("Omitted role defaults to TENANT and creates CrmTenant", async () => {
    const email = unique("reg-default");
    const phone = "01733333333";
    const res = await register({
      email,
      name: "Default Role",
      password: "Password123!",
      phone,
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, "TENANT");

    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(user);
    assert.equal(user.role, "TENANT");
    const tenant = await prisma.crmTenant.findUnique({
      where: { userId: user.id },
    });
    assert.ok(tenant);
    assert.equal(tenant.status, "PENDING");
    assert.equal(tenant.phone, phone);
  });

  it("ADMIN registration rejected and no records created", async () => {
    const email = unique("reg-admin");
    const res = await register({
      email,
      name: "Bad Admin",
      password: "Password123!",
      role: "ADMIN",
      phone: "01700000001",
    });

    assert.equal(res.status, 400);
    assert.ok(
      res.body.details.some(
        (d: string) =>
          d.toLowerCase().includes("role") || d.toLowerCase().includes("admin")
      )
    );
    assert.equal(await prisma.user.findUnique({ where: { email } }), null);
    assert.equal(await prisma.crmTenant.findFirst({ where: { email } }), null);
    assert.equal(await prisma.crmLandlord.findFirst({ where: { name: "Bad Admin" } }), null);
  });

  it("Duplicate email → 409 and no duplicate profile", async () => {
    const email = unique("reg-dup");
    const first = await register({
      email,
      name: "Dup User",
      password: "Password123!",
      role: "TENANT",
      phone: "01744444444",
    });
    assert.equal(first.status, 201);

    const second = await register({
      email,
      name: "Dup User 2",
      password: "Password123!",
      role: "TENANT",
      phone: "01755555555",
    });
    assert.equal(second.status, 409);

    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(user);
    const tenants = await prisma.crmTenant.findMany({
      where: { userId: user.id },
    });
    assert.equal(tenants.length, 1, "exactly one CrmTenant");
  });

  it("Profile creation failure rolls back User creation", async () => {
    const email = unique("reg-rollback");
    // Bypass HTTP validation: TENANT without phone fails inside the transaction
    await assert.rejects(
      () =>
        createUserWithCrmProfile({
          email,
          name: "Rollback User",
          passwordHash: "$2a$04$invalidhashinvalidhashinvalidhashinva",
          role: "TENANT",
          // phone intentionally omitted — Prisma rejects required field
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        return true;
      }
    );

    assert.equal(
      await prisma.user.findUnique({ where: { email } }),
      null,
      "User must be rolled back"
    );
    assert.equal(await prisma.crmTenant.findFirst({ where: { name: "Rollback User" } }), null);
  });

  it("No wrong-role CRM profile is created for any public role", async () => {
    const cases = [
      { role: "TENANT" as const, phone: "01766666666" },
      { role: "LANDLORD" as const },
      { role: "STAFF" as const },
    ];
    for (const c of cases) {
      const email = unique(`reg-norole-${c.role}`);
      const res = await register({
        email,
        name: `User ${c.role}`,
        password: "Password123!",
        role: c.role,
        ...(c.phone ? { phone: c.phone } : {}),
      });
      assert.equal(res.status, 201, c.role);
      const user = await prisma.user.findUnique({ where: { email } });
      assert.ok(user);

      const tenant = await prisma.crmTenant.findUnique({
        where: { userId: user.id },
      });
      const landlord = await prisma.crmLandlord.findUnique({
        where: { userId: user.id },
      });
      const staff = await prisma.crmStaff.findUnique({
        where: { userId: user.id },
      });

      if (c.role === "TENANT") {
        assert.ok(tenant);
        assert.equal(landlord, null);
        assert.equal(staff, null);
      } else if (c.role === "LANDLORD") {
        assert.ok(landlord);
        assert.equal(tenant, null);
        assert.equal(staff, null);
      } else {
        assert.ok(staff);
        assert.equal(tenant, null);
        assert.equal(landlord, null);
      }
    }
  });

  it("Registration response shape and cookie remain compatible", async () => {
    const email = unique("reg-shape");
    const res = await register({
      email,
      name: "Shape User",
      password: "Password123!",
      role: "TENANT",
      phone: "01777777777",
    });

    assert.equal(res.status, 201);
    assert.deepEqual(Object.keys(res.body), ["user"]);
    const u = res.body.user;
    for (const key of ["id", "email", "name", "role", "isActive", "lastLoginAt", "createdAt", "updatedAt"]) {
      assert.ok(key in u, `missing ${key}`);
    }
    assert.equal("passwordHash" in u, false);
    assert.equal("password" in u, false);

    const cookie = extractCookie(res);
    assert.match(cookie, /^gorvara_session=/);

    // Login still works with the new account
    const login = await request(app)
      .post("/api/auth/login")
      .send({ email, password: "Password123!" });
    assert.equal(login.status, 200);
    extractCookie(login);
  });

  it("Invalid short phone for TENANT → 400", async () => {
    const email = unique("reg-short-phone");
    const res = await register({
      email,
      name: "Short Phone",
      password: "Password123!",
      role: "TENANT",
      phone: "12",
    });
    assert.equal(res.status, 400);
    assert.equal(await prisma.user.findUnique({ where: { email } }), null);
  });
});
