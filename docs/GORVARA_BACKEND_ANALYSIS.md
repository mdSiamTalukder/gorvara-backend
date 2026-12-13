# Gorvara Backend — READ-ONLY Analysis Report

> **Scope:** Static analysis only. No code, schema, migrations, or tests were modified.
> **Date:** 2026-12-13
> **Repo:** `/Users/apple/Desktop/Siam/Gorvara-Backend` (git: 1 commit `40475f5 Initial commit`, plus uncommitted work — see §10)
> **Purpose:** Give Kilo Code a complete, verified picture so it can implement the next API safely.

---

## 1. Executive Summary

Gorvara is an Express 5 + Prisma 7 (Postgres, driver adapter `@prisma/adapter-pg`) property-management backend with 4 app roles (`ADMIN`, `LANDLORD`, `TENANT`, `STAFF`), JWT cookie auth (`gorvara_session`), and **111 HTTP endpoints** across 6 routers + `/health`.

| Area | State |
|---|---|
| Prisma schema | **33 models, 19 enums**, ~984 lines |
| SmartDraw ERD | **28 tables** (4 screenshots) |
| Schema vs ERD | Mostly aligned; **5 Prisma-only models**, **2 ERD-only column sets**, 1 table renamed (`Entity` → `MarketplaceFavorite`) |
| Endpoints | 111 total: auth 9, tenant 12, landlord 34, staff 17, admin 5, super-admin 33, health 1 |
| Test files | 15 files, **343 `it()` cases**, 0 skipped |
| Endpoint test coverage | **≈79/111 (71%)** — all auth/tenant/admin/super-admin covered; **19 landlord + 12 staff endpoints untested** |
| Postman | 2 collections, **56 requests** — staff+admin (22) and super-admin (34) only; **no tenant/landlord/auth collections** |
| Biggest ERD gap | **Marketplace module: 5 tables, 0 endpoints** |
| Biggest workflow gap | **Tenant requests are created but no role can ever change their status** (dead workflow) |
| Models with zero API | 10 (see §6) |
| Models read-only | 6 (payments, documents, notifications, lease templates, communications, reports) |

**Next API recommendation (in order):** see §7. Primary: **Tenant Request status workflow** (`PATCH` by LANDLORD/STAFF) — closes a dead-end workflow with zero new dependencies. Runner-up: **Marketplace Listings API** — largest ERD-vs-code delta.

---

## 2. Repository Map

```
Gorvara-Backend/
├── prisma/
│   ├── schema.prisma                 (984 lines — source of truth for schema)
│   └── migrations/
│       ├── 20261208091927_init/               (28 tables)
│       └── 20261210000000_add_staff_api_models/ (33 tables: +5 staff-era)
├── fix_staff_schema.sql               (idempotent DDL mirror of migration 2 — not a Prisma migration)
├── src/
│   ├── app.ts          (55)  router mounts, 404, error handler
│   ├── server.ts       (6)   listen
│   ├── config.ts       (26)  DATABASE_URL, JWT_SECRET, cookie name, bcrypt rounds, JWT expiry 8h
│   ├── db.ts           (10)  PrismaClient + PrismaPg adapter
│   ├── lib/
│   │   ├── password.ts     (10)  bcrypt hash/verify
│   │   ├── register.ts     (69)  atomic User + CRM profile creation ($transaction)
│   │   ├── session.ts      (96)  JWT issue/verify, in-memory jti denylist, issuer `gorvara-backend`
│   │   ├── validate.ts     (290) register/login/tenant-profile validators
│   │   ├── safeUser.ts     (35)  strips passwordHash
│   │   └── safeTenant.ts   (43)  strips nid/passport
│   ├── middleware/auth.ts  (73)  requireAuth, requireRole
│   └── routes/
│       ├── auth.ts       (138)   9 endpoints
│       ├── tenant.ts    (1451)  12 endpoints
│       ├── landlord.ts   (692)  34 endpoints
│       ├── staff.ts      (675)  17 endpoints
│       ├── admin.ts      (239)   5 endpoints
│       └── superAdmin.ts (1975) 33 endpoints
├── tests/                (15 files, 6,193 lines, 343 tests)
├── postman/              (2 collections + 1 environment)
└── docs/smartdraw/       (4 PNG screenshots)
```

**Stack:** express ^5.3, jsonwebtoken, bcryptjs, cookie-parser, cors, dotenv. **No** zod, multer, helmet, rate-limit, or test framework beyond `node --test` + supertest.
**Scripts:** `npm test` → `node --import tsx --test tests/**/*.test.ts`; `npm run typecheck` → `tsc --noEmit`.

---

## 3. SmartDraw ERD vs Prisma Schema

### 3.1 Table inventory

