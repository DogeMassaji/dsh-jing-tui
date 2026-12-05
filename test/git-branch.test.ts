import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parseGitHead, readGitBranch } from '../src/dsh/git-branch.js'

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'jing-git-'))
}

test('parseGitHead reads branches, tags and detached heads', () => {
  assert.equal(parseGitHead('ref: refs/heads/main\n'), 'main')
  assert.equal(parseGitHead('ref: refs/heads/feature/login\n'), 'feature/login')
  assert.equal(parseGitHead('ref: refs/tags/v1.2.0\n'), 'v1.2.0')
  assert.equal(
    parseGitHead('0F1E2D3C4B5A69788796A5B4C3D2E1F00F1E2D3C\n'),
    '0f1e2d3',
  )
  assert.equal(
    parseGitHead('0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0\n'),
    '0f1e2d3',
    'SHA-256 repositories use 64 hex digits',
  )
  assert.equal(parseGitHead(''), undefined)
  assert.equal(parseGitHead('ref: \n'), undefined)
  assert.equal(parseGitHead('not a head'), undefined)
})

test('readGitBranch walks up from a nested workspace directory', () => {
  const root = scratch()
  try {
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    mkdirSync(join(root, 'repo', 'packages', 'app'), { recursive: true })
    writeFileSync(join(root, 'repo', '.git', 'HEAD'), 'ref: refs/heads/main\n')
    assert.equal(readGitBranch(join(root, 'repo', 'packages', 'app')), 'main')
    assert.equal(readGitBranch(join(root, 'repo')), 'main')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readGitBranch follows a gitdir file used by linked worktrees', () => {
  const root = scratch()
  try {
    const gitDir = join(root, 'git', 'modules', 'lib')
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/worktree-topic\n')
    const workTree = join(root, 'worktree')
    mkdirSync(workTree, { recursive: true })
    // Submodules store a relative pointer; linked worktrees usually store an
    // absolute one. Both forms must resolve against the work tree.
    writeFileSync(join(workTree, '.git'), `gitdir: ${gitDir}\n`)
    assert.equal(readGitBranch(workTree), 'worktree-topic')

    const relativeTree = join(root, 'relative')
    mkdirSync(relativeTree, { recursive: true })
    writeFileSync(join(relativeTree, '.git'), 'gitdir: ../git/modules/lib\n')
    assert.equal(readGitBranch(relativeTree), 'worktree-topic')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readGitBranch degrades to undefined outside a repository or with a broken HEAD', () => {
  const root = scratch()
  try {
    mkdirSync(join(root, 'plain'))
    assert.equal(readGitBranch(join(root, 'plain')), undefined)

    mkdirSync(join(root, 'broken', '.git'), { recursive: true })
    writeFileSync(join(root, 'broken', '.git', 'HEAD'), 'garbage\n')
    assert.equal(readGitBranch(join(root, 'broken')), undefined)

    const missing = join(root, 'gone')
    assert.equal(readGitBranch(missing), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
