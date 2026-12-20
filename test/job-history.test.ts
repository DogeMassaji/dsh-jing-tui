import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BACKGROUND_JOB_TEXT_VERSION,
  confirmsBackgroundJob,
  DEFAULT_MAX_PENDING_JOB_ENTRIES,
  isLiveJobStatus,
  JobHistory,
  type JobHistoryRow,
  mergeJobRows,
} from '../src/adapters/dsh/jobs.js'
import { event, toolResult } from './fixtures/events.js'

function registered(
  jobId: string,
  owner = 's1',
  options: { label?: string; startedAt?: number; seq?: number; callId?: string } = {},
) {
  return event(
    'job/registered',
    {
      jobId,
      owner,
      kind: 'bash',
      label: options.label ?? `run ${jobId}`,
      startedAt: options.startedAt ?? 1_000,
      ...(options.callId === undefined ? {} : { toolCall: { callId: options.callId, rootCallId: options.callId } }),
    },
    options.seq === undefined ? {} : { seq: options.seq },
  )
}

function settled(
  jobId: string,
  owner = 's1',
  options: {
    status?: 'completed' | 'killed' | 'failed'
    label?: string
    startedAt?: number
    finishedAt?: number
    detail?: string
    seq?: number
    callId?: string
  } = {},
) {
  return event(
    'job/settled',
    {
      jobId,
      owner,
      kind: 'bash',
      label: options.label ?? `run ${jobId}`,
      startedAt: options.startedAt ?? 1_000,
      finishedAt: options.finishedAt ?? 2_000,
      status: options.status ?? 'completed',
      cause: 'producer',
      producerReported: true,
      ...(options.detail === undefined ? {} : { detail: options.detail }),
      ...(options.callId === undefined ? {} : { toolCall: { callId: options.callId, rootCallId: options.callId } }),
    },
    options.seq === undefined ? {} : { seq: options.seq },
  )
}

function history(events: Parameters<JobHistory['apply']>[0], sessionId = 's1'): JobHistory {
  const fold = new JobHistory(sessionId)
  fold.apply(events)
  return fold
}

test('folds registration and settlement into one row per job id', () => {
  const fold = history([
    registered('bash-1', 's1', { label: 'npm test', startedAt: 100 }),
    registered('bash-2', 's1', { label: 'build', startedAt: 200 }),
    settled('bash-2', 's1', {
      status: 'failed',
      label: 'build',
      startedAt: 200,
      finishedAt: 900,
      detail: 'exit code: 1',
    }),
  ])
  assert.deepEqual(fold.rows, [
    { id: 'bash-1', owner: 's1', label: 'npm test', status: 'running', startedAt: 100 },
    {
      id: 'bash-2',
      owner: 's1',
      label: 'build',
      status: 'failed',
      startedAt: 200,
      finishedAt: 900,
      detail: 'exit code: 1',
    },
  ])
})

test('a settlement without a retained registration still materializes a row', () => {
  const fold = history([settled('bash-9', 's1', { status: 'killed', detail: 'cancelled by the user' })])
  assert.deepEqual(fold.rows, [
    {
      id: 'bash-9',
      owner: 's1',
      label: 'run bash-9',
      status: 'killed',
      startedAt: 1_000,
      finishedAt: 2_000,
      detail: 'cancelled by the user',
    },
  ])
})

test('only the current session owner is retained', () => {
  const fold = history(
    [
      registered('parent-job', 'parent'),
      settled('parent-job', 'parent'),
      registered('child-job', 'child'),
      settled('child-job', 'child'),
    ],
    'child',
  )
  assert.deepEqual(fold.rows, [
    {
      id: 'child-job',
      owner: 'child',
      label: 'run child-job',
      status: 'completed',
      startedAt: 1_000,
      finishedAt: 2_000,
    },
  ])
})