| # | SmartDraw table (screenshots) | Prisma model | Status |
|---|---|---|---|
| 1 | User | `User` | ✅ match |
| 2 | CRM_TENANT | `CrmTenant` | ✅ match |
| 3 | CRM_LANDLORD | `CrmLandlord` | ⚠️ Prisma adds `phone String?` (not in ERD) |
| 4 | CRM_STAFF | `CrmStaff` | ✅ match |
| 5 | CRM_PROPERTY | `CrmProperty` | ✅ match |
| 6 | CRM_UNIT | `CrmUnit` | ✅ match (incl. `@@unique([propertyId, name])` shown as UQ) |
| 7 | CRM_RENTAL_APPLICATION | `CrmRentalApplication` | ✅ match (4 FKs + `@@unique([tenantId, listingId])`) |
| 8 | CRM_LEASE | `CrmLease` | ✅ match |
| 9 | CRM_INVOICE | `CrmInvoice` | ✅ match (UQ invoiceNumber) |
| 10 | CRM_PAYMENT | `CrmPayment` | ✅ match |
| 11 | CRM_EXPENSE | `CrmExpense` | ✅ match |
| 12 | CRM_COLLECTION | `CrmCollection` | ✅ match (UQ paymentId) |
| 13 | CRM_DOCUMENT | `CrmDocument` | ✅ match |
| 14 | CRM_TENANT_REQUEST | `CrmTenantRequest` | ✅ match |
| 15 | CRM_TENANT_NOTIFICATION | `CrmTenantNotification` | ✅ match |
| 16 | CRM_LEASE_TEMPLATE | `CrmLeaseTemplate` | ✅ match |
| 17 | CRM_HOUSEHOLD_MEMBER | `CrmHouseholdMember` | ✅ match (incl. `isEmergencyContact`) |
| 18 | CRM_EMERGENCY_CONTACT | `CrmEmergencyContact` | ✅ match |
| 19 | CRM_UNIT_TYPE | `CrmUnitType` | ✅ match |
| 20 | CRM_REMINDER_SCHEDULE | `CrmReminderSchedule` | ✅ match |
| 21 | CRM_VENDOR | `CrmVendor` | ✅ match |
| 22 | CRM_REPORT | `CrmReport` | ⚠️ **ERD has `fileUrl`, `generatedAt`; Prisma lacks both** |
| 23 | CRM_COMMUNICATION | `CrmCommunication` | ⚠️ **ERD has `attachmentUrl`, `status`, `sentAt`, `readAt`; Prisma lacks all 4** |
| 24 | MARKETPLACE_LISTING | `MarketplaceListing` | ⚠️ bottom half matches; **top 12 fields unverifiable** (screenshot gap, see §9) |
| 25 | MARKETPLACE_IMAGE | `MarketplaceImage` | ⚠️ most fields visible & match; **`width/height/bytes/format` unverifiable** (gap) |
| 26 | MARKETPLACE_INQUIRY | `MarketplaceInquiry` | ✅ match |
| 27 | MARKETPLACE_VIEWING | `MarketplaceViewing` | ✅ match |
| 28 | **Entity** (id, userId, listingId, createdAt) | `MarketplaceFavorite` | ⚠️ **renamed**; Prisma adds `@@unique([userId, listingId])` |
| — | *(not in ERD)* | `CrmStaffAssignment` | ➕ Prisma-only (staff migration) |
| — | *(not in ERD)* | `CrmMaintenanceRequest` | ➕ Prisma-only |
| — | *(not in ERD)* | `CrmMaintenanceDocument` | ➕ Prisma-only |
| — | *(not in ERD)* | `CrmStaffNotification` | ➕ Prisma-only |
| — | *(not in ERD)* | `CrmStaffDocument` | ➕ Prisma-only |

**Counts:** SmartDraw 28 tables ↔ Prisma init migration 28 tables ↔ Prisma schema today **33 models** (+5 staff-era).

### 3.2 Column-level divergences (actionable)

1. **`CrmReport` — ERD ahead of Prisma.** ERD: `…, filters Text?, fileUrl String?, generatedAt DateTime?, createdAt, updatedAt`. Prisma (`schema.prisma:701-716`): no `fileUrl`, no `generatedAt`. *If reports ever persist files, a migration is required before any API.*
2. **`CrmCommunication` — ERD ahead of Prisma.** ERD: `…, message Text?, attachmentUrl String?, status String, sentAt DateTime?, readAt DateTime?, …`. Prisma (`schema.prisma:664-684`): stops at `message`, then timestamps. *Same migration-first caveat.*
3. **`CrmLandlord.phone`** — Prisma-only (harmless superset; used by register `createUserWithCrmProfile`).
4. **`Entity` → `MarketplaceFavorite`** — naming drift; behaviorally equivalent (+ unique constraint).
5. **5 staff-era models** exist only in Prisma — ERD predates staff API work. Expected, not a defect.

### 3.3 Enums

