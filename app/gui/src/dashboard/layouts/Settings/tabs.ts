/**
 * @file The settings tabs, in their sidebar groups, each rendered by `SettingsTab.vue`: Local, AI,
 * Appearance and Keyboard shortcuts. A tab may also show sections contributed through
 * `$/providers/settingsContributions`, after its own.
 */
// ESLint's TypeScript program does not resolve `.vue` modules (vue-tsc, which typechecks this file,
// does), so to ESLint the components imported here have an error type.
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { defaultShortcuts } from '$/configurations/keyboardShortcuts'
import {
  settingsFormEntryData,
  type SettingsSectionData,
  type SettingsTabData,
  type SettingsTabSectionData,
} from '$/configurations/settings'
import SettingsTabType, { SETTINGS_TAB_ICONS } from '$/configurations/settingsTabs'
import { setDownloadDirectory, setLocalRootDirectory } from '$/providers/localDirectories'
import { mapboxSettingsStore, setMapboxToken } from '$/providers/mapboxToken'
import { Path } from 'enso-common/src/services/Backend'
import { z } from 'zod'
import CodeLigaturesSettingsSection from './CodeLigaturesSettingsSection.vue'
import EngineLogsSettingsSection from './EngineLogsSettingsSection.vue'
import EngineSettingsSection from './EngineSettingsSection.vue'
import HandwrittenCommentsSettingsSection from './HandwrittenCommentsSettingsSection.vue'
import KeyboardShortcutsSettingsSection from './KeyboardShortcutsSettingsSection.vue'
import LocalDirectoryButtons from './LocalDirectoryButtons.vue'
import LocalVersionsSettingsSection from './LocalVersionsSettingsSection.vue'
import McpSettingsSection from './McpSettingsSection.vue'
import NoResults from './NoResults.vue'
import SecretsSettingsSection from './SecretsSettingsSection.vue'
import UpdatesSettingsSection from './UpdatesSettingsSection.vue'

/** The section shown when nothing in a tab matches the search. */
export const SETTINGS_NO_RESULTS_SECTION_DATA: SettingsSectionData = {
  nameId: 'noResultsSettingsSection',
  heading: false,
  entries: [{ type: 'custom', component: NoResults }],
}

const LOCAL_TAB: SettingsTabData = {
  nameId: 'localSettingsTab',
  settingsTab: SettingsTabType.local,
  icon: SETTINGS_TAB_ICONS[SettingsTabType.local],
  visible: ({ localBackend }) => localBackend != null,
  sections: [
    {
      nameId: 'localSettingsSection',
      entries: [
        settingsFormEntryData({
          type: 'form',
          schema: z.object({ localRootDirectory: z.string() }),
          getValue: ({ localRootDirectory }) => ({
            localRootDirectory: String(localRootDirectory ?? ''),
          }),
          onSubmit: (_, { localRootDirectory }) => {
            setLocalRootDirectory(Path(localRootDirectory))
          },
          inputs: [{ nameId: 'localRootPathSettingsInput', name: 'localRootDirectory' }],
        }),
        {
          type: 'custom',
          aliasesId: 'localRootPathButtonSettingsCustomEntryAliases',
          component: LocalDirectoryButtons,
          props: { directory: 'localRoot' },
        },
        settingsFormEntryData({
          type: 'form',
          schema: z.object({ downloadDirectory: z.string() }),
          getValue: ({ downloadDirectory }) => ({
            downloadDirectory: String(downloadDirectory ?? ''),
          }),
          onSubmit: (_, { downloadDirectory }) => {
            setDownloadDirectory(Path(downloadDirectory))
          },
          inputs: [{ nameId: 'downloadDirectorySettingsInput', name: 'downloadDirectory' }],
        }),
        {
          type: 'custom',
          aliasesId: 'downloadDirectoryButtonSettingsCustomEntryAliases',
          component: LocalDirectoryButtons,
          props: { directory: 'download' },
        },
      ],
    },
    {
      nameId: 'localVersionsSettingsSection',
      entries: [
        {
          type: 'custom',
          aliasesId: 'localVersionsSettingsCustomEntryAliases',
          component: LocalVersionsSettingsSection,
        },
      ],
    },
    {
      nameId: 'engineSettingsSection',
      entries: [
        {
          type: 'custom',
          aliasesId: 'engineSettingsCustomEntryAliases',
          descriptionIds: ['preStartEngineSettingDescription', 'preStartEngineSettingMemory'],
          component: EngineSettingsSection,
        },
      ],
    },
    {
      nameId: 'engineLogsSettingsSection',
      entries: [
        {
          type: 'custom',
          aliasesId: 'engineLogsSettingsCustomEntryAliases',
          descriptionIds: [
            'logSqlQueriesSettingDescription',
            'logSqlQueriesSettingWarning',
            'logPerformanceTimingsSettingDescription',
            'engineLogsSettingsNextStart',
          ],
          component: EngineLogsSettingsSection,
        },
      ],
    },
    {
      nameId: 'secretsSettingsSection',
      helpId: 'secretsSettingsSectionHelp',
      // Only the desktop app has a secrets key to manage; a browser build has no `window.api`.
      visible: () => window.api?.secrets != null,
      entries: [
        {
          type: 'custom',
          aliasesId: 'secretsSettingsCustomEntryAliases',
          component: SecretsSettingsSection,
        },
      ],
    },
    {
      nameId: 'updatesSettingsSection',
      // Only the desktop app updates itself; a browser build has no updater to configure.
      visible: () => window.api?.updater != null,
      entries: [
        {
          type: 'custom',
          aliasesId: 'updatesSettingsCustomEntryAliases',
          descriptionIds: [
            'includePrereleasesSettingDescription',
            'includePrereleasesSettingWarning',
          ],
          component: UpdatesSettingsSection,
        },
      ],
    },
    {
      nameId: 'mapsSettingsSection',
      entries: [
        settingsFormEntryData({
          type: 'form',
          schema: z.object({ mapboxToken: z.string() }),
          getValue: () => ({ mapboxToken: mapboxSettingsStore.state.value.accessToken ?? '' }),
          onSubmit: (_, { mapboxToken }) => {
            setMapboxToken(mapboxToken)
          },
          inputs: [
            {
              nameId: 'mapboxTokenSettingsInput',
              name: 'mapboxToken',
              autoComplete: 'off',
              // Masked, so that the token does not show on a shared screen.
              type: 'password',
              descriptionId: 'mapboxTokenSettingsInputDescription',
            },
          ],
        }),
      ],
    },
  ],
}