test('malformed payloads are ignored instead of throwing', () => {
  const fold = history([
    event('job/registered', null),
    event('job/registered', { jobId: '', owner: 's1', label: 'x', startedAt: 1 }),
    event('job/registered', { jobId: 'no-owner', label: 'x', startedAt: 1 }),
    event('job/registered', { jobId: 'no-label', owner: 's1', startedAt: 1 }),
    event('job/registered', { jobId: 'no-time', owner: 's1', label: 'x' }),
    event('job/registered', { jobId: 'nan', owner: 's1', label: 'x', startedAt: Number.NaN }),
    event('job/settled', {
      jobId: 'bad-status',
      owner: 's1',
      label: 'x',
      startedAt: 1,
      finishedAt: 2,
      status: 'bogus',
    }),
    event('job/settled', { jobId: 'no-finish', owner: 's1', label: 'x', startedAt: 1, status: 'completed' }),
    event('job/registered', { jobId: 'ok', owner: 's1', label: 'x', startedAt: 1 }),
    event('user/message', { text: 'unrelated' }),
  ])
  assert.deepEqual(fold.rows, [{ id: 'ok', owner: 's1', label: 'x', status: 'running', startedAt: 1 }])
})

test('the last event for a job id wins', () => {
  const fold = history([
    registered('bash-1', 's1', { label: 'first', startedAt: 100 }),
    settled('bash-1', 's1', { status: 'completed', label: 'first', finishedAt: 200 }),
    registered('bash-1', 's1', { label: 'second', startedAt: 300 }),
  ])
  assert.deepEqual(fold.rows, [{ id: 'bash-1', owner: 's1', label: 'second', status: 'running', startedAt: 300 }])
})

test('live rows win over history for the same id', () => {
  const live = [
    {
      id: 'bash-1',
      label: 'live label',
      status: 'stopping',
      progress: '9/10',
      detail: 'stop requested',
      startedAt: 50,
      owner: 's1',
    },
  ]
  const durable: JobHistoryRow[] = [
    {
      id: 'bash-1',
      owner: 's1',
      label: 'history label',
      status: 'running',
      startedAt: 100,
      detail: 'old detail',
    },
  ]
  assert.deepEqual(mergeJobRows(live, durable, true), [
    {
      id: 'bash-1',
      label: 'live label',
      status: 'stopping',
      progress: '9/10',
      detail: 'stop requested',
      startedAt: 50,
    },
  ])
})

test('history fills rows the registry dropped and marks orphaned running as interrupted', () => {
  const live = [{ id: 'live-1', label: 'current', status: 'running', startedAt: 200 }]
  const durable: JobHistoryRow[] = [
    { id: 'done-1', owner: 's1', label: 'finished', status: 'completed', startedAt: 100, finishedAt: 150 },
    { id: 'orphan-1', owner: 's1', label: 'crashed', status: 'running', startedAt: 50 },
  ]
  assert.deepEqual(mergeJobRows(live, durable, true), [
    { id: 'live-1', label: 'current', status: 'running', startedAt: 200 },
    { id: 'done-1', label: 'finished', status: 'completed', startedAt: 100, finishedAt: 150 },
    { id: 'orphan-1', label: 'crashed', status: 'interrupted', startedAt: 50 },
  ])
})

test('before hydration a history-only running row is not marked interrupted', () => {
  const durable: JobHistoryRow[] = [
    { id: 'running-1', owner: 's1', label: 'still going', status: 'running', startedAt: 1 },
  ]
  assert.deepEqual(mergeJobRows([], durable, false), [
    { id: 'running-1', label: 'still going', status: 'running', startedAt: 1 },
  ])
})

test('orders live rows by start ascending, then settled rows by finish descending', () => {
  const live = [
    { id: 'live-late', label: 'late', status: 'running', startedAt: 300 },
    { id: 'live-early', label: 'early', status: 'stopping', startedAt: 100 },
    { id: 'live-mid', label: 'mid', status: 'running', startedAt: 200 },
  ]
  const durable: JobHistoryRow[] = [
    { id: 'h-old', owner: 's1', label: 'old', status: 'completed', startedAt: 10, finishedAt: 20 },
    { id: 'h-new', owner: 's1', label: 'new', status: 'failed', startedAt: 30, finishedAt: 90 },
    { id: 'h-nofinish', owner: 's1', label: 'no finish', status: 'killed', startedAt: 60 },
    { id: 'h-middle', owner: 's1', label: 'middle', status: 'completed', startedAt: 40, finishedAt: 70 },
  ]
  assert.deepEqual(
    mergeJobRows(live, durable, true).map((row) => row.id),
    ['live-early', 'live-mid', 'live-late', 'h-new', 'h-middle', 'h-nofinish', 'h-old'],
  )
})