Prisma defines **19 enums** (`schema.prisma:18-163`): `CrmRole, CrmTenantStatus, CrmUnitStatus, CrmApplicationStatus, CrmTenantRequestType, CrmTenantRequestStatus, CrmLeaseStatus, CrmInvoiceStatus, CrmPaymentStatus, CrmPaymentMethod, CrmExpenseStatus, CrmExpenseCategory, CrmMaintenanceStatus, CrmMaintenancePriority, MarketplaceListingType, MarketplaceListingStatus, MarketplaceInquiryStatus, MarketplaceViewingStatus, MarketplaceImageProvider`.

ERD screenshots reference 17 of these as column types; `CrmMaintenanceStatus`/`CrmMaintenancePriority` are staff-era and absent from ERD. **Enum member values are not printed on the screenshots → parity of values is unverifiable (§9).**

Notable values used by code:
- `CrmTenantRequestStatus`: `SUBMITTED → IN_REVIEW → IN_PROGRESS → COMPLETED | REJECTED` (`schema.prisma` + `tenant.ts:19-23`)
- `CrmApplicationStatus` default `DRAFT`; `CrmLeaseStatus` default `DRAFT`; `CrmInvoiceStatus` default `UNPAID`
- `MarketplaceListingStatus`: `DRAFT, PENDING, APPROVED, PUBLISHED, REJECTED, UNPUBLISHED, SOLD, RENTED`

---

## 4. Database Relationships (Prisma)

### 4.1 Core graph

```
User ──1:1── CrmLandlord ──1:N── CrmProperty ──1:N── CrmUnit
 │  │                 │                    │
 │  │                 └──1:N── CrmStaffAssignment ──N:1── CrmStaff ──1:1── User
 │  ├──1:1── CrmStaff
 │  ├──1:1── CrmTenant ──N:1── CrmUnit
 │  │            ├──1:N── CrmRentalApplication ──N:1── MarketplaceListing?
 │  │            ├──1:N── CrmLease ──N:1── {tenant, property, unit}   [all Restrict]
 │  │            ├──1:N── CrmInvoice ──N:1── {tenant, property}       [Restrict], lease? [SetNull]
 │  │            │             ├──1:N── CrmPayment ──1:0..1── CrmCollection
 │  │            │             ├──1:N── CrmCollection ──N:1── User (collectedBy)
 │  │            │             └──1:N── CrmReminderSchedule?
 │  │            ├──1:N── CrmDocument | CrmTenantRequest | CrmTenantNotification   [Cascade]
 │  │            ├──1:N── CrmHouseholdMember | CrmEmergencyContact                [Cascade]
 │  │            ├──1:N── CrmCommunication? (tenantId)                            [SetNull]
 │  │            └──1:N── CrmMaintenanceRequest?                                   [SetNull]
 │  ├──1:N── CrmExpense (createdBy)          [Restrict]
 │  ├──1:N── CrmCollection (collectedBy)     [Restrict]
 │  ├──1:N── CrmLeaseTemplate (createdBy)    [SetNull]
 │  ├──1:N── CrmReport (generatedBy)         [Restrict]
 │  ├──1:N── CrmCommunication sender/receiver[Restrict]
 │  ├──1:N── CrmMaintenanceDocument uploadedBy [Restrict]
 │  ├──1:N── MarketplaceListing seller       [SetNull]
 │  ├──1:N── MarketplaceInquiry sender       [SetNull]
 │  ├──1:N── MarketplaceViewing requester    [SetNull]
 │  └──1:N── MarketplaceFavorite             [Cascade]
 │
MarketplaceListing ──1:N── MarketplaceImage | Inquiry | Viewing | Favorite  [Cascade]
                    └──0..1── CrmProperty?, CrmUnit?                        [SetNull]
CrmProperty ──1:N── CrmUnitType?, MarketplaceListing?, CrmExpense?, CrmStaffDocument?
             └──1:N── CrmLease/CrmInvoice [Restrict], CrmMaintenanceRequest [Restrict]
CrmStaffAssignment ──N:1── {CrmStaff, CrmLandlord, CrmProperty?}  [all Cascade]
CrmMaintenanceRequest ──1:N── CrmMaintenanceDocument [Cascade]
```

### 4.2 Referential-action policy (important for Kilo Code)

| On-delete | Relations |
|---|---|
| **Restrict** (financial/core integrity) | lease→tenant/property/unit; invoice→tenant/property; payment→invoice; collection→invoice; expense→createdBy user; report→generator; communication→sender/receiver; maintenanceRequest→property; maintenanceDocument→uploadedBy user |
| **Cascade** (dependent children) | documents/requests/notifications/household/emergency per tenant; unit→property; images/inquiries/viewings/favorites→listing; maintenanceDocument→request; staffAssignment→staff/landlord/property; staffDocument→property/unit |
| **SetNull** (optional links) | tenant.userId/unitId; landlord/staff userId; property.ownerId; application tenant/listing/property/unit; invoice.lease; collection.payment; reminder tenant/invoice; listing seller/property/unit; inquiry.sender; viewing.requester; maintenance unit/tenant/staff; staffDocument.staff |

