export default function WarehouseMappingPage() {
  return (
    <s-page heading="Warehouse Mapping">
      <s-section heading="Purpose">
        <s-paragraph>
          Map Shopify locations to ERP warehouse codes so inventory sync runs by
          location.
        </s-paragraph>
      </s-section>

      <s-section heading="Mapping Table (MVP)">
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th align="left">Shopify Location</th>
              <th align="left">Location ID</th>
              <th align="left">ERP Warehouse Code</th>
              <th align="left">Enable Sync</th>
              <th align="left">Last Sync Time</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Shanghai Warehouse</td>
              <td>gid://shopify/Location/1</td>
              <td>WH_SHANGHAI</td>
              <td>Yes</td>
              <td>--</td>
            </tr>
            <tr>
              <td>Beijing Warehouse</td>
              <td>gid://shopify/Location/2</td>
              <td>WH_BEIJING</td>
              <td>No</td>
              <td>--</td>
            </tr>
          </tbody>
        </table>
      </s-section>

      <s-section heading="Actions">
        <s-stack direction="inline" gap="base">
          <s-button variant="primary">Save Mapping</s-button>
          <s-button>Reload Locations</s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}
