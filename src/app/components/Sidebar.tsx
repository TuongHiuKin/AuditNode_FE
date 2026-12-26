import { useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate } from "react-router";
import { Server, Network, Workflow, Activity, ChevronsLeft, ChevronsRight, LogOut, Users, Cloud, ScrollText, LayoutDashboard, X } from "lucide-react";
import { useRBAC } from "@/shared/auth/useRBAC";
import { useAuth } from "@/shared/auth/AuthContext";
import { startPagePath } from "@/shared/auth/startPage";
import { useMobileNav } from "@/app/hooks/useMobileNav";

/**
 * Navigation by role: a SystemAdmin is an administrator and sees the Administration group above
 * the Infrastructure group, while every other user sees the Infrastructure group only. An
 * administrator also uses the work pages (this replaces the earlier administration-only
 * navigation).
 */
const infrastructureSection = {
  group: "Infrastructure",
  items: [
    { name: "Inventory", path: "/inventory", icon: Server },
    { name: "Topology Map", path: "/topology", icon: Network },
    { name: "Dependencies", path: "/dependency-manager", icon: Workflow },
    { name: "External services", path: "/external-services", icon: Cloud },
  ],
};

const administrationSection = {
  group: "Administration",
  items: [
    { name: "Overview", path: "/admin/overview", icon: LayoutDashboard },
    { name: "Users", path: "/admin/users", icon: Users },
    { name: "Audit log", path: "/admin/audit-log", icon: ScrollText },
  ],
};

const administrationNavGroups = [administrationSection, infrastructureSection];
const infrastructureNavGroups = [infrastructureSection];

