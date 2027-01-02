import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate } from "react-router";
import { Layout } from "@/app/components/Layout";
import { LoginPage } from "@/app/pages/LoginPage";
import { RegisterPage } from "@/app/pages/RegisterPage";
import { ProtectedRoute } from "@/app/components/ProtectedRoute";
import { useAuth } from "@/shared/auth/AuthContext";
import { startPagePath } from "@/shared/auth/startPage";

const InventoryLayout = lazy(() => import("@/app/pages/InventoryLayout")
  .then((module) => ({ default: module.InventoryLayout })));
const Inventory = lazy(() => import("@/app/pages/Inventory")
  .then((module) => ({ default: module.Inventory })));
const Topology = lazy(() => import("@/app/pages/Topology")
  .then((module) => ({ default: module.Topology })));
const Systems = lazy(() => import("@/app/pages/Systems")
  .then((module) => ({ default: module.Systems })));
const DependencyManager = lazy(() => import("@/app/pages/Dependency")
  .then((module) => ({ default: module.DependencyManager })));
const AdminUsers = lazy(() => import("@/app/pages/AdminUsers").then((module) => ({ default: module.AdminUsers })));
const ExternalServices = lazy(() => import("@/app/pages/ExternalServices").then((module) => ({ default: module.ExternalServices })));
const AdminUserDetail = lazy(() => import("@/app/pages/AdminUserDetail").then((module) => ({ default: module.AdminUserDetail })));
const AdminAuditLog = lazy(() => import("@/app/pages/AdminAuditLog").then((module) => ({ default: module.AdminAuditLog })));
const AdminOverview = lazy(() => import("@/app/pages/AdminOverview").then((module) => ({ default: module.AdminOverview })));
const PublicSharePage = lazy(() => import("@/features/public-share/PublicSharePage").then((module) => ({ default: module.PublicSharePage })));

/**
 * "/" and an unknown address land on the start page of the signed-in role. The route sits behind
 * ProtectedRoute, so nothing redirects while the session is still being restored.
 */
function StartPage() {
  const { roles } = useAuth();
  return <Navigate to={startPagePath(roles)} replace />;
}

function lazyRoute(element: ReactNode) {
  return (
    <Suspense fallback={(
      <div className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground" role="status">
        Loading catalog view…
      </div>
    )}>
      {element}
    </Suspense>
  );
}

export const router = createBrowserRouter([
  { path: "/login", Component: LoginPage },
  { path: "/register", Component: RegisterPage },
  { path: "/shared", element: lazyRoute(<PublicSharePage />) },
  {
    path: "/",
    element: (
      <ProtectedRoute>
        <Layout />
      </ProtectedRoute>
    ),
    children: [
      { index: true, element: <StartPage /> },
      {
        path: "inventory",
        element: lazyRoute(<InventoryLayout />),
        children: [
          { index: true, element: <Navigate to="servers" replace /> },
          { path: "servers", element: lazyRoute(<Inventory key="servers" type="servers" />) },
          { path: "applications", element: lazyRoute(<Inventory key="applications" type="applications" />) },
          { path: "external-services", element: lazyRoute(<ExternalServices />) },
        ],
      },
      { path: "topology", element: lazyRoute(<Topology />) },
      { path: "systems", element: lazyRoute(<Systems />) },
      { path: "dependency-manager", element: lazyRoute(<DependencyManager />) },
      { path: "external-services", element: <Navigate to="/inventory/external-services" replace /> },
      { path: "admin/overview", element: <ProtectedRoute allowedRoles={["SystemAdmin"]}>{lazyRoute(<AdminOverview />)}</ProtectedRoute> },
      { path: "admin/users", element: <ProtectedRoute allowedRoles={["SystemAdmin"]}>{lazyRoute(<AdminUsers />)}</ProtectedRoute> },
      { path: "admin/users/:id", element: <ProtectedRoute allowedRoles={["SystemAdmin"]}>{lazyRoute(<AdminUserDetail />)}</ProtectedRoute> },
      { path: "admin/audit-log", element: <ProtectedRoute allowedRoles={["SystemAdmin"]}>{lazyRoute(<AdminAuditLog />)}</ProtectedRoute> },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
