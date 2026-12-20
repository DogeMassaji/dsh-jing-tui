/**
 * Pure secret-redaction rules shared by renderers, adapters and logs.
 * Callers may pass known secrets to redact in addition to common credential
 * shapes. P4 may move this behind an injectable SecretRedactor; P3 keeps the
 * pure rules in core so `dsh`/UI no longer depend on provider admin.
 */
const SECRET_KEYS =
  '(?:api[_-]?key|apiKey|access[_-]?token|accessToken|refresh[_-]?token|refreshToken|client[_-]?secret|clientSecret|token|secret|authorization|password|signature)'
const SECRET_ASSIGNMENT = new RegExp(
  `(["']?${SECRET_KEYS}["']?\\s*[:=]\\s*)(?:(?:Bearer|Basic|Token)\\s+)?(?:"[^"]*"|'[^']*'|[^\\s,;}&]+)`,
  'giu',
)
const SECRET_SCHEME = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{4,}/giu
const SECRET_URL_USERINFO = /(https?:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/giu
const SECRET_QUERY_PARAM =
  /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|key|signature|sig|password)=)[^&#\s]*/giu
const SECRET_TOKEN =
  /\b(?:sk-[A-Za-z0-9._-]{4,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/gu

/** Redact common credential shapes and any explicit secret copies from text. */
export function redactSecretText(text: string, extraSecrets: readonly string[] = []): string {
  let out = text.replace(SECRET_ASSIGNMENT, '$1[redacted]')
  out = out.replace(SECRET_SCHEME, (_match, scheme: string) => `${scheme} [redacted]`)
  out = out.replace(SECRET_URL_USERINFO, '$1[redacted]@')
  out = out.replace(SECRET_QUERY_PARAM, '$1[redacted]')
  out = out.replace(SECRET_TOKEN, '[redacted]')
  for (const secret of extraSecrets) {
    if (secret.length === 0) continue
    out = out.split(secret).join('[redacted]')
  }
  return out
}

/** Injectable redaction boundary for logs, notices and provider outcomes. */
export class SecretRedactor {
  private readonly knownSecrets: readonly string[]

  constructor(knownSecrets: readonly string[] = []) {
    this.knownSecrets = [...knownSecrets]
  }

  redact(text: string, knownSecrets: readonly string[] = []): string {
    return redactSecretText(text, [...this.knownSecrets, ...knownSecrets])
  }
}

/** Factory form for composition roots and tests. */
export function createSecretRedactor(knownSecrets: readonly string[] = []): SecretRedactor {
  return new SecretRedactor(knownSecrets)
}
