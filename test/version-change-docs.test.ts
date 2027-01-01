import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const DOC_URL = new URL('../docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md', import.meta.url)
const EN_TRANSCRIPT_DOC = new URL('../docs/feature-catalog/03-transcript.md', import.meta.url)
const ZH_TRANSCRIPT_DOC = new URL('../docs/feature-catalog/zh-CN/03-transcript.md', import.meta.url)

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
      label: '2.2 image/model subagent input',
      number: '2',
      matches: (row) => /图片附件|模型切换/.test(normalize(row.cells[1] ?? '')),
    },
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
  const intro = section(document, /^##\s+结论与判定口径/)
  const lines = intro.split('\n')
  const gapStatements: string[] = []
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
    gapStatements.push(lines.slice(i, end).join('\n'))
  }
  assert.ok(gapStatements.length > 0, 'expected a conclusion statement for TUI 明确缺口')
  for (const statement of gapStatements) {
    assert.doesNotMatch(statement, /2\.1\.1/, 'TUI 明确缺口 must not list 2.1.1 as an unimplemented gap')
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