test('equal sort keys keep the input order', () => {
  const live = [
    { id: 'a', label: 'a', status: 'running', startedAt: 100 },
    { id: 'b', label: 'b', status: 'running', startedAt: 100 },
  ]
  const durable: JobHistoryRow[] = [
    { id: 'c', owner: 's1', label: 'c', status: 'completed', startedAt: 1, finishedAt: 5 },
    { id: 'd', owner: 's1', label: 'd', status: 'completed', startedAt: 2, finishedAt: 5 },
  ]
  assert.deepEqual(
    mergeJobRows(live, durable, true).map((row) => row.id),
    ['a', 'b', 'c', 'd'],
  )
})

test('keeps every row without a count cap', () => {
  const durable: JobHistoryRow[] = []
  for (let index = 0; index < 1000; index += 1) {
    durable.push({
      id: `job-${index}`,
      owner: 's1',
      label: `label ${index}`,
      status: 'completed',
      startedAt: index,
      finishedAt: index + 1,
    })
  }
  const merged = mergeJobRows([], durable, true)
  assert.equal(merged.length, 1000)
  assert.equal(merged[0]?.id, 'job-999')
  assert.equal(merged.at(-1)?.id, 'job-0')
})

test('bash jobs with a tool call stay hidden until a background result names them', () => {
  const fold = new JobHistory('s1')
  fold.apply([registered('bash-1', 's1', { callId: 'call-1' })])
  assert.equal(fold.rows.length, 0)
  assert.equal(fold.isVisible('bash-1'), false, 'unconfirmed bash jobs are hidden')

  fold.apply([toolResult('call-1', 'started background job bash-1')])
  assert.deepEqual(
    fold.rows.map((row) => row.id),
    ['bash-1'],
  )
  assert.equal(fold.isVisible('bash-1'), true)
})

test('a foreground bash result keeps the job hidden even after settlement', () => {
  const fold = new JobHistory('s1')
  fold.apply([
    registered('bash-fg', 's1', { callId: 'call-fg' }),
    settled('bash-fg', 's1', { callId: 'call-fg' }),
    toolResult('call-fg', 'command output without a job id'),
  ])
  assert.equal(fold.rows.length, 0)
  assert.equal(fold.isVisible('bash-fg'), false)
})

test('promoted bash and non-bash jobs remain visible', () => {
  const fold = new JobHistory('s1')
  fold.apply([
    registered('bash-promoted', 's1', { callId: 'call-promoted' }),
    toolResult('call-promoted', 'output\n[still running after 1000ms; moved to background job bash-promoted]'),
    event('job/registered', {
      jobId: 'wf-1',
      owner: 's1',
      kind: 'workflow',
      label: 'flow',
      startedAt: 1,
      toolCall: { callId: 'call-wf', rootCallId: 'call-wf' },
    }),
  ])
  assert.deepEqual(
    fold.rows.map((row) => row.id),
    ['bash-promoted', 'wf-1'],
  )
  assert.equal(fold.isVisible('wf-1'), true)
})

test('a tool result that arrives before registration still classifies the job', () => {
  const fold = new JobHistory('s1')
  fold.apply([
    toolResult('call-late', 'started background job bash-late'),
    registered('bash-late', 's1', { callId: 'call-late' }),
  ])
  assert.deepEqual(
    fold.rows.map((row) => row.id),
    ['bash-late'],
  )
  assert.equal(fold.isVisible('bash-late'), true)
})

test('unknown ids stay visible so unowned and synthetic jobs are not dropped', () => {
  const fold = new JobHistory('s1')
  assert.equal(fold.isVisible('unowned-job'), true)
  fold.apply([registered('bash-no-call', 's1')])
  assert.equal(fold.isVisible('bash-no-call'), true)
})

test('live status helper only accepts running and stopping', () => {
  assert.equal(isLiveJobStatus('running'), true)
  assert.equal(isLiveJobStatus('stopping'), true)
  assert.equal(isLiveJobStatus('completed'), false)
  assert.equal(isLiveJobStatus('killed'), false)
  assert.equal(isLiveJobStatus('failed'), false)
  assert.equal(isLiveJobStatus('interrupted'), false)
  assert.equal(isLiveJobStatus('future'), false)
})

