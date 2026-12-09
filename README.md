# Pipelines Credentials

> [!IMPORTANT]
> Use of this action requires a valid Gruntwork subscription.

This action allows for optional integration with the [Gruntwork.io app](https://github.com/apps/gruntwork-io).

When installed on a repository or organization, it allows for usage of [Gruntwork Pipelines](https://www.gruntwork.io/products/pipelines) without the need to utilize static tokens for accessing resources in GitHub.

## Usage

Direct installation of this action by third parties isn't recommended. The Gruntwork maintainers will set up the integration in the [Pipelines Workflows](https://github.com/gruntwork-io/pipelines-workflows) repository.

### Inputs

| Name | Required | Description |
|------|----------|-------------|
| `token_requests` | Yes | JSON array of token requests (see format below) |
| `api_base_url` | No | API base URL (defaults to production) |

### Token Request Format

Each token request in the JSON array must have:
- `name`: Output name for the token (e.g., `gruntwork_read`)
- `path`: Token path on the API (e.g., `pipelines-read/gruntwork-io`)
- `fallback_env`: Environment variable name containing the fallback token

### Outputs

- `tokens_json`: JSON object with every requested token keyed by name. A token the Gruntwork Developer Portal API withheld from this run is an empty string.
- `withheld_scopes`: JSON object mapping each scope the Gruntwork Developer Portal API withheld from this run (for example `infra-root-write`) to the reason, or `{}` if none were withheld.

### Example

```yaml
- name: Fetch all credentials
  id: creds
  uses: gruntwork-io/pipelines-credentials@main
  env:
    PIPELINES_READ_TOKEN: ${{ secrets.PIPELINES_READ_TOKEN }}
    INFRA_ROOT_WRITE_TOKEN: ${{ secrets.INFRA_ROOT_WRITE_TOKEN }}
  with:
    token_requests: |
      [
        {"name": "gruntwork_read", "path": "pipelines-read/gruntwork-io", "fallback_env": "PIPELINES_READ_TOKEN"},
        {"name": "org_read", "path": "pipelines-read/${{ github.repository_owner }}", "fallback_env": "PIPELINES_READ_TOKEN"},
        {"name": "infra_write", "path": "propose-infra-change/${{ github.repository_owner }}", "fallback_env": "INFRA_ROOT_WRITE_TOKEN"}
      ]

- name: Use tokens
  run: |
    echo "Tokens are available via fromJson"
  env:
    GRUNTWORK_READ_TOKEN: ${{ fromJson(steps.creds.outputs.tokens_json).gruntwork_read }}
    ORG_READ_TOKEN: ${{ fromJson(steps.creds.outputs.tokens_json).org_read }}
    INFRA_WRITE_TOKEN: ${{ fromJson(steps.creds.outputs.tokens_json).infra_write }}
```

## How it Works

1. Fetches a GitHub OIDC JWT to authenticate the workflow.
2. Exchanges the JWT with the Gruntwork Developer Portal API for a provider token, the scopes the Developer Portal API knows (`known_scopes`) and the scopes this run may receive (`allowed_scopes`).
3. Skips every requested token whose scope (the first segment of its `path`) the Developer Portal API lists in `known_scopes` but not in `allowed_scopes`. A scope the Developer Portal API doesn't list, such as a typo, is requested like any other, so it either succeeds or fails and uses its fallback secret.
4. Fetches the other tokens in parallel. If the Developer Portal API refuses one with a 403 and `NON_DEPLOY_RUN` because this isn't a deploy run, that token is withheld too.
5. Falls back to the specified environment variable if a token fetch fails. Withheld tokens are set to an empty string, never use the fallback and never fail the workflow.
6. Fails the workflow if no fallback is available.