function getInitials(username: string): string {
  return username
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

export function Sidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const { isMobile, open: mobileOpen, setOpen: setMobileOpen } = useMobileNav();
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const { user, logout } = useAuth();
  const { isSystemAdmin, roles } = useRBAC();
  const startPage = startPagePath(roles);
  const asideRef = useRef<HTMLElement>(null);
  const profileContainerRef = useRef<HTMLDivElement>(null);
  const avatarButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState({ left: 0, bottom: 0, width: 0 });
  const username = user?.username ?? "User";
  const initials = getInitials(username);

  const updatePosition = useCallback(() => {
    if (!avatarButtonRef.current) return;
    const avatarRect = avatarButtonRef.current.getBoundingClientRect();
    const asideRect = asideRef.current?.getBoundingClientRect();

    if (collapsed && asideRect) {
      // When collapsed: popup floats cleanly to the right of the sidebar border line with an 8px margin
      setMenuPos({
        left: asideRect.right + 8,
        bottom: Math.max(12, window.innerHeight - avatarRect.bottom),
        width: 200,
      });
    } else {
      // When expanded: the popup sits above the profile card, 8px clear of the row's top line.
      const footerTop = profileContainerRef.current?.getBoundingClientRect().top ?? avatarRect.top - 12;
      setMenuPos({
        left: avatarRect.left,
        bottom: window.innerHeight - footerTop + 8,
        width: avatarRect.width,
      });
    }
  }, [collapsed]);

  useEffect(() => {
    if (!isProfileOpen) return;
    updatePosition();

    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        profileContainerRef.current && !profileContainerRef.current.contains(target) &&
        menuRef.current && !menuRef.current.contains(target)
      ) {
        setIsProfileOpen(false);
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setIsProfileOpen(false);
    }

    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isProfileOpen, updatePosition]);

  return (
    <>
      {/* On a phone the sidebar is a drawer over the page, not a 256px column that eats it. */}
      {isMobile && mobileOpen && (
        <div
          data-testid="sidebar-backdrop"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-40 bg-background/70 backdrop-blur-sm md:hidden"
        />
      )}

      <aside
        ref={asideRef}
        id="app-sidebar"
        data-testid="app-sidebar"
        data-open={isMobile ? mobileOpen : true}
        className={`shrink-0 border-r border-border bg-sidebar flex flex-col overflow-hidden h-full ${
          isMobile
            ? `fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] transition-transform duration-200 ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`
            : `relative z-20 translate-x-0 transition-[width] duration-300 ${collapsed ? "w-16" : "w-64"}`
        }`}
      >
        {/* Logo */}
        <div
          className={`h-16 flex items-center gap-3 px-4 border-b border-border shrink-0 ${
            collapsed ? "justify-center" : ""
          }`}
        >
          <Link
            to={startPage}
            aria-label="AuditNode home"
            className="flex items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-strong focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar"
          >
            <div className="size-9 shrink-0 rounded-lg bg-primary grid place-items-center shadow-[0_0_18px_rgba(195,57,81,0.35)]">
              <Activity className="size-5 text-primary-foreground" />
            </div>
            {!collapsed && (
              <span className="font-display text-lg font-bold tracking-tight text-foreground whitespace-nowrap">
                Audit<span className="text-primary-strong">Node</span>
              </span>
            )}
          </Link>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              data-testid="sidebar-close-btn"
              aria-label="Close"
              className="ml-auto grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground transition-colors"
            >
              <X className="size-4" />
            </button>
          )}
        </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
        {(isSystemAdmin ? administrationNavGroups : infrastructureNavGroups).map((section, index) => (
          <div key={section.group}>
            {collapsed ? (
              // The hidden title keeps its height so no icon moves; a thin line keeps the groups apart.
              <div className="mb-2 flex h-4 items-center px-2" aria-hidden="true">
                {index > 0 && <span className="h-px w-full bg-border" />}
              </div>
            ) : (
              <div className="mb-2 flex h-4 items-center px-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                {section.group}
              </div>
            )}
            <div className="space-y-1">
              {section.items.map((item) => {
                const isActive = location.pathname.startsWith(item.path);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    title={collapsed ? item.name : undefined}
                    className={`flex min-h-9 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                      isActive
                        ? "bg-primary/10 text-primary-strong ring-1 ring-primary/20"
                        : "text-muted-foreground hover:text-foreground hover:bg-surface-hover"
                    } ${collapsed ? "justify-center" : ""}`}
                  >
                    <Icon className="size-4 shrink-0" />
                    {!collapsed && <span>{item.name}</span>}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer: user info + collapse button */}
      <div className="border-t border-border p-3 shrink-0 relative flex flex-col items-center" ref={profileContainerRef}>
        <button 
          ref={avatarButtonRef}
          onClick={() => {
            setIsProfileOpen((prev) => !prev);
          }}
          data-testid="sidebar-profile-btn"
          aria-label={collapsed ? username : undefined}
          title={collapsed ? username : undefined}
          className={`w-full flex items-center ${collapsed ? "justify-center" : "justify-between"} gap-3 rounded-md py-2 hover:bg-surface-hover transition-colors text-left cursor-pointer ${collapsed ? "px-0" : "px-2"}`}
        >
          <div className="flex items-center gap-3 overflow-hidden">
            <div className="size-8 shrink-0 rounded-full bg-surface ring-1 ring-border grid place-items-center text-xs font-semibold text-muted-foreground select-none">
              {initials}
            </div>
            {!collapsed && (
              <div className="min-w-0 text-xs">
                <div className="truncate font-semibold text-foreground">{username}</div>
                <div className="truncate text-muted-foreground">Enterprise Plan</div>
              </div>
            )}
          </div>
        </button>

        {/* Profile Dropdown rendered via portal to prevent overflow-hidden clipping */}
        {isProfileOpen && createPortal(
          <div
            ref={menuRef}
            data-testid="sidebar-profile-menu"
            style={{
              position: "fixed",
              left: `${menuPos.left}px`,
              bottom: `${menuPos.bottom}px`,
              width: `${menuPos.width}px`,
            }}
            className="bg-surface/95 backdrop-blur-md border border-border rounded-xl shadow-2xl overflow-hidden z-[9999] animate-in fade-in zoom-in-95 duration-150 p-1.5"
          >
            {collapsed && (
              <div className="px-3 py-2.5 border-b border-border/80 mb-1 flex items-center gap-2.5">
                <div className="size-7 shrink-0 rounded-full bg-surface-hover ring-1 ring-border grid place-items-center text-xs font-semibold text-foreground select-none">
                  {initials}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-foreground truncate">{username}</p>
                  <p className="text-[10px] text-muted-foreground truncate">Enterprise Plan</p>
                </div>
              </div>
            )}
            <button
              data-testid="sidebar-sign-out-btn"
              onClick={async () => {
                setIsProfileOpen(false);
                try {
                  await logout();
                } finally {
                  navigate("/login", { replace: true });
                }
              }}
              className="flex items-center w-full gap-2.5 px-3 py-2 text-xs font-medium text-danger hover:bg-danger/10 rounded-lg transition-colors cursor-pointer group"
            >
              <LogOut size={15} className="group-hover:-translate-x-0.5 transition-transform" />
              <span>Sign Out</span>
            </button>
          </div>,
          document.body
        )}

        <button
          onClick={() => {
            setIsProfileOpen(false);
            setCollapsed((c) => !c);
          }}
          data-testid="sidebar-collapse-btn"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={`mt-1 flex w-full items-center justify-center gap-2 rounded-md py-2 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-surface-hover transition-colors cursor-pointer ${collapsed ? "px-0" : "px-3"}`}
        >
          {collapsed ? (
            <ChevronsRight className="size-4" />
          ) : (
            <>
              <ChevronsLeft className="size-4" />
              Collapse
            </>
          )}
        </button>
      </div>
    </aside>
    </>
  );
}
