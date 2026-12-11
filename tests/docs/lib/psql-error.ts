// Find the message of the error that stopped psql.
//
// The stderr of psql holds more than the error message. It holds notices, the DETAIL, HINT and
// CONTEXT lines, and the LINE echo of the failed statement. These lines can contain any text, so a
// check of the error message must not read them.

// An ERROR line: an optional "psql:<file>:<line>: " prefix, the severity, and the primary message.
const ERROR_LINE = /^(?:psql:[^:\n]*:\d+: )?ERROR:  (.*)$/gm;

// Return the primary message of the last ERROR line, or undefined when stderr has no ERROR line.
// psql runs with ON_ERROR_STOP=1, so the last ERROR is the error that stopped it.
export function errorMessage(stderr: string): string | undefined {
  return [...stderr.matchAll(ERROR_LINE)].at(-1)?.[1];
}
