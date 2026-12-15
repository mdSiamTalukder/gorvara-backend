import { Router } from "express";
import { prisma } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const staffRouter = Router();

async function resolveOwnStaff(userId: string) {
  return prisma.crmStaff.findUnique({ where: { userId } });
}

async function getStaffAssignedLandlordIds(staffId: string): Promise<string[]> {
  const assignments = await prisma.crmStaffAssignment.findMany({
    where: { staffId, isActive: true },
    select: { landlordId: true },
  });
  return [...new Set(assignments.map((a) => a.landlordId))];
}

async function getStaffAssignedPropertyIds(staffId: string): Promise<string[]> {
  const assignments = await prisma.crmStaffAssignment.findMany({
    where: { staffId, isActive: true },
    select: { propertyId: true, landlordId: true },
  });
  const propertyIds: string[] = [];
  const landlordIds = [...new Set(assignments.map((a) => a.landlordId))];

  const hasLandlordLevel = assignments.some((a) => !a.propertyId);
  if (hasLandlordLevel) {
    const props = await prisma.crmProperty.findMany({
      where: { ownerId: { in: landlordIds } },
      select: { id: true },
    });
    propertyIds.push(...props.map((p) => p.id));
  }

  for (const a of assignments) {
    if (a.propertyId) propertyIds.push(a.propertyId);
  }
  return [...new Set(propertyIds)];
}

