# Set up additional OAuth providers (GitHub, GitLab, ChatGPT)

Each provider is optional at runtime and in deployment. When its credentials are unset, the
provider is hidden from `/api/v1/config`, Better Auth, web, and mobile.

Production origin: `https://kvitbit.com`. Local development origin: `http://localhost:8080`.

## Callback URLs

| Provider | Production callback URL | Local development callback URL |
| --- | --- | --- |
| GitHub | `https://kvitbit.com/api/auth/callback/github` | `http://localhost:8080/api/auth/callback/github` |
| GitLab | `https://kvitbit.com/api/auth/callback/gitlab` | `http://localhost:8080/api/auth/callback/gitlab` |
| ChatGPT | `https://kvitbit.com/api/auth/callback/chatgpt` | `http://localhost:8080/api/auth/callback/chatgpt` |

## Secrets and deployment flags

All secrets are `managedExternally: true` in the `kvitbit-prod` GCP project and injected into
Cloud Run (`server`) only when their corresponding GitHub repository variable is set to `true`.

### GitHub (`KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS=true`)

| Env var / keyring account | Secret Manager ID | Keyring service |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | `kvitbit-prod-github-client-id` | `com.kvitbit.github-oauth` |
| `GITHUB_CLIENT_SECRET` | `kvitbit-prod-github-client-secret` | `com.kvitbit.github-oauth` |

### GitLab (`KVITBIT_ENABLE_GITLAB_OAUTH_SECRETS=true`)

Register an OAuth application on `gitlab.com` with scope `read_user` and callback URL
`https://kvitbit.com/api/auth/callback/gitlab`.

| Env var / keyring account | Secret Manager ID | Keyring service |
| --- | --- | --- |
| `GITLAB_CLIENT_ID` | `kvitbit-prod-gitlab-client-id` | `com.kvitbit.gitlab-oauth` |
| `GITLAB_CLIENT_SECRET` | `kvitbit-prod-gitlab-client-secret` | `com.kvitbit.gitlab-oauth` |

### ChatGPT (`KVITBIT_ENABLE_CHATGPT_OAUTH_SECRETS=true`)

Register an OpenAI OAuth app (Sign in with ChatGPT) with discovery issuer
`https://auth.openai.com` and callback URL `https://kvitbit.com/api/auth/callback/chatgpt`.

| Env var / keyring account | Secret Manager ID | Keyring service |
| --- | --- | --- |
| `CHATGPT_CLIENT_ID` | `kvitbit-prod-chatgpt-client-id` | `com.kvitbit.chatgpt-oauth` |
| `CHATGPT_CLIENT_SECRET` | `kvitbit-prod-chatgpt-client-secret` | `com.kvitbit.chatgpt-oauth` |
