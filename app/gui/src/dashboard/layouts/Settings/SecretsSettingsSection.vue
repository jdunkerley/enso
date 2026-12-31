<script setup lang="ts">
/**
 * @file The Local tab's Secrets section: the names of the local secrets (never a value), with
 * buttons to create one, change a value or delete one; a button to copy the secrets key; and, when
 * the key is missing, damaged or does not fit the secrets file, a message with a reset (the only
 * states that offer one: a reset deletes every secret, and none does while `ENSO_SECRETS_KEY` is
 * set, which may only be mistyped); and, for a key made
 * on this computer, a button to rotate it (with a note once it is over a year old). If the names or the
 * status cannot be read, it says so, rather than looking like there are no secrets. A keychain that
 * could not be read gets its own message, **Try again** and no reset: the key may be there all
 * along.
 *
 * Values only ever go one way: into the secrets file. The only thing that comes back is the key,
 * and only through Electron main, which writes it to the clipboard.
 */
import ConfirmDeleteModal from '$/components/AlertDialog/ConfirmDeleteModal.vue'
import Button from '$/components/Button/Button.vue'
import ButtonGroup from '$/components/Button/ButtonGroup.vue'
import Text from '$/components/Text/Text.vue'
import CopySecretsKeyModal from '$/dashboard/layouts/Settings/CopySecretsKeyModal.vue'
import { isKeyDue } from '$/composables/secretsKeyReminder'
import { isSecretsBlockedByProjects, isSecretsKeyChanged } from '$/electronApi'
import {
  LOCAL_SECRETS_KEY,
  useCreateLocalSecret,
  useLocalSecretsQuery,
} from '$/providers/localSecrets'
import { useModals } from '$/providers/modals'
import { useOpenedProjects } from '$/providers/openedProjects'
import { useSettingsContext } from '$/providers/settingsContext'
import { useText } from '$/providers/text'
import { useToasts } from '$/providers/toasts'
import UpsertSecretModal from '$/secrets/UpsertSecretModal.vue'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { useIntervalFn, useNow } from '@vueuse/core'
import { SecretId } from 'enso-common/src/services/Backend'
import { getMessageOrToString } from 'enso-common/src/utilities/errors'
import { computed } from 'vue'

const STATUS_KEY = [...LOCAL_SECRETS_KEY, 'status'] as const

const context = useSettingsContext()
const { getText } = useText()
const toasts = useToasts()
const modals = useModals()
const queryClient = useQueryClient()
const openedProjects = useOpenedProjects()

const backend = computed(() => context.value.localBackend)

const listQuery = useLocalSecretsQuery(backend)
const statusQuery = useQuery({
  queryKey: STATUS_KEY,
  queryFn: async () => (await backend.value?.secretsStatus()) ?? null,
  enabled: computed(() => backend.value != null),
})
const secrets = computed(() => listQuery.data.value ?? [])
const status = computed(() => statusQuery.data.value ?? null)
/** What to say of a key that does not work, or `null`, and whether to offer Reset for it. */
const keyProblem = computed(() => {
  switch (status.value?.state) {
    case 'missing':
      return { message: 'secretsKeyMissing', offersReset: true } as const
    case 'wrong':
      return { message: 'secretsKeyWrong', offersReset: true } as const
    case 'damaged':
      return { message: 'secretsKeyDamaged', offersReset: true } as const
    case 'invalidVariable':
      return { message: 'secretsKeyVariableInvalid', offersReset: false } as const
    case 'wrongVariable':
      return { message: 'secretsKeyVariableWrong', offersReset: false } as const
    case 'emptyVariable':
      return { message: 'secretsKeyVariableEmpty', offersReset: false } as const
    default:
      return null
  }
})
const keyUnusable = computed(() => keyProblem.value != null)
/** The time, so that a key turning a year old shows while the page stays open. */
const now = useNow({ scheduler: (update) => useIntervalFn(update, 60_000) })
/** Whether the key is a year old or more, whether or not a reminder was snoozed. */
const keyIsOld = computed(
  () =>
    status.value?.state === 'ready' &&
    !status.value.keyFromEnvironment &&
    status.value.keyCreated != null &&
    isKeyDue(status.value.keyCreated, now.value, null),
)
/** Whether the key can be rotated here: it is ours, and it works. */
const canRotate = computed(
  () => status.value?.state === 'ready' && !status.value.keyFromEnvironment,
)
/** Rotation needs the engine stopped, so any project that is open, opening or closing blocks it. */
const projectsOpen = computed(() =>
  [...openedProjects.listProjects()].some(
    (project) => project.state.status !== 'not-opened' || project.nextTask != null,
  ),
)
/** The keychain could not be read. Not {@link keyUnusable}: resetting could destroy the key. */
const keychainUnavailable = computed(() => status.value?.state === 'unavailable')
/** Why the names or the status could not be read, or `null`. */
const loadError = computed(() => {
  const error = listQuery.error.value ?? statusQuery.error.value
  return error == null ? null : error.message
})

/** Show a failure as a toast. */
function showError(error: unknown) {
  toasts.show(getMessageOrToString(error), { type: 'error' })
}

function refetch() {
  return queryClient.invalidateQueries({ queryKey: LOCAL_SECRETS_KEY })
}

const create = useCreateLocalSecret(backend)

const save = useMutation({
  mutationFn: async ({ name, value }: { name: string; value: string }) => {
    await backend.value?.updateSecret(SecretId(`local:${name}`), { title: null, value }, name)
  },
  onError: showError,
  onSettled: refetch,
})

const remove = useMutation({
  mutationFn: async (name: string) => {
    await backend.value?.deleteLocalSecret(name)
  },
  onError: showError,
  onSettled: refetch,
})

