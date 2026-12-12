export type AuthRole = "ADMIN" | "LANDLORD" | "TENANT" | "STAFF";

export const PUBLIC_REGISTRATION_ROLES: readonly AuthRole[] = [
  "TENANT",
  "LANDLORD",
  "STAFF",
] as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type RegisterInput = {
  email?: unknown;
  name?: unknown;
  password?: unknown;
  role?: unknown;
  phone?: unknown;
};

export type RegisterData = {
  email: string;
  name: string;
  password: string;
  role: AuthRole;
  phone?: string;
};

export type ValidationResult =
  | { ok: true; data: RegisterData }
  | { ok: false; errors: string[] };

function isAuthRole(value: unknown): value is AuthRole {
  return (
    value === "ADMIN" ||
    value === "LANDLORD" ||
    value === "TENANT" ||
    value === "STAFF"
  );
}

function parsePhone(raw: unknown): { phone?: string; invalid: boolean } {
  if (raw === undefined || raw === null || raw === "") {
    return { invalid: false };
  }
  if (typeof raw !== "string") {
    return { invalid: true };
  }
  const phone = raw.trim();
  if (!phone) {
    return { invalid: false };
  }
  return { phone, invalid: false };
}

export function validateRegisterInput(body: unknown): ValidationResult {
  const errors: string[] = [];
  const input = (body ?? {}) as RegisterInput;

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  const rawRole = input.role;
  const phoneParse = parsePhone(input.phone);

  if (!email) {
    errors.push("email is required");
  } else if (email.length > 254 || !EMAIL_RE.test(email)) {
    errors.push("email is invalid");
  }

  if (!name) {
    errors.push("name is required");
  } else if (name.length < 2 || name.length > 100) {
    errors.push("name must be between 2 and 100 characters");
  }

  if (!password) {
    errors.push("password is required");
  } else if (password.length < 8) {
    errors.push("password must be at least 8 characters");
  } else if (password.length > 128) {
    errors.push("password must be at most 128 characters");
  }

  if (phoneParse.invalid) {
    errors.push("phone must be a string");
  }

  let role: AuthRole = "TENANT";
  let roleValid = true;
  if (rawRole !== undefined && rawRole !== null && rawRole !== "") {
    if (!isAuthRole(rawRole)) {
      errors.push("role is invalid");
      roleValid = false;
    } else if (!PUBLIC_REGISTRATION_ROLES.includes(rawRole)) {
      errors.push("role is not allowed for public registration");
      roleValid = false;
    } else {
      role = rawRole;
    }
  }

  const phone = phoneParse.phone;
  if (roleValid) {
    if (role === "TENANT") {
      if (!phone) {
        errors.push("phone is required");
      } else if (phone.length < 5 || phone.length > 30) {
        errors.push("phone must be between 5 and 30 characters");
      }
    } else if (phone && (phone.length < 5 || phone.length > 30)) {
      errors.push("phone must be between 5 and 30 characters");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      email,
      name,
      password,
      role,
      ...(phone ? { phone } : {}),
    },
  };
}

export type LoginInput = {
  email?: unknown;
  password?: unknown;
};

export type LoginValidation =
  | { ok: true; data: { email: string; password: string } }
  | { ok: false; errors: string[] };

export function validateLoginInput(body: unknown): LoginValidation {
  const errors: string[] = [];
  const input = (body ?? {}) as LoginInput;

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";

  if (!email) {
    errors.push("email is required");
  } else if (!EMAIL_RE.test(email)) {
    errors.push("email is invalid");
  }

  if (!password) {
    errors.push("password is required");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, data: { email, password } };
}

/** Fields a tenant may never send on profile PATCH. */
export const TENANT_PROFILE_FORBIDDEN_FIELDS = [
  "id",
  "userId",
  "tenantId",
  "unitId",
  "role",
  "isActive",
  "status",
  "passwordHash",
  "password",
  "nid",
  "passport",
  "createdAt",
  "updatedAt",
  "lastLoginAt",
] as const;

export type TenantProfilePatchInput = {
  name?: unknown;
  email?: unknown;
  phone?: unknown;
  address?: unknown;
};

export type TenantProfilePatchData = {
  name?: string;
  email?: string;
  phone?: string;
  address?: string;
};

export type TenantProfilePatchValidation =
  | { ok: true; data: TenantProfilePatchData; forbidden: string[] }
  | { ok: false; errors: string[] };

/**
 * Validates partial tenant profile updates.
 * - Rejects any forbidden key present in the body (even if null/undefined value key is sent).
 * - Requires at least one allowed field.
 * - Policy (documented): email updates User.email only; CrmTenant.email is not written here.
 */
export function validateTenantProfilePatch(body: unknown): TenantProfilePatchValidation {
  const errors: string[] = [];
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }

  const input = body as Record<string, unknown>;
  const forbidden: string[] = [];
  for (const key of TENANT_PROFILE_FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, key)) {
      forbidden.push(key);
    }
  }
  // Also reject unknown keys not in the allowlist
  const allowedKeys = new Set(["name", "email", "phone", "address"]);
  const unknownKeys = Object.keys(input).filter((k) => !allowedKeys.has(k));
  for (const k of unknownKeys) {
    if (!forbidden.includes(k)) forbidden.push(k);
  }
  if (forbidden.length > 0) {
    return {
      ok: false,
      errors: [`forbidden field(s): ${forbidden.join(", ")}`],
    };
  }

  const data: TenantProfilePatchData = {};
  const hasAny =
    Object.prototype.hasOwnProperty.call(input, "name") ||
    Object.prototype.hasOwnProperty.call(input, "email") ||
    Object.prototype.hasOwnProperty.call(input, "phone") ||
    Object.prototype.hasOwnProperty.call(input, "address");

  if (!hasAny) {
    errors.push("at least one of name, email, phone, address is required");
  }

  if (Object.prototype.hasOwnProperty.call(input, "name")) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length < 2 || name.length > 100) {
      errors.push("name must be between 2 and 100 characters");
    } else {
      data.name = name;
    }
  }

  if (Object.prototype.hasOwnProperty.call(input, "email")) {
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      errors.push("email is invalid");
    } else {
      data.email = email;
    }
  }

  if (Object.prototype.hasOwnProperty.call(input, "phone")) {
    const phone = typeof input.phone === "string" ? input.phone.trim() : "";
    if (!phone || phone.length < 5 || phone.length > 30) {
      errors.push("phone must be between 5 and 30 characters");
    } else {
      data.phone = phone;
    }
  }

  if (Object.prototype.hasOwnProperty.call(input, "address")) {
    if (input.address === null) {
      data.address = "";
    } else if (typeof input.address === "string") {
      const address = input.address.trim();
      if (address.length > 500) {
        errors.push("address must be at most 500 characters");
      } else {
        data.address = address;
      }
    } else {
      errors.push("address must be a string");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, data, forbidden: [] };
}
