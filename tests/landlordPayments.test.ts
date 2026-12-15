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
const createdEmails:string[]=[];const createdLandlordIds:string[]=[];const createdPropertyIds:string[]=[];const createdInvoiceIds:string[]=[];const createdPaymentIds:string[]=[];const createdTenantIds:string[]=[];
function extractCookie(res:any){const raw=res.headers["set-cookie"];const list=Array.isArray(raw)?raw:raw?[raw]:[];const s=list.filter((c:string)=>c.startsWith("gorvara_session=")).at(-1);assert.ok(s);return s.split(";")[0];}
async function makeLandlord(label:string,role:string="LANDLORD"){const email=unique(label);const user=await prisma.user.create({data:{email,name:"LL",passwordHash:await hashPassword("Password123!"),role:role as any}});createdEmails.push(email);const ll=await prisma.crmLandlord.create({data:{userId:user.id,name:"LL"}});createdLandlordIds.push(ll.id);const login=await request(app).post("/api/auth/login").send({email,password:"Password123!"});return {user,landlord:ll,cookie:extractCookie(login)};}
before(async()=>{await prisma.$connect();});
after(async()=>{
  if(createdPaymentIds.length) await prisma.crmPayment.deleteMany({where:{id:{in:createdPaymentIds}}});
  if(createdInvoiceIds.length) await prisma.crmInvoice.deleteMany({where:{id:{in:createdInvoiceIds}}});
  if(createdTenantIds.length) await prisma.crmTenant.deleteMany({where:{id:{in:createdTenantIds}}});
  if(createdPropertyIds.length) await prisma.crmProperty.deleteMany({where:{id:{in:createdPropertyIds}}});
  if(createdLandlordIds.length) await prisma.crmLandlord.deleteMany({where:{id:{in:createdLandlordIds}}});
  if(createdEmails.length) await prisma.user.deleteMany({where:{email:{in:[...new Set(createdEmails.map(e=>e.toLowerCase()))]}}});
  await prisma.$disconnect();
});

