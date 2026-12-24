import { RouterProvider } from "react-router/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { router } from "@/app/routes";
import { AuthProvider, useAuth } from "@/shared/auth/AuthContext";
import { ProbeStatusHubBridge } from "@/app/ProbeStatusHubBridge";
import { registerSessionCacheClearer } from "@/shared/auth/authStore";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      refetchOnWindowFocus: false,
    },
  },
});

export default function App() {
  useEffect(() => {
    registerSessionCacheClearer(() => queryClient.clear());
    return () => registerSessionCacheClearer(() => undefined);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ProbeStatusHubBridge />
        <AuthenticatedApplication />
      </AuthProvider>
    </QueryClientProvider>
  );
}

export function AuthenticatedApplication() {
  const { status, user } = useAuth();
  const principalId = status === "authenticated" && user ? user.id : "anonymous";
  return (
    // No `key` on the provider: the principal reset lives inside CatalogAccessProvider, so a
    // restore that ends while the user is typing does not remount the router under them.
    <CatalogAccessProvider principalId={principalId}>
      <RouterProvider router={router} />
    </CatalogAccessProvider>
  );
}
