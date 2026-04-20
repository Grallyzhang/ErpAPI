export default function ConnectionSettingsPage() {
  return (
    <s-page heading="ERP Connection">
      <s-section heading="ERP API Info">
        <s-stack direction="block" gap="base">
          <s-text-field
            label="ERP API Base URL"
            name="erpBaseUrl"
            placeholder="https://erp.example.com/api"
          ></s-text-field>
          <s-text-field
            label="ERP Tenant / Account ID"
            name="erpTenantId"
            placeholder="tenant_001"
          ></s-text-field>
        </s-stack>
      </s-section>

      <s-section heading="Authentication">
        <s-stack direction="block" gap="base">
          <s-text-field
            label="Client ID / API Key"
            name="erpClientId"
            placeholder="Enter client id or key"
          ></s-text-field>
          <s-password-field
            label="Client Secret / Token"
            name="erpClientSecret"
            placeholder="Enter secret or token"
          ></s-password-field>
          <s-text-field
            label="Webhook Callback URL"
            name="webhookCallback"
            placeholder="https://your-app.com/api/erp/webhook"
          ></s-text-field>
        </s-stack>
      </s-section>

      <s-section heading="Actions">
        <s-stack direction="inline" gap="base">
          <s-button variant="primary">Save</s-button>
          <s-button>Test Connection</s-button>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Implementation Notes">
        <s-unordered-list>
          <s-list-item>Store secrets securely on server-side only.</s-list-item>
          <s-list-item>Use a ping endpoint for connection validation.</s-list-item>
          <s-list-item>Mask sensitive fields in logs and job details.</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}
