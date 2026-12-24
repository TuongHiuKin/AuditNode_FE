import type { TopologyEmptyReason } from "@/features/dependency-graph/topology-types";

const COPY: Record<TopologyEmptyReason, { title: string; hint: string }> = {
  "no-servers": {
    title: "No servers recorded yet",
    hint: "Add a server on the Inventory page and it appears on this map.",
  },
  "no-matches": {
    title: "No server matches the filter",
    hint: "Change the environment or datacenter filter to see the rest of the inventory.",
  },
};

/** Says why the map is empty: nothing recorded, or nothing left after the filters. */
export function TopologyEmptyState({ reason }: { reason: TopologyEmptyReason }) {
  const copy = COPY[reason];
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <p className="text-sm font-semibold text-foreground">{copy.title}</p>
      <p className="max-w-sm text-xs text-muted-foreground">{copy.hint}</p>
    </div>
  );
}
