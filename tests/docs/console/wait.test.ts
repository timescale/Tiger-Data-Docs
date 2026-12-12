import { expect, test } from "@playwright/test";
import { actThenWait } from "./console.ts";

// A wait that ends after `ms` with the value, or with the error.
const later = <T>(ms: number, value: T | Error): Promise<T> =>
  new Promise((resolve, reject) =>
    setTimeout(
      () => (value instanceof Error ? reject(value) : resolve(value)),
      ms,
    ),
  );

test("gives the result of the wait after an action that takes", async () => {
  expect(await actThenWait(later(10, "answer"), async () => {})).toBe("answer");
  await expect(
    actThenWait(later(10, new Error("the wait timed out")), async () => {}),
  ).rejects.toThrow("the wait timed out");
});

test("fails with the error of the action, and the wait that ends later is no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const record = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", record);
  try {
    await expect(
      actThenWait(later(20, new Error("the wait timed out")), async () => {
        throw new Error("the click failed");
      }),
    ).rejects.toThrow("the click failed");
    // Let the wait end, and let Node report a rejection that nothing handles.
    await later(50, null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", record);
  }
});
