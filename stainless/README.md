# Tiger Cloud API reference inputs

The Stainless renderer generates the Tiger Cloud REST reference from these
checked-in files. Builds do not contact Stainless and do not require a
`STAINLESS_API_KEY` or `stl auth login`.

- `openapi.yml` is the Tiger Cloud public REST API spec. It arrives here as
  an automated PR after each release; nothing in this repo pulls it.
- `stainless.yml` controls resource hierarchy, skipped operations, and code
  samples. An endpoint missing from it does not render. The spec PR does not
  update it: run `pnpm stainless:sync`
  ([`scripts/sync-stainless-resources.mjs`](../scripts/sync-stainless-resources.mjs))
  and commit the result. The `stainless-sync` workflow fails a PR whose
  `stainless.yml` is out of step with `openapi.yml`.
