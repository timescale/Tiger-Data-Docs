// Browser-side Sentry setup, loaded by the @sentry/astro integration when PUBLIC_SENTRY_DSN is set
// (see astro.config.ts). Errors only: no performance tracing and no session replay, so a public
// docs site sends nothing about who its readers are or what they do.
import * as Sentry from "@sentry/astro";

// Crawlers and other automation run headless browsers that fail on things readers never hit, such
// as the search island's WebAssembly. Their errors tell us nothing, so they are dropped here.
function isAutomatedBrowser(): boolean {
  return navigator.webdriver === true || /HeadlessChrome/.test(navigator.userAgent);
}

// The Reo.dev tracker throws from inside its own script, and we can do nothing with that. Sentry
// drops an error whose innermost frame is in this file. Osano is not listed: it wraps
// createElement, appendChild and similar, so an error from our own DOM code can end inside
// osano.js too.
const THIRD_PARTY_SCRIPTS = [/static\.reo\.dev\//];

// Promise rejections that come from the reader's own environment, not from this site:
// Microsoft's link scanners call into the page with "Object Not Found Matching Id", and crypto
// wallet extensions reject with a "wallet" message when the reader has no account set up.
const ENVIRONMENT_REJECTIONS = [/Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+/];

function isWalletExtensionRejection(event: Sentry.ErrorEvent, error: unknown): boolean {
  const mechanism = event.exception?.values?.at(-1)?.mechanism?.type ?? "";
  const message = (error as { message?: unknown } | null)?.message;
  return (
    mechanism.endsWith("onunhandledrejection") &&
    typeof message === "string" &&
    /\bwallet\b/i.test(message)
  );
}

// Another script that also hooks the script src property, such as a browser extension, can send
// Osano's wrapper into endless recursion. Only that shape is dropped: a stack overflow whose innermost frame is in osano.js.
function isOsanoRecursion(event: Sentry.ErrorEvent): boolean {
  const exception = event.exception?.values?.at(-1);
  const innermost = exception?.stacktrace?.frames?.at(-1)?.filename ?? "";
  return (
    exception?.type === "RangeError" &&
    /Maximum call stack size exceeded/.test(exception.value ?? "") &&
    /\/osano\.js/.test(innermost)
  );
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
    if (
      isAutomatedBrowser() ||
      isWalletExtensionRejection(event, hint.originalException) ||
      isOsanoRecursion(event)
    ) {
      return null;
    }
    return event;
  },
});
