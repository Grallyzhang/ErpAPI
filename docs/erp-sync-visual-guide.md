# ERP 同步图形化说明

本说明用于快速理解你这套「Shopify 跟随 ERP」的接口与同步机制。  
接口定义请配合 [openapi.erp-sync.yaml](file:///d:/OneDrive/Desktop/aboron%20App/RTB/rtb-house/docs/openapi.erp-sync.yaml) 一起使用。

## 1. 总体架构图

```mermaid
flowchart LR
  ERP[ERP 系统] -->|POST /api/products| APP[Shopify App API]
  ERP -->|POST /api/inventory/sync| APP
  ERP -->|POST /api/sync/run| APP
  ERP -->|GET /api/sync/status| APP
  ERP -->|GET/POST /api/mappings/*| APP

  APP -->|Admin GraphQL| SHOPIFY[(Shopify Admin API)]
  SHOPIFY -->|Webhooks| APP
  APP -->|转发变更| ERP

  APP --- DB[(App DB<br/>SKU映射/仓库映射/同步任务)]
```

## 2. 数据映射关系图

```mermaid
erDiagram
  ERP_WAREHOUSE ||--|| SHOPIFY_LOCATION : maps_to
  ERP_SKU ||--|| SHOPIFY_VARIANT : maps_to
  SHOPIFY_VARIANT ||--|| SHOPIFY_INVENTORY_ITEM : owns
  SHOPIFY_INVENTORY_ITEM ||--o{ INVENTORY_LEVEL : has
  SHOPIFY_LOCATION ||--o{ INVENTORY_LEVEL : contains

  ERP_WAREHOUSE {
    string locationCode
  }
  SHOPIFY_LOCATION {
    string locationId
    string name
  }
  ERP_SKU {
    string sku
  }
  SHOPIFY_VARIANT {
    string variantId
    string sku
  }
  SHOPIFY_INVENTORY_ITEM {
    string inventoryItemId
  }
  INVENTORY_LEVEL {
    int available
  }
```

## 3. 库存同步时序图（ERP -> Shopify）

```mermaid
sequenceDiagram
  autonumber
  participant ERP as ERP
  participant API as App API
  participant DB as App DB
  participant SF as Shopify Admin API

  ERP->>API: POST /api/inventory/sync\n{locationCode, items[]}
  API->>API: 鉴权(x-shop-domain + ERP签名/APIKey)
  API->>DB: 查仓库映射(locationCode -> locationId)
  API->>DB: 查SKU映射(sku -> inventoryItemId)
  API->>DB: 创建SyncJob(PENDING)
  API->>SF: inventorySetQuantities
  SF-->>API: success / userErrors
  API->>DB: 更新SyncJob(SUCCESS/FAILED)
  API-->>ERP: {ok, data/error}
```

## 4. 商品推送时序图（ERP -> Shopify）

```mermaid
sequenceDiagram
  autonumber
  participant ERP as ERP
  participant API as App API
  participant DB as App DB
  participant SF as Shopify Admin API

  ERP->>API: POST /api/products\n{title, variants[]}
  API->>API: 鉴权 + 参数校验
  API->>DB: 用主SKU查是否已有映射

  alt 已存在映射
    API->>SF: productUpdate
    API->>SF: productVariantsBulkUpdate
  else 不存在映射
    API->>SF: productCreate
    API->>SF: productVariantsBulkCreate
  end

  API->>DB: 回填 SKU -> variantId/inventoryItemId
  opt 带初始库存
    API->>SF: inventorySetQuantities
  end
  API->>DB: 写入SyncJob结果
  API-->>ERP: {ok, data}
```

## 5. Webhook + 定时兜底图（Shopify -> ERP）

```mermaid
flowchart TD
  A[Shopify 变更] --> B[Webhook 回调到 App]
  B --> C{验签 + 去重}
  C -->|通过| D[写入WebhookReceipt]
  D --> E[转换为ERP数据结构]
  E --> F[推送ERP接口]
  F --> G{成功?}
  G -->|是| H[标记processed]
  G -->|否| I[重试/告警]

  J[每小时定时任务] --> K[按游标拉增量]
  K --> E
```

## 6. 手动刷新与策略控制

```mermaid
flowchart LR
  ERP[ERP/运营后台] -->|POST /api/sync/run| RUN[手动触发任务]
  ERP -->|PUT /api/settings/policy| POLICY[更新同步策略]
  ERP -->|GET /api/sync/status| STATUS[查看任务状态]

  POLICY --> DB[(SyncPolicy)]
  RUN --> DB[(SyncJob)]
  STATUS --> DB
```

## 7. 接口分组速查

| 分组 | 接口 | 用途 |
|---|---|---|
| 商品 | `POST /api/products` | 推送商品与变体，自动维护 SKU 映射 |
| 库存 | `POST /api/inventory/sync` | 按仓库批量覆盖库存 |
| 映射 | `GET/POST /api/mappings/warehouses` | 维护 ERP 仓库与 Shopify Location 映射 |
| 映射 | `POST /api/mappings/sku/bulk` | 批量维护 SKU 映射 |
| 映射 | `GET /api/mappings/sku/{sku}` | 查询单个 SKU 映射 |
| 同步 | `POST /api/sync/run` | 手动触发同步 |
| 同步 | `GET /api/sync/status` | 查询策略、游标、任务 |
| 设置 | `GET/PUT /api/settings/policy` | 实时/每小时等策略配置 |

## 8. 上线前建议

- 先初始化仓库映射，再进行库存同步。
- 商品推送前确认 ERP SKU 唯一，避免一 SKU 对多变体。
- 生产环境务必启用 `ERP_API_KEY` 或 `ERP_HMAC_SECRET`。
- 对接联调优先顺序：`warehouses -> products -> inventory -> status`。
