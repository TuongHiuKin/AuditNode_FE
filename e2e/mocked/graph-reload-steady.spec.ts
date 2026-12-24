import { test, expect, type Page, type Route } from "@playwright/test";

/**
 * FE-238: a reload of the dependency graph never hides or moves a box that is already drawn.
 *
 * The page reads the graph again on every visit. The answer to the first read is drawn, and when
 * the answer to this visit's read arrives it is applied to the same canvas. If the applied node
 * objects arrive without the size React Flow measured (`measured`), React Flow sets every box to
 * `visibility: hidden` and draws the applications at the corner of their server until it has
 * measured them again, about 50 ms. A mouse press in that gap grabs the server, so no
 * connection is drawn.
 *
 * jsdom has no layout and no ResizeObserver, so the timing can only be seen in a browser. The API
 * is mocked. Every animation frame after the second visit drew its boxes is recorded: no node
 * may be hidden in any of them and no node may change its transform.
 */

const DESKTOP = { width: 1440, height: 900 };

type SavedPayload = { version: number; nodes: unknown[]; edges: unknown[] };

type SampledNode = { id: string; hidden: boolean; transform: string };
type Sample = SampledNode[];

type SteadyRecorder = {
  frames: Sample[];
  /** Index of the first frame in which every box was drawn and visible; null until then. */
  start: number | null;
  stop: boolean;
  expected: number;
};

function serverDto(id: string, applicationCount: number) {
  return {
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    labels: [],
    canEdit: true,
    applications: Array.from({ length: applicationCount }, (_, index) => ({
      id: `mapping-${id}-${index + 1}`,
      appId: `app-${id}-${index + 1}`,
      serverId: id,
      portMappingId: `mapping-${id}-${index + 1}`,
      name: `${id} app ${index + 1}`,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  };
}

function externalDto(id: string, name: string) {
  return {
    id,
    name,
    kind: "SaaS",
    provider: name,
    endpoint: null,
    protocol: "HTTPS",
    port: 443,
    environment: "Production",
    dependentApplicationCount: 1,
  };
}

const SERVERS = [serverDto("srv-a", 3), serverDto("srv-b", 2)];
const EXTERNALS = [externalDto("svc-stripe", "Stripe"), externalDto("svc-mail", "SendGrid")];
const CONNECTIONS = [
  {
    id: "dep-internal", sourceAppId: "app-srv-a-1", targetAppId: "app-srv-b-1",
    destinationPortMappingId: "mapping-srv-b-1", destinationServerId: "srv-b",
    externalServiceId: null, connectionType: "HTTP", canEdit: true,
  },
  {
    id: "dep-stripe", sourceAppId: "app-srv-a-2", targetAppId: null,
    destinationPortMappingId: null, destinationServerId: null,
    externalServiceId: "svc-stripe", connectionType: "HTTPS", canEdit: true,
  },
  {
    id: "dep-mail", sourceAppId: "app-srv-b-2", targetAppId: null,
    destinationPortMappingId: null, destinationServerId: null,
    externalServiceId: "svc-mail", connectionType: "HTTPS", canEdit: true,
  },
];

/** Every box the canvas draws for the mocked map: two servers, five applications, two externals. */
const NODE_COUNT = SERVERS.length
  + SERVERS.reduce((total, server) => total + server.applications.length, 0)
  + EXTERNALS.length;

const emptyCatalog = { items: [], nextCursor: null, hasNextPage: false };

async function mockApi(page: Page, control: { mapDelayMs: number }) {
  const writes: SavedPayload[] = [];
  let saved = { version: 1, nodes: [] as unknown[], edges: [] as unknown[] };

  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) => route.fulfill({ json: emptyCatalog }));
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: emptyCatalog }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: EXTERNALS }));
  await page.route(/\/api\/v1\/frames(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/map/, async (route) => {
    if (control.mapDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, control.mapDelayMs));
    }
    await route.fulfill({ json: { servers: SERVERS, externalServices: EXTERNALS, connections: CONNECTIONS } });
  });
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, async (route: Route) => {
    if (route.request().method() === "PUT") {
      const payload = route.request().postDataJSON() as SavedPayload;
      writes.push(payload);
      saved = { version: payload.version + 1, nodes: payload.nodes, edges: payload.edges };
      await route.fulfill({ json: {} });
      return;
    }
    await route.fulfill({ json: saved });
  });

  return { writes };
}

