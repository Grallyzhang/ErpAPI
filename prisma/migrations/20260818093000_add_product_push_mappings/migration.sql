-- CreateTable
CREATE TABLE "ProductPushMapping" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "title" TEXT,
    "mappedProductId" TEXT,
    "mappedProductTitle" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductPushMapping_shop_listingId_key" ON "ProductPushMapping"("shop", "listingId");

-- CreateIndex
CREATE INDEX "ProductPushMapping_shop_enabled_idx" ON "ProductPushMapping"("shop", "enabled");
