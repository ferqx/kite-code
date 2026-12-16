import { useTranslation } from '@kite-ai/ui/desktop/messages';
import type { NativeSettingsRequestPort } from './native-bridge';
import { pluginComponentIssues } from './native-plugin-catalogue';
import { PluginSkillRow } from './native-plugin-contents';
import { StoreIcon } from './native-plugin-storefront';
import type { NativeInstalledPlugin, NativePluginInspection } from './plugin-bridge';

export function PluginDescription({
  facts,
  preview,
  updatePreview = false,
}: {
  facts: NativePluginInspection | NativeInstalledPlugin;
  preview?: {
    bridge: NativeSettingsRequestPort;
    generation: number;
    storeId?: string;
    workspaceId?: string;
  };
  updatePreview?: boolean;
}) {
  const settingsCopy = useTranslation('settings');

  const unavailable = facts.mcp.filter(({ available }) => !available);
  const services = facts.mcp;
  const hasStdio = services.some(({ transport, available }) => transport === 'stdio' && available);
  const hasContents = facts.skills.length > 0 || services.length > 0;
  const issues = pluginComponentIssues(facts.diagnostics);
  const skippedContents = issues.some(
    ({ kind, component }) =>
      kind === 'skill' || !services.some((service) => service.name === component),
  );
  return (
    <div className="plugin-settings-facts">
      {preview && facts.manifest.description && (
        <p className="plugin-settings-description">{facts.manifest.description}</p>
      )}
      {preview && !updatePreview && facts.mcp.some(({ available }) => available) && (
        <p>{settingsCopy('afterAddingConnectMCPInPlugin')}</p>
      )}
      {unavailable.length > 0 && (
        <p className="plugin-settings-detail-note">
          {unavailable.length} {settingsCopy('items')}
          {hasStdio ? ' MCP' : settingsCopy('external')}
          {settingsCopy('serviceUnavailable')}
        </p>
      )}
      {skippedContents && (
        <p className="plugin-settings-detail-note">{settingsCopy('someItemsWereNotImportedSee')}</p>
      )}
      {hasContents && preview && (
        <details className="plugin-disclosure" open={updatePreview || undefined}>
          <summary className="plugin-disclosure-row">
            <span>{settingsCopy('includes')}</span>
            <StoreIcon name="ChevronDown" size={14} />
          </summary>
          {facts.skills.length > 0 && (
            <div>
              <h3>{settingsCopy('skills')}</h3>
              {'inspectionId' in facts &&
                facts.skills.map((skill) => (
                  <PluginSkillRow
                    key={`${facts.inspectionId}/${skill.name}`}
                    name={skill.name}
                    description={skill.description}
                    source={facts.manifest.name}
                    bridge={preview.bridge}
                    request={
                      preview.storeId
                        ? {
                            method: 'settings.plugins.skill.preview',
                            generation: preview.generation,
                            expectedStoreId: preview.storeId,
                            workspaceId: preview.workspaceId,
                            inspectionId: facts.inspectionId,
                            revision: facts.revision,
                            name: skill.name,
                          }
                        : undefined
                    }
                  />
                ))}
            </div>
          )}
          {services.length > 0 && (
            <div>
              <h3>{hasStdio ? settingsCopy('mcpServices') : settingsCopy('externalService')}</h3>
              <ul>
                {services.map((entry) => (
                  <li key={entry.name}>
                    {entry.name}
                    {entry.available ? '' : ' ' + settingsCopy('pluginDescriptionUnsupported')}
                    {entry.available &&
                      entry.transport === 'stdio' &&
                      ' ' + settingsCopy('localSTDIO')}
                    {entry.endpoint && (
                      <span className="plugin-settings-endpoint">{entry.endpoint}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </details>
      )}
      <details className="plugin-disclosure">
        <summary className="plugin-disclosure-row">
          {settingsCopy('technicalDetails')}
          <StoreIcon name="ChevronDown" size={14} />
        </summary>
        <dl>
          {facts.manifest.author?.name && (
            <>
              <dt>{settingsCopy('declaredPublisher')}</dt>
              <dd>{facts.manifest.author.name}</dd>
            </>
          )}
          {facts.manifest.version && (
            <>
              <dt>{settingsCopy('pluginDescriptionVersion')}</dt>
              <dd>{facts.manifest.version}</dd>
            </>
          )}
          <dt>{settingsCopy('commitID')}</dt>
          <dd>
            <code>{facts.revision}</code>
          </dd>
        </dl>
        {issues.length > 0 && (
          <ul aria-label={settingsCopy('compatibilityNotes')}>
            {issues.map(({ label, component }, index) => (
              <li key={`${label}/${component ?? ''}/${index}`}>
                {component ? `${component}：` : ''}
                {label}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
