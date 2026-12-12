Loaded Prisma config from prisma.config.ts.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "CrmRole" AS ENUM ('ADMIN', 'LANDLORD', 'TENANT', 'STAFF');

-- CreateEnum
CREATE TYPE "CrmUnitStatus" AS ENUM ('AVAILABLE', 'OCCUPIED', 'MAINTENANCE', 'RESERVED');

-- CreateEnum
CREATE TYPE "CrmTenantStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'PENDING');

-- CreateEnum
CREATE TYPE "CrmApplicationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CrmTenantRequestType" AS ENUM ('MAINTENANCE', 'REPAIR', 'PLUMBING', 'ELECTRICAL', 'OTHER');

-- CreateEnum
CREATE TYPE "CrmTenantRequestStatus" AS ENUM ('SUBMITTED', 'IN_REVIEW', 'IN_PROGRESS', 'COMPLETED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CrmLeaseStatus" AS ENUM ('DRAFT', 'ACTIVE', 'EXPIRED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "CrmInvoiceStatus" AS ENUM ('DRAFT', 'UNPAID', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CrmPaymentStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "CrmPaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'MOBILE_BANKING', 'CARD', 'CHEQUE', 'OTHER');

-- CreateEnum
CREATE TYPE "CrmExpenseStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'PAID');

-- CreateEnum
CREATE TYPE "CrmExpenseCategory" AS ENUM ('MAINTENANCE', 'UTILITIES', 'SALARY', 'TAX', 'INSURANCE', 'CLEANING', 'SECURITY', 'REPAIR', 'OTHER');

-- CreateEnum
CREATE TYPE "CrmMaintenanceStatus" AS ENUM ('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CrmMaintenancePriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "MarketplaceListingType" AS ENUM ('BUY', 'RENT');

-- CreateEnum
CREATE TYPE "MarketplaceListingStatus" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'PUBLISHED', 'REJECTED', 'UNPUBLISHED', 'SOLD', 'RENTED');

-- CreateEnum
CREATE TYPE "MarketplaceInquiryStatus" AS ENUM ('NEW', 'CONTACTED', 'REPLIED', 'CLOSED');

-- CreateEnum
CREATE TYPE "MarketplaceViewingStatus" AS ENUM ('PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MarketplaceImageProvider" AS ENUM ('LEGACY', 'CLOUDINARY');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "CrmRole" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTenant" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "unitId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT NOT NULL,
    "address" TEXT,
    "nid" TEXT,
    "passport" TEXT,
    "status" "CrmTenantStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmTenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmLandlord" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmLandlord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmStaff" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "position" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmProperty" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "address" TEXT,
    "city" TEXT,
    "country" TEXT,
    "description" TEXT,
    "totalUnits" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmProperty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmUnit" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "floor" TEXT,
    "bedrooms" INTEGER,
    "bathrooms" INTEGER,
    "area" DOUBLE PRECISION,
    "rent" DECIMAL(12,2) NOT NULL,
    "status" "CrmUnitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmUnitType" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmUnitType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmRentalApplication" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "listingId" TEXT,
    "propertyId" TEXT,
    "unitId" TEXT,
    "applicantName" TEXT NOT NULL,
    "email" TEXT,
    "mobile" TEXT NOT NULL,
    "currentAddress" TEXT,
    "permanentAddress" TEXT,
    "occupation" TEXT,
    "moveInDate" TIMESTAMP(3),
    "status" "CrmApplicationStatus" NOT NULL DEFAULT 'DRAFT',
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmRentalApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmLease" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3),
    "monthlyRent" DECIMAL(12,2) NOT NULL,
    "deposit" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "CrmLeaseStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmLeaseTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "content" TEXT NOT NULL,
    "leaseDuration" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmLeaseTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmInvoice" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "leaseId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "issueDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "status" "CrmInvoiceStatus" NOT NULL DEFAULT 'UNPAID',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmPayment" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "CrmPaymentMethod" NOT NULL,
    "status" "CrmPaymentStatus" NOT NULL DEFAULT 'COMPLETED',
    "transactionId" TEXT,
    "reference" TEXT,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmExpense" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT,
    "createdById" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" "CrmExpenseCategory" NOT NULL DEFAULT 'OTHER',
    "amount" DECIMAL(12,2) NOT NULL,
    "expenseDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "CrmExpenseStatus" NOT NULL DEFAULT 'PENDING',
    "receiptUrl" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmExpense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCollection" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paymentId" TEXT,
    "collectedById" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "collectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reference" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmDocument" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "publicId" TEXT,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTenantRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "type" "CrmTenantRequestType" NOT NULL DEFAULT 'OTHER',
    "status" "CrmTenantRequestStatus" NOT NULL DEFAULT 'SUBMITTED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmTenantRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTenantNotification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmTenantNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmHouseholdMember" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "dateOfBirth" TIMESTAMP(3),
    "phone" TEXT,
    "email" TEXT,
    "isEmergencyContact" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmHouseholdMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmEmergencyContact" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmEmergencyContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmReminderSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "invoiceId" TEXT,
    "reminderType" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmReminderSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCommunication" (
    "id" TEXT NOT NULL,
    "senderUserId" TEXT NOT NULL,
    "receiverUserId" TEXT NOT NULL,
    "tenantId" TEXT,
    "communicationType" TEXT NOT NULL,
    "subject" TEXT,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmCommunication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmVendor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vendorType" TEXT NOT NULL,
    "contactPerson" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmVendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmReport" (
    "id" TEXT NOT NULL,
    "generatedBy" TEXT NOT NULL,
    "reportName" TEXT NOT NULL,
    "reportType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "filters" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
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

-- CreateTable
CREATE TABLE "MarketplaceListing" (
    "id" TEXT NOT NULL,
    "legacyId" TEXT,
    "listingType" "MarketplaceListingType" NOT NULL,
    "status" "MarketplaceListingStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "propertyType" TEXT,
    "area" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "country" TEXT NOT NULL DEFAULT 'Bangladesh',
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "price" DECIMAL(14,2) NOT NULL,
    "deposit" DECIMAL(14,2),
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "beds" INTEGER NOT NULL DEFAULT 0,
    "baths" INTEGER NOT NULL DEFAULT 0,
    "balconies" INTEGER,
    "size" DOUBLE PRECISION,
    "description" TEXT NOT NULL,
    "amenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "furnished" BOOLEAN NOT NULL DEFAULT false,
    "family" BOOLEAN NOT NULL DEFAULT false,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "availableFrom" TIMESTAMP(3),
    "sellerName" TEXT,
    "sellerId" TEXT,
    "propertyId" TEXT,
    "unitId" TEXT,
    "sample" BOOLEAN NOT NULL DEFAULT false,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "listedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "MarketplaceListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceImage" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "provider" "MarketplaceImageProvider" NOT NULL DEFAULT 'CLOUDINARY',
    "publicId" TEXT,
    "altText" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "bytes" INTEGER,
    "format" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceInquiry" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "senderUserId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT NOT NULL,
    "message" TEXT,
    "status" "MarketplaceInquiryStatus" NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceInquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceViewing" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "requesterUserId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT NOT NULL,
    "preferredAt" TIMESTAMP(3),
    "message" TEXT,
    "status" "MarketplaceViewingStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceViewing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceFavorite" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceFavorite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_role_isActive_idx" ON "User"("role", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CrmTenant_userId_key" ON "CrmTenant"("userId");

-- CreateIndex
CREATE INDEX "CrmTenant_phone_idx" ON "CrmTenant"("phone");

-- CreateIndex
CREATE INDEX "CrmTenant_status_idx" ON "CrmTenant"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmLandlord_userId_key" ON "CrmLandlord"("userId");

-- CreateIndex
CREATE INDEX "CrmLandlord_userId_idx" ON "CrmLandlord"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStaff_userId_key" ON "CrmStaff"("userId");

-- CreateIndex
CREATE INDEX "CrmStaff_userId_idx" ON "CrmStaff"("userId");

-- CreateIndex
CREATE INDEX "CrmProperty_ownerId_idx" ON "CrmProperty"("ownerId");

-- CreateIndex
CREATE INDEX "CrmProperty_isActive_idx" ON "CrmProperty"("isActive");

-- CreateIndex
CREATE INDEX "CrmProperty_city_idx" ON "CrmProperty"("city");

-- CreateIndex
CREATE INDEX "CrmUnit_status_idx" ON "CrmUnit"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmUnit_propertyId_name_key" ON "CrmUnit"("propertyId", "name");

-- CreateIndex
CREATE INDEX "CrmUnitType_propertyId_idx" ON "CrmUnitType"("propertyId");

-- CreateIndex
CREATE INDEX "CrmUnitType_isActive_idx" ON "CrmUnitType"("isActive");

-- CreateIndex
CREATE INDEX "CrmRentalApplication_propertyId_status_idx" ON "CrmRentalApplication"("propertyId", "status");

-- CreateIndex
CREATE INDEX "CrmRentalApplication_tenantId_idx" ON "CrmRentalApplication"("tenantId");

-- CreateIndex
CREATE INDEX "CrmRentalApplication_listingId_status_idx" ON "CrmRentalApplication"("listingId", "status");

-- CreateIndex
CREATE INDEX "CrmRentalApplication_tenantId_status_idx" ON "CrmRentalApplication"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmRentalApplication_tenantId_listingId_key" ON "CrmRentalApplication"("tenantId", "listingId");

-- CreateIndex
CREATE INDEX "CrmLease_tenantId_status_idx" ON "CrmLease"("tenantId", "status");

-- CreateIndex
CREATE INDEX "CrmLease_propertyId_idx" ON "CrmLease"("propertyId");

-- CreateIndex
CREATE INDEX "CrmLease_unitId_idx" ON "CrmLease"("unitId");

-- CreateIndex
CREATE INDEX "CrmLeaseTemplate_isActive_idx" ON "CrmLeaseTemplate"("isActive");

-- CreateIndex
CREATE INDEX "CrmLeaseTemplate_createdBy_idx" ON "CrmLeaseTemplate"("createdBy");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoice_invoiceNumber_key" ON "CrmInvoice"("invoiceNumber");

-- CreateIndex
CREATE INDEX "CrmInvoice_tenantId_status_idx" ON "CrmInvoice"("tenantId", "status");

-- CreateIndex
CREATE INDEX "CrmInvoice_propertyId_dueDate_idx" ON "CrmInvoice"("propertyId", "dueDate");

-- CreateIndex
CREATE INDEX "CrmInvoice_status_dueDate_idx" ON "CrmInvoice"("status", "dueDate");

-- CreateIndex
CREATE INDEX "CrmPayment_invoiceId_paidAt_idx" ON "CrmPayment"("invoiceId", "paidAt");

-- CreateIndex
CREATE INDEX "CrmPayment_status_idx" ON "CrmPayment"("status");

-- CreateIndex
CREATE INDEX "CrmPayment_transactionId_idx" ON "CrmPayment"("transactionId");

-- CreateIndex
CREATE INDEX "CrmExpense_propertyId_expenseDate_idx" ON "CrmExpense"("propertyId", "expenseDate");

-- CreateIndex
CREATE INDEX "CrmExpense_createdById_idx" ON "CrmExpense"("createdById");

-- CreateIndex
CREATE INDEX "CrmExpense_status_expenseDate_idx" ON "CrmExpense"("status", "expenseDate");

-- CreateIndex
CREATE INDEX "CrmExpense_category_idx" ON "CrmExpense"("category");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCollection_paymentId_key" ON "CrmCollection"("paymentId");

-- CreateIndex
CREATE INDEX "CrmCollection_invoiceId_collectedAt_idx" ON "CrmCollection"("invoiceId", "collectedAt");

-- CreateIndex
CREATE INDEX "CrmCollection_collectedById_idx" ON "CrmCollection"("collectedById");

-- CreateIndex
CREATE INDEX "CrmDocument_tenantId_idx" ON "CrmDocument"("tenantId");

-- CreateIndex
CREATE INDEX "CrmDocument_createdAt_idx" ON "CrmDocument"("createdAt");

-- CreateIndex
CREATE INDEX "CrmTenantRequest_tenantId_idx" ON "CrmTenantRequest"("tenantId");

-- CreateIndex
CREATE INDEX "CrmTenantRequest_tenantId_status_idx" ON "CrmTenantRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "CrmTenantRequest_status_createdAt_idx" ON "CrmTenantRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "CrmTenantNotification_tenantId_isRead_createdAt_idx" ON "CrmTenantNotification"("tenantId", "isRead", "createdAt");

-- CreateIndex
CREATE INDEX "CrmTenantNotification_tenantId_createdAt_idx" ON "CrmTenantNotification"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmHouseholdMember_tenantId_idx" ON "CrmHouseholdMember"("tenantId");

-- CreateIndex
CREATE INDEX "CrmEmergencyContact_tenantId_idx" ON "CrmEmergencyContact"("tenantId");

-- CreateIndex
CREATE INDEX "CrmReminderSchedule_tenantId_idx" ON "CrmReminderSchedule"("tenantId");

-- CreateIndex
CREATE INDEX "CrmReminderSchedule_invoiceId_idx" ON "CrmReminderSchedule"("invoiceId");

-- CreateIndex
CREATE INDEX "CrmReminderSchedule_status_scheduledAt_idx" ON "CrmReminderSchedule"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "CrmCommunication_senderUserId_idx" ON "CrmCommunication"("senderUserId");

-- CreateIndex
CREATE INDEX "CrmCommunication_receiverUserId_idx" ON "CrmCommunication"("receiverUserId");

-- CreateIndex
CREATE INDEX "CrmCommunication_tenantId_idx" ON "CrmCommunication"("tenantId");

-- CreateIndex
CREATE INDEX "CrmCommunication_communicationType_idx" ON "CrmCommunication"("communicationType");

-- CreateIndex
CREATE INDEX "CrmVendor_vendorType_idx" ON "CrmVendor"("vendorType");

-- CreateIndex
CREATE INDEX "CrmVendor_name_idx" ON "CrmVendor"("name");

-- CreateIndex
CREATE INDEX "CrmReport_generatedBy_idx" ON "CrmReport"("generatedBy");

-- CreateIndex
CREATE INDEX "CrmReport_reportType_idx" ON "CrmReport"("reportType");

-- CreateIndex
CREATE INDEX "CrmStaffAssignment_staffId_isActive_idx" ON "CrmStaffAssignment"("staffId", "isActive");

-- CreateIndex
CREATE INDEX "CrmStaffAssignment_landlordId_isActive_idx" ON "CrmStaffAssignment"("landlordId", "isActive");

-- CreateIndex
CREATE INDEX "CrmStaffAssignment_propertyId_isActive_idx" ON "CrmStaffAssignment"("propertyId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CrmStaffAssignment_staffId_landlordId_propertyId_key" ON "CrmStaffAssignment"("staffId", "landlordId", "propertyId");

-- CreateIndex
CREATE INDEX "CrmMaintenanceRequest_propertyId_status_idx" ON "CrmMaintenanceRequest"("propertyId", "status");

-- CreateIndex
CREATE INDEX "CrmMaintenanceRequest_staffId_status_idx" ON "CrmMaintenanceRequest"("staffId", "status");

-- CreateIndex
CREATE INDEX "CrmMaintenanceRequest_tenantId_status_idx" ON "CrmMaintenanceRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "CrmMaintenanceRequest_status_priority_createdAt_idx" ON "CrmMaintenanceRequest"("status", "priority", "createdAt");

-- CreateIndex
CREATE INDEX "CrmMaintenanceDocument_maintenanceId_idx" ON "CrmMaintenanceDocument"("maintenanceId");

-- CreateIndex
CREATE INDEX "CrmStaffNotification_staffId_isRead_createdAt_idx" ON "CrmStaffNotification"("staffId", "isRead", "createdAt");

-- CreateIndex
CREATE INDEX "CrmStaffNotification_staffId_createdAt_idx" ON "CrmStaffNotification"("staffId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmStaffDocument_propertyId_category_idx" ON "CrmStaffDocument"("propertyId", "category");

-- CreateIndex
CREATE INDEX "CrmStaffDocument_unitId_category_idx" ON "CrmStaffDocument"("unitId", "category");

-- CreateIndex
CREATE INDEX "CrmStaffDocument_staffId_createdAt_idx" ON "CrmStaffDocument"("staffId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceListing_legacyId_key" ON "MarketplaceListing"("legacyId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_listingType_status_idx" ON "MarketplaceListing"("listingType", "status");

-- CreateIndex
CREATE INDEX "MarketplaceListing_sellerId_idx" ON "MarketplaceListing"("sellerId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_city_area_idx" ON "MarketplaceListing"("city", "area");

-- CreateIndex
CREATE INDEX "MarketplaceListing_sample_idx" ON "MarketplaceListing"("sample");

-- CreateIndex
CREATE INDEX "MarketplaceListing_featured_status_idx" ON "MarketplaceListing"("featured", "status");

-- CreateIndex
CREATE INDEX "MarketplaceListing_deletedAt_idx" ON "MarketplaceListing"("deletedAt");

-- CreateIndex
CREATE INDEX "MarketplaceListing_propertyId_idx" ON "MarketplaceListing"("propertyId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_unitId_idx" ON "MarketplaceListing"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceImage_publicId_key" ON "MarketplaceImage"("publicId");

-- CreateIndex
CREATE INDEX "MarketplaceImage_listingId_sortOrder_idx" ON "MarketplaceImage"("listingId", "sortOrder");

-- CreateIndex
CREATE INDEX "MarketplaceInquiry_listingId_status_idx" ON "MarketplaceInquiry"("listingId", "status");

-- CreateIndex
CREATE INDEX "MarketplaceInquiry_senderUserId_idx" ON "MarketplaceInquiry"("senderUserId");

-- CreateIndex
CREATE INDEX "MarketplaceViewing_listingId_status_idx" ON "MarketplaceViewing"("listingId", "status");

-- CreateIndex
CREATE INDEX "MarketplaceViewing_requesterUserId_idx" ON "MarketplaceViewing"("requesterUserId");

-- CreateIndex
CREATE INDEX "MarketplaceFavorite_listingId_idx" ON "MarketplaceFavorite"("listingId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceFavorite_userId_listingId_key" ON "MarketplaceFavorite"("userId", "listingId");

-- AddForeignKey
ALTER TABLE "CrmTenant" ADD CONSTRAINT "CrmTenant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTenant" ADD CONSTRAINT "CrmTenant_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLandlord" ADD CONSTRAINT "CrmLandlord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaff" ADD CONSTRAINT "CrmStaff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmProperty" ADD CONSTRAINT "CrmProperty_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "CrmLandlord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmUnit" ADD CONSTRAINT "CrmUnit_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmUnitType" ADD CONSTRAINT "CrmUnitType_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRentalApplication" ADD CONSTRAINT "CrmRentalApplication_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRentalApplication" ADD CONSTRAINT "CrmRentalApplication_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketplaceListing"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRentalApplication" ADD CONSTRAINT "CrmRentalApplication_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmRentalApplication" ADD CONSTRAINT "CrmRentalApplication_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLease" ADD CONSTRAINT "CrmLease_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLease" ADD CONSTRAINT "CrmLease_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLease" ADD CONSTRAINT "CrmLease_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLeaseTemplate" ADD CONSTRAINT "CrmLeaseTemplate_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoice" ADD CONSTRAINT "CrmInvoice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoice" ADD CONSTRAINT "CrmInvoice_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoice" ADD CONSTRAINT "CrmInvoice_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "CrmLease"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmPayment" ADD CONSTRAINT "CrmPayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "CrmInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmExpense" ADD CONSTRAINT "CrmExpense_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmExpense" ADD CONSTRAINT "CrmExpense_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCollection" ADD CONSTRAINT "CrmCollection_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "CrmInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCollection" ADD CONSTRAINT "CrmCollection_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "CrmPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCollection" ADD CONSTRAINT "CrmCollection_collectedById_fkey" FOREIGN KEY ("collectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDocument" ADD CONSTRAINT "CrmDocument_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTenantRequest" ADD CONSTRAINT "CrmTenantRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTenantNotification" ADD CONSTRAINT "CrmTenantNotification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmHouseholdMember" ADD CONSTRAINT "CrmHouseholdMember_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmEmergencyContact" ADD CONSTRAINT "CrmEmergencyContact_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmReminderSchedule" ADD CONSTRAINT "CrmReminderSchedule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmReminderSchedule" ADD CONSTRAINT "CrmReminderSchedule_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "CrmInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCommunication" ADD CONSTRAINT "CrmCommunication_senderUserId_fkey" FOREIGN KEY ("senderUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCommunication" ADD CONSTRAINT "CrmCommunication_receiverUserId_fkey" FOREIGN KEY ("receiverUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCommunication" ADD CONSTRAINT "CrmCommunication_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmReport" ADD CONSTRAINT "CrmReport_generatedBy_fkey" FOREIGN KEY ("generatedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffAssignment" ADD CONSTRAINT "CrmStaffAssignment_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffAssignment" ADD CONSTRAINT "CrmStaffAssignment_landlordId_fkey" FOREIGN KEY ("landlordId") REFERENCES "CrmLandlord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffAssignment" ADD CONSTRAINT "CrmStaffAssignment_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "CrmTenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMaintenanceRequest" ADD CONSTRAINT "CrmMaintenanceRequest_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMaintenanceDocument" ADD CONSTRAINT "CrmMaintenanceDocument_maintenanceId_fkey" FOREIGN KEY ("maintenanceId") REFERENCES "CrmMaintenanceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMaintenanceDocument" ADD CONSTRAINT "CrmMaintenanceDocument_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffNotification" ADD CONSTRAINT "CrmStaffNotification_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffDocument" ADD CONSTRAINT "CrmStaffDocument_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffDocument" ADD CONSTRAINT "CrmStaffDocument_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmStaffDocument" ADD CONSTRAINT "CrmStaffDocument_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "CrmStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "CrmProperty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "CrmUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceImage" ADD CONSTRAINT "MarketplaceImage_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketplaceListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceInquiry" ADD CONSTRAINT "MarketplaceInquiry_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketplaceListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceInquiry" ADD CONSTRAINT "MarketplaceInquiry_senderUserId_fkey" FOREIGN KEY ("senderUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceViewing" ADD CONSTRAINT "MarketplaceViewing_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketplaceListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceViewing" ADD CONSTRAINT "MarketplaceViewing_requesterUserId_fkey" FOREIGN KEY ("requesterUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceFavorite" ADD CONSTRAINT "MarketplaceFavorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceFavorite" ADD CONSTRAINT "MarketplaceFavorite_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketplaceListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