// Query parameter helper
function qp<T extends string>(req: any, key: T): string | undefined {
  const val = req.query?.[key];
  return Array.isArray(val) ? val[0] : val;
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
// STAFF PROFILE
// ==========================================

staffRouter.get("/profile", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const assignments = await prisma.crmStaffAssignment.findMany({
      where: { staffId: staff.id, isActive: true },
      include: { landlord: { select: { id: true, name: true } }, property: { select: { id: true, name: true } } },
    });

    res.status(200).json({
      staff: {
        id: staff.id,
        userId: staff.userId,
        name: staff.name,
        email: staff.email,
        phone: staff.phone,
        position: staff.position,
        createdAt: staff.createdAt,
        updatedAt: staff.updatedAt,
      },
      assignments,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.patch("/profile", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const body = req.body as Record<string, unknown>;

    if (typeof body.email === "string") {
      const trimmedEmail = body.email.trim();
      if (trimmedEmail !== staff.email) {
        const existing = await prisma.crmStaff.findFirst({ where: { email: trimmedEmail } });
        if (existing) {
          return res.status(409).json({ error: "Email already in use" });
        }
      }
    }

    const updated = await prisma.crmStaff.update({
      where: { id: staff.id },
      data: {
        ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
        ...(typeof body.email === "string" ? { email: body.email.trim() } : {}),
        ...(typeof body.phone === "string" ? { phone: body.phone.trim() } : {}),
        ...(typeof body.position === "string" ? { position: body.position.trim() } : {}),
      },
    });

    res.status(200).json({ staff: updated });
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: "Unable to update profile" });
      return;
    }
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// STAFF ASSIGNMENTS (read-only for staff)
// ==========================================

staffRouter.get("/assignments", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const assignments = await prisma.crmStaffAssignment.findMany({
      where: { staffId: staff.id, isActive: true },
      include: { landlord: { select: { id: true, name: true } }, property: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ assignments, total: assignments.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// STAFF COLLECTIONS
// ==========================================

staffRouter.get("/collections", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(200).json({ collections: [], total: 0 });

    const collections = await prisma.crmCollection.findMany({
      where: { invoice: { propertyId: { in: propertyIds } } },
      include: { invoice: { select: { id: true, invoiceNumber: true, title: true, amount: true, paidAmount: true, status: true, property: { select: { id: true, name: true } } } } },
      orderBy: { collectedAt: "desc" },
    });

    res.status(200).json({ collections, total: collections.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.post("/collections", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const body = req.body as Record<string, unknown>;
    const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : "";
    const amount = body.amount !== undefined ? Number(body.amount) : NaN;

    if (!invoiceId || !Number.isFinite(amount)) {
      return res.status(400).json({ error: "Validation failed", details: ["invoiceId and amount required"] });
    }

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    const invoice = await prisma.crmInvoice.findFirst({
      where: { id: invoiceId, propertyId: { in: propertyIds } },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found or not authorized" });

    const remaining = Number(invoice.amount) - Number(invoice.paidAmount);
    if (amount > remaining + 0.0001) {
      return res.status(400).json({ error: "Validation failed", details: ["amount exceeds remaining balance"] });
    }

    const collection = await prisma.$transaction(async (tx) => {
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

    res.status(201).json({ collection });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.get("/collections/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(404).json({ error: "Collection not found or not authorized" });

    const collection = await prisma.crmCollection.findFirst({
      where: { id, invoice: { propertyId: { in: propertyIds } } },
      include: {
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            title: true,
            amount: true,
            paidAmount: true,
            status: true,
            propertyId: true,
            tenantId: true,
            property: { select: { id: true, name: true, address: true, city: true } },
            tenant: { select: { id: true, name: true, phone: true, email: true } },
          },
        },
        payment: {
          select: {
            id: true,
            amount: true,
            method: true,
            status: true,
            transactionId: true,
            paidAt: true,
          },
        },
        collectedBy: { select: { id: true, name: true, email: true } },
      },
    });

    if (!collection) return res.status(404).json({ error: "Collection not found or not authorized" });

    res.status(200).json({ collection });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.patch("/collections/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const reference = typeof body.reference === "string" ? body.reference.trim() : undefined;
    const notes = typeof body.notes === "string" ? body.notes.trim() : undefined;

    if (reference === undefined && notes === undefined) {
      return res.status(400).json({ error: "Validation failed", details: ["reference or notes required"] });
    }

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(404).json({ error: "Collection not found or not authorized" });

    const collection = await prisma.crmCollection.findFirst({
      where: { id, invoice: { propertyId: { in: propertyIds } } },
    });

    if (!collection) return res.status(404).json({ error: "Collection not found or not authorized" });

    const updated = await prisma.crmCollection.update({
      where: { id },
      data: {
        ...(reference !== undefined ? { reference } : {}),
        ...(notes !== undefined ? { notes } : {}),
      },
    });

    res.status(200).json({ collection: updated });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.delete("/collections/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(404).json({ error: "Collection not found or not authorized" });

    const collection = await prisma.crmCollection.findFirst({
      where: { id, invoice: { propertyId: { in: propertyIds } } },
      include: {
        invoice: {
          select: {
            id: true,
            amount: true,
            paidAmount: true,
            status: true,
            propertyId: true,
          },
        },
      },
    });

    if (!collection) return res.status(404).json({ error: "Collection not found or not authorized" });

    // Safe deletion: reverse the financial impact on the invoice.
    const collectionAmount = Number(collection.amount);
    const invoicePaidAmount = Number(collection.invoice.paidAmount);
    const invoiceAmount = Number(collection.invoice.amount);
    const newPaid = invoicePaidAmount - collectionAmount;

    if (newPaid < -0.0001) {
      return res.status(400).json({ error: "Validation failed", details: ["Cannot delete collection: invoice paid amount would go negative"] });
    }

    let status: "UNPAID" | "PARTIALLY_PAID" | "PAID" = "UNPAID";
    if (newPaid >= invoiceAmount - 0.0001) status = "PAID";
    else if (newPaid > 0) status = "PARTIALLY_PAID";

    await prisma.$transaction(async (tx) => {
      await tx.crmCollection.delete({ where: { id } });
      await tx.crmInvoice.update({
        where: { id: collection.invoice.id },
        data: { paidAmount: newPaid, status },
      });
    });

    res.status(200).json({ message: "Collection deleted", invoiceId: collection.invoice.id });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// STAFF PAYMENTS
// ==========================================

staffRouter.get("/payments", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(200).json({ payments: [], total: 0, page: 1, limit: 20, totalPages: 0 });

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const method = typeof req.query.method === "string" ? req.query.method : undefined;

    const where: Record<string, unknown> = {
      invoice: { propertyId: { in: propertyIds } },
    };
    if (status) where.status = status;
    if (method) where.method = method;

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
              amount: true,
              paidAmount: true,
              status: true,
              propertyId: true,
              tenantId: true,
              property: {
                select: { id: true, name: true, address: true, city: true },
              },
              tenant: {
                select: { id: true, name: true, phone: true, email: true },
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
      amount: Number(p.amount),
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
        amount: Number(p.invoice.amount),
        paidAmount: Number(p.invoice.paidAmount),
        status: String(p.invoice.status),
        propertyId: p.invoice.propertyId,
        tenantId: p.invoice.tenantId,
        property: p.invoice.property,
        tenant: p.invoice.tenant,
      },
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

staffRouter.patch("/payments/:id/status", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const body = req.body as Record<string, unknown>;
    const newStatus = typeof body.status === "string" ? body.status : "";

    if (newStatus !== "COMPLETED" && newStatus !== "FAILED") {
      return res.status(400).json({ error: "Validation failed", details: ["status must be COMPLETED or FAILED"] });
    }

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);

    const payment = await prisma.crmPayment.findFirst({
      where: { id, invoice: { propertyId: { in: propertyIds } } },
      include: {
        invoice: {
          select: {
            id: true,
            amount: true,
            paidAmount: true,
            status: true,
            propertyId: true,
          },
        },
      },
    });

    if (!payment) return res.status(404).json({ error: "Payment not found" });

    const currentStatus = String(payment.status);

    // Idempotent: same status → no financial changes
    if (currentStatus === newStatus) {
      return res.status(200).json({
        payment: {
          id: payment.id,
          invoiceId: payment.invoiceId,
          amount: Number(payment.amount),
          method: String(payment.method),
          status: String(payment.status),
          transactionId: payment.transactionId,
          reference: payment.reference,
          notes: payment.notes,
          paidAt: payment.paidAt,
          createdAt: payment.createdAt,
          updatedAt: payment.updatedAt,
        },
        message: `Payment already ${newStatus}.`,
      });
    }

    // Invalid transition: COMPLETED → FAILED (cannot reverse completed payment)
    if (currentStatus === "COMPLETED" && newStatus === "FAILED") {
      return res.status(400).json({ error: "Validation failed", details: ["Cannot change COMPLETED payment to FAILED"] });
    }

    // Valid transitions: PENDING → COMPLETED, PENDING → FAILED, FAILED → COMPLETED
    if (currentStatus !== "PENDING" && currentStatus !== "FAILED") {
      return res.status(400).json({ error: "Validation failed", details: ["Cannot change status from " + currentStatus] });
    }

    const invoiceAmount = Number(payment.invoice.amount);
    const invoicePaidAmount = Number(payment.invoice.paidAmount);
    const paymentAmount = Number(payment.amount);

    const updatedPayment = await prisma.$transaction(async (tx) => {
      const updated = await tx.crmPayment.update({
        where: { id: payment.id },
        data: { status: newStatus as "COMPLETED" | "FAILED" },
      });

      if (newStatus === "COMPLETED") {
        const newPaid = invoicePaidAmount + paymentAmount;
        let invoiceStatus: "UNPAID" | "PARTIALLY_PAID" | "PAID" = "UNPAID";
        if (newPaid >= invoiceAmount - 0.0001) invoiceStatus = "PAID";
        else if (newPaid > 0) invoiceStatus = "PARTIALLY_PAID";

        await tx.crmInvoice.update({
          where: { id: payment.invoiceId },
          data: { paidAmount: newPaid, status: invoiceStatus },
        });

        // Create or sync collection record
        const existingCollection = await tx.crmCollection.findUnique({
          where: { paymentId: payment.id },
        });
        if (!existingCollection) {
          await tx.crmCollection.create({
            data: {
              invoiceId: payment.invoiceId,
              paymentId: payment.id,
              collectedById: req.user!.id,
              amount: paymentAmount,
              reference: payment.reference ?? null,
              notes: payment.notes ?? null,
            },
          });
        }
      }

      return updated;
    });

    res.status(200).json({
      payment: {
        id: updatedPayment.id,
        invoiceId: updatedPayment.invoiceId,
        amount: Number(updatedPayment.amount),
        method: String(updatedPayment.method),
        status: String(updatedPayment.status),
        transactionId: updatedPayment.transactionId,
        reference: updatedPayment.reference,
        notes: updatedPayment.notes,
        paidAt: updatedPayment.paidAt,
        createdAt: updatedPayment.createdAt,
        updatedAt: updatedPayment.updatedAt,
      },
      message: `Payment status changed to ${newStatus}.`,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// STAFF MAINTENANCE
// ==========================================

staffRouter.get("/maintenance", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(200).json({ maintenance: [], total: 0 });

    const status = qp(req, "status");
    const priority = qp(req, "priority");
    const assignedToMe = qp(req, "assignedToMe");

    const where: any = { propertyId: { in: propertyIds } };
    if (status) where.status = status;
    if (priority) where.priority = priority;
    if (assignedToMe === "true") where.staffId = staff.id;

    const maintenance = await prisma.crmMaintenanceRequest.findMany({
      where: where as any,
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, name: true } },
        tenant: { select: { id: true, name: true, phone: true } },
        staff: { select: { id: true, name: true } },
        documents: { select: { id: true, name: true, fileUrl: true, mimeType: true, createdAt: true } },
      },
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    });

    res.status(200).json({ maintenance, total: maintenance.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.get("/maintenance/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    const maintenance = await prisma.crmMaintenanceRequest.findFirst({
      where: { id, propertyId: { in: propertyIds } },
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, name: true } },
        tenant: { select: { id: true, name: true, phone: true } },
        staff: { select: { id: true, name: true } },
        documents: { select: { id: true, name: true, fileUrl: true, mimeType: true, fileSize: true, uploadedByUserId: true, createdAt: true } },
      },
    });
    if (!maintenance) return res.status(404).json({ error: "Maintenance request not found" });

    res.status(200).json({ maintenance });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.post("/maintenance", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const body = req.body as Record<string, unknown>;
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";

    if (!propertyId || !title || !description) {
      return res.status(400).json({ error: "Validation failed", details: ["propertyId, title, description required"] });
    }

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (!propertyIds.includes(propertyId)) {
      return res.status(403).json({ error: "Not authorized for this property" });
    }

    const unitId = typeof body.unitId === "string" ? body.unitId : undefined;
    const tenantId = typeof body.tenantId === "string" ? body.tenantId : undefined;
    const type = typeof body.type === "string" && (["MAINTENANCE", "REPAIR", "PLUMBING", "ELECTRICAL", "OTHER"] as const).includes(body.type as any)
      ? body.type
      : "OTHER";
    const priority = typeof body.priority === "string" && (["LOW", "MEDIUM", "HIGH", "URGENT"] as const).includes(body.priority as any)
      ? body.priority
      : "MEDIUM";
    const scheduledAt = typeof body.scheduledAt === "string" ? new Date(body.scheduledAt) : undefined;

    const maintenance = await prisma.crmMaintenanceRequest.create({
      data: {
        propertyId,
        unitId,
        tenantId,
        staffId: staff.id,
        title,
        description,
        type: type as any,
        priority: priority as any,
        scheduledAt,
      },
    });

    res.status(201).json({ maintenance });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.patch("/maintenance/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    const existing = await prisma.crmMaintenanceRequest.findFirst({
      where: { id, propertyId: { in: propertyIds } },
    });
    if (!existing) return res.status(404).json({ error: "Maintenance request not found" });

    const body = req.body as Record<string, unknown>;
    const updateData: any = {};

    if (typeof body.title === "string") updateData.title = body.title.trim();
    if (typeof body.description === "string") updateData.description = body.description.trim();
    if (typeof body.type === "string" && (["MAINTENANCE", "REPAIR", "PLUMBING", "ELECTRICAL", "OTHER"] as const).includes(body.type as any)) {
      updateData.type = body.type;
    }
    if (typeof body.status === "string" && (["OPEN", "ASSIGNED", "IN_PROGRESS", "ON_HOLD", "COMPLETED", "CANCELLED"] as const).includes(body.status as any)) {
      updateData.status = body.status;
    }
    if (typeof body.priority === "string" && (["LOW", "MEDIUM", "HIGH", "URGENT"] as const).includes(body.priority as any)) {
      updateData.priority = body.priority;
    }
    if (typeof body.unitId === "string") updateData.unitId = body.unitId;
    if (typeof body.tenantId === "string") updateData.tenantId = body.tenantId;
    if (typeof body.scheduledAt === "string") updateData.scheduledAt = new Date(body.scheduledAt);
    if (body.completedAt === null || (typeof body.completedAt === "string" && body.completedAt)) {
      updateData.completedAt = body.completedAt === null ? null : new Date(body.completedAt);
    }
    if (updateData.status === "COMPLETED" && existing.status !== "COMPLETED" && !updateData.completedAt) {
      updateData.completedAt = new Date();
    }

    const maintenance = await prisma.crmMaintenanceRequest.update({
      where: { id: existing.id },
      data: updateData,
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, name: true } },
        tenant: { select: { id: true, name: true, phone: true } },
        staff: { select: { id: true, name: true } },
      },
    });

    res.status(200).json({ maintenance });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.delete("/maintenance/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    const existing = await prisma.crmMaintenanceRequest.findFirst({
      where: { id, propertyId: { in: propertyIds } },
    });
    if (!existing) return res.status(404).json({ error: "Maintenance request not found" });

    await prisma.crmMaintenanceRequest.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Maintenance documents
staffRouter.post("/maintenance/:id/documents", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    const maintenance = await prisma.crmMaintenanceRequest.findFirst({
      where: { id, propertyId: { in: propertyIds } },
    });
    if (!maintenance) return res.status(404).json({ error: "Maintenance request not found" });

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const fileUrl = typeof body.fileUrl === "string" ? body.fileUrl : "";
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    const fileSize = typeof body.fileSize === "number" ? body.fileSize : 0;

    if (!name || !fileUrl || !mimeType || !fileSize) {
      return res.status(400).json({ error: "Validation failed", details: ["name, fileUrl, mimeType, fileSize required"] });
    }

    const doc = await prisma.crmMaintenanceDocument.create({
      data: {
        maintenanceId: maintenance.id,
        name,
        fileUrl,
        publicId: typeof body.publicId === "string" ? body.publicId : null,
        mimeType,
        fileSize,
        uploadedByUserId: req.user.id,
      },
    });

    res.status(201).json({ document: doc });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// STAFF DOCUMENTS
// ==========================================

staffRouter.get("/documents", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    if (propertyIds.length === 0) return res.status(200).json({ documents: [], total: 0 });

    const category = qp(req, "category");

    const where: any = {
      OR: [
        { propertyId: { in: propertyIds } },
        { unit: { propertyId: { in: propertyIds } } },
        { staffId: staff.id },
      ],
    };
    if (category) where.category = category;

    const documents = await prisma.crmStaffDocument.findMany({
      where: where as any,
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, name: true } },
        staff: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ documents, total: documents.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.post("/documents", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const body = req.body as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const fileUrl = typeof body.fileUrl === "string" ? body.fileUrl : "";
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    const fileSize = typeof body.fileSize === "number" ? body.fileSize : 0;
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : undefined;
    const unitId = typeof body.unitId === "string" ? body.unitId : undefined;
    const category = typeof body.category === "string" ? body.category : undefined;

    if (!name || !fileUrl || !mimeType || !fileSize) {
      return res.status(400).json({ error: "Validation failed", details: ["name, fileUrl, mimeType, fileSize required"] });
    }

    if (propertyId) {
      const propertyIds = await getStaffAssignedPropertyIds(staff.id);
      if (!propertyIds.includes(propertyId)) {
        return res.status(403).json({ error: "Not authorized for this property" });
      }
    }
    if (unitId) {
      const unit = await prisma.crmUnit.findUnique({ where: { id: unitId }, select: { propertyId: true } });
      if (!unit) return res.status(400).json({ error: "Unit not found" });
      const propertyIds = await getStaffAssignedPropertyIds(staff.id);
      if (!propertyIds.includes(unit.propertyId)) {
        return res.status(403).json({ error: "Not authorized for this unit's property" });
      }
    }

    const doc = await prisma.crmStaffDocument.create({
      data: {
        propertyId,
        unitId,
        staffId: staff.id,
        name,
        fileUrl,
        publicId: typeof body.publicId === "string" ? body.publicId : null,
        mimeType,
        fileSize,
        category,
      },
    });

    res.status(201).json({ document: doc });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.delete("/documents/:id", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const propertyIds = await getStaffAssignedPropertyIds(staff.id);
    const doc = await prisma.crmStaffDocument.findFirst({
      where: {
        id,
        OR: [
          { propertyId: { in: propertyIds } },
          { unit: { propertyId: { in: propertyIds } } },
          { staffId: staff.id },
        ],
      },
    });
    if (!doc) return res.status(404).json({ error: "Document not found" });

    await prisma.crmStaffDocument.delete({ where: { id: doc.id } });
    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==========================================
// STAFF NOTIFICATIONS
// ==========================================

staffRouter.get("/notifications", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const unreadOnly = qp(req, "unreadOnly");

    const where: any = { staffId: staff.id };
    if (unreadOnly === "true") where.isRead = false;

    const notifications = await prisma.crmStaffNotification.findMany({
      where: where as any,
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ notifications, total: notifications.length });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.patch("/notifications/:id/read", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    const id = getRouteId(req, res);
    if (id === null) return;

    const notification = await prisma.crmStaffNotification.findFirst({
      where: { id, staffId: staff.id },
    });
    if (!notification) return res.status(404).json({ error: "Notification not found" });

    const updated = await prisma.crmStaffNotification.update({
      where: { id: notification.id },
      data: { isRead: true },
    });

    res.status(200).json({ notification: updated });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

staffRouter.patch("/notifications/read-all", requireAuth, requireRole("STAFF"), async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });

    const staff = await resolveOwnStaff(req.user.id);
    if (!staff) return res.status(403).json({ error: "Staff profile not linked" });

    await prisma.crmStaffNotification.updateMany({
      where: { staffId: staff.id, isRead: false },
      data: { isRead: true },
    });

    res.status(200).json({ success: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});
