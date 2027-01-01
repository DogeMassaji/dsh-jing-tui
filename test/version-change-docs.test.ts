import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const DOC_URL = new URL('../docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md', import.meta.url)
const README_DOC_URL = new URL('../docs/version-changes/v0.1.1/README.md', import.meta.url)
const EN_TRANSCRIPT_DOC = new URL('../docs/feature-catalog/03-transcript.md', import.meta.url)
const ZH_TRANSCRIPT_DOC = new URL('../docs/feature-catalog/zh-CN/03-transcript.md', import.meta.url)
const EN_ATTACHMENTS_DOC = new URL('../docs/feature-catalog/04-input-completion-and-attachments.md', import.meta.url)
const ZH_ATTACHMENTS_DOC = new URL(
  '../docs/feature-catalog/zh-CN/04-input-completion-and-attachments.md',
  import.meta.url,
)
const EN_BACKGROUND_DOC = new URL('../docs/feature-catalog/08-background-view.md', import.meta.url)
const ZH_BACKGROUND_DOC = new URL('../docs/feature-catalog/zh-CN/08-background-view.md', import.meta.url)
const EN_MODELS_DOC = new URL('../docs/feature-catalog/09-models-providers-and-accounts.md', import.meta.url)
const ZH_MODELS_DOC = new URL('../docs/feature-catalog/zh-CN/09-models-providers-and-accounts.md', import.meta.url)

const SECTION_2 = /^##\s+2\.\s*体验优化/
const SECTION_4 = /^##\s+4\.\s*其他变更/

interface TableRow {
  line: string
  cells: string[]
}