### 4.3 Key uniqueness / indexes

- `User.email` UQ · `CrmTenant.userId` UQ · `CrmLandlord.userId` UQ · `CrmStaff.userId` UQ
- `CrmUnit @@unique([propertyId, name])` · `CrmInvoice.invoiceNumber` UQ
- `CrmRentalApplication @@unique([tenantId, listingId])`
- `CrmCollection.paymentId` UQ (nullable) · `CrmPayment.transactionId` indexed
- `CrmStaffAssignment @@unique([staffId, landlordId, propertyId])`
- `MarketplaceFavorite @@unique([userId, listingId])` · `MarketplaceImage.publicId` UQ · `MarketplaceListing.legacyId` UQ
- Money columns: `Decimal(12,2)` (CRM) / `Decimal(14,2)` (marketplace price/deposit)

### 4.4 Integrity gaps visible in code (not schema)

- **`CrmPayment` is never written by any route.** Collections update `CrmInvoice.paidAmount` directly (`landlord.ts:618-644`, `staff.ts:207-233`); `CrmCollection.paymentId` stays `NULL`. Payments only appear via `tenant.ts:838` reads (tests seed rows via Prisma directly).
- **`CrmStaffAssignment` is never created by any route** — only `findMany`/`count`/`updateMany` (`staff.ts:12,20,143`, `admin.ts:40,188,230`, `superAdmin.ts:1743`). Rows must be seeded manually.
- **`CrmTenantNotification` / `CrmDocument` / `CrmCommunication` / `CrmReport` rows are never created by routes** (reads only — see §6).

---

## 5. API Inventory (existing)

Base URL in Postman env: `{{base_url}} = http://localhost:3000`. Cookie `gorvara_session` (Bearer also accepted by `readToken` in session lib). Mounts in `src/app.ts:30-35`.

### 5.1 Auth — `/api/auth` (9) — `src/routes/auth.ts`

| # | Method + path | Line | Notes |
|---|---|---|---|
| 1 | POST `/register` | 17 | public; roles TENANT/LANDLORD/STAFF only (ADMIN excluded) |
| 2 | POST `/login` | 60 | sets cookie; updates `lastLoginAt` |
| 3 | POST `/logout` | 101 | denylists jti |
| 4 | GET `/me` | 116 | requireAuth |
| 5 | GET `/admin-only` | 120 | role-guard test route |
| 6 | GET `/landlord-only` | 124 | role-guard test route |
| 7 | GET `/staff-only` | 128 | role-guard test route |
| 8 | GET `/tenant-only` | 132 | role-guard test route |
| 9 | GET `/any-auth` | 136 | any authenticated |

### 5.2 Tenant — `/api/tenant` (12) — `src/routes/tenant.ts`

| # | Method + path | Line | IDOR guard |
|---|---|---|---|
| 1 | GET `/profile` | 100 | `resolveOwnTenant` (:14) |
| 2 | PATCH `/profile` | 1359 | `validateTenantProfilePatch` |
| 3 | GET `/dashboard` | 148 | lease + invoices + counts (lease only via dashboard — no GET /leases) |
| 4 | GET `/invoices` | 333 | ignores client `tenantId` |
| 5 | POST `/applications` | 573 | validates `listingId` exists if given |
| 6 | GET `/applications` | 665 | own only |
| 7 | GET `/payments` | 821 | own only (reads `CrmPayment`) |
| 8 | GET `/documents` | 963 | own only (read-only module) |
| 9 | GET `/requests` | 1145 | own only |
| 10 | POST `/requests` | 1193 | `validateCreateTenantRequest` (:1066); status forced to schema default `SUBMITTED` |
| 11 | GET `/notifications` | 1255 | own only |
| 12 | PATCH `/notifications/:id/read` | 1301 | ownership-checked update |

### 5.3 Landlord — `/api/landlord` (34) — `src/routes/landlord.ts`

All routes: `requireAuth` + `requireRole("LANDLORD")` + `resolveOwnLandlord` (:7) scoping.

| Group | Endpoints (line) |
|---|---|
| Dashboard | GET `/dashboard` (18) |
| Properties | GET `/properties` (51), GET `/:id` (63), POST (76), PATCH `/:id` (103), DELETE `/:id` (130) |
| Units | GET `/units` (150), GET `/:id` (162), POST (175), PATCH `/:id` (205), DELETE `/:id` (231) |
| Tenants (read-only) | GET `/tenants` (252), GET `/:id` (267) |
| Applications | GET (284), GET `/:id` (299), PATCH `/:id/status` (312) |
| Leases | GET (330), GET `/:id` (342), POST (355), PATCH `/:id` (394), POST `/:id/terminate` (418) |
| Templates | GET `/lease-templates` (433) — read-only |
| Invoices | GET (439), GET `/:id` (449), POST (565) |
| Expenses | GET (461), POST (471), PATCH `/:id` (527), DELETE `/:id` (552) — **no GET `/:id`** |
| Collections | GET (505), POST (602) — transactionally updates invoice paidAmount/status |
| Documents (read-only) | GET (516), GET `/:id` (653) |
| Reports | GET `/reports/summary` (665) — computed on the fly, does **not** persist `CrmReport` |

