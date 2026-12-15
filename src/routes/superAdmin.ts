import { Router } from "express";
import { prisma } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { hashPassword } from "../lib/password.js";
import { createUserWithCrmProfile } from "../lib/register.js";
import { toSafeUser } from "../lib/safeUser.js";
import type { AuthRole } from "../lib/validate.js";

export const superAdminRouter = Router();

function toMoneyString(value: unknown): string {
  if (value === null || value === undefined) return "0.00";
  return Number(value).toFixed(2);
}

function getRouteId(req: any, res: any): string | null {
  const id = req.params?.id;
  if (typeof id !== "string" || id.length === 0) {
    res.status(400).json({ error: "Invalid ID parameter" });
    return null;
  }
  return id;
}

// ==========================================
// ROLES
// ==========================================

// GET /api/super-admin/roles — List all roles with user counts
superAdminRouter.get("/roles", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  try {
    const roles = ["ADMIN", "LANDLORD", "TENANT", "STAFF"] as const;
    const roleList = await Promise.all(
      roles.map(async (role) => {
        const count = await prisma.user.count({ where: { role } });
        return { role, count };
      })
    );
    res.status(200).json({ roles: roleList });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// USERS
// ==========================================

// GET /api/super-admin/users — List all users with pagination and filters
superAdminRouter.get("/users", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const role = typeof req.query.role === "string" ? req.query.role : undefined;
    const isActive =
      typeof req.query.isActive === "string" ? req.query.isActive === "true" : undefined;
    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (role) where.role = role;
    if (isActive !== undefined) where.isActive = isActive;
    if (search) {
      where.OR = [
        { email: { contains: search, mode: "insensitive" } },
        { name: { contains: search, mode: "insensitive" } },
      ];
    }

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);

    res.status(200).json({
      users: users.map((u) => toSafeUser(u)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/users/:id — User detail with linked CRM profile
superAdminRouter.get("/users/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const user = await prisma.user.findUnique({
      where: { id },
      include: {
        landlord: { select: { id: true, name: true, email: true, phone: true, address: true } },
        staff: { select: { id: true, name: true, email: true, phone: true, position: true } },
        tenant: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            status: true,
            unit: { select: { id: true, name: true, propertyId: true } },
          },
        },
      },
    });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    res.status(200).json({ user: toSafeUser(user) });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/users/:id — Update user (name, email, isActive). Role changes not supported.
superAdminRouter.patch("/users/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : undefined;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : undefined;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : undefined;

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (email && email !== user.email) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return res.status(409).json({ error: "Email already in use" });
      }
    }

    if (isActive === false && user.role === "ADMIN") {
      const adminCount = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
      if (adminCount <= 1) {
        return res
          .status(409)
          .json({ error: "Cannot deactivate the last active ADMIN user" });
      }
    }

    const updateData: Record<string, unknown> = {};
    if (name) updateData.name = name;
    if (email) updateData.email = email;
    if (isActive !== undefined) updateData.isActive = isActive;

    let updated = user;
    if (Object.keys(updateData).length > 0) {
      updated = await prisma.user.update({
        where: { id },
        data: updateData,
      });
    }

    res.status(200).json({ user: toSafeUser(updated) });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// USER MANAGEMENT — CREATE / STATUS / ROLE / DELETE / ACTIVITY
// ==========================================

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_ROLES: AuthRole[] = ["ADMIN", "LANDLORD", "TENANT", "STAFF"];

// POST /api/super-admin/users — Create a new user
superAdminRouter.post("/users", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const role = typeof body.role === "string" ? body.role : "STAFF";
    const phone = typeof body.phone === "string" ? body.phone.trim() : undefined;

    const errors: string[] = [];
    if (!email) errors.push("email is required");
    else if (!EMAIL_RE.test(email)) errors.push("email is invalid");
    if (!name) errors.push("name is required");
    else if (name.length < 2 || name.length > 100) errors.push("name must be between 2 and 100 characters");
    if (!password) errors.push("password is required");
    else if (password.length < 8) errors.push("password must be at least 8 characters");
    else if (password.length > 128) errors.push("password must be at most 128 characters");
    if (!ALLOWED_ROLES.includes(role as AuthRole)) errors.push("role is invalid");
    if (role === "TENANT" && (!phone || phone.length < 5 || phone.length > 30)) {
      errors.push("phone is required for TENANT role and must be between 5 and 30 characters");
    }

    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: "Email already in use" });
    }

    const passwordHash = await hashPassword(password);
    const user = await createUserWithCrmProfile({
      email,
      name,
      passwordHash,
      role: role as AuthRole,
      ...(phone ? { phone } : {}),
    });

    const refreshed = await prisma.user.findUnique({
      where: { id: user.id },
      include: {
        landlord: { select: { id: true, name: true, email: true, phone: true, address: true } },
        staff: { select: { id: true, name: true, email: true, phone: true, position: true } },
        tenant: {
          select: {
            id: true, name: true, email: true, phone: true, status: true,
            unit: { select: { id: true, name: true, propertyId: true } },
          },
        },
      },
    });

    res.status(201).json({ user: toSafeUser(refreshed ?? user) });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/users/:id/status — Activate or deactivate a user
