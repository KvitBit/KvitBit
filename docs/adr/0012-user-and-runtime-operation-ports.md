# ADR 0012. Separate user operations from runtime and channel services

Status: Accepted

Date: 2026-12-03

## Context

HTTP endpoints and MCP tools had separate catalogs, schemas, and dispatch tables. The web and mobile apps could adopt core capabilities as soon as HTTP supported them. MCP tests checked tools already in the MCP catalog, so they missed absent operations. Template editing and schedule management reached the apps before MCP.

## Decision

The core catalog assigns the operations of each caller-facing service to a port. A core interface change requires a catalog entry. The user port is the inventory for HTTP, MCP, web, and mobile parity. The runtime port contains caller and audit plumbing and the worker entry points. Surface adapters use the user port. An import rule reserves the runtime package entry point for server runtime and worker wiring.

The HTTP manifest connects core operation IDs to routes. MCP derives tool schemas from the HTTP contract and dispatches through the same endpoint after authenticating the grant. The dispatcher binds the verified grant to an exact operation and keeps the normal HTTP and core checks. Existing names continue to use their published contracts. Generated confirmed writes claim one approval key and replay the recorded result on a retry.

Web and mobile declare the routes they reach. CI checks declared routes, credential requirements, and coverage against the user port. The maps record outstanding UI features as gaps with follow-ups. A route that requires a session or fresh authentication carries middleware that the MCP parity test checks.

## Channel ownership

The council reached consensus on these boundaries:

| Function | Owner | Reason |
|---|---|---|
| Push device register, list, revoke, and test | Core user port with account credentials | A person manages devices from account settings. Enrollment is pending in web and mobile. |
| Push public key | HTTP adapter | It is protocol configuration for a push client. |
| OAuth consent, client registration, API keys, and connected apps | Server credential service | They issue or revoke credentials and depend on account authentication. |
| Document send, final invoice, and correction previews | Core user port | They apply business rules and produce the same preview for any surface. HTTP and MCP expose them. Web and mobile dialog integration remains a gap. |
| MCP confirmation | MCP channel service | It manages the approval token and the claim used to apply the confirmed operation. |
| Signed PDF links | MCP channel service | A signed link substitutes for a bearer-authenticated file request. Redemption checks the live grant and uses the actual account and client. |
| Guide, resource URIs, tool presentation, key naming, and legacy aliases | MCP adapter | These translate the protocol or project an existing user operation. |

The council identified fresh-session and webhook authorization as credential requirements. The core policy requires sessions for webhook administration, workspace closure, and ownership transfer. The HTTP edge adds fresh authentication for closure and transfer. MCP parity tests the declared middleware guard.

HTTP multipart uploads and byte streams still need file-transfer handling where an MCP resource or signed download does not already exist. Bulk import still needs an explicit credential scope policy. These limits and the UI follow-ups are recorded in the capability maps.

The contacts backend switch is exposed on HTTP and MCP as a direct, owner-only switch in one transaction (issue #229). The owner approved it without the migration safeguards because production held no address books.