### 5.4 Staff — `/api/staff` (17) — `src/routes/staff.ts`

All: `requireRole("STAFF")` + `resolveOwnStaff` (:7) + property-scope via `crmStaffAssignment`.

| Group | Endpoints (line) |
|---|---|
| Profile | GET `/profile` (63), PATCH `/profile` (93) |
| Assignments | GET `/assignments` (136) — read-only; **no create endpoint exists anywhere** |
| Collections | GET (159), POST (181) |
| Maintenance | GET (238), GET `/:id` (275), POST (304), PATCH `/:id` (355), DELETE `/:id` (412) |
| Maintenance docs | POST `/:id/documents` (436) |
| Staff documents | GET (484), POST (521), DELETE `/:id` (576) |
| Notifications | GET (610), PATCH `/:id/read` (633), PATCH `/read-all` (659) |

### 5.5 Admin — `/api/admin` (5) — `src/routes/admin.ts`

`requireRole("ADMIN")`: GET `/staff` (30), GET `/:id` (58), POST `/staff` (81, uses `createUserWithCrmProfile`), PATCH `/:id` (130, also `updateMany` deactivates assignments), DELETE `/:id` (209, soft-deactivate).

### 5.6 Super-admin — `/api/super-admin` (33) — `src/routes/superAdmin.ts`

All `requireRole("ADMIN")`:

| Group | Endpoints (line) |
|---|---|
| Meta | GET `/roles` (30), GET `/dashboard` (1018), GET `/financial-report` (1083), GET `/occupancy-report` (1126) |
| Users | GET (50), GET `/:id` (107), POST (198), PATCH `/:id` (140), PATCH `/:id/status` (259), PATCH `/:id/role` (298), DELETE `/:id` (337), GET `/:id/activity` (385) |
| Landlords | GET (450), GET `/:id` (507), PATCH `/:id` (543), PATCH `/:id/status` (636) |
| Tenants | GET (712), GET `/:id` (772), PATCH `/:id` (815), PATCH `/:id/status` (908), GET `/:id/leases` (969) |
| Properties | GET (1162), GET `/:id` (1231), POST (1547), PATCH `/:id` (1612), PATCH `/:id/status` (1689), DELETE `/:id` (1725) |
| Units | GET (1303), GET `/:id` (1386), POST (1772), PATCH `/:id` (1855), PATCH `/:id/status` (1489), DELETE `/:id` (1938) |

### 5.7 Health

GET `/health` → `{status:"ok"}` (`app.ts:24`).

---

## 6. Missing APIs — model-by-model coverage

### 6.1 Models with ZERO route usage

| Model | ERD? | Evidence |
|---|---|---|
| `CrmVendor` | ✅ | no `prisma.crmVendor.*` anywhere in `src/` |
| `CrmReminderSchedule` | ✅ | zero references |
| `CrmHouseholdMember` | ✅ | zero references |
| `CrmEmergencyContact` | ✅ | zero references |
| `CrmUnitType` | ✅ | zero references |
| `MarketplaceImage` | ✅ | zero references |
| `MarketplaceInquiry` | ✅ | zero references |
| `MarketplaceViewing` | ✅ | zero references |
| `MarketplaceFavorite` | ✅ (`Entity`) | zero references |
| `MarketplaceListing` | ✅ | **only** `tenant.ts:599` existence check on application create — no browse/detail/CRUD |

### 6.2 Models with READ-ONLY or broken-write coverage

| Model | What exists | What's missing |
|---|---|---|
| `CrmPayment` | GET tenant payments (`tenant.ts:838`) | **no create route** — payments never recorded; `CrmCollection.paymentId` never set |
| `CrmDocument` | GET tenant (`:963`) + landlord (`:516,653`) | no upload/create/delete (staff documents module exists as pattern) |
| `CrmTenantNotification` | GET + mark-read (`tenant.ts:1255,1301`) | **no create route** — notifications can never appear |
| `CrmTenantRequest` | tenant GET+POST (`:1145,1193`) | **no status-update route for LANDLORD/STAFF/ADMIN** — enum has 5 states, workflow dead after `SUBMITTED` |
| `CrmLeaseTemplate` | landlord GET (`:433`) | no create/update/delete |
| `CrmCommunication` | counted/listed in super-admin user activity (`superAdmin.ts:359,397`) | no send/list/read API |
| `CrmReport` | counted/listed in user activity (`:358,415`); landlord summary computed live (`landlord.ts:665`) | no create/persist API; schema also missing ERD columns (§3.2) |
| `CrmStaffAssignment` | staff GET (`staff.ts:136`), admin count/updateMany | **no create API** — cannot assign staff to landlord/property at runtime |
| `CrmStaffNotification` | staff read + mark-read (`:610-666`) | no create route |
| `CrmMaintenanceDocument` | staff POST (`:462`), super-admin activity | no list/delete for non-staff |

