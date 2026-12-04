# Set up additional OAuth providers (GitHub, Apple, ChatGPT)

Each provider is optional at runtime and in deployment. When its credentials are unset, the
provider is hidden from `/api/v1/config`, Better Auth, web, and mobile.

Production origin: `https://kvitbit.com`. Local development origin: `http://localhost:8080`.

## Callback URLs

| Provider | Production callback URL | Local development callback URL |
| --- | --- | --- |
| GitHub | `https://kvitbit.com/api/auth/callback/github` | `http://localhost:8080/api/auth/callback/github` |
| Apple | `https://kvitbit.com/api/auth/callback/apple` | `http://localhost:8080/api/auth/callback/apple` |
| ChatGPT | `https://kvitbit.com/api/auth/callback/chatgpt` | `http://localhost:8080/api/auth/callback/chatgpt` |

## Secrets and deployment flags

All secrets are `managedExternally: true` in the `kvitbit-prod` GCP project and injected into
Cloud Run (`server`) only when their corresponding GitHub repository variable is set to `true`.

### GitHub (`KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS=true`)

| Env var / keyring account | Secret Manager ID | Keyring service |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | `kvitbit-prod-github-client-id` | `com.kvitbit.github-oauth` |
| `GITHUB_CLIENT_SECRET` | `kvitbit-prod-github-client-secret` | `com.kvitbit.github-oauth` |

### Apple (`KVITBIT_ENABLE_APPLE_OAUTH_SECRETS=true`)

Register a Services ID with domain `kvitbit.com` and return URL
`https://kvitbit.com/api/auth/callback/apple`, and create a Sign in with Apple private key
(`.p8`). The server signs short-lived ES256 client-secret JWTs dynamically from the `.p8` key.

| Env var / keyring account | Secret Manager ID | Keyring service |
| --- | --- | --- |
| `APPLE_CLIENT_ID` | `kvitbit-prod-apple-client-id` | `com.kvitbit.apple-oauth` |
| `APPLE_TEAM_ID` | `kvitbit-prod-apple-team-id` | `com.kvitbit.apple-oauth` |
| `APPLE_KEY_ID` | `kvitbit-prod-apple-key-id` | `com.kvitbit.apple-oauth` |
| `APPLE_PRIVATE_KEY` | `kvitbit-prod-apple-private-key` | `com.kvitbit.apple-oauth` |

### ChatGPT (`KVITBIT_ENABLE_CHATGPT_OAUTH_SECRETS=true`)

Register an OpenAI OAuth app (Sign in with ChatGPT) with discovery issuer
`https://auth.openai.com` and callback URL `https://kvitbit.com/api/auth/callback/chatgpt`.

| Env var / keyring account | Secret Manager ID | Keyring service |
| --- | --- | --- |
| `CHATGPT_CLIENT_ID` | `kvitbit-prod-chatgpt-client-id` | `com.kvitbit.chatgpt-oauth` |
| `CHATGPT_CLIENT_SECRET` | `kvitbit-prod-chatgpt-client-secret` | `com.kvitbit.chatgpt-oauth` |
