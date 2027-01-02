import { expect, test } from "@playwright/test";

/**
 * `npm run e2e:deploy` runs this project in two phases: the default stack, where self-registration
 * stays closed, and a second stack started with the variable that opens it, marked by
 * `E2E_DEPLOY_REGISTRATION_OPEN=1`.
 */
const registrationOpen = process.env.E2E_DEPLOY_REGISTRATION_OPEN === "1";

test.describe("self-registration through the proxy", () => {
  test("answers 403 with a JSON message by default and the form shows it", async ({ page, request }) => {
    test.skip(registrationOpen, "the stack runs with registration open in the second phase");

    const suffix = Date.now().toString(36);
    const account = {
      username: `reg-${suffix}`,
      email: `reg-${suffix}@auditnode.local`,
      password: "LongEnough!Pass1",
    };

    const response = await request.post("/api/v1/auth/register", { data: account });
    expect(response.status(), "registration is closed by default").toBe(403);
    expect(response.headers()["content-type"], "the refusal is JSON").toContain("application/json");
    const body = await response.json() as { message?: unknown };
    expect(typeof body.message, "the 403 carries a JSON message").toBe("string");
    const message = (body.message as string).trim();
    expect(message.length).toBeGreaterThan(0);

    await page.goto("/register");
    await page.locator("#reg-username").fill(account.username);
    await page.locator("#reg-email").fill(account.email);
    await page.locator("#reg-password").fill(account.password);
    await page.locator("#reg-confirm-password").fill(account.password);
    await page.locator("#register-submit").click();
    await expect(page.getByText(message).first(), "the existing form shows the message").toBeVisible({ timeout: 10_000 });
  });

  test("works when the stack is started with the variable set", async ({ request }) => {
    test.skip(!registrationOpen, "needs the stack started with registration enabled");

    const suffix = Date.now().toString(36);
    const response = await request.post("/api/v1/auth/register", {
      data: {
        username: `reg-${suffix}`,
        email: `reg-${suffix}@auditnode.local`,
        password: "LongEnough!Pass1",
      },
    });
    expect(response.status(), "the same request creates the account once registration is open").toBe(201);
  });
});
