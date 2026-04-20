export default function SyncLogsPage() {
  return (
    <s-page heading="Sync Logs / Jobs">
      <s-section heading="Filters (MVP)">
        <s-stack direction="inline" gap="base">
          <s-select label="Time range" name="timeRange">
            <s-option value="24h">Last 24 hours</s-option>
            <s-option value="7d">Last 7 days</s-option>
            <s-option value="custom">Custom</s-option>
          </s-select>
          <s-select label="Type" name="jobType">
            <s-option value="inventory">Inventory sync</s-option>
            <s-option value="product">Product sync</s-option>
            <s-option value="mapping">Mapping update</s-option>
          </s-select>
          <s-select label="Status" name="status">
            <s-option value="all">All</s-option>
            <s-option value="success">Success</s-option>
            <s-option value="failed">Failed</s-option>
            <s-option value="partial">Partial success</s-option>
          </s-select>
        </s-stack>
      </s-section>

      <s-section heading="Job List">
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th align="left">Time</th>
              <th align="left">Type</th>
              <th align="left">Status</th>
              <th align="left">Warehouse</th>
              <th align="left">SKU Count</th>
              <th align="left">Message</th>
              <th align="left">Action</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>2026-04-20 10:23:45</td>
              <td>Inventory sync</td>
              <td>Success</td>
              <td>WH_SHANGHAI</td>
              <td>120</td>
              <td>-</td>
              <td>View details</td>
            </tr>
            <tr>
              <td>2026-04-20 10:05:12</td>
              <td>Inventory sync</td>
              <td>Failed</td>
              <td>WH_BEIJING</td>
              <td>50</td>
              <td>Location not mapped</td>
              <td>Retry</td>
            </tr>
          </tbody>
        </table>
      </s-section>
    </s-page>
  );
}
