// Seeds three services that live on the simulated probe network, with probing turned on.
// Everything goes through the public API; nothing writes to the database. Re-running against a
// stack that still holds the previous seed reuses its rows instead of failing on the conflict.
const backend = process.env.E2E_BACKEND_URL ?? "http://localhost:21000";
const suffix = process.env.E2E_SIM_SUFFIX ?? Date.now().toString(36);

const services = [
  { name: "web", ip: "10.213.77.11", port: 80, app: "Checkout" },
  { name: "api", ip: "10.213.77.12", port: 8081, app: "Orders" },
  { name: "queue", ip: "10.213.77.13", port: 9092, app: "Events" },
];

async function call(path, { method = "GET", token, body, allowConflict = false } = {}) {
  const response = await fetch(`${backend}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (response.status === 409 && allowConflict) return null;
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
} 

const items = (page) => (Array.isArray(page) ? page : (page?.items ?? []));

const login = await call("/api/v1/auth/login", {
  method: "POST",
  body: { username: process.env.E2E_OWNER_USERNAME, password: process.env.E2E_OWNER_PASSWORD },
});
const token = login.accessToken;

const datacenter = await call("/api/v1/datacenters", {
  method: "POST", token, body: { name: `sim-${suffix}`, location: "Simulated" },
});

for (const service of services) {
  const existingServers = items(await call("/api/v1/servers?limit=100", { token }));
  const server = existingServers.find((candidate) => candidate.ipAddress === service.ip)
    ?? await call("/api/v1/servers", {
      method: "POST", token,
      body: {
        datacenterId: datacenter.id,
        ipAddress: service.ip,
        hostname: `sim-${service.name}-${suffix}`,
        osType: "Linux",
        environment: "Development",
        status: "Active",
        labels: [],
      },
      allowConflict: true,
    });
  if (!server) continue;

  const appCode = `sim-${service.name}-${suffix}`;
  const existingApps = items(await call("/api/v1/applications?limit=100", { token }));
  if (!existingApps.some((candidate) => candidate.appCode === appCode)) {
    await call("/api/v1/applications", {
      method: "POST", token,
      body: {
        appCode,
        appName: `${service.app} (${suffix})`,
        ownerTeam: "e2e",
        risk: "Low",
        labels: [],
        deployment: { serverId: server.id, portNumber: service.port, protocol: "TCP" },
      },
      allowConflict: true,
    });
  }
} 

const statusList = await call("/api/v1/probe-status", { token });
const rows = items(statusList);
for (const service of services) {
  const row = rows.find((candidate) => candidate.portNumber === service.port
    && candidate.serverIpAddress === service.ip);
  if (!row) throw new Error(`no probe row for ${service.name} on ${service.ip}`);
  await call(`/api/v1/probe-status/${row.portMappingId}/settings`, {
    method: "PUT", token, body: { enabled: true, kind: "TCP", httpPath: null },
  });
} 

console.log(JSON.stringify({ suffix, services: services.map((s) => s.name) }));
