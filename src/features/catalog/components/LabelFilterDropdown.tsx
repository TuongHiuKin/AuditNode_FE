import React, { useState, useRef, useEffect } from "react";
import { Filter, Check, ChevronDown, Search } from "lucide-react";
import apiClient from "@/shared/api/client";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import type { CatalogPage } from "@/shared/catalog/types";

/** The server accepts at most this many label ids on a list request. */
export const MAX_SELECTED_LABELS = 20;

interface LabelFilterDropdownProps {
  selectedKeys: string[];
  onChange: (selectedKeys: string[]) => void;
}

interface LabelOption {
  id: string;
  key: string;
  value: string;
}

function pageItems(data: CatalogPage<LabelOption> | LabelOption[]): LabelOption[] {
  return Array.isArray(data) ? data : data.items ?? [];
}

export function LabelFilterDropdown({ selectedKeys, onChange }: LabelFilterDropdownProps) {
  const access = useCatalogAccess();
  const [availableLabels, setAvailableLabels] = useState<LabelOption[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [limitReached, setLimitReached] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  const selectedKeysRef = useRef(selectedKeys);
  const previousScopeRef = useRef(`${access.principalId}:${access.view}:${access.filters.ownerUserId ?? "all"}`);
  onChangeRef.current = onChange;
  selectedKeysRef.current = selectedKeys;

  // The dropdown asks for labels itself so a paged read keeps the list fresh with the chosen view.
  useEffect(() => {
    let cancelled = false;
    setAvailableLabels([]);
    setNextCursor(null);
    setHasNextPage(false);
    void (async () => {
      try {
        const response = await apiClient.get<CatalogPage<LabelOption> | LabelOption[]>("/api/v1/labels", {
          params: {
            view: access.view,
            limit: 25,
            ownerUserId: access.filters.ownerUserId || undefined,
          },
          catalogRequest: true,
          catalogView: access.view,
        });
        if (cancelled) return;
        const data = response.data;
        setAvailableLabels(pageItems(data));
        setNextCursor(Array.isArray(data) ? null : data.nextCursor ?? null);
        setHasNextPage(Array.isArray(data) ? false : Boolean(data.hasNextPage));
      } catch {
        if (cancelled) return;
        setAvailableLabels([]);
        setNextCursor(null);
        setHasNextPage(false);
      }
    })();
    return () => { cancelled = true; };
  }, [access.filters.ownerUserId, access.principalId, access.view]);

  const loadMore = async () => {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const response = await apiClient.get<CatalogPage<LabelOption> | LabelOption[]>("/api/v1/labels", {
        params: {
          view: access.view,
          limit: 25,
          cursor: nextCursor,
          ownerUserId: access.filters.ownerUserId || undefined,
        },
        catalogRequest: true,
        catalogView: access.view,
      });
      const data = response.data;
      const more = pageItems(data);
      setAvailableLabels((current) => {
        const seen = new Set(current.map((label) => label.id));
        return [...current, ...more.filter((label) => !seen.has(label.id))];
      });
      setNextCursor(Array.isArray(data) ? null : data.nextCursor ?? null);
      setHasNextPage(Array.isArray(data) ? false : Boolean(data.hasNextPage));
    } catch {
      // Keep the loaded labels; the next click tries again.
    } finally {
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    const scope = `${access.principalId}:${access.view}:${access.filters.ownerUserId ?? "all"}`;
    const scopeChanged = previousScopeRef.current !== scope;
    previousScopeRef.current = scope;
    setSearchTerm("");
    setIsOpen(false);
    setLimitReached(false);
    if (scopeChanged && selectedKeysRef.current.length > 0) onChangeRef.current([]);
  }, [access.filters.ownerUserId, access.principalId, access.view]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const toggleLabel = (id: string) => {
    if (selectedKeys.includes(id)) {
      setLimitReached(false);
      onChange(selectedKeys.filter((selected) => selected !== id));
      return;
    }
    if (selectedKeys.length >= MAX_SELECTED_LABELS) {
      setLimitReached(true);
      return;
    }
    onChange([...selectedKeys, id]);
  };

  const selectedCount = selectedKeys.length;

  const filteredLabels = availableLabels.filter(l =>
    l.value.toLowerCase().includes(searchTerm.toLowerCase()) ||
    l.key.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={`
          flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm font-body
          transition-all duration-200 cursor-pointer select-none
          h-[34px]
          ${isOpen
            ? "bg-background border-primary/60 text-foreground shadow-[0_0_8px_oklch(0.62_0.22_25/0.15)]"
            : "bg-background border-border text-foreground hover:border-primary/40"
          }
        `}
      >
        <Filter className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate flex-1 text-left">Labels</span>
        {selectedCount > 0 && (
          <span className="bg-primary/20 text-primary-strong px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0">
            {selectedCount}
          </span>
        )}
        <ChevronDown className={`size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`} />
      </button>

      {isOpen && (
        <div className="absolute top-full left-0 mt-2 w-64 bg-panel border border-border rounded-xl shadow-2xl z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150">
          <div className="p-2 border-b border-border bg-surface/50 flex items-center gap-2">
            <Search className="size-3.5 text-muted-foreground shrink-0" />
            <input
              type="text"
              placeholder="Search labels..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none border-none p-0"
              autoFocus
            />
          </div>
          <div className="max-h-[250px] overflow-y-auto p-1.5 flex flex-col gap-0.5">
            {filteredLabels.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground text-center italic">
                {searchTerm ? "No matches found" : "No labels found"}
              </p>
            ) : (
              filteredLabels.map((label) => {
                const isSelected = selectedKeys.includes(label.id);
                return (
                  <button
                    key={label.id}
                    onClick={() => toggleLabel(label.id)}
                    className="flex items-center gap-2 w-full px-2 py-2 rounded-lg text-left transition-colors hover:bg-surface-hover group"
                  >
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <span className="shrink-0 text-[9px] font-mono font-bold text-muted-foreground uppercase bg-surface border border-border rounded px-1 py-0.5 leading-none">
                        {label.key}:
                      </span>
                      <span className="text-xs font-mono font-semibold text-foreground uppercase truncate">
                        {label.value}
                      </span>
                    </div>
                    <div className={`w-4 h-4 rounded border flex items-center justify-center transition-colors shrink-0 ${
                      isSelected ? "bg-primary border-primary" : "border-border group-hover:border-primary/40"
                    }`}>
                      {isSelected && <Check size={10} className="text-primary-foreground" />}
                    </div>
                  </button>
                );
              })
            )}
            {selectedCount > 0 && (
              <button
                type="button"
                onClick={() => { setLimitReached(false); onChange([]); }}
                className="mt-1 rounded-lg border border-border px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                Clear labels
              </button>
            )}
            {hasNextPage && (
              <button type="button" onClick={() => void loadMore()} disabled={isLoadingMore} className="mt-1 rounded-lg border border-border px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
                {isLoadingMore ? "Loading…" : "Load more labels"}
              </button>
            )}
          </div>
          {(limitReached || selectedCount >= MAX_SELECTED_LABELS) && (
            <p role="status" className="border-t border-border bg-surface/60 px-2 py-1.5 text-[11px] text-muted-foreground">
              You can choose at most 20 labels.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
