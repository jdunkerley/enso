/**
 * @file Writes secrets with the app's store, while `SecretsCrossLanguageTest` writes the same file
 * with the engine's. Run as
 * `node --experimental-transform-types secretsStoreWriter.mjs <store> <file> <key> <prefix> <count>`:
 * it prints `ready`, and starts on a line of input.
 */
import { registerHooks } from 'node:module'

// The store is TypeScript, and names its neighbours as their compiled files.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromSource = specifier.startsWith('.') && context.parentURL?.endsWith('.ts')
    return nextResolve(fromSource ? specifier.replace(/\.js$/, '.ts') : specifier, context)
  },
})

const [storeUrl, file, key, prefix, count] = process.argv.slice(2)
const { LocalSecrets, decodeKey } = await import(storeUrl)
const store = new LocalSecrets({ filePath: file, getKey: () => decodeKey(key) })
process.stdout.write('ready\n')
await new Promise((resolve) => process.stdin.once('data', resolve))
for (let i = 0; i < Number(count); i += 1) {
  await store.create(`${prefix}${i}`, `value ${i}`)
}
process.stdin.destroy()
