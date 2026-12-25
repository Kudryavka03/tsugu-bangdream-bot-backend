const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const pluginRoot = __dirname;
const targetWasm = path.join(
    pluginRoot,
    'target',
    'wasm32-unknown-unknown',
    'release',
    'tsugu_wasm_plugin.wasm',
);
const distDir = path.join(pluginRoot, 'dist');
const outWasm = path.join(distDir, 'tsugu_wasm_plugin.wasm');

execFileSync(
    'cargo',
    ['build', '--release', '--target', 'wasm32-unknown-unknown'],
    {
        cwd: pluginRoot,
        stdio: 'inherit',
        env: {
            ...process.env,
            CARGO_ENCODED_RUSTFLAGS: '-C\x1ftarget-feature=+simd128,+bulk-memory',
        },
    },
);

fs.mkdirSync(distDir, { recursive: true });
fs.copyFileSync(targetWasm, outWasm);
const stat = fs.statSync(outWasm);
console.log(`[tsugu-wasm-plugin] Built ${outWasm} (${stat.size} bytes)`);
