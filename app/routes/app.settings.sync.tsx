export default function SyncSettingsPage() {
  return (
    <s-page heading="Sync Settings">
      <s-section heading="Direction">
        <s-choice-list label="Primary sync direction" name="syncDirection">
          <s-choice value="erp-to-shopify">
            ERP to Shopify inventory only (recommended)
          </s-choice>
          <s-choice value="diagnostic-writeback">
            Allow manual Shopify readback to ERP (diagnostics)
          </s-choice>
        </s-choice-list>
      </s-section>

      <s-section heading="Frequency">
        <s-stack direction="block" gap="base">
          <s-select label="Sync mode" name="syncMode">
            <s-option value="event-driven">Event-driven (recommended)</s-option>
            <s-option value="interval">Interval pull</s-option>
          </s-select>
          <s-number-field
            label="Interval minutes"
            name="intervalMinutes"
            min={5}
            step={5}
            value="60"
          ></s-number-field>
          <s-switch
            label="Run one daily full reconciliation"
            name="enableDailyReconcile"
          ></s-switch>
        </s-stack>
      </s-section>

      <s-section heading="Conflict Policy">
        <s-stack direction="block" gap="base">
          <s-select label="Inventory conflict strategy" name="conflictStrategy">
            <s-option value="erp-wins">ERP wins, overwrite Shopify</s-option>
            <s-option value="log-only">
              Log only when difference exceeds threshold
            </s-option>
          </s-select>
          <s-number-field
            label="Threshold quantity"
            name="conflictThreshold"
            min={1}
            step={1}
            value="10"
          ></s-number-field>
        </s-stack>
      </s-section>

      <s-section heading="Actions">
        <s-button variant="primary">Save Settings</s-button>
      </s-section>
    </s-page>
  );
}
