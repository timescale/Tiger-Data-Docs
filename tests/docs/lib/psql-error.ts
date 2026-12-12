// Find the message of the errors that psql printed.
//
// The stderr of psql holds more than the error message. It holds notices, the DETAIL, HINT and
// CONTEXT lines, and the LINE echo of the failed statement. These lines can contain any text, so a
// check of the error message must not read them.

// An ERROR line: an optional "psql:<file>:<line>: " prefix, the severity, and the primary message.
const ERROR_LINE = /^(?:psql:[^:\n]*:\d+: )?ERROR:  (.*)$/gm;

// The primary messages of the ERROR lines, in order.
export function errorMessages(stderr: string): string[] {
  return [...stderr.matchAll(ERROR_LINE)].map((match) => match[1]);
}

// Return the primary message of the last ERROR line, or undefined when stderr has no ERROR line.
// A psql that runs with ON_ERROR_STOP=1 stops at its first error, so its last ERROR is that error.
export function errorMessage(stderr: string): string | undefined {
  return errorMessages(stderr).at(-1);
}