### 6.3 Role-level capability gaps (vs ERD intent)

- **TENANT:** no lease endpoint (dashboard-embedded only), no invoice detail, no document upload, no household/emergency contacts, no marketplace browse/favorites/inquiries/viewings, cannot see request status progression (nothing advances it).
- **LANDLORD:** cannot respond to tenant requests, cannot view maintenance, cannot record payments, no lease-template CRUD, no vendor, no staff-assignment management, no communications.
- **STAFF:** most endpoints untested (§7); no tenant-request handling; no invoice/lease access.
- **ADMIN/SUPER-ADMIN:** no marketplace moderation (ERD `PENDING→APPROVED` flow has no endpoint), no staff-assignment creation, no finance writes.

---

## 7. Test & Postman Coverage

### 7.1 Tests (15 files, 343 cases, 0 skipped)

| File | Cases | Covers |
|---|---|---|
| `tests/auth.test.ts` | 22 | register (44,120), login (188-259), logout (270), me (265,288,306,317,323), **role matrix 390-423** (all 5 guard routes × 4 roles) |
| `tests/registerProfile.test.ts` | 13 | register→profile linking, login (393) |
| `tests/tenantProfile.test.ts` | 16 | GET/PATCH profile, IDOR |
| `tests/tenantDashboard.test.ts` | 18 | dashboard aggregation; seeds `crmPayment` directly |
| `tests/tenantInvoices.test.ts` | 16 | invoice list scoping |
| `tests/tenantPayments.test.ts` | 14 | payments read; seeds payments via Prisma |
| `tests/tenantDocuments.test.ts` | 9 | document list scoping (read-only) |
| `tests/tenantRequests.test.ts` | 15 | GET/POST requests, validation, IDOR, default status |
| `tests/tenantNotifications.test.ts` | 4 | list + mark-read |
| `tests/tenantApplications.test.ts` | 18 | application create/list, listing validation |
| `tests/landlordPart1.test.ts` | 4 | dashboard 401/403, property flow, isolation |
| `tests/landlordPart2.test.ts` | 6 | expenses, **collections→invoice status math**, overpayment reject |
| `tests/landlordPart3.test.ts` | 6 | reports/summary, isolation, financial accuracy |
| `tests/staffAdmin.test.ts` | 19 | full admin staff CRUD + staff profile/assignments + maintenance patch guard |
| `tests/superAdmin.test.ts` | 163 | **every** super-admin endpoint (33 describes, lines 117-2121) |

### 7.2 Endpoint coverage matrix

| Module | Endpoints | Tested | Untested |
|---|---|---|---|
| auth | 9 | **9** | — |
| tenant | 12 | **12** | — |
| admin | 5 | **5** | — |
| super-admin | 33 | **33** | — |
| landlord | 34 | 15 | **19** |
| staff | 17 | 5 | **12** |
| health | 1 | 0 | 1 |
| **total** | **111** | **79 (71%)** | **32** |

**Untested landlord (19):** PATCH/DELETE `/properties/:id`; GET `/units`, `/units/:id`, PATCH/DELETE `/units/:id`; GET `/tenants`, `/tenants/:id`; GET `/applications/:id`; GET `/leases`, `/leases/:id`, PATCH `/leases/:id`; GET `/lease-templates`; GET `/invoices` (list); PATCH/DELETE `/expenses/:id`; GET `/collections`; GET `/documents`, `/documents/:id`.

**Untested staff (12):** GET/POST `/collections`; GET `/maintenance/:id`; POST `/maintenance`; DELETE `/maintenance/:id`; POST `/maintenance/:id/documents`; GET/POST/DELETE `/documents`; GET `/notifications`; PATCH `/notifications/:id/read`; PATCH `/notifications/read-all`.

### 7.3 Test-quality findings

1. **Vacuous isolation test:** `tests/landlordPart2.test.ts:40` asserts `GET /api/landlord/expenses/:id` → 404 for cross-landlord access, but **no such route exists** (`landlord.ts` has only GET-collection, POST, PATCH, DELETE). It always 404s via the global handler — proves nothing about scoping. (Adding `GET /expenses/:id` would make this test meaningful.)
2. Tests hit a **real database** (direct Prisma in suites) — no mocking; `DATABASE_URL` + `JWT_SECRET` required (`.env` provides both).
3. No `.skip`/`.todo` anywhere.

### 7.4 Postman (56 requests)

| Collection | Requests | Coverage |
|---|---|---|
| `Gorvara-Staff-API.postman_collection.json` | 22 | login + **16/17 staff** (missing `PATCH /notifications/read-all`) + **5/5 admin** |
| `Gorvara-Super-Admin-API.postman_collection.json` | 34 | login + **33/33 super-admin** |
| *(none)* | — | **auth (beyond login), tenant, landlord — no collections** |

