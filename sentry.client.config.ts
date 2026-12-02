// Browser-side Sentry setup, loaded by the @sentry/astro integration when PUBLIC_SENTRY_DSN is set
// (see astro.config.ts). Errors only: no performance tracing and no session replay, so a public
// docs site sends nothing about who its readers are or what they do.
import * as Sentry from "@sentry/astro";

// Crawlers and other automation run headless browsers that fail on things readers never hit, such
// as the search island's WebAssembly. Their errors tell us nothing, so they are dropped here.
function isAutomatedBrowser(): boolean {
  return navigator.webdriver === true || /HeadlessChrome/.test(navigator.userAgent);
}

Sentry.init({
  dsn: import.meta.env.PUBLIC_SENTRY_DSN,
  environment: import.meta.env.PUBLIC_VERCEL_ENV ?? "development",
  release: import.meta.env.PUBLIC_VERCEL_GIT_COMMIT_SHA,
  sampleRate: 1.0,
  sendDefaultPii: false,
  beforeSend(event) {
    return isAutomatedBrowser() ? null : event;
  },
});
