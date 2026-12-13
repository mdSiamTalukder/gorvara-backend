import { Router } from "express";
import { prisma } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { hashPassword } from "../lib/password.js";
import { createUserWithCrmProfile } from "../lib/register.js";
import { toSafeUser } from "../lib/safeUser.js";

export const adminRouter = Router();

async function resolveAdminStaff(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId, role: "STAFF" },
    include: {
      staff: {
        include: {
          assignments: {
            where: { isActive: true },
            include: {
              landlord: { select: { id: true, name: true } },
              property: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  });
}

// GET /api/admin/staff — List all staff members
adminRouter.get("/staff", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: { role: "STAFF" },
      include: { staff: true },
      orderBy: { createdAt: "desc" },
    });

    const staffList = await Promise.all(
      users.map(async (user) => {
        const activeAssignments = await prisma.crmStaffAssignment.count({
          where: { staffId: user.staff?.id ?? "", isActive: true },
        });
        return {
          user: toSafeUser(user),
          staff: user.staff,
          activeAssignmentCount: activeAssignments,
        };
      })
    );

    res.status(200).json({ staff: staffList, total: staffList.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/admin/staff/:id — Staff details with assignments
adminRouter.get("/staff/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = req.params?.id;
    if (typeof id !== "string" || id.length === 0) {
      return res.status(400).json({ error: "Invalid ID parameter" });
    }

    const user = await resolveAdminStaff(id);
    if (!user) {
      return res.status(404).json({ error: "Staff member not found" });
    }

    res.status(200).json({
      user: toSafeUser(user),
      staff: user.staff,
      assignments: user.staff?.assignments ?? [],
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/admin/staff — Create a new staff member
adminRouter.post("/staff", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const phone = typeof body.phone === "string" ? body.phone : undefined;
    const position = typeof body.position === "string" ? body.position.trim() : undefined;

    if (!email || !name || !password) {
      return res.status(400).json({ error: "Validation failed", details: ["email, name, password required"] });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: "Unable to complete registration" });
    }

    const passwordHash = await hashPassword(password);
    const user = await createUserWithCrmProfile({
      email,
      name,
      passwordHash,
      role: "STAFF",
      ...(phone ? { phone } : {}),
    });

    if (position) {
      await prisma.crmStaff.update({
        where: { userId: user.id },
        data: { position },
      });
    }

    const refreshed = await prisma.user.findUnique({
      where: { id: user.id },
      include: { staff: true },
    });

    res.status(201).json({
      user: toSafeUser(refreshed ?? user),
      staff: refreshed?.staff ?? null,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/admin/staff/:id — Update staff (deactivate/reactivate/change details)
adminRouter.patch("/staff/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = req.params?.id;
    if (typeof id !== "string" || id.length === 0) {
      return res.status(400).json({ error: "Invalid ID parameter" });
    }

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : undefined;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : undefined;
    const phone = typeof body.phone === "string" ? body.phone.trim() : undefined;
    const position = typeof body.position === "string" ? body.position.trim() : undefined;
    const isActive = typeof body.isActive === "boolean" ? body.isActive : undefined;

    const user = await prisma.user.findUnique({
      where: { id, role: "STAFF" },
      include: { staff: true },
    });
    if (!user) {
      return res.status(404).json({ error: "Staff member not found" });
    }

    if (email && email !== user.email) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return res.status(409).json({ error: "Unable to complete registration" });
      }
    }

    const updateUserData: Record<string, unknown> = {};
    if (name) updateUserData.name = name;
    if (email) updateUserData.email = email;
    if (isActive !== undefined) updateUserData.isActive = isActive;

    let updatedUser = user;
    if (Object.keys(updateUserData).length > 0) {
      updatedUser = await prisma.user.update({
        where: { id },
        data: updateUserData,
        include: { staff: true },
      });
    }

    if (user.staff) {
      const updateStaffData: Record<string, unknown> = {};
      if (name) updateStaffData.name = name;
      if (phone !== undefined) updateStaffData.phone = phone;
      if (position !== undefined) updateStaffData.position = position;

      if (Object.keys(updateStaffData).length > 0) {
        await prisma.crmStaff.update({
          where: { id: user.staff.id },
          data: updateStaffData,
        });
      }
    }

    if (isActive !== undefined && user.staff) {
      await prisma.crmStaffAssignment.updateMany({
        where: { staffId: user.staff.id },
        data: { isActive },
      });
    }

    const refreshed = await prisma.user.findUnique({
      where: { id },
      include: { staff: { include: { assignments: { where: { isActive: true } } } } },
    });

    res.status(200).json({
      user: toSafeUser(refreshed ?? updatedUser),
      staff: refreshed?.staff ?? updatedUser.staff ?? null,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/admin/staff/:id — Deactivate staff member
adminRouter.delete("/staff/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  try {
    const id = req.params?.id;
    if (typeof id !== "string" || id.length === 0) {
      return res.status(400).json({ error: "Invalid ID parameter" });
    }

    const user = await prisma.user.findUnique({
      where: { id, role: "STAFF" },
      include: { staff: true },
    });
    if (!user) {
      return res.status(404).json({ error: "Staff member not found" });
    }

    await prisma.user.update({
      where: { id },
      data: { isActive: false },
    });

    if (user.staff) {
      await prisma.crmStaffAssignment.updateMany({
        where: { staffId: user.staff.id },
        data: { isActive: false },
      });
    }

    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});