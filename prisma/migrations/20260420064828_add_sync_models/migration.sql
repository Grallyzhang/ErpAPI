-- CreateTable
CREATE TABLE "WarehouseLocationMap" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "erpWarehouseCode" TEXT NOT NULL,
    "shopifyLocationId" TEXT NOT NULL,
    "shopifyName" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SkuVariantMap" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "barcode" TEXT,
    "variantTitle" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SyncPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "inventoryMode" TEXT NOT NULL DEFAULT 'HOURLY',
    "fallbackIntervalMins" INTEGER NOT NULL DEFAULT 60,
    "manualRefreshEnabled" BOOLEAN NOT NULL DEFAULT true,
    "realtimeEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SyncCursor" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "cursorType" TEXT NOT NULL,
    "cursor" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SyncJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "trigger" TEXT NOT NULL,
    "payload" JSONB,
    "summary" JSONB,
    "errorMessage" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT,
    "responseBody" JSONB,
    "statusCode" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME
);

-- CreateTable
CREATE TABLE "WebhookReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "payload" JSONB,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "processedAt" DATETIME,
    "errorMsg" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "WarehouseLocationMap_shop_erpWarehouseCode_key" ON "WarehouseLocationMap"("shop", "erpWarehouseCode");

-- CreateIndex
CREATE UNIQUE INDEX "WarehouseLocationMap_shop_shopifyLocationId_key" ON "WarehouseLocationMap"("shop", "shopifyLocationId");

-- CreateIndex
CREATE INDEX "SkuVariantMap_shop_variantId_idx" ON "SkuVariantMap"("shop", "variantId");

-- CreateIndex
CREATE INDEX "SkuVariantMap_shop_inventoryItemId_idx" ON "SkuVariantMap"("shop", "inventoryItemId");

-- CreateIndex
CREATE UNIQUE INDEX "SkuVariantMap_shop_sku_key" ON "SkuVariantMap"("shop", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "SyncPolicy_shop_key" ON "SyncPolicy"("shop");

-- CreateIndex
CREATE UNIQUE INDEX "SyncCursor_shop_cursorType_key" ON "SyncCursor"("shop", "cursorType");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyKey_shop_endpoint_key_key" ON "IdempotencyKey"("shop", "endpoint", "key");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookReceipt_shop_topic_webhookId_key" ON "WebhookReceipt"("shop", "topic", "webhookId");