describe("Landlord Payments API",()=>{
  it("GET /api/landlord/payments — unauthenticated → 401",async()=>{
    const res=await request(app).get("/api/landlord/payments");
    assert.equal(res.status,401);
  });

  it("GET /api/landlord/payments — non-LANDLORD → 403",async()=>{
    const {cookie}=await makeLandlord("tenant","TENANT");
    const res=await request(app).get("/api/landlord/payments").set("Cookie",cookie);
    assert.equal(res.status,403);
  });

  it("GET /api/landlord/payments — empty list → 200",async()=>{
    const {cookie}=await makeLandlord("empty");
    const res=await request(app).get("/api/landlord/payments").set("Cookie",cookie);
    assert.equal(res.status,200);
    assert.equal(res.body.payments.length,0);
    assert.equal(res.body.total,0);
    assert.equal(res.body.page,1);
    assert.equal(res.body.limit,20);
  });

  it("GET /api/landlord/payments — successful list with pagination",async()=>{
    const {cookie}=await makeLandlord("pay");
    const p=await request(app).post("/api/landlord/properties").set("Cookie",cookie).send({name:"PP"});createdPropertyIds.push(p.body.property.id);
    const t=await prisma.crmTenant.create({data:{name:"TP",phone:"1",address:"a",status:"ACTIVE"}});createdTenantIds.push(t.id);
    const inv=await request(app).post("/api/landlord/invoices").set("Cookie",cookie).send({tenantId:t.id,propertyId:p.body.property.id,title:"Inv",amount:1000,dueDate:"2025-01-01"});createdInvoiceIds.push(inv.body.invoice.id);

    // Create two payments directly via prisma (no endpoint exists yet for payment creation)
    const pay1=await prisma.crmPayment.create({data:{invoiceId:inv.body.invoice.id,amount:400,method:"BANK_TRANSFER",status:"COMPLETED",transactionId:"tx1",reference:"ref1",paidAt:new Date("2025-01-10")}});
    const pay2=await prisma.crmPayment.create({data:{invoiceId:inv.body.invoice.id,amount:600,method:"MOBILE_BANKING",status:"COMPLETED",transactionId:"tx2",reference:"ref2",paidAt:new Date("2025-01-11")}});
    createdPaymentIds.push(pay1.id,pay2.id);

    const res=await request(app).get("/api/landlord/payments").set("Cookie",cookie);
    assert.equal(res.status,200,JSON.stringify(res.body));
    assert.equal(res.body.total,2);
    assert.equal(res.body.payments.length,2);
    assert.ok(res.body.payments[0].id);
    assert.equal(res.body.payments[0].invoiceId,inv.body.invoice.id);
    assert.equal(res.body.payments[0].invoiceNumber,inv.body.invoice.invoiceNumber);
    assert.equal(res.body.payments[0].method,"MOBILE_BANKING");
    assert.equal(res.body.payments[0].status,"COMPLETED");
    assert.equal(res.body.payments[0].tenant.name,"TP");
    assert.equal(res.body.payments[0].property.name,"PP");

    // Pagination: limit=1
    const page1=await request(app).get("/api/landlord/payments?page=1&limit=1").set("Cookie",cookie);
    assert.equal(page1.status,200);
    assert.equal(page1.body.payments.length,1);
    assert.equal(page1.body.total,2);
    assert.equal(page1.body.totalPages,2);

    // Filter by status
    const comp=await request(app).get("/api/landlord/payments?status=COMPLETED").set("Cookie",cookie);
    assert.equal(comp.status,200);
    assert.equal(comp.body.total,2);

    // Filter by method
    const mb=await request(app).get("/api/landlord/payments?method=MOBILE_BANKING").set("Cookie",cookie);
    assert.equal(mb.status,200);
    assert.equal(mb.body.total,1);
    assert.equal(mb.body.payments[0].method,"MOBILE_BANKING");
  });

  it("GET /api/landlord/payments — cross-landlord isolation",async()=>{
    const a=await makeLandlord("isoa");const b=await makeLandlord("isob");
    const pa=await request(app).post("/api/landlord/properties").set("Cookie",a.cookie).send({name:"PA"});createdPropertyIds.push(pa.body.property.id);
    const pb=await request(app).post("/api/landlord/properties").set("Cookie",b.cookie).send({name:"PB"});createdPropertyIds.push(pb.body.property.id);
    const ta=await prisma.crmTenant.create({data:{name:"TA",phone:"1",address:"a",status:"ACTIVE"}});createdTenantIds.push(ta.id);
    const tb=await prisma.crmTenant.create({data:{name:"TB",phone:"2",address:"b",status:"ACTIVE"}});createdTenantIds.push(tb.id);
    const invA=await request(app).post("/api/landlord/invoices").set("Cookie",a.cookie).send({tenantId:ta.id,propertyId:pa.body.property.id,title:"IA",amount:100,dueDate:"2025-01-01"});createdInvoiceIds.push(invA.body.invoice.id);
    const invB=await request(app).post("/api/landlord/invoices").set("Cookie",b.cookie).send({tenantId:tb.id,propertyId:pb.body.property.id,title:"IB",amount:200,dueDate:"2025-01-01"});createdInvoiceIds.push(invB.body.invoice.id);

    const payA=await prisma.crmPayment.create({data:{invoiceId:invA.body.invoice.id,amount:100,method:"CASH",status:"COMPLETED",paidAt:new Date()}});
    const payB=await prisma.crmPayment.create({data:{invoiceId:invB.body.invoice.id,amount:200,method:"CASH",status:"COMPLETED",paidAt:new Date()}});
    createdPaymentIds.push(payA.id,payB.id);

    const resA=await request(app).get("/api/landlord/payments").set("Cookie",a.cookie);
    assert.equal(resA.status,200);
    assert.equal(resA.body.total,1);
    assert.equal(resA.body.payments[0].invoiceId,invA.body.invoice.id);

    const resB=await request(app).get("/api/landlord/payments").set("Cookie",b.cookie);
    assert.equal(resB.status,200);
    assert.equal(resB.body.total,1);
    assert.equal(resB.body.payments[0].invoiceId,invB.body.invoice.id);
  });
});
