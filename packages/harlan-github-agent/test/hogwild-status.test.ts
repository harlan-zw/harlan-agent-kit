import type { HogwildStatus } from '../dashboard/app/utils/hogwild-status.ts'
import { describe, expect, it } from 'vitest'
import {
  appendHogwildSample,
  emptyHogwildHistory,
  formatHogwildHost,
  formatHogwildLoad,
  formatHogwildRunnerCapacity,
  formatHogwildServiceMetrics,
  formatHogwildTemperature,
  formatHogwildTemperatures,
  hogwildLiveUrl,
  hogwildRunnerSummary,
  hogwildStatusFresh,
  parseHogwildStatus,
  sparklineProjection,
} from '../dashboard/app/utils/hogwild-status.ts'

const details: HogwildStatus = {
  host: {
    cpu: 'Intel(R) Core(TM) Ultra 9 285HX',
    kernel: '7.0.0-30-generic',
    logicalCores: 24,
    operatingSystem: 'Linux',
  },
  load: [0.2, 0.4, 1.02],
  runners: {
    _tag: 'Available',
    jobs: { _tag: 'Unavailable' },
    budgets: {
      cpu: 20,
      memoryBytes: 24 * 1024 ** 3,
      memoryHeadroomBytes: 6 * 1024 ** 3,
    },
    pools: [
      {
        cpuPerRunner: 8,
        live: 2,
        maximum: 4,
        memoryLimitBytes: 9 * 1024 ** 3,
        memoryReservationBytes: 5 * 1024 ** 3,
        queue: { _tag: 'Available', jobs: 1 },
        running: 2,
      },
    ],
    updatedAt: 1_787_899_378_238,
  },
  services: [
    {
      name: 'Jellyfin',
      state: {
        _tag: 'Active',
        metrics: {
          cpuTimeSeconds: 8,
          memoryBytes: 103_337_984,
          restarts: 0,
          tasks: 19,
          uptimeSeconds: 16_494,
        },
      },
    },
    {
      name: 'AdGuard Home',
      state: { _tag: 'Inactive' },
    },
    {
      name: 'Cloudflare Tunnel',
      state: { _tag: 'Unavailable' },
    },
  ],
  temperatures: {
    _tag: 'Available',
    values: [
      { celsius: 41, name: 'CPU' },
      { celsius: 54.9, name: 'Storage' },
    ],
  },
  updatedAt: 1_787_899_378_238,
}

const activeStatus = {
  access: { _tag: 'TailscaleAccess' },
  privateDetails: details,
}

it('expires host and runner samples even if their sockets stay connected', () => {
  const now = new Date(details.updatedAt + 30_000)
  expect(hogwildStatusFresh(details.updatedAt, now)).toBe(false)
  expect(hogwildStatusFresh(details.updatedAt + 1, now)).toBe(true)
  expect(hogwildStatusFresh(Number.NaN, now)).toBe(false)
})

