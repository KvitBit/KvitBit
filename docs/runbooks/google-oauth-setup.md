# Set up Google sign-in

## Configure the Google OAuth client

1. Open Google Auth Platform in the `kvitbit-prod` Google Cloud project.
2. Under **Branding**, enter Kvitbit's app name and support contact. Add
   `kvitbit.cz` as an authorized domain. Set the homepage to
   `https://kvitbit.cz`, the privacy policy to `https://kvitbit.cz/legal/privacy`,
   and the terms to `https://kvitbit.cz/legal/terms`.
3. Under **Audience**, choose **External**. Add test users while the consent
   screen is in testing. Publish the app when it is ready for public sign-in.
4. Under **Clients**, create a **Web application** client. Add
   `https://kvitbit.cz/api/auth/callback/google` under **Authorized redirect URIs**.
   For local development, create a separate Web application client with
   `http://localhost:8080/api/auth/callback/google`. Set the local server's
   `APP_ORIGIN` to `http://localhost:8080` and provide that client's
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to the server.

The Google console lists only the production and local origins
`https://kvitbit.cz` and `http://localhost:8080`.

Google matches the callback URL exactly. See
[Google's server-side OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server).

On mobile, Kvitbit opens Google sign-in in the system browser. Google redirects
to the same HTTPS server callback. The server completes the exchange and
returns the browser to the app through `kvitbit://auth/google`. Both mobile
platforms use the server's Web application client. Rebuild the native app to
include the browser session module.

Google signup, email-based linking, and invitation acceptance require a
Gmail address or a Google Workspace address whose hosted domain matches
the email domain. To use a Google account with another address, sign in
to Kvitbit by email and link Google in **Account → Security**.

## Back up and deploy the production credentials

Store both values in the GNOME Login keyring. Run each command and enter the
corresponding value at the prompt.

```bash
secret-tool store --label='Kvitbit Google OAuth client ID' \
  service com.kvitbit.google-oauth account GOOGLE_CLIENT_ID
secret-tool store --label='Kvitbit Google OAuth client secret' \
  service com.kvitbit.google-oauth account GOOGLE_CLIENT_SECRET
```

Check both backups without displaying them.

```bash
(
  set -e
  for account in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET; do
    value="$(secret-tool lookup service com.kvitbit.google-oauth account "$account")"
    test -n "$value"
  done
)
```

In the `kvitbit-prod` project's Secret Manager, create the following secrets
if they are missing.

| Keyring account and Cloud Run variable | Secret Manager ID |
| --- | --- |
| `GOOGLE_CLIENT_ID` | `kvitbit-prod-google-client-id` |
| `GOOGLE_CLIENT_SECRET` | `kvitbit-prod-google-client-secret` |

Add one version to each using the keyring values.

```bash
(
  set -euo pipefail
  client_id="$(secret-tool lookup service com.kvitbit.google-oauth account GOOGLE_CLIENT_ID)"
  client_secret="$(secret-tool lookup service com.kvitbit.google-oauth account GOOGLE_CLIENT_SECRET)"
  test -n "$client_id" && test -n "$client_secret" || exit 1
  printf '%s' "$client_id" |
    gcloud secrets versions add kvitbit-prod-google-client-id \
      --project=kvitbit-prod --data-file=-
  printf '%s' "$client_secret" |
    gcloud secrets versions add kvitbit-prod-google-client-secret \
      --project=kvitbit-prod --data-file=-
)
```

Run the normal production deploy. GitHub Actions uses its Google Cloud
identity to check that both `latest` versions are enabled. Alchemy looks up
the existing containers and grants the Cloud Run service account access.
Cloud Run injects the values at runtime.
