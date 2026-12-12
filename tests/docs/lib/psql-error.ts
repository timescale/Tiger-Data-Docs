// Find the messages that psql printed: its errors, warnings and notices.
//
// The stderr of psql holds more than the primary message. It holds the DETAIL, HINT and CONTEXT
// lines, and the LINE echo of a failed statement. These lines can contain any text, so a check of
// a message must not read them.

export type Severity = "ERROR" | "WARNING" | "NOTICE";

// The primary messages of the lines with this severity, in order. A line has an optional
// "psql:<file>:<line>: " prefix, the severity, two spaces, and the primary message.
export function messages(stderr: string, severity: Severity): string[] {
  const line = new RegExp(`^(?:psql:[^:\\n]*:\\d+: )?${severity}:  (.*)$`, "gm");
  return [...stderr.matchAll(line)].map((match) => match[1]);
}

// The primary messages of the ERROR lines, in order.
export function errorMessages(stderr: string): string[] {
  return messages(stderr, "ERROR");
}

// Return the primary message of the last ERROR line, or undefined when stderr has no ERROR line.
// A psql that runs with ON_ERROR_STOP=1 stops at its first error, so its last ERROR is that error.
export function errorMessage(stderr: string): string | undefined {
  return errorMessages(stderr).at(-1);
}