test('background notice text contract is versioned and job-id specific', () => {
  assert.equal(BACKGROUND_JOB_TEXT_VERSION, 1)
  assert.equal(DEFAULT_MAX_PENDING_JOB_ENTRIES, 256)
  assert.equal(confirmsBackgroundJob('started background job bash-1', 'bash-1'), true)
  assert.equal(confirmsBackgroundJob('output\nmoved to background job bash-1]', 'bash-1'), true)
  assert.equal(confirmsBackgroundJob('started background job bash-2', 'bash-1'), false)
  assert.equal(confirmsBackgroundJob('command output without a job id', 'bash-1'), false)
  assert.equal(confirmsBackgroundJob('started background job ', ''), false)
})

test('buffers only bounded pending results and evicts the oldest registration path', () => {
  const fold = new JobHistory('s1', { maxPendingResults: 2 })
  fold.apply([
    toolResult('call-a', 'started background job bash-a'),
    toolResult('call-b', 'started background job bash-b'),
    toolResult('call-c', 'started background job bash-c'),
  ])
  assert.equal(fold.pendingResultCount, 2, 'the oldest pending result is evicted')
  assert.equal(fold.pendingCallCount, 0)

  fold.apply([
    registered('bash-a', 's1', { callId: 'call-a' }),
    registered('bash-b', 's1', { callId: 'call-b' }),
    registered('bash-c', 's1', { callId: 'call-c' }),
  ])
  assert.deepEqual(
    fold.rows.map((row) => row.id),
    ['bash-b', 'bash-c'],
  )
  assert.equal(fold.pendingResultCount, 0, 'matched results are released')
  assert.equal(fold.pendingCallCount, 1, 'only the evicted registration still awaits a result')
})

test('releases unrelated and classified results immediately', () => {
  const fold = new JobHistory('s1')
  fold.apply([toolResult('call-fg', 'command output without a job id')])
  assert.equal(fold.pendingResultCount, 0, 'unrelated text is never retained')

  fold.apply([registered('bash-1', 's1', { callId: 'call-1' })])
  assert.equal(fold.pendingCallCount, 1)
  fold.apply([toolResult('call-1', 'started background job bash-1')])
  assert.equal(fold.pendingCallCount, 0)
  assert.equal(fold.pendingResultCount, 0)
  assert.equal(fold.isVisible('bash-1'), true)

  fold.apply([settled('bash-1', 's1', { callId: 'call-1' })])
  assert.equal(fold.isVisible('bash-1'), true, 'settlement keeps the confirmed background flag')
  assert.equal(fold.pendingCallCount, 0)
  assert.equal(fold.pendingResultCount, 0)

  const resultFirst = new JobHistory('s1')
  resultFirst.apply([toolResult('call-late', 'started background job bash-late')])
  assert.equal(resultFirst.pendingResultCount, 1)
  resultFirst.apply([registered('bash-late', 's1', { callId: 'call-late' })])
  assert.equal(resultFirst.pendingResultCount, 0, 'late registration consumes the buffered result')
  assert.equal(resultFirst.pendingCallCount, 0)
  assert.equal(resultFirst.isVisible('bash-late'), true)
})

test('bounds pending bash call links and releases them when the result arrives', () => {
  const fold = new JobHistory('s1', { maxPendingCalls: 2 })
  fold.apply([
    registered('bash-1', 's1', { callId: 'call-1' }),
    registered('bash-2', 's1', { callId: 'call-2' }),
    registered('bash-3', 's1', { callId: 'call-3' }),
  ])
  assert.equal(fold.pendingCallCount, 2)

  fold.apply([toolResult('call-3', 'started background job bash-3')])
  assert.equal(fold.pendingCallCount, 1, 'the classified call link is released')
  assert.equal(fold.isVisible('bash-3'), true)

  fold.apply([toolResult('call-1', 'started background job bash-1')])
  assert.equal(fold.isVisible('bash-1'), false, 'the oldest evicted call cannot classify its job')
  fold.apply([toolResult('call-2', 'started background job bash-2')])
  assert.equal(fold.pendingCallCount, 0)
  assert.equal(fold.isVisible('bash-2'), true)
})
