import { readFile, writeFile } from 'node:fs/promises'

import { defineConfig } from 'tsup'

const OUTPUT_FILES = [ 'dist/index.js', 'dist/index.cjs' ]

/**
 * jssip has no "exports" map, so Node's ESM resolver needs explicit file
 * extensions for its deep imports (`jssip/lib/Logger` → `jssip/lib/Logger.js`).
 * They come from the opensips-js SIP parser that core reuses.
 */
async function addJssipDeepImportExtensions (): Promise<void> {
    for (const file of OUTPUT_FILES) {
        const source = await readFile(file, 'utf8')
        const patched = source.replace(/(["'])jssip\/lib\/([A-Za-z0-9_]+)\1/g, '$1jssip/lib/$2.js$1')
        await writeFile(file, patched, 'utf8')
    }
}

export default defineConfig({
    entry: [ 'core/index.ts' ],
    format: [ 'esm', 'cjs' ],
    dts: true,
    sourcemap: true,
    clean: true,
    target: 'node18',
    outDir: 'dist',
    // `flat` is ESM-only; bundling it keeps the CommonJS build loadable with require().
    noExternal: [ 'flat' ],
    onSuccess: addJssipDeepImportExtensions,
})
