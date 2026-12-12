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

async function registerUser(opts: {
  email: string;
  name?: string;
  password?: string;
  role?: string;
  phone?: string;
}) {
  const role = opts.role ?? "TENANT";
  const payload: Record<string, unknown> = {
    email: opts.email,
    name: opts.name ?? "Test User",
    password: opts.password ?? "Password123!",
    ...(opts.role ? { role: opts.role } : {}),
  };
  // TENANT requires phone; LANDLORD/STAFF optional
  if (role === "TENANT") {
    payload.phone = opts.phone ?? "01700000000";
  } else if (opts.phone) {
    payload.phone = opts.phone;
  }
  const res = await request(app).post("/api/auth/register").send(payload);
  if (res.status === 201) {
    createdEmails.push(opts.email.toLowerCase());
  }
  return res;
}

function extractCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const session = list.filter((c) => c.startsWith("gorvara_session=")).at(-1);
  assert.ok(session, "expected session cookie");
  assert.match(session, /HttpOnly/i, "cookie must be HttpOnly");
  const value = session.split(";")[0]!;
  assert.ok(
    value.length > "gorvara_session=".length,
    "session cookie must not be empty"
  );
  return value;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdEmails.length > 0) {
    const emails = [...new Set(createdEmails.map((e) => e.toLowerCase()))];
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
    await prisma.user.deleteMany({
      where: { email: { in: emails } },
    });
  }
  await prisma.$disconnect();
});

describe("1. User Registration", () => {
  it("registers a valid user and returns safe data without passwordHash", async () => {
    const email = unique("valid");
    const res = await registerUser({
      email,
      name: "Valid User",
      password: "Password123!",
      role: "TENANT",
    });

    assert.equal(res.status, 201);
    assert.ok(res.body.user);
    assert.equal(res.body.user.email, email.toLowerCase());
    assert.equal(res.body.user.role, "TENANT");
    assert.equal(res.body.user.isActive, true);
    assert.equal("passwordHash" in res.body.user, false);
    assert.equal("password" in res.body.user, false);
    assert.ok(res.body.user.id);
  });

  it("rejects invalid email", async () => {
    const res = await registerUser({
      email: "not-an-email",
      password: "Password123!",
    });
    assert.equal(res.status, 400);
    assert.ok(Array.isArray(res.body.details));
    assert.ok(res.body.details.some((d: string) => d.includes("email")));
  });

  it("rejects missing required fields", async () => {
    const res = await request(app).post("/api/auth/register").send({});
    assert.equal(res.status, 400);
    assert.ok(res.body.details.length >= 3);
  });

  it("rejects duplicate email registration", async () => {
    const email = unique("dup");
    const first = await registerUser({ email });
    assert.equal(first.status, 201);

    const second = await registerUser({ email });
    assert.equal(second.status, 409);
  });

  it("hashes passwords with bcrypt (never stores plaintext)", async () => {
    const email = unique("hash");
    const password = "SuperSecret99!";
    const res = await registerUser({ email, password });
    assert.equal(res.status, 201);

    const dbUser = await prisma.user.findUnique({ where: { email } });
    assert.ok(dbUser);
    assert.notEqual(dbUser.passwordHash, password);
    assert.ok(dbUser.passwordHash.startsWith("$2"), "bcrypt hash prefix");
    assert.ok(dbUser.passwordHash.length >= 50);

    const { verifyPassword } = await import("../src/lib/password.js");
    assert.equal(await verifyPassword(password, dbUser.passwordHash), true);
    assert.equal(await verifyPassword("wrong-password", dbUser.passwordHash), false);
  });

  it("blocks unauthorized ADMIN registration (public API)", async () => {
    const email = unique("admin");
    const res = await registerUser({ email, role: "ADMIN" });
    assert.equal(res.status, 400);
    assert.ok(
      res.body.details.some((d: string) =>
        d.toLowerCase().includes("role") || d.toLowerCase().includes("admin")
      )
    );

    const dbUser = await prisma.user.findUnique({ where: { email } });
    assert.equal(dbUser, null);
  });

  it("allows safe roles TENANT, LANDLORD, STAFF", async () => {
    for (const role of ["TENANT", "LANDLORD", "STAFF"] as const) {
      const email = unique(role.toLowerCase());
      const res = await registerUser({ email, role });
      assert.equal(res.status, 201, `role ${role}`);
      assert.equal(res.body.user.role, role);
    }
  });

  it("defaults role to TENANT when omitted", async () => {
    const email = unique("defaultrole");
    const res = await registerUser({ email });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, "TENANT");
  });
});

