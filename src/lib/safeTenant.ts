export type SafeTenant = {
  id: string;
  userId: string | null;
  unitId: string | null;
  name: string;
  email: string | null;
  phone: string;
  address: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
};

type TenantRow = {
  id: string;
  userId: string | null;
  unitId: string | null;
  name: string;
  email: string | null;
  phone: string;
  address: string | null;
  status: string | { toString(): string };
  createdAt: Date;
  updatedAt: Date;
  nid?: string | null;
  passport?: string | null;
};

/** Strip nid/passport and any other sensitive tenant fields. */
export function toSafeTenant(tenant: TenantRow): SafeTenant {
  return {
    id: tenant.id,
    userId: tenant.userId,
    unitId: tenant.unitId,
    name: tenant.name,
    email: tenant.email,
    phone: tenant.phone,
    address: tenant.address,
    status: String(tenant.status),
    createdAt: tenant.createdAt,
    updatedAt: tenant.updatedAt,
  };
}
