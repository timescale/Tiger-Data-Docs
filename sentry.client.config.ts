// Browser-side Sentry setup, loaded by the @sentry/astro integration when PUBLIC_SENTRY_DSN is set
// (see astro.config.ts). Errors only: no performance tracing and no session replay, so a public
// docs site sends nothing about who its readers are or what they do.
import * as Sentry from "@sentry/astro";

Sentry.init({
  dsn: import.meta.env.PUBLIC_SENTRY_DSN,
  environment: import.meta.env.PUBLIC_VERCEL_ENV ?? "development",
  release: import.meta.env.PUBLIC_VERCEL_GIT_COMMIT_SHA,
  sampleRate: 1.0,
  tracesSampleRate: 0,
  sendDefaultPii: false,
});