describe("2. User Login", () => {
  it("logs in with correct credentials", async () => {
    const email = unique("login-ok");
    const password = "Password123!";
    await registerUser({ email, password });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email, password });

    assert.equal(res.status, 200);
    assert.ok(res.body.user);
    assert.equal(res.body.user.email, email.toLowerCase());
    assert.equal("passwordHash" in res.body.user, false);
    const cookie = extractCookie(res);
    assert.ok(cookie.includes("gorvara_session="));
    assert.ok(cookie.length > "gorvara_session=".length);
  });

  it("returns generic error for incorrect password", async () => {
    const email = unique("login-badpass");
    const password = "Password123!";
    await registerUser({ email, password });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email, password: "WrongPassword999!" });

    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid email or password");
  });

  it("returns generic error for unknown email", async () => {
    const res = await request(app).post("/api/auth/login").send({
      email: unique("no-such-user"),
      password: "Password123!",
    });

    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid email or password");
  });

  it("rejects inactive user with same generic error", async () => {
    const email = unique("inactive");
    const password = "Password123!";
    await registerUser({ email, password });
    await prisma.user.update({
      where: { email },
      data: { isActive: false },
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email, password });

    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid email or password");
  });

  it("sets lastLoginAt on successful login", async () => {
    const email = unique("lastlogin");
    const password = "Password123!";
    await registerUser({ email, password });

    await request(app).post("/api/auth/login").send({ email, password });

    const dbUser = await prisma.user.findUnique({ where: { email } });
    assert.ok(dbUser?.lastLoginAt);
  });
});

describe("3. Logout", () => {
  it("logs out successfully and invalidates session access", async () => {
    const email = unique("logout");
    const password = "Password123!";
    await registerUser({ email, password });

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email, password });
    assert.equal(login.status, 200);
    const cookie = extractCookie(login);

    const meBefore = await request(app)
      .get("/api/auth/me")
      .set("Cookie", cookie);
    assert.equal(meBefore.status, 200);

    const logout = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", cookie);
    assert.equal(logout.status, 200);

    const rawLogout = logout.headers["set-cookie"];
    const clearList = Array.isArray(rawLogout)
      ? rawLogout
      : rawLogout
        ? [rawLogout]
        : [];
    const cleared = clearList.find((c) => c.startsWith("gorvara_session="));
    assert.ok(cleared, "logout must clear session cookie");
    assert.ok(
      /gorvara_session=;/.test(cleared) || /Max-Age=0/i.test(cleared),
      `expected cleared cookie, got: ${cleared}`
    );

    const meAfter = await request(app)
      .get("/api/auth/me")
      .set("Cookie", cookie);
    assert.equal(meAfter.status, 401);
  });
});

describe("4. Get Current User", () => {
  it("returns safe profile for authenticated user", async () => {
    const email = unique("me");
    const password = "Password123!";
    await registerUser({ email, password, role: "LANDLORD" });

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email, password });
    const cookie = extractCookie(login);

    const res = await request(app).get("/api/auth/me").set("Cookie", cookie);

    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, email.toLowerCase());
    assert.equal(res.body.user.role, "LANDLORD");
    assert.ok("isActive" in res.body.user);
    assert.equal("passwordHash" in res.body.user, false);
    assert.equal("password" in res.body.user, false);
  });

  it("rejects unauthenticated request with 401", async () => {
    const res = await request(app).get("/api/auth/me");
    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Authentication required");
  });

  it("does not accept forged/invalid session cookies", async () => {
    const res = await request(app)
      .get("/api/auth/me")
      .set("Cookie", "gorvara_session=forged.token.value");
    assert.equal(res.status, 401);
  });
});