const copyKey = useMutation({
  mutationFn: async () => {
    if (await window.api?.secrets.copyKey()) {
      toasts.show(getText('secretsKeyCopied'), { type: 'success' })
    } else {
      toasts.show(getText('secretsNoKeyToCopy'), { type: 'error' })
    }
  },
  onError: showError,
})

const reset = useMutation({
  mutationFn: async () => {
    await window.api?.secrets.reset()
  },
  onError: (error) => {
    if (isSecretsBlockedByProjects(error, 'reset')) {
      toasts.show(getText('secretsResetCloseProjects'), { type: 'error' })
    } else if (isSecretsKeyChanged(error)) {
      toasts.show(getText('secretsResetKeyChanged'), { type: 'error' })
    } else {
      showError(error)
    }
  },
  onSettled: refetch,
})

const rotate = useMutation({
  mutationFn: async () => {
    await window.api?.secrets.rotate()
    toasts.show(getText('secretsKeyRotated'), { type: 'success' })
  },
  onError: (error) => {
    if (isSecretsBlockedByProjects(error, 'rotate')) {
      toasts.show(getText('secretsRotateCloseProjects'), { type: 'error' })
    } else {
      showError(error)
    }
  },
  onSettled: refetch,
})

function newSecret() {
  modals.open(UpsertSecretModal, {
    onCreate: (name: string, value: string) => create.mutate({ name, value }),
  })
}

function changeValue(name: string) {
  modals.open(UpsertSecretModal, {
    secretId: SecretId(`local:${name}`),
    name,
    onCreate: (_name: string, value: string) => save.mutate({ name, value }),
  })
}

async function askDelete(name: string) {
  const answer = await modals.ask(ConfirmDeleteModal, {
    cannotUndo: true,
    losesData: true,
    actionText: getText('secretsDeleteActionText', name),
    actionButtonLabel: getText('delete'),
  })
  if (answer === 'confirm') remove.mutate(name)
}

async function askCopyKey() {
  const answer = await modals.ask(CopySecretsKeyModal, {})
  if (answer === 'confirm') copyKey.mutate()
}

async function askRotate() {
  const answer = await modals.ask(ConfirmDeleteModal, {
    cannotUndo: true,
    actionText: getText('secretsRotateActionText'),
    actionButtonLabel: getText('secretsRotateKey'),
  })
  if (answer === 'confirm') rotate.mutate()
}

/** Read the keychain again; the button shows as loading meanwhile. */
async function retryKeychain() {
  try {
    await window.api?.secrets.retry()
  } catch (error) {
    showError(error)
  } finally {
    await refetch()
  }
}

async function askReset() {
  const damaged = status.value?.state === 'damaged'
  const answer = await modals.ask(ConfirmDeleteModal, {
    losesData: true,
    cannotUndo: true,
    actionText: getText(damaged ? 'secretsResetDamagedActionText' : 'secretsResetActionText'),
    actionButtonLabel: getText('secretsReset'),
    ...(damaged ? { alert: getText('secretsResetDamagedWarning') } : {}),
  })
  if (answer === 'confirm') reset.mutate()
}
</script>

<template>
  <div v-if="backend != null" class="flex flex-col gap-2" data-testid="local-secrets-section">
    <Text v-if="loadError != null" color="danger" testId="local-secrets-error">
      {{ getText('secretsLoadFailed', loadError) }}
    </Text>
    <Text v-else-if="keychainUnavailable" testId="local-secrets-keychain-unavailable">
      {{ getText('secretsKeychainUnavailable') }}
    </Text>
    <Text v-else-if="keyProblem != null" testId="local-secrets-key-lost">
      {{ getText(keyProblem.message) }}
    </Text>
    <Text v-else-if="secrets.length === 0 && listQuery.isSuccess.value">
      {{ getText('secretsNone') }}
    </Text>
    <ul v-else class="flex flex-col gap-1">
      <li
        v-for="secret in secrets"
        :key="secret.id"
        class="flex items-center gap-2"
        :data-secret-name="secret.name"
      >
        <Text class="grow">{{ secret.name }}</Text>
        <ButtonGroup class="grow-0">
          <Button size="small" variant="outline" @press="changeValue(secret.name)">
            {{ getText('secretsChangeValue') }}
          </Button>
          <Button size="small" variant="outline" @press="askDelete(secret.name)">
            {{ getText('delete') }}
          </Button>
        </ButtonGroup>
      </li>
    </ul>
    <Text v-if="keyIsOld" testId="local-secrets-key-old">
      {{ getText('secretsKeyOld') }}
    </Text>
    <Text v-if="status?.keyFromEnvironment && !keyUnusable">
      {{ getText('secretsKeyFromEnvironment') }}
    </Text>
    <ButtonGroup class="grow-0">
      <Button v-if="keychainUnavailable" size="small" variant="outline" @press="retryKeychain">
        {{ getText('tryAgain') }}
      </Button>
      <Button
        v-if="!keyUnusable && !keychainUnavailable"
        size="small"
        variant="outline"
        @press="newSecret"
      >
        {{ getText('newSecret') }}
      </Button>
      <Button
        v-if="!keyUnusable && !keychainUnavailable"
        size="small"
        variant="outline"
        @press="askCopyKey"
      >
        {{ getText('secretsCopyKey') }}
      </Button>
      <Button
        v-if="canRotate"
        size="small"
        variant="outline"
        :isDisabled="projectsOpen"
        @press="askRotate"
      >
        {{ getText('secretsRotateKey') }}
      </Button>
      <Button v-if="keyProblem?.offersReset" size="small" variant="outline" @press="askReset">
        {{ getText('secretsReset') }}
      </Button>
    </ButtonGroup>
    <Text v-if="canRotate && projectsOpen">{{ getText('secretsRotateCloseProjects') }}</Text>
  </div>
</template>
