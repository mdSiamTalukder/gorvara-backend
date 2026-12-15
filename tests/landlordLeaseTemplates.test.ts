import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomBytes } from "node:crypto";
process.env.NODE_ENV = process.env.NODE_ENV ?? "test";
process.env.JWT_SECRET = process.env.JWT_SECRET ?? randomBytes(32).toString("hex");
process.env.BCRYPT_ROUNDS = process.env.BCRYPT_ROUNDS ?? "4";
process.env.AUTH_COOKIE_NAME = "gorvara_session";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { hashPassword } from "../src/lib/password.js";
const app = createApp();
const runId = randomBytes(4).toString("hex");
const unique = (l: string) => `${l}-${runId}@test.local`.toLowerCase();
const createdEmails: string[] = [];
const createdLandlordIds: string[] = [];
const createdTemplateIds: string[] = [];
function extractCookie(res: any){const raw=res.headers["set-cookie"];const list=Array.isArray(raw)?raw:raw?[raw]:[];const s=list.filter((c:string)=>c.startsWith("gorvara_session=")).at(-1);assert.ok(s);return s.split(";")[0];}
async function makeLandlord(label="ll", role="LANDLORD"){const email=unique(label);const user=await prisma.user.create({data:{email,name:"LL",passwordHash:await hashPassword("Password123!"),role:role as any}});createdEmails.push(email);const ll=await prisma.crmLandlord.create({data:{userId:user.id,name:"LL"}});createdLandlordIds.push(ll.id);const login=await request(app).post("/api/auth/login").send({email,password:"Password123!"});return {user,landlord:ll,cookie:extractCookie(login)};}
before(async()=>{await prisma.$connect();});
after(async()=>{
  if(createdTemplateIds.length) await prisma.crmLeaseTemplate.deleteMany({where:{id:{in:createdTemplateIds}}});
  if(createdLandlordIds.length) await prisma.crmLandlord.deleteMany({where:{id:{in:createdLandlordIds}}});
  if(createdEmails.length) await prisma.user.deleteMany({where:{email:{in:[...new Set(createdEmails.map(e=>e.toLowerCase()))]}}});
  await prisma.$disconnect();
});