describe("5. Password Hashing", () => {
  it("never stores or returns plaintext; verify works", async () => {
    const plain = "HashMeCorrectly!";
    const hash = await hashPassword(plain);

    assert.notEqual(hash, plain);
    assert.ok(hash.startsWith("$2"));
    assert.equal(await (await import("../src/lib/password.js")).verifyPassword(plain, hash), true);
    assert.equal(
      await (await import("../src/lib/password.js")).verifyPassword("nope", hash),
      false
    );

    const email = unique("hash2");
    await registerUser({ email, password: plain });
    const dbUser = await prisma.user.findUnique({ where: { email } });
    assert.ok(dbUser);
    const json = JSON.stringify(dbUser);
    assert.equal(json.includes(plain), false);
  });
});

describe("6. Role-based Authorization", () => {
  const accounts: Record<string, { email: string; cookie: string }> = {};

  before(async () => {
    for (const role of ["ADMIN", "LANDLORD", "STAFF", "TENANT"] as const) {
      const email = unique(`authz-${role}`);
      const password = "Password123!";

      if (role === "ADMIN") {
        // Seed ADMIN directly — public registration must not create ADMIN
        const passwordHash = await hashPassword(password);
        await prisma.user.create({
          data: {
            email: email.toLowerCase(),
            name: `Admin ${role}`,
            passwordHash,
            role: "ADMIN",
            isActive: true,
          },
        });
        createdEmails.push(email.toLowerCase());
      } else {
        const reg = await registerUser({ email, role, name: `User ${role}` });
        assert.equal(reg.status, 201, `seed ${role}`);
      }

      const login = await request(app)
        .post("/api/auth/login")
        .send({ email: email.toLowerCase(), password });
      assert.equal(login.status, 200, `login ${role}`);
      accounts[role] = { email: email.toLowerCase(), cookie: extractCookie(login) };
    }
  });

  const cases: Array<{
    path: string;
    allowed: string[];
  }> = [
    { path: "/api/auth/admin-only", allowed: ["ADMIN"] },
    { path: "/api/auth/landlord-only", allowed: ["LANDLORD"] },
    { path: "/api/auth/staff-only", allowed: ["STAFF"] },
    { path: "/api/auth/tenant-only", allowed: ["TENANT"] },
    { path: "/api/auth/any-auth", allowed: ["ADMIN", "LANDLORD", "STAFF", "TENANT"] },
  ];

  for (const { path, allowed } of cases) {
    it(`401 unauthenticated for ${path}`, async () => {
      const res = await request(app).get(path);
      assert.equal(res.status, 401);
    });

    for (const role of ["ADMIN", "LANDLORD", "STAFF", "TENANT"] as const) {
      const shouldAllow = allowed.includes(role);
      it(`${shouldAllow ? "200 allowed" : "403 denied"}: ${role} → ${path}`, async () => {
        const res = await request(app)
          .get(path)
          .set("Cookie", accounts[role]!.cookie);
        if (shouldAllow) {
          assert.equal(res.status, 200);
          assert.equal(res.body.user.role, role);
        } else {
          assert.equal(res.status, 403);
          assert.equal(res.body.error, "Forbidden");
        }
      });
    }
  }

  it("does not trust role claims from client body on protected routes", async () => {
    const tenant = accounts["TENANT"]!;
    const res = await request(app)
      .get("/api/auth/admin-only")
      .set("Cookie", tenant.cookie)
      .send({ role: "ADMIN" });
    assert.equal(res.status, 403);
  });
});