const AI_TAB: SettingsTabData = {
  nameId: 'aiSettingsTab',
  settingsTab: SettingsTabType.ai,
  icon: SETTINGS_TAB_ICONS[SettingsTabType.ai],
  sections: [
    {
      nameId: 'mcpSettingsSection',
      // Only the desktop app runs the MCP server; a browser build has no `window.api`. The page
      // does not list a tab without a visible section.
      visible: () => window.api?.mcp != null,
      entries: [
        {
          type: 'custom',
          aliasesId: 'mcpSettingsCustomEntryAliases',
          descriptionIds: [
            'mcpWarning',
            'mcpClaudeDesktopManualWarning',
            'mcpClaudeDesktopManualSteps',
            'mcpClaudeDesktopNeedsWarning',
            'mcpClaudeDesktopNeeds',
          ],
          component: McpSettingsSection,
        },
      ],
    },
  ],
}

const APPEARANCE_TAB: SettingsTabData = {
  nameId: 'appearanceSettingsTab',
  settingsTab: SettingsTabType.appearance,
  icon: SETTINGS_TAB_ICONS[SettingsTabType.appearance],
  sections: [
    {
      nameId: 'codeSettingsSection',
      entries: [
        {
          type: 'custom',
          aliasesId: 'codeLigaturesSettingsCustomEntryAliases',
          descriptionIds: ['codeLigaturesSettingDescription'],
          component: CodeLigaturesSettingsSection,
        },
        {
          type: 'custom',
          aliasesId: 'handwrittenCommentsSettingsCustomEntryAliases',
          descriptionIds: ['handwrittenCommentsSettingDescription'],
          component: HandwrittenCommentsSettingsSection,
        },
      ],
    },
  ],
}

const KEYBOARD_SHORTCUTS_TAB: SettingsTabData = {
  nameId: 'keyboardShortcutsSettingsTab',
  settingsTab: SettingsTabType.keyboardShortcuts,
  icon: SETTINGS_TAB_ICONS[SettingsTabType.keyboardShortcuts],
  sections: [
    {
      nameId: 'keyboardShortcutsSettingsSection',
      columnClass: 'h-full *:flex-1 *:min-h-0 max-w-[unset]',
      entries: [
        {
          type: 'custom',
          aliasesId: 'keyboardShortcutsSettingsCustomEntryAliases',
          getExtraAliases: (getText) =>
            defaultShortcuts().flatMap((shortcut) =>
              shortcut.rebindable ? [getText(shortcut.nameTextId)] : [],
            ),
          component: KeyboardShortcutsSettingsSection,
        },
      ],
    },
  ],
}

/** The settings tabs, in their sidebar groups. */
export const SETTINGS_DATA: readonly SettingsTabSectionData<SettingsTabData>[] = [
  { nameId: 'generalSettingsTabSection', tabs: [LOCAL_TAB, AI_TAB] },
  { nameId: 'lookAndFeelSettingsTabSection', tabs: [APPEARANCE_TAB, KEYBOARD_SHORTCUTS_TAB] },
]
