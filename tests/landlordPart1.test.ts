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
const createdPropertyIds: string[] = [];
const createdUnitIds: string[] = [];
const createdTenantIds: string[] = [];
const createdApplicationIds: string[] = [];
const createdLeaseIds: string[] = [];
function extractCookie(res: any){const raw=res.headers["set-cookie"];const list=Array.isArray(raw)?raw:raw?[raw]:[];const s=list.filter((c:string)=>c.startsWith("gorvara_session=")).at(-1);assert.ok(s);return s.split(";")[0];}
async function makeLandlord(label="ll", role="LANDLORD"){const email=unique(label);const user=await prisma.user.create({data:{email,name:"LL",passwordHash:await hashPassword("Password123!"),role:role as any}});createdEmails.push(email);const ll=await prisma.crmLandlord.create({data:{userId:user.id,name:"LL"}});createdLandlordIds.push(ll.id);const login=await request(app).post("/api/auth/login").send({email,password:"Password123!"});return {user,landlord:ll,cookie:extractCookie(login)};}
before(async()=>{await prisma.$connect();});
after(async()=>{
  if(createdLeaseIds.length) await prisma.crmLease.deleteMany({where:{id:{in:createdLeaseIds}}});
  if(createdApplicationIds.length) await prisma.crmRentalApplication.deleteMany({where:{id:{in:createdApplicationIds}}});
  if(createdTenantIds.length) await prisma.crmTenant.deleteMany({where:{id:{in:createdTenantIds}}});
  if(createdUnitIds.length) await prisma.crmUnit.deleteMany({where:{id:{in:createdUnitIds}}});
  if(createdPropertyIds.length) await prisma.crmProperty.deleteMany({where:{id:{in:createdPropertyIds}}});
  if(createdLandlordIds.length) await prisma.crmLandlord.deleteMany({where:{id:{in:createdLandlordIds}}});
  if(createdEmails.length) await prisma.user.deleteMany({where:{email:{in:[...new Set(createdEmails.map(e=>e.toLowerCase()))]}}});
  await prisma.$disconnect();
});
describe("Landlord Part1",()=>{
  it("401/403 dashboard",async()=>{const r=await request(app).get("/api/landlord/dashboard");assert.equal(r.status,401);});
  it("successful flow",async()=>{
    const {landlord,cookie}=await makeLandlord("flow");
    const p=await request(app).post("/api/landlord/properties").set("Cookie",cookie).send({name:"P"});assert.equal(p.status,201);createdPropertyIds.push(p.body.property.id);
    const u=await request(app).post("/api/landlord/units").set("Cookie",cookie).send({propertyId:p.body.property.id,name:"U",rent:100});assert.equal(u.status,201);createdUnitIds.push(u.body.unit.id);
    const tenant=await prisma.crmTenant.create({data:{name:"Tenant",phone:"1",address:"a",status:"ACTIVE"}});createdTenantIds.push(tenant.id);
    const appr=await prisma.crmRentalApplication.create({data:{tenantId:tenant.id,propertyId:p.body.property.id,unitId:u.body.unit.id,applicantName:"A",mobile:"1"}});createdApplicationIds.push(appr.id);
    const lr=await request(app).post("/api/landlord/leases").set("Cookie",cookie).send({tenantId:tenant.id,propertyId:p.body.property.id,unitId:u.body.unit.id,startDate:"2025-01-01",monthlyRent:100});assert.equal(lr.status,201);createdLeaseIds.push(lr.body.lease.id);
    const d=await request(app).get("/api/landlord/dashboard").set("Cookie",cookie);assert.equal(d.status,200);
    const apps=await request(app).get("/api/landlord/applications").set("Cookie",cookie);assert.equal(apps.status,200);
    const s1=await request(app).patch(`/api/landlord/applications/${appr.id}/status`).set("Cookie",cookie).send({status:"SUBMITTED"});assert.equal(s1.status,200);
    const s2=await request(app).patch(`/api/landlord/applications/${appr.id}/status`).set("Cookie",cookie).send({status:"UNDER_REVIEW"});assert.equal(s2.status,200);
    const st=await request(app).patch(`/api/landlord/applications/${appr.id}/status`).set("Cookie",cookie).send({status:"APPROVED"});assert.equal(st.status,200);
    const term=await request(app).post(`/api/landlord/leases/${lr.body.lease.id}/terminate`).set("Cookie",cookie);assert.equal(term.status,200);
  });
  it("cross-landlord isolation",async()=>{
    const a=await makeLandlord("isoa");const b=await makeLandlord("isob");
    const pa=await request(app).post("/api/landlord/properties").set("Cookie",a.cookie).send({name:"PA"});createdPropertyIds.push(pa.body.property.id);
    const get=await request(app).get(`/api/landlord/properties/${pa.body.property.id}`).set("Cookie",b.cookie);assert.equal(get.status,404);
  });
});

