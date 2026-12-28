import React, { createContext, useContext } from 'react';

const ActiveTabContext = createContext<boolean>(true);

export const ActiveTabProvider: React.FC<{ isActive: boolean; children: React.ReactNode }> = ({
  isActive,
  children,
}) => <ActiveTabContext.Provider value={isActive}>{children}</ActiveTabContext.Provider>;

/**
 * Returns true when the component is inside the currently visible tab (or outside tabbed layout).
 * Hidden keep-alive tabs use this to pause global window listeners (e.g. keyboard shortcuts).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useIsActiveTab(): boolean {
  return useContext(ActiveTabContext);
}
