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
const createdEmails:string[]=[];const createdLandlordIds:string[]=[];const createdPropertyIds:string[]=[];const createdExpenseIds:string[]=[];const createdInvoiceIds:string[]=[];const createdCollectionIds:string[]=[];const createdTenantIds:string[]=[];
function extractCookie(res:any){const raw=res.headers["set-cookie"];const list=Array.isArray(raw)?raw:raw?[raw]:[];const s=list.filter((c:string)=>c.startsWith("gorvara_session=")).at(-1);assert.ok(s);return s.split(";")[0];}
async function makeLandlord(label:string){const email=unique(label);const user=await prisma.user.create({data:{email,name:"LL",passwordHash:await hashPassword("Password123!"),role:"LANDLORD"}});createdEmails.push(email);const ll=await prisma.crmLandlord.create({data:{userId:user.id,name:"LL"}});createdLandlordIds.push(ll.id);const login=await request(app).post("/api/auth/login").send({email,password:"Password123!"});return {user,landlord:ll,cookie:extractCookie(login)};}
before(async()=>{await prisma.$connect();});
after(async()=>{
  if(createdCollectionIds.length) await prisma.crmCollection.deleteMany({where:{id:{in:createdCollectionIds}}});
  if(createdInvoiceIds.length) await prisma.crmInvoice.deleteMany({where:{id:{in:createdInvoiceIds}}});
  if(createdExpenseIds.length) await prisma.crmExpense.deleteMany({where:{id:{in:createdExpenseIds}}});
  if(createdTenantIds.length) await prisma.crmTenant.deleteMany({where:{id:{in:createdTenantIds}}});
  if(createdPropertyIds.length) await prisma.crmProperty.deleteMany({where:{id:{in:createdPropertyIds}}});
  if(createdLandlordIds.length) await prisma.crmLandlord.deleteMany({where:{id:{in:createdLandlordIds}}});
  if(createdEmails.length) await prisma.user.deleteMany({where:{email:{in:[...new Set(createdEmails.map(e=>e.toLowerCase()))]}}});
  await prisma.$disconnect();
});
describe("Landlord Part2",()=>{
  it("401 unauth",async()=>{const r=await request(app).get("/api/landlord/expenses");assert.equal(r.status,401);});
  it("create expense",async()=>{
    const {cookie}=await makeLandlord("p2");
    const p=await request(app).post("/api/landlord/properties").set("Cookie",cookie).send({name:"P2"});createdPropertyIds.push(p.body.property.id);
    const e=await request(app).post("/api/landlord/expenses").set("Cookie",cookie).send({title:"E",amount:10,propertyId:p.body.property.id});assert.equal(e.status,201);createdExpenseIds.push(e.body.expense.id);
  });
  it("cross-landlord isolation",async()=>{
    const a=await makeLandlord("p2a");const b=await makeLandlord("p2b");
    const pa=await request(app).post("/api/landlord/properties").set("Cookie",a.cookie).send({name:"PA2"});createdPropertyIds.push(pa.body.property.id);
    const e=await request(app).post("/api/landlord/expenses").set("Cookie",a.cookie).send({title:"E",amount:10,propertyId:pa.body.property.id});createdExpenseIds.push(e.body.expense.id);
    const get=await request(app).get(`/api/landlord/expenses/${e.body.expense.id}`).set("Cookie",b.cookie);assert.equal(get.status,404);
  });
  it("collection updates invoice paid amount and status",async()=>{
    const {cookie}=await makeLandlord("coll");
    const p=await request(app).post("/api/landlord/properties").set("Cookie",cookie).send({name:"PC"});createdPropertyIds.push(p.body.property.id);
    const t=await prisma.crmTenant.create({data:{name:"TC",phone:"1",address:"a",status:"ACTIVE"}});createdTenantIds.push(t.id);
    const inv=await request(app).post("/api/landlord/invoices").set("Cookie",cookie).send({tenantId:t.id,propertyId:p.body.property.id,title:"I",amount:1000,dueDate:"2025-01-01"});createdInvoiceIds.push(inv.body.invoice.id);
    const c=await request(app).post("/api/landlord/collections").set("Cookie",cookie).send({invoiceId:inv.body.invoice.id,amount:400});assert.equal(c.status,201);createdCollectionIds.push(c.body.collection.id);
    const detail=await request(app).get(`/api/landlord/invoices/${inv.body.invoice.id}`).set("Cookie",cookie);assert.equal(detail.body.invoice.paidAmount,"400");assert.equal(detail.body.invoice.status,"PARTIALLY_PAID");
    const c2=await request(app).post("/api/landlord/collections").set("Cookie",cookie).send({invoiceId:inv.body.invoice.id,amount:600});assert.equal(c2.status,201);createdCollectionIds.push(c2.body.collection.id);
    const detail2=await request(app).get(`/api/landlord/invoices/${inv.body.invoice.id}`).set("Cookie",cookie);assert.equal(detail2.body.invoice.paidAmount,"1000");assert.equal(detail2.body.invoice.status,"PAID");
  });
  it("collection rejects overpayment",async()=>{
    const {cookie}=await makeLandlord("over");
    const p=await request(app).post("/api/landlord/properties").set("Cookie",cookie).send({name:"PO"});createdPropertyIds.push(p.body.property.id);
    const t=await prisma.crmTenant.create({data:{name:"TO",phone:"2",address:"b",status:"ACTIVE"}});createdTenantIds.push(t.id);
    const inv=await request(app).post("/api/landlord/invoices").set("Cookie",cookie).send({tenantId:t.id,propertyId:p.body.property.id,title:"I",amount:100,dueDate:"2025-01-01"});createdInvoiceIds.push(inv.body.invoice.id);
    const c=await request(app).post("/api/landlord/collections").set("Cookie",cookie).send({invoiceId:inv.body.invoice.id,amount:150});assert.equal(c.status,400);
  });
});
