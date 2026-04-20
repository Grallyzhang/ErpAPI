export default function DashboardPage() {
  return (
    <s-page heading="ERP Dashboard">
      <s-section heading="Health Overview">
        <s-grid grid-template-columns="1fr 1fr 1fr" gap="base">
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>ERP Connection</s-heading>
            <s-paragraph>
              <s-badge tone="warning">Not configured</s-badge>
            </s-paragraph>
            <s-paragraph>Set API endpoint and token in ERP Connection page.</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Last Sync</s-heading>
            <s-paragraph>--</s-paragraph>
            <s-paragraph>No sync jobs have run yet.</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>24h Result</s-heading>
            <s-paragraph>Success: 0</s-paragraph>
            <s-paragraph>Failed: 0</s-paragraph>
          </s-box>
        </s-grid>
      </s-section>

      <s-section heading="Quick Actions">
        <s-stack direction="inline" gap="base">
          <s-button href="/app/settings/connection" variant="primary">
            Configure ERP Connection
          </s-button>
          <s-button href="/app/settings/sync">Open Sync Settings</s-button>
          <s-button href="/app/logs" variant="tertiary">
            View Sync Logs
          </s-button>
        </s-stack>
      </s-section>

      <s-section heading="Recent Jobs">
        <s-paragraph>No jobs yet. Run your first sync to populate this list.</s-paragraph>
      </s-section>

      <s-section slot="aside" heading="Setup Checklist">
        <s-unordered-list>
          <s-list-item>1. Configure ERP API credentials</s-list-item>
          <s-list-item>2. Map Shopify locations to ERP warehouses</s-list-item>
          <s-list-item>3. Configure sync direction and frequency</s-list-item>
          <s-list-item>4. Run a manual sync and verify logs</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}
