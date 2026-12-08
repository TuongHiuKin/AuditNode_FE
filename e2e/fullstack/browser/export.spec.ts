import { test, expect, type Download, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";
import { loginAs } from "../../fixtures/actors";

const CSV_HEADER = ["IP Address", "Hostname", "OS Type", "Environment", "Status", "Datacenter", "Labels"];
const stamp = Date.now();
const marker = `exp${stamp}`;
const plainHostname = `export-${marker}`;
const plainIp = `10.8.${stamp % 200}.2`;
const formulaHostname = `=HYPERLINK("http://example.test")`;
const formulaIp = `10.7.${stamp % 200}.3`;

/**
 * Reads a CSV with the same rules a spreadsheet uses: a quoted field may hold commas and a doubled
 * quote is a literal one. The exporter only quotes when it has to, so splitting on commas would
 * misread the formula row.
 */
function csvRows(raw: string): string[][] {
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (quoted) {
      if (character === String.fromCharCode(34)) {
        if (content[index + 1] === String.fromCharCode(34)) { field += character; index += 1; }
        else quoted = false;
      } else field += character;
      continue;
    }
    if (character === String.fromCharCode(34)) { quoted = true; continue; }
    if (character === ",") { row.push(field); field = ""; continue; }
    if (character === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    if (character === "\r") continue;
    field += character;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

test.describe("Inventory export: Excel and CSV", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginAs(page, "owner", "/inventory/servers");
    await registerServer(page, plainHostname, plainIp);
    await registerServer(page, formulaHostname, formulaIp);
    await context.close();
  });

  test("writes the selected server rows to a csv file", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    await filterTo(page, marker);
    expect(await tableRows(page)).toBeGreaterThan(0);

    await page.getByRole("button", { name: /^Export$/ }).click();
    await page.getByRole("button", { name: /Selective Raw Data/ }).click();
    await expect(page.getByText(/Export Selection Mode/)).toBeVisible();
    await selectFirstRow(page);

    const download = await exportNow(page);
    expect(download.suggestedFilename()).toMatch(/^My_Catalog_Servers_AuditExport_\d{4}-\d{2}-\d{2}\.csv$/);

    const table = csvRows(await readFile(await download.path(), "utf8"));
    expect(table[0]).toEqual(CSV_HEADER);

    // Exactly one row was selected, so the file holds one row.
    const dataRows = table.slice(1).filter((row) => row.some((cell) => cell.length > 0));
    expect(dataRows).toHaveLength(1);
    expect(dataRows[0][0]).toBe(plainIp);
    expect(dataRows[0][1]).toBe(plainHostname);
  });

  test("writes the selected server rows to an xlsx file", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    await filterTo(page, marker);
    expect(await tableRows(page)).toBeGreaterThan(0);

    await page.getByRole("button", { name: /^Export$/ }).click();
    await page.getByRole("button", { name: /Selective Excel Export/ }).click();
    await expect(page.getByText(/Export Selection Mode/)).toBeVisible();
    await selectFirstRow(page);

    const download = await exportNow(page);
    expect(download.suggestedFilename()).toMatch(/^My_Catalog_Servers_AuditExport_\d{4}-\d{2}-\d{2}\.xlsx$/);

    const workbook = XLSX.read(await readFile(await download.path()), { type: "buffer" });
    const sheet = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 }) as unknown[][];
    expect(sheet[0]).toEqual(CSV_HEADER);

    const dataRows = sheet.slice(1).filter((row) => row.some((cell) => cell !== null && cell !== ""));
    expect(dataRows).toHaveLength(1);
    expect(dataRows[0][1]).toBe(plainHostname);
  });

  test("writes a leading formula character as text, not as a formula", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    await filterTo(page, "HYPERLINK");
    expect(await tableRows(page)).toBeGreaterThan(0);

    await page.getByRole("button", { name: /^Export$/ }).click();
    await page.getByRole("button", { name: /Selective Raw Data/ }).click();
    await expect(page.getByText(/Export Selection Mode/)).toBeVisible();
    await selectFirstRow(page);

    const download = await exportNow(page);
    const rows = csvRows(await readFile(await download.path(), "utf8"));
    const exported = rows.slice(1).flat().find((cell) => cell.includes("HYPERLINK"));

    // Without the leading quote a spreadsheet evaluates the cell when the file is opened.
    expect(exported).toBeDefined();
    expect(exported!.startsWith("\u0027")).toBe(true);
    expect(exported!.slice(1)).toBe(formulaHostname);
  });

  test("writes only the rows left by an active filter", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");

    const unfiltered = await tableRows(page);
    await filterTo(page, marker);
    const filtered = await tableRows(page);
    expect(filtered).toBeGreaterThan(0);
    expect(filtered).toBeLessThan(unfiltered);

    await page.getByRole("button", { name: /^Export$/ }).click();
    await page.getByRole("button", { name: /Selective Raw Data/ }).click();
    await expect(page.getByText(/Export Selection Mode/)).toBeVisible();
    await selectEveryFilteredRow(page);
    const download = await exportNow(page);
    const rows = csvRows(await readFile(await download.path(), "utf8"));
    const dataRows = rows.slice(1).filter((row) => row.some((cell) => cell.length > 0));

    expect(dataRows).toHaveLength(filtered);
    expect(dataRows.every((row) => row.join(" ").includes(marker))).toBe(true);
  });

  async function selectFirstRow(page: Page): Promise<void> {
    await page.locator("tbody tr").first().click();
    await expect(page.getByText(/1 entities selected/)).toBeVisible();
  }


  async function selectEveryFilteredRow(page: Page): Promise<void> {
    await page.locator("thead th").first().locator("div").first().click();
    await expect(page.getByText(/entities selected/)).toBeVisible();
  }

  async function exportNow(page: Page): Promise<Download> {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: /Export Now/ }).click();
    return pending;
  }

  async function tableRows(page: Page): Promise<number> {
    await expect(page.locator("tbody")).toBeVisible();
    return page.locator("tbody tr").count();
  }

  async function filterTo(page: Page, needle: string): Promise<void> {
    await page.getByPlaceholder("Filter results...").fill(needle);
    await expect.poll(async () => page.locator("tbody tr").count()).toBeGreaterThan(0);
  }

  async function registerServer(page: Page, hostname: string, ipAddress: string): Promise<void> {
    await page.getByRole("button", { name: /^Register/ }).first().click();
    const modal = page.locator("#register-modal-wrapper");
    await expect(modal).toBeVisible();

    await modal.locator("#datacenterId").selectOption({ index: 1 });
    await modal.locator("#ipAddress").fill(ipAddress);
    await modal.locator("#hostname").fill(hostname);
    await modal.locator("#osType").fill("Linux");
    await modal.locator("#environment").selectOption("Development");
    await modal.locator("#status").selectOption("Active");
    await modal.getByRole("button", { name: /Submit Server/ }).click();

    await expect(modal).toBeHidden({ timeout: 15_000 });
  }
});