describe("Landlord Lease Templates API", () => {
  describe("Authentication & Authorization", () => {
    it("GET /api/landlord/lease-templates/:id — unauthenticated → 401", async () => {
      const res = await request(app).get("/api/landlord/lease-templates/some-id");
      assert.equal(res.status, 401);
    });

    it("POST /api/landlord/lease-templates — unauthenticated → 401", async () => {
      const res = await request(app).post("/api/landlord/lease-templates").send({name:"T",content:"C",leaseDuration:12});
      assert.equal(res.status, 401);
    });

    it("PATCH /api/landlord/lease-templates/:id — unauthenticated → 401", async () => {
      const res = await request(app).patch("/api/landlord/lease-templates/some-id").send({name:"T"});
      assert.equal(res.status, 401);
    });

    it("DELETE /api/landlord/lease-templates/:id — unauthenticated → 401", async () => {
      const res = await request(app).delete("/api/landlord/lease-templates/some-id");
      assert.equal(res.status, 401);
    });

    it("POST /api/landlord/lease-templates — non-LANDLORD → 403", async () => {
      const {cookie} = await makeLandlord("staff", "STAFF");
      const res = await request(app).post("/api/landlord/lease-templates").set("Cookie",cookie).send({name:"T",content:"C",leaseDuration:12});
      assert.equal(res.status, 403);
    });

    it("POST /api/landlord/lease-templates — user without landlord profile → 403", async () => {
      const email = unique("nolandlord");
      const user = await prisma.user.create({data:{email,name:"NoLandlord",passwordHash:await hashPassword("Password123!"),role:"TENANT"}});
      createdEmails.push(email);
      const login = await request(app).post("/api/auth/login").send({email,password:"Password123!"});
      const cookie = extractCookie(login);
      const res = await request(app).post("/api/landlord/lease-templates").set("Cookie",cookie).send({name:"T",content:"C",leaseDuration:12});
      assert.equal(res.status, 403);
    });
  });

  describe("CRUD Operations", () => {
    it("POST /api/landlord/lease-templates — create (201)", async () => {
      const {cookie} = await makeLandlord("create");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Standard Lease",content:"This is the lease content",leaseDuration:12,description:"A standard 12-month lease",isActive:true});
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.ok(res.body.template);
      assert.equal(res.body.template.name, "Standard Lease");
      assert.equal(res.body.template.content, "This is the lease content");
      assert.equal(res.body.template.leaseDuration, 12);
      assert.equal(res.body.template.description, "A standard 12-month lease");
      assert.equal(res.body.template.isActive, true);
      assert.ok(res.body.template.id);
      assert.ok(res.body.template.createdBy);
      createdTemplateIds.push(res.body.template.id);
    });

    it("GET /api/landlord/lease-templates/:id — get by id (200)", async () => {
      const {cookie} = await makeLandlord("get");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Get Template",content:"Content here",leaseDuration:24});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app).get(`/api/landlord/lease-templates/${templateId}`).set("Cookie",cookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.template.id, templateId);
      assert.equal(res.body.template.name, "Get Template");
      assert.equal(res.body.template.leaseDuration, 24);
    });

    it("PATCH /api/landlord/lease-templates/:id — update fields (200)", async () => {
      const {cookie} = await makeLandlord("patch");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Patch Template",content:"Original content",leaseDuration:6});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app)
        .patch(`/api/landlord/lease-templates/${templateId}`)
        .set("Cookie",cookie)
        .send({name:"Updated Name",leaseDuration:12,isActive:false});
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.template.name, "Updated Name");
      assert.equal(res.body.template.leaseDuration, 12);
      assert.equal(res.body.template.isActive, false);
      assert.equal(res.body.template.content, "Original content");
    });

    it("DELETE /api/landlord/lease-templates/:id — delete (200)", async () => {
      const {cookie} = await makeLandlord("delete");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Delete Template",content:"To be deleted",leaseDuration:12});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;

      const res = await request(app).delete(`/api/landlord/lease-templates/${templateId}`).set("Cookie",cookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.success, true);

      const get = await request(app).get(`/api/landlord/lease-templates/${templateId}`).set("Cookie",cookie);
      assert.equal(get.status, 404);
    });
  });

  describe("Not Found & Unauthorized", () => {
    it("GET /api/landlord/lease-templates/:id — missing template → 404", async () => {
      const {cookie} = await makeLandlord("missing");
      const res = await request(app).get("/api/landlord/lease-templates/nonexistent-id").set("Cookie",cookie);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, "Lease template not found");
    });

    it("GET /api/landlord/lease-templates/:id — another landlord's template → 404 (IDOR)", async () => {
      const {cookie: cookieA} = await makeLandlord("idoA");
      const {cookie: cookieB} = await makeLandlord("idoB");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookieA)
        .send({name:"Owner Template",content:"Owner content",leaseDuration:12});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app).get(`/api/landlord/lease-templates/${templateId}`).set("Cookie",cookieB);
      assert.equal(res.status, 404);
    });

    it("PATCH /api/landlord/lease-templates/:id — another landlord's template → 404 (IDOR)", async () => {
      const {cookie: cookieA} = await makeLandlord("patchA");
      const {cookie: cookieB} = await makeLandlord("patchB");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookieA)
        .send({name:"Patch Owner",content:"Owner content",leaseDuration:12});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app)
        .patch(`/api/landlord/lease-templates/${templateId}`)
        .set("Cookie",cookieB)
        .send({name:"Hacked"});
      assert.equal(res.status, 404);
    });

    it("DELETE /api/landlord/lease-templates/:id — another landlord's template → 404 (IDOR)", async () => {
      const {cookie: cookieA} = await makeLandlord("delA");
      const {cookie: cookieB} = await makeLandlord("delB");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookieA)
        .send({name:"Del Owner",content:"Owner content",leaseDuration:12});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app).delete(`/api/landlord/lease-templates/${templateId}`).set("Cookie",cookieB);
      assert.equal(res.status, 404);

      const get = await request(app).get(`/api/landlord/lease-templates/${templateId}`).set("Cookie",cookieA);
      assert.equal(get.status, 200);
    });
  });

  describe("Validation", () => {
    it("POST /api/landlord/lease-templates — missing name → 400", async () => {
      const {cookie} = await makeLandlord("val1");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({content:"C",leaseDuration:12});
      assert.equal(res.status, 400);
    });

    it("POST /api/landlord/lease-templates — missing content → 400", async () => {
      const {cookie} = await makeLandlord("val2");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"N",leaseDuration:12});
      assert.equal(res.status, 400);
    });

    it("POST /api/landlord/lease-templates — missing leaseDuration → 400", async () => {
      const {cookie} = await makeLandlord("val3");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"N",content:"C"});
      assert.equal(res.status, 400);
    });

    it("POST /api/landlord/lease-templates — leaseDuration < 1 → 400", async () => {
      const {cookie} = await makeLandlord("val4");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"N",content:"C",leaseDuration:0});
      assert.equal(res.status, 400);
    });

    it("POST /api/landlord/lease-templates — leaseDuration negative → 400", async () => {
      const {cookie} = await makeLandlord("val5");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"N",content:"C",leaseDuration:-5});
      assert.equal(res.status, 400);
    });

    it("POST /api/landlord/lease-templates — empty body → 400", async () => {
      const {cookie} = await makeLandlord("val6");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("PATCH /api/landlord/lease-templates/:id — empty body → 400", async () => {
      const {cookie} = await makeLandlord("val7");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Patch Empty",content:"Content",leaseDuration:12});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app)
        .patch(`/api/landlord/lease-templates/${templateId}`)
        .set("Cookie",cookie)
        .send({});
      assert.equal(res.status, 400);
    });

    it("PATCH /api/landlord/lease-templates/:id — invalid leaseDuration → 400", async () => {
      const {cookie} = await makeLandlord("val8");
      const createRes = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Patch LD",content:"Content",leaseDuration:12});
      assert.equal(createRes.status, 201);
      const templateId = createRes.body.template.id;
      createdTemplateIds.push(templateId);

      const res = await request(app)
        .patch(`/api/landlord/lease-templates/${templateId}`)
        .set("Cookie",cookie)
        .send({leaseDuration:0});
      assert.equal(res.status, 400);
    });
  });

  describe("Default Values", () => {
    it("POST /api/landlord/lease-templates — isActive defaults to true when omitted", async () => {
      const {cookie} = await makeLandlord("default");
      const res = await request(app)
        .post("/api/landlord/lease-templates")
        .set("Cookie",cookie)
        .send({name:"Default Template",content:"Content",leaseDuration:12});
      assert.equal(res.status, 201);
      assert.equal(res.body.template.isActive, true);
      createdTemplateIds.push(res.body.template.id);
    });
  });
});