---

## 8. Recommended Implementation Order (for Kilo Code)

### Primary recommendation — next API #1

**Tenant Request status workflow:**
- `PATCH /api/landlord/requests/:id/status` (and optionally `PATCH /api/staff/requests/:id/status`)
- Body: `{ status: "IN_REVIEW" | "IN_PROGRESS" | "COMPLETED" | "REJECTED" }`
- Why: closes a **dead workflow** — tenants create requests (`tenant.ts:1193`) but *no route in the entire codebase* can advance `CrmTenantRequestStatus`. Enum + dashboard pending-count (`PENDING_REQUEST_STATUSES`, `tenant.ts:19-23`) already anticipate the flow.
- Why first: zero new dependencies, follows established patterns exactly (`resolveOwnLandlord` ownership scope → find request via tenant→leases/property ownership → validate status transition → update → 200/404/400), small blast radius, high product value.
- Files to touch: `src/routes/landlord.ts` (new route), optionally `src/routes/staff.ts`, `tests/landlordPart4.test.ts` (new) or extend `tests/tenantRequests.test.ts`.

### Full ordered backlog

| # | API / module | Rationale | Depends on |
|---|---|---|---|
| **1** | **Tenant Request status (LANDLORD, then STAFF)** | Dead workflow; zero deps; completes ERD's 5-state enum | existing schema only |
| **2** | **Marketplace Listings API** (`GET /api/marketplace/listings` public browse, `GET /:id`, seller CRUD under LANDLORD or auth) | **Largest ERD gap** (5 tables, 0 endpoints); application flow already references `listingId` (`tenant.ts:599`) | none for read; decide seller role |
| **3** | **Marketplace Images / Inquiries / Viewings / Favorites** | Completes marketplace graph; favorites = ERD `Entity` table | #2; file-upload decision for images |
| **4** | **Staff Assignment management** (`POST/PATCH /api/admin/staff-assignments`) | Table exists + is used for scoping but **can only be seeded via SQL** today | admin pattern (`admin.ts`) |
| **5** | **Payment recording** (`POST /api/landlord/invoices/:id/payments` or extend collections to write `CrmPayment` + set `collection.paymentId`) | Financial integrity; `CrmPayment` currently write-dead | decide: extend collection txn vs separate endpoint |
| **6** | **Tenant document upload** (`POST /api/tenant/documents`, DELETE) | Read-only today; staff documents (`staff.ts:521`) is the pattern | **file-storage decision** (no multer; `fileUrl` is plain string today) |
| **7** | **Household members + Emergency contacts CRUD** (tenant-scoped) | 2 ERD tables, 0 endpoints, simple CRUD | `resolveOwnTenant` pattern |
| **8** | **Notification creation hooks** (on invoice create, request status change, lease activate) | Read side exists; nothing ever creates rows | #1 (request events) |
| **9** | **Vendor CRUD** (landlord) | ERD table, 0 endpoints, trivial | none |
| **10** | **Lease template CRUD** (landlord) | Read-only today | none |
| **11** | **Communications send/list** | ERD has 4 columns Prisma lacks → **migration first** (§3.2) | schema migration |
| **12** | **Reminder schedules + scheduler** | Needs cron/out-of-band worker — outside current process model | infra decision |
| — | **Schema migrations for `CrmReport.fileUrl/generatedAt` and `CrmCommunication.attachmentUrl/status/sentAt/readAt`** | Required *before* any API on those models | product confirmation ERD is authoritative |

### Suggested first PR shape (API #1)

```
PATCH /api/landlord/requests/:id/status
  requireAuth + requireRole("LANDLORD")
  resolveOwnLandlord(userId)            // landlord.ts:7
  crmTenantRequest.findFirst({
    id, tenant: { leases: { some: { property: { ownerId: landlord.id } } } }
  })  // mirrors documents scoping at landlord.ts:516,653
  validate status ∈ allowed transitions (SUBMITTED→{IN_REVIEW,REJECTED},
                                       IN_REVIEW→{IN_PROGRESS,COMPLETED,REJECTED},
                                       IN_PROGRESS→{COMPLETED,REJECTED},
                                       terminal: COMPLETED/REJECTED → 400)
  update → 200 { request } | 404 | 400 | 403 | 401
Tests: 401, 403 (non-landlord), cross-landlord 404, invalid status 400,
       happy path + transition matrix, tenant sees new status via GET /api/tenant/requests
```

---

## 9. Risks & Dependencies

