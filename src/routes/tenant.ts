import { Router } from "express";
import { prisma } from "../db.js";
import { toSafeUser } from "../lib/safeUser.js";
import { toSafeTenant } from "../lib/safeTenant.js";
import { validateTenantProfilePatch } from "../lib/validate.js";
import { canTransitionApplicationStatus } from "../lib/applicationStatus.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

export const tenantRouter = Router();

/**
 * Resolve CrmTenant for the authenticated user only.
 * Never accepts tenantId from client input (IDOR guard).
 */
async function resolveOwnTenant(userId: string) {
  return prisma.crmTenant.findUnique({ where: { userId } });
}

const OPEN_INVOICE_STATUSES = ["UNPAID", "PARTIALLY_PAID", "OVERDUE"] as const;
const PENDING_REQUEST_STATUSES = [
  "SUBMITTED",
  "IN_REVIEW",
  "IN_PROGRESS",
] as const;

function toMoneyString(value: unknown): string {
  if (value === null || value === undefined) return "0.00";
  const n = typeof value === "number" ? value : Number(String(value));
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(2);
}

function addMoney(a: unknown, b: unknown): number {
  return Number(toMoneyString(a)) + Number(toMoneyString(b));
}

function remainingOnInvoice(amount: unknown, paidAmount: unknown): number {
  const remaining = Number(toMoneyString(amount)) - Number(toMoneyString(paidAmount));
  return remaining > 0 ? remaining : 0;
}

type DashboardLease = {
  id: string;
  startDate: Date;
  endDate: Date | null;
  monthlyRent: string;
  deposit: string;
  status: string;
  property: {
    id: string;
    name: string;
    address: string | null;
    city: string | null;
    type: string | null;
  } | null;
  unit: {
    id: string;
    name: string;
    floor: string | null;
    bedrooms: number | null;
    bathrooms: number | null;
    area: number | null;
    rent: string;
    status: string;
  } | null;
};

type DashboardOpenInvoice = {
  id: string;
  invoiceNumber: string;
  title: string;
  amount: string;
  paidAmount: string;
  issueDate: Date;
  dueDate: Date;
  status: string;
};

type DashboardPendingRequest = {
  id: string;
  subject: string;
  type: string;
  status: string;
  createdAt: Date;
};

type DashboardResponse = {
  lease: DashboardLease | null;
  summary: {
    totalPaid: string;
    outstandingAmount: string;
    openInvoiceCount: number;
    documentCount: number;
    pendingRequestCount: number;
    unreadNotificationCount: number;
  };
  openInvoices: DashboardOpenInvoice[];
  pendingRequests: DashboardPendingRequest[];
};

