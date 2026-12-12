import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomBytes } from "node:crypto";
process.env.NODE_ENV=process.env.NODE_ENV??"test";
process.env.JWT_SECRET=process.env.JWT_SECRET??randomBytes(32).toString("hex");
process.env.BCRYPT_ROUNDS=process.env.BCRYPT_ROUNDS??"4";
process.env.AUTH_COOKIE_NAME="gorvara_session";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db.js";
import { hashPassword } from "../src/lib/password.js";
const app=createApp();
const runId=randomBytes(4).toString("hex");
const unique=(l:string)=>`${l}-${runId}@test.local`.toLowerCase();
const createdEmails:string[]=[];const createdLandlordIds:string[]=[];const createdPropertyIds:string[]=[];const createdUnitIds:string[]=[];const createdTenantIds:string[]=[];const createdInvoiceIds:string[]=[];const createdExpenseIds:string[]=[];
function extractCookie(res:any){const raw=res.headers["set-cookie"];const list=Array.isArray(raw)?raw:raw?[raw]:[];const s=list.filter((c:string)=>c.startsWith("gorvara_session=")).at(-1);assert.ok(s);return s.split(";")[0];}
async function makeLandlord(label:string){const email=unique(label);const user=await prisma.user.create({data:{email,name:"LL",passwordHash:await hashPassword("Password123!"),role:"LANDLORD"}});createdEmails.push(email);const ll=await prisma.crmLandlord.create({data:{userId:user.id,name:"LL"}});createdLandlordIds.push(ll.id);const login=await request(app).post("/api/auth/login").send({email,password:"Password123!"});return {user,landlord:ll,cookie:extractCookie(login)};}
before(async()=>{await prisma.$connect();});
after(async()=>{
  if(createdInvoiceIds.length) await prisma.crmInvoice.deleteMany({where:{id:{in:createdInvoiceIds}}});
  if(createdExpenseIds.length) await prisma.crmExpense.deleteMany({where:{id:{in:createdExpenseIds}}});
  if(createdUnitIds.length) await prisma.crmUnit.deleteMany({where:{id:{in:createdUnitIds}}});
  if(createdPropertyIds.length) await prisma.crmProperty.deleteMany({where:{id:{in:createdPropertyIds}}});
  if(createdTenantIds.length) await prisma.crmTenant.deleteMany({where:{id:{in:createdTenantIds}}});
  if(createdLandlordIds.length) await prisma.crmLandlord.deleteMany({where:{id:{in:createdLandlordIds}}});
  if(createdEmails.length) await prisma.user.deleteMany({where:{email:{in:[...new Set(createdEmails.map(e=>e.toLowerCase()))]}}});
  await prisma.$disconnect();
});
describe("Landlord Part3",()=>{
  it("401 unauth reports",async()=>{const r=await request(app).get("/api/landlord/reports/summary");assert.equal(r.status,401);});
  it("403 non-landlord",async()=>{const email=unique("staff");const user=await prisma.user.create({data:{email,name:"S",passwordHash:await hashPassword("Password123!"),role:"STAFF"}});createdEmails.push(email);const login=await request(app).post("/api/auth/login").send({email,password:"Password123!"});const cookie=extractCookie(login);const r=await request(app).get("/api/landlord/reports/summary").set("Cookie",cookie);assert.equal(r.status,403);});
  it("reports success",async()=>{const {cookie}=await makeLandlord("rep");const r=await request(app).get("/api/landlord/reports/summary").set("Cookie",cookie);assert.equal(r.status,200);assert.ok(r.body.properties!==undefined);});
  it("cross-landlord report isolation",async()=>{
    const a=await makeLandlord("isoA");const b=await makeLandlord("isoB");
    const pa=await request(app).post("/api/landlord/properties").set("Cookie",a.cookie).send({name:"PA"});createdPropertyIds.push(pa.body.property.id);
    const pb=await request(app).post("/api/landlord/properties").set("Cookie",b.cookie).send({name:"PB"});createdPropertyIds.push(pb.body.property.id);
    const ua=await request(app).post("/api/landlord/units").set("Cookie",a.cookie).send({propertyId:pa.body.property.id,name:"UA",rent:100});createdUnitIds.push(ua.body.unit.id);
    const ub=await request(app).post("/api/landlord/units").set("Cookie",b.cookie).send({propertyId:pb.body.property.id,name:"UB",rent:200});createdUnitIds.push(ub.body.unit.id);
    const ta=await prisma.crmTenant.create({data:{name:"TA",phone:"1",address:"a",status:"ACTIVE"}});createdTenantIds.push(ta.id);
    const tb=await prisma.crmTenant.create({data:{name:"TB",phone:"2",address:"b",status:"ACTIVE"}});createdTenantIds.push(tb.id);
    const ia=await prisma.crmInvoice.create({data:{invoiceNumber:`INV-A-${runId}`,tenantId:ta.id,propertyId:pa.body.property.id,title:"IA",amount:1000,dueDate:new Date("2025-01-01")}});createdInvoiceIds.push(ia.id);
    const ib=await prisma.crmInvoice.create({data:{invoiceNumber:`INV-B-${runId}`,tenantId:tb.id,propertyId:pb.body.property.id,title:"IB",amount:2000,dueDate:new Date("2025-01-01")}});createdInvoiceIds.push(ib.id);
    const ea=await request(app).post("/api/landlord/expenses").set("Cookie",a.cookie).send({title:"EA",amount:10,propertyId:pa.body.property.id});createdExpenseIds.push(ea.body.expense.id);
    const eb=await request(app).post("/api/landlord/expenses").set("Cookie",b.cookie).send({title:"EB",amount:20,propertyId:pb.body.property.id});createdExpenseIds.push(eb.body.expense.id);
    const ra=await request(app).get("/api/landlord/reports/summary").set("Cookie",a.cookie);
    assert.equal(ra.status,200);assert.equal(ra.body.properties,1);assert.equal(ra.body.units,1);
    const rb=await request(app).get("/api/landlord/reports/summary").set("Cookie",b.cookie);
    assert.equal(rb.status,200);assert.equal(rb.body.properties,1);assert.equal(rb.body.units,1);
  });
  it("financial calculation accuracy",async()=>{
    const {cookie}=await makeLandlord("fin");
    const p=await request(app).post("/api/landlord/properties").set("Cookie",cookie).send({name:"PF"});createdPropertyIds.push(p.body.property.id);
    const t=await prisma.crmTenant.create({data:{name:"TF",phone:"3",address:"c",status:"ACTIVE"}});createdTenantIds.push(t.id);
    const i1=await prisma.crmInvoice.create({data:{invoiceNumber:`INV-F1-${runId}`,tenantId:t.id,propertyId:p.body.property.id,title:"I1",amount:1000,paidAmount:400,dueDate:new Date("2025-01-01")}});createdInvoiceIds.push(i1.id);
    const i2=await prisma.crmInvoice.create({data:{invoiceNumber:`INV-F2-${runId}`,tenantId:t.id,propertyId:p.body.property.id,title:"I2",amount:2000,paidAmount:1500,dueDate:new Date("2025-01-01")}});createdInvoiceIds.push(i2.id);
    const e1=await request(app).post("/api/landlord/expenses").set("Cookie",cookie).send({title:"E1",amount:250,propertyId:p.body.property.id});createdExpenseIds.push(e1.body.expense.id);
    const e2=await request(app).post("/api/landlord/expenses").set("Cookie",cookie).send({title:"E2",amount:350,propertyId:p.body.property.id});createdExpenseIds.push(e2.body.expense.id);
    const r=await request(app).get("/api/landlord/reports/summary").set("Cookie",cookie);
    assert.equal(r.status,200);
    assert.equal(r.body.invoiceCount,2);
    assert.equal(r.body.totalInvoiceAmount,"3000.00");
    assert.equal(r.body.totalPaidAmount,"1900.00");
    assert.equal(r.body.outstandingAmount,"1100.00");
    assert.equal(r.body.expenseCount,2);
    assert.equal(r.body.totalExpenses,"600.00");
  });
});
