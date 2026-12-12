-- STEP 1: Create Missing ENUMs (idempotent)
DO $$ BEGIN
    CREATE TYPE "CrmMaintenanceStatus" AS ENUM (
        'OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE "CrmMaintenancePriority" AS ENUM (
        'LOW', 'MEDIUM', 'HIGH', 'URGENT'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- STEP 2: Create Missing Tables (5 tables)

-- 1. CrmStaffAssignment
CREATE TABLE "CrmStaffAssignment" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "landlordId" TEXT NOT NULL,
    "propertyId" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MANAGER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmStaffAssignment_pkey" PRIMARY KEY ("id")
);

-- 2. CrmMaintenanceRequest
CREATE TABLE "CrmMaintenanceRequest" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unitId" TEXT,
    "tenantId" TEXT,
    "staffId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "type" "CrmTenantRequestType" NOT NULL DEFAULT 'OTHER',
    "status" "CrmMaintenanceStatus" NOT NULL DEFAULT 'OPEN',
    "priority" "CrmMaintenancePriority" NOT NULL DEFAULT 'MEDIUM',
    "scheduledAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmMaintenanceRequest_pkey" PRIMARY KEY ("id")
);

-- 3. CrmMaintenanceDocument
CREATE TABLE "CrmMaintenanceDocument" (
    "id" TEXT NOT NULL,
    "maintenanceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "publicId" TEXT,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmMaintenanceDocument_pkey" PRIMARY KEY ("id")
);

-- 4. CrmStaffNotification
CREATE TABLE "CrmStaffNotification" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "type" TEXT,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmStaffNotification_pkey" PRIMARY KEY ("id")
);

-- 5. CrmStaffDocument
CREATE TABLE "CrmStaffDocument" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT,
    "unitId" TEXT,
    "staffId" TEXT,
    "name" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "publicId" TEXT,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "category" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmStaffDocument_pkey" PRIMARY KEY ("id")
);

-- STEP 3: Create Indexes

-- CrmStaffAssignment
CREATE INDEX "CrmStaffAssignment_staffId_isActive_idx" ON "CrmStaffAssignment"("staffId", "isActive");
CREATE INDEX "CrmStaffAssignment_landlordId_isActive_idx" ON "CrmStaffAssignment"("landlordId", "isActive");
CREATE INDEX "CrmStaffAssignment_propertyId_isActive_idx" ON "CrmStaffAssignment"("propertyId", "isActive");
CREATE UNIQUE INDEX "CrmStaffAssignment_staffId_landlordId_propertyId_key" ON "CrmStaffAssignment"("staffId", "landlordId", "propertyId");

-- CrmMaintenanceRequest
CREATE INDEX "CrmMaintenanceRequest_propertyId_status_idx" ON "CrmMaintenanceRequest"("propertyId", "status");
CREATE INDEX "CrmMaintenanceRequest_staffId_status_idx" ON "CrmMaintenanceRequest"("staffId", "status");
CREATE INDEX "CrmMaintenanceRequest_tenantId_status_idx" ON "CrmMaintenanceRequest"("tenantId", "status");
CREATE INDEX "CrmMaintenanceRequest_status_priority_createdAt_idx" ON "CrmMaintenanceRequest"("status", "priority", "createdAt");

-- CrmMaintenanceDocument
CREATE INDEX "CrmMaintenanceDocument_maintenanceId_idx" ON "CrmMaintenanceDocument"("maintenanceId");

-- CrmStaffNotification
CREATE INDEX "CrmStaffNotification_staffId_isRead_createdAt_idx" ON "CrmStaffNotification"("staffId", "isRead", "createdAt");
CREATE INDEX "CrmStaffNotification_staffId_createdAt_idx" ON "CrmStaffNotification"("staffId", "createdAt");

-- CrmStaffDocument
CREATE INDEX "CrmStaffDocument_propertyId_category_idx" ON "CrmStaffDocument"("propertyId", "category");
CREATE INDEX "CrmStaffDocument_unitId_category_idx" ON "CrmStaffDocument"("unitId", "category");
CREATE INDEX "CrmStaffDocument_staffId_createdAt_idx" ON "CrmStaffDocument"("staffId", "createdAt");

-- STEP 4: Create Foreign Keys

-- CrmStaffAssignment
ALTER TABLE "CrmStaffAssignment" ADD CONSTRAINT "CrmStaffAssignment_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmStaffAssignment" ADD CONSTRAINT "CrmStaffAssignment_landlordId_fkey" FOREIGN KEY ("landlordId") REFERENCES "CrmLandlord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmStaffAssignment" ADD CONSTRAINT "CrmStaffAssignment_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CrmMaintenanceRequest
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CrmMaintenanceDocument
ALTER TABLE "CrmMaintenanceDocument" ADD CONSTRAINT "CrmMaintenanceDocument_maintenanceId_fkey" FOREIGN KEY ("maintenanceId") REFERENCES "CrmMaintenanceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmMaintenanceDocument" ADD CONSTRAINT "CrmMaintenanceDocument_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CrmStaffNotification
ALTER TABLE "CrmStaffNotification" ADD CONSTRAINT "CrmStaffNotification_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CrmStaffDocument
ALTER TABLE "CrmStaffDocument" ADD CONSTRAINT "CrmStaffDocument_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmStaffDocument" ADD CONSTRAINT "CrmStaffDocument_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmStaffDocument" ADD CONSTRAINT "CrmStaffDocument_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;