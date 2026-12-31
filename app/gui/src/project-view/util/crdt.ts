import type { ToValue } from '$/utils/reactivity'
import type { Opt } from '@/util/data/opt'
import { ref, toValue, watchEffect, type Ref } from 'vue'
import type { Awareness } from 'y-protocols/awareness'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

/** TODO: Add docs */
export function useObserveYjs<T>(
  typeRef: Ref<Opt<Y.AbstractType<T>>>,
  observer: (event: T, transaction: Y.Transaction) => void,
) {
  watchEffect((onCleanup) => {
    const type = typeRef.value
    if (type == null) return

    type.observe(observer)
    onCleanup(() => {
      type.unobserve(observer)
    })
  })
}

/** TODO: Add docs */
export function useObserveYjsDeep(
  typeRef: Ref<Opt<Y.AbstractType<any>>>,
  observer: (event: Y.YEvent<any>[], transaction: Y.Transaction) => void,
) {
  watchEffect((onCleanup) => {
    const type = typeRef.value
    if (type == null) return

    type.observeDeep(observer)
    onCleanup(() => {
      type.unobserveDeep(observer)
    })
  })
}

interface SubdocsEvent {
  loaded: Set<Y.Doc>
  added: Set<Y.Doc>
  removed: Set<Y.Doc>
}

/** URL query parameters used in gateway server websocket connection. */
export type ProviderParams = {
  /** URL for the project's language server RPC connection. */
  ls: string
  /** URL for the project's data connection. */
  data: string
  /** The secret of this open, which the server's listener asks for. */
  token?: string
}

/** TODO: Add docs */
export function attachProvider(
  url: string,
  room: string,
  params: ProviderParams,
  doc: Y.Doc,
  awareness: Awareness,
) {
  const provider = new WebsocketProvider(url, room, doc, {
    awareness,
    params,
    // By default the provider passes every update to the other tabs with the same `url` and `room`.
    // Another tab with this project has a session of its own on the ydoc server (`params.ls`), with
    // its own documents: made one, each tab would take the other's session for a new one of its own
    // and make its stores again (Note [A New Server Session] in `ydoc-shared`'s `yjsModel.ts`), and
    // what the other typed would be in its module without going to its server.
    disableBc: true,
  })
  const onSync = () => doc.emit('sync', [true, doc])
  const onDrop = () => doc.emit('sync', [false, doc])

  const attachedSubdocs = new Map<Y.Doc, ReturnType<typeof attachProvider>>()

  function onSubdocs(e: SubdocsEvent) {
    e.loaded.forEach((subdoc) => {
      attachedSubdocs.set(subdoc, attachProvider(url, subdoc.guid, params, subdoc, awareness))
    })
    e.removed.forEach((subdoc) => {
      const subdocProvider = attachedSubdocs.get(subdoc)
      attachedSubdocs.delete(subdoc)
      if (subdocProvider != null) {
        subdocProvider.dispose()
      }
    })
  }

  provider.on('sync', onSync)
  provider.on('connection-close', onDrop)
  provider.on('connection-error', onDrop)
  doc.on('subdocs', onSubdocs)

  function dispose() {
    // `destroy`, not `disconnect`: y-websocket's check and resync intervals, cleared only by
    // `destroy`, would keep the provider and its doc alive after the store is gone (#593).
    // It takes the presence back under the document's client id. Where that is not the one it was
    // announced under (Yjs may give a document another), it throws before it has closed anything.
    const { clientID } = doc
    doc.clientID = awareness.clientID
    try {
      provider.destroy()
    } finally {
      doc.clientID = clientID
    }
    provider.off('sync', onSync)
    provider.off('connection-close', onDrop)
    provider.off('connection-error', onDrop)
    doc.off('subdocs', onSubdocs)
    attachedSubdocs.forEach((subdocProvider) => {
      subdocProvider.dispose()
    })
  }
  return { provider, dispose }
}

/** @returns a reactive view of the given Yjs text object's content; undefined without one. */
export function useYText(text: ToValue<Y.Text | undefined>) {
  const content = ref<string>()

  watchEffect((onCleanup) => {
    const textValue = toValue(text)
    if (textValue == null) {
      content.value = undefined
      return
    }
    const update = () => (content.value = textValue.toJSON())
    update()
    textValue.observe(update)
    onCleanup(() => textValue.unobserve(update))
  })

  return content
}