tenantRouter.get(
  "/profile",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
      });
      if (!user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      res.status(200).json({
        user: toSafeUser(user),
        tenant: toSafeTenant(tenant),
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/dashboard
 *
 * Approved rules:
 * 1. Current lease: newest ACTIVE lease by startDate desc; null if none.
 * 2. Paid amount: CrmInvoice.paidAmount is the source of truth.
 * 3. Outstanding invoices: UNPAID + PARTIALLY_PAID + OVERDUE only.
 * 4. Current-month invoice section: omitted.
 * 5. Pending requests: SUBMITTED, IN_REVIEW, IN_PROGRESS.
 * 6. Empty state: always full shape with null / 0 / [].
 *
 * All queries scoped to the authenticated user's CrmTenant (IDOR-safe).
 */
tenantRouter.get(
  "/dashboard",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const [lease, invoices, documentCount, pendingRequests, unreadCount] =
        await Promise.all([
          prisma.crmLease.findFirst({
            where: { tenantId: tenant.id, status: "ACTIVE" },
            orderBy: { startDate: "desc" },
            include: {
              property: {
                select: {
                  id: true,
                  name: true,
                  address: true,
                  city: true,
                  type: true,
                },
              },
              unit: {
                select: {
                  id: true,
                  name: true,
                  floor: true,
                  bedrooms: true,
                  bathrooms: true,
                  area: true,
                  rent: true,
                  status: true,
                },
              },
            },
          }),
          prisma.crmInvoice.findMany({
            where: { tenantId: tenant.id },
            select: {
              id: true,
              invoiceNumber: true,
              title: true,
              amount: true,
              paidAmount: true,
              issueDate: true,
              dueDate: true,
              status: true,
            },
            orderBy: { dueDate: "asc" },
          }),
          prisma.crmDocument.count({ where: { tenantId: tenant.id } }),
          prisma.crmTenantRequest.findMany({
            where: {
              tenantId: tenant.id,
              status: { in: [...PENDING_REQUEST_STATUSES] },
            },
            select: {
              id: true,
              subject: true,
              type: true,
              status: true,
              createdAt: true,
            },
            orderBy: { createdAt: "desc" },
          }),
          prisma.crmTenantNotification.count({
            where: { tenantId: tenant.id, isRead: false },
          }),
        ]);

      let totalPaid = 0;
      const openInvoices: DashboardOpenInvoice[] = [];
      let outstandingAmount = 0;

      for (const inv of invoices) {
        totalPaid = addMoney(totalPaid, inv.paidAmount);
        if (
          (OPEN_INVOICE_STATUSES as readonly string[]).includes(inv.status)
        ) {
          openInvoices.push({
            id: inv.id,
            invoiceNumber: inv.invoiceNumber,
            title: inv.title,
            amount: toMoneyString(inv.amount),
            paidAmount: toMoneyString(inv.paidAmount),
            issueDate: inv.issueDate,
            dueDate: inv.dueDate,
            status: inv.status,
          });
          outstandingAmount = addMoney(
            outstandingAmount,
            remainingOnInvoice(inv.amount, inv.paidAmount)
          );
        }
      }

      const body: DashboardResponse = {
        lease: lease
          ? {
              id: lease.id,
              startDate: lease.startDate,
              endDate: lease.endDate,
              monthlyRent: toMoneyString(lease.monthlyRent),
              deposit: toMoneyString(lease.deposit),
              status: String(lease.status),
              property: lease.property
                ? {
                    id: lease.property.id,
                    name: lease.property.name,
                    address: lease.property.address,
                    city: lease.property.city,
                    type: lease.property.type,
                  }
                : null,
              unit: lease.unit
                ? {
                    id: lease.unit.id,
                    name: lease.unit.name,
                    floor: lease.unit.floor,
                    bedrooms: lease.unit.bedrooms,
                    bathrooms: lease.unit.bathrooms,
                    area: lease.unit.area,
                    rent: toMoneyString(lease.unit.rent),
                    status: String(lease.unit.status),
                  }
                : null,
            }
          : null,
        summary: {
          totalPaid: toMoneyString(totalPaid),
          outstandingAmount: toMoneyString(outstandingAmount),
          openInvoiceCount: openInvoices.length,
          documentCount,
          pendingRequestCount: pendingRequests.length,
          unreadNotificationCount: unreadCount,
        },
        openInvoices,
        pendingRequests: pendingRequests.map((r) => ({
          id: r.id,
          subject: r.subject,
          type: String(r.type),
          status: String(r.status),
          createdAt: r.createdAt,
        })),
      };

      res.status(200).json(body);
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

type TenantInvoiceListItem = {
  id: string;
  invoiceNumber: string;
  title: string;
  description: string | null;
  amount: string;
  paidAmount: string;
  outstandingAmount: string;
  issueDate: Date;
  dueDate: Date;
  status: string;
  leaseId: string | null;
  propertyId: string;
};

/**
 * GET /api/tenant/invoices
 *
 * Lists only the authenticated TENANT's invoices (IDOR-safe via resolveOwnTenant).
 * Client-supplied tenantId is ignored. paidAmount is the source of truth;
 * outstandingAmount = max(amount - paidAmount, 0). Money serialized as "0.00".
 */
tenantRouter.get(
  "/invoices",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const invoices = await prisma.crmInvoice.findMany({
        where: { tenantId: tenant.id },
        select: {
          id: true,
          invoiceNumber: true,
          title: true,
          description: true,
          amount: true,
          paidAmount: true,
          issueDate: true,
          dueDate: true,
          status: true,
          leaseId: true,
          propertyId: true,
        },
        orderBy: { dueDate: "asc" },
      });

      const items: TenantInvoiceListItem[] = invoices.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        title: inv.title,
        description: inv.description,
        amount: toMoneyString(inv.amount),
        paidAmount: toMoneyString(inv.paidAmount),
        outstandingAmount: toMoneyString(
          remainingOnInvoice(inv.amount, inv.paidAmount)
        ),
        issueDate: inv.issueDate,
        dueDate: inv.dueDate,
        status: String(inv.status),
        leaseId: inv.leaseId,
        propertyId: inv.propertyId,
      }));

      res.status(200).json({
        invoices: items,
        total: items.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

const TENANT_LEASE_SELECT = {
  id: true,
  propertyId: true,
  unitId: true,
  startDate: true,
  endDate: true,
  monthlyRent: true,
  deposit: true,
  status: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  property: {
    select: {
      id: true,
      name: true,
      address: true,
      city: true,
      type: true,
    },
  },
  unit: {
    select: {
      id: true,
      name: true,
      floor: true,
      bedrooms: true,
      bathrooms: true,
      area: true,
      rent: true,
      status: true,
    },
  },
};

type TenantLeaseListItem = {
  id: string;
  propertyId: string;
  unitId: string;
  startDate: Date;
  endDate: Date | null;
  monthlyRent: string;
  deposit: string;
  status: string;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  property: {
    id: string;
    name: string;
    address: string | null;
    city: string | null;
    type: string | null;
  } | null;
  unit: {
    id: string;
    name: string;
    floor: string | null;
    bedrooms: number | null;
    bathrooms: number | null;
    area: number | null;
    rent: string;
    status: string;
  } | null;
};

type TenantLeaseSelectedRow = {
  id: string;
  propertyId: string;
  unitId: string;
  startDate: Date;
  endDate: Date | null;
  monthlyRent: unknown;
  deposit: unknown;
  status: unknown;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  property: {
    id: string;
    name: string;
    address: string | null;
    city: string | null;
    type: string | null;
  };
  unit: {
    id: string;
    name: string;
    floor: string | null;
    bedrooms: number | null;
    bathrooms: number | null;
    area: number | null;
    rent: unknown;
    status: unknown;
  };
};

function toTenantLeaseListItem(lease: TenantLeaseSelectedRow): TenantLeaseListItem {
  return {
    id: lease.id,
    propertyId: lease.propertyId,
    unitId: lease.unitId,
    startDate: lease.startDate,
    endDate: lease.endDate,
    monthlyRent: toMoneyString(lease.monthlyRent),
    deposit: toMoneyString(lease.deposit),
    status: String(lease.status),
    notes: lease.notes,
    createdAt: lease.createdAt,
    updatedAt: lease.updatedAt,
    property: lease.property
      ? {
          id: lease.property.id,
          name: lease.property.name,
          address: lease.property.address,
          city: lease.property.city,
          type: lease.property.type,
        }
      : null,
    unit: lease.unit
      ? {
          id: lease.unit.id,
          name: lease.unit.name,
          floor: lease.unit.floor,
          bedrooms: lease.unit.bedrooms,
          bathrooms: lease.unit.bathrooms,
          area: lease.unit.area,
          rent: toMoneyString(lease.unit.rent),
          status: String(lease.unit.status),
        }
      : null,
  };
}

/**
 * GET /api/tenant/leases
 *
 * Lists only the authenticated TENANT's leases (IDOR-safe via resolveOwnTenant).
 * Client-supplied tenantId is ignored. Includes Property/Unit info.
 */
tenantRouter.get(
  "/leases",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const leases = await prisma.crmLease.findMany({
        where: { tenantId: tenant.id },
        select: TENANT_LEASE_SELECT,
        orderBy: { createdAt: "desc" },
      });

      const items = leases.map(toTenantLeaseListItem);

      res.status(200).json({
        leases: items,
        total: items.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/leases/:id
 *
 * Returns one lease owned by the authenticated TENANT only (IDOR-safe).
 * 404 when the lease does not exist or belongs to another tenant.
 */
tenantRouter.get(
  "/leases/:id",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const lease = await prisma.crmLease.findFirst({
        where: { id: String(req.params.id), tenantId: tenant.id },
        select: TENANT_LEASE_SELECT,
      });
      if (!lease) {
        res.status(404).json({ error: "Lease not found" });
        return;
      }

      res.status(200).json({
        lease: toTenantLeaseListItem(lease),
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/properties
 *
 * Properties the authenticated TENANT is linked to — via lease, rental
 * application, invoice, or assigned unit. IDOR-safe: the tenant is resolved
 * from the authenticated user only; no client-supplied ids are accepted.
 * Returns only the authenticated tenant's own links, never other tenants'
 * data. Empty link set → `{ properties: [], total: 0 }`.
 */
tenantRouter.get(
  "/properties",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const [leases, applications, invoices, unit] = await Promise.all([
        prisma.crmLease.findMany({
          where: { tenantId: tenant.id },
          select: { propertyId: true },
        }),
        prisma.crmRentalApplication.findMany({
          where: { tenantId: tenant.id },
          select: { propertyId: true },
        }),
        prisma.crmInvoice.findMany({
          where: { tenantId: tenant.id },
          select: { propertyId: true },
        }),
        tenant.unitId
          ? prisma.crmUnit.findUnique({
              where: { id: tenant.unitId },
              select: { propertyId: true },
            })
          : Promise.resolve(null),
      ]);

      const propertyIds = [
        ...new Set([
          ...leases.map((l) => l.propertyId),
          ...applications
            .map((a) => a.propertyId)
            .filter((id): id is string => id !== null),
          ...invoices.map((i) => i.propertyId),
          ...(unit ? [unit.propertyId] : []),
        ]),
      ];

      const properties = await prisma.crmProperty.findMany({
        where: { id: { in: propertyIds } },
        select: {
          id: true,
          name: true,
          type: true,
          address: true,
          city: true,
          country: true,
          description: true,
          totalUnits: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "desc" },
      });

      res.status(200).json({
        properties,
        total: properties.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/available-properties
 *
 * Public browsing list for prospective tenants: active properties having
 * at least one AVAILABLE unit. Returns only safe marketing fields —
 * never ownerId or other internal fields. Requires an authenticated
 * TENANT with a linked profile (same gate as other tenant endpoints);
 * browsing is not scoped to the tenant's existing property links.
 */
tenantRouter.get(
  "/available-properties",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const properties = await prisma.crmProperty.findMany({
        where: { isActive: true, units: { some: { status: "AVAILABLE" } } },
        select: {
          id: true,
          name: true,
          type: true,
          address: true,
          city: true,
          country: true,
          description: true,
          _count: { select: { units: { where: { status: "AVAILABLE" } } } },
        },
        orderBy: { createdAt: "desc" },
      });

      res.status(200).json({
        properties: properties.map((p) => ({
          id: p.id,
          name: p.name,
          type: p.type,
          address: p.address,
          city: p.city,
          country: p.country,
          description: p.description,
          availableUnitCount: p._count.units,
        })),
        total: properties.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/properties/:id/units
 *
 * Available units of an active property, for the tenant browse → apply
 * flow. Inactive or unknown properties return 404 (existence of inactive
 * properties is not disclosed); an active property with no available
 * units returns an empty list. Only safe unit fields are returned.
 */
tenantRouter.get(
  "/properties/:id/units",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const property = await prisma.crmProperty.findFirst({
        where: { id: String(req.params.id), isActive: true },
        select: { id: true },
      });
      if (!property) {
        res.status(404).json({ error: "Property not found" });
        return;
      }

      const units = await prisma.crmUnit.findMany({
        where: { propertyId: property.id, status: "AVAILABLE" },
        select: {
          id: true,
          propertyId: true,
          name: true,
          floor: true,
          bedrooms: true,
          bathrooms: true,
          area: true,
          rent: true,
          status: true,
        },
        orderBy: { createdAt: "asc" },
      });

      res.status(200).json({
        units: units.map((u) => ({ ...u, rent: toMoneyString(u.rent) })),
        total: units.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

type TenantApplicationListItem = {
  id: string;
  applicantName: string;
  email: string | null;
  mobile: string;
  currentAddress: string | null;
  permanentAddress: string | null;
  occupation: string | null;
  moveInDate: Date | null;
  status: string;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  listingId: string | null;
  propertyId: string | null;
  unitId: string | null;
  property: {
    id: string;
    name: string;
    address: string | null;
    city: string | null;
    type: string | null;
  } | null;
  unit: {
    id: string;
    name: string;
    floor: string | null;
    bedrooms: number | null;
    bathrooms: number | null;
    area: number | null;
    rent: string;
    status: string;
  } | null;
};

const TENANT_APPLICATION_SELECT = {
  id: true,
  applicantName: true,
  email: true,
  mobile: true,
  currentAddress: true,
  permanentAddress: true,
  occupation: true,
  moveInDate: true,
  status: true,
  submittedAt: true,
  createdAt: true,
  updatedAt: true,
  listingId: true,
  propertyId: true,
  unitId: true,
  property: {
    select: {
      id: true,
      name: true,
      address: true,
      city: true,
      type: true,
    },
  },
  unit: {
    select: {
      id: true,
      name: true,
      floor: true,
      bedrooms: true,
      bathrooms: true,
      area: true,
      rent: true,
      status: true,
    },
  },
};

type TenantApplicationSelectedRow = {
  id: string;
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
  listingId: string | null;
  propertyId: string | null;
  unitId: string | null;
  property: {
    id: string;
    name: string;
    address: string | null;
    city: string | null;
    type: string | null;
  } | null;
  unit: {
    id: string;
    name: string;
    floor: string | null;
    bedrooms: number | null;
    bathrooms: number | null;
    area: number | null;
    rent: unknown;
    status: unknown;
  } | null;
};

function toTenantApplicationListItem(
  app: TenantApplicationSelectedRow
): TenantApplicationListItem {
  return {
    id: app.id,
    applicantName: app.applicantName,
    email: app.email,
    mobile: app.mobile,
    currentAddress: app.currentAddress,
    permanentAddress: app.permanentAddress,
    occupation: app.occupation,
    moveInDate: app.moveInDate,
    status: String(app.status),
    submittedAt: app.submittedAt,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    listingId: app.listingId,
    propertyId: app.propertyId,
    unitId: app.unitId,
    property: app.property
      ? {
          id: app.property.id,
          name: app.property.name,
          address: app.property.address,
          city: app.property.city,
          type: app.property.type,
        }
      : null,
    unit: app.unit
      ? {
          id: app.unit.id,
          name: app.unit.name,
          floor: app.unit.floor,
          bedrooms: app.unit.bedrooms,
          bathrooms: app.unit.bathrooms,
          area: app.unit.area,
          rent: toMoneyString(app.unit.rent),
          status: String(app.unit.status),
        }
      : null,
  };
}

/**
 * GET /api/tenant/applications
 *
 * Lists only the authenticated TENANT's rental applications (IDOR-safe).
 * Client-supplied tenantId is ignored. Includes Property/Unit when linked.
 */
const APPLICATION_FORBIDDEN_FIELDS = [
  "id",
  "tenantId",
  "status",
  "submittedAt",
  "createdAt",
  "updatedAt",
] as const;

type CreateApplicationValidation =
  | {
      ok: true;
      data: {
        applicantName: string;
        mobile: string;
        email?: string | null;
        currentAddress?: string | null;
        permanentAddress?: string | null;
        occupation?: string | null;
        moveInDate?: Date | null;
        listingId?: string | null;
        propertyId?: string | null;
        unitId?: string | null;
      };
    }
  | { ok: false; errors: string[] };

function validateCreateTenantApplication(body: unknown): CreateApplicationValidation {
  const errors: string[] = [];
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }
  const input = body as Record<string, unknown>;
  const forbidden: string[] = [];
  for (const key of APPLICATION_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, key)) forbidden.push(key);
  }
  const allowedKeys = new Set([
    "applicantName",
    "mobile",
    "email",
    "currentAddress",
    "permanentAddress",
    "occupation",
    "moveInDate",
    "listingId",
    "propertyId",
    "unitId",
  ]);
  for (const k of Object.keys(input)) {
    if (!allowedKeys.has(k) && !forbidden.includes(k)) forbidden.push(k);
  }
  if (forbidden.length > 0) {
    return { ok: false, errors: [`forbidden field(s): ${forbidden.join(", ")}`] };
  }

  const applicantName =
    typeof input.applicantName === "string" ? input.applicantName.trim() : "";
  const mobile = typeof input.mobile === "string" ? input.mobile.trim() : "";

  if (!applicantName) errors.push("applicantName is required");
  else if (applicantName.length < 1 || applicantName.length > 200) errors.push("applicantName must be between 1 and 200 characters");

  if (!mobile) errors.push("mobile is required");
  else if (mobile.length < 1 || mobile.length > 50) errors.push("mobile must be between 1 and 50 characters");

  let email: string | null | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "email")) {
    if (input.email === null || input.email === "") email = null;
    else if (typeof input.email !== "string") errors.push("email must be a string or null");
    else email = input.email.trim();
  }

  const optionalString = (key: string): string | null | undefined => {
    if (!Object.prototype.hasOwnProperty.call(input, key)) return undefined;
    if (input[key] === null) return null;
    if (typeof input[key] !== "string") {
      errors.push(`${key} must be a string or null`);
      return undefined;
    }
    return (input[key] as string).trim();
  };

  const currentAddress = optionalString("currentAddress");
  const permanentAddress = optionalString("permanentAddress");
  const occupation = optionalString("occupation");

  let moveInDate: Date | null | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "moveInDate")) {
    if (input.moveInDate === null || input.moveInDate === "") moveInDate = null;
    else if (typeof input.moveInDate !== "string") errors.push("moveInDate must be a string or null");
    else {
      const d = new Date(input.moveInDate);
      if (Number.isNaN(d.getTime())) errors.push("moveInDate is invalid");
      else moveInDate = d;
    }
  }

  const optionalId = (key: string): string | null | undefined => {
    if (!Object.prototype.hasOwnProperty.call(input, key)) return undefined;
    if (input[key] === null || input[key] === "") return null;
    if (typeof input[key] !== "string") {
      errors.push(`${key} must be a string or null`);
      return undefined;
    }
    return input[key] as string;
  };

  const listingId = optionalId("listingId");
  const propertyId = optionalId("propertyId");
  const unitId = optionalId("unitId");

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    data: {
      applicantName,
      mobile,
      ...(email !== undefined ? { email } : {}),
      ...(currentAddress !== undefined ? { currentAddress } : {}),
      ...(permanentAddress !== undefined ? { permanentAddress } : {}),
      ...(occupation !== undefined ? { occupation } : {}),
      ...(moveInDate !== undefined ? { moveInDate } : {}),
      ...(listingId !== undefined ? { listingId } : {}),
      ...(propertyId !== undefined ? { propertyId } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
    },
  };
}

type PatchApplicationValidation =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; errors: string[] };

/**
 * PATCH /api/tenant/applications/:id body validation.
 * Same editable/forbidden key sets as create, but every field is optional
 * and at least one editable field must be present.
 */
function validatePatchTenantApplication(body: unknown): PatchApplicationValidation {
  const errors: string[] = [];
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }
  const input = body as Record<string, unknown>;
  const allowedKeys = new Set([
    "applicantName",
    "mobile",
    "email",
    "currentAddress",
    "permanentAddress",
    "occupation",
    "moveInDate",
    "listingId",
    "propertyId",
    "unitId",
  ]);
  const forbidden: string[] = [];
  for (const key of APPLICATION_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, key)) forbidden.push(key);
  }
  for (const k of Object.keys(input)) {
    if (!allowedKeys.has(k) && !forbidden.includes(k)) forbidden.push(k);
  }
  if (forbidden.length > 0) {
    return { ok: false, errors: [`forbidden field(s): ${forbidden.join(", ")}`] };
  }
  if (!Object.keys(input).some((k) => allowedKeys.has(k))) {
    return { ok: false, errors: ["at least one editable field is required"] };
  }

  const data: Record<string, unknown> = {};

  if (Object.prototype.hasOwnProperty.call(input, "applicantName")) {
    const applicantName =
      typeof input.applicantName === "string" ? input.applicantName.trim() : "";
    if (!applicantName) errors.push("applicantName must be a non-empty string");
    else if (applicantName.length > 200)
      errors.push("applicantName must be between 1 and 200 characters");
    else data.applicantName = applicantName;
  }

  if (Object.prototype.hasOwnProperty.call(input, "mobile")) {
    const mobile = typeof input.mobile === "string" ? input.mobile.trim() : "";
    if (!mobile) errors.push("mobile must be a non-empty string");
    else if (mobile.length > 50) errors.push("mobile must be between 1 and 50 characters");
    else data.mobile = mobile;
  }

  if (Object.prototype.hasOwnProperty.call(input, "email")) {
    if (input.email === null || input.email === "") data.email = null;
    else if (typeof input.email !== "string") errors.push("email must be a string or null");
    else data.email = input.email.trim();
  }

  const optionalString = (key: string) => {
    if (!Object.prototype.hasOwnProperty.call(input, key)) return;
    if (input[key] === null) {
      data[key] = null;
      return;
    }
    if (typeof input[key] !== "string") {
      errors.push(`${key} must be a string or null`);
      return;
    }
    data[key] = (input[key] as string).trim();
  };

  optionalString("currentAddress");
  optionalString("permanentAddress");
  optionalString("occupation");

  if (Object.prototype.hasOwnProperty.call(input, "moveInDate")) {
    if (input.moveInDate === null || input.moveInDate === "") data.moveInDate = null;
    else if (typeof input.moveInDate !== "string") errors.push("moveInDate must be a string or null");
    else {
      const d = new Date(input.moveInDate);
      if (Number.isNaN(d.getTime())) errors.push("moveInDate is invalid");
      else data.moveInDate = d;
    }
  }

  const optionalId = (key: string) => {
    if (!Object.prototype.hasOwnProperty.call(input, key)) return;
    if (input[key] === null || input[key] === "") {
      data[key] = null;
      return;
    }
    if (typeof input[key] !== "string") {
      errors.push(`${key} must be a string or null`);
      return;
    }
    data[key] = input[key] as string;
  };

  optionalId("listingId");
  optionalId("propertyId");
  optionalId("unitId");

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, data };
}

/**
 * POST /api/tenant/applications
 *
 * Creates a rental application for the authenticated TENANT only.
 * tenantId and status are never taken from the client.
 */
tenantRouter.post(
  "/applications",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const validation = validateCreateTenantApplication(req.body);
      if (!validation.ok) {
        res.status(400).json({ error: "Validation failed", details: validation.errors });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const { data } = validation;

      if (data.listingId) {
        const listing = await prisma.marketplaceListing.findUnique({ where: { id: data.listingId }, select: { id: true } });
        if (!listing) {
          res.status(400).json({ error: "Validation failed", details: ["listingId is invalid"] });
          return;
        }
      }
      if (data.propertyId) {
        const property = await prisma.crmProperty.findUnique({ where: { id: data.propertyId }, select: { id: true } });
        if (!property) {
          res.status(400).json({ error: "Validation failed", details: ["propertyId is invalid"] });
          return;
        }
      }
      if (data.unitId) {
        const unit = await prisma.crmUnit.findUnique({ where: { id: data.unitId }, select: { id: true } });
        if (!unit) {
          res.status(400).json({ error: "Validation failed", details: ["unitId is invalid"] });
          return;
        }
      }

      // Duplicate application: same tenant + same property/unit with no listing
      // (the (tenantId, listingId) unique constraint only covers linked listings).
      if (!data.listingId && data.propertyId && data.unitId) {
        const duplicate = await prisma.crmRentalApplication.findFirst({
          where: {
            tenantId: tenant.id,
            propertyId: data.propertyId,
            unitId: data.unitId,
          },
          select: { id: true },
        });
        if (duplicate) {
          res.status(409).json({ error: "Application already exists" });
          return;
        }
      }

      const created = await prisma.crmRentalApplication.create({
        data: {
          tenantId: tenant.id,
          applicantName: data.applicantName,
          mobile: data.mobile,
          ...(data.email !== undefined ? { email: data.email } : {}),
          ...(data.currentAddress !== undefined ? { currentAddress: data.currentAddress } : {}),
          ...(data.permanentAddress !== undefined ? { permanentAddress: data.permanentAddress } : {}),
          ...(data.occupation !== undefined ? { occupation: data.occupation } : {}),
          ...(data.moveInDate !== undefined ? { moveInDate: data.moveInDate } : {}),
          ...(data.listingId !== undefined ? { listingId: data.listingId } : {}),
          ...(data.propertyId !== undefined ? { propertyId: data.propertyId } : {}),
          ...(data.unitId !== undefined ? { unitId: data.unitId } : {}),
        },
        select: {
          id: true,
          applicantName: true,
          email: true,
          mobile: true,
          currentAddress: true,
          permanentAddress: true,
          occupation: true,
          moveInDate: true,
          status: true,
          submittedAt: true,
          createdAt: true,
          updatedAt: true,
          listingId: true,
          propertyId: true,
          unitId: true,
          tenantId: true,
        },
      });

      res.status(201).json({ application: created });
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
        res.status(409).json({ error: "Application already exists" });
        return;
      }
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

tenantRouter.get(
  "/applications",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const applications = await prisma.crmRentalApplication.findMany({
        where: { tenantId: tenant.id },
        select: TENANT_APPLICATION_SELECT,
        orderBy: { createdAt: "desc" },
      });

      const items = applications.map(toTenantApplicationListItem);

      res.status(200).json({
        applications: items,
        total: items.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/applications/:id
 *
 * Returns one application owned by the authenticated TENANT only (IDOR-safe).
 */
tenantRouter.get(
  "/applications/:id",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const application = await prisma.crmRentalApplication.findFirst({
        where: { id: String(req.params.id), tenantId: tenant.id },
        select: TENANT_APPLICATION_SELECT,
      });
      if (!application) {
        res.status(404).json({ error: "Application not found" });
        return;
      }

      res.status(200).json({
        application: toTenantApplicationListItem(application),
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * POST /api/tenant/applications/:id/submit
 *
 * DRAFT → SUBMITTED for the authenticated TENANT's own application.
 * Sets submittedAt when it is currently null.
 */
tenantRouter.post(
  "/applications/:id/submit",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const existing = await prisma.crmRentalApplication.findFirst({
        where: { id: String(req.params.id), tenantId: tenant.id },
        select: { id: true, status: true, submittedAt: true },
      });
      if (!existing) {
        res.status(404).json({ error: "Application not found" });
        return;
      }

      if (!canTransitionApplicationStatus(existing.status, "SUBMITTED")) {
        res.status(409).json({
          error: "Invalid status transition",
          details: [`cannot submit application from status ${existing.status}`],
        });
        return;
      }

      const application = await prisma.crmRentalApplication.update({
        where: { id: existing.id },
        data: {
          status: "SUBMITTED" as any,
          ...(existing.submittedAt === null ? { submittedAt: new Date() } : {}),
        },
      });

      res.status(200).json({ application });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * PATCH /api/tenant/applications/:id
 *
 * Edits the authenticated TENANT's own application while it is still DRAFT.
 * status/tenantId/submittedAt/timestamps are never client-writable.
 */
tenantRouter.patch(
  "/applications/:id",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const validation = validatePatchTenantApplication(req.body);
      if (!validation.ok) {
        res.status(400).json({ error: "Validation failed", details: validation.errors });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const existing = await prisma.crmRentalApplication.findFirst({
        where: { id: String(req.params.id), tenantId: tenant.id },
        select: { id: true, status: true },
      });
      if (!existing) {
        res.status(404).json({ error: "Application not found" });
        return;
      }

      if (String(existing.status) !== "DRAFT") {
        res.status(409).json({
          error: "Application cannot be edited",
          details: [`application must be in DRAFT status (current: ${existing.status})`],
        });
        return;
      }

      const data = validation.data;
      const listingId = "listingId" in data ? (data.listingId as string | null) : undefined;
      const propertyId = "propertyId" in data ? (data.propertyId as string | null) : undefined;
      const unitId = "unitId" in data ? (data.unitId as string | null) : undefined;

      if (listingId) {
        const listing = await prisma.marketplaceListing.findUnique({ where: { id: listingId }, select: { id: true } });
        if (!listing) {
          res.status(400).json({ error: "Validation failed", details: ["listingId is invalid"] });
          return;
        }
      }
      if (propertyId) {
        const property = await prisma.crmProperty.findUnique({ where: { id: propertyId }, select: { id: true } });
        if (!property) {
          res.status(400).json({ error: "Validation failed", details: ["propertyId is invalid"] });
          return;
        }
      }
      if (unitId) {
        const unit = await prisma.crmUnit.findUnique({ where: { id: unitId }, select: { id: true } });
        if (!unit) {
          res.status(400).json({ error: "Validation failed", details: ["unitId is invalid"] });
          return;
        }
      }

      const application = await prisma.crmRentalApplication.update({
        where: { id: existing.id },
        data,
      });

      res.status(200).json({ application });
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
        res.status(409).json({ error: "Application already exists" });
        return;
      }
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * DELETE /api/tenant/applications/:id
 *
 * Hard-deletes the authenticated TENANT's own application.
 * Not allowed once the application is APPROVED or REJECTED.
 */
tenantRouter.delete(
  "/applications/:id",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const existing = await prisma.crmRentalApplication.findFirst({
        where: { id: String(req.params.id), tenantId: tenant.id },
        select: { id: true, status: true },
      });
      if (!existing) {
        res.status(404).json({ error: "Application not found" });
        return;
      }

      const status = String(existing.status);
      if (status === "APPROVED" || status === "REJECTED") {
        res.status(409).json({
          error: "Application cannot be deleted",
          details: [`application in status ${status} can no longer be deleted`],
        });
        return;
      }

      await prisma.crmRentalApplication.delete({ where: { id: existing.id } });
      res.status(200).json({ success: true });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

type TenantPaymentListItem = {
  id: string;
  invoiceId: string;
  amount: string;
  method: string;
  status: string;
  transactionId: string | null;
  reference: string | null;
  paidAt: Date;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  invoice: {
    id: string;
    invoiceNumber: string;
    title: string;
    propertyId: string;
    leaseId: string | null;
    property: {
      id: string;
      name: string;
      address: string | null;
      city: string | null;
      type: string | null;
    } | null;
    lease: {
      id: string;
      startDate: Date;
      endDate: Date | null;
      monthlyRent: string;
      status: string;
      unit: {
        id: string;
        name: string;
        floor: string | null;
      } | null;
    } | null;
  };
};

/**
 * GET /api/tenant/payments
 *
 * Payment history via invoice.tenantId (CrmPayment has no direct tenantId).
 * amount/status/method come from schema as stored — never recomputed.
 * Client-supplied tenantId is ignored.
 */
tenantRouter.get(
  "/payments",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const payments = await prisma.crmPayment.findMany({
        where: { invoice: { tenantId: tenant.id } },
        select: {
          id: true,
          invoiceId: true,
          amount: true,
          method: true,
          status: true,
          transactionId: true,
          reference: true,
          paidAt: true,
          notes: true,
          createdAt: true,
          updatedAt: true,
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
              title: true,
              propertyId: true,
              leaseId: true,
              property: {
                select: {
                  id: true,
                  name: true,
                  address: true,
                  city: true,
                  type: true,
                },
              },
              lease: {
                select: {
                  id: true,
                  startDate: true,
                  endDate: true,
                  monthlyRent: true,
                  status: true,
                  unit: {
                    select: {
                      id: true,
                      name: true,
                      floor: true,
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { paidAt: "desc" },
      });

      const items: TenantPaymentListItem[] = payments.map((p) => ({
        id: p.id,
        invoiceId: p.invoiceId,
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
          propertyId: p.invoice.propertyId,
          leaseId: p.invoice.leaseId,
          property: p.invoice.property
            ? {
                id: p.invoice.property.id,
                name: p.invoice.property.name,
                address: p.invoice.property.address,
                city: p.invoice.property.city,
                type: p.invoice.property.type,
              }
            : null,
          lease: p.invoice.lease
            ? {
                id: p.invoice.lease.id,
                startDate: p.invoice.lease.startDate,
                endDate: p.invoice.lease.endDate,
                monthlyRent: toMoneyString(p.invoice.lease.monthlyRent),
                status: String(p.invoice.lease.status),
                unit: p.invoice.lease.unit
                  ? {
                      id: p.invoice.lease.unit.id,
                      name: p.invoice.lease.unit.name,
                      floor: p.invoice.lease.unit.floor,
                    }
                  : null,
              }
            : null,
        },
      }));

      res.status(200).json({
        payments: items,
        total: items.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

type TenantDocumentListItem = {
  id: string;
  name: string;
  fileUrl: string;
  mimeType: string;
  fileSize: number;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * GET /api/tenant/documents
 *
 * Lists only the authenticated TENANT's documents (IDOR-safe).
 * Exposes only safe schema fields (no publicId / secrets).
 * No download or storage system is invented — fileUrl is returned as stored.
 */
tenantRouter.get(
  "/documents",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const documents = await prisma.crmDocument.findMany({
        where: { tenantId: tenant.id },
        select: {
          id: true,
          name: true,
          fileUrl: true,
          mimeType: true,
          fileSize: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "desc" },
      });

      const items: TenantDocumentListItem[] = documents.map((doc) => ({
        id: doc.id,
        name: doc.name,
        fileUrl: doc.fileUrl,
        mimeType: doc.mimeType,
        fileSize: doc.fileSize,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      }));

      res.status(200).json({
        documents: items,
        total: items.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

const REQUEST_TYPES = [
  "MAINTENANCE",
  "REPAIR",
  "PLUMBING",
  "ELECTRICAL",
  "OTHER",
] as const;

const REQUEST_FORBIDDEN_FIELDS = [
  "id",
  "tenantId",
  "status",
  "createdAt",
  "updatedAt",
  "password",
  "passwordHash",
] as const;

type TenantRequestListItem = {
  id: string;
  subject: string;
  description: string;
  type: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
};

function toRequestListItem(r: {
  id: string;
  subject: string;
  description: string;
  type: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}): TenantRequestListItem {
  return {
    id: r.id,
    subject: r.subject,
    description: r.description,
    type: String(r.type),
    status: String(r.status),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

type CreateRequestValidation =
  | { ok: true; data: { subject: string; description: string; type?: string } }
  | { ok: false; errors: string[] };

function validateCreateTenantRequest(body: unknown): CreateRequestValidation {
  const errors: string[] = [];
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }

  const input = body as Record<string, unknown>;
  const forbidden: string[] = [];
  for (const key of REQUEST_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, key)) {
      forbidden.push(key);
    }
  }
  const allowedKeys = new Set(["subject", "description", "type"]);
  for (const k of Object.keys(input)) {
    if (!allowedKeys.has(k) && !forbidden.includes(k)) {
      forbidden.push(k);
    }
  }
  if (forbidden.length > 0) {
    return {
      ok: false,
      errors: [`forbidden field(s): ${forbidden.join(", ")}`],
    };
  }

  const subject =
    typeof input.subject === "string" ? input.subject.trim() : "";
  const description =
    typeof input.description === "string" ? input.description.trim() : "";

  if (!subject) {
    errors.push("subject is required");
  } else if (subject.length < 2 || subject.length > 200) {
    errors.push("subject must be between 2 and 200 characters");
  }

  if (!description) {
    errors.push("description is required");
  } else if (description.length < 2 || description.length > 2000) {
    errors.push("description must be between 2 and 2000 characters");
  }

  let type: string | undefined;
  if (
    Object.prototype.hasOwnProperty.call(input, "type") &&
    input.type !== undefined &&
    input.type !== null &&
    input.type !== ""
  ) {
    if (
      typeof input.type !== "string" ||
      !(REQUEST_TYPES as readonly string[]).includes(input.type)
    ) {
      errors.push("type is invalid");
    } else {
      type = input.type;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      subject,
      description,
      ...(type ? { type } : {}),
    },
  };
}

/**
 * GET /api/tenant/requests
 *
 * Lists only the authenticated TENANT's requests (IDOR-safe).
 */
tenantRouter.get(
  "/requests",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const requests = await prisma.crmTenantRequest.findMany({
        where: { tenantId: tenant.id },
        select: {
          id: true,
          subject: true,
          description: true,
          type: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "desc" },
      });

      res.status(200).json({
        requests: requests.map(toRequestListItem),
        total: requests.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * POST /api/tenant/requests
 *
 * Creates a request for the authenticated TENANT only.
 * tenantId and status are never taken from the client —
 * status defaults to schema value SUBMITTED.
 */
tenantRouter.post(
  "/requests",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const validation = validateCreateTenantRequest(req.body);
      if (!validation.ok) {
        res.status(400).json({
          error: "Validation failed",
          details: validation.errors,
        });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const { data } = validation;
      const created = await prisma.crmTenantRequest.create({
        data: {
          tenantId: tenant.id,
          subject: data.subject,
          description: data.description,
          ...(data.type
            ? { type: data.type as (typeof REQUEST_TYPES)[number] }
            : {}),
          // status omitted → schema default SUBMITTED
        },
        select: {
          id: true,
          subject: true,
          description: true,
          type: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      res.status(201).json({
        request: toRequestListItem(created),
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * GET /api/tenant/notifications
 *
 * Lists only the authenticated TENANT's notifications (IDOR-safe).
 */
tenantRouter.get(
  "/notifications",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const notifications = await prisma.crmTenantNotification.findMany({
        where: { tenantId: tenant.id },
        select: {
          id: true,
          title: true,
          message: true,
          isRead: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: "desc" },
      });

      res.status(200).json({
        notifications,
        total: notifications.length,
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * PATCH /api/tenant/notifications/:id/read
 *
 * Marks one of the authenticated TENANT's notifications as read.
 * Returns 404 when not found or owned by another tenant.
 */
tenantRouter.patch(
  "/notifications/:id/read",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const id = String(req.params.id);
      const existing = await prisma.crmTenantNotification.findFirst({
        where: { id, tenantId: tenant.id },
        select: { id: true },
      });
      if (!existing) {
        res.status(404).json({ error: "Notification not found" });
        return;
      }

      const updated = await prisma.crmTenantNotification.update({
        where: { id },
        data: { isRead: true },
        select: {
          id: true,
          title: true,
          message: true,
          isRead: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      res.status(200).json({ notification: updated });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * PATCH /api/tenant/profile
 *
 * Email update policy (explicit):
 * - `email` writes User.email only (login identity, unique).
 * - CrmTenant.email is intentionally NOT updated here to avoid dual-write drift.
 *
 * `name` updates both User.name and CrmTenant.name (same person display name)
 * `phone` / `address` update CrmTenant only.
 * Forbidden keys in the body → 400 (never silently ignored for security fields).
 */
tenantRouter.patch(
  "/profile",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const validation = validateTenantProfilePatch(req.body);
      if (!validation.ok) {
        res.status(400).json({
          error: "Validation failed",
          details: validation.errors,
        });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const { data } = validation;

      const userUpdate: {
        name?: string;
        email?: string;
      } = {};
      const tenantUpdate: {
        name?: string;
        phone?: string;
        address?: string | null;
      } = {};

      if (data.name !== undefined) {
        userUpdate.name = data.name;
        tenantUpdate.name = data.name;
      }
      if (data.email !== undefined) {
        // User.email only — see policy above
        userUpdate.email = data.email;
      }
      if (data.phone !== undefined) {
        tenantUpdate.phone = data.phone;
      }
      if (data.address !== undefined) {
        tenantUpdate.address = data.address === "" ? null : data.address;
      }

      // Reject email already taken by another user
      if (data.email !== undefined) {
        const existing = await prisma.user.findUnique({
          where: { email: data.email },
        });
        if (existing && existing.id !== req.user.id) {
          res.status(409).json({ error: "Unable to update profile" });
          return;
        }
      }

      const [user, updatedTenant] = await prisma.$transaction([
        prisma.user.update({
          where: { id: req.user.id },
          data: userUpdate,
        }),
        prisma.crmTenant.update({
          where: { id: tenant.id },
          data: tenantUpdate,
        }),
      ]);

      res.status(200).json({
        user: toSafeUser(user),
        tenant: toSafeTenant(updatedTenant),
      });
    } catch (err) {
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === "P2002"
      ) {
        res.status(409).json({ error: "Unable to update profile" });
        return;
      }
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /api/tenant/payments — initiate a payment (PENDING only)
tenantRouter.post(
  "/payments",
  requireAuth,
  requireRole("TENANT"),
  async (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const tenant = await resolveOwnTenant(req.user.id);
      if (!tenant) {
        res.status(403).json({ error: "Tenant profile not linked" });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const invoiceId =
        typeof body.invoiceId === "string" ? body.invoiceId.trim() : "";
      const amount = body.amount !== undefined ? Number(body.amount) : NaN;
      const method =
        typeof body.method === "string" ? body.method.trim() : "";
      const reference =
        typeof body.reference === "string" ? body.reference.trim() : null;
      const transactionId =
        typeof body.transactionId === "string"
          ? body.transactionId.trim()
          : null;
      const notes =
        typeof body.notes === "string" ? body.notes.trim() : null;

      const VALID_METHODS = [
        "CASH",
        "BANK_TRANSFER",
        "MOBILE_BANKING",
        "CARD",
        "CHEQUE",
        "OTHER",
      ] as const;

      const errors: string[] = [];

      if (!invoiceId) {
        errors.push("invoiceId is required");
      }

      if (!VALID_METHODS.includes(method as (typeof VALID_METHODS)[number])) {
        errors.push(
          "method is required and must be CASH, BANK_TRANSFER, MOBILE_BANKING, CARD, CHEQUE, or OTHER"
        );
      }

      if (!Number.isFinite(amount) || amount <= 0) {
        errors.push("amount must be a positive number");
      }

      if (errors.length > 0) {
        res.status(400).json({ error: "Validation failed", details: errors });
        return;
      }

      // Verify invoice ownership at database level (IDOR guard)
      const invoice = await prisma.crmInvoice.findFirst({
        where: { id: invoiceId, tenantId: tenant.id },
        select: {
          id: true,
          amount: true,
          paidAmount: true,
          status: true,
        },
      });

      if (!invoice) {
        res.status(404).json({ error: "Invoice not found" });
        return;
      }

      const remaining =
        Number(invoice.amount) - Number(invoice.paidAmount);
      if (amount > remaining + 0.0001) {
        res.status(400).json({
          error: "Validation failed",
          details: ["amount exceeds remaining invoice balance"],
        });
        return;
      }

      // Create PENDING payment record only — do not modify invoice or create collection
      const payment = await prisma.crmPayment.create({
        data: {
          invoiceId: invoice.id,
          amount,
          method: method as
            | "CASH"
            | "BANK_TRANSFER"
            | "MOBILE_BANKING"
            | "CARD"
            | "CHEQUE"
            | "OTHER",
          status: "PENDING",
          transactionId,
          reference,
          notes,
        },
      });

      res.status(201).json({
        payment: {
          id: payment.id,
          invoiceId: payment.invoiceId,
          amount: toMoneyString(payment.amount),
          method: String(payment.method),
          status: String(payment.status),
          transactionId: payment.transactionId,
          reference: payment.reference,
          notes: payment.notes,
          paidAt: payment.paidAt,
          createdAt: payment.createdAt,
          updatedAt: payment.updatedAt,
        },
        message: "Payment initiated. Status: PENDING.",
      });
    } catch {
      res.status(500).json({ error: "Internal server error" });
    }
  }
);
