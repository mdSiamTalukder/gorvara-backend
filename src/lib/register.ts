import { prisma } from "../db.js";
import type { AuthRole } from "./validate.js";

export type CreateUserWithProfileInput = {
  email: string;
  name: string;
  passwordHash: string;
  role: AuthRole;
  phone?: string;
};

/**
 * Atomically create a User and exactly one matching CRM profile.
 * - TENANT → CrmTenant (status PENDING, phone required by caller validation)
 * - LANDLORD → CrmLandlord (phone optional)
 * - STAFF → CrmStaff (phone optional)
 * - ADMIN → no CRM profile (public registration never reaches here)
 *
 * profile.userId is always the newly created User.id.
 * profile.name is always User.name.
 * profile.email is never set (User.email is source of truth).
 * Any profile failure rolls back the User row.
 */
export async function createUserWithCrmProfile(
  input: CreateUserWithProfileInput
) {
  const { email, name, passwordHash, role, phone } = input;

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email,
        name,
        passwordHash,
        role,
        isActive: true,
      },
    });

    if (role === "TENANT") {
      await tx.crmTenant.create({
        data: {
          userId: user.id,
          name: user.name,
          phone: phone as string,
          status: "PENDING",
        },
      });
    } else if (role === "LANDLORD") {
      await tx.crmLandlord.create({
        data: {
          userId: user.id,
          name: user.name,
          ...(phone ? { phone } : {}),
        },
      });
    } else if (role === "STAFF") {
      await tx.crmStaff.create({
        data: {
          userId: user.id,
          name: user.name,
          ...(phone ? { phone } : {}),
        },
      });
    }

    return user;
  });
}
