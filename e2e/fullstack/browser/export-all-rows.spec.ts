import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import {
  backend,
  createDatacenter,
  loginUi,
  newSession,
} from '../../fixtures/throwaway';

/**
 * "Export all matching rows" against the real backend: an owner has more servers than one page
 * of the list route holds, narrows the table with an active search, and the CSV of the export
 * button holds exactly the matching rows of every page in list order.
 */

const SERVER_HEADER = ['IP Address', 'Hostname', 'OS Type', 'Environment', 'Status', 'Datacenter', 'Labels'];
const PAGE_SIZE = 25;
const TOTAL_SERVERS = 105;
/** Hostnames that carry the search word: two in the first page of the export walk, two on the second. */
const MATCHING_POSITIONS = [7, 50, 101, 105];
const IMPORT_HEADER = ['Server Name', 'IP', 'Environment', 'App Code', 'App Name', 'Owner Team', 'Port', 'Protocol'];
const DATACENTER_NAME = 'Export All Rows DC';

/** Reads a CSV the way a spreadsheet does: quoted fields may hold commas and doubled quotes. */
function csvRows(raw: string): string[][] {
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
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
    if (character === ',') { row.push(field); field = ''; continue; }
    if (character === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (character === '\r') continue;
    field += character;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function workbook(rows: string[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([IMPORT_HEADER, ...rows]), 'Inventory');
  return XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
}

test('with an active search the CSV holds the matching rows of every page', async ({ page, request }) => {
  test.setTimeout(180_000);

  const owner = await newSession(request, 'expall');
  const datacenter = await createDatacenter(request, owner, DATACENTER_NAME);
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const octet = 1 + Math.floor(Math.random() * 200);
  const matching = new Set(MATCHING_POSITIONS);

  const hostname = (position: number) =>
    `exp-${run}-${String(position).padStart(3, '0')}-${matching.has(position) ? 'alpha' : 'beta'}`;
  const ipAddress = (position: number) => `10.${octet}.${Math.floor((position - 1) / 200) + 1}.${((position - 1) % 200) + 1}`;

  const rows = Array.from({ length: TOTAL_SERVERS }, (_, index) => {
    const position = index + 1;
    return [
      hostname(position),
      ipAddress(position),
      'Development',
      `EX${run}${String(position).padStart(3, '0')}`,
      `Export row ${position}`,
      'QA',
      String(8000 + position),
      'TCP',
    ];
  });

  const imported = await request.post(`${backend}/api/v1/inventory/import`, {
    headers: owner.headers,
    multipart: {
      file: {
        name: 'inventory.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: workbook(rows),
      },
    },
  });
  expect(imported.status(), 'precondition: import the servers').toBe(200);
  const importResult = await imported.json() as { savedCount: number; errors: unknown[]; conflicts: unknown[] };
  expect(importResult.errors, 'import errors').toEqual([]);
  expect(importResult.conflicts, 'import conflicts').toEqual([]);
  expect(importResult.savedCount, 'imported rows').toBe(TOTAL_SERVERS);
  expect(datacenter.name, 'precondition: datacenter').toBe(DATACENTER_NAME);

  await loginUi(page, owner.account);
  const main = page.locator('main');
  const filter = main.getByPlaceholder('Filter results...');
  await expect(filter).toBeVisible({ timeout: 15_000 });

  // One page of the table holds 25 rows while the owner has 105 servers.
  await expect(main.locator('tbody tr')).toHaveCount(PAGE_SIZE, { timeout: 15_000 });

  await filter.fill('alpha');
  await expect(main.locator('tbody tr')).toHaveCount(1, { timeout: 15_000 });
  await expect(main.locator('tbody tr').first()).toContainText(hostname(7));

  await main.getByRole('button', { name: 'Export', exact: true }).click();
  await main.getByRole('button', { name: /^Selective Raw Data/ }).click();
  await expect(main.getByText('Export Selection Mode')).toBeVisible();

  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await main.getByRole('button', { name: 'Export all matching rows', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.csv$/i);

  const table = csvRows(await readFile(await download.path(), 'utf8'));
  expect(table[0], 'the CSV header').toEqual(SERVER_HEADER);
  const dataRows = table.slice(1).filter((row) => row.some((cell) => cell.length > 0));

  const expected = MATCHING_POSITIONS.map((position) => [
    ipAddress(position),
    hostname(position),
    'Unknown',
    'Development',
    'Active',
    DATACENTER_NAME,
    'N/A',
  ]);
  expect(dataRows, 'every matching row of all pages, in list order').toEqual(expected);
});
