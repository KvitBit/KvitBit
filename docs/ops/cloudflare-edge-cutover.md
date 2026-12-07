# Move the Kvitbit edge to Cloudflare

Kvitbit deploys the GCP edge when `KVITBIT_EDGE_PROVIDER` is unset or set to `gcp`. Deploy that configuration once before cutover. It applies the GCP cost changes and prepares the existing Cloud DNS zones for migration. The registry deletes old untagged versions and retains tagged images for release rollback.

## Prepare Cloudflare and GitHub

1. Add each web and mail DNS zone to the Cloudflare account on the Free plan. Check that each web zone has its Free rate-limit rule slot available. Export the existing Cloud DNS records, including any records managed outside Alchemy.
2. In GitHub Actions, set the repository variable `CLOUDFLARE_ACCOUNT_ID` and the secret `CLOUDFLARE_API_TOKEN`. Scope the token to the Kvitbit account and zones. Grant Workers Scripts Write on the account. Grant Zone Read, DNS Write, Workers Routes Write, Zone Settings Edit, Single Redirect Edit, Cache Rules Edit, and Zone WAF Edit on the zones. [Cloudflare token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
3. Create `kvitbit-prod-edge-origin-secret` in GCP Secret Manager and add an enabled version containing a random secret. Keep a verified copy in the system keychain. Grant the GitHub deployer permission to access this secret. The workflow loads the same Secret Manager value for the Worker and Cloud Run. Ensure `kvitbit-prod-alchemy-state-passphrase` has an enabled version accessible to the deployer. Alchemy uses it to encrypt its deployment state. Keep it available for GCP fallback and future secret bootstraps.
4. Keep `APP_ORIGIN`, `KVITBIT_EDGE_DOMAINS`, `KVITBIT_DNS_ZONES`, and the existing mail variables set. Compare the Cloudflare records with the Cloud DNS export before changing delegation. Alchemy adopts the mail records and the Google site and GitHub organization verification TXT records on `kvitbit.com`; recreate any other exported record by hand. Mail hosts must be DNS-only.

## Record the CardDAV baseline

Run both requests before cutover and again through Cloudflare. Use a Workspace API key scoped to `contacts:read` as the Basic password. Curl prompts for the password when given only a username.

```sh
curl -i --user smoke -X PROPFIND -H 'Depth: 1' "$APP_ORIGIN/dav/$WORKSPACE_ID/"

curl -i --user smoke -X REPORT -H 'Content-Type: application/xml' \
  --data-binary @report.xml "$APP_ORIGIN/dav/$WORKSPACE_ID/"
```

Expect HTTP 207 from both requests. For `report.xml`, use an address-book multiget request with a vCard href returned by `PROPFIND`. Confirm that the `REPORT` contains the expected vCard.

```xml
<C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:prop><D:getetag/><C:address-data/></D:prop>
  <D:href>/dav/WORKSPACE_ID/CONTACT_ID.vcf</D:href>
</C:addressbook-multiget>
```

## Switch traffic

1. Seed the Cloudflare zones with the existing records. Point the web records at the current GCP load balancer with proxying disabled. Remove any old DNSSEC DS records before changing delegation. [Cloudflare nameserver setup](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/)
2. At the registrar, replace the GCP nameservers with the assigned Cloudflare nameservers. Wait for Cloudflare to report the zones as active. The cutover deploy sets each web zone to Full (strict) TLS and Always Use HTTPS. Compare `dig +short NS "$ZONE"` with the assigned nameservers. Verify HTTPS and mail still work.
3. In a maintenance window, record the live GCP load balancer IP. Run a dry plan before clearing web records. Clear any apex and `www` web records that conflict with Cloudflare Worker custom domains. Keep the mail and verification records. Set `KVITBIT_EDGE_PROVIDER=cloudflare` and dispatch **Deploy Kvitbit (GCP Alchemy)** with `edge_cutover=true`. The release keeps the serving provider during candidate staging and allows up to 90 minutes for the public smoke check after promotion.
4. Wait for the Worker custom domains and TLS certificates to become active. Confirm that HTTPS `/readyz` returns 200, HTTP and `www` redirect to the canonical origin, and the CardDAV smoke returns the same results as before. Confirm that the direct Cloud Run URL serves `/healthz` and denies `/readyz` without the origin secret.
5. If the run fails before activation, restore DNS-only web records to the recorded IP for every host in `KVITBIT_EDGE_DOMAINS`. If automatic rollback starts after activation, publish the recreated GCP load balancer address as described below while recovery waits for HTTPS.
6. After delegation has settled, remove the retired GCP Cloud DNS zones if they still exist. Save their record exports until the first successful Cloudflare deployment and mail checks are complete.

## Recover service

If Workers Free reaches 100,000 requests per day, Cloudflare returns error 1027. Switch the account to Workers Paid for immediate quota relief. The minimum charge is USD 5 per month. [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)

To restore the GCP edge, schedule a maintenance window for DNS propagation and certificate issuance. Cloudflare keeps serving during GCP candidate staging. Cloud Run checks the candidate revision without exposing a tagged URL.

1. Keep the Cloudflare credentials configured. Set `KVITBIT_EDGE_PROVIDER=gcp` and dispatch **Deploy Kvitbit (GCP Alchemy)** with `edge_cutover=true`.
2. While the workflow waits for public HTTPS, find the recreated load balancer address and the nameservers assigned to each GCP Cloud DNS zone. Verify that the GCP zones contain the web and mail records and restore any separately managed records from the export. Publish DNS-only records for every host in `KVITBIT_EDGE_DOMAINS` to the new address in Cloudflare until the registrar switch propagates.
3. Remove any Cloudflare DNSSEC DS records, then restore registrar delegation to the GCP nameservers. Wait for the Google-managed certificate and the workflow's public smoke to pass. Verify mail and repeat both CardDAV requests.
4. If the operation is interrupted, dispatch it again with `edge_cutover=true` to allow release recovery. Re-dispatching a release in the `promoted` phase starts rollback to the last known good release. Check which provider recovery is restoring before changing DNS again.