function normalize(text: string): string {
  return text.replace(/`/g, '').replace(/\s+/g, ' ').trim()
}

function matchesNumber(cell: string, number: string): boolean {
  const normalized = normalize(cell)
  return normalized === number || normalized.startsWith(`${number}.`)
}

function splitRow(line: string): string[] {
  let body = line.trim()
  if (body.startsWith('|')) body = body.slice(1)
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1)
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

function section(document: string, heading: RegExp): string {
  const lines = document.split('\n')
  const start = lines.findIndex((line) => heading.test(line.trim()))
  if (start === -1) assert.fail(`missing document section matching ${heading}`)
  const level = lines[start]!.trim().match(/^#+/)![0].length
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (trimmed === '---') {
      end = i
      break
    }
    const marker = trimmed.match(/^#+/)
    if (marker && marker[0].length <= level) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

function tableRows(text: string): TableRow[] {
  const rows: TableRow[] = []
  let sawHeader = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line.startsWith('|')) {
      sawHeader = false
      continue
    }
    if (!sawHeader) {
      sawHeader = true
      continue
    }
    const cells = splitRow(line)
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue
    rows.push({ line, cells })
  }
  return rows
}

function findRow(rows: TableRow[], predicate: (row: TableRow) => boolean, description: string): TableRow {
  const row = rows.find(predicate)
  if (!row) assert.fail(`missing row: ${description}`)
  return row
}

const STATUS_MARKERS = ['✅', '🟨', '🟥', '⏸', '🧪'] as const

function statusOf(cell: string): string | undefined {
  const normalized = cell.replace(/\uFE0F/g, '')
  return STATUS_MARKERS.find((marker) => normalized.includes(marker))
}

function baselineRow(document: string, firstCell: string): TableRow {
  const rows = tableRows(section(document, /^##\s+版本基线/))
  const wanted = normalize(firstCell)
  return findRow(rows, (row) => normalize(row.cells[0] ?? '').includes(wanted), `version baseline row "${firstCell}"`)
}

function itemRow(
  document: string,
  sectionPattern: RegExp,
  number: string,
  titlePattern: RegExp,
  description: string,
): TableRow {
  const rows = tableRows(section(document, sectionPattern))
  return findRow(
    rows,
    (row) => matchesNumber(row.cells[0] ?? '', number) && titlePattern.test(normalize(row.cells[1] ?? '')),
    description,
  )
}

function expectStatus(row: TableRow, expected: string, label: string, statusIndex = 2): void {
  assert.equal(statusOf(row.cells[statusIndex] ?? ''), expected, `${label} status`)
}

function assertRuntimeAcceptance(description: string, status: string | undefined, domain: string): void {
  if (status === '🟨') {
    assert.match(
      description,
      /(?:未做|尚未|未进行|未完成|仍需|仍需做|尚需|待做|待补|待验证|待验收|剩余|尚缺|缺少)[^。；]*(?:运行|真实|模型|Office|PTC|验收)|(?:运行|真实|模型|Office|PTC)[^。；]*验收[^。；]*(?:未|待|剩余|尚|仍需)/i,
      `${domain}: 🟨 status must state the remaining runtime acceptance`,
    )
  } else if (status === '✅') {
    assert.match(
      description,
      /(?:已|已完成|通过|完成)[^。；]*(?:运行|真实|模型|Office|PTC)[^。；]*验收|(?:运行|真实|模型|Office|PTC)[^。；]*验收[^。；]*(?:已|通过|完成)/i,
      `${domain}: ✅ status must claim runtime acceptance`,
    )
  }
}

function tuiGapStatements(document: string): string[] {
  const intro = section(document, /^##\s+结论与判定口径/)
  const lines = intro.split('\n')
  const statements: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.includes('TUI 明确缺口')) continue
    let end = i + 1
    while (
      end < lines.length &&
      lines[end]!.trim() !== '' &&
      !/^\s*(?:[-*+]|\d+\.)\s/.test(lines[end]!) &&
      !/^#/.test(lines[end]!.trim())
    ) {
      end++
    }
    statements.push(lines.slice(i, end).join('\n'))
  }
  return statements
}

function readmeAlpha3Summary(readme: string): string {
  const rows = tableRows(section(readme, /^##\s+1\.\s*概述/))
  const row = findRow(
    rows,
    (candidate) => normalize(candidate.cells[0] ?? '').includes('v0.2.3-alpha.3'),
    'version changes README row for v0.2.3-alpha.3',
  )
  return row.cells[row.cells.length - 1] ?? ''
}

test('conclusion no longer claims a documentation-only branch or alpha.2 pins', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const intro = section(document, /^##\s+结论与判定口径/)
  assert.doesNotMatch(intro, /仍只做文档归档|仅做文档归档|只做文档归档|仅归档文档/)
  assert.doesNotMatch(
    intro,
    /(?:package\.json|package-lock\.json)[^。\n]*(?:仍|保留|固定|锁定)[^。\n]*0\.2\.3-alpha\.2/,
  )
  assert.doesNotMatch(intro, /0\.2\.3-alpha\.2[^。\n]*(?:仍|未升级|未对齐|未更新)/)
  assert.doesNotMatch(intro, /alpha\.3\s*兼容性迁移尚未(?:做|完成|实施)/)
  assert.doesNotMatch(intro, /未升级产品依赖/)
})

test('version baseline statuses reflect completed dependency, preset, verification and docs sync work', async () => {
  const document = await readFile(DOC_URL, 'utf8')

  const dependency = baselineRow(document, 'DSH 与 Cordis 依赖对齐')
  expectStatus(dependency, '✅', 'DSH 与 Cordis 依赖对齐', 1)
  const dependencyDesc = dependency.cells[2] ?? ''
  assert.match(dependencyDesc, /0\.2\.3-alpha\.3/)
  assert.match(dependencyDesc, /4\.2\.1/)
  assert.doesNotMatch(dependencyDesc, /dsh-mcp-manager/)
  assert.doesNotMatch(dependencyDesc, /仍(?:为|是|锁定|固定|保留|然为)[^。；]*0\.2\.3-alpha\.2/)
  assert.doesNotMatch(dependencyDesc, /0\.2\.3-alpha\.2[^。；]*(?:仍|未升级|未对齐|未更新)/)

  const preset = baselineRow(document, '预设与组合迁移')
  expectStatus(preset, '✅', '预设与组合迁移', 1)
  const presetDesc = preset.cells[2] ?? ''
  for (const term of ['tool-document', 'tool-registry-ptc', 'office-kit', 'skill-office', 'dsh-tool-cordis/host']) {
    assert.ok(presetDesc.includes(term), `预设与组合迁移 description should mention ${term}`)
  }
  assert.doesNotMatch(presetDesc, /mcp-manager/)
  assert.match(presetDesc, /applyPatch/)
  assert.match(presetDesc, /移[除出]|删[除去]|去掉|不再/)

  const verified = baselineRow(document, '使用隔离安装的 `dsh-0.2.3-alpha.3` 核对')
  expectStatus(verified, '✅', '使用隔离安装的 dsh-0.2.3-alpha.3 核对', 1)
  const verifiedDesc = verified.cells[2] ?? ''
  assert.match(verifiedDesc, /contract|契约/i)
  assert.match(verifiedDesc, /PTY\s*smoke|冒烟/i)
  assert.match(verifiedDesc, /dump-config/)
  assert.match(verifiedDesc, /通过|成功|退出码\s*0|exit\s*code\s*0/i)
  assert.doesNotMatch(verifiedDesc, /未运行[^。；]*(?:contract|PTY|冒烟)/i)
  assert.doesNotMatch(verifiedDesc, /尚未(?:运行|通过)[^。；]*(?:contract|PTY|冒烟)/i)

  const docs = baselineRow(document, '文档 / README / CI 同步 DSH 版本')
  expectStatus(docs, '✅', '文档 / README / CI 同步 DSH 版本', 1)
  const docsDesc = docs.cells[2] ?? ''
  assert.match(docsDesc, /README/)
  assert.match(docsDesc, /\bCI\b/)
  assert.match(docsDesc, /测试|test/i)
  assert.match(docsDesc, /0\.2\.3-alpha\.3/)
  assert.match(docsDesc, /同步|更新|对齐|升级/)
  assert.doesNotMatch(docsDesc, /未改动|未同步|仅归档|只做文档归档|尚未/)

  const overall = baselineRow(document, 'alpha.3 升级影响整体')
  expectStatus(overall, '🟨', 'alpha.3 升级影响整体', 1)
  const overallDesc = overall.cells[2] ?? ''
  assert.match(overallDesc, /TUI/)
  assert.match(overallDesc, /缺口|未完成|未实现|后续|剩余/)
  assert.doesNotMatch(
    overallDesc,
    /(?<![\d.])2\.2(?:\.\d+)*(?!\d)/,
    'alpha.3 升级影响整体 description must not list 2.2 as a remaining TUI gap',
  )
  assert.match(overallDesc, /4\.12\.1/, 'alpha.3 升级影响整体 description should retain the 4.12.1 reference')
  assert.match(overallDesc, /4\.12\.2/, 'alpha.3 升级影响整体 description should retain the 4.12.2 reference')
})

test('version changes README alpha.3 summary no longer lists 2.2 among remaining TUI gaps', async () => {
  const readme = await readFile(README_DOC_URL, 'utf8')
  const summary = readmeAlpha3Summary(readme)
  const gapClause = summary.match(/剩余[^。；\n]*|缺口[^。；\n]*/)?.[0] ?? summary
  assert.doesNotMatch(gapClause, /2\.2/, 'README alpha.3 summary remaining-gap list must not include 2.2')
  for (const item of ['2.6', '2.10', '2.12']) {
    assert.ok(summary.includes(item), `README alpha.3 summary should still mention remaining gap ${item}`)
  }
})

test('version changes README alpha.3 summary references the split 2.6.1.2 remaining gap', async () => {
  const readme = await readFile(README_DOC_URL, 'utf8')
  const summary = readmeAlpha3Summary(readme)
  const gapClause = summary.match(/剩余[^。；\n]*|缺口[^。；\n]*/)?.[0] ?? summary
  assert.match(summary, /2\.6\.1\.2/, 'README alpha.3 summary should reference remaining gap 2.6.1.2')
  assert.doesNotMatch(
    gapClause,
    /2\.6\.1(?!\.\d)/,
    'README alpha.3 summary must not keep the unsplit 2.6.1 remaining-gap reference',
  )
  assert.doesNotMatch(gapClause, /2\.2/, 'README alpha.3 summary remaining-gap list must not include 2.2')
})

test('item 4.1 records the completed apply_patch preset migration and presentation coverage', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const row = itemRow(document, SECTION_4, '1', /apply_patch/, 'section 4 item 4.1 apply_patch')
  const status = statusOf(row.cells[2] ?? '')
  assert.ok(status === '✅' || status === '🟨', `item 4.1 status should be ✅ or 🟨, got ${status}`)
  const desc = row.cells[3] ?? ''
  assert.doesNotMatch(desc, /需(?:要)?(?:先|再)?移[除出]/)
  assert.doesNotMatch(desc, /仍(?:配置|设置|保留|含)[^。；]*applyPatch/)
  assert.doesNotMatch(desc, /applyPatch[^。；]*仍(?:配置|设置|保留|为)/)
  assert.match(desc, /applyPatch/)
  assert.match(desc, /tool-fs|预设/)
  assert.match(
    desc,
    /(?:已?移[除出]|删[除去]|去掉|不再(?:配置|设置|包含|含)|(?:已|完成)?迁移)[^。；]{0,80}(?:applyPatch|tool-fs|预设)|(?:applyPatch|tool-fs|预设)[^。；]{0,80}(?:已?移[除出]|删[除去]|不再(?:配置|设置|包含|含)|已?迁移|已对齐|已更新)/,
  )
  assert.match(desc, /apply_patch/)
  assert.match(desc, /presenter|展示|卡片|diff|覆盖|断言|测试/)
  assertRuntimeAcceptance(desc, status, 'apply_patch')
})

test('item 4.6 records the alpha.3 dependency upgrade and dump-config binding verification', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const row = itemRow(document, SECTION_4, '6', /同名插件/, 'section 4 item 4.6 same-name plugin loading')
  const status = statusOf(row.cells[2] ?? '')
  assert.ok(status === '✅' || status === '🟨', `item 4.6 status should be ✅ or 🟨, got ${status}`)
  const desc = row.cells[3] ?? ''
  assert.match(desc, /0\.2\.3-alpha\.3/)
  assert.match(
    desc,
    /(?:依赖|package\.json|package-lock)[^。；]*(?:升级|对齐|更新)|(?:升级|对齐|更新)[^。；]*(?:依赖|package\.json|package-lock)/,
  )
  assert.doesNotMatch(desc, /仍(?:声明|锁定|固定|为)[^。；]*0\.2\.3-alpha\.2/)
  assert.doesNotMatch(desc, /需先升级依赖|尚未升级|未升级[^。；]*(?:依赖|alpha\.3)/)
  assert.match(desc, /dump-config/)
  assert.match(desc, /绑定|同名|bundlePlugins|依赖路径/)
  assert.match(desc, /实测|验证|核对|确认|已通过/)
})

test('item 4.8 reflects cordis_inspect cleanup and the absence of the mcp-manager host row', async () => {
  const document = await readFile(DOC_URL, 'utf8')

  const cordis = itemRow(document, SECTION_4, '8', /cordis_inspect/, 'section 4 item 4.8 cordis_inspect')
  const cordisStatus = statusOf(cordis.cells[2] ?? '')
  assert.ok(
    cordisStatus === '✅' || cordisStatus === '🟨',
    `cordis_inspect row status should not be 🟥, got ${cordisStatus}`,
  )
  const cordisDesc = cordis.cells[3] ?? ''
  assert.match(cordisDesc, /dsh-tool-cordis\/host/)
  assert.match(cordisDesc, /cordis-host-runner/)
  assert.doesNotMatch(cordisDesc, /仍插入[^。；]*dsh-tool-cordis\/host/)
  assert.doesNotMatch(cordisDesc, /需(?:删除|移除)[^。；]*dsh-tool-cordis\/host/)
  assert.match(
    cordisDesc,
    /(?:移[除出]|删[除去]|去掉|不再(?:挂载|插入|包含|引用))[^。；]{0,80}dsh-tool-cordis\/host|dsh-tool-cordis\/host[^。；]{0,80}(?:已?移[除出]|已?删[除去]|不再|不存在|去掉)/,
  )
  assert.match(
    cordisDesc,
    /(?:保留|仍(?:保留|挂载|存在|包含))[^。；]{0,80}cordis-host-runner|cordis-host-runner[^。；]{0,80}(?:保留|仍(?:保留|挂载|存在)|继续挂载)/,
  )

  const mcp = itemRow(document, SECTION_4, '8', /MCP/, 'section 4 item 4.8 MCP server connection')
  const mcpStatus = statusOf(mcp.cells[2] ?? '')
  assert.ok(mcpStatus === '⏸' || mcpStatus === '🟨', `MCP row status should stay ⏸️ or 🟨, got ${mcpStatus}`)
  const mcpDesc = mcp.cells[3] ?? ''
  assert.doesNotMatch(
    mcpDesc,
    /(?:已|补齐|新增|添加|加入|插入)[^。；]{0,40}mcp-manager/,
    'MCP row must not claim the TUI mounts mcp-manager',
  )
  assert.match(
    mcpDesc,
    /(?:未挂载|不挂载|未包含|不含)[^。；]{0,40}mcp-manager|mcp-manager[^。；]{0,40}(?:未挂载|不挂载|未包含|不含)/,
    'MCP row should state that the mcp-manager host row is not mounted',
  )
  assert.match(
    mcpDesc,
    /(?:无|没有|不做|不实现|未实现|缺少)[^。；]{0,40}MCP|MCP[^。；]{0,40}(?:无|没有|不做|不实现|未实现|缺少|不适用)/i,
  )
})

test('item 4.12 reflects the Office document tool migration', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const row = itemRow(
    document,
    SECTION_4,
    '12',
    /document_|Office 工具命名/,
    'section 4 item 4.12 Office document tools',
  )
  const status = statusOf(row.cells[2] ?? '')
  assert.ok(status === '✅' || status === '🟨', `item 4.12 status should be ✅ or 🟨, got ${status}`)
  const desc = row.cells[3] ?? ''
  assert.match(desc, /tool-document/)
  assert.match(desc, /office-kit/)
  assert.match(desc, /skill-office/)
  assert.doesNotMatch(desc, /仍挂载[^。；]*(?:dsh-)?tool-office/)
  assert.doesNotMatch(desc, /未挂载[^。；]*(?:office-kit|skill-office)/)
  assert.doesNotMatch(desc, /需(?:将|把)[^。；]*tool-document/)
  assert.doesNotMatch(desc, /需在[^。；]*(?:office-kit|skill-office)/)
  assert.doesNotMatch(desc, /仍需[^。；]*(?:迁移|补齐|改为)[^。；]*(?:tool-document|office-kit|skill-office)/)
  assert.match(
    desc,
    /(?:已?迁移|已?补齐|已?补|已?新增|已?添加|已?挂载|已?改为|已?切换|已?更新|已?对齐|不再(?:挂载|引用|使用|包含))[^。；]{0,80}(?:tool-document|office-kit|skill-office)|(?:tool-document|office-kit|skill-office)[^。；]{0,80}(?:已?(?:迁移|补齐|新增|添加|挂载|改为|切换|更新|对齐)|不再(?:挂载|引用|使用|包含)|就绪)/,
  )
  assertRuntimeAcceptance(desc, status, 'Office')
})

test('items 4.18 and 4.19 reflect migration to tool-registry-ptc', async () => {
  const document = await readFile(DOC_URL, 'utf8')

  const ptc = itemRow(document, SECTION_4, '18', /PTC 注册表|Native\/PTC/, 'section 4 item 4.18 PTC registry')
  const ptcStatus = statusOf(ptc.cells[2] ?? '')
  assert.ok(ptcStatus === '✅' || ptcStatus === '🟨', `item 4.18 status should be ✅ or 🟨, got ${ptcStatus}`)
  const ptcDesc = ptc.cells[3] ?? ''
  assert.match(ptcDesc, /tool-registry-ptc/)
  assert.match(ptcDesc, /tool-executor-ptc/)
  assert.match(ptcDesc, /移[除出]|迁移|删[除去]|替换|替代|改[为用]|不再/)
  assert.doesNotMatch(ptcDesc, /仍挂载[^。；]*tool-executor-ptc/)
  assert.doesNotMatch(ptcDesc, /需(?:改为|迁移|将|把)[^。；]*tool-registry-ptc/)
  assert.doesNotMatch(ptcDesc, /仍断言[^。；]*executor-ptc/)
  assertRuntimeAcceptance(ptcDesc, ptcStatus, 'PTC')

  const ptcDocs = itemRow(document, SECTION_4, '19', /PTC 工具说明/, 'section 4 item 4.19 PTC tool docs')
  assert.notEqual(statusOf(ptcDocs.cells[2] ?? ''), '🟥', 'item 4.19 status should not be 🟥')
  const ptcDocsDesc = ptcDocs.cells[3] ?? ''
  assert.match(ptcDocsDesc, /tool-registry-ptc/)
  assert.doesNotMatch(ptcDocsDesc, /尚未迁移|未迁移|待迁移|需先完成迁移/)
})

test('unimplemented TUI feature rows remain 🟥', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const rows = tableRows(section(document, SECTION_2))
  const expected: Array<{ label: string; number: string; matches: (row: TableRow) => boolean }> = [
    {
      label: '2.6 unified delivery/retry/tool display',
      number: '6',
      matches: (row) => /统一交付|工具行/.test(normalize(row.cells[1] ?? '')),
    },
    {
      label: '2.10 copy current session ID',
      number: '10',
      matches: (row) => /复制当前会话 ID|会话 ID|会话ID/.test(normalize(row.cells[1] ?? '')),
    },
    {
      label: '2.12 @ plugin references',
      number: '12',
      matches: (row) => /@|插件引用/.test(normalize(row.cells[1] ?? '')),
    },
  ]
  for (const entry of expected) {
    const row = findRow(
      rows,
      (candidate) => matchesNumber(candidate.cells[0] ?? '', entry.number) && entry.matches(candidate),
      `section 2 item ${entry.label}`,
    )
    assert.equal(statusOf(row.cells[2] ?? ''), '🟥', `${entry.label} should remain 🟥`)
  }
})

test('section 2 splits 6.1 into an implemented retry notice and the remaining unified display gap', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const rows = tableRows(section(document, SECTION_2))

  const retryNotice = findRow(
    rows,
    (row) => normalize(row.cells[0] ?? '') === '6.1.1',
    'section 2 item 6.1.1 llm/retry-started retry notice',
  )
  expectStatus(retryNotice, '✅', 'item 6.1.1')
  const retryTitle = normalize(retryNotice.cells[1] ?? '')
  const retryDescription = retryNotice.cells[3] ?? ''
  const retryText = `${retryTitle}\n${retryDescription}`
  assert.match(retryText, /llm\/retry-started/, 'item 6.1.1 should mention llm/retry-started')
  assert.match(retryText, /notice|提示/i, 'item 6.1.1 should describe the retry notice/prompt')
  assert.match(
    retryDescription,
    /test\/transcript-retry\.test\.ts|测试|test/i,
    'item 6.1.1 description should cite automated test evidence',
  )

  const remaining = findRow(
    rows,
    (row) => normalize(row.cells[0] ?? '') === '6.1.2',
    'section 2 item 6.1.2 remaining unified display/view gap',
  )
  expectStatus(remaining, '🟥', 'item 6.1.2')
  const remainingText = `${normalize(remaining.cells[1] ?? '')}\n${remaining.cells[3] ?? ''}`
  assert.match(remainingText, /统一交付|重试/, 'item 6.1.2 should mention unified delivery or retry rows')
  assert.match(
    remainingText,
    /工具行|查看|Inspect/i,
    'item 6.1.2 should mention tool-row display/view or Inspect entry points',
  )
  assert.match(
    remainingText,
    /未实现|不实现|未做|保持现状|缺失|仍需|剩余|未统一/,
    'item 6.1.2 should state that the remaining unified display/view work is not implemented',
  )

  const unsplit = rows.filter((row) => normalize(row.cells[0] ?? '') === '6.1')
  assert.equal(unsplit.length, 0, 'section 2 must not retain the old unsplit 6.1 row')

  const trajectory = findRow(
    rows,
    (row) => normalize(row.cells[0] ?? '') === '6.2',
    'section 2 item 6.2 trajectory from retry history',
  )
  expectStatus(trajectory, '⏸', 'item 6.2')
  assert.match(normalize(trajectory.cells[1] ?? ''), /轨迹/, 'item 6.2 title should mention trajectory/轨迹')
})

test('item 2.2 records subagent model switching and image attachments as implemented', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const row = itemRow(
    document,
    SECTION_2,
    '2',
    /图片附件|模型切换/,
    'section 2 item 2.2 subagent model switching and image attachments',
  )
  const status = statusOf(row.cells[2] ?? '')
  assert.ok(status === '✅' || status === '🟨', `item 2.2 status should be ✅ or 🟨, got ${status}`)
  const desc = row.cells[3] ?? ''
  assert.match(
    desc,
    /selectModelByUser|子智能体[^。；\n]*(?:模型|推理强度)[^。；\n]*(?:切换|选择)|(?:模型|推理强度)[^。；\n]*(?:切换|选择)[^。；\n]*子智能体/,
    'item 2.2 description should mention host selectModelByUser or subagent model selection',
  )
  assert.match(desc, /prompt/i, 'item 2.2 description should mention image routing through prompt')
  assert.match(
    desc,
    /(?:图片|图像)[^。；\n]*(?:附件|发送|输入|prompt)|(?:prompt|宿主)[^。；\n]*(?:图片|图像)|图片附件/,
    'item 2.2 description should mention image attachments',
  )
  assert.match(desc, /live|运行中|实时/i, 'item 2.2 description should mention live subagents')
  assert.match(desc, /冷|快照|continuable|可续聊/i, 'item 2.2 description should mention cold/continuable subagents')
  assert.match(desc, /只读|read-only/i, 'item 2.2 description should mention read-only rejection')
  assert.match(
    desc,
    /(?:不|不会|不写|不写入|不保存|不修改|不改|不影响|保持|未)[^。；\n]*(?:全局默认|默认模型)|(?:全局默认|默认模型)[^。；\n]*(?:不变|保持|不写|不保存|不修改|不受影响)/,
    'item 2.2 description should state the global default model is not written',
  )
  assert.match(desc, /测试|test|覆盖/i, 'item 2.2 description should cite test evidence')
  assert.doesNotMatch(
    desc,
    /需要接入模型切换并允许图片附件|未调用宿主|SubagentAttachmentUnsupportedError|Subagent follow-ups accept text only|TUI 只发送纯文本|仅支持纯文本|子智能体[^。；\n]*(?:只接受文本|只支持文本|不接受图片|不接受文件附件)|仅调用[^。；\n]*model\.select/,
    'item 2.2 description should drop the old gap wording',
  )
  if (status === '🟨') {
    assert.match(
      desc,
      /(未做|尚未|未进行|未完成|仍需|待做|待补|待验证|待验收|剩余)[^。；]*(运行|真实|模型|验收)|(运行|真实|模型|验收)[^。；]*(未|待|剩余|尚|仍需)/,
      'item 2.2: 🟨 status must state the remaining runtime acceptance',
    )
  }
})

test('item 2.1.1 records source-attributed system prompt updates in the TUI', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const row = itemRow(
    document,
    SECTION_2,
    '1',
    /^(?!.*轨迹).*系统指令更新/,
    'section 2 item 2.1.1 system instructions update',
  )
  const status = statusOf(row.cells[2] ?? '')
  assert.ok(status === '✅' || status === '🟨', `item 2.1.1 status should be ✅ or 🟨, got ${status}`)
  const desc = row.cells[3] ?? ''
  assert.match(
    desc,
    /系统指令更新|系统提示词更新|系统提示词/,
    'item 2.1.1 description should mention system prompt updates',
  )
  assert.match(desc, /来源/, 'item 2.1.1 description should mention update sources')
  assert.match(desc, /折叠/, 'item 2.1.1 description should describe collapsed presentation')
  assert.match(desc, /展开/, 'item 2.1.1 description should describe expanded presentation')
  assert.match(desc, /测试|覆盖|test/i, 'item 2.1.1 description should cite tests')
  assert.doesNotMatch(
    desc,
    /TUI 对话会忽略|需要新增折叠与渲染|未实现/,
    'item 2.1.1 description should drop the old gap wording',
  )
  if (status === '🟨') {
    assert.match(
      desc,
      /(未做|尚未|未进行|未完成|仍需|待做|待补|待验证|待验收|剩余)[^。；]*(运行|真实|模型|验收)|(运行|真实|模型|验收)[^。；]*(未|待|剩余|尚|仍需)/,
      'item 2.1.1: 🟨 status must state the remaining runtime acceptance',
    )
  }
})

test('conclusion TUI gap statement no longer lists 2.1.1', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const gapStatements = tuiGapStatements(document)
  assert.ok(gapStatements.length > 0, 'expected a conclusion statement for TUI 明确缺口')
  for (const statement of gapStatements) {
    assert.doesNotMatch(statement, /2\.1\.1/, 'TUI 明确缺口 must not list 2.1.1 as an unimplemented gap')
  }
})

test('conclusion TUI gap statement no longer lists 2.2', async () => {
  const document = await readFile(DOC_URL, 'utf8')
  const gapStatements = tuiGapStatements(document)
  assert.ok(gapStatements.length > 0, 'expected a conclusion statement for TUI 明确缺口')
  for (const statement of gapStatements) {
    assert.doesNotMatch(statement, /2\.2/, 'TUI 明确缺口 must not list 2.2 or 2.2.2 as an unimplemented gap')
  }
})

test('gap references use 2.6.1.2 for the remaining unified display gap after splitting 6.1', async () => {
  const document = await readFile(DOC_URL, 'utf8')

  const overall = baselineRow(document, 'alpha.3 升级影响整体')
  const overallDescription = overall.cells[2] ?? ''
  assert.match(
    overallDescription,
    /2\.6\.1\.2/,
    'alpha.3 升级影响整体 description should reference the split remaining gap 2.6.1.2',
  )
  assert.doesNotMatch(
    overallDescription,
    /2\.6\.1(?!\.\d)/,
    'alpha.3 升级影响整体 description must not keep the old unsplit 2.6.1 reference',
  )

  const gapStatements = tuiGapStatements(document)
  assert.ok(gapStatements.length > 0, 'expected a conclusion statement for TUI 明确缺口')
  assert.ok(
    gapStatements.some((statement) => /2\.6\.1\.2/.test(statement)),
    'at least one TUI 明确缺口 statement should reference the split remaining gap 2.6.1.2',
  )
  assert.ok(
    gapStatements.some((statement) => /2\.6\.1\.2/.test(statement) && /统一|工具行|查看|Inspect|显示/.test(statement)),
    'the 2.6.1.2 gap statement should still describe the remaining unified display/view gap',
  )
  for (const statement of gapStatements) {
    assert.doesNotMatch(statement, /2\.6\.1(?!\.\d)/, 'TUI 明确缺口 must not keep the old unsplit 2.6.1 reference')
  }
})

test('feature catalog documents system prompt updates', async () => {
  const english = await readFile(EN_TRANSCRIPT_DOC, 'utf8')
  assert.match(english, /system prompt update/i, 'English transcript catalog should mention System prompt update')
  assert.match(english, /source/i, 'English transcript catalog should mention update sources')
  assert.match(english, /collapsed|fold/i, 'English transcript catalog should mention collapsed presentation')
  assert.match(english, /expand/i, 'English transcript catalog should mention expanded presentation')

  const chinese = await readFile(ZH_TRANSCRIPT_DOC, 'utf8')
  assert.match(
    chinese,
    /系统提示词更新|系统指令更新/,
    'Chinese transcript catalog should mention system prompt updates',
  )
  assert.match(chinese, /来源/, 'Chinese transcript catalog should mention update sources')
  assert.match(chinese, /折叠/, 'Chinese transcript catalog should mention collapsed presentation')
  assert.match(chinese, /展开/, 'Chinese transcript catalog should mention expanded presentation')
})

test('feature catalog 03 EN documents the retry notice and collapsed-thinking tool-tail reservation', async () => {
  const document = await readFile(EN_TRANSCRIPT_DOC, 'utf8')
  const behavior = `${section(document, /^##\s+3\.5\b/)}\n${section(document, /^##\s+3\.6\b/)}`

  assert.match(behavior, /llm\/retry-started/, '03 EN §3.5/§3.6 should mention llm/retry-started')
  assert.match(behavior, /Retrying model request/, '03 EN §3.5/§3.6 should document the retry notice copy')
  assert.match(behavior, /notice/i, '03 EN §3.5/§3.6 should describe the retry event as a notice')

  assert.match(
    behavior,
    /(?:(?:collapsed|folded)[^.\n]{0,80}(?:thinking|reasoning)|(?:thinking|reasoning)[^.\n]{0,80}(?:collapsed|folded))/i,
    '03 EN §3.5/§3.6 should describe collapsed/folded thinking',
  )
  assert.match(behavior, /tool/i, '03 EN §3.5/§3.6 should mention the tool row')
  assert.match(
    behavior,
    /(?:(?:two|2)\s+(?:trailing\s+)?(?:blank|empty)\s+(?:rows?|lines?)|(?:two|2)\s+(?:trailing\s+)?rows?\s+of\s+(?:blank|empty)|two[-\s]row\s+placeholder|placeholder)[\s\S]{0,400}?(?:tool|thinking)|(?:tool|thinking)[\s\S]{0,400}?(?:(?:two|2)\s+(?:trailing\s+)?(?:blank|empty)\s+(?:rows?|lines?)|(?:two|2)\s+(?:trailing\s+)?rows?\s+of\s+(?:blank|empty)|two[-\s]row\s+placeholder|placeholder)/i,
    '03 EN §3.5/§3.6 should describe two trailing blank rows or a placeholder after an active tool row',
  )

  const noReservationPrefix =
    '(?:\\bdoes\\s+not\\b|\\bdo\\s+not\\b|\\bis\\s+not\\b|\\bare\\s+not\\b|doesn[\\x27\\u2019]?t|don[\\x27\\u2019]?t|isn[\\x27\\u2019]?t|aren[\\x27\\u2019]?t|\\bnot\\b|\\bnever\\b|\\bwithout\\b|\\bno\\b)'
  const reservationTerm =
    '(?:reserv[a-z]*|placehold[a-z]*|blank\\s+rows?|empty\\s+rows?|trailing\\s+(?:blank|empty)\\s+(?:rows?|lines?))'
  const noReservationClause = `(?:${noReservationPrefix}[^.\\n]{0,100}?${reservationTerm}|${reservationTerm}[^.\\n]{0,100}?${noReservationPrefix})`
  const enNoReservation = (subject: string): RegExp =>
    new RegExp(
      `(?:${subject})[\\s\\S]{0,240}?${noReservationClause}|${noReservationClause}[\\s\\S]{0,240}?(?:${subject})`,
      'i',
    )

  assert.match(
    behavior,
    enNoReservation('\\bexpand(?:ed|ing)?\\b'),
    '03 EN §3.5/§3.6 should state expanded thinking does not reserve trailing blank rows',
  )
  assert.match(
    behavior,
    enNoReservation('\\b(?:settled|settles?|ended|finished|completed|ends?)\\b'),
    '03 EN §3.5/§3.6 should state settled turns do not reserve trailing blank rows',
  )
})

test('feature catalog 03 ZH documents the retry notice and collapsed-thinking tool-tail reservation', async () => {
  const document = await readFile(ZH_TRANSCRIPT_DOC, 'utf8')
  const behavior = `${section(document, /^##\s+3\.5\b/)}\n${section(document, /^##\s+3\.6\b/)}`

  assert.match(behavior, /llm\/retry-started/, '03 ZH §3.5/§3.6 应提及 llm/retry-started')
  assert.match(behavior, /Retrying model request/, '03 ZH §3.5/§3.6 应记录重试提示文案')
  assert.match(behavior, /notice|提示|通知/, '03 ZH §3.5/§3.6 应说明重试提示的 notice/提示形式')

  assert.match(behavior, /折叠[^。\n]{0,40}思考|思考[^。\n]{0,40}折叠/, '03 ZH §3.5/§3.6 应描述折叠思考')
  assert.match(behavior, /工具行|工具卡/, '03 ZH §3.5/§3.6 应提及工具行/工具卡')
  assert.match(
    behavior,
    /(?:(?:两行|两(?:个|条))[^。\n]{0,30}(?:空行|空白|占位|空字符串)|(?:空行|空白|占位|空字符串)[^。\n]{0,30}(?:两行|两(?:个|条)))/,
    '03 ZH §3.5/§3.6 应描述两行空行或占位行为',
  )

  const zhNoReservationClause =
    '(?:(?:不|不会|不再|未|没有|无)[^。\\n]{0,40}?(?:预留|保留|占位|追加|空行|空白|生效|适用)|(?:预留|保留|占位|追加|空行|空白)[^。\\n]{0,40}?(?:不|不会|不再|未|没有|无|除外))'
  const zhNoReservation = (subject: string): RegExp =>
    new RegExp(
      `(?:${subject})[^。\\n]{0,80}?${zhNoReservationClause}|${zhNoReservationClause}[^。\\n]{0,80}?(?:${subject})`,
    )

  assert.match(behavior, zhNoReservation('展开(?:思考)?|思考展开'), '03 ZH §3.5/§3.6 应说明展开思考时不预留空行')
  assert.match(
    behavior,
    zhNoReservation('已结束|结束(?:后|的轮|轮)|落定|完成'),
    '03 ZH §3.5/§3.6 应说明已结束轮不预留空行',
  )
})

test('feature catalog 08 EN documents subagent model switching and image continuation', async () => {
  const document = await readFile(EN_BACKGROUND_DOC, 'utf8')
  const subagents = section(document, /^##\s+8\.4\b/)

  assert.match(subagents, /model/i, '08 EN §8.4 should mention model selection')
  assert.match(subagents, /effort/i, '08 EN §8.4 should mention reasoning effort selection')
  assert.match(
    subagents,
    /selectModelByUser|subagent[^.\n]*(?:model|effort)[^.\n]*(?:switch|select|change)|(?:model|effort)[^.\n]*(?:switch|select|change)[^.\n]*subagent/i,
    '08 EN §8.4 should route subagent model/effort changes through host selectModelByUser or subagent model selection',
  )
  assert.match(
    subagents,
    /(?:model|effort)[^.\n]*(?:only|scoped|confined|limited|restricted|apply|applies|affect|affects)[^.\n]*(?:child|subagent)|(?:only|scoped|confined|limited|restricted)[^.\n]*(?:child|subagent)[^.\n]*(?:model|effort)|(?:child|subagent)[^.\n]*(?:model|effort)[^.\n]*(?:only|scoped|confined|limited|restricted)/i,
    '08 EN §8.4 should state subagent model/effort changes apply only to the child session',
  )
  assert.match(
    subagents,
    /(?:does not|do not|doesn't|don't|never|not|without)[^.\n]*(?:write|save|change|update|modify|affect|set)[^.\n]*(?:global default|default model)|(?:global default|default model)[^.\n]*(?:is not|isn't|not|never|unchanged|remains|stays|left untouched|untouched|unaffected)/i,
    '08 EN §8.4 should state subagent model/effort changes do not write the global default model',
  )
  assert.match(
    subagents,
    /images?[^.\n]*(?:via|through|using|prompt|host[^.\n]*prompt|subagents\.prompt)|(?:via|through|using|prompt|subagents\.prompt)[^.\n]*images?/i,
    '08 EN §8.4 should state images are delivered through the host prompt route',
  )
  assert.match(
    subagents,
    /admi(?:t|ss)|host[^.\n]*(?:validat|check|accept|reject)[^.\n]*(?:image|attachment|content)/i,
    '08 EN §8.4 should mention host admission for subagent image attachments',
  )
  assert.match(
    subagents,
    /capabilit|model[^.\n]*(?:support|accept|reject)[^.\n]*image|image[^.\n]*(?:support|capabilit)/i,
    '08 EN §8.4 should mention the model image capability check',
  )
  assert.match(
    subagents,
    /live[^.\n]*(?:model|effort|image|switch|select|prompt)|(?:model|effort|image|switch|select|prompt)[^.\n]*live/i,
    '08 EN §8.4 should state live continuable subagents support model/effort switching and images',
  )
  assert.match(
    subagents,
    /cold[^.\n]*(?:snapshot|continuable)?[^.\n]*(?:persist|model|selection|switch|change)/i,
    '08 EN §8.4 should describe cold continuable snapshot model selection',
  )
  assert.match(
    subagents,
    /persist(?:ed)?[^.\n]*(?:model|selection)|model\/selection/i,
    '08 EN §8.4 should mention the persisted model selection read by cold snapshots',
  )
  assert.match(
    subagents,
    /cold[^.\n]*(?:switch|change|select)[^.\n]*(?:model|effort)|(?:switch|change|select)[^.\n]*cold/i,
    '08 EN §8.4 should state cold continuable snapshots can switch model/effort',
  )
  assert.match(
    subagents,
    /read[- ]only[^.\n]*(?:reject|refuse|block|deny|disallow|cannot|can't|not allow)[^.\n]*(?:input|text|image|attachment|message|follow[- ]up)/i,
    '08 EN §8.4 should state read-only subagents reject input',
  )
  assert.match(
    subagents,
    /read[- ]only[^.\n]*(?:reject|refuse|block|deny|disallow|cannot|can't|not allow)[^.\n]*(?:model|effort|switch)|(?:model|effort|switch)[^.\n]*(?:reject|refuse|block|deny|disallow)[^.\n]*read[- ]only|read[- ]only[^.\n]*cannot[^.\n]*(?:switch|change)[^.\n]*(?:model|effort)/i,
    '08 EN §8.4 should state read-only subagents reject model switching',
  )
  assert.doesNotMatch(
    subagents,
    /does not accept image\/file attachments|continuation[^.\n]*(?:does not|doesn't|not|never)[^.\n]*(?:accept|support)[^.\n]*(?:image|file|attachment)|accepts? text only|only accepts? text|text[- ]only/i,
    '08 EN §8.4 must not claim continuable subagents reject image/file attachments or accept text only',
  )
})

test('feature catalog 08 ZH documents subagent model switching and image continuation', async () => {
  const document = await readFile(ZH_BACKGROUND_DOC, 'utf8')
  const subagents = section(document, /^##\s+8\.4\b/)

  assert.match(subagents, /子智能体|子代理/, '08 ZH §8.4 should mention subagents')
  assert.match(subagents, /模型/, '08 ZH §8.4 should mention model selection')
  assert.match(subagents, /推理强度|强度|effort/i, '08 ZH §8.4 should mention reasoning effort selection')
  assert.match(
    subagents,
    /selectModelByUser|模型[^。\n]*(?:切换|选择)|推理强度[^。\n]*(?:切换|选择)/,
    '08 ZH §8.4 should route subagent model/effort changes through host selectModelByUser or model selection',
  )
  assert.match(subagents, /图片/, '08 ZH §8.4 should mention image attachments')
  assert.match(subagents, /prompt/, '08 ZH §8.4 should mention the host prompt route')
  assert.match(subagents, /全局默认/, '08 ZH §8.4 should mention the global default model')
  assert.match(
    subagents,
    /(?:不|不会|不写|不写入|不保存|不修改|不改|不影响)[^。\n]*全局默认|全局默认[^。\n]*(?:不变|保持不变|不写|不保存|不修改|不受影响|不会被修改)/,
    '08 ZH §8.4 should state subagent model/effort changes do not write the global default model',
  )
  assert.match(subagents, /只读/, '08 ZH §8.4 should mention read-only subagents')
  assert.match(
    subagents,
    /(?:只读[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*只读)[^。\n]*(?:拒绝|拦截|不接受|不允许|不能)[^。\n]*(?:输入|文本|消息|图片|附件)|(?:只读[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*只读)[^。\n]*图片[^。\n]*(?:拒绝|拦截|不接受|不允许|不能)/,
    '08 ZH §8.4 should state read-only subagents reject input and images',
  )
  assert.match(
    subagents,
    /(?:只读[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*只读)[^。\n]*(?:拒绝|拦截|不允许|不能|无法)[^。\n]*(?:模型|推理强度|切换)|(?:只读[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*只读)[^。\n]*(?:模型|推理强度)[^。\n]*(?:拒绝|拦截|不允许|不能|无法|不支持)/,
    '08 ZH §8.4 should state read-only subagents reject model switching',
  )
  assert.match(
    subagents,
    /冷快照|冷子智能体|冷子代理|冷历史快照/,
    '08 ZH §8.4 should mention cold continuable snapshots/subagents',
  )
  assert.match(
    subagents,
    /selectModelByUser|prompt/,
    '08 ZH §8.4 should mention selectModelByUser or the host prompt route',
  )
  assert.doesNotMatch(
    subagents,
    /续聊不接受|不接受图片\/文件附件|(?:仅|只)(?:支持|接受|发送)文本|text[- ]only/i,
    '08 ZH §8.4 must not keep the old claim that subagent continuation rejects image/file attachments',
  )
})

test('feature catalog 04 EN documents image sending in entered continuable subagents', async () => {
  const document = await readFile(EN_ATTACHMENTS_DOC, 'utf8')
  const attachments = section(document, /^##\s+4\.4\b/)

  assert.match(attachments, /subagent/i, '04 EN §4.4 should mention subagent conversations')
  assert.match(attachments, /continuable/i, '04 EN §4.4 should mention continuable subagents')
  assert.match(
    attachments,
    /(?:subagent|continuable)[^.\n]*(?:follow|same|reuse|share|main[- ]session|like the main)|(?:follow|same|reuse|share|main[- ]session|like the main)[^.\n]*(?:subagent|continuable)/i,
    '04 EN §4.4 should state subagent image sending follows main-session rules',
  )
  assert.match(
    attachments,
    /(?:text)[^.\n]*(?:first|before)[^.\n]*images?|attachment order|order[^.\n]*attachment/i,
    '04 EN §4.4 should describe text-first ordering and attachment order',
  )
  assert.match(
    attachments,
    /error notice|error message|does not support image|rejected|unsupported/i,
    '04 EN §4.4 should describe error notices for unsupported or rejected images',
  )
  assert.match(
    attachments,
    /draft[^.\n]*(?:retain|retention|keep|preserve|intact|unchanged)|(?:retain|retention|keep|preserve|intact|unchanged)[^.\n]*draft/i,
    '04 EN §4.4 should describe retaining the draft on failure',
  )
  assert.match(
    attachments,
    /images?[^.\n]*(?:retain|retention|keep|preserve|intact|unchanged)|(?:retain|retention|keep|preserve|intact|unchanged)[^.\n]*images?/i,
    '04 EN §4.4 should describe retaining images on failure',
  )
  assert.match(
    attachments,
    /subagents\.prompt|host[^.\n]*(?:admi|prompt|validat)|admi(?:t|ss)[^.\n]*host/i,
    '04 EN §4.4 should state subagent image sending relies on host admission or subagents.prompt',
  )
  assert.match(
    attachments,
    /read[- ]only[^.\n]*(?:subagent|subagents)[^.\n]*(?:reject|refuse|block|deny|not accept|does not accept|doesn't accept)[^.\n]*images?|read[- ]only[^.\n]*(?:subagent|subagents)[^.\n]*images?[^.\n]*(?:reject|refuse|block|deny|not accepted|unsupported)|images?[^.\n]*(?:reject|refuse|block|deny|not accepted|unsupported)[^.\n]*read[- ]only/i,
    '04 EN §4.4 should state read-only subagents still reject images',
  )
  assert.doesNotMatch(
    attachments,
    /does not accept image\/file attachments|subagent continuation[^.\n]*(?:does not|doesn't|never)[^.\n]*(?:accept|support)[^.\n]*(?:image|file|attachment)|continuable[^.\n]*(?:does not|doesn't|never)[^.\n]*(?:accept|support)[^.\n]*(?:image|file|attachment)|(?:accepts?|supports?) text only|only accepts? text|text[- ]only/i,
    '04 EN §4.4 should drop old text-only subagent attachment wording',
  )
})

test('feature catalog 04 ZH documents image sending in entered continuable subagents', async () => {
  const document = await readFile(ZH_ATTACHMENTS_DOC, 'utf8')
  const attachments = section(document, /^##\s+4\.4\b/)

  assert.match(attachments, /子智能体|子代理/, '04 ZH §4.4 should mention subagent conversations')
  assert.match(attachments, /continuable|可续聊/, '04 ZH §4.4 should mention continuable subagents')
  assert.match(
    attachments,
    /(?:沿用|遵循|按照|参照)[^。\n]*(?:主会话|主对话)|与主会话(?:一致|相同)|主会话[^。\n]*(?:规则|顺序|一致|相同)/,
    '04 ZH §4.4 should state subagent image sending follows main-session rules',
  )
  assert.match(attachments, /文本在前|顺序/, '04 ZH §4.4 should describe text-first ordering and attachment order')
  assert.match(attachments, /错误|提示|notice/i, '04 ZH §4.4 should describe error notices')
  assert.match(
    attachments,
    /草稿[^。\n]*(?:保留|保持|恢复|不丢)|(?:保留|保持|恢复|不丢)[^。\n]*草稿/,
    '04 ZH §4.4 should describe retaining the draft on failure',
  )
  assert.match(
    attachments,
    /图片[^。\n]*(?:保留|保持|恢复)|(?:保留|保持)[^。\n]*图片/,
    '04 ZH §4.4 should describe retaining images on failure',
  )
  assert.match(
    attachments,
    /(?:宿主|subagents\.prompt)[^。\n]*(?:准入|校验|发送|prompt)|(?:准入|校验)[^。\n]*(?:宿主|subagents\.prompt)/,
    '04 ZH §4.4 should state subagent image sending relies on host admission or subagents.prompt',
  )
  assert.match(
    attachments,
    /(?:只读[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*只读)[^。\n]*(?:拒绝|拦截|不接受|不允许)[^。\n]*图片|(?:只读[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*只读)[^。\n]*图片[^。\n]*(?:拒绝|拦截|不接受|不允许)|图片[^。\n]*(?:拒绝|拦截|不接受|不允许)[^。\n]*只读/,
    '04 ZH §4.4 should state read-only subagents still reject images',
  )
  assert.doesNotMatch(
    attachments,
    /子智能体续聊不接受|续聊不接受|continuable[^。\n]*(?:只接受文本|仅接受文本|只支持文本|不接受图片|不接受文件附件)|(?:只接受文本|仅支持文本)[^。\n]*子智能体/,
    '04 ZH §4.4 should drop old text-only subagent attachment wording',
  )
})

test('feature catalog 09 EN documents subagent model and effort changes without writing the global default', async () => {
  const document = await readFile(EN_MODELS_DOC, 'utf8')
  const models = `${section(document, /^##\s+9\.1\b/)}\n${section(document, /^##\s+9\.2\b/)}`

  assert.match(models, /\/model/, '09 EN §9.1–§9.2 should mention /model')
  assert.match(models, /Choose model/i, '09 EN §9.1–§9.2 should mention the Choose model entry')
  assert.match(models, /\/effort/, '09 EN §9.1–§9.2 should mention /effort')
  assert.match(models, /subagent/i, '09 EN §9.1–§9.2 should mention subagent conversations')
  assert.match(
    models,
    /(?:model|effort|switch|change|selection)[^.\n]*(?:only|exclusively|scoped|confined|limited|restricted)[^.\n]*(?:child|subagent)|(?:only|exclusively|scoped|confined|limited|restricted)[^.\n]*(?:child|subagent)[^.\n]*(?:model|effort|session)|(?:child|subagent)[^.\n]*(?:only|exclusively|scoped|confined|limited|restricted)/i,
    '09 EN §9.1–§9.2 should state subagent model/effort changes apply only to the child session',
  )
  assert.match(
    models,
    /(?:does not|do not|doesn't|don't|never|not|without|no longer)[^.\n]*(?:write|save|change|update|modify|affect|set)[^.\n]*(?:global default|default model)|(?:global default|default model)[^.\n]*(?:is not|isn't|not|never|unchanged|remains|stays|left untouched|untouched|unaffected)/i,
    '09 EN §9.1–§9.2 should state subagent model/effort changes do not write the DSH global default model',
  )
  assert.match(
    models,
    /(?:subagent|child)[\s\S]{0,240}?(?:global default|default model)|(?:global default|default model)[\s\S]{0,240}?(?:subagent|child)/i,
    '09 EN §9.1–§9.2 should tie subagent conversations to not writing the global default model',
  )
  assert.match(
    models,
    /(?:status bar|picker|model picker|\[current\]|marker)[^.\n]*(?:reflect|show|display|indicate|mark|update|updates|sync|present)[^.\n]*(?:child|subagent)|(?:child|subagent)[^.\n]*(?:status bar|picker|\[current\]|marker)/i,
    '09 EN §9.1–§9.2 should state the status bar and picker current marker reflect the child selection',
  )
  assert.match(
    models,
    /(?:fail|failed|failure|error|reject|rejected)[^.\n]*(?:keep|keeps|retain|retains|preserve|preserves|unchanged|original|remaining?)/i,
    '09 EN §9.1–§9.2 should state a failed subagent selection keeps the original model/effort',
  )
  assert.match(
    models,
    /(?:main[- ]session|normal session|root session)[^.\n]*(?:still|also|continues? to|keep|remain)?[^.\n]*(?:writes?|write|saves?|save|updates?|update)[^.\n]*(?:global default|default model)|(?:writes?|write|saves?|save)[^.\n]*(?:global default|default model)[^.\n]*(?:for future new sessions|main[- ]session)|(?:main[- ]session|normal session)[^.\n]*unchanged/i,
    '09 EN §9.1–§9.2 should keep the main-session global-default behavior documented',
  )
})

test('feature catalog 09 ZH documents subagent model and effort changes without writing the global default', async () => {
  const document = await readFile(ZH_MODELS_DOC, 'utf8')
  const models = `${section(document, /^##\s+9\.1\b/)}\n${section(document, /^##\s+9\.2\b/)}`

  assert.match(models, /\/model/, '09 ZH §9.1–§9.2 should mention /model')
  assert.match(models, /选择模型|Choose model/i, '09 ZH §9.1–§9.2 should mention the Choose model entry')
  assert.match(models, /\/effort/, '09 ZH §9.1–§9.2 should mention /effort')
  assert.match(models, /子智能体|子代理/, '09 ZH §9.1–§9.2 should mention subagent conversations')
  assert.match(
    models,
    /(?:只|仅)[^。\n]*(?:作用|影响|适用|针对|改变|写入|对)[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*(?:只|仅)[^。\n]*(?:作用|影响|适用|生效|改变)/,
    '09 ZH §9.1–§9.2 should state subagent model/effort changes apply only to the child session',
  )
  assert.match(
    models,
    /(?:子智能体|子代理)[^。\n]*(?:不|不会|不写入|不保存|不修改|不改|未)[^。\n]*全局默认|(?:子智能体|子代理)[^。\n]*全局默认[^。\n]*(?:不|不会|不写入|不保存|不修改|不改|不变|保持|不受)|(?:不|不会|不写入|不保存|不修改|不改)[^。\n]*全局默认[^。\n]*(?:子智能体|子代理)|全局默认[^。\n]*(?:不会|不|未)[^。\n]*(?:修改|改变|写入|保存|影响)[^。\n]*(?:子智能体|子代理)/,
    '09 ZH §9.1–§9.2 should state subagent model/effort changes do not write the DSH global default model',
  )
  assert.match(
    models,
    /(?:不|不会|不写入|不保存|不修改|不改|不影响)[^。\n]*全局默认|全局默认[^。\n]*(?:不变|保持不变|不写|不保存|不修改|不受影响|不会|不会被修改)/,
    '09 ZH §9.1–§9.2 should state the global default model is not written',
  )
  assert.match(
    models,
    /(?:状态栏|模型选择器|选择器|\[current\]|当前标记)[^。\n]*(?:反映|显示|标记|标出|展示|呈现|同步|更新)[^。\n]*(?:子智能体|子代理)|(?:子智能体|子代理)[^。\n]*(?:状态栏|模型选择器|\[current\]|当前标记)/,
    '09 ZH §9.1–§9.2 should state the status bar and current marker reflect the child selection',
  )
  assert.match(
    models,
    /(?:失败|出错|错误|拒绝)[^。\n]*(?:保留|保持|维持|不变|原模型|原选择|原强度)/,
    '09 ZH §9.1–§9.2 should state a failed subagent selection keeps the original model/effort',
  )
  assert.match(
    models,
    /(?:主会话|普通会话|主对话)[^。\n]*(?:仍|继续|保持|写入|保存)[^。\n]*(?:全局默认|默认模型)|(?:写入|保存)[^。\n]*全局默认[^。\n]*(?:供以后的新会话|主会话)|(?:主会话|普通会话)[^。\n]*不变/,
    '09 ZH §9.1–§9.2 should keep the main-session global-default behavior documented',
  )
})

test('experimental entries remain ⏸️', async () => {
  const document = await readFile(DOC_URL, 'utf8')

  const overview = tableRows(section(document, /^###\s+实验性功能一览/))
  assert.ok(overview.length > 0, 'expected rows in the experimental overview table')
  for (const row of overview) {
    assert.equal(statusOf(row.cells[3] ?? ''), '⏸', `experimental overview row should remain ⏸️: ${row.line}`)
  }

  let experimentalRows = 0
  for (const pattern of [/^##\s+1\./, SECTION_2, /^##\s+3\./, SECTION_4]) {
    for (const row of tableRows(section(document, pattern))) {
      if (!normalize(row.cells[1] ?? '').includes('🧪')) continue
      experimentalRows++
      assert.equal(statusOf(row.cells[2] ?? ''), '⏸', `experimental section row should remain ⏸️: ${row.line}`)
    }
  }
  assert.ok(experimentalRows > 0, 'expected experimental rows in sections 1-4')
})