describe('hogwild status boundary', () => {
  it('parses private host and service data once at the boundary', () => {
    expect(parseHogwildStatus(JSON.stringify(activeStatus))).toEqual({
      _tag: 'Ok',
      value: activeStatus.privateDetails,
    })
  })

  it('accepts fractional CPU time reported by systemd', () => {
    const payload = structuredClone(activeStatus)
    const jellyfin = payload.privateDetails.services[0]
    if (jellyfin?.state._tag !== 'Active')
      throw new Error('Expected an active Jellyfin fixture.')
    jellyfin.state.metrics.cpuTimeSeconds = 8.25

    expect(parseHogwildStatus(JSON.stringify(payload))).toEqual({
      _tag: 'Ok',
      value: payload.privateDetails,
    })
  })

  it('rejects public, malformed, and partial messages', () => {
    expect(parseHogwildStatus('{}')).toEqual({ _tag: 'Err', reason: 'Private Hogwild status is unavailable.' })
    expect(parseHogwildStatus('{')).toEqual({ _tag: 'Err', reason: 'Hogwild sent invalid JSON.' })
    expect(parseHogwildStatus(JSON.stringify({
      ...activeStatus,
      privateDetails: {
        ...activeStatus.privateDetails,
        load: [0.2, 0.4],
      },
    }))).toEqual({ _tag: 'Err', reason: 'Hogwild sent an unsupported status payload.' })
  })

  it('connects only from the private Hogwild dashboard origin', () => {
    expect(hogwildLiveUrl('hogwild.tailcad325.ts.net', 'https:')).toBe('wss://hogwild.tailcad325.ts.net/status/live')
    expect(hogwildLiveUrl('localhost', 'http:')).toBeUndefined()
    expect(hogwildLiveUrl('hogwild.harlanzw.com', 'https:')).toBeUndefined()
  })

  it('formats active metrics for one dense service row', () => {
    const jellyfin = activeStatus.privateDetails.services[0]
    if (jellyfin?.state._tag !== 'Active')
      throw new Error('Expected an active Jellyfin fixture.')
    expect(formatHogwildServiceMetrics(jellyfin.state.metrics)).toBe('98.6 MB · 19 tasks · up 4h 34m · 8s CPU · 0 restarts')
  })

  it('formats host readings consistently with the status page', () => {
    const details = activeStatus.privateDetails
    expect(formatHogwildTemperature({ celsius: 41, name: 'CPU' })).toBe('CPU 41.0°C')
    expect(formatHogwildTemperatures(details.temperatures)).toBe('CPU 41.0°C · Storage 54.9°C')
    expect(formatHogwildLoad(details.load)).toBe('0.20 · 0.40 · 1.02')
    expect(formatHogwildHost(details.host)).toBe('Intel(R) Core(TM) Ultra 9 285HX · 24 logical cores · Linux 7.0.0-30-generic')
    expect(formatHogwildRunnerCapacity(details.runners)).toBe('2 running · 1 queued · 2 / 4 live · 16 / 20 CPU reserved · 10 GiB / 24 GiB memory reserved · 9 GiB largest hard limit · keeps 6 GiB available')
  })

  it('appends each live poll once and keeps a bounded recent window', () => {
    const next: HogwildStatus = {
      ...details,
      load: [0.4, 0.5, 0.6],
      services: details.services.map(service => service.name === 'Jellyfin'
        ? {
            ...service,
            state: {
              _tag: 'Active',
              metrics: {
                cpuTimeSeconds: 9,
                memoryBytes: 110_100_480,
                restarts: 0,
                tasks: 20,
                uptimeSeconds: 16_509,
              },
            },
          }
        : service),
      temperatures: {
        _tag: 'Available',
        values: [
          { celsius: 42, name: 'CPU' },
          { celsius: 55.1, name: 'Storage' },
        ],
      },
      updatedAt: details.updatedAt + 15_000,
    }
    let history = appendHogwildSample(emptyHogwildHistory(), details, 2)
    history = appendHogwildSample(history, details, 2)
    history = appendHogwildSample(history, next, 2)
    history = appendHogwildSample(history, {
      ...next,
      load: [0.6, 0.7, 0.8],
      updatedAt: next.updatedAt + 15_000,
    }, 2)

    expect(history.load).toEqual([0.4, 0.6])
    expect(history.temperatures.CPU).toEqual([42, 42])
    expect(history.serviceMemoryMb.Jellyfin).toEqual([105, 105])
  })

  it('projects three or more readings into an accessible sparkline', () => {
    expect(sparklineProjection([10, 11])).toBeUndefined()
    expect(sparklineProjection([10, 11, 12])).toMatchObject({
      end: { x: 94.5, y: 1.5 },
      summary: 'upward trend, averaging 10 early to 12 recently',
    })
  })

  it('summarises runner budgets and surfaces held pools without listing quiet ones', () => {
    const payload = structuredClone(activeStatus)
    payload.privateDetails.runners = {
      _tag: 'Available',
      budgets: {
        cpu: 48,
        memoryBytes: 52 * 1024 ** 3,
        memoryHeadroomBytes: 8 * 1024 ** 3,
      },
      pools: [
        {
          name: 'gscdump-com-ci',
          repository: 'harlan-zw/gscdump.com',
          cpuPerRunner: 4,
          live: 2,
          maximum: 4,
          memoryLimitBytes: 8 * 1024 ** 3,
          memoryReservationBytes: 6 * 1024 ** 3,
          queue: { _tag: 'Available', jobs: 3 },
          running: 2,
          hold: {
            _tag: 'MemoryBudget',
            budgetBytes: 52 * 1024 ** 3,
            inFlightBytes: 48 * 1024 ** 3,
            poolBytes: 6 * 1024 ** 3,
            since: 1_787_899_300_000,
          },
        },
        {
          name: 'gscdump-com-light',
          repository: 'harlan-zw/gscdump.com',
          cpuPerRunner: 2,
          live: 1,
          maximum: 6,
          memoryLimitBytes: 2 * 1024 ** 3,
          memoryReservationBytes: 2 * 1024 ** 3,
          queue: { _tag: 'Available', jobs: 0 },
          running: 1,
          hold: { _tag: 'NotHeld' },
        },
      ],
      updatedAt: 1_787_899_378_238,
    }
    const parsed = parseHogwildStatus(JSON.stringify(payload))
    expect(parsed._tag).toBe('Ok')
    if (parsed._tag !== 'Ok')
      return
    expect(hogwildRunnerSummary(parsed.value.runners)).toEqual({
      running: 3,
      queued: 3,
      live: 3,
      maximum: 10,
      cpuReserved: 10,
      cpuBudget: 48,
      memoryReservedGiB: 14,
      memoryBudgetGiB: 52,
      memoryHeadroomGiB: 8,
      heldPools: [
        {
          name: 'gscdump-com-ci',
          repository: 'harlan-zw/gscdump.com',
          label: 'Memory budget',
          detail: '48 GiB / 52 GiB reserved, needs 6 GiB',
          tone: 'warning',
          queued: 3,
          live: 2,
          maximum: 4,
        },
      ],
    })
  })
})
