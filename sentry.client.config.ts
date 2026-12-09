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

// Microsoft's link scanners call into the page and leave an "Object Not Found Matching Id"
// rejection behind. Sentry drops any error whose message matches.
const ENVIRONMENT_REJECTIONS = [/Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+/];

// Not Array.prototype.at: browsers before Chrome 92 and Safari 15.4 lack it, and a beforeSend
// that throws makes Sentry drop the event silently.
function last<T>(items: T[] | undefined): T | undefined {
  return items ? items[items.length - 1] : undefined;
}

// Crypto wallet extensions reject with a "wallet" message when the reader has no account set up.
// Only unhandled promise rejections are dropped, not errors thrown by our code.
function isWalletExtensionRejection(event: Sentry.ErrorEvent, error: unknown): boolean {
  const mechanism = last(event.exception?.values)?.mechanism?.type ?? "";
  const message = (error as { message?: unknown } | null)?.message;
  return (
    mechanism.endsWith("onunhandledrejection") &&
    typeof message === "string" &&
    /\bwallet\b/i.test(message)
  );
}

// The innermost frame with a real script URL, skipping the placeholder frames browsers write for
// built-in functions, the same way Sentry's own URL filters do.
function innermostScript(frames: { filename?: string }[] | undefined): string {
  for (let i = (frames?.length ?? 0) - 1; i >= 0; i--) {
    const filename = frames?.[i]?.filename;
    if (filename && filename !== "<anonymous>" && filename !== "[native code]") return filename;
  }
  return "";
}

// Another script that also hooks the script src property, such as a browser extension, can send
// Osano's wrapper into endless recursion. Only that shape is dropped: a stack overflow (Chrome and
// Safari: "Maximum call stack size exceeded"; Firefox: "too much recursion") whose innermost
// script is osano.js.
function isOsanoRecursion(event: Sentry.ErrorEvent): boolean {
  const exception = last(event.exception?.values);
  const message = exception?.value ?? "";
  const overflow = /Maximum call stack size exceeded|too much recursion/.test(message);
  return overflow && /\/osano\.js/.test(innermostScript(exception?.stacktrace?.frames));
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
