# ERP 同步图形化说明

本说明用于快速理解当前这套「Shopify 跟随 ERP」的业务主链路。
接口定义请配合 [openapi.erp-sync.yaml](file:///d:/OneDrive/Desktop/aboron%20App/RTB/ErpAPI/docs/openapi.erp-sync.yaml) 一起使用。

## 1. 当前业务主线

当前对外主流程已经统一为：

1. 配置 ERP Connection
2. 建立仓库映射：`vendor / erpWarehouseCode -> Shopify Location`
3. 建立商品与 SKU 映射，并在 Product Mapping 中启用 `Auto Sync`
4. ERP 调用库存同步接口
5. 在 Sync Logs / Status 中查看结果

## 2. 总体架构图

```mermaid
flowchart LR
  ERP[ERP 系统] -->|POST /api/mappings/warehouses| APP[Shopify App API]
  ERP -->|POST /api/products| APP
  ERP -->|POST /api/inventory/sync| APP
  ERP -->|GET /api/sync/status| APP

  APP -->|Admin GraphQL| SHOPIFY[(Shopify Admin API)]
  APP --- DB[(App DB<br/>仓库映射 / SKU映射 / Product Mapping / SyncJob)]
  ADMIN[App 后台] -->|查看 Sync Logs| APP
```

## 3. 数据映射关系图

```mermaid
erDiagram
  ERP_VENDOR ||--|| SHOPIFY_LOCATION : maps_to
  ERP_SKU ||--|| SHOPIFY_VARIANT : maps_to
  PRODUCT_MAPPING ||--o{ ERP_SKU : controls_auto_sync
  SHOPIFY_VARIANT ||--|| SHOPIFY_INVENTORY_ITEM : owns
  SHOPIFY_INVENTORY_ITEM ||--o{ INVENTORY_LEVEL : has
  SHOPIFY_LOCATION ||--o{ INVENTORY_LEVEL : contains

  ERP_VENDOR {
    string erpWarehouseCode
  }
  SHOPIFY_LOCATION {
    string locationId
    string name
  }
  PRODUCT_MAPPING {
    string listingId
    boolean enabled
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

## 4. 配置与启用流程

```mermaid
flowchart LR
  A[ERP Connection] --> B[Warehouse Mapping]
  B --> C[Product Mapping]
  C --> D[为商品启用 Auto Sync]
  D --> E[ERP 调用 /api/inventory/sync]
  E --> F[写入 SyncJob]
  F --> G[Sync Logs / api/sync/status]
```

## 5. 库存同步时序图（ERP -> Shopify）

```mermaid
sequenceDiagram
  autonumber
  participant ERP as ERP
  participant API as App API
  participant DB as App DB
  participant SF as Shopify Admin API

  ERP->>API: POST /api/inventory/sync\n{locationCode, items[]}
  API->>API: 鉴权(x-shop-domain + ERP签名/APIKey)
  API->>DB: 查仓库映射(locationCode -> Shopify Location)
  API->>DB: 查SKU映射(sku -> inventoryItemId)
  API->>DB: 校验对应商品是否启用 Auto Sync
  API->>DB: 创建 SyncJob(PENDING)
  API->>SF: inventorySetQuantities
  SF-->>API: success / userErrors
  API->>DB: 更新 SyncJob(SUCCESS/FAILED)
  API-->>ERP: {ok, data/error}
```

## 6. 商品同步时序图（ERP -> Shopify）

```mermaid
sequenceDiagram
  autonumber
  participant ERP as ERP
  participant API as App API
  participant DB as App DB
  participant SF as Shopify Admin API

  ERP->>API: POST /api/products\n{title, variants[]}
  API->>API: 鉴权 + 参数校验
  API->>DB: 查现有 SKU 映射

  alt 已存在 Shopify 商品
    API->>SF: productUpdate
    API->>SF: productVariantsBulkUpdate
  else 不存在 Shopify 商品
    API->>SF: productCreate
    API->>SF: productVariantsBulkCreate
  end

  API->>DB: 回填 SKU -> variantId / inventoryItemId
  opt 请求里包含初始库存
    API->>DB: 查仓库映射
    API->>SF: inventorySetQuantities
  end
  API->>DB: 写入 SyncJob
  API-->>ERP: {ok, data}
```

## 7. 状态查看与排查

```mermaid
flowchart LR
  ERP[ERP / 运维侧] -->|GET /api/sync/status| STATUS[状态查询]
  APPADMIN[App 后台] -->|打开 Sync Logs| LOGS[日志页面]

  STATUS --> DB[(SyncJob / 兼容字段)]
  LOGS --> DB
```

说明：

- `jobs` 是当前最重要的观测数据。
- `policy` 里当前仍有业务意义的是全局开关：
  - `manualRefreshEnabled`
  - `realtimeEnabled`
- `cursors` 属于历史兼容字段，不是当前业务主配置入口。

## 8. 兼容接口说明

以下接口仍存在，但已经不是当前业务主流程的一部分：

| 接口 | 状态 | 说明 |
|---|---|---|
| `POST /api/sync/run` | Deprecated | 旧的手动任务入口，只保留兼容用途 |
| `GET/PUT /api/settings/policy` | Deprecated | 旧的策略接口，当前主要只剩全局开关语义 |

如果是新接入，请不要再围绕这两个接口设计流程。

## 9. 接口分组速查

| 分组 | 接口 | 当前用途 |
|---|---|---|
| 映射 | `GET/POST /api/mappings/warehouses` | 维护 ERP 仓库编码与 Shopify Location 映射 |
| 商品 | `POST /api/products` | 推送商品与变体，自动维护 SKU 映射 |
| 映射 | `POST /api/mappings/sku/bulk` | 批量维护 SKU 映射 |
| 映射 | `GET /api/mappings/sku/{sku}` | 查询单个 SKU 映射 |
| 库存 | `POST /api/inventory/sync` | 当前库存同步主入口 |
| 观测 | `GET /api/sync/status` | 查看最近任务与兼容状态字段 |
| 兼容 | `POST /api/sync/run` | 旧接口，不建议新接入使用 |
| 兼容 | `GET/PUT /api/settings/policy` | 旧接口，不建议新接入使用 |

## 10. 上线前建议

- 先完成 `ERP Connection -> Warehouse Mapping -> Product Mapping` 三步，再做库存联调。
- Product Mapping 中未启用 `Auto Sync` 的商品不会参与库存同步。
- 商品推送前确认 ERP SKU 唯一，避免一 SKU 对多变体。
- 生产环境务必启用 `ERP_API_KEY` 或 `ERP_HMAC_SECRET`。
- 推荐联调顺序：`warehouses -> products -> inventory -> sync status`。
