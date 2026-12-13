import React, { createContext, useContext, useMemo, useState } from "react";

interface AdminShellContextValue {
  headerLeftEl: HTMLDivElement | null;
  setHeaderLeftEl: (el: HTMLDivElement | null) => void;
  headerActionsEl: HTMLDivElement | null;
  setHeaderActionsEl: (el: HTMLDivElement | null) => void;
}

const noop = () => {};

const AdminShellContext = createContext<AdminShellContextValue>({
  headerLeftEl: null,
  setHeaderLeftEl: noop,
  headerActionsEl: null,
  setHeaderActionsEl: noop,
});

export function AdminShellProvider({ children }: { children: React.ReactNode }) {
  const [headerLeftEl, setHeaderLeftEl] = useState<HTMLDivElement | null>(null);
  const [headerActionsEl, setHeaderActionsEl] = useState<HTMLDivElement | null>(null);

  const value = useMemo<AdminShellContextValue>(
    () => ({
      headerLeftEl,
      setHeaderLeftEl,
      headerActionsEl,
      setHeaderActionsEl,
    }),
    [headerLeftEl, headerActionsEl]
  );

  return <AdminShellContext.Provider value={value}>{children}</AdminShellContext.Provider>;
}

export function useAdminShell() {
  return useContext(AdminShellContext);
}
