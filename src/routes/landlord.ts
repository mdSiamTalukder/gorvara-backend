import { Router } from "express";
import { prisma } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import {
  canTransitionApplicationStatus,
  isApplicationStatus,
} from "../lib/applicationStatus.js";

export const landlordRouter = Router();

async function resolveOwnLandlord(userId: string) {
  return prisma.crmLandlord.findUnique({ where: { userId } });
}

function toMoneyString(value: unknown): string {
  if (value === null || value === undefined) return "0.00";
  const n = typeof value === "number" ? value : Number(String(value));
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(2);
}

landlordRouter.get("/dashboard", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });

    const propertyIds = (await prisma.crmProperty.findMany({ where: { ownerId: landlord.id }, select: { id: true } })).map((p) => p.id);
    const [totalProperties, totalUnits, occupiedUnits, vacantUnits, totalTenants, pendingApplications, activeLeases] = await Promise.all([
      prisma.crmProperty.count({ where: { ownerId: landlord.id } }),
      prisma.crmUnit.count({ where: { property: { ownerId: landlord.id } } }),
      prisma.crmUnit.count({ where: { property: { ownerId: landlord.id }, status: "OCCUPIED" } }),
      prisma.crmUnit.count({ where: { property: { ownerId: landlord.id }, status: "AVAILABLE" } }),
      prisma.crmTenant.count({ where: { leases: { some: { property: { ownerId: landlord.id } } } } }),
      prisma.crmRentalApplication.count({ where: { property: { ownerId: landlord.id }, status: { in: ["DRAFT", "SUBMITTED", "UNDER_REVIEW"] } } }),
      prisma.crmLease.count({ where: { property: { ownerId: landlord.id }, status: "ACTIVE" } }),
    ]);

    res.status(200).json({
      totalProperties,
      totalUnits,
      occupiedUnits,
      vacantUnits,
      totalTenants,
      pendingApplications,
      activeLeases,
      propertyIds,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Properties
landlordRouter.get("/properties", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const properties = await prisma.crmProperty.findMany({ where: { ownerId: landlord.id }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ properties, total: properties.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.get("/properties/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const property = await prisma.crmProperty.findFirst({ where: { id: String(req.params.id), ownerId: landlord.id } });
    if (!property) return res.status(404).json({ error: "Property not found" });
    res.status(200).json({ property });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.post("/properties", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return res.status(400).json({ error: "Validation failed", details: ["name is required"] });
    const property = await prisma.crmProperty.create({
      data: {
        ownerId: landlord.id,
        name,
        type: typeof body.type === "string" ? body.type : null,
        address: typeof body.address === "string" ? body.address : null,
        city: typeof body.city === "string" ? body.city : null,
        country: typeof body.country === "string" ? body.country : null,
        description: typeof body.description === "string" ? body.description : null,
        totalUnits: typeof body.totalUnits === "number" ? body.totalUnits : 0,
        isActive: typeof body.isActive === "boolean" ? body.isActive : true,
      },
    });
    res.status(201).json({ property });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.patch("/properties/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmProperty.findFirst({ where: { id: String(req.params.id), ownerId: landlord.id } });
    if (!existing) return res.status(404).json({ error: "Property not found" });
    const body = req.body as Record<string, unknown>;
    const property = await prisma.crmProperty.update({
      where: { id: existing.id },
      data: {
        ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
        ...(typeof body.type === "string" ? { type: body.type } : {}),
        ...(typeof body.address === "string" ? { address: body.address } : {}),
        ...(typeof body.city === "string" ? { city: body.city } : {}),
        ...(typeof body.country === "string" ? { country: body.country } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        ...(typeof body.totalUnits === "number" ? { totalUnits: body.totalUnits } : {}),
        ...(typeof body.isActive === "boolean" ? { isActive: body.isActive } : {}),
      },
    });
    res.status(200).json({ property });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.delete("/properties/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmProperty.findFirst({ where: { id: String(req.params.id), ownerId: landlord.id } });
    if (!existing) return res.status(404).json({ error: "Property not found" });
    const [unitCount, leaseCount] = await Promise.all([
      prisma.crmUnit.count({ where: { propertyId: existing.id } }),
      prisma.crmLease.count({ where: { propertyId: existing.id } }),
    ]);
    if (unitCount > 0 || leaseCount > 0) return res.status(409).json({ error: "Property has related records" });
    await prisma.crmProperty.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Units
landlordRouter.get("/units", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const units = await prisma.crmUnit.findMany({ where: { property: { ownerId: landlord.id } }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ units, total: units.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.get("/units/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const unit = await prisma.crmUnit.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!unit) return res.status(404).json({ error: "Unit not found" });
    res.status(200).json({ unit });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.post("/units", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const rent = typeof body.rent === "number" ? body.rent : Number(body.rent);
    if (!propertyId || !name || !Number.isFinite(rent)) return res.status(400).json({ error: "Validation failed", details: ["propertyId, name, rent required"] });
    const property = await prisma.crmProperty.findFirst({ where: { id: propertyId, ownerId: landlord.id } });
    if (!property) return res.status(404).json({ error: "Property not found" });
    const unit = await prisma.crmUnit.create({
      data: {
        propertyId,
        name,
        floor: typeof body.floor === "string" ? body.floor : null,
        bedrooms: typeof body.bedrooms === "number" ? body.bedrooms : null,
        bathrooms: typeof body.bathrooms === "number" ? body.bathrooms : null,
        area: typeof body.area === "number" ? body.area : null,
        rent,
        status: typeof body.status === "string" ? (body.status as any) : "AVAILABLE",
      },
    });
    res.status(201).json({ unit });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.patch("/units/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmUnit.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Unit not found" });
    const body = req.body as Record<string, unknown>;
    const unit = await prisma.crmUnit.update({
      where: { id: existing.id },
      data: {
        ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
        ...(typeof body.floor === "string" ? { floor: body.floor } : {}),
        ...(typeof body.bedrooms === "number" ? { bedrooms: body.bedrooms } : {}),
        ...(typeof body.bathrooms === "number" ? { bathrooms: body.bathrooms } : {}),
        ...(typeof body.area === "number" ? { area: body.area } : {}),
        ...(body.rent !== undefined ? { rent: Number(body.rent) } : {}),
        ...(typeof body.status === "string" ? { status: body.status as any } : {}),
      },
    });
    res.status(200).json({ unit });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.delete("/units/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmUnit.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Unit not found" });
    const [leaseCount, appCount, tenantCount] = await Promise.all([
      prisma.crmLease.count({ where: { unitId: existing.id } }),
      prisma.crmRentalApplication.count({ where: { unitId: existing.id } }),
      prisma.crmTenant.count({ where: { unitId: existing.id } }),
    ]);
    if (leaseCount > 0 || appCount > 0 || tenantCount > 0) return res.status(409).json({ error: "Unit has related records" });
    await prisma.crmUnit.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Tenants
landlordRouter.get("/tenants", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const tenants = await prisma.crmTenant.findMany({
      where: { leases: { some: { property: { ownerId: landlord.id } } } },
      include: { leases: { where: { property: { ownerId: landlord.id } }, include: { property: true, unit: true } } },
    });
    res.status(200).json({ tenants, total: tenants.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.get("/tenants/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const tenant = await prisma.crmTenant.findFirst({
      where: { id: String(req.params.id), leases: { some: { property: { ownerId: landlord.id } } } },
      include: { leases: { where: { property: { ownerId: landlord.id } }, include: { property: true, unit: true } } },
    });
    if (!tenant) return res.status(404).json({ error: "Tenant not found" });
    res.status(200).json({ tenant });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Applications
landlordRouter.get("/applications", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const status =
      typeof req.query.status === "string" && req.query.status.length > 0
        ? req.query.status
        : undefined;

    const where: Record<string, unknown> = { property: { ownerId: landlord.id } };
    if (status) where.status = status;

    const [applications, total] = await Promise.all([
      prisma.crmRentalApplication.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmRentalApplication.count({ where }),
    ]);

    res.status(200).json({
      applications,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.get("/applications/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const application = await prisma.crmRentalApplication.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!application) return res.status(404).json({ error: "Application not found" });
    res.status(200).json({ application });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.patch("/applications/:id/status", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmRentalApplication.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Application not found" });
    const status = (req.body as any)?.status;
    if (typeof status !== "string" || !isApplicationStatus(status)) return res.status(400).json({ error: "Validation failed", details: ["status is invalid"] });
    if (!canTransitionApplicationStatus(existing.status, status)) {
      return res.status(409).json({
        error: "Invalid status transition",
        details: [`status cannot be changed from ${existing.status} to ${status}`],
      });
    }
    const application = await prisma.crmRentalApplication.update({
      where: { id: existing.id },
      data: {
        status: status as any,
        ...(status === "SUBMITTED" && existing.submittedAt === null
          ? { submittedAt: new Date() }
          : {}),
      },
    });
    res.status(200).json({ application });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Leases
landlordRouter.get("/leases", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const leases = await prisma.crmLease.findMany({ where: { property: { ownerId: landlord.id } }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ leases, total: leases.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.get("/leases/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const lease = await prisma.crmLease.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!lease) return res.status(404).json({ error: "Lease not found" });
    res.status(200).json({ lease });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.post("/leases", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const tenantId = typeof body.tenantId === "string" ? body.tenantId : "";
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    const unitId = typeof body.unitId === "string" ? body.unitId : "";
    const startDate = typeof body.startDate === "string" ? new Date(body.startDate) : null;
    const monthlyRent = body.monthlyRent !== undefined ? Number(body.monthlyRent) : NaN;
    if (!tenantId || !propertyId || !unitId || !startDate || Number.isNaN(startDate.getTime()) || !Number.isFinite(monthlyRent)) {
      return res.status(400).json({ error: "Validation failed", details: ["tenantId, propertyId, unitId, startDate, monthlyRent required"] });
    }
    const [tenant, property, unit] = await Promise.all([
      prisma.crmTenant.findUnique({ where: { id: tenantId } }),
      prisma.crmProperty.findFirst({ where: { id: propertyId, ownerId: landlord.id } }),
      prisma.crmUnit.findFirst({ where: { id: unitId, property: { ownerId: landlord.id } } }),
    ]);
    if (!tenant || !property || !unit) return res.status(400).json({ error: "Validation failed", details: ["invalid relation ids"] });
    const lease = await prisma.crmLease.create({
      data: {
        tenantId,
        propertyId,
        unitId,
        startDate,
        endDate: typeof body.endDate === "string" ? new Date(body.endDate) : null,
        monthlyRent,
        deposit: body.deposit !== undefined ? Number(body.deposit) : 0,
        status: typeof body.status === "string" ? (body.status as any) : "DRAFT",
        notes: typeof body.notes === "string" ? body.notes : null,
      },
    });
    res.status(201).json({ lease });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.patch("/leases/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmLease.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Lease not found" });
    const body = req.body as Record<string, unknown>;
    const lease = await prisma.crmLease.update({
      where: { id: existing.id },
      data: {
        ...(typeof body.status === "string" ? { status: body.status as any } : {}),
        ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
        ...(body.endDate !== undefined ? { endDate: body.endDate === null ? null : new Date(String(body.endDate)) } : {}),
        ...(body.monthlyRent !== undefined ? { monthlyRent: Number(body.monthlyRent) } : {}),
        ...(body.deposit !== undefined ? { deposit: Number(body.deposit) } : {}),
      },
    });
    res.status(200).json({ lease });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

landlordRouter.post("/leases/:id/terminate", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmLease.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Lease not found" });
    const lease = await prisma.crmLease.update({ where: { id: existing.id }, data: { status: "TERMINATED" } });
    res.status(200).json({ lease });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Lease templates
landlordRouter.get("/lease-templates", requireAuth, requireRole("LANDLORD"), async (_req, res) => {
  const items = await prisma.crmLeaseTemplate.findMany({ where: { isActive: true }, orderBy: { createdAt: "desc" } });
  res.status(200).json({ templates: items, total: items.length });
});

landlordRouter.get("/lease-templates/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const template = await prisma.crmLeaseTemplate.findFirst({ where: { id: String(req.params.id), createdBy: req.user.id } });
    if (!template) return res.status(404).json({ error: "Lease template not found" });
    res.status(200).json({ template });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

landlordRouter.post("/lease-templates", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const content = typeof body.content === "string" ? body.content.trim() : "";
    const leaseDuration = typeof body.leaseDuration === "number" ? body.leaseDuration : NaN;
    const description = typeof body.description === "string" ? body.description : null;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : true;
    if (!name || !content || !Number.isFinite(leaseDuration) || leaseDuration < 1) {
      return res.status(400).json({ error: "Validation failed", details: ["name, content, and leaseDuration (>=1) are required"] });
    }
    const template = await prisma.crmLeaseTemplate.create({
      data: {
        name,
        content,
        leaseDuration,
        description,
        isActive,
        createdBy: req.user.id,
      },
    });
    res.status(201).json({ template });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

landlordRouter.patch("/lease-templates/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmLeaseTemplate.findFirst({ where: { id: String(req.params.id), createdBy: req.user.id } });
    if (!existing) return res.status(404).json({ error: "Lease template not found" });
    const body = req.body as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (typeof body.name === "string") data.name = body.name.trim();
    if (typeof body.content === "string") data.content = body.content.trim();
    if (typeof body.description === "string") data.description = body.description;
    if (typeof body.leaseDuration === "number") {
      if (!Number.isFinite(body.leaseDuration) || body.leaseDuration < 1) {
        return res.status(400).json({ error: "Validation failed", details: ["leaseDuration must be >= 1"] });
      }
      data.leaseDuration = body.leaseDuration;
    }
    if (typeof body.isActive === "boolean") data.isActive = body.isActive;
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: "Validation failed", details: ["at least one field to update is required"] });
    }
    const template = await prisma.crmLeaseTemplate.update({
      where: { id: existing.id },
      data,
    });
    res.status(200).json({ template });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

landlordRouter.delete("/lease-templates/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmLeaseTemplate.findFirst({ where: { id: String(req.params.id), createdBy: req.user.id } });
    if (!existing) return res.status(404).json({ error: "Lease template not found" });
    await prisma.crmLeaseTemplate.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Invoices
landlordRouter.get("/invoices", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const invoices = await prisma.crmInvoice.findMany({ where: { property: { ownerId: landlord.id } }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ invoices, total: invoices.length });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

landlordRouter.get("/invoices/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const invoice = await prisma.crmInvoice.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    res.status(200).json({ invoice });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Expenses
landlordRouter.get("/expenses", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const expenses = await prisma.crmExpense.findMany({ where: { property: { ownerId: landlord.id } }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ expenses, total: expenses.length });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

landlordRouter.post("/expenses", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const amount = body.amount !== undefined ? Number(body.amount) : NaN;
    if (!title || !Number.isFinite(amount)) return res.status(400).json({ error: "Validation failed" });
    let propertyId: string | null = null;
    if (typeof body.propertyId === "string" && body.propertyId) {
      const p = await prisma.crmProperty.findFirst({ where: { id: body.propertyId, ownerId: landlord.id } });
      if (!p) return res.status(400).json({ error: "Validation failed", details: ["propertyId invalid"] });
      propertyId = body.propertyId;
    }
    const expense = await prisma.crmExpense.create({
      data: {
        createdById: req.user.id,
        title,
        description: typeof body.description === "string" ? body.description : null,
        category: typeof body.category === "string" ? (body.category as any) : "OTHER",
        amount,
        expenseDate: typeof body.expenseDate === "string" ? new Date(body.expenseDate) : new Date(),
        status: typeof body.status === "string" ? (body.status as any) : "PENDING",
        receiptUrl: typeof body.receiptUrl === "string" ? body.receiptUrl : null,
        notes: typeof body.notes === "string" ? body.notes : null,
        propertyId,
      },
    });
    res.status(201).json({ expense });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Collections
landlordRouter.get("/collections", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const collections = await prisma.crmCollection.findMany({ where: { invoice: { property: { ownerId: landlord.id } } }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ collections, total: collections.length });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Documents (landlord-accessible via tenants under owned properties)
landlordRouter.get("/documents", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const docs = await prisma.crmDocument.findMany({ where: { tenant: { leases: { some: { property: { ownerId: landlord.id } } } } }, orderBy: { createdAt: "desc" } });
    res.status(200).json({ documents: docs, total: docs.length });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Expense update/delete
landlordRouter.patch("/expenses/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmExpense.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Expense not found" });
    const body = req.body as Record<string, unknown>;
    const expense = await prisma.crmExpense.update({
      where: { id: existing.id },
      data: {
        ...(typeof body.title === "string" ? { title: body.title.trim() } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        ...(typeof body.category === "string" ? { category: body.category as any } : {}),
        ...(body.amount !== undefined ? { amount: Number(body.amount) } : {}),
        ...(typeof body.expenseDate === "string" ? { expenseDate: new Date(body.expenseDate) } : {}),
        ...(typeof body.status === "string" ? { status: body.status as any } : {}),
        ...(typeof body.receiptUrl === "string" ? { receiptUrl: body.receiptUrl } : {}),
        ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
      },
    });
    res.status(200).json({ expense });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

landlordRouter.delete("/expenses/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const existing = await prisma.crmExpense.findFirst({ where: { id: String(req.params.id), property: { ownerId: landlord.id } } });
    if (!existing) return res.status(404).json({ error: "Expense not found" });
    await prisma.crmExpense.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Invoice create
landlordRouter.post("/invoices", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const tenantId = typeof body.tenantId === "string" ? body.tenantId : "";
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const amount = body.amount !== undefined ? Number(body.amount) : NaN;
    const dueDate = typeof body.dueDate === "string" ? new Date(body.dueDate) : null;
    if (!tenantId || !propertyId || !title || !Number.isFinite(amount) || !dueDate || Number.isNaN(dueDate.getTime())) {
      return res.status(400).json({ error: "Validation failed" });
    }
    const [tenant, property] = await Promise.all([
      prisma.crmTenant.findUnique({ where: { id: tenantId } }),
      prisma.crmProperty.findFirst({ where: { id: propertyId, ownerId: landlord.id } }),
    ]);
    if (!tenant || !property) return res.status(400).json({ error: "Validation failed", details: ["invalid relation ids"] });
    const invoice = await prisma.crmInvoice.create({
      data: {
        invoiceNumber: `INV-${Date.now()}`,
        tenantId,
        propertyId,
        leaseId: typeof body.leaseId === "string" ? body.leaseId : null,
        title,
        description: typeof body.description === "string" ? body.description : null,
        amount,
        dueDate,
        notes: typeof body.notes === "string" ? body.notes : null,
      },
    });
    res.status(201).json({ invoice });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Payments list
landlordRouter.get("/payments", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === "string" && req.query.status.length > 0 ? req.query.status : undefined;
    const method = typeof req.query.method === "string" && req.query.method.length > 0 ? req.query.method : undefined;
    const fromDateRaw = typeof req.query.fromDate === "string" ? req.query.fromDate : undefined;
    const toDateRaw = typeof req.query.toDate === "string" ? req.query.toDate : undefined;

    const where: Record<string, unknown> = {
      invoice: { property: { ownerId: landlord.id } },
    };
    if (status) where.status = status;
    if (method) where.method = method;
    const paidAtFilter: Record<string, unknown> = {};
    if (fromDateRaw) {
      const fromDate = new Date(fromDateRaw);
      if (!Number.isNaN(fromDate.getTime())) paidAtFilter.gte = fromDate;
    }
    if (toDateRaw) {
      const toDate = new Date(toDateRaw);
      if (!Number.isNaN(toDate.getTime())) paidAtFilter.lte = toDate;
    }
    if (Object.keys(paidAtFilter).length > 0) where.paidAt = paidAtFilter;

    const [payments, total] = await Promise.all([
      prisma.crmPayment.findMany({
        where,
        orderBy: { paidAt: "desc" },
        skip,
        take: limit,
        include: {
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
              title: true,
              propertyId: true,
              tenantId: true,
              property: {
                select: {
                  id: true,
                  name: true,
                  address: true,
                  city: true,
                },
              },
              tenant: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                  email: true,
                },
              },
            },
          },
        },
      }),
      prisma.crmPayment.count({ where }),
    ]);

    const items = payments.map((p) => ({
      id: p.id,
      invoiceId: p.invoiceId,
      invoiceNumber: p.invoice.invoiceNumber,
      invoiceTitle: p.invoice.title,
      amount: toMoneyString(p.amount),
      method: String(p.method),
      status: String(p.status),
      transactionId: p.transactionId,
      reference: p.reference,
      paidAt: p.paidAt,
      notes: p.notes,
      createdAt: p.createdAt,
      tenant: {
        id: p.invoice.tenant.id,
        name: p.invoice.tenant.name,
        phone: p.invoice.tenant.phone,
        email: p.invoice.tenant.email,
      },
      property: {
        id: p.invoice.property.id,
        name: p.invoice.property.name,
        address: p.invoice.property.address,
        city: p.invoice.property.city,
      },
    }));

    res.status(200).json({
      payments: items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Collections create
landlordRouter.post("/collections", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const body = req.body as Record<string, unknown>;
    const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : "";
    const amount = body.amount !== undefined ? Number(body.amount) : NaN;
    if (!invoiceId || !Number.isFinite(amount)) return res.status(400).json({ error: "Validation failed" });
    let collection;
    try {
      collection = await prisma.$transaction(async (tx) => {
        const invoice = await tx.crmInvoice.findFirst({ where: { id: invoiceId, property: { ownerId: landlord.id } } });
        if (!invoice) throw new Error("NOT_FOUND");
        const remaining = Number(invoice.amount) - Number(invoice.paidAmount);
        if (amount > remaining + 0.0001) throw new Error("OVERPAYMENT");
        const created = await tx.crmCollection.create({
          data: {
            invoiceId,
            collectedById: req.user!.id,
            amount,
            reference: typeof body.reference === "string" ? body.reference : null,
            notes: typeof body.notes === "string" ? body.notes : null,
          },
        });
        const newPaid = Number(invoice.paidAmount) + amount;
        let status: "UNPAID" | "PARTIALLY_PAID" | "PAID" = "UNPAID";
        if (newPaid >= Number(invoice.amount) - 0.0001) status = "PAID";
        else if (newPaid > 0) status = "PARTIALLY_PAID";
        await tx.crmInvoice.update({
          where: { id: invoice.id },
          data: { paidAmount: newPaid, status },
        });
        return created;
      });
    } catch (err) {
      if (err instanceof Error && err.message === "NOT_FOUND") {
        res.status(404).json({ error: "Invoice not found" });
        return;
      }
      if (err instanceof Error && err.message === "OVERPAYMENT") {
        res.status(400).json({ error: "Validation failed", details: ["amount exceeds remaining balance"] });
        return;
      }
      throw err;
    }
    res.status(201).json({ collection });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Document detail
landlordRouter.get("/documents/:id", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const doc = await prisma.crmDocument.findFirst({ where: { id: String(req.params.id), tenant: { leases: { some: { property: { ownerId: landlord.id } } } } } });
    if (!doc) return res.status(404).json({ error: "Document not found" });
    res.status(200).json({ document: doc });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});

// Reports (landlord-scoped summary)
landlordRouter.get("/reports/summary", requireAuth, requireRole("LANDLORD"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    const landlord = await resolveOwnLandlord(req.user.id);
    if (!landlord) return res.status(403).json({ error: "Landlord profile not linked" });
    const [properties, units, occupied, invoices, expenses] = await Promise.all([
      prisma.crmProperty.count({ where: { ownerId: landlord.id } }),
      prisma.crmUnit.count({ where: { property: { ownerId: landlord.id } } }),
      prisma.crmUnit.count({ where: { property: { ownerId: landlord.id }, status: "OCCUPIED" } }),
      prisma.crmInvoice.findMany({ where: { property: { ownerId: landlord.id } }, select: { amount: true, paidAmount: true } }),
      prisma.crmExpense.findMany({ where: { property: { ownerId: landlord.id } }, select: { amount: true } }),
    ]);
    const totalInvoiceAmount = invoices.reduce((s, i) => s + Number(i.amount), 0);
    const totalPaidAmount = invoices.reduce((s, i) => s + Number(i.paidAmount), 0);
    const totalExpenses = expenses.reduce((s, e) => s + Number(e.amount), 0);
    res.status(200).json({
      properties,
      units,
      occupiedUnits: occupied,
      invoiceCount: invoices.length,
      totalInvoiceAmount: totalInvoiceAmount.toFixed(2),
      totalPaidAmount: totalPaidAmount.toFixed(2),
      outstandingAmount: (totalInvoiceAmount - totalPaidAmount).toFixed(2),
      expenseCount: expenses.length,
      totalExpenses: totalExpenses.toFixed(2),
    });
  } catch { res.status(500).json({ error: "Internal server error" }); }
});