describe("Landlord Applications API", () => {
  async function seedPropertyFor(landlordId: string) {
    const property = await prisma.crmProperty.create({
      data: {
        name: `AppProp-${runId}`,
        address: "10 Main St",
        city: "Dhaka",
        type: "APARTMENT",
        totalUnits: 1,
        isActive: true,
        ownerId: landlordId,
      },
    });
    createdPropertyIds.push(property.id);
    return property;
  }

  async function seedApplication(opts: {
    propertyId: string;
    status?: string;
    submittedAt?: Date | null;
  }) {
    const appRow = await prisma.crmRentalApplication.create({
      data: {
        propertyId: opts.propertyId,
        applicantName: "Applicant",
        mobile: "01711111111",
        email: "applicant@test.local",
        status: (opts.status ?? "DRAFT") as
          | "DRAFT"
          | "SUBMITTED"
          | "UNDER_REVIEW"
          | "APPROVED"
          | "REJECTED",
        submittedAt: opts.submittedAt ?? null,
      },
    });
    createdApplicationIds.push(appRow.id);
    return appRow;
  }

  it("filters by status and paginates", async () => {
    const { landlord, cookie } = await makeLandlord("appfilter");
    const property = await seedPropertyFor(landlord.id);
    await seedApplication({ propertyId: property.id, status: "DRAFT" });
    await seedApplication({ propertyId: property.id, status: "SUBMITTED" });
    await seedApplication({ propertyId: property.id, status: "APPROVED" });

    const filtered = await request(app)
      .get("/api/landlord/applications?status=SUBMITTED")
      .set("Cookie", cookie);
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.total, 1);
    assert.equal(filtered.body.applications.length, 1);
    assert.equal(filtered.body.applications[0].status, "SUBMITTED");
    assert.equal(filtered.body.page, 1);

    const page1 = await request(app)
      .get("/api/landlord/applications?limit=2&page=1")
      .set("Cookie", cookie);
    assert.equal(page1.status, 200);
    assert.equal(page1.body.total, 3);
    assert.equal(page1.body.limit, 2);
    assert.equal(page1.body.page, 1);
    assert.equal(page1.body.totalPages, 2);
    assert.equal(page1.body.applications.length, 2);

    const page2 = await request(app)
      .get("/api/landlord/applications?limit=2&page=2")
      .set("Cookie", cookie);
    assert.equal(page2.status, 200);
    assert.equal(page2.body.page, 2);
    assert.equal(page2.body.applications.length, 1);
  });

  it("returns pagination metadata by default", async () => {
    const { landlord, cookie } = await makeLandlord("appmeta");
    const property = await seedPropertyFor(landlord.id);
    await seedApplication({ propertyId: property.id });

    const res = await request(app).get("/api/landlord/applications").set("Cookie", cookie);
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.page, 1);
    assert.equal(res.body.limit, 20);
    assert.equal(res.body.totalPages, 1);
    assert.equal(typeof res.body.applications, "object");
  });

  it("validates status transitions on PATCH status", async () => {
    const { landlord, cookie } = await makeLandlord("apptrans");
    const property = await seedPropertyFor(landlord.id);
    const appRow = await seedApplication({ propertyId: property.id, status: "DRAFT" });

    const badValue = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "BOGUS" });
    assert.equal(badValue.status, 400);

    const same = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "DRAFT" });
    assert.equal(same.status, 409);

    const skip = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "APPROVED" });
    assert.equal(skip.status, 409);

    const submit = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "SUBMITTED" });
    assert.equal(submit.status, 200);
    assert.equal(submit.body.application.status, "SUBMITTED");
    assert.ok(submit.body.application.submittedAt, "submittedAt set on DRAFT→SUBMITTED");

    const submittedAtAfterFirst = submit.body.application.submittedAt;

    const sameAgain = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "SUBMITTED" });
    assert.equal(sameAgain.status, 409);

    const forwardSkip = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "APPROVED" });
    assert.equal(forwardSkip.status, 409);

    const review = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "UNDER_REVIEW" });
    assert.equal(review.status, 200);
    assert.equal(
      review.body.application.submittedAt,
      submittedAtAfterFirst,
      "submittedAt not overwritten"
    );

    const approve = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "APPROVED" });
    assert.equal(approve.status, 200);

    const backward = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "SUBMITTED" });
    assert.equal(backward.status, 409);
  });

  it("does not overwrite an existing submittedAt when moving to SUBMITTED", async () => {
    const { landlord, cookie } = await makeLandlord("appsubat");
    const property = await seedPropertyFor(landlord.id);
    const fixed = new Date("2027-01-05T00:00:00.000Z");
    const appRow = await seedApplication({
      propertyId: property.id,
      status: "DRAFT",
      submittedAt: fixed,
    });

    const res = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", cookie)
      .send({ status: "SUBMITTED" });
    assert.equal(res.status, 200);
    assert.equal(
      new Date(res.body.application.submittedAt).toISOString(),
      fixed.toISOString(),
      "existing submittedAt preserved"
    );
  });

  it("returns 404 for another landlord's application", async () => {
    const a = await makeLandlord("appisoa");
    const b = await makeLandlord("appisob");
    const property = await seedPropertyFor(a.landlord.id);
    const appRow = await seedApplication({ propertyId: property.id });

    const patch = await request(app)
      .patch(`/api/landlord/applications/${appRow.id}/status`)
      .set("Cookie", b.cookie)
      .send({ status: "SUBMITTED" });
    assert.equal(patch.status, 404);

    const get = await request(app)
      .get(`/api/landlord/applications/${appRow.id}`)
      .set("Cookie", b.cookie);
    assert.equal(get.status, 404);

    const list = await request(app)
      .get("/api/landlord/applications")
      .set("Cookie", b.cookie);
    assert.equal(list.status, 200);
    assert.equal(list.body.total, 0);
    assert.ok(
      !list.body.applications.some((x: { id: string }) => x.id === appRow.id)
    );
  });
});
