# Security Policy

Cherry WMS handles warehouse inventory ledgers, customer billing, prepaid balances, and encrypted third-party carrier/ERP credentials. We take security vulnerabilities seriously.

## Supported Versions

| Version | Supported |
| --- | --- |
| `main` (latest) | Yes |
| Older snapshots | Best-effort security guidance only |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or pull requests.**

Instead, report vulnerabilities confidentially using **GitHub Private Vulnerability Reporting (Security Advisories)**:

1. Navigate to the repository's **Security** tab on GitHub.
2. Click **Report a vulnerability** (`Security → Advisories → New draft security advisory`).
3. Include:
   - Affected module, endpoint, or file path
   - Reproduction steps or proof-of-concept
   - Estimated impact (e.g., cross-tenant data access, RBAC bypass, inventory/billing integrity issue, credential exposure)
   - Any suggested remediation

## Response Timeline

- **Acknowledgment:** within 72 hours.
- **Triage & Severity Assessment:** within 5 business days.
- **Remediation & Coordinated Disclosure:** Critical/High issues (such as multi-warehouse isolation bypass, customer portal cross-tenant leak, or financial gate bypass) are prioritized for immediate patching before public disclosure.

## Hardening Checklist for Self-Hosted Operators

- Generate unique 64-hex-character secrets for `JWT_SECRET`, `JWT_REFRESH_SECRET`, and `CREDENTIALS_ENCRYPTION_KEY`.
- Never expose backend port `3001` or PostgreSQL port `5432` to the public internet; terminate TLS via Caddy / Nginx / Cloudflare Tunnel.
- Rotate bootstrap demo credentials immediately after installation.
- Enable daily backups (`docker compose -f docker-compose.prod.yml --profile backup up -d`) and verify restores on a blank database.
