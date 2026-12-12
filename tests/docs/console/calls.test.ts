import { expect, test } from "@playwright/test";
import { callFailure } from "./calls.ts";

test("a validation error goes to the log with its types and names, and with no value", () => {
  // A wrong type of projectId: the message names the variable and the two types.
  expect(
    callFailure("DeletePATRecord", 200, [
      {
        message:
          'Variable "$projectId" of type "ID!" used in position expecting type "String!".',
        extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
      },
    ]),
  ).toBe(
    'DeletePATRecord failed GraphQL validation: Variable "$projectId" of type "ID!" used in position expecting type "String!".',
  );
  // A value in a validation message is hidden.
  expect(
    callFailure("UpdateUserRole", 400, [
      {
        message:
          'Variable "$userId" got invalid value "u-1234"; Expected type "ID!".',
      },
    ]),
  ).toBe(
    'UpdateUserRole failed GraphQL validation: Variable "$userId" got invalid value "<value>"; Expected type "ID!".',
  );
  expect(
    callFailure("UpdateUserRole", 400, [
      { message: 'Cannot query field "role" on type "Mutation".' },
    ]),
  ).toBe(
    'UpdateUserRole failed GraphQL validation: Cannot query field "role" on type "Mutation".',
  );
});

test("any other failure gives the status and the number of errors only", () => {
  expect(
    callFailure("DeletePATRecord", 200, [
      { message: "Credential abcd1234 not found for user@example.com" },
    ]),
  ).toBe("DeletePATRecord failed: HTTP 200, 1 errors");
  expect(callFailure("GetPATRecords", 500, [])).toBe(
    "GetPATRecords failed: HTTP 500, 0 errors",
  );
  // The guard aborted the call.
  expect(callFailure("CancelProjectInvite", 0, [])).toBe(
    "CancelProjectInvite failed: HTTP 0, 0 errors",
  );
});
