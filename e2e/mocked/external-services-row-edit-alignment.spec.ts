import { test, expect, type Page } from "@playwright/test";

/**
 * The External services row editor inside the inventory card: at 1440x900 the Name field starts
 * at the Name column's left padding, within 1 px of the header text and another row's Name.
 */

const DESKTOP = { width: 1440, height: 900 };
const STEP = 1;

const rows = [
  {
    id: "svc-stripe",
    name: "Stripe payments",
    kind: "SaaS",
    endpoint: "https://api.stripe.com",
    provider: "Stripe, Inc.",
    protocol: "HTTPS",
    port: 443,
    environment: "Production",
    notes: "Renewal handled by finance",
    ownerUserId: "mock-owner",
    dependentApplicationCount: 2,
  },
  {
    id: "svc-relay",
    name: "Legacy mail relay",
    kind: "SMTP",
    endpoint: "smtp.internal.example.test",
    provider: null,
    protocol: "SMTP",
    port: 587,
    environment: "UAT",
    notes: null,
    ownerUserId: "mock-owner",
    dependentApplicationCount: 0,
  },
];

async function mockApi(page: Page) {
  await page.route(/\/api\/v1\/auth\/(?:login|refresh)$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) =>
    route.fulfill({ json: rows }),
  );
  await page.route(/\/api\/v1\/external-services\/[^/?]+$/, (route) =>
    route.fulfill({ status: 204 }),
  );
}

test("the Name field of the row editor starts at the Name column's padding at 1440x900", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await page.goto("/login");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.locator("main").getByRole("link", { name: "Servers", exact: true })).toBeVisible({
    timeout: 20000,
  });

  await page.locator("main").getByRole("link", { name: "External services", exact: true }).click();
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });

  await page.getByRole("button", { name: "Edit Stripe payments" }).click();
  const editorRow = page.locator("main table tbody tr", { has: page.locator("input") }).first();
  const nameInput = editorRow.locator("td").first().locator("input");
  await expect(nameInput).toHaveValue("Stripe payments");

  const geometry = await page.evaluate(() => {
    const table = document.querySelector("main table") as HTMLTableElement;
    const headerCell = Array.from(table.querySelectorAll("thead th")).find(
      (cell) => (cell.textContent ?? "").trim() === "Name",
    ) as HTMLElement | undefined;
    const editing = Array.from(table.querySelectorAll("tbody tr")).find(
      (row) => row.querySelector("input") !== null,
    ) as HTMLTableRowElement | undefined;
    const normalRow = Array.from(table.querySelectorAll("tbody tr")).find(
      (row) => row !== editing && (row.querySelector("td")?.textContent ?? "").trim().length > 0,
    ) as HTMLTableRowElement | undefined;
    if (!headerCell || !editing || !normalRow) return null;

    const nameCell = editing.querySelector("td") as HTMLElement;
    const input = nameCell.querySelector("input") as HTMLInputElement;
    const headerBox = headerCell.getBoundingClientRect();
    const inputBox = input.getBoundingClientRect();
    const headerPadding = parseFloat(getComputedStyle(headerCell).paddingLeft);
    const cellPadding = parseFloat(getComputedStyle(nameCell).paddingLeft);
    const textNode = normalRow.querySelector("td")?.firstChild;
    let textLeft: number | null = null;
    if (textNode) {
      const range = document.createRange();
      range.selectNodeContents(textNode);
      textLeft = range.getBoundingClientRect().left;
    }
    return {
      headerLeft: headerBox.left,
      headerPadding,
      inputLeft: inputBox.left,
      cellPadding,
      textLeft,
    };
  });

  expect(
    geometry,
    "the Name header, an editing row and a normal row were not all on the page",
  ).not.toBeNull();
  const headerContentLeft = geometry!.headerLeft + geometry!.headerPadding;
  expect(
    Math.abs(geometry!.inputLeft - headerContentLeft),
    `the Name field starts at x=${geometry!.inputLeft.toFixed(2)} while the Name column's content starts at x=${headerContentLeft.toFixed(2)} (padding ${geometry!.headerPadding} px)`,
  ).toBeLessThanOrEqual(STEP);
  expect(geometry!.textLeft, "no text measured in another row's Name cell").not.toBeNull();
  expect(
    Math.abs(geometry!.inputLeft - geometry!.textLeft!),
    `the Name field starts at x=${geometry!.inputLeft.toFixed(2)} while another row's Name starts at x=${geometry!.textLeft!.toFixed(2)}`,
  ).toBeLessThanOrEqual(STEP);
});
