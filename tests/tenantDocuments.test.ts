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
const createdDocumentIds: string[] = [];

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

async function createDocument(opts: {
  tenantId: string;
  name: string;
  fileUrl: string;
  mimeType?: string;
  fileSize?: number;
  publicId?: string | null;
}) {
  const doc = await prisma.crmDocument.create({
    data: {
      tenantId: opts.tenantId,
      name: opts.name,
      fileUrl: opts.fileUrl,
      mimeType: opts.mimeType ?? "application/pdf",
      fileSize: opts.fileSize ?? 1024,
      publicId: opts.publicId ?? null,
    },
  });
  createdDocumentIds.push(doc.id);
  return doc;
}

before(async () => {
  await prisma.$connect();
});

after(async () => {
  if (createdDocumentIds.length > 0) {
    await prisma.crmDocument.deleteMany({
      where: { id: { in: createdDocumentIds } },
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

describe("Tenant Documents API", () => {
  describe("GET /api/tenant/documents — auth & access", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/tenant/documents");
      assert.equal(res.status, 401);
      assert.equal(res.body.error, "Authentication required");
    });

    it("returns 403 for non-TENANT role", async () => {
      const email = unique("doc-landlord");
      const { login } = await createUserWithTenant({
        email,
        role: "LANDLORD",
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/documents")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Forbidden");
    });

    it("returns 403 when TENANT has no linked CrmTenant", async () => {
      const email = unique("doc-no-link");
      const { login } = await createUserWithTenant({
        email,
        linkTenant: false,
      });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/documents")
        .set("Cookie", cookie);

      assert.equal(res.status, 403);
      assert.equal(res.body.error, "Tenant profile not linked");
    });
  });

  describe("document list", () => {
    it("returns empty document list with total 0", async () => {
      const email = unique("doc-empty");
      const { login } = await createUserWithTenant({ email });
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);

      const res = await request(app)
        .get("/api/tenant/documents")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { documents: [], total: 0 });
    });

    it("returns own documents with schema-safe fields only", async () => {
      const email = unique("doc-own");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      const createdAt = new Date("2027-01-05T08:00:00.000Z");
      const doc = await prisma.crmDocument.create({
        data: {
          tenantId,
          name: "National ID",
          fileUrl: "https://storage.example.com/docs/nid.pdf",
          mimeType: "application/pdf",
          fileSize: 20480,
          publicId: "internal-public-id-should-not-leak",
          createdAt,
        },
      });
      createdDocumentIds.push(doc.id);

      const res = await request(app)
        .get("/api/tenant/documents")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const d = res.body.documents[0];
      assert.ok(d.id);
      assert.equal(d.name, "National ID");
      assert.equal(d.fileUrl, "https://storage.example.com/docs/nid.pdf");
      assert.equal(d.mimeType, "application/pdf");
      assert.equal(d.fileSize, 20480);
      assert.equal(typeof d.fileSize, "number");
      assert.ok(d.createdAt);
      assert.ok(d.updatedAt);

      // Safe fields only — no publicId / secrets
      assert.equal(d.publicId, undefined);
      assert.equal(d.password, undefined);
      assert.equal(d.passwordHash, undefined);
      assert.equal(d.secret, undefined);
      assert.equal(JSON.stringify(res.body).includes("internal-public-id"), false);
      assert.equal(JSON.stringify(res.body).includes("password"), false);
    });

    it("never returns another tenant's documents (cross-tenant isolation)", async () => {
      const a = await createUserWithTenant({
        email: unique("doc-iso-a"),
        phone: "01111111111",
      });
      const b = await createUserWithTenant({
        email: unique("doc-iso-b"),
        phone: "02222222222",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const docB = await createDocument({
        tenantId: b.tenantId!,
        name: "Tenant B Doc",
        fileUrl: "https://storage.example.com/docs/b.pdf",
      });

      const res = await request(app)
        .get("/api/tenant/documents")
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.documents, []);
      assert.ok(
        !res.body.documents.some((x: { id: string }) => x.id === docB.id)
      );
    });

    it("ignores client-supplied tenantId query param", async () => {
      const a = await createUserWithTenant({
        email: unique("doc-idor-a"),
        phone: "01333333333",
      });
      const b = await createUserWithTenant({
        email: unique("doc-idor-b"),
        phone: "01444444444",
      });
      assert.ok(a.tenantId);
      assert.ok(b.tenantId);
      const cookieA = extractCookie(a.login);

      const docB = await createDocument({
        tenantId: b.tenantId!,
        name: "IDOR Doc",
        fileUrl: "https://storage.example.com/docs/idor.pdf",
      });

      const res = await request(app)
        .get(`/api/tenant/documents?tenantId=${b.tenantId}`)
        .set("Cookie", cookieA);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 0);
      assert.deepEqual(res.body.documents, []);
      assert.ok(
        !res.body.documents.some((x: { id: string }) => x.id === docB.id)
      );
    });

    it("serializes upload date and file fields correctly", async () => {
      const email = unique("doc-fmt");
      const { tenantId, login } = await createUserWithTenant({ email });
      assert.ok(tenantId);
      const cookie = extractCookie(login);

      const uploaded = new Date("2027-02-20T15:30:00.000Z");
      const doc = await prisma.crmDocument.create({
        data: {
          tenantId,
          name: "Lease Agreement",
          fileUrl: "/uploads/lease.pdf",
          mimeType: "application/pdf",
          fileSize: 999,
          createdAt: uploaded,
        },
      });
      createdDocumentIds.push(doc.id);

      const res = await request(app)
        .get("/api/tenant/documents")
        .set("Cookie", cookie);

      assert.equal(res.status, 200);
      assert.equal(res.body.total, 1);
      const d = res.body.documents[0];
      assert.equal(d.name, "Lease Agreement");
      assert.equal(d.fileUrl, "/uploads/lease.pdf");
      assert.equal(d.mimeType, "application/pdf");
      assert.equal(d.fileSize, 999);
      assert.equal(new Date(d.createdAt).toISOString(), uploaded.toISOString());
      assert.equal(typeof d.updatedAt, "string");
    });
  });
});
