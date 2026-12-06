import { isRecord } from './repository-handoff-types.ts'

export interface TrustedContributor {
  login: string
  enabled: boolean
  updatedAt: string
}

export type TrustedContributorChange
  = | { action: 'set', login: string, enabled: boolean }
    | { action: 'remove', login: string }

const GITHUB_LOGIN_PATTERN = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i

/**
 * Parses one GitHub login eligible for across-repository Review and Issue triage trust.
 *
 * Automated bot accounts stay excluded, matching subject eligibility in `github.ts`.
 */
export function parseTrustedContributorLogin(input: unknown): string | undefined {
  if (typeof input !== 'string')
    return undefined
  const login = input.trim().replace(/^@/, '')
  if (!GITHUB_LOGIN_PATTERN.test(login) || login.includes('--') || login.toLowerCase().includes('bot'))
    return undefined
  return login
}

export function parseTrustedContributorChange(input: unknown): TrustedContributorChange | undefined {
  if (!isRecord(input))
    return undefined
  const login = parseTrustedContributorLogin(input.login)
  if (login === undefined)
    return undefined
  if (input.action === 'set' && typeof input.enabled === 'boolean')
    return { action: 'set', login, enabled: input.enabled }
  if (input.action === 'remove')
    return { action: 'remove', login }
  return undefined
}
