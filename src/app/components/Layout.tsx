import { Outlet } from "react-router";
import { Toaster } from "sonner";
import { Sidebar } from "@/app/components/Sidebar";
import { Topbar } from "@/app/components/Topbar";
import { HeaderProvider } from "@/app/hooks/useHeader";
import { MobileNavProvider } from "@/app/hooks/useMobileNav";

export function Layout() {
  return (
    <HeaderProvider>
      <MobileNavProvider>
        <div className="flex h-screen bg-background text-foreground overflow-hidden font-body selection:bg-primary/20">
          <Sidebar />

          <main className="flex-1 min-w-0 flex flex-col relative z-30 overflow-hidden">
            <Topbar />
            <div className="flex-1 overflow-y-auto relative flex flex-col bg-background">
              <Outlet />
            </div>
          </main>
          <Toaster theme="dark" position="bottom-right" richColors />
        </div>
      </MobileNavProvider>
    </HeaderProvider>
  );
}
