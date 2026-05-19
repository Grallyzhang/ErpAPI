-- CreateTable
CREATE TABLE "ErpConnectionSetting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "erpBaseUrl" TEXT,
    "erpTenantId" TEXT,
    "erpClientId" TEXT,
    "erpClientSecret" TEXT,
    "webhookCallback" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "ErpConnectionSetting_shop_key" ON "ErpConnectionSetting"("shop");