superAdminRouter.patch("/users/:id/status", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : undefined;
    if (isActive === undefined) {
      return res.status(400).json({ error: "Validation failed", details: ["isActive is required"] });
    }

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (isActive === false && user.role === "ADMIN") {
      const activeAdminCount = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
      if (activeAdminCount <= 1) {
        return res.status(409).json({ error: "Cannot deactivate the last active ADMIN user" });
      }

      if (req.user?.id === id) {
        return res.status(409).json({ error: "Cannot deactivate yourself (last active ADMIN)" });
      }
    }

    const updated = await prisma.user.update({
      where: { id },
      data: { isActive },
    });

    res.status(200).json({ user: toSafeUser(updated) });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/users/:id/role — Change a user's role
superAdminRouter.patch("/users/:id/role", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const role = typeof body.role === "string" ? body.role : undefined;
    if (!role || !ALLOWED_ROLES.includes(role as AuthRole)) {
      return res.status(400).json({ error: "Validation failed", details: ["role is required and must be ADMIN, LANDLORD, TENANT, or STAFF"] });
    }

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (user.role === "ADMIN" && role !== "ADMIN") {
      const activeAdminCount = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
      if (activeAdminCount <= 1) {
        return res.status(409).json({ error: "Cannot change the role of the last active ADMIN user" });
      }

      if (req.user?.id === id) {
        return res.status(409).json({ error: "Cannot change your own role away from ADMIN (last active ADMIN)" });
      }
    }

    const updated = await prisma.user.update({
      where: { id },
      data: { role: role as any },
    });

    res.status(200).json({ user: toSafeUser(updated) });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/super-admin/users/:id — Delete a user safely
superAdminRouter.delete("/users/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (user.role === "ADMIN" && user.isActive) {
      const activeAdminCount = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
      if (activeAdminCount <= 1) {
        return res.status(409).json({ error: "Cannot delete the last active ADMIN user" });
      }
    }

    const [expenseCount, collectionCount, reportCount, communicationCount, maintenanceDocCount] =
      await Promise.all([
        prisma.crmExpense.count({ where: { createdById: id } }),
        prisma.crmCollection.count({ where: { collectedById: id } }),
        prisma.crmReport.count({ where: { generatedBy: id } }),
        prisma.crmCommunication.count({ where: { OR: [{ senderUserId: id }, { receiverUserId: id }] } }),
        prisma.crmMaintenanceDocument.count({ where: { uploadedByUserId: id } }),
      ]);

    const totalRelated = expenseCount + collectionCount + reportCount + communicationCount + maintenanceDocCount;
    if (totalRelated > 0) {
      return res.status(409).json({
        error: "Cannot delete user with existing related records",
        details: ["User has associated expenses, collections, reports, communications, or maintenance documents"],
      });
    }

    await prisma.user.delete({ where: { id } });

    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/users/:id/activity — Retrieve a user's activity history
//
// NOTE: The Prisma schema has no dedicated activity/audit log model. This endpoint
// aggregates available activity from existing models where the user is involved
// (communications, collections, expenses, reports, maintenance documents). It does
// not invent historical records and does not require a database migration.
superAdminRouter.get("/users/:id/activity", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const [communications, collections, expenses, reports, maintenanceDocs] =
      await Promise.all([
        prisma.crmCommunication.findMany({
          where: { OR: [{ senderUserId: id }, { receiverUserId: id }] },
          select: { id: true, communicationType: true, subject: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        prisma.crmCollection.findMany({
          where: { collectedById: id },
          select: { id: true, amount: true, collectedAt: true, reference: true },
          orderBy: { collectedAt: "desc" },
          take: 50,
        }),
        prisma.crmExpense.findMany({
          where: { createdById: id },
          select: { id: true, title: true, amount: true, category: true, expenseDate: true },
          orderBy: { expenseDate: "desc" },
          take: 50,
        }),
        prisma.crmReport.findMany({
          where: { generatedBy: id },
          select: { id: true, reportName: true, reportType: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        prisma.crmMaintenanceDocument.findMany({
          where: { uploadedByUserId: id },
          select: { id: true, name: true, mimeType: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
      ]);

    const activity = [
      ...communications.map((c) => ({ type: "COMMUNICATION", description: c.subject ?? c.communicationType, date: c.createdAt })),
      ...collections.map((c) => ({ type: "COLLECTION", description: `Collection ${c.reference ?? c.id}`, date: c.collectedAt, amount: c.amount })),
      ...expenses.map((e) => ({ type: "EXPENSE", description: e.title, date: e.expenseDate, amount: e.amount, category: e.category })),
      ...reports.map((r) => ({ type: "REPORT", description: r.reportName, date: r.createdAt, reportType: r.reportType })),
      ...maintenanceDocs.map((d) => ({ type: "MAINTENANCE_DOCUMENT", description: d.name, date: d.createdAt })),
    ];

    activity.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    res.status(200).json({ userId: id, activity, total: activity.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// LANDLORDS
// ==========================================

// GET /api/super-admin/landlords — List all landlords
superAdminRouter.get("/landlords", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search, mode: "insensitive" } },
      ];
    }

    const [landlords, total] = await Promise.all([
      prisma.crmLandlord.findMany({
        where,
        include: {
          user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
          properties: { select: { id: true, name: true, isActive: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmLandlord.count({ where }),
    ]);

    res.status(200).json({
      landlords: landlords.map((l) => ({
        id: l.id,
        name: l.name,
        email: l.email,
        phone: l.phone,
        address: l.address,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
        user: l.user ? toSafeUser(l.user as any) : null,
        propertyCount: l.properties.length,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/landlords/:id — Landlord detail
superAdminRouter.get("/landlords/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const landlord = await prisma.crmLandlord.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        properties: { select: { id: true, name: true, isActive: true } },
      },
    });
    if (!landlord) {
      return res.status(404).json({ error: "Landlord not found" });
    }

    res.status(200).json({
      landlord: {
        id: landlord.id,
        name: landlord.name,
        email: landlord.email,
        phone: landlord.phone,
        address: landlord.address,
        createdAt: landlord.createdAt,
        updatedAt: landlord.updatedAt,
        user: landlord.user ? toSafeUser(landlord.user as any) : null,
        properties: landlord.properties.map((p) => ({ id: p.id, name: p.name, isActive: p.isActive })),
        propertyCount: landlord.properties.length,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/landlords/:id — Update landlord details (name, email, phone, address)
superAdminRouter.patch("/landlords/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : undefined;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : undefined;
    const phone = typeof body.phone === "string" ? body.phone.trim() : undefined;
    const address = typeof body.address === "string" ? body.address.trim() : undefined;

    const errors: string[] = [];
    const hasAnyField =
      name !== undefined || email !== undefined || phone !== undefined || address !== undefined;
    if (!hasAnyField) {
      errors.push("at least one of name, email, phone, address is required");
    }
    if (name !== undefined && (name.length < 2 || name.length > 100)) {
      errors.push("name must be between 2 and 100 characters");
    }
    if (email !== undefined && !EMAIL_RE.test(email)) {
      errors.push("email is invalid");
    }
    if (phone !== undefined && (phone.length < 5 || phone.length > 30)) {
      errors.push("phone must be between 5 and 30 characters");
    }
    if (address !== undefined && address.length > 500) {
      errors.push("address must be at most 500 characters");
    }
    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const landlord = await prisma.crmLandlord.findUnique({
      where: { id },
      include: { user: { select: { id: true, email: true, isActive: true } } },
    });
    if (!landlord) {
      return res.status(404).json({ error: "Landlord not found" });
    }

    if (email && landlord.user && email !== landlord.user.email) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return res.status(409).json({ error: "Email already in use" });
      }
    }

    const updateData: Record<string, unknown> = {};
    if (name) updateData.name = name;
    if (email) updateData.email = email;
    if (phone !== undefined) updateData.phone = phone;
    if (address !== undefined) updateData.address = address;

    if (Object.keys(updateData).length > 0) {
      await prisma.crmLandlord.update({
        where: { id },
        data: updateData,
      });
    }

    const refreshed = await prisma.crmLandlord.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        properties: { select: { id: true, name: true, isActive: true } },
      },
    });

    if (!refreshed) {
      return res.status(404).json({ error: "Landlord not found" });
    }

    res.status(200).json({
      landlord: {
        id: refreshed.id,
        name: refreshed.name,
        email: refreshed.email,
        phone: refreshed.phone,
        address: refreshed.address,
        createdAt: refreshed.createdAt,
        updatedAt: refreshed.updatedAt,
        user: refreshed.user ? toSafeUser(refreshed.user as any) : null,
        properties: refreshed.properties.map((p) => ({ id: p.id, name: p.name, isActive: p.isActive })),
        propertyCount: refreshed.properties.length,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/landlords/:id/status — Activate or deactivate a landlord's linked User account
superAdminRouter.patch("/landlords/:id/status", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : undefined;
    if (isActive === undefined) {
      return res.status(400).json({ error: "Validation failed", details: ["isActive is required"] });
    }

    const landlord = await prisma.crmLandlord.findUnique({
      where: { id },
      include: { user: { select: { id: true, email: true, role: true, isActive: true } } },
    });
    if (!landlord) {
      return res.status(404).json({ error: "Landlord not found" });
    }

    if (!landlord.user) {
      return res.status(404).json({ error: "Linked user not found" });
    }

    if (isActive === false && landlord.user.role === "ADMIN") {
      const activeAdminCount = await prisma.user.count({ where: { role: "ADMIN", isActive: true } });
      if (activeAdminCount <= 1) {
        return res.status(409).json({ error: "Cannot deactivate the last active ADMIN user" });
      }

      if (req.user?.id === landlord.user.id) {
        return res.status(409).json({ error: "Cannot deactivate yourself (last active ADMIN)" });
      }
    }

    const updatedUser = await prisma.user.update({
      where: { id: landlord.user.id },
      data: { isActive },
    });

    const refreshed = await prisma.crmLandlord.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        properties: { select: { id: true, name: true, isActive: true } },
      },
    });

    if (!refreshed) {
      return res.status(404).json({ error: "Landlord not found" });
    }

    res.status(200).json({
      landlord: {
        id: refreshed.id,
        name: refreshed.name,
        email: refreshed.email,
        phone: refreshed.phone,
        address: refreshed.address,
        createdAt: refreshed.createdAt,
        updatedAt: refreshed.updatedAt,
        user: refreshed.user ? toSafeUser(refreshed.user as any) : null,
        properties: refreshed.properties.map((p) => ({ id: p.id, name: p.name, isActive: p.isActive })),
        propertyCount: refreshed.properties.length,
      },
      user: toSafeUser(updatedUser),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// TENANTS
// ==========================================

// GET /api/super-admin/tenants — List all tenants
superAdminRouter.get("/tenants", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search, mode: "insensitive" } },
      ];
    }

    const [tenants, total] = await Promise.all([
      prisma.crmTenant.findMany({
        where,
        include: {
          user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
          unit: { select: { id: true, name: true, propertyId: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmTenant.count({ where }),
    ]);

    res.status(200).json({
      tenants: tenants.map((t) => ({
        id: t.id,
        name: t.name,
        email: t.email,
        phone: t.phone,
        status: t.status,
        address: t.address,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        user: t.user ? toSafeUser(t.user as any) : null,
        unit: t.unit ? { id: t.unit.id, name: t.unit.name, propertyId: t.unit.propertyId } : null,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/tenants/:id — Tenant detail
superAdminRouter.get("/tenants/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const tenant = await prisma.crmTenant.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        unit: { select: { id: true, name: true, propertyId: true } },
      },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    res.status(200).json({
      tenant: {
        id: tenant.id,
        name: tenant.name,
        email: tenant.email,
        phone: tenant.phone,
        status: tenant.status,
        address: tenant.address,
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
        user: tenant.user ? toSafeUser(tenant.user as any) : null,
        unit: tenant.unit ? { id: tenant.unit.id, name: tenant.unit.name, propertyId: tenant.unit.propertyId } : null,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// TENANT MANAGEMENT — UPDATE / STATUS / LEASES
// ==========================================

const VALID_TENANT_STATUSES: readonly string[] = ["ACTIVE", "INACTIVE", "PENDING"];
const VALID_UNIT_STATUSES: readonly string[] = ["AVAILABLE", "OCCUPIED", "MAINTENANCE", "RESERVED"];

// PATCH /api/super-admin/tenants/:id — Update tenant profile information
superAdminRouter.patch("/tenants/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : undefined;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : undefined;
    const phone = typeof body.phone === "string" ? body.phone.trim() : undefined;
    const address = typeof body.address === "string" ? body.address.trim() : undefined;

    const errors: string[] = [];
    const hasAnyField =
      name !== undefined || email !== undefined || phone !== undefined || address !== undefined;
    if (!hasAnyField) {
      errors.push("at least one of name, email, phone, address is required");
    }
    if (name !== undefined && (name.length < 2 || name.length > 100)) {
      errors.push("name must be between 2 and 100 characters");
    }
    if (email !== undefined && !EMAIL_RE.test(email)) {
      errors.push("email is invalid");
    }
    if (phone !== undefined && (phone.length < 5 || phone.length > 30)) {
      errors.push("phone must be between 5 and 30 characters");
    }
    if (address !== undefined && address.length > 500) {
      errors.push("address must be at most 500 characters");
    }
    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const tenant = await prisma.crmTenant.findUnique({
      where: { id },
      include: { user: { select: { id: true, email: true, isActive: true } } },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    if (email && tenant.user && email !== tenant.user.email) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return res.status(409).json({ error: "Email already in use" });
      }
    }

    const updateData: Record<string, unknown> = {};
    if (name) updateData.name = name;
    if (email) updateData.email = email;
    if (phone !== undefined) updateData.phone = phone;
    if (address !== undefined) updateData.address = address;

    if (Object.keys(updateData).length > 0) {
      await prisma.crmTenant.update({
        where: { id },
        data: updateData,
      });
    }

    const refreshed = await prisma.crmTenant.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        unit: { select: { id: true, name: true, propertyId: true } },
      },
    });

    if (!refreshed) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    res.status(200).json({
      tenant: {
        id: refreshed.id,
        name: refreshed.name,
        email: refreshed.email,
        phone: refreshed.phone,
        status: refreshed.status,
        address: refreshed.address,
        createdAt: refreshed.createdAt,
        updatedAt: refreshed.updatedAt,
        user: refreshed.user ? toSafeUser(refreshed.user as any) : null,
        unit: refreshed.unit ? { id: refreshed.unit.id, name: refreshed.unit.name, propertyId: refreshed.unit.propertyId } : null,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/tenants/:id/status — Update tenant status (ACTIVE/INACTIVE/PENDING)
superAdminRouter.patch("/tenants/:id/status", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const status = typeof body.status === "string" ? body.status : undefined;
    if (!status || !VALID_TENANT_STATUSES.includes(status)) {
      return res.status(400).json({
        error: "Validation failed",
        details: ["status is required and must be ACTIVE, INACTIVE, or PENDING"],
      });
    }

    const tenant = await prisma.crmTenant.findUnique({
      where: { id },
      include: { user: { select: { id: true, email: true, role: true, isActive: true } } },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    const updated = await prisma.crmTenant.update({
      where: { id },
      data: { status: status as any },
    });

    const refreshed = await prisma.crmTenant.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        unit: { select: { id: true, name: true, propertyId: true } },
      },
    });

    if (!refreshed) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    res.status(200).json({
      tenant: {
        id: refreshed.id,
        name: refreshed.name,
        email: refreshed.email,
        phone: refreshed.phone,
        status: refreshed.status,
        address: refreshed.address,
        createdAt: refreshed.createdAt,
        updatedAt: refreshed.updatedAt,
        user: refreshed.user ? toSafeUser(refreshed.user as any) : null,
        unit: refreshed.unit ? { id: refreshed.unit.id, name: refreshed.unit.name, propertyId: refreshed.unit.propertyId } : null,
      },
      previousStatus: tenant.status,
      newStatus: refreshed.status,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/tenants/:id/leases — List leases for a tenant
superAdminRouter.get("/tenants/:id/leases", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const tenant = await prisma.crmTenant.findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    const leases = await prisma.crmLease.findMany({
      where: { tenantId: id },
      include: {
        property: { select: { id: true, name: true, address: true } },
        unit: { select: { id: true, name: true, propertyId: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({
      tenantId: id,
      tenantName: tenant.name,
      leases: leases.map((l) => ({
        id: l.id,
        propertyId: l.propertyId,
        unitId: l.unitId,
        startDate: l.startDate,
        endDate: l.endDate,
        monthlyRent: toMoneyString(l.monthlyRent),
        deposit: toMoneyString(l.deposit),
        status: l.status,
        property: l.property,
        unit: l.unit,
      })),
      total: leases.length,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// RENTAL APPLICATIONS
// ==========================================

const SUPER_ADMIN_APPLICATION_INCLUDE = {
  tenant: { select: { id: true, name: true, email: true, phone: true } },
  property: { select: { id: true, name: true, address: true, city: true } },
  unit: { select: { id: true, name: true, status: true, rent: true } },
};

type SuperAdminApplicationRow = {
  id: string;
  tenantId: string | null;
  listingId: string | null;
  propertyId: string | null;
  unitId: string | null;
  applicantName: string;
  email: string | null;
  mobile: string;
  currentAddress: string | null;
  permanentAddress: string | null;
  occupation: string | null;
  moveInDate: Date | null;
  status: unknown;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  tenant: { id: string; name: string; email: string | null; phone: string | null } | null;
  property: { id: string; name: string; address: string | null; city: string | null } | null;
  unit: { id: string; name: string; status: unknown; rent: unknown } | null;
};

function toSuperAdminApplication(a: SuperAdminApplicationRow) {
  return {
    id: a.id,
    tenantId: a.tenantId,
    listingId: a.listingId,
    propertyId: a.propertyId,
    unitId: a.unitId,
    applicantName: a.applicantName,
    email: a.email,
    mobile: a.mobile,
    currentAddress: a.currentAddress,
    permanentAddress: a.permanentAddress,
    occupation: a.occupation,
    moveInDate: a.moveInDate,
    status: String(a.status),
    submittedAt: a.submittedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    tenant: a.tenant,
    property: a.property,
    unit: a.unit
      ? {
          id: a.unit.id,
          name: a.unit.name,
          status: String(a.unit.status),
          rent: toMoneyString(a.unit.rent),
        }
      : null,
  };
}

// GET /api/super-admin/applications — List all rental applications with pagination, search, status filter
superAdminRouter.get("/applications", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status =
      typeof req.query.status === "string" && req.query.status.length > 0
        ? req.query.status
        : undefined;
    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (search) {
      where.OR = [
        { applicantName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { mobile: { contains: search, mode: "insensitive" } },
      ];
    }

    const [applications, total] = await Promise.all([
      prisma.crmRentalApplication.findMany({
        where,
        include: SUPER_ADMIN_APPLICATION_INCLUDE,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmRentalApplication.count({ where }),
    ]);

    res.status(200).json({
      applications: applications.map(toSuperAdminApplication),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/applications/:id — Rental application details with tenant, property, unit
superAdminRouter.get("/applications/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const application = await prisma.crmRentalApplication.findUnique({
      where: { id },
      include: SUPER_ADMIN_APPLICATION_INCLUDE,
    });
    if (!application) {
      return res.status(404).json({ error: "Application not found" });
    }

    res.status(200).json({ application: toSuperAdminApplication(application) });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// DASHBOARD
// ==========================================

// GET /api/super-admin/dashboard — Dashboard summary statistics
superAdminRouter.get("/dashboard", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  try {
    const [userStats, propertyCount, unitStats, leaseStats, invoiceStats] =
      await Promise.all([
        prisma.user.groupBy({
          by: ["role"],
          _count: { role: true },
        }),
        prisma.crmProperty.count(),
        prisma.crmUnit.groupBy({
          by: ["status"],
          _count: { status: true },
        }),
        prisma.crmLease.groupBy({
          by: ["status"],
          _count: { status: true },
        }),
        prisma.crmInvoice.groupBy({
          by: ["status"],
          _count: { status: true },
          _sum: { amount: true, paidAmount: true },
        }),
      ]);

    const usersByRole: Record<string, number> = {};
    for (const s of userStats) {
      usersByRole[s.role] = s._count.role;
    }

    const unitsByStatus: Record<string, number> = {};
    for (const s of unitStats) {
      unitsByStatus[s.status] = s._count.status;
    }

    const leasesByStatus: Record<string, number> = {};
    for (const s of leaseStats) {
      leasesByStatus[s.status] = s._count.status;
    }

    let totalInvoiced = 0;
    let totalPaid = 0;
    for (const s of invoiceStats) {
      totalInvoiced += Number(s._sum.amount ?? 0);
      totalPaid += Number(s._sum.paidAmount ?? 0);
    }

    res.status(200).json({
      usersByRole,
      propertyCount,
      unitsByStatus,
      leasesByStatus,
      totalInvoiced: toMoneyString(totalInvoiced),
      totalPaid: toMoneyString(totalPaid),
      outstandingAmount: toMoneyString(totalInvoiced - totalPaid),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// FINANCIAL REPORT
// ==========================================

// GET /api/super-admin/financial-report — Financial overview
superAdminRouter.get("/financial-report", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  try {
    const [invoices, collections, expenses] = await Promise.all([
      prisma.crmInvoice.aggregate({
        _sum: { amount: true, paidAmount: true },
        _count: { id: true },
      }),
      prisma.crmCollection.aggregate({
        _sum: { amount: true },
        _count: { id: true },
      }),
      prisma.crmExpense.aggregate({
        _sum: { amount: true },
        _count: { id: true },
      }),
    ]);

    const totalInvoiced = Number(invoices._sum.amount ?? 0);
    const totalPaid = Number(invoices._sum.paidAmount ?? 0);
    const totalCollected = Number(collections._sum.amount ?? 0);
    const totalExpenses = Number(expenses._sum.amount ?? 0);

    res.status(200).json({
      totalInvoiced: toMoneyString(totalInvoiced),
      totalPaid: toMoneyString(totalPaid),
      outstandingAmount: toMoneyString(totalInvoiced - totalPaid),
      totalCollected: toMoneyString(totalCollected),
      totalExpenses: toMoneyString(totalExpenses),
      netCashFlow: toMoneyString(totalCollected - totalExpenses),
      invoiceCount: invoices._count.id,
      collectionCount: collections._count.id,
      expenseCount: expenses._count.id,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// OCCUPANCY REPORT
// ==========================================

// GET /api/super-admin/occupancy-report — Unit occupancy overview
superAdminRouter.get("/occupancy-report", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  try {
    const [unitStats, propertyCount] = await Promise.all([
      prisma.crmUnit.groupBy({
        by: ["status"],
        _count: { status: true },
      }),
      prisma.crmProperty.count(),
    ]);

    const totalUnits = unitStats.reduce((acc, s) => acc + s._count.status, 0);
    const unitsByStatus: Record<string, number> = {};
    for (const s of unitStats) {
      unitsByStatus[s.status] = s._count.status;
    }

    const occupied = unitsByStatus["OCCUPIED"] ?? 0;
    const occupancyRate = totalUnits > 0 ? (occupied / totalUnits) * 100 : 0;

    res.status(200).json({
      totalUnits,
      propertyCount,
      unitsByStatus,
      occupiedUnits: occupied,
      occupancyRate: Number(occupancyRate.toFixed(2)),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// PROPERTY MANAGEMENT
// ==========================================

// GET /api/super-admin/properties — List all properties with pagination, search, filters
superAdminRouter.get("/properties", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const isActive = typeof req.query.isActive === "string" ? req.query.isActive === "true" : undefined;
    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (isActive !== undefined) where.isActive = isActive;
    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { address: { contains: search, mode: "insensitive" } },
      ];
    }

    const [properties, total] = await Promise.all([
      prisma.crmProperty.findMany({
        where,
        include: {
          owner: { select: { id: true, name: true, email: true, phone: true, address: true } },
          units: { select: { id: true, name: true, status: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmProperty.count({ where }),
    ]);

    res.status(200).json({
      properties: properties.map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        address: p.address,
        city: p.city,
        country: p.country,
        description: p.description,
        totalUnits: p.totalUnits,
        isActive: p.isActive,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        owner: p.owner,
        unitCount: p.units.length,
        unitsByStatus: p.units.reduce(
          (acc: Record<string, number>, u) => {
            acc[u.status] = (acc[u.status] || 0) + 1;
            return acc;
          },
          {} as Record<string, number>,
        ),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/properties/:id — Property details with landlord, units, leases
superAdminRouter.get("/properties/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const property = await prisma.crmProperty.findUnique({
      where: { id },
      include: {
        owner: {
          select: { id: true, name: true, email: true, phone: true, address: true },
        },
        units: {
          select: { id: true, name: true, status: true, rent: true, floor: true, bedrooms: true, bathrooms: true, area: true },
          orderBy: { name: "asc" },
        },
        leases: {
          select: { id: true, tenantId: true, unitId: true, startDate: true, endDate: true, monthlyRent: true, status: true },
          orderBy: { startDate: "desc" },
        },
      },
    });
    if (!property) {
      return res.status(404).json({ error: "Property not found" });
    }

    res.status(200).json({
      property: {
        id: property.id,
        name: property.name,
        type: property.type,
        address: property.address,
        city: property.city,
        country: property.country,
        description: property.description,
        totalUnits: property.totalUnits,
        isActive: property.isActive,
        createdAt: property.createdAt,
        updatedAt: property.updatedAt,
        owner: property.owner,
        units: property.units.map((u) => ({
          id: u.id,
          name: u.name,
          status: u.status,
          rent: toMoneyString(u.rent),
          floor: u.floor,
          bedrooms: u.bedrooms,
          bathrooms: u.bathrooms,
          area: u.area,
        })),
        unitCount: property.units.length,
        leases: property.leases.map((l) => ({
          id: l.id,
          tenantId: l.tenantId,
          unitId: l.unitId,
          startDate: l.startDate,
          endDate: l.endDate,
          monthlyRent: toMoneyString(l.monthlyRent),
          status: l.status,
        })),
        leaseCount: property.leases.length,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// UNIT MANAGEMENT
// ==========================================

// GET /api/super-admin/units — List all units with pagination, search, filters
superAdminRouter.get("/units", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const propertyId = typeof req.query.propertyId === "string" ? req.query.propertyId : undefined;
    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (propertyId) where.propertyId = propertyId;
    if (search) {
      where.name = { contains: search, mode: "insensitive" };
    }

    const [units, total] = await Promise.all([
      prisma.crmUnit.findMany({
        where,
        include: {
          property: {
            include: {
              owner: { select: { id: true, name: true, email: true } },
            },
          },
          tenants: { select: { id: true, name: true, email: true, phone: true, status: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmUnit.count({ where }),
    ]);

    res.status(200).json({
      units: units.map((u) => ({
        id: u.id,
        name: u.name,
        propertyId: u.propertyId,
        floor: u.floor,
        bedrooms: u.bedrooms,
        bathrooms: u.bathrooms,
        area: u.area,
        rent: toMoneyString(u.rent),
        status: u.status,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        property: u.property ? {
          id: u.property.id,
          name: u.property.name,
          address: u.property.address,
          city: u.property.city,
          isActive: u.property.isActive,
          landlord: u.property.owner ? {
            id: u.property.owner.id,
            name: u.property.owner.name,
            email: u.property.owner.email,
          } : null,
        } : null,
        tenantCount: u.tenants.length,
        tenants: u.tenants.map((t) => ({
          id: t.id,
          name: t.name,
          email: t.email,
          phone: t.phone,
          status: t.status,
        })),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/units/:id — Unit details with property, landlord, tenant, lease
superAdminRouter.get("/units/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const unit = await prisma.crmUnit.findUnique({
      where: { id },
      include: {
        property: {
          include: {
            owner: { select: { id: true, name: true, email: true, phone: true, address: true } },
          },
        },
        tenants: {
          select: { id: true, name: true, email: true, phone: true, status: true, address: true },
        },
        leases: {
          select: { id: true, tenantId: true, startDate: true, endDate: true, monthlyRent: true, deposit: true, status: true },
          orderBy: { startDate: "desc" },
        },
        maintenanceRequests: {
          select: { id: true, title: true, status: true, priority: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 10,
        },
      },
    });
    if (!unit) {
      return res.status(404).json({ error: "Unit not found" });
    }

    const activeLease = unit.leases.find((l) => l.status === "ACTIVE");

    res.status(200).json({
      unit: {
        id: unit.id,
        name: unit.name,
        propertyId: unit.propertyId,
        floor: unit.floor,
        bedrooms: unit.bedrooms,
        bathrooms: unit.bathrooms,
        area: unit.area,
        rent: toMoneyString(unit.rent),
        status: unit.status,
        createdAt: unit.createdAt,
        updatedAt: unit.updatedAt,
        property: unit.property ? {
          id: unit.property.id,
          name: unit.property.name,
          address: unit.property.address,
          city: unit.property.city,
          country: unit.property.country,
          isActive: unit.property.isActive,
          owner: unit.property.owner ? {
            id: unit.property.owner.id,
            name: unit.property.owner.name,
            email: unit.property.owner.email,
            phone: unit.property.owner.phone,
            address: unit.property.owner.address,
          } : null,
        } : null,
        tenants: unit.tenants.map((t) => ({
          id: t.id,
          name: t.name,
          email: t.email,
          phone: t.phone,
          status: t.status,
          address: t.address,
        })),
        tenantCount: unit.tenants.length,
        leases: unit.leases.map((l) => ({
          id: l.id,
          tenantId: l.tenantId,
          startDate: l.startDate,
          endDate: l.endDate,
          monthlyRent: toMoneyString(l.monthlyRent),
          deposit: toMoneyString(l.deposit),
          status: l.status,
        })),
        leaseCount: unit.leases.length,
        activeLease: activeLease ? {
          id: activeLease.id,
          tenantId: activeLease.tenantId,
          startDate: activeLease.startDate,
          endDate: activeLease.endDate,
          monthlyRent: toMoneyString(activeLease.monthlyRent),
          deposit: toMoneyString(activeLease.deposit),
        } : null,
        maintenanceRequests: unit.maintenanceRequests.map((m) => ({
          id: m.id,
          title: m.title,
          status: m.status,
          priority: m.priority,
          createdAt: m.createdAt,
        })),
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/units/:id/status — Update unit status
superAdminRouter.patch("/units/:id/status", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const status = typeof body.status === "string" ? body.status : undefined;
    if (!status || !VALID_UNIT_STATUSES.includes(status)) {
      return res.status(400).json({
        error: "Validation failed",
        details: ["status is required and must be AVAILABLE, OCCUPIED, MAINTENANCE, or RESERVED"],
      });
    }

    const unit = await prisma.crmUnit.findUnique({
      where: { id },
      include: {
        leases: { select: { id: true, status: true, startDate: true, endDate: true }, where: { status: "ACTIVE" } },
        tenants: { select: { id: true, name: true, status: true } },
      },
    });
    if (!unit) {
      return res.status(404).json({ error: "Unit not found" });
    }

    // Business rule: cannot set a unit to AVAILABLE if it has an active lease
    if (status === "AVAILABLE" && unit.leases.length > 0) {
      return res.status(409).json({
        error: "Cannot set unit to AVAILABLE while it has an active lease",
        details: ["Terminate or expire the active lease before marking the unit as available"],
      });
    }

    const updated = await prisma.crmUnit.update({
      where: { id },
      data: { status: status as any },
    });

    res.status(200).json({
      unit: {
        id: updated.id,
        name: updated.name,
        propertyId: updated.propertyId,
        status: updated.status,
      },
      previousStatus: unit.status,
      newStatus: updated.status,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// PROPERTY MANAGEMENT — CREATE / UPDATE / DELETE
// ==========================================

// POST /api/super-admin/properties — Create a property with an existing landlord owner
superAdminRouter.post("/properties", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const ownerId = typeof body.ownerId === "string" ? body.ownerId : "";
    const type = typeof body.type === "string" ? body.type : null;
    const address = typeof body.address === "string" ? body.address : null;
    const city = typeof body.city === "string" ? body.city : null;
    const country = typeof body.country === "string" ? body.country : null;
    const description = typeof body.description === "string" ? body.description : null;
    const totalUnits = typeof body.totalUnits === "number" ? body.totalUnits : 0;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : true;

    const errors: string[] = [];
    if (!name) errors.push("name is required");
    if (name.length > 200) errors.push("name must be at most 200 characters");
    if (!ownerId) errors.push("ownerId is required (must reference an existing landlord)");
    if (totalUnits !== undefined && (totalUnits < 0 || !Number.isInteger(totalUnits))) {
      errors.push("totalUnits must be a non-negative integer");
    }
    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const landlord = await prisma.crmLandlord.findUnique({ where: { id: ownerId } });
    if (!landlord) {
      return res.status(404).json({ error: "Landlord not found" });
    }

    const property = await prisma.crmProperty.create({
      data: {
        ownerId,
        name,
        type,
        address,
        city,
        country,
        description,
        totalUnits,
        isActive,
      },
    });

    res.status(201).json({
      property: {
        id: property.id,
        name: property.name,
        type: property.type,
        address: property.address,
        city: property.city,
        country: property.country,
        description: property.description,
        totalUnits: property.totalUnits,
        isActive: property.isActive,
        ownerId: property.ownerId,
        createdAt: property.createdAt,
        updatedAt: property.updatedAt,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/properties/:id — Update property information
superAdminRouter.patch("/properties/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : undefined;
    const type = typeof body.type === "string" ? body.type : undefined;
    const address = typeof body.address === "string" ? body.address : undefined;
    const city = typeof body.city === "string" ? body.city : undefined;
    const country = typeof body.country === "string" ? body.country : undefined;
    const description = typeof body.description === "string" ? body.description : undefined;
    const totalUnits = typeof body.totalUnits === "number" ? body.totalUnits : undefined;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : undefined;

    const errors: string[] = [];
    const hasAnyField =
      name !== undefined || type !== undefined || address !== undefined || city !== undefined ||
      country !== undefined || description !== undefined || totalUnits !== undefined ||
      isActive !== undefined;
    if (!hasAnyField) {
      errors.push("at least one field to update is required");
    }
    if (name !== undefined && name.length > 200) {
      errors.push("name must be at most 200 characters");
    }
    if (totalUnits !== undefined && (totalUnits < 0 || !Number.isInteger(totalUnits))) {
      errors.push("totalUnits must be a non-negative integer");
    }
    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const property = await prisma.crmProperty.findUnique({ where: { id } });
    if (!property) {
      return res.status(404).json({ error: "Property not found" });
    }

    const updateData: Record<string, unknown> = {};
    if (name !== undefined) updateData.name = name;
    if (type !== undefined) updateData.type = type;
    if (address !== undefined) updateData.address = address;
    if (city !== undefined) updateData.city = city;
    if (country !== undefined) updateData.country = country;
    if (description !== undefined) updateData.description = description;
    if (totalUnits !== undefined) updateData.totalUnits = totalUnits;
    if (isActive !== undefined) updateData.isActive = isActive;

    const updated = await prisma.crmProperty.update({
      where: { id },
      data: updateData,
      include: { owner: { select: { id: true, name: true, email: true, phone: true, address: true } } },
    });

    res.status(200).json({
      property: {
        id: updated.id,
        name: updated.name,
        type: updated.type,
        address: updated.address,
        city: updated.city,
        country: updated.country,
        description: updated.description,
        totalUnits: updated.totalUnits,
        isActive: updated.isActive,
        ownerId: updated.ownerId,
        owner: updated.owner,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/properties/:id/status — Toggle property isActive status
superAdminRouter.patch("/properties/:id/status", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : undefined;
    if (isActive === undefined) {
      return res.status(400).json({ error: "Validation failed", details: ["isActive is required"] });
    }

    const property = await prisma.crmProperty.findUnique({ where: { id } });
    if (!property) {
      return res.status(404).json({ error: "Property not found" });
    }

    const updated = await prisma.crmProperty.update({
      where: { id },
      data: { isActive },
    });

    res.status(200).json({
      property: {
        id: updated.id,
        name: updated.name,
        isActive: updated.isActive,
      },
      previousIsActive: property.isActive,
      newIsActive: updated.isActive,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/super-admin/properties/:id — Delete property only when relations permit
superAdminRouter.delete("/properties/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const property = await prisma.crmProperty.findUnique({ where: { id } });
    if (!property) {
      return res.status(404).json({ error: "Property not found" });
    }

    const [unitCount, leaseCount, maintenanceCount, applicationCount, invoiceCount, expenseCount, staffAssignmentCount] =
      await Promise.all([
        prisma.crmUnit.count({ where: { propertyId: id } }),
        prisma.crmLease.count({ where: { propertyId: id } }),
        prisma.crmMaintenanceRequest.count({ where: { propertyId: id } }),
        prisma.crmRentalApplication.count({ where: { propertyId: id } }),
        prisma.crmInvoice.count({ where: { propertyId: id } }),
        prisma.crmExpense.count({ where: { propertyId: id } }),
        prisma.crmStaffAssignment.count({ where: { propertyId: id } }),
      ]);

    const totalRelated =
      unitCount + leaseCount + maintenanceCount + applicationCount + invoiceCount + expenseCount + staffAssignmentCount;
    if (totalRelated > 0) {
      return res.status(409).json({
        error: "Cannot delete property with existing related records",
        details: [
          `Property has ${unitCount} unit(s), ${leaseCount} lease(s), ${maintenanceCount} maintenance request(s),`,
          `${applicationCount} application(s), ${invoiceCount} invoice(s), ${expenseCount} expense(s),`,
          `and ${staffAssignmentCount} staff assignment(s). Remove all related records first.`,
        ],
      });
    }

    await prisma.crmProperty.delete({ where: { id } });

    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// UNIT MANAGEMENT — CREATE / UPDATE / DELETE
// ==========================================

// POST /api/super-admin/units — Create a unit under an existing property
superAdminRouter.post("/units", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const floor = typeof body.floor === "string" ? body.floor : null;
    const bedrooms = typeof body.bedrooms === "number" ? body.bedrooms : null;
    const bathrooms = typeof body.bathrooms === "number" ? body.bathrooms : null;
    const area = typeof body.area === "number" ? body.area : null;
    const rent = body.rent !== undefined ? Number(body.rent) : NaN;
    const status = typeof body.status === "string" ? body.status : "AVAILABLE";

    const errors: string[] = [];
    if (!propertyId) errors.push("propertyId is required");
    if (!name) errors.push("name is required");
    if (name.length > 100) errors.push("name must be at most 100 characters");
    if (!Number.isFinite(rent) || rent < 0) errors.push("rent must be a valid non-negative number");
    if (!VALID_UNIT_STATUSES.includes(status)) {
      errors.push("status must be AVAILABLE, OCCUPIED, MAINTENANCE, or RESERVED");
    }
    if (bedrooms !== null && bedrooms !== undefined && bedrooms < 0) {
      errors.push("bedrooms must be a non-negative integer");
    }
    if (bathrooms !== null && bathrooms !== undefined && bathrooms < 0) {
      errors.push("bathrooms must be a non-negative integer");
    }
    if (area !== null && area !== undefined && area < 0) {
      errors.push("area must be a non-negative number");
    }
    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const property = await prisma.crmProperty.findUnique({ where: { id: propertyId } });
    if (!property) {
      return res.status(404).json({ error: "Property not found" });
    }

    let unit;
    try {
      unit = await prisma.crmUnit.create({
        data: {
          propertyId,
          name,
          floor,
          bedrooms,
          bathrooms,
          area,
          rent,
          status: status as any,
        },
      });
    } catch (err: any) {
      if (err.code === "P2002") {
        return res.status(409).json({
          error: "Duplicate unit name",
          details: ["A unit with this name already exists under the specified property"],
        });
      }
      throw err;
    }

    res.status(201).json({
      unit: {
        id: unit.id,
        name: unit.name,
        propertyId: unit.propertyId,
        floor: unit.floor,
        bedrooms: unit.bedrooms,
        bathrooms: unit.bathrooms,
        area: unit.area,
        rent: toMoneyString(unit.rent),
        status: unit.status,
        createdAt: unit.createdAt,
        updatedAt: unit.updatedAt,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/super-admin/units/:id — Update unit information
superAdminRouter.patch("/units/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : undefined;
    const floor = typeof body.floor === "string" ? body.floor : undefined;
    const bedrooms = typeof body.bedrooms === "number" ? body.bedrooms : undefined;
    const bathrooms = typeof body.bathrooms === "number" ? body.bathrooms : undefined;
    const area = typeof body.area === "number" ? body.area : undefined;
    const rent = body.rent !== undefined ? Number(body.rent) : undefined;
    const status = typeof body.status === "string" ? body.status : undefined;

    const errors: string[] = [];
    const hasAnyField =
      name !== undefined || floor !== undefined || bedrooms !== undefined || bathrooms !== undefined ||
      area !== undefined || rent !== undefined || status !== undefined;
    if (!hasAnyField) {
      errors.push("at least one field to update is required");
    }
    if (name !== undefined && name.length > 100) {
      errors.push("name must be at most 100 characters");
    }
    if (rent !== undefined && (!Number.isFinite(rent) || rent < 0)) {
      errors.push("rent must be a valid non-negative number");
    }
    if (status !== undefined && !VALID_UNIT_STATUSES.includes(status)) {
      errors.push("status must be AVAILABLE, OCCUPIED, MAINTENANCE, or RESERVED");
    }
    if (bedrooms !== undefined && bedrooms !== null && bedrooms < 0) {
      errors.push("bedrooms must be a non-negative integer");
    }
    if (bathrooms !== undefined && bathrooms !== null && bathrooms < 0) {
      errors.push("bathrooms must be a non-negative integer");
    }
    if (area !== undefined && area !== null && area < 0) {
      errors.push("area must be a non-negative number");
    }
    if (errors.length > 0) {
      return res.status(400).json({ error: "Validation failed", details: errors });
    }

    const unit = await prisma.crmUnit.findUnique({ where: { id } });
    if (!unit) {
      return res.status(404).json({ error: "Unit not found" });
    }

    const updateData: Record<string, unknown> = {};
    if (name !== undefined) updateData.name = name;
    if (floor !== undefined) updateData.floor = floor;
    if (bedrooms !== undefined) updateData.bedrooms = bedrooms;
    if (bathrooms !== undefined) updateData.bathrooms = bathrooms;
    if (area !== undefined) updateData.area = area;
    if (rent !== undefined) updateData.rent = rent;
    if (status !== undefined) updateData.status = status;

    const updated = await prisma.crmUnit.update({
      where: { id },
      data: updateData,
    });

    res.status(200).json({
      unit: {
        id: updated.id,
        name: updated.name,
        propertyId: updated.propertyId,
        floor: updated.floor,
        bedrooms: updated.bedrooms,
        bathrooms: updated.bathrooms,
        area: updated.area,
        rent: toMoneyString(updated.rent),
        status: updated.status,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/super-admin/units/:id — Delete unit only when relations permit
superAdminRouter.delete("/units/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const unit = await prisma.crmUnit.findUnique({ where: { id } });
    if (!unit) {
      return res.status(404).json({ error: "Unit not found" });
    }

    const [leaseCount, applicationCount, tenantCount, maintenanceCount, documentCount] =
      await Promise.all([
        prisma.crmLease.count({ where: { unitId: id } }),
        prisma.crmRentalApplication.count({ where: { unitId: id } }),
        prisma.crmTenant.count({ where: { unitId: id } }),
        prisma.crmMaintenanceRequest.count({ where: { unitId: id } }),
        prisma.crmStaffDocument.count({ where: { unitId: id } }),
      ]);

    const totalRelated = leaseCount + applicationCount + tenantCount + maintenanceCount + documentCount;
    if (totalRelated > 0) {
      return res.status(409).json({
        error: "Cannot delete unit with existing related records",
        details: [
          `Unit has ${leaseCount} lease(s), ${applicationCount} application(s), ${tenantCount} tenant(s),`,
          `${maintenanceCount} maintenance request(s), and ${documentCount} staff document(s).`,
          "Remove all related records first.",
        ],
      });
    }

    await prisma.crmUnit.delete({ where: { id } });

    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// INVOICE / PAYMENT MANAGEMENT
// ==========================================

// GET /api/super-admin/invoices — List all platform invoices with pagination and filters
superAdminRouter.get("/invoices", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : undefined;
    const propertyId = typeof req.query.propertyId === "string" ? req.query.propertyId : undefined;
    const invoiceNumber = typeof req.query.invoiceNumber === "string" ? req.query.invoiceNumber : undefined;
    const fromDateRaw = typeof req.query.fromDate === "string" ? req.query.fromDate : undefined;
    const toDateRaw = typeof req.query.toDate === "string" ? req.query.toDate : undefined;
    const search =
      typeof req.query.search === "string" && req.query.search.trim().length > 0
        ? req.query.search.trim()
        : undefined;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (tenantId) where.tenantId = tenantId;
    if (propertyId) where.propertyId = propertyId;
    if (invoiceNumber) where.invoiceNumber = invoiceNumber;
    const issueDateFilter: Record<string, unknown> = {};
    if (fromDateRaw) {
      const fromDate = new Date(fromDateRaw);
      if (!Number.isNaN(fromDate.getTime())) issueDateFilter.gte = fromDate;
    }
    if (toDateRaw) {
      const toDate = new Date(toDateRaw);
      if (!Number.isNaN(toDate.getTime())) issueDateFilter.lte = toDate;
    }
    if (Object.keys(issueDateFilter).length > 0) where.issueDate = issueDateFilter;
    if (search) {
      where.OR = [
        { invoiceNumber: { contains: search, mode: "insensitive" } },
        { title: { contains: search, mode: "insensitive" } },
      ];
    }

    const [invoices, total] = await Promise.all([
      prisma.crmInvoice.findMany({
        where,
        include: {
          tenant: { select: { id: true, name: true, email: true, phone: true, status: true } },
          property: { select: { id: true, name: true, address: true, city: true } },
          lease: { select: { id: true, startDate: true, endDate: true, status: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.crmInvoice.count({ where }),
    ]);

    const items = invoices.map((inv) => ({
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      title: inv.title,
      description: inv.description,
      amount: toMoneyString(inv.amount),
      paidAmount: toMoneyString(inv.paidAmount),
      outstandingAmount: toMoneyString(Number(inv.amount) - Number(inv.paidAmount)),
      status: String(inv.status),
      issueDate: inv.issueDate,
      dueDate: inv.dueDate,
      notes: inv.notes,
      createdAt: inv.createdAt,
      updatedAt: inv.updatedAt,
      tenant: inv.tenant ? {
        id: inv.tenant.id,
        name: inv.tenant.name,
        email: inv.tenant.email,
        phone: inv.tenant.phone,
        status: inv.tenant.status,
      } : null,
      property: inv.property ? {
        id: inv.property.id,
        name: inv.property.name,
        address: inv.property.address,
        city: inv.property.city,
      } : null,
      lease: inv.lease ? {
        id: inv.lease.id,
        startDate: inv.lease.startDate,
        endDate: inv.lease.endDate,
        status: inv.lease.status,
      } : null,
    }));

    res.status(200).json({
      invoices: items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/invoices/:id — Single invoice detail with payments and collections
superAdminRouter.get("/invoices/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = getRouteId(req, res);
    if (id === null) return;

    const invoice = await prisma.crmInvoice.findUnique({
      where: { id },
      include: {
        tenant: { select: { id: true, name: true, email: true, phone: true, status: true } },
        property: { select: { id: true, name: true, address: true, city: true } },
        lease: { select: { id: true, startDate: true, endDate: true, monthlyRent: true, status: true } },
        payments: {
          select: {
            id: true,
            amount: true,
            method: true,
            status: true,
            transactionId: true,
            reference: true,
            paidAt: true,
            notes: true,
            createdAt: true,
          },
          orderBy: { paidAt: "desc" },
        },
        collections: {
          select: {
            id: true,
            amount: true,
            reference: true,
            collectedAt: true,
            notes: true,
            collectedBy: { select: { id: true, name: true, email: true } },
          },
          orderBy: { collectedAt: "desc" },
        },
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: "Invoice not found" });
    }

    const outstanding = Number(invoice.amount) - Number(invoice.paidAmount);

    res.status(200).json({
      invoice: {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        title: invoice.title,
        description: invoice.description,
        amount: toMoneyString(invoice.amount),
        paidAmount: toMoneyString(invoice.paidAmount),
        outstandingAmount: toMoneyString(outstanding),
        status: String(invoice.status),
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        notes: invoice.notes,
        createdAt: invoice.createdAt,
        updatedAt: invoice.updatedAt,
        tenant: invoice.tenant ? {
          id: invoice.tenant.id,
          name: invoice.tenant.name,
          email: invoice.tenant.email,
          phone: invoice.tenant.phone,
          status: invoice.tenant.status,
        } : null,
        property: invoice.property ? {
          id: invoice.property.id,
          name: invoice.property.name,
          address: invoice.property.address,
          city: invoice.property.city,
        } : null,
        lease: invoice.lease ? {
          id: invoice.lease.id,
          startDate: invoice.lease.startDate,
          endDate: invoice.lease.endDate,
          monthlyRent: toMoneyString(invoice.lease.monthlyRent),
          status: invoice.lease.status,
        } : null,
        payments: invoice.payments.map((p) => ({
          id: p.id,
          amount: toMoneyString(p.amount),
          method: String(p.method),
          status: String(p.status),
          transactionId: p.transactionId,
          reference: p.reference,
          paidAt: p.paidAt,
          notes: p.notes,
          createdAt: p.createdAt,
        })),
        collections: invoice.collections.map((c) => ({
          id: c.id,
          amount: toMoneyString(c.amount),
          reference: c.reference,
          collectedAt: c.collectedAt,
          notes: c.notes,
          collectedBy: c.collectedBy ? {
            id: c.collectedBy.id,
            name: c.collectedBy.name,
            email: c.collectedBy.email,
          } : null,
        })),
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/super-admin/payments — List all platform payments with pagination and filters
superAdminRouter.get("/payments", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const method = typeof req.query.method === "string" ? req.query.method : undefined;
    const invoiceId = typeof req.query.invoiceId === "string" ? req.query.invoiceId : undefined;
    const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : undefined;
    const fromDateRaw = typeof req.query.fromDate === "string" ? req.query.fromDate : undefined;
    const toDateRaw = typeof req.query.toDate === "string" ? req.query.toDate : undefined;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (method) where.method = method;
    if (invoiceId) where.invoiceId = invoiceId;
    if (tenantId) {
      where.invoice = { tenantId };
    }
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
        include: {
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
              title: true,
              amount: true,
              paidAmount: true,
              status: true,
              dueDate: true,
              tenantId: true,
              propertyId: true,
              tenant: {
                select: { id: true, name: true, email: true, phone: true, status: true },
              },
              property: {
                select: { id: true, name: true, address: true, city: true },
              },
            },
          },
        },
        orderBy: { paidAt: "desc" },
        skip,
        take: limit,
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
      updatedAt: p.updatedAt,
      invoice: {
        id: p.invoice.id,
        invoiceNumber: p.invoice.invoiceNumber,
        title: p.invoice.title,
        amount: toMoneyString(p.invoice.amount),
        paidAmount: toMoneyString(p.invoice.paidAmount),
        outstandingAmount: toMoneyString(Number(p.invoice.amount) - Number(p.invoice.paidAmount)),
        status: String(p.invoice.status),
        dueDate: p.invoice.dueDate,
        tenantId: p.invoice.tenantId,
        propertyId: p.invoice.propertyId,
      },
      tenant: p.invoice.tenant ? {
        id: p.invoice.tenant.id,
        name: p.invoice.tenant.name,
        email: p.invoice.tenant.email,
        phone: p.invoice.tenant.phone,
        status: p.invoice.tenant.status,
      } : null,
      property: p.invoice.property ? {
        id: p.invoice.property.id,
        name: p.invoice.property.name,
        address: p.invoice.property.address,
        city: p.invoice.property.city,
      } : null,
    }));

    res.status(200).json({
      payments: items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});
