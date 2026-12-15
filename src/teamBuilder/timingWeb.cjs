// Preserve native dynamic import on Node 18. The TypeScript project targets
// CommonJS and would otherwise turn imports of the web modules into require().
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const root = existsSync(join(__dirname, 'timing-web')) ? './timing-web/' :
    '../../bangdream-optimize-portTsugu/apps/web/src/domain/'
module.exports = async () => {
    const [plan, timing, chart, types] = await Promise.all([
        import(root + 'timing-plan.js'), import(root + 'hit-timing.js'),
        import(root + 'chart-reference.js'), import(root + 'chart-note-types.js'),
    ])
    return { ...plan, ...timing, ...chart, ...types }
}
