const fs = require('node:fs')
const path = require('node:path')

for (const file of ['components/BestdoriPreview.cjs', 'teamBuilder/timingWeb.cjs']) {
    fs.copyFileSync(path.join('src', file), path.join('dist', file))
}

// Ship the same pure ESM modules as the pinned web UI. Running dist on its
// own does not require the Rust source tree or a browser.
const root = 'bangdream-optimize-portTsugu'
const domain = path.join(root, 'apps/web/src/domain')
const dest = 'dist/teamBuilder/timing-web'
const gameDataSource = path.join(root, 'var/game-data')
const gameDataDest = 'dist/game-data'
const fixFiles = [
    'cardsCNfix.json',
    'skillsCNfix.json',
    'areaItemFix.json',
    'eventCharacterParameterBonusFix.json',
]
if (fs.existsSync(domain)) {
    fs.mkdirSync(dest, { recursive: true })
    for (const name of ['timing-plan', 'chart-reference', 'chart-note-types', 'hit-timing', 'scoring-revision']) {
        fs.copyFileSync(path.join(domain, name + '.js'), path.join(dest, name + '.js'))
    }
    fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dest, 'LICENSE'))
    fs.writeFileSync(path.join(dest, 'package.json'), '{"type":"module"}\n')
} else {
    console.warn('未初始化内核子模块，无法打包击打方案。请执行 git submodule update --init --recursive 后重新构建。')
}
if (fs.existsSync(gameDataSource)) {
    fs.mkdirSync(gameDataDest, { recursive: true })
    for (const file of fixFiles) {
        fs.copyFileSync(path.join(gameDataSource, file), path.join(gameDataDest, file))
    }
} else {
    console.warn('未找到 bangdream-optimize-portTsugu/var/game-data，无法打包修正表。')
}
