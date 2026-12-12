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
    const st=await request(app).patch(`/api/landlord/applications/${appr.id}/status`).set("Cookie",cookie).send({status:"APPROVED"});assert.equal(st.status,200);
    const term=await request(app).post(`/api/landlord/leases/${lr.body.lease.id}/terminate`).set("Cookie",cookie);assert.equal(term.status,200);
  });
  it("cross-landlord isolation",async()=>{
    const a=await makeLandlord("isoa");const b=await makeLandlord("isob");
    const pa=await request(app).post("/api/landlord/properties").set("Cookie",a.cookie).send({name:"PA"});createdPropertyIds.push(pa.body.property.id);
    const get=await request(app).get(`/api/landlord/properties/${pa.body.property.id}`).set("Cookie",b.cookie);assert.equal(get.status,404);
  });
});