1. **No validation library.** All validation is hand-rolled (`validate.ts`, plus inline validators at `tenant.ts:463,1066`). New routes must follow the local `validateX(body): {ok, errors|data}` convention — do not introduce zod without an explicit decision.
2. **No file-upload middleware.** `package.json` has no multer/busboy. Any document/image API needs a storage decision (Cloudinary-style URL string vs local upload). `MarketplaceImage.provider` enum (`LEGACY|CLOUDINARY`) implies external hosting.
3. **Money handling.** Invoice math uses float + epsilon (`0.0001`) in transactions (`landlord.ts:614-641`). Payment API must stay inside the same transaction pattern; never trust client `paidAmount`.
4. **IDOR discipline.** Every route must use `resolveOwnLandlord` / `resolveOwnTenant` / `resolveOwnStaff` — never accept `tenantId`/`landlordId` from the client (tenant list/create explicitly ignore client-supplied ids).
5. **Referential Restrict.** Deleting a lease/invoice/payment throws at DB level — endpoints must map to 409/400, not 500.
6. **Auth/session.** 8h JWT, in-memory jti denylist (lost on restart), cookie `SameSite` default, CORS from `CORS_ORIGIN` env (defaults to reflect-all with credentials — fine for dev, tighten for prod). No rate limiting anywhere.
7. **Express 5.** Async errors: routes use explicit try/catch (pattern must be preserved); `express.json({limit:"100kb"})` — large uploads will 413.
8. **Enum transitions.** Status machines are implicit in code; there is no shared transition table. API #1 should introduce one (small const map) rather than scattered ifs.
9. **Schema drift authority.** ERD is *ahead* on `CrmReport`/`CrmCommunication` columns (§3.2). Confirm with product before migrating; do not silently add columns.
10. **Tests require live DB.** Kilo Code must run `npm test` against a dev database; no test isolation layer exists (tests create/clean their own rows).
11. **Git state is dirty.** Uncommitted: modified `src/app.ts`, `src/routes/staff.ts`; untracked `src/routes/admin.ts`, `src/routes/superAdmin.ts`, `tests/staffAdmin.test.ts`, `tests/superAdmin.test.ts`, `postman/`, `docs/`. Commit or stash before large refactors to avoid entangling unrelated work.

---

## 10. Exact Files to Inspect (Kilo Code checklist)

**Must-read before writing API #1:**
| File | Why |
|---|---|
| `src/routes/landlord.ts` | `resolveOwnLandlord` (:7), ownership scoping via `tenant→leases→property` (:516,:653), transaction + error-mapping pattern (:612-650), route registration style |
| `src/routes/tenant.ts` | request create (:1193-1250), `PENDING_REQUEST_STATUSES` (:19), `toRequestListItem` (:1042), `validateCreateTenantRequest` (:1066), `REQUEST_TYPES` (:1014) |
| `src/middleware/auth.ts` | `requireAuth` (:30), `requireRole` (:61) |
| `prisma/schema.prisma` | `CrmTenantRequest` (:574-590), `CrmTenantRequestStatus` enum, relation actions |
| `tests/tenantRequests.test.ts` | existing request assertions to extend |
| `tests/landlordPart1.test.ts` / `Part3` | landlord test harness (`extractCookie`, `makeLandlord`, cleanup arrays) |
| `src/lib/validate.ts` | validator return-shape convention |

**For marketplace (#2-3):**
| File | Why |
|---|---|
| `src/routes/tenant.ts:573-660` | only existing `MarketplaceListing` touchpoint |
| `prisma/schema.prisma:848-984` | 5 marketplace models |
| `docs/smartdraw/*.png` | ERD field reference (note screenshot gap §3.2) |
| `src/routes/staff.ts:484-609` | document CRUD pattern for images |

**For assignment/payment/document work (#4-6):**
`src/routes/admin.ts` (staff CRUD + assignment `updateMany`), `src/routes/staff.ts:159-235` (collection transaction), `src/routes/staff.ts:484-609` (document CRUD), `src/lib/register.ts` (atomic multi-model create).

**Infrastructure:** `src/app.ts` (mount + error handler), `src/config.ts`, `package.json`, `postman/*` (add new requests to Staff collection for #1).

---

## 11. Unverifiable Items (marked, not guessed)

| Item | Why unverified |
|---|---|
| `MarketplaceListing` first ~12 columns (`id`→`price`) | Falls in the gap between screenshot `2.21.16` (header only) and `2.21.29` (starts at `deposit`). Prisma + init migration contain them; ERD parity not visually confirmed |
| `MarketplaceImage.width/height/bytes/format` | Same screenshot gap (between `altText` and `sortOrder`) |
| **All enum member values** in ERD | Screenshots show only type *references*, not enum definitions |
| Whether ERD `CRM_LANDLORD` intentionally omits `phone` | Could be omission or superseded by Prisma |
| Live DB vs migrations | No DB connection was opened; `fix_staff_schema.sql` vs `20261210000000` equivalence assumed from matching DDL, not diffed at runtime |
| Runtime behavior / actual test pass status | Static analysis only; `npm test` not run per instructions |
| `docs/` and `postman/` provenance | Untracked in git; contents analyzed as-is |

---

*End of report. Generated read-only; no files outside `docs/GORVARA_BACKEND_ANALYSIS.md` were created or modified.*