const saveButton = (page: Page) => page.getByRole("button", { name: /Save Network State/ });

/** Every box on the canvas is drawn (a count also counts hidden nodes). */
async function waitForEveryNodeVisible(page: Page): Promise<void> {
  await expect.poll(async () => page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node"));
    return {
      count: nodes.length,
      hidden: nodes.filter((element) => getComputedStyle(element).visibility === "hidden").length,
    };
  }), { timeout: 15000, message: "every box on the canvas is drawn" }).toEqual({ count: NODE_COUNT, hidden: 0 });
}

async function signInAndOpenDependencies(page: Page): Promise<void> {
  await page.setViewportSize(DESKTOP);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  // The app asks for a new token on boot, so the mocked refresh is registered only after the
  // sign-in submit; registered before it, the fresh browser context would be signed in already.
  await page.route(/\/api\/v1\/auth\/refresh$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page.getByRole("link", { name: "Dependencies", exact: true }).click();
  await expect(page).toHaveURL(/\/dependency-manager$/);
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
  await waitForEveryNodeVisible(page);
  // Let the first fitView settle, so the second visit starts from a drawn canvas.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/**
 * Records every animation frame from the moment it is installed. The first frame in which the
 * canvas holds all its boxes and every one of them is visible is marked as the start; the second
 * visit's answer lands after that, while the recorder is still running.
 *
 * Written as a function a page can run: inline before a visit, and at document start
 * (addInitScript) for a full page reload.
 */
function installSteadyRecorder(expected: number): void {
  const holder = window as unknown as { __graphSteady?: SteadyRecorder };
  const recorder: SteadyRecorder = { frames: [], start: null, stop: false, expected };
  holder.__graphSteady = recorder;
  const tick = () => {
    if (recorder.stop) return;
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node"));
    const frame: Sample = nodes.map((element) => ({
      id: element.getAttribute("data-id") ?? "",
      hidden: getComputedStyle(element).visibility === "hidden",
      transform: element.style.transform,
    }));
    recorder.frames.push(frame);
    if (recorder.start === null && frame.length === recorder.expected && frame.every((node) => !node.hidden)) {
      recorder.start = recorder.frames.length - 1;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function startRecording(page: Page): Promise<void> {
  await page.evaluate(installSteadyRecorder, NODE_COUNT);
}

async function stopRecording(page: Page): Promise<{ frames: Sample[]; start: number | null }> {
  return page.evaluate(() => {
    const holder = window as unknown as { __graphSteady?: SteadyRecorder };
    const recorder = holder.__graphSteady;
    if (!recorder) return { frames: [], start: null };
    recorder.stop = true;
    return { frames: recorder.frames, start: recorder.start };
  });
}

/** How many frames the recorder holds in total, and how many since the canvas was first drawn. */
async function recordedFrames(page: Page): Promise<{ total: number; sinceStart: number }> {
  return page.evaluate(() => {
    const recorder = (window as unknown as { __graphSteady?: SteadyRecorder }).__graphSteady;
    if (!recorder) return { total: 0, sinceStart: 0 };
    return {
      total: recorder.frames.length,
      sinceStart: recorder.start === null ? 0 : recorder.frames.length - recorder.start,
    };
  });
}

/**
 * Waits until the recorder holds more than `count` frames since the canvas was first drawn
 * completely. Letting the recorder count the frames, instead of waiting a fixed number of
 * animation frames, keeps the sample the same however many frames the browser drew in between.
 */
async function waitForRecordedFrames(page: Page, count: number): Promise<void> {
  await expect.poll(async () => (await recordedFrames(page)).sinceStart, {
    timeout: 5000,
    message: `the recorder draws more than ${count} frames after the canvas was drawn`,
  }).toBeGreaterThan(count);
}

/** What a box that was already drawn did in the recorded frames: hidden again, or moved. */
function steadyProblems(afterStart: Sample[]): string[] {
  const first = afterStart[0];
  const place = new Map(first.map((node) => [node.id, node.transform]));
  const problems = new Set<string>();
  afterStart.forEach((frame, index) => {
    if (frame.length !== first.length) {
      problems.add(`frame ${index}: ${frame.length} boxes on the canvas, expected ${first.length}`);
    }
    for (const node of frame) {
      if (node.hidden) problems.add(`${node.id} is hidden again`);
      else if (place.get(node.id) !== node.transform) {
        problems.add(`${node.id} moved from ${place.get(node.id)} to ${node.transform}`);
      }
    }
    for (const node of first) {
      if (!frame.some((seen) => seen.id === node.id)) problems.add(`${node.id} left the canvas`);
    }
  });
  return [...problems];
}

test.describe("A reload of the dependency graph keeps every drawn box steady", () => {
  test("the answer of a second visit, held back 200 ms, hides no box and moves none", async ({ page }) => {
    const control = { mapDelayMs: 0 };
    await mockApi(page, control);
    await signInAndOpenDependencies(page);

    // Leave the canvas for Inventory: the page unmounts and the visit that follows is a new one.
    await page.getByRole("link", { name: "Inventory", exact: true }).first().click();
    await expect(page).toHaveURL(/\/inventory/);
    await expect(page.locator(".react-flow__node")).toHaveCount(0);

    // The answer to this visit's map read is held back 200 ms, after the canvas drew its boxes.
    control.mapDelayMs = 200;
    await startRecording(page);

    const answerPromise = page.waitForResponse((response) =>
      response.url().includes("/api/v1/topology/map") && response.request().method() === "GET",
    { timeout: 15000 });
    await page.getByRole("link", { name: "Dependencies", exact: true }).click();
    await expect(page).toHaveURL(/\/dependency-manager$/);

    const answer = await answerPromise;
    expect(answer.status(), "the second visit's map answer arrived").toBe(200);
    // The button is enabled only after this visit's answer has been applied to the canvas.
    await expect(saveButton(page), "the graph of this visit is loaded").toBeEnabled({ timeout: 15000 });
    // Sample a few more frames after the answer was applied: the hide lasts about 50 ms. The
    // recorder counts the frames, so the sample is the same whatever the browser drew in between.
    const framesAtAnswer = (await recordedFrames(page)).total;
    await expect.poll(async () => {
      const { total, sinceStart } = await recordedFrames(page);
      return total - framesAtAnswer >= 6 && sinceStart > 6;
    }, { timeout: 5000, message: "frames are recorded after the answer was applied" }).toBe(true);

    const { frames, start } = await stopRecording(page);
    expect(start, "the recorder saw the second visit draw all its boxes").not.toBeNull();
    const afterStart = frames.slice(start!);
    expect(afterStart.length, "frames were recorded while and after the held-back answer landed")
      .toBeGreaterThan(6);
    expect(afterStart[0], "the first recorded frame holds every box").toHaveLength(NODE_COUNT);

    expect(
      steadyProblems(afterStart),
      `a box that was already drawn was hidden or moved by the reload:\n${steadyProblems(afterStart).join("\n")}`,
    ).toEqual([]);
  });

  test("a full page reload draws every box once and moves none after that", async ({ page }) => {
    await mockApi(page, { mapDelayMs: 0 });
    await signInAndOpenDependencies(page);

    // The recorder starts with the reloaded document, so its frames show the canvas being drawn.
    await page.addInitScript(installSteadyRecorder, NODE_COUNT);
    await page.reload();
    await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".react-flow__node-externalServiceNode")).toHaveCount(2, { timeout: 15000 });
    await waitForEveryNodeVisible(page);
    // Sample a few more frames after the canvas was drawn: nothing may hide or move.
    await waitForRecordedFrames(page, 6);

    const { frames, start } = await stopRecording(page);
    expect(start, "the recorder saw the reloaded page draw all its boxes").not.toBeNull();
    const afterStart = frames.slice(start!);
    expect(afterStart.length, "frames were recorded from the first fully drawn one").toBeGreaterThan(6);
    expect(afterStart[0], "the first recorded frame holds every box").toHaveLength(NODE_COUNT);

    expect(
      steadyProblems(afterStart),
      `a box that was already drawn was hidden or moved after the reload:\n${steadyProblems(afterStart).join("\n")}`,
    ).toEqual([]);
  });
});
