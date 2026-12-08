// Browser-side Sentry setup, loaded by the @sentry/astro integration when PUBLIC_SENTRY_DSN is set
// (see astro.config.ts). Errors only: no performance tracing and no session replay, so a public
// docs site sends nothing about who its readers are or what they do.
import * as Sentry from "@sentry/astro";

// Crawlers and other automation run headless browsers that fail on things readers never hit, such
// as the search island's WebAssembly. Their errors tell us nothing, so they are dropped here.
function isAutomatedBrowser(): boolean {
  return navigator.webdriver === true || /HeadlessChrome/.test(navigator.userAgent);
}

// Errors raised from inside third-party scripts we load (the Osano consent banner, the Reo.dev
// tracker) are theirs to fix, and we can do nothing with them. Sentry drops an error whose
// innermost frame is in one of these files.
const THIRD_PARTY_SCRIPTS = [/\/osano\.js/, /static\.reo\.dev\//];

// Promise rejections that come from the reader's own environment, not from this site:
// Microsoft's link scanners call into the page with "Object Not Found Matching Id", and crypto
// wallet extensions reject with a "wallet" message when the reader has no account set up.
const ENVIRONMENT_REJECTIONS = [/Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+/];

function isWalletExtensionRejection(error: unknown): boolean {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && /\bwallet\b/i.test(message);
}

Sentry.init({
  dsn: import.meta.env.PUBLIC_SENTRY_DSN,
  environment: import.meta.env.PUBLIC_VERCEL_ENV ?? "development",
  release: import.meta.env.PUBLIC_VERCEL_GIT_COMMIT_SHA,
  sampleRate: 1.0,
  sendDefaultPii: false,
  denyUrls: THIRD_PARTY_SCRIPTS,
  ignoreErrors: ENVIRONMENT_REJECTIONS,
  beforeSend(event, hint) {
    if (isAutomatedBrowser() || isWalletExtensionRejection(hint.originalException)) return null;
    return event;
  },
});
