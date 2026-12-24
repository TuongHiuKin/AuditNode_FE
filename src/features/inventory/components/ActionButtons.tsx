import { Edit2, Network, Trash2 } from "lucide-react";
import type { CatalogCapabilities } from "@/shared/catalog/types";

interface ActionButtonsProps {
  onDepClick?: () => void;
  onEditClick?: () => void;
  onDeleteClick?: () => void;
  capabilities?: Pick<CatalogCapabilities, "canEditProperties" | "canDelete">;
  /** The id of the Edit button, so the row editor can hand the focus back to it when it closes. */
  editButtonId?: string;
}

/**
 * The three actions of an inventory row. Each button carries a fixed accessible name, so the
 * icons can be told apart by name; a right the caller lacks is told by the title and the
 * disabled state.
 */
export function ActionButtons({ onDepClick, onEditClick, onDeleteClick, capabilities, editButtonId }: ActionButtonsProps) {
  const canEditInventory = capabilities?.canEditProperties === true;
  const canDelete = capabilities?.canDelete === true;

  return (
    <div className="flex items-center justify-center gap-1">
      <button
        id={editButtonId}
        aria-label="Edit"
        onClick={(e) => {
          e.stopPropagation();
          if (canEditInventory) onEditClick?.();
        }}
        disabled={!canEditInventory}
        className={`p-1.5 rounded-md transition-colors ${
          canEditInventory
            ? "text-muted-foreground hover:text-foreground hover:bg-surface-hover"
            : "text-muted-foreground/40 cursor-not-allowed"
        }`}
        title={!canEditInventory ? "You do not have permission to do this." : "Edit"}
      >
        <Edit2 size={16} />
      </button>
      <button
        aria-label="View dependency"
        onClick={(e) => {
          e.stopPropagation();
          onDepClick?.();
        }}
        className="p-1.5 text-muted-foreground hover:text-primary-strong hover:bg-primary/10 rounded-md transition-colors"
        title="View Dependency"
      >
        <Network size={16} />
      </button>
      <button
        aria-label="Delete"
        onClick={(e) => {
          e.stopPropagation();
          if (canDelete) onDeleteClick?.();
        }}
        disabled={!canDelete}
        className={`p-1.5 rounded-md transition-colors ${
          canDelete
            ? "text-muted-foreground hover:text-danger hover:bg-danger/10"
            : "text-muted-foreground/40 cursor-not-allowed"
        }`}
        title={!canDelete ? "You do not have permission to delete this resource." : "Delete"}
      >
        <Trash2 size={16} />
      </button>
    </div>
  );
}
